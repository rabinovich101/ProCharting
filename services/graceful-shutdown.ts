export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 20_000;

const MIN_SHUTDOWN_TIMEOUT_MS = 1_000;

export class ShutdownDeadlineError extends Error {
  constructor(timeoutMs: number) {
    super(`Graceful shutdown exceeded its ${timeoutMs}ms deadline.`);
    this.name = 'ShutdownDeadlineError';
  }
}

export interface GracefulShutdownOperations {
  closeServer(): Promise<void>;
  stopWorkers(): Promise<void>;
  closeDatabase(): Promise<void>;
  timeoutMs: number;
}

export interface HttpServerLike {
  close(callback: (error?: Error) => void): unknown;
}

/**
 * Keeps the application deadline inside Kubernetes' 30-second termination grace, after the
 * manifests' five-second preStop delay. Invalid values fail back to the safe 20-second default.
 */
export const shutdownTimeoutFromEnv = (value: string | undefined): number => {
  const normalized = value?.trim() ?? '';
  if (!/^\d+$/.test(normalized)) return DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) return DEFAULT_SHUTDOWN_TIMEOUT_MS;
  return Math.max(MIN_SHUTDOWN_TIMEOUT_MS, Math.min(DEFAULT_SHUTDOWN_TIMEOUT_MS, parsed));
};

export const closeHttpServer = (server: HttpServerLike): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });

/**
 * Stops accepting traffic and drains workers concurrently, then closes PostgreSQL only after both
 * have settled. The deadline timer remains referenced deliberately: a wedged shutdown must fail
 * nonzero instead of letting Node fall out of the event loop as a false success.
 */
export const runGracefulShutdown = async (
  operations: GracefulShutdownOperations,
): Promise<void> => {
  const timeoutMs = Math.max(1, Math.floor(operations.timeoutMs));
  let deadlineTimer: NodeJS.Timeout | undefined;

  const drain = async (): Promise<void> => {
    const drainResults = await Promise.allSettled([
      operations.closeServer(),
      operations.stopWorkers(),
    ]);
    const failures = drainResults.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    try {
      await operations.closeDatabase();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Graceful shutdown failed.');
    }
  };

  const deadline = new Promise<never>((_resolve, reject) => {
    deadlineTimer = setTimeout(() => reject(new ShutdownDeadlineError(timeoutMs)), timeoutMs);
  });

  try {
    await Promise.race([drain(), deadline]);
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
  }
};

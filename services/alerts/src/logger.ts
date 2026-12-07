export type LogLevel = 'info' | 'warn' | 'error';

/** Bounded, named diagnostics only: no email addresses, message text, provider bodies or keys. */
export const logAlertsEvent = (
  level: LogLevel,
  event: string,
  details: Record<string, unknown> = {},
): void => {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    service: 'alerts',
    level,
    event,
    ...details,
  });
  (level === 'info' ? process.stdout : process.stderr).write(`${line}\n`);
};

export const errorCategory = (error: unknown): string =>
  error instanceof Error ? error.name.replace(/[^\w-]/g, '').slice(0, 80) : 'UnknownError';

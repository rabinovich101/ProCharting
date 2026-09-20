export type LogLevel = 'info' | 'warn' | 'error';

/** Only bounded, named diagnostics cross this boundary; upstream bodies and credentials do not. */
export const logQualityEvent = (
  level: LogLevel,
  event: string,
  details: Record<string, unknown> = {},
): void => {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    service: 'data-quality',
    level,
    event,
    ...details,
  });
  const stream = level === 'info' ? process.stdout : process.stderr;
  stream.write(`${line}\n`);
};

export const errorCategory = (error: unknown): string =>
  error instanceof Error ? error.name.replace(/[^\w-]/g, '').slice(0, 80) : 'UnknownError';

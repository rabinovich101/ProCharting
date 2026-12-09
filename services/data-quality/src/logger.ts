import { redactText } from '../../observability/src/redaction.mjs';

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

/** SQLSTATE identifies database failures without disclosing SQL, provider bodies, or credentials. */
export const errorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' && /^[A-Z0-9]{5}$/.test(error.code)
    ? error.code
    : undefined;
};

/** Longest error message a log line carries. */
export const ERROR_MESSAGE_MAX_LENGTH = 200;

/**
 * The error's message for a log line, never an issue row: redacted with the collector's shared
 * rules first, so a cut cannot split a credential out of its pattern, then cut to 200 characters.
 */
export const errorMessage = (error: unknown): string | undefined =>
  error instanceof Error && error.message
    ? redactText(error.message).slice(0, ERROR_MESSAGE_MAX_LENGTH)
    : undefined;

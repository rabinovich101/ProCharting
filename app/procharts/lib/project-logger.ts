import { Console } from 'node:console';

import { redactLogValue } from '../../../services/observability/src/redaction.mjs';

export type ProjectLogLevel = 'debug' | 'info' | 'warn' | 'error';

const output = new Console({ stdout: process.stdout, stderr: process.stderr, ignoreErrors: true });

/** A shared envelope lets the log viewer read new events alongside legacy console output. */
export function formatProjectLog(
  level: ProjectLogLevel,
  event: string,
  message: string,
  context: Record<string, unknown> = {},
): string {
  const safeContext = Object.fromEntries(
    Object.entries(context).map(([key, value]) => [
      key,
      value instanceof Error
        ? { name: value.name, message: value.message, stack: value.stack }
        : value,
    ]),
  );
  return JSON.stringify(
    redactLogValue({
      time: new Date().toISOString(),
      service: 'app',
      level,
      event,
      message,
      context: safeContext,
    }),
    (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value),
  );
}

/** Logging must not turn an original request failure into another failure. */
export function logProjectEvent(
  level: ProjectLogLevel,
  event: string,
  message: string,
  context: Record<string, unknown> = {},
): void {
  try {
    const line = formatProjectLog(level, event, message, context);
    if (level === 'error' || level === 'warn') output.error(line);
    else output.log(line);
  } catch {
    // A closed output stream or unserializable caller value cannot block the request.
  }
}

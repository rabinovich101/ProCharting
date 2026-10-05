import { Console } from 'node:console';

import { redactLogValue } from '../../../services/observability/src/redaction.mjs';
import { serverErrorDiagnostic } from './server-error-diagnostics.ts';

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
      value instanceof Error ? serverErrorDiagnostic(value) : value,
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

/** Attach only server-generated correlation IDs and explicit route templates. */
export function logHandledProjectFailure(
  route: string,
  error: unknown,
  options: { fallback?: boolean; request?: Request; status?: number } = {},
): void {
  if (options.request?.signal.aborted || (error instanceof Error && error.name === 'AbortError'))
    return;
  logProjectEvent(
    options.fallback ? 'warn' : 'error',
    options.fallback ? 'dependency_fallback' : 'handled_request_failed',
    'A server operation could not complete.',
    {
      route,
      error: error instanceof Error ? error : new Error(),
      status: options.status,
      requestId: options.request?.headers.get('x-request-id')?.match(/^[a-f0-9-]{36}$/u)?.[0],
    },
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

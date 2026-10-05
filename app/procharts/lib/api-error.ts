/**
 * The one shape every `/api/*` route returns on failure, and the one reader that
 * understands it.
 *
 * `error-handling.md` §3.1 mandates `{ error: { code, message } }`. Routes reached that
 * through two private helpers and ~95 inline literals, all emitting `{ error: "string" }`,
 * so the shape was whatever each route happened to write.
 *
 * `readApiErrorMessage` deliberately accepts the old string form too. It is not
 * belt-and-braces: it is what let the routes move to the structured shape without a window
 * in which a consumer renders `[object Object]` at a user. Keep it tolerant — a stray
 * upstream proxy, a cached response, or a route this pass missed all land here.
 */

/**
 * Derived from §3.2's status table rather than invented per call site, so a route picks a
 * status and the code follows. A bespoke code per error would be 95 names nobody reads.
 */
export type ApiErrorCode =
  | 'INVALID_INPUT'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'INTERNAL';

const CODE_BY_STATUS: Record<number, ApiErrorCode> = {
  400: 'INVALID_INPUT',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
  500: 'INTERNAL',
  // 502 is an upstream that answered badly and 503 one that did not answer. Both are
  // "try again later" to a client, and neither is our own bug, so they share a code.
  502: 'UNAVAILABLE',
  503: 'UNAVAILABLE',
};

/** Any 4xx we have not named is a client mistake; anything else is ours. */
export const apiErrorCodeForStatus = (status: number): ApiErrorCode =>
  CODE_BY_STATUS[status] ?? (status >= 400 && status < 500 ? 'INVALID_INPUT' : 'INTERNAL');

export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * Pulls the human-readable message out of an error body in either shape, falling back when
 * the body is absent, unparseable, or carries no message at all — which is the common case
 * for a proxy error page or an aborted body.
 */
export const readApiErrorMessage = (payload: unknown, fallback: string): string => {
  if (!isRecord(payload)) return fallback;

  const { error } = payload;
  if (typeof error === 'string') return error.length > 0 ? error : fallback;

  if (isRecord(error) && typeof error.message === 'string' && error.message.length > 0) {
    return error.message;
  }

  return fallback;
};

/** The machine-readable half, for the few callers that branch on the reason. */
export const readApiErrorCode = (payload: unknown): ApiErrorCode | null => {
  if (!isRecord(payload)) return null;

  const { error } = payload;
  if (!isRecord(error) || typeof error.code !== 'string') return null;

  return Object.values(CODE_BY_STATUS).find((code) => code === error.code) ?? null;
};

/**
 * Builds the failure response. `Response.json` rather than `NextResponse.json` so the
 * helper is usable from every route handler and from the plain-`Response` paths that
 * already exist, without dragging `next/server` into modules that do not need it.
 */
export type ApiFailureReporter = (status: number, code: ApiErrorCode) => void;
const failureReporterKey = Symbol.for('procharts.api-failure-reporter');
type ReporterGlobal = typeof globalThis & { [failureReporterKey]?: ApiFailureReporter };

/** Installed by Node instrumentation; this shared response module remains browser-safe. */
export function setApiFailureReporter(reporter: ApiFailureReporter): void {
  (globalThis as ReporterGlobal)[failureReporterKey] = reporter;
}

export const apiErrorResponse = (
  message: string,
  status: number,
  init: { headers?: HeadersInit; code?: ApiErrorCode; extra?: Record<string, unknown> } = {},
): Response => {
  const code = init.code ?? apiErrorCodeForStatus(status);
  if (status >= 500) {
    try {
      (globalThis as ReporterGlobal)[failureReporterKey]?.(status, code);
    } catch {
      /* Logging cannot replace the response. */
    }
  }
  return Response.json(
    { error: { code, message }, ...init.extra } satisfies ApiErrorBody & Record<string, unknown>,
    { headers: init.headers, status },
  );
};

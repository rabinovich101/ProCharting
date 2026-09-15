import { readApiErrorMessage } from './api-error.ts';

/**
 * Server-side client for the market-data route that lowers a Python chart study
 * to ProScript.
 *
 * The AST-only compiler is reachable only through market-data's Unix socket, so
 * the browser cannot call it and this module is the app's single door to it. It
 * returns the lowered ProScript; the caller compiles and stores that, exactly as
 * it would a hand-written study.
 */

const MARKET_DATA_URL = process.env.MARKET_DATA_URL?.replace(/\/+$/, '');
const COMPILE_TIMEOUT_MS = Number(process.env.MARKET_DATA_TIMEOUT_MS ?? 14_000) || 14_000;
/** Matches the runner's own source cap, so an oversized paste is refused here. */
export const PYTHON_INDICATOR_MAX_SOURCE_CHARS = 20_000;
const MAX_RESPONSE_BYTES = 100_000;

export type PythonIndicatorCompileResult =
  | { readonly status: 'compiled'; readonly proscriptSource: string }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'unavailable'; readonly message: string };

export const isPythonIndicatorCompilerConfigured = (): boolean => Boolean(MARKET_DATA_URL);

const readJson = async (response: Response): Promise<unknown> => {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > MAX_RESPONSE_BYTES) {
    return null;
  }
  try {
    return await response.json();
  } catch {
    return null;
  }
};

export const compilePythonIndicator = async (
  source: string,
  signal?: AbortSignal,
): Promise<PythonIndicatorCompileResult> => {
  if (!MARKET_DATA_URL) {
    return { status: 'unavailable', message: 'Python indicators are not available yet.' };
  }
  if (source.length > PYTHON_INDICATOR_MAX_SOURCE_CHARS) {
    return {
      status: 'invalid',
      message: `Source is limited to ${PYTHON_INDICATOR_MAX_SOURCE_CHARS.toLocaleString('en-US')} characters.`,
    };
  }

  const timeoutController = new AbortController();
  const timeout = setTimeout(
    () => timeoutController.abort(new DOMException('Python compiler timed out.', 'TimeoutError')),
    COMPILE_TIMEOUT_MS,
  );
  const abortSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;

  let response: Response;
  try {
    response = await fetch(`${MARKET_DATA_URL}/indicators/compile`, {
      body: JSON.stringify({ source }),
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      method: 'POST',
      signal: abortSignal,
    });
  } catch {
    return { status: 'unavailable', message: 'The Python compiler is unavailable. Try again.' };
  } finally {
    clearTimeout(timeout);
  }

  const payload = await readJson(response);
  if (response.status === 400) {
    return {
      status: 'invalid',
      message: readApiErrorMessage(payload, 'The Python indicator could not be compiled.'),
    };
  }
  if (!response.ok) {
    return {
      status: 'unavailable',
      message: readApiErrorMessage(payload, 'The Python compiler is unavailable. Try again.'),
    };
  }

  const lowered =
    payload && typeof payload === 'object'
      ? (payload as { proscriptSource?: unknown }).proscriptSource
      : null;
  if (typeof lowered !== 'string' || lowered.trim().length === 0) {
    return {
      status: 'unavailable',
      message: 'The Python compiler returned an unusable response.',
    };
  }
  return { status: 'compiled', proscriptSource: lowered };
};

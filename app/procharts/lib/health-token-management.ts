import { getRequestOrigin } from './admin-session.ts';

type HealthTokenMutationBody =
  | { ok: true; body: unknown }
  | { ok: false; status: number; error: string };

const MAX_MUTATION_BYTES = 1_024;

/** Rejects cross-origin mutations and bounds streamed JSON bodies before parsing. */
export const readHealthTokenMutation = async (
  request: Request,
): Promise<HealthTokenMutationBody> => {
  const origin = request.headers.get('origin');
  try {
    if (
      !origin ||
      new URL(origin).origin !== new URL(getRequestOrigin(request.headers, request.url)).origin ||
      request.headers.get('sec-fetch-site') === 'cross-site'
    ) {
      return { ok: false, status: 403, error: 'Same-origin request required.' };
    }
  } catch {
    return { ok: false, status: 403, error: 'Same-origin request required.' };
  }
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim() !== 'application/json') {
    return { ok: false, status: 415, error: 'JSON request required.' };
  }
  const contentLength = request.headers.get('content-length');
  if (contentLength && /^\d+$/u.test(contentLength) && BigInt(contentLength) > MAX_MUTATION_BYTES) {
    void request.body?.cancel().catch(() => {});
    return { ok: false, status: 413, error: 'Request body is too large.' };
  }
  if (!request.body) return { ok: false, status: 400, error: 'JSON request required.' };

  const reader = request.body.getReader();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
  const cancelRead = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancelRead, { once: true });
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    let bytes = 0;
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_MUTATION_BYTES) {
        cancelRead();
        return { ok: false, status: 413, error: 'Request body is too large.' };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { ok: true, body: JSON.parse(text + decoder.decode()) as unknown };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON request.' };
  } finally {
    signal.removeEventListener('abort', cancelRead);
    reader.releaseLock();
  }
};

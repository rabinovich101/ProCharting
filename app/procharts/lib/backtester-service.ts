import { apiErrorResponse } from './api-error.ts';

const MARKET_DATA_URL = process.env.MARKET_DATA_URL?.replace(/\/+$/, '');
const BACKTESTER_TIMEOUT_MS = Number(process.env.MARKET_DATA_TIMEOUT_MS ?? 14_000) || 14_000;
const BACKTESTER_EXPORT_HEADER_TIMEOUT_MS =
  Number(process.env.MARKET_DATA_EXPORT_HEADER_TIMEOUT_MS ?? 60_000) || 60_000;
export const BACKTESTER_CREATE_MAX_BODY_BYTES = 128 * 1024;
export const PROSCRIPT_SCREEN_MAX_BODY_BYTES = 256 * 1024;
const BACKTESTER_RUN_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface BacktesterServiceRequest {
  bodyLabel?: string;
  maxBodyBytes?: number;
  method?: 'GET' | 'POST';
  path: string;
  request: Request;
  stream?: boolean;
}

const unavailableResponse = () =>
  apiErrorResponse('The advanced backtesting service is not configured.', 503);

export const isBacktesterRunId = (value: string): boolean => BACKTESTER_RUN_ID_PATTERN.test(value);

class BacktesterRequestBodyTooLargeError extends Error {}

const readBoundedRequestBody = async (
  request: Request,
  signal: AbortSignal,
  maxBytes: number,
): Promise<string> => {
  signal.throwIfAborted();
  const declaredLength = request.headers.get('content-length');
  if (
    declaredLength !== null &&
    /^\d+$/.test(declaredLength) &&
    BigInt(declaredLength) > maxBytes
  ) {
    void request.body?.cancel().catch(() => {});
    throw new BacktesterRequestBodyTooLargeError();
  }
  if (!request.body) return '';

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  const cancelReader = () => void reader.cancel(signal.reason).catch(() => {});
  signal.addEventListener('abort', cancelReader, { once: true });

  try {
    let complete = false;
    while (!complete) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        complete = true;
        continue;
      }
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new BacktesterRequestBodyTooLargeError();
      }
      body += decoder.decode(value, { stream: true });
    }
    return body + decoder.decode();
  } finally {
    signal.removeEventListener('abort', cancelReader);
  }
};

export const proxyBacktesterService = async ({
  bodyLabel = 'Backtest',
  maxBodyBytes = BACKTESTER_CREATE_MAX_BODY_BYTES,
  method = 'GET',
  path,
  request,
  stream = false,
}: BacktesterServiceRequest): Promise<Response> => {
  if (!MARKET_DATA_URL) {
    if (method === 'POST') void request.body?.cancel().catch(() => {});
    return unavailableResponse();
  }

  const incomingUrl = new URL(request.url);
  const serviceUrl = new URL(`${MARKET_DATA_URL}${path}`);
  serviceUrl.search = incomingUrl.search;
  const timeoutController = new AbortController();
  const timeout = setTimeout(
    () =>
      timeoutController.abort(
        new DOMException('The advanced backtesting service timed out.', 'TimeoutError'),
      ),
    stream ? BACKTESTER_EXPORT_HEADER_TIMEOUT_MS : BACKTESTER_TIMEOUT_MS,
  );
  const signal = AbortSignal.any([request.signal, timeoutController.signal]);

  try {
    const response = await fetch(serviceUrl, {
      body:
        method === 'POST' ? await readBoundedRequestBody(request, signal, maxBodyBytes) : undefined,
      cache: 'no-store',
      headers:
        method === 'POST'
          ? { 'content-type': request.headers.get('content-type') ?? 'application/json' }
          : undefined,
      method,
      signal,
    });
    if (stream) clearTimeout(timeout);
    const headers = new Headers({
      'content-type': response.headers.get('content-type') ?? 'application/json',
    });
    for (const name of [
      'cache-control',
      'content-disposition',
      'content-length',
      'etag',
      'retry-after',
      'x-content-type-options',
    ]) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(stream ? response.body : await response.text(), {
      headers,
      status: response.status,
    });
  } catch (error) {
    request.signal.throwIfAborted();
    if (error instanceof BacktesterRequestBodyTooLargeError) {
      return Response.json(
        {
          error: `${bodyLabel} requests are limited to ${maxBodyBytes.toLocaleString('en-US')} bytes.`,
        },
        { headers: { 'cache-control': 'private, no-store' }, status: 413 },
      );
    }
    return Response.json(
      {
        error:
          error instanceof DOMException && error.name === 'TimeoutError'
            ? 'The advanced backtesting service timed out.'
            : 'The advanced backtesting service is unavailable.',
      },
      { status: 503 },
    );
  } finally {
    clearTimeout(timeout);
  }
};

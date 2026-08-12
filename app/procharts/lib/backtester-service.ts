const MARKET_DATA_URL = process.env.MARKET_DATA_URL?.replace(/\/+$/, '');
const BACKTESTER_TIMEOUT_MS = Number(process.env.MARKET_DATA_TIMEOUT_MS ?? 14_000) || 14_000;
const BACKTESTER_EXPORT_HEADER_TIMEOUT_MS =
  Number(process.env.MARKET_DATA_EXPORT_HEADER_TIMEOUT_MS ?? 60_000) || 60_000;
const BACKTESTER_RUN_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface BacktesterServiceRequest {
  method?: 'GET' | 'POST';
  path: string;
  request: Request;
  stream?: boolean;
}

const unavailableResponse = () =>
  Response.json({ error: 'The advanced backtesting service is not configured.' }, { status: 503 });

export const isBacktesterRunId = (value: string): boolean => BACKTESTER_RUN_ID_PATTERN.test(value);

export const proxyBacktesterService = async ({
  method = 'GET',
  path,
  request,
  stream = false,
}: BacktesterServiceRequest): Promise<Response> => {
  if (!MARKET_DATA_URL) return unavailableResponse();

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

  try {
    const response = await fetch(serviceUrl, {
      body: method === 'POST' ? await request.text() : undefined,
      cache: 'no-store',
      headers:
        method === 'POST'
          ? { 'content-type': request.headers.get('content-type') ?? 'application/json' }
          : undefined,
      method,
      signal: AbortSignal.any([request.signal, timeoutController.signal]),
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

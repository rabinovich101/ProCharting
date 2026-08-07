const MARKET_DATA_URL = process.env.MARKET_DATA_URL?.replace(/\/+$/, '');
const BACKTESTER_TIMEOUT_MS = Number(process.env.MARKET_DATA_TIMEOUT_MS ?? 14_000) || 14_000;

interface BacktesterServiceRequest {
  method?: 'GET' | 'POST';
  path: string;
  request: Request;
}

const unavailableResponse = () =>
  Response.json({ error: 'The advanced backtesting service is not configured.' }, { status: 503 });

export const proxyBacktesterService = async ({
  method = 'GET',
  path,
  request,
}: BacktesterServiceRequest): Promise<Response> => {
  if (!MARKET_DATA_URL) return unavailableResponse();

  const incomingUrl = new URL(request.url);
  const serviceUrl = new URL(`${MARKET_DATA_URL}${path}`);
  serviceUrl.search = incomingUrl.search;

  try {
    const timeoutSignal = AbortSignal.timeout(BACKTESTER_TIMEOUT_MS);
    const response = await fetch(serviceUrl, {
      body: method === 'POST' ? await request.text() : undefined,
      cache: 'no-store',
      headers:
        method === 'POST'
          ? { 'content-type': request.headers.get('content-type') ?? 'application/json' }
          : undefined,
      method,
      signal: AbortSignal.any([request.signal, timeoutSignal]),
    });
    const headers = new Headers({
      'content-type': response.headers.get('content-type') ?? 'application/json',
    });
    for (const name of ['cache-control', 'etag', 'retry-after']) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(await response.text(), { headers, status: response.status });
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
  }
};

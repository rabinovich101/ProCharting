import {
  deriveMarketSessionQuote,
  fetchYahooChartData,
  isExtendedHoursCandle,
  isValidStockSymbol,
  normalizeStockSymbol,
} from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_SYMBOLS = 30;
const POLL_MS = 15_000;
const HEARTBEAT_MS = 20_000;

/**
 * Yahoo chart responses shared across SSE connections.
 *
 * Each connection polls every symbol it watches every POLL_MS. Without this, ten people
 * with AAPL open meant ten identical upstream requests every 15 seconds — the work scaled
 * with viewers rather than with symbols. The entry holds the in-flight promise, not just
 * the settled value, so simultaneous pollers coalesce onto one request instead of all
 * missing at once and stampeding.
 *
 * TTL sits just under the poll interval so a cached response is never older than one poll.
 * `now` is deliberately NOT part of the cached value: the session quote is still derived
 * per caller from its own clock.
 */
const CHART_CACHE_TTL_MS = 12_000;
const CHART_CACHE_MAX_ENTRIES = 200;
type CachedChartData = ReturnType<typeof fetchYahooChartData>;
const chartCache = new Map<string, { expiresAt: number; request: CachedChartData }>();

const fetchYahooChartDataShared = (symbol: string, now: number): CachedChartData => {
  const cached = chartCache.get(symbol);
  if (cached && cached.expiresAt > now) return cached.request;

  const request = fetchYahooChartData(symbol, '1m', now, now - DAY_MS, { includePrePost: true });
  // A rejected request must not be served to the next poller for the rest of the TTL.
  request.catch(() => {
    const current = chartCache.get(symbol);
    if (current?.request === request) chartCache.delete(symbol);
  });

  if (chartCache.size >= CHART_CACHE_MAX_ENTRIES) chartCache.clear();
  chartCache.set(symbol, { expiresAt: now + CHART_CACHE_TTL_MS, request });
  return request;
};

export async function GET(request: Request) {
  const symbols = Array.from(
    new Set(
      (new URL(request.url).searchParams.get('symbols') ?? '')
        .split(',')
        .map(normalizeStockSymbol)
        .filter(isValidStockSymbol),
    ),
  ).slice(0, MAX_SYMBOLS);

  if (symbols.length === 0) {
    return Response.json({ error: 'Provide symbols as a comma separated list.' }, { status: 400 });
  }

  const encoder = new TextEncoder();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const lastSentBySymbol = new Map<string, number>();

  const stop = () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    timer = null;
    heartbeatTimer = null;
  };

  const send = (payload: unknown) => {
    if (!controller || stopped) return;

    try {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
    } catch {
      stop();
    }
  };

  const poll = async () => {
    if (stopped) return;

    const now = Date.now();
    const results = await Promise.allSettled(
      symbols.map(async (symbol) => {
        // Pre/post prints come down with the same request the bars do; they are split
        // apart below so the candle series stays regular-hours only while the legend
        // still gets a live extended-hours quote.
        const chartData = await fetchYahooChartDataShared(symbol, now);
        const windows = chartData.meta.tradingWindows;
        const regularCandles = chartData.candles.filter(
          (candle) => !isExtendedHoursCandle(candle, windows),
        );
        return {
          symbol,
          candle: regularCandles[regularCandles.length - 1],
          sessionQuote: deriveMarketSessionQuote(chartData, now),
        };
      }),
    );

    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      const { symbol, candle, sessionQuote } = result.value;

      send({ type: 'session', symbol, ...sessionQuote });

      if (!candle || lastSentBySymbol.get(symbol) === candle.time) continue;

      lastSentBySymbol.set(symbol, candle.time);
      send({
        type: 'bar',
        symbol,
        time: candle.time,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume,
      });
    }

    if (!stopped) timer = setTimeout(() => void poll(), POLL_MS);
  };

  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
      send({ type: 'subscribed', symbols });
      heartbeatTimer = setInterval(() => {
        if (controller && !stopped) {
          try {
            controller.enqueue(encoder.encode(': heartbeat\n\n'));
          } catch {
            stop();
          }
        }
      }, HEARTBEAT_MS);
      void poll();
    },
    cancel() {
      stop();
    },
  });

  request.signal.addEventListener('abort', stop, { once: true });

  return new Response(body, {
    headers: {
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Content-Type': 'text/event-stream',
      'X-Accel-Buffering': 'no',
    },
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

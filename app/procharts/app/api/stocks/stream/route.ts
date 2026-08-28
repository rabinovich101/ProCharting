import { deriveMarketSessionQuote, fetchYahooChartData } from '../_lib';
import { getStockStreamTailBarLimit, parseStockStreamSubscriptions } from './_lib';
import {
  fetchLakeCandlesResult,
  lakeVenueForSymbol,
  type LakeRefreshState,
} from '@/lib/market-data';
import { setBoundedCacheEntry } from '@/lib/redis-cache';
import {
  createStockCandleSnapshotIdentity,
  parseCanonicalStockCandleTuples,
  stockCandleSnapshotStore,
} from '@/lib/stock-candle-snapshot-cache';
import {
  createCanonicalStockBarsDelta,
  parseCanonicalStockCandles,
  STOCK_STREAM_POLL_MS,
  stockSeriesKey,
  type CanonicalStockCandle,
  type StockStreamSubscription,
} from '@/lib/stock-stream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 20_000;
const SESSION_CACHE_TTL_MS = 9_000;
const SHARED_CACHE_MAX_ENTRIES = 200;

interface CanonicalTailResult {
  candles: CanonicalStockCandle[];
  refresh: LakeRefreshState;
}

const tailCache = new Map<string, Promise<CanonicalTailResult>>();

const sessionCache = new Map<
  string,
  { expiresAt: number; inFlight: boolean; request: ReturnType<typeof fetchYahooChartData> }
>();

const loadCanonicalTail = async (
  subscription: StockStreamSubscription,
  now: number,
): Promise<CanonicalTailResult> => {
  const lakeResult = await fetchLakeCandlesResult({
    venue: lakeVenueForSymbol(subscription.symbol),
    symbol: subscription.symbol,
    interval: subscription.timeframe,
    limit: getStockStreamTailBarLimit(subscription.timeframe),
    endTime: now,
    refreshTail: true,
    timeoutMs: STOCK_STREAM_POLL_MS - 500,
  });
  if (lakeResult !== null) {
    const validatedTuples =
      lakeResult.candles.length === 0 ? [] : parseCanonicalStockCandleTuples(lakeResult.candles);
    if (!validatedTuples) {
      throw new Error('The market-data lake returned a malformed canonical tail.');
    }
    const parsedCandles = parseCanonicalStockCandles(validatedTuples);
    if (!parsedCandles) {
      throw new Error('The market-data lake returned a malformed canonical tail.');
    }
    // A canonical tail may revise or append rows, but it must never replace a
    // stored full window. Strict, existing-only merging also prevents a small
    // or malformed/degraded tail from becoming the outage fallback by itself.
    await stockCandleSnapshotStore.mergeTail(
      createStockCandleSnapshotIdentity({
        venue: lakeVenueForSymbol(subscription.symbol),
        symbol: subscription.symbol,
        interval: subscription.timeframe,
      }),
      validatedTuples,
      {
        confirmed: lakeResult.refresh === 'fresh',
        coverageLimit: getStockStreamTailBarLimit(subscription.timeframe),
      },
    );
    return {
      candles: parsedCandles,
      refresh: lakeResult.refresh,
    };
  }
  throw new Error('The market-data lake did not return a canonical tail.');
};

const loadCanonicalTailShared = (
  subscription: StockStreamSubscription,
  now: number,
): Promise<CanonicalTailResult> => {
  const key = stockSeriesKey(subscription);
  const cached = tailCache.get(key);
  if (cached) return cached;

  const request = loadCanonicalTail(subscription, now);
  setBoundedCacheEntry(tailCache, key, request, SHARED_CACHE_MAX_ENTRIES);
  void request.then(
    () => {
      if (tailCache.get(key) === request) tailCache.delete(key);
    },
    () => {
      if (tailCache.get(key) === request) tailCache.delete(key);
    },
  );
  return request;
};

const loadSessionChartShared = (symbol: string, now: number) => {
  const cached = sessionCache.get(symbol);
  if (cached && (cached.inFlight || cached.expiresAt > now)) return cached.request;

  const request = fetchYahooChartData(symbol, '1m', now, now - 24 * 60 * 60 * 1000, {
    includePrePost: true,
  });
  const entry = { expiresAt: now + SESSION_CACHE_TTL_MS, inFlight: true, request };
  setBoundedCacheEntry(sessionCache, symbol, entry, SHARED_CACHE_MAX_ENTRIES);
  void request.then(
    () => {
      if (sessionCache.get(symbol) === entry) entry.inFlight = false;
    },
    () => {
      if (sessionCache.get(symbol) === entry) sessionCache.delete(symbol);
    },
  );
  return request;
};

export async function GET(request: Request) {
  const url = new URL(request.url);
  const subscriptions = parseStockStreamSubscriptions(url);
  if (subscriptions.length === 0) {
    return Response.json({ error: 'Provide at least one valid stock series.' }, { status: 400 });
  }
  // Old tabs send only `symbols` and understand only one-minute `bar` events.
  // A modern client sends `series` as well, so it receives only canonical batches.
  const legacySymbolsSubscription = !url.searchParams.has('series');

  const encoder = new TextEncoder();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const lastSentBySeries = new Map<string, Map<number, string>>();
  const lastLegacyBarTimeBySymbol = new Map<string, number>();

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
    const startedAt = Date.now();
    const uniqueSymbols = Array.from(new Set(subscriptions.map(({ symbol }) => symbol)));
    const sessionTasks = uniqueSymbols.map(async (symbol) => {
      try {
        const chart = await loadSessionChartShared(symbol, startedAt);
        send({ type: 'session', symbol, ...deriveMarketSessionQuote(chart, startedAt) });
      } catch {
        // Session labels are optional and must never delay or fail canonical OHLCV.
      }
    });
    const tailTasks = subscriptions.map(async (subscription) => {
      try {
        const { candles, refresh } = await loadCanonicalTailShared(subscription, startedAt);
        const key = stockSeriesKey(subscription);
        const firstObservation = !lastSentBySeries.has(key);
        const previous = lastSentBySeries.get(key) ?? new Map<number, string>();
        const delta =
          createCanonicalStockBarsDelta(previous, candles, refresh === 'fresh') ??
          (firstObservation && refresh === 'fresh' && candles.length === 0
            ? { replaceFrom: 1, candles: [] }
            : null);
        lastSentBySeries.set(key, previous);
        if (delta) {
          send({ type: 'bars', ...subscription, ...delta });
        }
        if (legacySymbolsSubscription && subscription.timeframe === '1m') {
          const latest = candles[candles.length - 1];
          if (latest && lastLegacyBarTimeBySymbol.get(subscription.symbol) !== latest.time) {
            lastLegacyBarTimeBySymbol.set(subscription.symbol, latest.time);
            send({
              type: 'bar',
              symbol: subscription.symbol,
              time: latest.time,
              open: latest.open,
              high: latest.high,
              low: latest.low,
              close: latest.close,
              volume: latest.volume,
            });
          }
        }
        send({
          type: 'status',
          ...subscription,
          state: refresh === 'fresh' ? 'live' : 'degraded',
        });
      } catch {
        send({
          type: 'error',
          ...subscription,
          message: 'Canonical stock data is temporarily unavailable.',
        });
      }
    });

    await Promise.all(tailTasks);

    if (!stopped) {
      timer = setTimeout(
        () => void poll(),
        Math.max(0, STOCK_STREAM_POLL_MS - (Date.now() - startedAt)),
      );
    }
    // Session labels are optional. Do not let a slow Yahoo extended-hours
    // request delay the next canonical lake refresh.
    void Promise.all(sessionTasks);
  };

  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
      send({
        type: 'subscribed',
        series: subscriptions,
        ...(legacySymbolsSubscription
          ? { symbols: subscriptions.map(({ symbol }) => symbol) }
          : {}),
      });
      heartbeatTimer = setInterval(() => {
        if (!controller || stopped) return;
        try {
          controller.enqueue(encoder.encode(': heartbeat\n\n'));
        } catch {
          stop();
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

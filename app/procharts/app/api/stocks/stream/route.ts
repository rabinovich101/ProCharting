import { admitAnonymousRequest } from '@/lib/anonymous-rate-limit';
import {
  fetchLakeCandlesResult,
  lakeTailRefreshWasProven,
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
import { apiErrorResponse } from '@/lib/api-error';
import { loadSessionChartShared } from '../session-chart';
import { deriveMarketSessionQuote } from '../_lib';
import { getStockStreamTailBarLimit, parseStockStreamSubscriptions } from './_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 20_000;
const SHARED_CACHE_MAX_ENTRIES = 200;
// One browser tab holds one stream; the cap allows a handful of tabs per address while
// stopping a caller from pinning open an unbounded number of polling connections. Each
// heartbeat renews the stream's lease, which survives two missed heartbeats and lapses at the
// third. A process that dies without releasing -- the old slot a deploy removes while it still
// holds streams -- therefore frees its callers' slots within a minute instead of blocking their
// reconnects. Every response still ends at MAX_STREAM_DURATION_MS, so one connection cannot be
// held open forever; EventSource reconnects and passes admission again.
//
// `whenAddressUnknown: 'admit'` below is load-bearing. Without a configured
// BACKTESTER_TRUSTED_CLIENT_IP_HEADER every caller resolves to the same `unknown` identity, so
// a shared six-connection ceiling would cut the chart off for the whole site rather than
// bound one abuser. The cap activates once the deployment names its trusted proxy header.
const MAX_CONCURRENT_STREAMS_PER_IP = 6;
const MAX_STREAM_OPENS_PER_WINDOW = 60;
const STREAM_RATE_WINDOW_MS = 60_000;
const STREAM_LEASE_TTL_MS = 3 * HEARTBEAT_MS;
const MAX_STREAM_DURATION_MS = 14 * 60_000;

interface CanonicalTailResult {
  candles: CanonicalStockCandle[];
  refresh: LakeRefreshState;
  /** The lake's own tail verdict, verbatim -- see `LakeCandlesResult.tailState`. */
  tailState: string | null;
}

const tailCache = new Map<string, Promise<CanonicalTailResult>>();

const loadCanonicalTail = async (
  subscription: StockStreamSubscription,
  now: number,
): Promise<CanonicalTailResult> => {
  const tradingHours = subscription.tradingHours ?? 'regular';
  const venue = lakeVenueForSymbol(subscription.symbol, tradingHours);
  const lakeResult = await fetchLakeCandlesResult({
    venue,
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
        venue,
        symbol: subscription.symbol,
        interval: subscription.timeframe,
        session: tradingHours,
      }),
      validatedTuples,
      {
        // The relay merges a tail on every poll and writes the same durable confirmation the
        // single-shot route does, so a refresh that obtained no bars re-stamping here would
        // undo that decision on the very next tick.
        confirmed: lakeTailRefreshWasProven(lakeResult),
        coverageLimit: getStockStreamTailBarLimit(subscription.timeframe),
      },
    );
    return {
      candles: parsedCandles,
      refresh: lakeResult.refresh,
      tailState: lakeResult.tailState,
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

export async function GET(request: Request) {
  const url = new URL(request.url);
  const subscriptions = parseStockStreamSubscriptions(url);
  if (subscriptions.length === 0) {
    return apiErrorResponse('Provide at least one valid stock series.', 400);
  }

  // Unauthenticated and long-lived: MAX_SERIES bounds one connection, but nothing bounded how
  // many connections one caller could hold open. The lease is released from `stop()` below,
  // which both the stream's cancel() and the request abort listener already call
  // (rate-limiting.md 1).
  const streamDeadline = Date.now() + MAX_STREAM_DURATION_MS;
  const admission = await admitAnonymousRequest(request, {
    concurrencyPerIp: MAX_CONCURRENT_STREAMS_PER_IP,
    group: 'stocks-stream',
    whenAddressUnknown: 'admit',
    leaseTtlMs: STREAM_LEASE_TTL_MS,
    limit: MAX_STREAM_OPENS_PER_WINDOW,
    windowMs: STREAM_RATE_WINDOW_MS,
  });
  if (admission.status === 'rejected') return admission.response;
  // Old tabs send only `symbols` and understand only one-minute `bar` events.
  // A modern client sends `series` as well, so it receives only canonical batches.
  const legacySymbolsSubscription = !url.searchParams.has('series');

  const encoder = new TextEncoder();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let lifetimeTimer: ReturnType<typeof setTimeout> | null = null;
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const lastSentBySeries = new Map<string, Map<number, string>>();
  const lastLegacyBarTimeBySymbol = new Map<string, number>();

  const stop = () => {
    // cancel() and the abort listener can both fire; release the admission slot once.
    const alreadyStopped = stopped;
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    if (lifetimeTimer !== null) clearTimeout(lifetimeTimer);
    timer = null;
    heartbeatTimer = null;
    lifetimeTimer = null;
    request.signal.removeEventListener('abort', stop);
    try {
      controller?.close();
    } catch {
      // A cancelled stream is already closed by the consumer.
    }
    if (!alreadyStopped) void admission.release();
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
        const { candles, refresh, tailState } = await loadCanonicalTailShared(
          subscription,
          startedAt,
        );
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
          // Beside `state`, never folded into it. `state` recolours the toolbar feed dot and
          // gates candle alerts, and an unverified tail is not a failure of either -- for a
          // series that has simply ended it is the correct answer. It rides along so the
          // legend's stale chip can read the one shape `state` collapses away: a live
          // refresh whose upstream answered and held no bars.
          tailState,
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
      request.signal.addEventListener('abort', stop, { once: true });
      if (request.signal.aborted || Date.now() >= streamDeadline) {
        stop();
        return;
      }
      lifetimeTimer = setTimeout(stop, streamDeadline - Date.now());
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
          return;
        }
        void admission.renew();
      }, HEARTBEAT_MS);
      void poll();
    },
    cancel() {
      stop();
    },
  });

  return new Response(body, {
    headers: {
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Content-Type': 'text/event-stream',
      'X-Accel-Buffering': 'no',
    },
  });
}

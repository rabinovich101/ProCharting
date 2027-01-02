import { NextResponse } from 'next/server';
import { redisJsonCache, setBoundedCacheEntry } from '@/lib/redis-cache';
import { MAX_SNAPSHOT_SYMBOLS } from '@/lib/stock-ticks';
import { apiErrorResponse } from '@/lib/api-error';
import {
  deriveMarketSessionQuote,
  fetchYahooChartData,
  getMarketSession,
  getPreviousCloseReference,
  isValidStockSymbol,
  normalizeStockSymbol,
  type MarketSession,
  type YahooChartData,
} from '../_lib';
import { loadSessionChartShared } from '../session-chart';
import { areStockTicksEnabled } from '../ticks/enabled';
import {
  StockQuoteBaselineError,
  describeSnapshotFailure,
  recordSnapshotFailures,
} from '../snapshot-failures';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CACHE_MS = 15_000;
const CACHE_MAX_ENTRIES = 50;
// While Yahoo fails, an answer this old is still better than none; an older price would pass for a
// current one.
const STALE_ANSWER_MAX_AGE_MS = 60_000;
const SNAPSHOT_LOOKBACK_MS = 5 * 24 * 60 * 60 * 1000;
// One extended lookup is a whole intraday payload, so they run in bounded waves rather
// than fifty at once. Only symbols actually in `pre`/`post` ever reach this path.
const EXTENDED_CONCURRENCY = 8;
// The route answers only when its slowest symbol settles, and a stalled Yahoo connection waits
// out undici's 10 s connect timeout (every production 502 on 2026-12-09 took 10.0-10.5 s; slow
// TLS handshakes to one Yahoo edge are the leading reading). Two 4 s attempts keep the whole
// answer near 8 s, inside the data-quality audit's 12 s budget, and give a stall a second try.
const SNAPSHOT_ATTEMPT_MS = 4_000;
const SNAPSHOT_ATTEMPTS = 2;

/** Only a timeout or a transport failure may answer differently on a new connection. */
const isRetryableSnapshotError = (error: unknown) => {
  const failure = describeSnapshotFailure('', error);
  return (
    failure.reason === 'upstream_error' &&
    (failure.upstream === 'timeout' || failure.upstream?.startsWith('network') === true)
  );
};

const fetchSnapshotChart = async (symbol: string, interval: string, now: number) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetchYahooChartData(symbol, interval, now, now - SNAPSHOT_LOOKBACK_MS, {
        allowEmptyCandles: true,
        signal: AbortSignal.timeout(SNAPSHOT_ATTEMPT_MS),
      });
    } catch (error) {
      if (attempt >= SNAPSHOT_ATTEMPTS || !isRetryableSnapshotError(error)) throw error;
    }
  }
};

interface Ticker24Entry {
  symbol: string;
  lastPrice: number;
  previousClose: number;
  // Timestamps are epoch milliseconds; null means the provider supplied no dated evidence.
  previousCloseTime: number | null;
  quoteTime: number | null;
  // When this answer was asked of Yahoo. Two caches and overlapping polls deliver answers out of
  // order, and `quoteTime` alone cannot order two with the same last trade.
  asOf: number;
  exchangeTimezoneName: string | null;
  instrumentType: string | null;
  priceChange: number;
  priceChangePercent: number;
  // Null means Yahoo has no such figure for this instrument; see resolveDayRange and
  // getVolume for how its placeholder zeros are told apart from real ones.
  highPrice: number | null;
  lowPrice: number | null;
  volume: number | null;
  quoteVolume: number | null;
  // Which session the exchange is in, so watchlist rows can say why a price is not
  // moving.
  session: MarketSession;
  // The pre/post move against the last regular close, present only when `extended=1`
  // was asked for *and* this symbol is actually in `pre`/`post`. It costs an extra
  // intraday request per symbol, which is why it is opt-in and why a regular or closed
  // session never pays for it. The extended *price* stays out: the watchlist column
  // shows the move, and the legend and details block read the price off the SSE relay.
  extendedChangePercent?: number;
  // The time on that extended print (the start of its one-minute candle, or the moment of the
  // question on the quote row Yahoo ends the chart with) and when Yahoo was asked for it. Without them a delayed trade on the tick stream passes for a newer one.
  extendedTime?: number;
  extendedAsOf?: number;
}

interface ExtendedPrint {
  price: number;
  time: number | undefined;
  askedAt: number;
}

interface SymbolLoad {
  asOf: number;
  isSettled: boolean;
  entry: Promise<Ticker24Entry>;
  /** Asked for by the first request that wants it. Null when there is none or Yahoo failed. */
  extendedPrint?: Promise<ExtendedPrint | null>;
}

/**
 * Yahoo's answer, or its failure, for one symbol. Requests for different lists, a list being
 * edited, several viewers and polls that overlap a slow answer all share it, so this process asks
 * Yahoo about a symbol at most once every 15s and never twice at the same time.
 */
const symbolLoads = new Map<string, SymbolLoad>();
const SYMBOL_LOADS_MAX_ENTRIES = 2_000;

// Whole answers, per request key.
const cache = new Map<string, { expiresAt: number; entries: Ticker24Entry[] }>();

/** `ticks` tells the watchlist whether this deployment serves `/api/stocks/ticks`. */
const answerTickers = (tickers: Ticker24Entry[]) =>
  NextResponse.json({ tickers, ticks: areStockTicksEnabled() });

/**
 * Yahoo fills the day range of instruments it has no range for with 0 (the Treasury
 * yields), so a range that cannot contain the last price is reported as unavailable,
 * both ends together. Zero alone is not the test: ^IRX has printed a real 0 and CL=F a
 * negative close, which is also why the check needs a positive last price.
 */
const resolveDayRange = (lastPrice: number, high?: number, low?: number) =>
  high === undefined ||
  low === undefined ||
  (lastPrice > 0 && (high < lastPrice || low > lastPrice))
    ? { highPrice: null, lowPrice: null }
    : { highPrice: high, lowPrice: low };

// Yahoo sends `regularMarketVolume: 0` for a symbol that publishes no volume (^TNX, ^VIX,
// ^RUT, ^FTSE, EURUSD=X) and omits the field for others (DX-Y.NYB). A 0 is read as "not
// published" only when two signals agree. The instrument is an index or a currency pair,
// which have no traded volume of their own; an equity, ETF or future can have a real
// untraded session. And no hourly bar in the lookback carries volume; ^GSPC is an INDEX
// that does publish volume, and its 0 before a session's first print is real.
const VOLUMELESS_INSTRUMENT_TYPES = new Set(['INDEX', 'CURRENCY']);

const getVolume = ({ meta, candles }: YahooChartData) => {
  const volume = meta.regularMarketVolume;
  if (volume === undefined) return null;
  if (
    volume === 0 &&
    meta.instrumentType !== undefined &&
    VOLUMELESS_INSTRUMENT_TYPES.has(meta.instrumentType) &&
    !candles.some((candle) => candle.volume > 0)
  ) {
    return null;
  }
  return volume;
};

const loadSnapshot = async (symbol: string, now: number): Promise<Ticker24Entry> => {
  // Intraday metadata supplies the previous close, independently of missing daily OHLC rows and
  // the request window's chartPreviousClose; the daily chart dates it and, for a stock or ETF,
  // replaces a metadata close that differs from the preceding session's official daily close.
  const [chartData, dailyChart] = await Promise.all([
    fetchSnapshotChart(symbol, '1h', now),
    fetchSnapshotChart(symbol, '1d', now).catch(() => null),
  ]);
  const lastPrice = chartData.meta.regularMarketPrice;
  const metaPreviousClose = chartData.meta.previousClose;
  if (lastPrice === undefined || metaPreviousClose === undefined || metaPreviousClose <= 0) {
    throw new StockQuoteBaselineError(`Stock data service returned no quote baseline for ${symbol}.`);
  }
  const closeReference =
    dailyChart && chartData.meta.regularMarketTime !== undefined
      ? getPreviousCloseReference({ ...dailyChart, meta: chartData.meta }, chartData.candleTimes)
      : undefined;
  // A dated reference is the preceding session's daily close, which wins over a metadata close
  // that differs from it by a print; an undated one leaves the metadata close in place.
  const previousClose = closeReference?.time != null ? closeReference.price : metaPreviousClose;
  const quoteTime =
    chartData.meta.regularMarketTime === undefined ? null : chartData.meta.regularMarketTime * 1000;
  const { highPrice, lowPrice } = resolveDayRange(
    lastPrice,
    chartData.meta.regularMarketDayHigh,
    chartData.meta.regularMarketDayLow,
  );
  const volume = getVolume(chartData);
  const priceChange = lastPrice - previousClose;

  return {
    symbol,
    lastPrice,
    previousClose,
    previousCloseTime: closeReference?.time ?? null,
    quoteTime,
    asOf: now,
    exchangeTimezoneName: chartData.meta.exchangeTimezoneName ?? null,
    instrumentType: chartData.meta.instrumentType ?? null,
    priceChange,
    priceChangePercent: (priceChange / previousClose) * 100,
    highPrice,
    lowPrice,
    volume,
    // Explicit, because `lastPrice * null` is 0, the very figure this replaces.
    quoteVolume: volume === null ? null : lastPrice * volume,
    session: getMarketSession(chartData.meta.tradingWindows, now),
  };
};

const shareSymbolLoad = (symbol: string, now: number): SymbolLoad => {
  const held = symbolLoads.get(symbol);
  if (held && (!held.isSettled || now - held.asOf < CACHE_MS)) return held;
  const load: SymbolLoad = { asOf: now, isSettled: false, entry: loadSnapshot(symbol, now) };
  setBoundedCacheEntry(symbolLoads, symbol, load, SYMBOL_LOADS_MAX_ENTRIES);
  const settle = () => {
    load.isSettled = true;
  };
  load.entry.then(settle, settle);
  return load;
};

const loadExtendedPrint = async (symbol: string, now: number): Promise<ExtendedPrint | null> => {
  try {
    // Its own time: this can be seconds after the request came in, behind the regular charts and
    // earlier waves, and the print must not look older than it is.
    const chart = await loadSessionChartShared(symbol, Date.now());
    const { extendedPrice, extendedTime } = deriveMarketSessionQuote(chart, now);
    return extendedPrice === undefined
      ? null
      : { price: extendedPrice, time: extendedTime, askedAt: chart.askedAt };
  } catch {
    // Extended prints are optional and must never fail a snapshot response.
    return null;
  }
};

/** An answer is as old as its oldest entry. */
const readAnswerAsOf = (entries: readonly Ticker24Entry[]) =>
  Math.min(...entries.map(({ asOf }) => asOf));

/**
 * Fills in the extended-hours move for the entries that have one. Everything here is
 * best-effort: a symbol whose intraday request fails keeps its regular snapshot and
 * simply carries no extended fields, which the watchlist renders as the `—` sentinel.
 */
const attachExtendedQuotes = async (
  entries: Ticker24Entry[],
  loads: ReadonlyMap<string, SymbolLoad>,
  now: number,
) => {
  const pending = entries.filter((entry) => entry.session === 'pre' || entry.session === 'post');
  for (let index = 0; index < pending.length; index += EXTENDED_CONCURRENCY) {
    await Promise.all(
      pending.slice(index, index + EXTENDED_CONCURRENCY).map(async (entry) => {
        const load = loads.get(entry.symbol);
        if (!load || entry.lastPrice === 0) return;
        load.extendedPrint ??= loadExtendedPrint(entry.symbol, now);
        const print = await load.extendedPrint;
        if (!print) return;
        // Measured from this answer's Last: the shared session chart can hold another close.
        entry.extendedChangePercent = ((print.price - entry.lastPrice) / entry.lastPrice) * 100;
        entry.extendedTime = print.time;
        entry.extendedAsOf = print.askedAt;
      }),
    );
  }
};

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const extended = params.get('extended') === '1';
  const symbols = Array.from(
    new Set(
      (params.get('symbols') ?? '')
        .split(',')
        .map(normalizeStockSymbol)
        .filter(isValidStockSymbol),
    ),
  ).slice(0, MAX_SNAPSHOT_SYMBOLS);

  if (symbols.length === 0) {
    return apiErrorResponse('Provide symbols as a comma separated list.', 400);
  }

  // v5: entries carry `asOf`.
  const key = `v5:${extended ? 'x' : 'r'}:${symbols.join(',')}`;
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return answerTickers(cached.entries);

  const redisCached = await redisJsonCache.get<Ticker24Entry[]>(`stocks:snapshots:${key}`);
  if (redisCached) {
    // Kept for the rest of its 15s, not for another 15s from here. One that lacks a symbol does not
    // say when that one failed, so it only serves this request and a total failure.
    const isComplete = redisCached.length === symbols.length;
    const expiresAt = isComplete ? readAnswerAsOf(redisCached) + CACHE_MS : now;
    setBoundedCacheEntry(cache, key, { expiresAt, entries: redisCached }, CACHE_MAX_ENTRIES);
    return answerTickers(redisCached);
  }

  const loads = new Map(symbols.map((symbol) => [symbol, shareSymbolLoad(symbol, now)]));
  const results = await Promise.allSettled(Array.from(loads.values(), ({ entry }) => entry));
  const entries = results
    .filter(
      (result): result is PromiseFulfilledResult<Ticker24Entry> => result.status === 'fulfilled',
    )
    // Copies: the extended move is this request's own.
    .map((result) => ({ ...result.value }));
  const failures = symbols.flatMap((symbol, index) => {
    const result = results[index];
    return result?.status === 'rejected' ? [describeSnapshotFailure(symbol, result.reason)] : [];
  });

  if (extended) await attachExtendedQuotes(entries, loads, now);

  if (entries.length === 0) {
    if (cached && now - readAnswerAsOf(cached.entries) <= STALE_ANSWER_MAX_AGE_MS) {
      recordSnapshotFailures(failures, 200);
      return answerTickers(cached.entries);
    }

    // Yahoo's answer that a symbol has no quote repeats on every retry, so it is a 404 naming each
    // symbol's reason rather than an outage. One transient failure keeps the request a 502.
    if (failures.every((failure) => failure.reason !== 'upstream_error')) {
      recordSnapshotFailures(failures, 404);
      return apiErrorResponse('No quote is available for the requested symbols.', 404, {
        extra: { unavailable: failures.map(({ symbol, reason }) => ({ symbol, reason })) },
      });
    }

    recordSnapshotFailures(failures, 502);
    return apiErrorResponse('Failed to fetch stock snapshots.', 502);
  }

  recordSnapshotFailures(failures, 200);
  // The failures too: a symbol missing here is asked for again as soon as its own 15s are over.
  const expiresAt = Math.min(...Array.from(loads.values(), ({ asOf }) => asOf)) + CACHE_MS;
  setBoundedCacheEntry(cache, key, { expiresAt, entries }, CACHE_MAX_ENTRIES);
  const sharedForMs = expiresAt - Date.now();
  if (sharedForMs > 0) {
    await redisJsonCache.set(`stocks:snapshots:${key}`, entries, sharedForMs);
  }
  return answerTickers(entries);
}

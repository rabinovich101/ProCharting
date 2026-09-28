import { NextResponse } from 'next/server';
import { redisJsonCache } from '@/lib/redis-cache';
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
  type YahooChartMeta,
} from '../_lib';
import { loadSessionChartShared } from '../session-chart';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_SYMBOLS = 50;
const CACHE_MS = 15_000;
const SNAPSHOT_LOOKBACK_MS = 5 * 24 * 60 * 60 * 1000;
// One extended lookup is a whole intraday payload, so they run in bounded waves rather
// than fifty at once. Only symbols actually in `pre`/`post` ever reach this path.
const EXTENDED_CONCURRENCY = 8;

interface Ticker24Entry {
  symbol: string;
  lastPrice: number;
  previousClose: number;
  // Timestamps are epoch milliseconds; null means the provider supplied no dated evidence.
  previousCloseTime: number | null;
  quoteTime: number | null;
  exchangeTimezoneName: string | null;
  instrumentType: string | null;
  priceChange: number;
  priceChangePercent: number;
  // null when Yahoo publishes no day range; see getDayRange().
  highPrice: number | null;
  lowPrice: number | null;
  // null when Yahoo publishes no volume; see getVolume().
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
}

let cache: { key: string; expiresAt: number; entries: Ticker24Entry[] } | null = null;

// Yahoo sends `0` for a day range it does not publish (the CBOE Treasury yields ^TNX,
// ^TYX, ^FVX and ^IRX carry `regularMarketDayHigh: 0, regularMarketDayLow: 0`) and
// omits the fields for others. Neither is a range, so both sides are null: the details
// panel then prints its em dash instead of 0.000, or a zero-width range at the last price.
const getDayRange = ({ regularMarketDayHigh: high, regularMarketDayLow: low }: YahooChartMeta) =>
  high === undefined || low === undefined || high === 0 || low === 0
    ? { highPrice: null, lowPrice: null }
    : { highPrice: high, lowPrice: low };

// Yahoo sends `regularMarketVolume: 0` for a symbol that publishes no volume (^TNX, ^VIX,
// ^RUT, ^FTSE, EURUSD=X) and omits the field for others (DX-Y.NYB). `instrumentType`
// cannot tell these apart, since ^GSPC is an INDEX with real volume. The hourly bars
// can: every bar of a zero-filled symbol is 0 too. A 0 with volume on an earlier bar in
// the lookback is a real untraded session and stays 0.
const getVolume = ({ meta, candles }: YahooChartData) => {
  const volume = meta.regularMarketVolume;
  if (volume === undefined) return null;
  if (volume === 0 && !candles.some((candle) => candle.volume > 0)) return null;
  return volume;
};

const loadSnapshot = async (symbol: string, now: number): Promise<Ticker24Entry> => {
  // Intraday metadata supplies the official previous close, independently of
  // missing daily OHLC rows and the request window's chartPreviousClose.
  const [chartData, dailyChart] = await Promise.all([
    fetchYahooChartData(symbol, '1h', now, now - SNAPSHOT_LOOKBACK_MS, { allowEmptyCandles: true }),
    fetchYahooChartData(symbol, '1d', now, now - SNAPSHOT_LOOKBACK_MS, {
      allowEmptyCandles: true,
    }).catch(() => null),
  ]);
  const lastPrice = chartData.meta.regularMarketPrice;
  const previousClose = chartData.meta.previousClose;
  if (lastPrice === undefined || previousClose === undefined || previousClose <= 0) {
    throw new Error(`Stock data service returned no quote baseline for ${symbol}.`);
  }
  const closeReference =
    dailyChart && chartData.meta.regularMarketTime !== undefined
      ? getPreviousCloseReference({ ...dailyChart, meta: chartData.meta })
      : undefined;
  const quoteTime =
    chartData.meta.regularMarketTime === undefined ? null : chartData.meta.regularMarketTime * 1000;
  const { highPrice, lowPrice } = getDayRange(chartData.meta);
  const volume = getVolume(chartData);
  const priceChange = lastPrice - previousClose;

  return {
    symbol,
    lastPrice,
    previousClose,
    previousCloseTime: closeReference?.time ?? null,
    quoteTime,
    exchangeTimezoneName: chartData.meta.exchangeTimezoneName ?? null,
    instrumentType: chartData.meta.instrumentType ?? null,
    priceChange,
    priceChangePercent: (priceChange / previousClose) * 100,
    highPrice,
    lowPrice,
    volume,
    quoteVolume: volume === null ? null : lastPrice * volume,
    session: getMarketSession(chartData.meta.tradingWindows, now),
  };
};

/**
 * Fills in the extended-hours move for the entries that have one. Everything here is
 * best-effort: a symbol whose intraday request fails keeps its regular snapshot and
 * simply carries no extended fields, which the watchlist renders as the `—` sentinel.
 */
const attachExtendedQuotes = async (entries: Ticker24Entry[], now: number) => {
  const pending = entries.filter((entry) => entry.session === 'pre' || entry.session === 'post');
  for (let index = 0; index < pending.length; index += EXTENDED_CONCURRENCY) {
    await Promise.all(
      pending.slice(index, index + EXTENDED_CONCURRENCY).map(async (entry) => {
        try {
          const chart = await loadSessionChartShared(entry.symbol, now);
          const quote = deriveMarketSessionQuote(chart, now);
          if (quote.extendedChangePercent === undefined) return;
          entry.extendedChangePercent = quote.extendedChangePercent;
        } catch {
          // Extended prints are optional and must never fail a snapshot response.
        }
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
  ).slice(0, MAX_SYMBOLS);

  if (symbols.length === 0) {
    return apiErrorResponse('Provide symbols as a comma separated list.', 400);
  }

  const key = `v3:${extended ? 'x' : 'r'}:${symbols.join(',')}`;
  const now = Date.now();
  if (cache && cache.key === key && cache.expiresAt > now) {
    return NextResponse.json({ tickers: cache.entries });
  }

  const redisCached = await redisJsonCache.get<Ticker24Entry[]>(`stocks:snapshots:${key}`);
  if (redisCached) {
    cache = { key, expiresAt: now + CACHE_MS, entries: redisCached };
    return NextResponse.json({ tickers: redisCached });
  }

  const results = await Promise.allSettled(symbols.map((symbol) => loadSnapshot(symbol, now)));
  const entries = results
    .filter(
      (result): result is PromiseFulfilledResult<Ticker24Entry> => result.status === 'fulfilled',
    )
    .map((result) => result.value);

  if (extended) await attachExtendedQuotes(entries, now);

  if (entries.length === 0) {
    if (cache?.key === key) {
      return NextResponse.json({ tickers: cache.entries });
    }

    return apiErrorResponse('Failed to fetch stock snapshots.', 502);
  }

  cache = { key, expiresAt: now + CACHE_MS, entries };
  await redisJsonCache.set(`stocks:snapshots:${key}`, entries, CACHE_MS);
  return NextResponse.json({ tickers: entries });
}

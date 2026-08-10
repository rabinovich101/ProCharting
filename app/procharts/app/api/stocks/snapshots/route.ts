import { NextResponse } from 'next/server';
import { redisJsonCache } from '@/lib/redis-cache';
import {
  fetchYahooChartData,
  getMarketSession,
  getPreviousClose,
  isValidStockSymbol,
  normalizeStockSymbol,
  type MarketSession,
} from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_SYMBOLS = 50;
const CACHE_MS = 15_000;
const SNAPSHOT_LOOKBACK_MS = 5 * 24 * 60 * 60 * 1000;

interface Ticker24Entry {
  symbol: string;
  lastPrice: number;
  priceChange: number;
  priceChangePercent: number;
  highPrice: number;
  lowPrice: number;
  volume: number;
  quoteVolume: number;
  // Which session the exchange is in, so watchlist rows can say why a price is not
  // moving. The extended-hours *price* is not carried here: it needs an intraday
  // request per symbol, and the chart legend already gets it off the SSE relay.
  session: MarketSession;
}

let cache: { key: string; expiresAt: number; entries: Ticker24Entry[] } | null = null;

const loadSnapshot = async (symbol: string, now: number): Promise<Ticker24Entry> => {
  const chartData = await fetchYahooChartData(symbol, '1d', now, now - SNAPSHOT_LOOKBACK_MS);
  const latestCandle = chartData.candles[chartData.candles.length - 1];
  if (!latestCandle) throw new Error(`Yahoo Finance returned no snapshot for ${symbol}.`);

  const lastPrice = chartData.meta.regularMarketPrice ?? latestCandle.close;
  const previousClose =
    getPreviousClose(chartData.candles, chartData.meta.chartPreviousClose) ?? lastPrice;
  const highPrice = chartData.meta.regularMarketDayHigh ?? latestCandle.high;
  const lowPrice = chartData.meta.regularMarketDayLow ?? latestCandle.low;
  const volume = chartData.meta.regularMarketVolume ?? latestCandle.volume;
  const priceChange = lastPrice - previousClose;

  return {
    symbol,
    lastPrice,
    priceChange,
    priceChangePercent: previousClose ? (priceChange / previousClose) * 100 : 0,
    highPrice,
    lowPrice,
    volume,
    quoteVolume: lastPrice * volume,
    session: getMarketSession(chartData.meta.tradingWindows, now),
  };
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
    return NextResponse.json(
      { error: 'Provide symbols as a comma separated list.' },
      { status: 400 },
    );
  }

  const key = symbols.join(',');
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

  if (entries.length === 0) {
    if (cache?.key === key) {
      return NextResponse.json({ tickers: cache.entries });
    }

    return NextResponse.json(
      { error: 'Failed to fetch Yahoo Finance stock snapshots.' },
      { status: 502 },
    );
  }

  cache = { key, expiresAt: now + CACHE_MS, entries };
  await redisJsonCache.set(`stocks:snapshots:${key}`, entries, CACHE_MS);
  return NextResponse.json({ tickers: entries });
}

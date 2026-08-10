import { NextResponse } from 'next/server';
import { redisJsonCache } from '@/lib/redis-cache';

const BINANCE_FUTURES_EXCHANGE_INFO_URL = 'https://fapi.binance.com/fapi/v1/exchangeInfo';
const CACHE_SECONDS = 60 * 60;
const PERPETUAL_CONTRACT_TYPES = new Set(['PERPETUAL', 'TRADIFI_PERPETUAL']);

let tickerCache: { expiresAt: number; tickers: BinanceFuturesTicker[] } | null = null;

interface BinanceFuturesTicker {
  symbol: string;
  base: string;
  quote: string;
}

export async function GET() {
  const now = Date.now();

  if (tickerCache && tickerCache.expiresAt > now) {
    return createTickerResponse(tickerCache.tickers);
  }

  const redisCached = await redisJsonCache.get<BinanceFuturesTicker[]>('binance:futures:catalog');
  if (redisCached) {
    tickerCache = { expiresAt: now + CACHE_SECONDS * 1000, tickers: redisCached };
    return createTickerResponse(redisCached);
  }

  try {
    const response = await fetch(BINANCE_FUTURES_EXCHANGE_INFO_URL, {
      cache: 'no-store',
    });
    const data = await response.json();

    if (!response.ok) {
      return NextResponse.json(
        { error: data?.msg || 'Binance futures returned an error response.' },
        { status: response.status }
      );
    }

    const tickers = normalizeBinanceFuturesTickers(data);
    tickerCache = {
      expiresAt: now + CACHE_SECONDS * 1000,
      tickers,
    };
    await redisJsonCache.set('binance:futures:catalog', tickers, CACHE_SECONDS * 1000);

    return createTickerResponse(tickers);
  } catch {
    if (tickerCache) {
      return createTickerResponse(tickerCache.tickers);
    }

    return NextResponse.json({ error: 'Failed to fetch Binance futures tickers.' }, { status: 500 });
  }
}

const createTickerResponse = (tickers: BinanceFuturesTicker[]) =>
  NextResponse.json(
    { tickers },
    {
      headers: {
        'Cache-Control': `s-maxage=${CACHE_SECONDS}, stale-while-revalidate=${CACHE_SECONDS}`,
      },
    }
  );

const normalizeBinanceFuturesTickers = (payload: unknown): BinanceFuturesTicker[] => {
  if (!isRecord(payload) || !Array.isArray(payload.symbols)) {
    throw new Error('Binance futures returned an unexpected exchangeInfo payload.');
  }

  return payload.symbols
    .filter(isTradingPerpetualSymbol)
    .map((entry) => ({
      symbol: entry.symbol,
      base: entry.baseAsset,
      quote: entry.quoteAsset,
    }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
};

interface BinanceFuturesExchangeInfoSymbol {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  contractType?: string;
}

const isTradingPerpetualSymbol = (value: unknown): value is BinanceFuturesExchangeInfoSymbol =>
  isRecord(value) &&
  typeof value.symbol === 'string' &&
  typeof value.status === 'string' &&
  typeof value.baseAsset === 'string' &&
  typeof value.quoteAsset === 'string' &&
  value.status === 'TRADING' &&
  typeof value.contractType === 'string' &&
  PERPETUAL_CONTRACT_TYPES.has(value.contractType);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

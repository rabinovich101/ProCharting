import { NextResponse } from 'next/server';
import { redisJsonCache } from '@/lib/redis-cache';

const BINANCE_COINM_EXCHANGE_INFO_URL = 'https://dapi.binance.com/dapi/v1/exchangeInfo';
const CACHE_SECONDS = 60 * 60;

let tickerCache: { expiresAt: number; tickers: BinanceCoinMTicker[] } | null = null;

interface BinanceCoinMTicker {
  symbol: string;
  base: string;
  quote: string;
}

export async function GET() {
  const now = Date.now();

  if (tickerCache && tickerCache.expiresAt > now) {
    return createTickerResponse(tickerCache.tickers);
  }

  const redisCached = await redisJsonCache.get<BinanceCoinMTicker[]>('binance:coinm:catalog');
  if (redisCached) {
    tickerCache = { expiresAt: now + CACHE_SECONDS * 1000, tickers: redisCached };
    return createTickerResponse(redisCached);
  }

  try {
    const response = await fetch(BINANCE_COINM_EXCHANGE_INFO_URL, {
      cache: 'no-store',
    });
    const data = await response.json();

    if (!response.ok) {
      return NextResponse.json(
        { error: data?.msg || 'Binance COIN-M returned an error response.' },
        { status: response.status }
      );
    }

    const tickers = normalizeBinanceCoinMTickers(data);
    tickerCache = {
      expiresAt: now + CACHE_SECONDS * 1000,
      tickers,
    };
    await redisJsonCache.set('binance:coinm:catalog', tickers, CACHE_SECONDS * 1000);

    return createTickerResponse(tickers);
  } catch {
    if (tickerCache) {
      return createTickerResponse(tickerCache.tickers);
    }

    return NextResponse.json({ error: 'Failed to fetch Binance COIN-M tickers.' }, { status: 500 });
  }
}

const createTickerResponse = (tickers: BinanceCoinMTicker[]) =>
  NextResponse.json(
    { tickers },
    {
      headers: {
        'Cache-Control': `s-maxage=${CACHE_SECONDS}, stale-while-revalidate=${CACHE_SECONDS}`,
      },
    }
  );

const normalizeBinanceCoinMTickers = (payload: unknown): BinanceCoinMTicker[] => {
  if (!isRecord(payload) || !Array.isArray(payload.symbols)) {
    throw new Error('Binance COIN-M returned an unexpected exchangeInfo payload.');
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

interface BinanceCoinMExchangeInfoSymbol {
  symbol: string;
  contractStatus: string;
  baseAsset: string;
  quoteAsset: string;
  contractType?: string;
}

const isTradingPerpetualSymbol = (value: unknown): value is BinanceCoinMExchangeInfoSymbol =>
  isRecord(value) &&
  typeof value.symbol === 'string' &&
  typeof value.contractStatus === 'string' &&
  typeof value.baseAsset === 'string' &&
  typeof value.quoteAsset === 'string' &&
  value.contractStatus === 'TRADING' &&
  value.contractType === 'PERPETUAL';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

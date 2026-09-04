import { NextResponse } from 'next/server';
import { redisJsonCache } from '@/lib/redis-cache';
import { apiErrorResponse } from '@/lib/api-error';

const BYBIT_INSTRUMENTS_INFO_URL = 'https://api.bybit.com/v5/market/instruments-info';
const CACHE_SECONDS = 60 * 60;
const ALLOWED_CATEGORIES = new Set(['spot', 'linear', 'inverse']);
const PERPETUAL_CONTRACT_TYPES = new Set(['LinearPerpetual', 'InversePerpetual']);

const tickerCacheByCategory = new Map<string, { expiresAt: number; tickers: BybitTicker[] }>();

interface BybitTicker {
  symbol: string;
  base: string;
  quote: string;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const category = searchParams.get('category') || 'spot';

  if (!ALLOWED_CATEGORIES.has(category)) {
    return apiErrorResponse('Unsupported Bybit category.', 400);
  }

  const now = Date.now();
  const cached = tickerCacheByCategory.get(category);

  if (cached && cached.expiresAt > now) {
    return createTickerResponse(cached.tickers);
  }

  const redisCached = await redisJsonCache.get<BybitTicker[]>(`bybit:${category}:catalog`);
  if (redisCached) {
    tickerCacheByCategory.set(category, {
      expiresAt: now + CACHE_SECONDS * 1000,
      tickers: redisCached,
    });
    return createTickerResponse(redisCached);
  }

  try {
    const rawInstruments: unknown[] = [];
    let cursor: string | undefined;

    do {
      const url = new URL(BYBIT_INSTRUMENTS_INFO_URL);
      url.searchParams.set('category', category);
      url.searchParams.set('limit', '1000');
      if (cursor) {
        url.searchParams.set('cursor', cursor);
      }

      const response = await fetch(url, {
        cache: 'no-store',
      });
      const data = await response.json();

      if (!response.ok || data?.retCode !== 0) {
        return apiErrorResponse(
          data?.retMsg || 'Bybit returned an error response.',
          response.ok ? 502 : response.status
        );
      }

      if (!isRecord(data) || !isRecord(data.result) || !Array.isArray(data.result.list)) {
        throw new Error('Bybit returned an unexpected instruments-info payload.');
      }

      rawInstruments.push(...data.result.list);
      cursor = typeof data.result.nextPageCursor === 'string' ? data.result.nextPageCursor : undefined;
    } while (cursor);

    const tickers = normalizeBybitInstruments(rawInstruments, category);
    tickerCacheByCategory.set(category, {
      expiresAt: now + CACHE_SECONDS * 1000,
      tickers,
    });
    await redisJsonCache.set(`bybit:${category}:catalog`, tickers, CACHE_SECONDS * 1000);

    return createTickerResponse(tickers);
  } catch {
    if (cached) {
      return createTickerResponse(cached.tickers);
    }

    return apiErrorResponse('Failed to fetch Bybit tickers.', 500);
  }
}

const createTickerResponse = (tickers: BybitTicker[]) =>
  NextResponse.json(
    { tickers },
    {
      headers: {
        'Cache-Control': `s-maxage=${CACHE_SECONDS}, stale-while-revalidate=${CACHE_SECONDS}`,
      },
    }
  );

const normalizeBybitInstruments = (rawInstruments: unknown[], category: string): BybitTicker[] => {
  return rawInstruments
    .filter(isTradingInstrument)
    .filter((entry) => matchesCategory(entry, category))
    .map((entry) => ({
      symbol: entry.symbol,
      base: entry.baseCoin,
      quote: entry.quoteCoin,
    }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
};

interface BybitInstrument {
  symbol: string;
  status: string;
  baseCoin: string;
  quoteCoin: string;
  contractType?: string;
}

const isTradingInstrument = (value: unknown): value is BybitInstrument =>
  isRecord(value) &&
  typeof value.symbol === 'string' &&
  typeof value.status === 'string' &&
  typeof value.baseCoin === 'string' &&
  typeof value.quoteCoin === 'string' &&
  value.status === 'Trading';

const matchesCategory = (entry: BybitInstrument, category: string) =>
  category === 'spot' ? true : PERPETUAL_CONTRACT_TYPES.has(entry.contractType ?? '');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

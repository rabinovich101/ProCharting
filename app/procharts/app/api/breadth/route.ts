import { NextResponse } from 'next/server';

import { apiErrorResponse } from '@/lib/api-error';
import { screenBreadthConstituents } from '@/lib/backtesterScreen';
import {
  MARKET_BREADTH_TIMEFRAMES,
  findMarketBreadthSymbol,
  type MarketBreadthSymbol,
} from '@/lib/market-breadth';
import { fetchLakeBreadth, type LakeBreadthResult } from '@/lib/market-data';
import { redisJsonCache, setBoundedCacheEntry } from '@/lib/redis-cache';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The lake's `/breadth` ceiling. */
const MAX_BREADTH_BARS = 1_000;
const DEFAULT_BREADTH_BARS = 300;
/** The newest session moves as constituents' tails are stored; an older window does not. */
const LATEST_CACHE_MS = 60_000;
const HISTORY_CACHE_MS = 10 * 60_000;
/** One read aggregates hundreds of series, so it gets more time than a single candle read. */
const BREADTH_LAKE_TIMEOUT_MS = 25_000;
const MAX_SHARED_READS = 64;

class ConstituentsUnavailableError extends Error {}

const sharedReads = new Map<string, Promise<LakeBreadthResult | null>>();

const readBreadth = async (
  breadth: MarketBreadthSymbol,
  interval: string,
  limit: number,
  endTime: number,
): Promise<LakeBreadthResult | null> => {
  // Without a screen the lake still answers from the list it stored for the universe.
  const constituents = await screenBreadthConstituents(breadth.universeId).catch(() => null);
  const symbols = constituents?.length ? constituents.map(({ symbol }) => symbol) : undefined;
  const result = await fetchLakeBreadth({
    universe: breadth.universeId,
    symbols,
    period: breadth.period,
    interval,
    limit,
    endTime,
    timeoutMs: BREADTH_LAKE_TIMEOUT_MS,
  });
  if (!result && !symbols) throw new ConstituentsUnavailableError();
  return result;
};

/** Concurrent charts of one series share a read, and the result is cached in Redis. */
const readCachedBreadth = async (
  breadth: MarketBreadthSymbol,
  interval: string,
  limit: number,
  endTime: number | null,
): Promise<LakeBreadthResult | null> => {
  const key = `breadth:v1:${breadth.ticker}:${interval}:${limit}:${endTime ?? 'latest'}`;
  const cached = await redisJsonCache.get<LakeBreadthResult>(key);
  if (cached) return cached;

  let reading = sharedReads.get(key);
  if (!reading) {
    reading = readBreadth(breadth, interval, limit, endTime ?? Date.now()).then(async (result) => {
      if (result) {
        await redisJsonCache.set(
          key,
          result,
          endTime === null ? LATEST_CACHE_MS : HISTORY_CACHE_MS,
        );
      }
      return result;
    });
    setBoundedCacheEntry(sharedReads, key, reading, MAX_SHARED_READS);
    const clear = () => {
      if (sharedReads.get(key) === reading) sharedReads.delete(key);
    };
    reading.then(clear, clear);
  }
  return reading;
};

const parseEndTime = (value: string | null): number | null => {
  if (value === null) return null;
  const endTime = /^\d{1,16}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(endTime) || endTime <= 0) throw new Error('Invalid endTime.');
  return endTime;
};

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const breadth = findMarketBreadthSymbol(searchParams.get('symbol') ?? '');
  if (!breadth) return apiErrorResponse('Unknown market breadth symbol.', 400);

  const interval = searchParams.get('interval') ?? '1d';
  if (!MARKET_BREADTH_TIMEFRAMES.includes(interval)) {
    return apiErrorResponse(
      `${breadth.ticker} is built from daily closes and charts on 1D, 1W and 1M only.`,
      400,
    );
  }

  let endTime: number | null;
  try {
    endTime = parseEndTime(searchParams.get('endTime'));
  } catch (error) {
    return apiErrorResponse(error instanceof Error ? error.message : 'Invalid endTime.', 400);
  }

  const requestedLimit = Number(searchParams.get('limit') ?? DEFAULT_BREADTH_BARS);
  const limit = Math.max(
    1,
    Math.min(
      MAX_BREADTH_BARS,
      Math.floor(Number.isFinite(requestedLimit) ? requestedLimit : DEFAULT_BREADTH_BARS),
    ),
  );

  let result: LakeBreadthResult | null;
  try {
    result = await readCachedBreadth(breadth, interval, limit, endTime);
  } catch (error) {
    if (error instanceof ConstituentsUnavailableError) {
      return apiErrorResponse(`${breadth.ticker} constituents are unavailable right now.`, 503);
    }
    throw error;
  }
  request.signal.throwIfAborted();
  if (!result) return apiErrorResponse('Market breadth data is temporarily unavailable.', 503);

  return NextResponse.json(result.candles, {
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Breadth-Constituents': String(result.requested),
      ...(result.counted === null ? {} : { 'X-Breadth-Counted': String(result.counted) }),
    },
  });
}

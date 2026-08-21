import { NextResponse } from 'next/server';

import {
  hasOnlyValidStockEarningsCandidates,
  parseStockEarningsPayload,
  type StockEarningsEvent,
} from '@/features/chart/lib/earnings-events';
import { redisJsonCache, setBoundedCacheEntry } from '@/lib/redis-cache';
import { isValidStockSymbol, normalizeStockSymbol } from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FINNHUB_EARNINGS_URL = 'https://finnhub.io/api/v1/calendar/earnings';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 250;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CACHE_CONTROL = 's-maxage=21600, stale-while-revalidate=21600';
const MAX_DATE_RANGE_MS = 10 * 366 * 24 * 60 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 10_000;

interface EarningsCacheEntry {
  events: StockEarningsEvent[];
  expiresAt: number;
}

const cache = new Map<string, EarningsCacheEntry>();
const inFlightRequests = new Map<string, Promise<StockEarningsEvent[]>>();

class EarningsProviderError extends Error {
  constructor(readonly status: number) {
    super('Stock earnings service returned an error response.');
    this.name = 'EarningsProviderError';
  }
}

const isIsoDate = (value: string): boolean => {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
};

const isFinnhubEarningsPayload = (payload: unknown): payload is { earningsCalendar: unknown[] } =>
  typeof payload === 'object' &&
  payload !== null &&
  Array.isArray((payload as { earningsCalendar?: unknown }).earningsCalendar) &&
  hasOnlyValidStockEarningsCandidates(
    (payload as { earningsCalendar: unknown[] }).earningsCalendar,
  );

const eventsResponse = (events: StockEarningsEvent[]) =>
  NextResponse.json(
    { events },
    {
      headers: {
        'Cache-Control': CACHE_CONTROL,
      },
    },
  );

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = normalizeStockSymbol(searchParams.get('symbol') ?? '');
  const from = searchParams.get('from') ?? '';
  const to = searchParams.get('to') ?? '';

  const fromTimestamp = Date.parse(`${from}T00:00:00Z`);
  const toTimestamp = Date.parse(`${to}T00:00:00Z`);
  if (
    !isValidStockSymbol(symbol) ||
    !isIsoDate(from) ||
    !isIsoDate(to) ||
    from > to ||
    toTimestamp - fromTimestamp > MAX_DATE_RANGE_MS
  ) {
    return NextResponse.json({ error: 'Invalid stock earnings request.' }, { status: 400 });
  }

  const key = `${symbol}:${from}:${to}`;
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return eventsResponse(cached.events);

  const redisKey = `stocks:earnings:v1:${key}`;
  const redisCached = await redisJsonCache.get<unknown>(redisKey);
  if (Array.isArray(redisCached)) {
    const events = parseStockEarningsPayload({ events: redisCached }).filter(
      (event) => event.symbol === symbol && event.date >= from && event.date <= to,
    );
    setBoundedCacheEntry(cache, key, { events, expiresAt: now + CACHE_TTL_MS }, CACHE_MAX_ENTRIES);
    return eventsResponse(events);
  }

  const apiKey = process.env.FINNHUB_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      { error: 'Stock earnings data is not configured on the server.' },
      { status: 500 },
    );
  }

  try {
    let request = inFlightRequests.get(key);
    if (!request) {
      request = (async () => {
        const url = new URL(FINNHUB_EARNINGS_URL);
        url.searchParams.set('symbol', symbol);
        url.searchParams.set('from', from);
        url.searchParams.set('to', to);
        url.searchParams.set('token', apiKey);

        const response = await fetch(url, {
          cache: 'no-store',
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
        });
        if (!response.ok) throw new EarningsProviderError(response.status);

        const payload: unknown = await response.json();
        if (!isFinnhubEarningsPayload(payload)) {
          throw new Error('Stock earnings service returned an invalid response.');
        }
        const events = parseStockEarningsPayload(payload).filter(
          (event) => event.symbol === symbol && event.date >= from && event.date <= to,
        );
        setBoundedCacheEntry(
          cache,
          key,
          { events, expiresAt: Date.now() + CACHE_TTL_MS },
          CACHE_MAX_ENTRIES,
        );
        await redisJsonCache.set(redisKey, events, CACHE_TTL_MS);
        return events;
      })().finally(() => {
        inFlightRequests.delete(key);
      });
      inFlightRequests.set(key, request);
    }

    const events = await request;
    return eventsResponse(events);
  } catch (error) {
    if (cached) return eventsResponse(cached.events);
    if (error instanceof EarningsProviderError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: 'Failed to fetch stock earnings.' }, { status: 502 });
  }
}

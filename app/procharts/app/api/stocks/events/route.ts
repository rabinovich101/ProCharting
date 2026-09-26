import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-error';
import { admitAnonymousRequest } from '@/lib/anonymous-rate-limit';
import {
  createEmptyStockEvents,
  resolveStockEventsTarget,
  STOCK_EVENTS_FRESH_MS,
  stockEventsLoader,
} from '../stock-events';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/stocks/events?symbol=STOCK:NVDA (or the bare ticker NVDA)
 *
 * 200 `{ symbol, timeZone, earnings, dividends, splits, unavailable? }`. Dates are `YYYY-MM-DD` in
 * `timeZone` (the venue's exchange clock), ascending and de-duplicated. `unavailable` lists the
 * kinds whose upstream failed with nothing cached; their arrays are then empty. A venue without
 * corporate events answers with empty arrays and calls no upstream.
 * 400 for a symbol no venue accepts; 502 when every list is unavailable.
 */

// A shared cache may keep an answer only as long as the loader still counts its lists as fresh,
// so an event published upstream is not held back longer than STOCK_EVENTS_FRESH_MS.
const STALE_WHILE_REVALIDATE_SECONDS = 60;
const createCacheHeaders = (freshForMs: number) => {
  const freshSeconds = Math.floor(freshForMs / 1000);
  return {
    'Cache-Control':
      freshSeconds > 0
        ? `s-maxage=${freshSeconds}, stale-while-revalidate=${STALE_WHILE_REVALIDATE_SECONDS}`
        : 'no-store',
  };
};
// Per-IP ceiling for the path that can reach Yahoo and SEC EDGAR. Every chart tab with an
// event-anchored VWAP opens it, so an unknown address is admitted rather than pooled into one
// global bucket (the `stocks-stream` posture). The SEC spacer in ../stock-events.ts is what
// bounds upstream load when no trusted address exists.
const RATE_LIMIT_PER_MINUTE = 100;
const RATE_LIMIT_WINDOW_MS = 60_000;
const ADMISSION_LEASE_TTL_MS = 60_000;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const target = resolveStockEventsTarget(searchParams.get('symbol') ?? '');
  if (!target) {
    return apiErrorResponse('Invalid symbol.', 400);
  }
  if (target.ticker === null) {
    return NextResponse.json(createEmptyStockEvents(target), {
      headers: createCacheHeaders(STOCK_EVENTS_FRESH_MS),
    });
  }

  const admission = await admitAnonymousRequest(request, {
    group: 'stock-events',
    leaseTtlMs: ADMISSION_LEASE_TTL_MS,
    limit: RATE_LIMIT_PER_MINUTE,
    windowMs: RATE_LIMIT_WINDOW_MS,
    whenAddressUnknown: 'admit',
  });
  if (admission.status === 'rejected') return admission.response;

  try {
    const result = await stockEventsLoader.load(target);
    if (!result) {
      return apiErrorResponse('Corporate events are temporarily unavailable.', 502);
    }
    // A partial or stale answer carries freshForMs 0 and is not stored by a shared cache.
    return NextResponse.json(result.events, { headers: createCacheHeaders(result.freshForMs) });
  } finally {
    await admission.release();
  }
}

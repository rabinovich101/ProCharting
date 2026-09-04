import { NextResponse } from 'next/server';

import { screenUniverse } from '@/lib/backtesterScreen';
import {
  isUniverseIndexId,
  parseMarketCapFilter,
  type MarketCapFilter,
} from '@/lib/universeFilters';
import { apiErrorResponse } from '@/lib/api-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const QUERY_MAX_LENGTH = 64;

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const rawIndex = (params.get('index') ?? '').trim();
  const rawCapOp = (params.get('capOp') ?? '').trim();
  const rawCapValue = (params.get('capValue') ?? '').trim();
  const rawCapValueTo = (params.get('capValueTo') ?? '').trim();
  const query = (params.get('q') ?? '').trim().slice(0, QUERY_MAX_LENGTH).toUpperCase();

  if (rawIndex && !isUniverseIndexId(rawIndex)) {
    return apiErrorResponse(`Unknown index filter: ${rawIndex}.`, 400);
  }

  let cap: MarketCapFilter | null = null;
  if (rawCapOp || rawCapValue) {
    const parsed = parseMarketCapFilter(rawCapOp, rawCapValue, rawCapValueTo);
    if ('error' in parsed) return apiErrorResponse(parsed.error, 400);
    cap = parsed.filter;
  }

  if (!rawIndex && !cap) {
    return apiErrorResponse('Provide an index or a market cap condition to screen the universe.', 400);
  }

  let rows;
  try {
    rows = await screenUniverse(
      { cap, index: isUniverseIndexId(rawIndex) ? rawIndex : null },
      request.signal,
    );
  } catch {
    return apiErrorResponse('The symbol screening service is unavailable.', 503);
  }

  const items = query
    ? rows.filter(
        (row) => row.symbol.includes(query) || row.name.toUpperCase().includes(query),
      )
    : rows;

  return NextResponse.json(
    { items, total: rows.length, filteredTotal: items.length },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}

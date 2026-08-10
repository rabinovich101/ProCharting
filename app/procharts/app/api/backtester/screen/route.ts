import { NextResponse } from 'next/server';

import { screenUniverse } from '@/lib/backtesterScreen';
import { parseScannerNumber } from '@/lib/scanner';
import {
  isMarketCapOperator,
  isMarketCapRangeOperator,
  isUniverseIndexId,
  type MarketCapFilter,
} from '@/lib/universeFilters';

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
    return NextResponse.json({ error: `Unknown index filter: ${rawIndex}.` }, { status: 400 });
  }

  let cap: MarketCapFilter | null = null;
  if (rawCapOp || rawCapValue) {
    if (!isMarketCapOperator(rawCapOp)) {
      return NextResponse.json(
        { error: `Unknown market cap condition: ${rawCapOp}.` },
        { status: 400 },
      );
    }
    // Same K/M/B/T grammar the screener accepts, from the same parser.
    const value = parseScannerNumber(rawCapValue);
    if (value === null) {
      return NextResponse.json(
        { error: `Market cap value is not a number: ${rawCapValue}.` },
        { status: 400 },
      );
    }
    cap = { operator: rawCapOp, value };
    if (isMarketCapRangeOperator(rawCapOp)) {
      const valueTo = parseScannerNumber(rawCapValueTo);
      if (valueTo === null) {
        return NextResponse.json(
          { error: 'Between needs both a From and a To market cap.' },
          { status: 400 },
        );
      }
      // Tolerate reversed bounds rather than returning a silently empty set.
      cap = {
        operator: 'between',
        value: Math.min(value, valueTo),
        valueTo: Math.max(value, valueTo),
      };
    }
  }

  if (!rawIndex && !cap) {
    return NextResponse.json(
      { error: 'Provide an index or a market cap condition to screen the universe.' },
      { status: 400 },
    );
  }

  let rows;
  try {
    rows = await screenUniverse(
      { cap, index: isUniverseIndexId(rawIndex) ? rawIndex : null },
      request.signal,
    );
  } catch {
    return NextResponse.json(
      { error: 'The symbol screening service is unavailable.' },
      { status: 503 },
    );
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

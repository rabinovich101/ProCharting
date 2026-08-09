import { NextResponse } from 'next/server';

import { screenUniverse } from '@/lib/backtesterScreen';
import { isMarketCapBandId, isUniverseIndexId } from '@/lib/universeFilters';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const QUERY_MAX_LENGTH = 64;

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const rawIndex = (params.get('index') ?? '').trim();
  const rawCap = (params.get('cap') ?? '').trim();
  const query = (params.get('q') ?? '').trim().slice(0, QUERY_MAX_LENGTH).toUpperCase();

  if (rawIndex && !isUniverseIndexId(rawIndex)) {
    return NextResponse.json({ error: `Unknown index filter: ${rawIndex}.` }, { status: 400 });
  }
  if (rawCap && !isMarketCapBandId(rawCap)) {
    return NextResponse.json({ error: `Unknown market cap band: ${rawCap}.` }, { status: 400 });
  }
  if (!rawIndex && !rawCap) {
    return NextResponse.json(
      { error: 'Provide an index or a market cap band to screen the universe.' },
      { status: 400 },
    );
  }

  let rows;
  try {
    rows = await screenUniverse(
      {
        cap: isMarketCapBandId(rawCap) ? rawCap : null,
        index: isUniverseIndexId(rawIndex) ? rawIndex : null,
      },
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

import { NextResponse } from 'next/server';
import { isSupportedStockInterval, isValidStockSymbol, normalizeStockSymbol } from './_lib';
import { fetchLakeCandles, lakeVenueForSymbol } from '@/lib/market-data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const parseEndTime = (value: string | null) => {
  if (value === null) return Date.now();

  if (!/^\d{10,16}$/.test(value)) {
    throw new Error('Invalid endTime.');
  }

  const endTime = Number(value);
  if (!Number.isFinite(endTime)) {
    throw new Error('Invalid endTime.');
  }

  return endTime;
};

export async function GET(request: Request) {
  request.signal.throwIfAborted();
  const { searchParams } = new URL(request.url);
  const symbol = normalizeStockSymbol(searchParams.get('symbol') ?? '');
  const interval = searchParams.get('interval') ?? '1d';

  if (!isValidStockSymbol(symbol)) {
    return NextResponse.json({ error: 'Invalid stock symbol.' }, { status: 400 });
  }
  if (!isSupportedStockInterval(interval)) {
    return NextResponse.json({ error: 'Invalid stock interval.' }, { status: 400 });
  }

  let endTime: number;
  try {
    endTime = parseEndTime(searchParams.get('endTime'));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Invalid endTime.' },
      { status: 400 },
    );
  }

  const requestedLimit = Number(searchParams.get('limit') ?? '1000');
  const limit = Math.max(
    1,
    Math.min(5000, Math.floor(Number.isFinite(requestedLimit) ? requestedLimit : 1000)),
  );

  // The lake serves cached candles, imports missing ranges, and persists a live
  // tail revision before responding. Stock candle serving never bypasses it.
  const lakeCandles = await fetchLakeCandles({
    venue: lakeVenueForSymbol(symbol),
    symbol,
    interval,
    limit,
    endTime,
    refreshTail: searchParams.get('endTime') === null,
    signal: request.signal,
  });
  if (lakeCandles !== null) {
    return NextResponse.json(lakeCandles);
  }
  request.signal.throwIfAborted();
  return NextResponse.json(
    { error: 'Stock market data is temporarily unavailable.' },
    { status: 502 },
  );
}

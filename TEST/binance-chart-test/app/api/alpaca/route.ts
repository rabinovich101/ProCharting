import { NextResponse } from 'next/server';
import {
  ALPACA_DATA_BASE,
  OUR_TO_ALPACA_TIMEFRAME,
  STOCK_SYMBOL_PATTERN,
  getAlpacaHeaders,
  missingAlpacaCredentialsResponseBody,
} from './_lib';

// Alpaca defaults `start` to the beginning of the current day when omitted, which would
// starve daily/weekly/monthly requests of history. Use a fixed floor per granularity so
// `sort=desc&limit=1000` reliably returns "the most recent 1000 bars ending at `end`".
const INTRADAY_LOOKBACK_MS = 60 * 24 * 60 * 60 * 1000; // ~60 days
const DAILY_PLUS_LOOKBACK_MS = 5 * 365 * 24 * 60 * 60 * 1000; // ~5 years
const INTRADAY_INTERVALS = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h']);

export async function GET(request: Request) {
  const headers = getAlpacaHeaders();
  if (!headers) {
    return NextResponse.json(missingAlpacaCredentialsResponseBody(), { status: 500 });
  }

  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get('symbol') || '').toUpperCase();
  const interval = searchParams.get('interval') || '1d';
  const endTime = searchParams.get('endTime');

  if (!STOCK_SYMBOL_PATTERN.test(symbol)) {
    return NextResponse.json({ error: 'Invalid stock symbol.' }, { status: 400 });
  }

  const timeframe = OUR_TO_ALPACA_TIMEFRAME[interval];
  if (!timeframe) {
    return NextResponse.json({ error: 'Unsupported stock interval.' }, { status: 400 });
  }

  if (endTime && !/^\d{10,16}$/.test(endTime)) {
    return NextResponse.json({ error: 'Invalid endTime.' }, { status: 400 });
  }

  try {
    const end = endTime ? new Date(Number(endTime)) : new Date();
    const lookbackMs = INTRADAY_INTERVALS.has(interval) ? INTRADAY_LOOKBACK_MS : DAILY_PLUS_LOOKBACK_MS;
    const start = new Date(end.getTime() - lookbackMs);

    const url = new URL(`${ALPACA_DATA_BASE}/v2/stocks/${symbol}/bars`);
    url.searchParams.set('timeframe', timeframe);
    url.searchParams.set('limit', '1000');
    url.searchParams.set('feed', 'iex');
    url.searchParams.set('sort', 'desc');
    url.searchParams.set('start', start.toISOString());
    url.searchParams.set('end', end.toISOString());

    const response = await fetch(url, { headers, cache: 'no-store' });
    const data = await response.json();

    if (!response.ok) {
      return NextResponse.json(
        { error: data?.message || 'Alpaca returned an error response.' },
        { status: response.status }
      );
    }

    const bars = Array.isArray(data?.bars) ? data.bars : [];
    const candles = bars
      .slice()
      .reverse()
      .map((bar: { t: string; o: number; h: number; l: number; c: number; v: number }) => [
        Date.parse(bar.t),
        bar.o,
        bar.h,
        bar.l,
        bar.c,
        bar.v,
      ]);

    return NextResponse.json(candles);
  } catch {
    return NextResponse.json({ error: 'Failed to fetch data' }, { status: 500 });
  }
}

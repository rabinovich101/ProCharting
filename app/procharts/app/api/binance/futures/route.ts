import { NextResponse } from 'next/server';

import {
  fetchUpstreamKlines,
  resolveKlinesCacheMs,
  upstreamErrorMessage,
} from '@/lib/crypto-klines-upstream';

const ALLOWED_INTERVALS = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M']);

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  const interval = searchParams.get('interval') || '1m';
  const limit = searchParams.get('limit') || '100';
  const endTime = searchParams.get('endTime');

  if (!/^[A-Z0-9]{3,24}$/.test(symbol)) {
    return NextResponse.json({ error: 'Invalid Binance futures symbol.' }, { status: 400 });
  }

  if (!ALLOWED_INTERVALS.has(interval)) {
    return NextResponse.json({ error: 'Unsupported Binance futures interval.' }, { status: 400 });
  }

  if (endTime && !/^\d{10,16}$/.test(endTime)) {
    return NextResponse.json({ error: 'Invalid Binance futures endTime.' }, { status: 400 });
  }

  try {
    const url = new URL('https://fapi.binance.com/fapi/v1/klines');
    url.searchParams.set('symbol', symbol);
    url.searchParams.set('interval', interval);
    url.searchParams.set('limit', limit);
    if (endTime) {
      url.searchParams.set('endTime', endTime);
    }

    const upstream = await fetchUpstreamKlines(url.toString(), {
      signal: request.signal,
      cacheMs: resolveKlinesCacheMs(endTime),
    });
    const data = upstream.payload;

    if (!upstream.ok) {
      return NextResponse.json(
        {
          error:
            upstreamErrorMessage(data) ?? 'Binance futures returned an error response.',
        },
        { status: upstream.status }
      );
    }

    if (!Array.isArray(data)) {
      return NextResponse.json({ error: 'Binance futures returned an unexpected payload.' }, { status: 502 });
    }

    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch data' }, { status: 500 });
  }
}

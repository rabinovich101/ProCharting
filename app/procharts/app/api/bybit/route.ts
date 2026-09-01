import { NextResponse } from 'next/server';

import {
  fetchUpstreamKlines,
  resolveKlinesCacheMs,
  upstreamErrorMessage,
} from '@/lib/crypto-klines-upstream';

const OUR_TO_BYBIT_INTERVAL: Record<string, string> = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '4h': '240',
  '8h': '480',
  '12h': '720',
  '1d': 'D',
  '1w': 'W',
  '1M': 'M',
};

const ALLOWED_CATEGORIES = new Set(['spot', 'linear', 'inverse']);

/** Bybit signals application failures with retCode inside an HTTP 200. */
const isBybitSuccess = (payload: unknown): boolean =>
  typeof payload === 'object' &&
  payload !== null &&
  (payload as { retCode?: unknown }).retCode === 0;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  const interval = searchParams.get('interval') || '1m';
  const limit = searchParams.get('limit') || '100';
  const category = searchParams.get('category') || 'spot';
  const endTime = searchParams.get('endTime');

  if (!/^[A-Z0-9]{3,24}$/.test(symbol)) {
    return NextResponse.json({ error: 'Invalid Bybit symbol.' }, { status: 400 });
  }

  if (endTime && !/^\d{10,16}$/.test(endTime)) {
    return NextResponse.json({ error: 'Invalid Bybit endTime.' }, { status: 400 });
  }

  if (!ALLOWED_CATEGORIES.has(category)) {
    return NextResponse.json({ error: 'Unsupported Bybit category.' }, { status: 400 });
  }

  const bybitInterval = OUR_TO_BYBIT_INTERVAL[interval];

  if (!bybitInterval) {
    return NextResponse.json({ error: 'Unsupported Bybit interval.' }, { status: 400 });
  }

  try {
    const url = new URL('https://api.bybit.com/v5/market/kline');
    url.searchParams.set('category', category);
    url.searchParams.set('symbol', symbol);
    url.searchParams.set('interval', bybitInterval);
    url.searchParams.set('limit', limit);
    if (endTime) {
      url.searchParams.set('end', endTime);
    }

    const upstream = await fetchUpstreamKlines(url.toString(), {
      signal: request.signal,
      cacheMs: resolveKlinesCacheMs(endTime),
      // Bybit reports application errors inside a 200, so HTTP status alone
      // would pin a failed body for the whole TTL.
      isCacheable: (result) => result.ok && isBybitSuccess(result.payload),
    });
    const data = upstream.payload;

    if (!upstream.ok || !isBybitSuccess(data)) {
      return NextResponse.json(
        { error: upstreamErrorMessage(data) ?? 'Bybit returned an error response.' },
        { status: upstream.ok ? 502 : upstream.status }
      );
    }

    const list = (data as { result?: { list?: unknown } }).result?.list;

    if (!Array.isArray(list)) {
      return NextResponse.json({ error: 'Bybit returned an unexpected payload.' }, { status: 502 });
    }

    return NextResponse.json([...list].reverse());
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch data' }, { status: 500 });
  }
}

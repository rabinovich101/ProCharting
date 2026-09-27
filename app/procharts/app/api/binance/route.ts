import { NextResponse } from 'next/server';

import {
  fetchUpstreamKlines,
  resolveKlinesCacheMs,
  upstreamErrorMessage,
} from '@/lib/crypto-klines-upstream';
import { apiErrorResponse } from '@/lib/api-error';

const ALLOWED_INTERVALS = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M']);

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  const interval = searchParams.get('interval') || '1m';
  const limit = searchParams.get('limit') || '100';
  const endTime = searchParams.get('endTime');

  // `\p{Lo}` admits Binance's CJK listings (牛来USDT). Those letters are caseless, so the
  // `.toUpperCase()` above still folds every accepted string. The bounds are the TRADING
  // spot listings measured on exchangeInfo 2026-09-27: 3 (REU; BTCU, 币安人生U) to 15 code points.
  if (!/^[A-Z0-9\p{Lo}]{3,16}$/u.test(symbol)) {
    return apiErrorResponse('Invalid Binance symbol.', 400);
  }

  if (!ALLOWED_INTERVALS.has(interval)) {
    return apiErrorResponse('Unsupported Binance interval.', 400);
  }

  if (endTime && !/^\d{10,16}$/.test(endTime)) {
    return apiErrorResponse('Invalid Binance endTime.', 400);
  }

  try {
    const url = new URL('https://api.binance.com/api/v3/klines');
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
      return apiErrorResponse(upstreamErrorMessage(data) ?? 'Binance returned an error response.', upstream.status);
    }

    if (!Array.isArray(data)) {
      return apiErrorResponse('Binance returned an unexpected payload.', 502);
    }

    return NextResponse.json(data);
  } catch (error) {
    return apiErrorResponse('Failed to fetch data', 500);
  }
}

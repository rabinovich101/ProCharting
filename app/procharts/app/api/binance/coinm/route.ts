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
  const symbol = (searchParams.get('symbol') || 'BTCUSD_PERP').toUpperCase();
  const interval = searchParams.get('interval') || '1m';
  const limit = searchParams.get('limit') || '100';
  const endTime = searchParams.get('endTime');

  if (!/^[A-Z0-9_]{3,24}$/.test(symbol)) {
    return apiErrorResponse('Invalid Binance COIN-M symbol.', 400);
  }

  if (!ALLOWED_INTERVALS.has(interval)) {
    return apiErrorResponse('Unsupported Binance COIN-M interval.', 400);
  }

  if (endTime && !/^\d{10,16}$/.test(endTime)) {
    return apiErrorResponse('Invalid Binance COIN-M endTime.', 400);
  }

  try {
    const url = new URL('https://dapi.binance.com/dapi/v1/klines');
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
      return apiErrorResponse(upstreamErrorMessage(data) ?? 'Binance COIN-M returned an error response.', upstream.status);
    }

    if (!Array.isArray(data)) {
      return apiErrorResponse('Binance COIN-M returned an unexpected payload.', 502);
    }

    return NextResponse.json(data);
  } catch (error) {
    return apiErrorResponse('Failed to fetch data', 500);
  }
}

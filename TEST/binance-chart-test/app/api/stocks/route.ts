import { NextResponse } from 'next/server';
import {
  fetchYahooChartData,
  isValidStockSymbol,
  limitCandles,
  normalizeStockSymbol,
} from './_lib';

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
  const { searchParams } = new URL(request.url);
  const symbol = normalizeStockSymbol(searchParams.get('symbol') ?? '');
  const interval = searchParams.get('interval') ?? '1d';

  if (!isValidStockSymbol(symbol)) {
    return NextResponse.json({ error: 'Invalid stock symbol.' }, { status: 400 });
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
  const limit = Number.isFinite(requestedLimit) ? requestedLimit : 1000;

  try {
    const chartData = await fetchYahooChartData(symbol, interval, endTime);
    const candles = limitCandles(chartData.candles, limit);
    return NextResponse.json(
      candles.map((candle) => [
        candle.time,
        candle.open,
        candle.high,
        candle.low,
        candle.close,
        candle.volume,
      ]),
    );
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Failed to fetch Yahoo Finance stock data.',
      },
      { status: 502 },
    );
  }
}

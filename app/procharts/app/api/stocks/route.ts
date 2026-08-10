import { NextResponse } from 'next/server';
import {
  fetchAlpacaIntradayCandles,
  fetchYahooChartData,
  isValidStockSymbol,
  limitCandles,
  normalizeStockSymbol,
  supportsAlpacaIntradayHistory,
} from './_lib';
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

  // Market-data lake first: it serves cached candles and backfills the missing
  // ranges upstream itself. A null answer (lake down/unconfigured/error) falls
  // through to the direct providers below — the pre-lake behavior.
  const lakeCandles = await fetchLakeCandles({
    venue: lakeVenueForSymbol(symbol),
    symbol,
    interval,
    limit,
    endTime,
    signal: request.signal,
  });
  if (lakeCandles !== null) {
    return NextResponse.json(lakeCandles);
  }
  request.signal.throwIfAborted();

  try {
    if (supportsAlpacaIntradayHistory(symbol, interval)) {
      try {
        const alpacaCandles = await fetchAlpacaIntradayCandles(
          symbol,
          interval,
          endTime,
          limit,
          request.signal,
        );
        if (alpacaCandles !== null) {
          return NextResponse.json(
            limitCandles(alpacaCandles, limit).map((candle) => [
              candle.time,
              candle.open,
              candle.high,
              candle.low,
              candle.close,
              candle.volume,
            ]),
          );
        }
      } catch {
        request.signal.throwIfAborted();
        // Yahoo remains the credential-free fallback for temporary Alpaca failures.
      }
    }

    const chartData = await fetchYahooChartData(symbol, interval, endTime, undefined, {
      signal: request.signal,
    });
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
    request.signal.throwIfAborted();
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Failed to fetch Yahoo Finance stock data.',
      },
      { status: 502 },
    );
  }
}

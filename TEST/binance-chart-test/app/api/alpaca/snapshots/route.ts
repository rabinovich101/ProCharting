import { NextResponse } from 'next/server';
import {
  ALPACA_DATA_BASE,
  STOCK_SYMBOL_PATTERN,
  getAlpacaHeaders,
  missingAlpacaCredentialsResponseBody,
} from '../_lib';

const MAX_SYMBOLS = 50;
const CACHE_MS = 4000;

interface Ticker24Entry {
  symbol: string;
  lastPrice: number;
  priceChange: number;
  priceChangePercent: number;
  highPrice: number;
  lowPrice: number;
  volume: number;
  quoteVolume: number;
}

interface AlpacaBar {
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

interface AlpacaSnapshot {
  latestTrade?: { p: number };
  dailyBar?: AlpacaBar;
  prevDailyBar?: AlpacaBar;
}

let cache: { key: string; expiresAt: number; entries: Ticker24Entry[] } | null = null;

export async function GET(request: Request) {
  const headers = getAlpacaHeaders();
  if (!headers) {
    return NextResponse.json(missingAlpacaCredentialsResponseBody(), { status: 500 });
  }

  const { searchParams } = new URL(request.url);
  const symbols = Array.from(
    new Set(
      (searchParams.get('symbols') ?? '')
        .split(',')
        .map((symbol) => symbol.trim().toUpperCase())
        .filter((symbol) => STOCK_SYMBOL_PATTERN.test(symbol))
    )
  ).slice(0, MAX_SYMBOLS);

  if (symbols.length === 0) {
    return NextResponse.json({ error: 'Provide symbols as a comma separated list.' }, { status: 400 });
  }

  const key = symbols.join(',');
  const now = Date.now();

  if (cache && cache.key === key && cache.expiresAt > now) {
    return NextResponse.json({ tickers: cache.entries });
  }

  try {
    const url = new URL(`${ALPACA_DATA_BASE}/v2/stocks/snapshots`);
    url.searchParams.set('symbols', symbols.join(','));
    url.searchParams.set('feed', 'iex');

    const response = await fetch(url, { headers, cache: 'no-store' });
    const data = await response.json();

    if (!response.ok) {
      return NextResponse.json(
        { error: data?.message || 'Alpaca returned an error response.' },
        { status: response.status }
      );
    }

    const snapshots: Record<string, AlpacaSnapshot> = data ?? {};
    const entries: Ticker24Entry[] = Object.entries(snapshots).map(([symbol, snapshot]) => {
      const lastPrice = snapshot?.latestTrade?.p ?? snapshot?.dailyBar?.c ?? 0;
      const prevClose = snapshot?.prevDailyBar?.c ?? lastPrice;
      const priceChange = lastPrice - prevClose;

      return {
        symbol,
        lastPrice,
        priceChange,
        priceChangePercent: prevClose ? (priceChange / prevClose) * 100 : 0,
        highPrice: snapshot?.dailyBar?.h ?? lastPrice,
        lowPrice: snapshot?.dailyBar?.l ?? lastPrice,
        volume: snapshot?.dailyBar?.v ?? 0,
        quoteVolume: 0,
      };
    });

    cache = { key, expiresAt: now + CACHE_MS, entries };

    return NextResponse.json({ tickers: entries });
  } catch {
    if (cache && cache.key === key) {
      return NextResponse.json({ tickers: cache.entries });
    }

    return NextResponse.json({ error: 'Failed to fetch Alpaca snapshots.' }, { status: 502 });
  }
}

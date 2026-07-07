import { NextResponse } from 'next/server';
import { ALPACA_TRADING_BASE, getAlpacaHeaders, missingAlpacaCredentialsResponseBody } from '../_lib';

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour — the asset list is large and rarely changes
const MAX_RESULTS = 30;

interface StockAsset {
  symbol: string;
  name: string;
  exchange: string;
}

interface AlpacaAsset {
  symbol: string;
  name: string;
  exchange: string;
  tradable: boolean;
  status: string;
}

let assetCache: { fetchedAt: number; assets: StockAsset[] } | null = null;

async function loadAssets(): Promise<StockAsset[]> {
  const now = Date.now();
  if (assetCache && assetCache.fetchedAt + CACHE_TTL_MS > now) {
    return assetCache.assets;
  }

  const headers = getAlpacaHeaders();
  if (!headers) {
    throw new Error('missing-credentials');
  }

  const url = new URL(`${ALPACA_TRADING_BASE}/v2/assets`);
  url.searchParams.set('status', 'active');
  url.searchParams.set('asset_class', 'us_equity');

  const response = await fetch(url, { headers, cache: 'no-store' });
  if (!response.ok) {
    if (assetCache) return assetCache.assets;
    throw new Error(`alpaca-assets-${response.status}`);
  }

  const data: AlpacaAsset[] = await response.json();
  const assets: StockAsset[] = (Array.isArray(data) ? data : [])
    .filter((asset) => asset.tradable)
    .map((asset) => ({ symbol: asset.symbol, name: asset.name, exchange: asset.exchange }));

  assetCache = { fetchedAt: now, assets };
  return assets;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = (searchParams.get('q') ?? '').trim();

  if (query.length === 0) {
    return NextResponse.json({ results: [] });
  }

  try {
    const assets = await loadAssets();
    const upperQuery = query.toUpperCase();
    const lowerQuery = query.toLowerCase();

    const bySymbolPrefix: StockAsset[] = [];
    const byNameMatch: StockAsset[] = [];

    for (const asset of assets) {
      if (asset.symbol.startsWith(upperQuery)) {
        bySymbolPrefix.push(asset);
      } else if (asset.name.toLowerCase().includes(lowerQuery)) {
        byNameMatch.push(asset);
      }

      if (bySymbolPrefix.length >= MAX_RESULTS) break;
    }

    const results = [...bySymbolPrefix, ...byNameMatch].slice(0, MAX_RESULTS);

    return NextResponse.json({ results });
  } catch (error) {
    if (error instanceof Error && error.message === 'missing-credentials') {
      return NextResponse.json(missingAlpacaCredentialsResponseBody(), { status: 500 });
    }

    return NextResponse.json({ error: 'Failed to search stock symbols.' }, { status: 502 });
  }
}

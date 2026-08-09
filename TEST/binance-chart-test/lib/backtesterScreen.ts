import 'server-only';

import { redisJsonCache } from '@/lib/redis-cache';
import { findMarketCapBand, type MarketCapBandId, type UniverseIndexId } from '@/lib/universeFilters';

const TRADINGVIEW_SCAN_URL = 'https://scanner.tradingview.com/america/scan';
const SCREEN_CACHE_MS = 10 * 60_000;
const SCREEN_MAX_ROWS = 4_000;

/**
 * The service catalog validates symbols against this pattern
 * (`services/market-data/src/universe.ts`); anything TradingView returns that
 * cannot survive it would be rejected by the run endpoint anyway.
 */
const SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.^-]{0,29}$/;

const TRADINGVIEW_SYMBOLSETS: Partial<Record<UniverseIndexId, string>> = {
  sp500: 'SYML:SP;SPX',
  nasdaq100: 'SYML:NASDAQ;NDX',
  russell2000: 'SYML:TVC;RUT',
  russell3000: 'SYML:TVC;RUA',
};

export interface ScreenedSecurity {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
  marketCap: number;
}

interface ScreenRequest {
  index: UniverseIndexId | null;
  cap: MarketCapBandId | null;
}

interface CachedScreen {
  expiresAt: number;
  rows: ScreenedSecurity[];
}

const memoryCache = new Map<string, CachedScreen>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * TradingView writes class shares with a dot (`BRK.B`); the backtest universe
 * and the upstream candle provider are Yahoo-normalized (`BRK-B`).
 */
const normalizeSymbol = (value: string) => value.trim().toUpperCase().replaceAll('.', '-');

const buildScanBody = ({ index, cap }: ScreenRequest) => {
  const filter: Array<Record<string, unknown>> = [];
  const symbolset = index ? TRADINGVIEW_SYMBOLSETS[index] : undefined;

  if (!symbolset) {
    // `nasdaq` means every Nasdaq-listed stock, and a bare cap filter means the
    // whole US market — both are exchange/type filters rather than an index set.
    filter.push({ left: 'type', operation: 'equal', right: 'stock' });
    if (index === 'nasdaq') filter.push({ left: 'exchange', operation: 'equal', right: 'NASDAQ' });
  }

  const band = cap ? findMarketCapBand(cap) : undefined;
  if (band?.min !== undefined) {
    filter.push({ left: 'market_cap_basic', operation: 'egreater', right: band.min });
  }
  if (band?.max !== undefined) {
    filter.push({ left: 'market_cap_basic', operation: 'less', right: band.max });
  }

  return {
    ...(symbolset ? { symbols: { symbolset: [symbolset] } } : { markets: ['america'] }),
    filter,
    options: { lang: 'en' },
    columns: ['name', 'description', 'market_cap_basic', 'exchange'],
    sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
    range: [0, SCREEN_MAX_ROWS],
  };
};

const normalizeScanRows = (payload: unknown): ScreenedSecurity[] => {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('TradingView returned an unexpected scanner payload.');
  }

  const seen = new Set<string>();
  const rows: ScreenedSecurity[] = [];
  for (const entry of payload.data) {
    if (!isRecord(entry) || !Array.isArray(entry.d)) continue;
    const [rawSymbol, rawName, rawCap, rawExchange] = entry.d;
    if (typeof rawSymbol !== 'string') continue;
    const symbol = normalizeSymbol(rawSymbol);
    if (!SYMBOL_PATTERN.test(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);
    rows.push({
      symbol,
      name: typeof rawName === 'string' && rawName ? rawName : symbol,
      exchange: typeof rawExchange === 'string' && rawExchange ? rawExchange : 'US',
      type: 'Common stock',
      marketCap: typeof rawCap === 'number' && Number.isFinite(rawCap) ? rawCap : 0,
    });
  }
  return rows;
};

const fetchScreen = async (request: ScreenRequest, signal?: AbortSignal) => {
  const response = await fetch(TRADINGVIEW_SCAN_URL, {
    body: JSON.stringify(buildScanBody(request)),
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal,
  });
  if (!response.ok) throw new Error(`TradingView scanner returned HTTP ${response.status}.`);
  return normalizeScanRows(await response.json());
};

/**
 * Cached per index × band, mirroring the screener's `withCachedRows`: an
 * in-process map in front of Redis, and the stale copy is served when the
 * upstream fails rather than surfacing an error the user cannot act on.
 */
export const screenUniverse = async (
  request: ScreenRequest,
  signal?: AbortSignal,
): Promise<ScreenedSecurity[]> => {
  const key = `backtester:screen:${request.index ?? 'all'}:${request.cap ?? 'all'}`;
  const now = Date.now();
  const cached = memoryCache.get(key);
  if (cached && cached.expiresAt > now) return cached.rows;

  const redisCached = await redisJsonCache.get<ScreenedSecurity[]>(key);
  if (redisCached) {
    memoryCache.set(key, { expiresAt: now + SCREEN_CACHE_MS, rows: redisCached });
    return redisCached;
  }

  try {
    const rows = await fetchScreen(request, signal);
    memoryCache.set(key, { expiresAt: now + SCREEN_CACHE_MS, rows });
    await redisJsonCache.set(key, rows, SCREEN_CACHE_MS);
    return rows;
  } catch (error) {
    if (cached) return cached.rows;
    throw error;
  }
};

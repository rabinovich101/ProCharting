import 'server-only';

import type { MarketBreadthUniverseId } from '@/lib/market-breadth';
import { redisJsonCache } from '@/lib/redis-cache';
import type { MarketCapFilter, MarketCapOperator, UniverseIndexId } from '@/lib/universeFilters';

const TRADINGVIEW_SCAN_URL = 'https://scanner.tradingview.com/america/scan';
const SCREEN_CACHE_MS = 10 * 60_000;
const SCREEN_MAX_ROWS = 4_000;
/** The value side of the cap filter is free text, so bound the in-process map. */
const SCREEN_CACHE_MAX_ENTRIES = 64;

/** Scanner condition -> TradingView scanner operation. */
const TRADINGVIEW_CAP_OPERATIONS: Record<Exclude<MarketCapOperator, 'between'>, string> = {
  gt: 'greater',
  gte: 'egreater',
  lt: 'less',
  lte: 'eless',
  eq: 'equal',
};

/**
 * The service catalog validates symbols against this pattern
 * (`services/market-data/src/universe.ts`); anything TradingView returns that
 * cannot survive it would be rejected by the run endpoint anyway.
 */
const SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.^-]{0,29}$/;

/** The backtester's universes plus the indexes only market breadth screens. */
export type ScreenIndexId = UniverseIndexId | MarketBreadthUniverseId;

// Every breadth universe must name its list: without one, `buildScanBody` falls back to the
// whole US market, which the lake's breadth read rejects as too many symbols.
const TRADINGVIEW_SYMBOLSETS: Partial<Record<ScreenIndexId, string>> &
  Record<MarketBreadthUniverseId, string> = {
  sp500: 'SYML:SP;SPX',
  sp400: 'SYML:SP;MID',
  sp600: 'SYML:SP;SP600',
  sp100: 'SYML:SP;OEX',
  djia: 'SYML:DJ;DJI',
  djta: 'SYML:DJ;DJT',
  djua: 'SYML:DJ;DJU',
  djca: 'SYML:DJ;DJA',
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
  index: ScreenIndexId | null;
  cap: MarketCapFilter | null;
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

  if (cap) {
    filter.push(
      cap.operator === 'between'
        ? {
            left: 'market_cap_basic',
            operation: 'in_range',
            right: [cap.value, cap.valueTo ?? cap.value],
          }
        : {
            left: 'market_cap_basic',
            operation: TRADINGVIEW_CAP_OPERATIONS[cap.operator],
            right: cap.value,
          },
    );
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

/** Insertion-ordered eviction — the value side of a cap filter is free text. */
const rememberScreen = (key: string, rows: ScreenedSecurity[], now: number) => {
  memoryCache.delete(key);
  memoryCache.set(key, { expiresAt: now + SCREEN_CACHE_MS, rows });
  while (memoryCache.size > SCREEN_CACHE_MAX_ENTRIES) {
    const oldest = memoryCache.keys().next();
    if (oldest.done) break;
    memoryCache.delete(oldest.value);
  }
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
  const cap = request.cap;
  const capKey = cap ? `${cap.operator}:${cap.value}:${cap.valueTo ?? ''}` : 'all';
  const key = `backtester:screen:${request.index ?? 'all'}:${capKey}`;
  const now = Date.now();
  const cached = memoryCache.get(key);
  if (cached && cached.expiresAt > now) return cached.rows;

  const redisCached = await redisJsonCache.get<ScreenedSecurity[]>(key);
  if (redisCached) {
    rememberScreen(key, redisCached, now);
    return redisCached;
  }

  try {
    const rows = await fetchScreen(request, signal);
    rememberScreen(key, rows, now);
    await redisJsonCache.set(key, rows, SCREEN_CACHE_MS);
    return rows;
  } catch (error) {
    if (cached) return cached.rows;
    throw error;
  }
};

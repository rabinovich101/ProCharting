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

const TRADINGVIEW_SYMBOLSETS: Partial<Record<UniverseIndexId, string>> = {
  sp500: 'SYML:SP;SPX',
  nasdaq100: 'SYML:NASDAQ;NDX',
  russell2000: 'SYML:TVC;RUT',
  russell3000: 'SYML:TVC;RUA',
};

/** The lake accepts up to 8,000 members per breadth universe; MM needs more than 4,000. */
const BREADTH_SCREEN_MAX_ROWS = 8_000;

// Each list is fetched on its own and the results are unioned. The Russell 3000 is the Russell
// 1000 plus the Russell 2000 by construction, and TradingView's own RUA list (the backtester's
// russell3000) can return fewer names than that union.
const BREADTH_SYMBOLSETS: Record<
  Exclude<MarketBreadthUniverseId, 'us-stocks'>,
  readonly string[]
> = {
  sp500: ['SYML:SP;SPX'],
  sp400: ['SYML:SP;MID'],
  sp600: ['SYML:SP;SP600'],
  nasdaq100: ['SYML:NASDAQ;NDX'],
  sp100: ['SYML:SP;OEX'],
  djia: ['SYML:DJ;DJI'],
  djta: ['SYML:DJ;DJT'],
  djua: ['SYML:DJ;DJU'],
  djca: ['SYML:DJ;DJA'],
  russell1000: ['SYML:TVC;RUI'],
  russell2000: ['SYML:TVC;RUT'],
  russell3000: ['SYML:TVC;RUI', 'SYML:TVC;RUT'],
};

// MM has no index list. It approximates Barchart's all-stocks universe: primary US listings of
// common stock (ADRs are type `dr`, so they drop out) above $2 at today's price.
const US_STOCKS_FILTER = [
  { left: 'type', operation: 'equal', right: 'stock' },
  { left: 'typespecs', operation: 'has', right: ['common'] },
  { left: 'exchange', operation: 'in_range', right: ['NYSE', 'NASDAQ', 'AMEX'] },
  { left: 'is_primary', operation: 'equal', right: true },
  { left: 'close', operation: 'greater', right: 2 },
];

export interface ScreenedSecurity {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
  marketCap: number;
}

interface ScreenRequest {
  index: UniverseIndexId | null;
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

const postScan = async (body: object, signal?: AbortSignal): Promise<unknown> => {
  const response = await fetch(TRADINGVIEW_SCAN_URL, {
    body: JSON.stringify(body),
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    signal,
  });
  if (!response.ok) throw new Error(`TradingView scanner returned HTTP ${response.status}.`);
  return response.json();
};

const fetchScreen = async (request: ScreenRequest, signal?: AbortSignal) =>
  normalizeScanRows(await postScan(buildScanBody(request), signal));

const readCachedScreen = async (
  key: string,
  fetchRows: () => Promise<ScreenedSecurity[]>,
): Promise<ScreenedSecurity[]> => {
  const now = Date.now();
  const cached = memoryCache.get(key);
  if (cached && cached.expiresAt > now) return cached.rows;

  const redisCached = await redisJsonCache.get<ScreenedSecurity[]>(key);
  if (redisCached) {
    rememberScreen(key, redisCached, now);
    return redisCached;
  }

  try {
    const rows = await fetchRows();
    rememberScreen(key, rows, now);
    await redisJsonCache.set(key, rows, SCREEN_CACHE_MS);
    return rows;
  } catch (error) {
    if (cached) return cached.rows;
    throw error;
  }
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
  return readCachedScreen(key, () => fetchScreen(request, signal));
};

const buildBreadthScanBodies = (universeId: MarketBreadthUniverseId): object[] => {
  const sharedFields = {
    options: { lang: 'en' },
    columns: ['name', 'description', 'market_cap_basic', 'exchange'],
    sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
    range: [0, BREADTH_SCREEN_MAX_ROWS],
  };
  if (universeId === 'us-stocks') {
    return [{ markets: ['america'], filter: US_STOCKS_FILTER, ...sharedFields }];
  }
  return BREADTH_SYMBOLSETS[universeId].map((symbolset) => ({
    symbols: { symbolset: [symbolset] },
    filter: [],
    ...sharedFields,
  }));
};

/**
 * Breadth divides by the member count, so a list TradingView cut short (`totalCount` above the
 * rows it sent) or an empty one would skew every session. Either fails the screen.
 */
const fetchCompleteScan = async (body: object, signal?: AbortSignal) => {
  const payload = await postScan(body, signal);
  const rows = normalizeScanRows(payload);
  const complete =
    isRecord(payload) &&
    Array.isArray(payload.data) &&
    typeof payload.totalCount === 'number' &&
    payload.totalCount <= payload.data.length;
  if (!complete) throw new Error('TradingView returned a partial constituent list.');
  if (rows.length === 0) throw new Error('TradingView returned no constituents.');
  return rows;
};

/**
 * The constituents of one market breadth universe, cached like `screenUniverse`. A universe of
 * several lists is their union.
 */
export const screenBreadthConstituents = (
  universeId: MarketBreadthUniverseId,
  signal?: AbortSignal,
): Promise<ScreenedSecurity[]> =>
  readCachedScreen(`breadth:screen:${universeId}`, async () => {
    const lists = await Promise.all(
      buildBreadthScanBodies(universeId).map((body) => fetchCompleteScan(body, signal)),
    );
    const bySymbol = new Map<string, ScreenedSecurity>();
    for (const row of lists.flat()) {
      if (!bySymbol.has(row.symbol)) bySymbol.set(row.symbol, row);
    }
    return [...bySymbol.values()];
  });

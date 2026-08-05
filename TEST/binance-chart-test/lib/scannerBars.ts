import 'server-only';

import { getAlpacaHeaders } from '@/app/api/stocks/_lib';
import {
  collectScannerSlopeRequests,
  filterScannerRows,
  stripScannerSlopes,
  type ScannerQuery,
  type ScannerRow,
} from '@/lib/scanner';
import {
  requiredDailyBars,
  scannerSlopeValues,
  SCANNER_MAX_DAILY_BARS,
} from '@/lib/scannerSlope';

/**
 * Daily closes for the slope conditions. TradingView's scanner serves an average only at
 * the current bar and at `[1]`/`[2]`, so "the same average N bars back" has to be rebuilt
 * from our own bars. Both ends of a slope come from this store, never mixed with a
 * TradingView column, so a source skew can never decide the comparison.
 */
const ALPACA_BARS_URL = 'https://data.alpaca.markets/v2/stocks/bars';
/** Alpaca answers with at most this many bars per page, counted across every symbol asked for. */
const ALPACA_PAGE_BARS = 10_000;
const ALPACA_MAX_PAGES = 4;
/** Symbols per request: enough to fill a page, few enough to keep the URL sane. */
const ALPACA_MAX_SYMBOLS_PER_REQUEST = 50;
const DAILY_BAR_CACHE_MS = 60 * 60 * 1000;
const DAILY_BAR_CACHE_MAX_SYMBOLS = 8_000;
/** Trading days are ~5 of every 7, plus a week of holiday slack. */
const CALENDAR_DAYS_PER_BAR = 1.45;
/** Symbols one scan waits for. Anything past it is warmed in the background for the next scan. */
export const SCANNER_MAX_SLOPE_SYMBOLS = 600;
/** How far a background warm walks past a truncated scan. */
const SLOPE_WARM_SYMBOLS = 2_400;
const STOCK_SYMBOL_PATTERN = /^[A-Z][A-Z0-9.]{0,9}$/;

interface CachedCloses {
  expiresAt: number;
  /** Empty means the provider has no history for the symbol — cached so it is not re-asked. */
  closes: number[];
}

const closesCache = new Map<string, CachedCloses>();
/** SIP is the full tape; accounts without it fall back to IEX for the rest of the process. */
let alpacaFeed: 'sip' | 'iex' = 'sip';
let warmInFlight = false;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readCachedCloses = (
  symbols: readonly string[],
  bars: number,
): { cached: Map<string, number[]>; missing: string[] } => {
  const now = Date.now();
  const cached = new Map<string, number[]>();
  const missing: string[] = [];
  for (const symbol of symbols) {
    const entry = closesCache.get(symbol);
    if (entry && entry.expiresAt > now && (entry.closes.length === 0 || entry.closes.length >= bars)) {
      cached.set(symbol, entry.closes);
      continue;
    }
    missing.push(symbol);
  }
  return { cached, missing };
};

const writeCachedCloses = (symbol: string, closes: number[]) => {
  closesCache.delete(symbol);
  closesCache.set(symbol, { expiresAt: Date.now() + DAILY_BAR_CACHE_MS, closes });
  while (closesCache.size > DAILY_BAR_CACHE_MAX_SYMBOLS) {
    const oldest = closesCache.keys().next().value;
    if (!oldest) break;
    closesCache.delete(oldest);
  }
};

const parseAlpacaCloses = (payload: unknown): { closes: Map<string, number[]>; nextPageToken: string | null } => {
  const closes = new Map<string, number[]>();
  if (!isRecord(payload)) return { closes, nextPageToken: null };
  const nextPageToken =
    typeof payload.next_page_token === 'string' ? payload.next_page_token : null;
  if (!isRecord(payload.bars)) return { closes, nextPageToken };

  for (const [symbol, bars] of Object.entries(payload.bars)) {
    if (!Array.isArray(bars)) continue;
    const values = bars.flatMap((bar) => {
      if (!isRecord(bar)) return [];
      const close = typeof bar.c === 'number' ? bar.c : Number(bar.c);
      return Number.isFinite(close) && close > 0 ? [close] : [];
    });
    if (values.length > 0) closes.set(symbol.toUpperCase(), values);
  }
  return { closes, nextPageToken };
};

/** One Alpaca request per chunk, following its pages until the chunk is complete. */
const fetchAlpacaCloses = async (
  symbols: readonly string[],
  bars: number,
  headers: Record<string, string>,
): Promise<Map<string, number[]>> => {
  const closes = new Map<string, number[]>();
  const start = new Date(
    Date.now() - (Math.ceil(bars * CALENDAR_DAYS_PER_BAR) + 7) * 24 * 60 * 60 * 1000,
  ).toISOString();
  let nextPageToken: string | null = null;

  for (let page = 0; page < ALPACA_MAX_PAGES; page += 1) {
    const url = new URL(ALPACA_BARS_URL);
    url.searchParams.set('symbols', symbols.join(','));
    url.searchParams.set('timeframe', '1Day');
    // Split-adjusted only: this is what TradingView's own SMA/EMA columns are built on.
    url.searchParams.set('adjustment', 'split');
    url.searchParams.set('feed', alpacaFeed);
    url.searchParams.set('limit', String(ALPACA_PAGE_BARS));
    url.searchParams.set('start', start);
    if (nextPageToken) url.searchParams.set('page_token', nextPageToken);

    const response = await fetch(url, { headers, cache: 'no-store' });
    if (!response.ok) {
      if (response.status === 403 && alpacaFeed === 'sip') {
        alpacaFeed = 'iex';
        return fetchAlpacaCloses(symbols, bars, headers);
      }
      throw new Error(`Alpaca daily bars returned HTTP ${response.status}.`);
    }
    const parsed = parseAlpacaCloses((await response.json()) as unknown);
    for (const [symbol, values] of parsed.closes) {
      closes.set(symbol, [...(closes.get(symbol) ?? []), ...values]);
    }
    nextPageToken = parsed.nextPageToken;
    if (!nextPageToken) break;
  }

  return closes;
};

const chunk = <Value>(values: readonly Value[], size: number): Value[][] => {
  const chunks: Value[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

/**
 * Fetches the symbols that are not cached yet and caches everything it learns, including
 * the symbols the provider has no history for.
 */
const loadDailyCloses = async (
  symbols: readonly string[],
  bars: number,
  concurrency: number,
): Promise<void> => {
  const headers = getAlpacaHeaders();
  if (!headers) throw new Error('Slope conditions need Alpaca credentials for daily bars.');
  const chunkSize = Math.max(
    1,
    Math.min(ALPACA_MAX_SYMBOLS_PER_REQUEST, Math.floor(ALPACA_PAGE_BARS / Math.max(bars, 1))),
  );
  const chunks = chunk(symbols, chunkSize);

  for (const batch of chunk(chunks, concurrency)) {
    const results = await Promise.all(
      batch.map((symbolChunk) => fetchAlpacaCloses(symbolChunk, bars, headers)),
    );
    batch.forEach((symbolChunk, index) => {
      const closes = results[index]!;
      for (const symbol of symbolChunk) {
        writeCachedCloses(symbol, (closes.get(symbol) ?? []).slice(-SCANNER_MAX_DAILY_BARS));
      }
    });
  }
};

/** Keeps filling the cache after a truncated scan, so the next one covers more. */
const warmDailyCloses = (symbols: readonly string[], bars: number) => {
  if (warmInFlight || symbols.length === 0) return;
  warmInFlight = true;
  void loadDailyCloses(symbols.slice(0, SLOPE_WARM_SYMBOLS), bars, 2)
    .catch(() => {
      // A warm is best effort: the next scan simply covers whatever did land.
    })
    .finally(() => {
      warmInFlight = false;
    });
};

/**
 * Attaches every slope value a query needs to the rows that can carry it. Only the rows the
 * rest of the query already keeps are resolved, most-traded first, so the cost follows what
 * the scan is actually about to show.
 */
export const resolveScannerSlopes = async (
  rows: readonly ScannerRow[],
  query: ScannerQuery,
): Promise<{ rows: ScannerRow[]; warnings: string[] }> => {
  const requests = collectScannerSlopeRequests(query.fieldFilters);
  if (requests.length === 0) return { rows: [...rows], warnings: [] };

  const candidates = filterScannerRows(rows, {
    ...query,
    fieldFilters: stripScannerSlopes(query.fieldFilters),
  })
    .filter((row) => row.assetGroup === 'stocks' && STOCK_SYMBOL_PATTERN.test(row.symbol))
    .sort((left, right) => right.quoteVolume - left.quoteVolume);

  const bars = requiredDailyBars(requests);
  const symbols = candidates.map((row) => row.symbol);
  const { missing } = readCachedCloses(symbols, bars);
  const fetched = missing.slice(0, SCANNER_MAX_SLOPE_SYMBOLS);
  if (fetched.length > 0) await loadDailyCloses(fetched, bars, 6);
  const deferred = missing.slice(fetched.length);
  if (deferred.length > 0) warmDailyCloses(deferred, bars);

  const { cached } = readCachedCloses(symbols, bars);
  const resolved = candidates.flatMap((row) => {
    const closes = cached.get(row.symbol);
    if (!closes || closes.length === 0) return [];
    const values = requests.reduce<Record<string, number>>(
      (technicals, request) => Object.assign(technicals, scannerSlopeValues(closes, request)),
      {},
    );
    return [{ ...row, technicals: { ...row.technicals, ...values } }];
  });

  return {
    rows: resolved,
    warnings:
      deferred.length > 0
        ? [
            `Slope conditions cover the ${resolved.length} most-traded matches so far. ${deferred.length} more are loading in the background — run the scan again shortly.`,
          ]
        : [],
  };
};

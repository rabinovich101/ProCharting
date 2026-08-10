import 'server-only';

import { getAlpacaHeaders } from '@/app/api/stocks/_lib';
import {
  collectScannerLevelRequests,
  collectScannerSlopeRequests,
  filterScannerRows,
  stripScannerLocalFilters,
  type ScannerQuery,
  type ScannerRow,
} from '@/lib/scanner';
import { requiredLevelBars, scannerLevelValues } from '@/lib/scannerLevels';
import {
  requiredDailyBars,
  scannerSlopeValues,
  SCANNER_MAX_DAILY_BARS,
} from '@/lib/scannerSlope';

/**
 * Daily bars for the conditions TradingView cannot serve as a column: the slope of an average
 * against its own past, because its columns stop at `[2]`, and the S/R Breaks levels, because
 * it has no pivot column at all. Every value a condition compares comes out of this one store,
 * never mixed with a TradingView column, so a source skew can never decide the comparison.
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

interface CachedBars {
  expiresAt: number;
  /** Index-aligned with `closes`; only the pivot levels read them. */
  highs: number[];
  lows: number[];
  /** Empty means the provider has no history for the symbol — cached so it is not re-asked. */
  closes: number[];
}

const barsCache = new Map<string, CachedBars>();
/** SIP is the full tape; accounts without it fall back to IEX for the rest of the process. */
let alpacaFeed: 'sip' | 'iex' = 'sip';
let warmInFlight = false;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The three series a symbol contributes, index-aligned bar for bar. */
interface DailyBars {
  highs: number[];
  lows: number[];
  closes: number[];
}

const emptyBars = (): DailyBars => ({ highs: [], lows: [], closes: [] });

const readCachedBars = (
  symbols: readonly string[],
  bars: number,
): { cached: Map<string, DailyBars>; missing: string[] } => {
  const now = Date.now();
  const cached = new Map<string, DailyBars>();
  const missing: string[] = [];
  for (const symbol of symbols) {
    const entry = barsCache.get(symbol);
    if (entry && entry.expiresAt > now && (entry.closes.length === 0 || entry.closes.length >= bars)) {
      cached.set(symbol, { highs: entry.highs, lows: entry.lows, closes: entry.closes });
      continue;
    }
    missing.push(symbol);
  }
  return { cached, missing };
};

const writeCachedBars = (symbol: string, bars: DailyBars) => {
  barsCache.delete(symbol);
  barsCache.set(symbol, { expiresAt: Date.now() + DAILY_BAR_CACHE_MS, ...bars });
  while (barsCache.size > DAILY_BAR_CACHE_MAX_SYMBOLS) {
    const oldest = barsCache.keys().next().value;
    if (!oldest) break;
    barsCache.delete(oldest);
  }
};

const parseAlpacaBars = (
  payload: unknown,
): { bars: Map<string, DailyBars>; nextPageToken: string | null } => {
  const parsed = new Map<string, DailyBars>();
  if (!isRecord(payload)) return { bars: parsed, nextPageToken: null };
  const nextPageToken =
    typeof payload.next_page_token === 'string' ? payload.next_page_token : null;
  if (!isRecord(payload.bars)) return { bars: parsed, nextPageToken };

  for (const [symbol, bars] of Object.entries(payload.bars)) {
    if (!Array.isArray(bars)) continue;
    const values = emptyBars();
    for (const bar of bars) {
      if (!isRecord(bar)) continue;
      const high = Number(bar.h);
      const low = Number(bar.l);
      const close = Number(bar.c);
      // A bar missing any leg is dropped whole, so the three series stay index-aligned.
      if (!(high > 0) || !(low > 0) || !(close > 0)) continue;
      values.highs.push(high);
      values.lows.push(low);
      values.closes.push(close);
    }
    if (values.closes.length > 0) parsed.set(symbol.toUpperCase(), values);
  }
  return { bars: parsed, nextPageToken };
};

/** One Alpaca request per chunk, following its pages until the chunk is complete. */
const fetchAlpacaBars = async (
  symbols: readonly string[],
  bars: number,
  headers: Record<string, string>,
): Promise<Map<string, DailyBars>> => {
  const fetched = new Map<string, DailyBars>();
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
        return fetchAlpacaBars(symbols, bars, headers);
      }
      throw new Error(`Alpaca daily bars returned HTTP ${response.status}.`);
    }
    const parsed = parseAlpacaBars((await response.json()) as unknown);
    for (const [symbol, values] of parsed.bars) {
      const existing = fetched.get(symbol) ?? emptyBars();
      existing.highs.push(...values.highs);
      existing.lows.push(...values.lows);
      existing.closes.push(...values.closes);
      fetched.set(symbol, existing);
    }
    nextPageToken = parsed.nextPageToken;
    if (!nextPageToken) break;
  }

  return fetched;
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
const loadDailyBars = async (
  symbols: readonly string[],
  bars: number,
  concurrency: number,
): Promise<void> => {
  const headers = getAlpacaHeaders();
  if (!headers) throw new Error('These conditions need Alpaca credentials for daily bars.');
  const chunkSize = Math.max(
    1,
    Math.min(ALPACA_MAX_SYMBOLS_PER_REQUEST, Math.floor(ALPACA_PAGE_BARS / Math.max(bars, 1))),
  );
  const chunks = chunk(symbols, chunkSize);

  for (const batch of chunk(chunks, concurrency)) {
    const results = await Promise.all(
      batch.map((symbolChunk) => fetchAlpacaBars(symbolChunk, bars, headers)),
    );
    batch.forEach((symbolChunk, index) => {
      const fetched = results[index]!;
      for (const symbol of symbolChunk) {
        const values = fetched.get(symbol) ?? emptyBars();
        writeCachedBars(symbol, {
          highs: values.highs.slice(-SCANNER_MAX_DAILY_BARS),
          lows: values.lows.slice(-SCANNER_MAX_DAILY_BARS),
          closes: values.closes.slice(-SCANNER_MAX_DAILY_BARS),
        });
      }
    });
  }
};

/** Keeps filling the cache after a truncated scan, so the next one covers more. */
const warmDailyBars = (symbols: readonly string[], bars: number) => {
  if (warmInFlight || symbols.length === 0) return;
  warmInFlight = true;
  void loadDailyBars(symbols.slice(0, SLOPE_WARM_SYMBOLS), bars, 2)
    .catch(() => {
      // A warm is best effort: the next scan simply covers whatever did land.
    })
    .finally(() => {
      warmInFlight = false;
    });
};

/**
 * Attaches every locally rebuilt value a query needs — slopes, S/R levels, or both — to the
 * rows that can carry it. Only the rows the rest of the query already keeps are resolved,
 * most-traded first, so the cost follows what the scan is actually about to show. Both kinds
 * share one candidate pass and one fetch, sized by whichever needs the deeper history.
 */
export const resolveScannerLocalSeries = async (
  rows: readonly ScannerRow[],
  query: ScannerQuery,
): Promise<{ rows: ScannerRow[]; warnings: string[] }> => {
  const slopeRequests = collectScannerSlopeRequests(query.fieldFilters);
  const levelRequests = collectScannerLevelRequests(query.fieldFilters);
  if (slopeRequests.length === 0 && levelRequests.length === 0) {
    return { rows: [...rows], warnings: [] };
  }

  const candidates = filterScannerRows(rows, {
    ...query,
    fieldFilters: stripScannerLocalFilters(query.fieldFilters),
  })
    .filter((row) => row.assetGroup === 'stocks' && STOCK_SYMBOL_PATTERN.test(row.symbol))
    .sort((left, right) => right.quoteVolume - left.quoteVolume);

  const bars = Math.max(requiredDailyBars(slopeRequests), requiredLevelBars(levelRequests));
  const symbols = candidates.map((row) => row.symbol);
  const { missing } = readCachedBars(symbols, bars);
  const fetched = missing.slice(0, SCANNER_MAX_SLOPE_SYMBOLS);
  if (fetched.length > 0) await loadDailyBars(fetched, bars, 6);
  const deferred = missing.slice(fetched.length);
  if (deferred.length > 0) warmDailyBars(deferred, bars);

  const { cached } = readCachedBars(symbols, bars);
  const resolved = candidates.flatMap((row) => {
    const daily = cached.get(row.symbol);
    if (!daily || daily.closes.length === 0) return [];
    const values: Record<string, number> = {};
    for (const request of slopeRequests) {
      Object.assign(values, scannerSlopeValues(daily.closes, request));
    }
    for (const request of levelRequests) {
      Object.assign(values, scannerLevelValues(daily.highs, daily.lows, request));
    }
    return [{ ...row, technicals: { ...row.technicals, ...values } }];
  });

  return {
    rows: resolved,
    warnings:
      deferred.length > 0
        ? [
            `Slope and S/R conditions cover the ${resolved.length} most-traded matches so far. ${deferred.length} more are loading in the background — run the scan again shortly.`,
          ]
        : [],
  };
};

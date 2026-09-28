import 'server-only';

import {
  getSymbolVenue,
  isYahooFinanceVenue,
  VENUE_PREFIXES,
  VENUE_TIME_ZONE,
} from '@/features/chart/lib/symbol-venue';
import { lakeVenueForSymbol } from '@/lib/market-data';
import { redisJsonCache, setBoundedCacheEntry } from '@/lib/redis-cache';
import { isValidStockSymbol, YAHOO_CHART_BASE, yahooDotSuffixAlternative } from './_lib';

/**
 * Corporate event dates for the VWAP Earnings, Dividends and Splits anchors.
 *
 * Dividends and splits come from Yahoo's daily chart over the whole history (`interval=1d` with an
 * explicit `period1`/`period2`), earnings from SEC EDGAR 8-K filings carrying Item 2.02 (Results of
 * Operations). Every date is a `YYYY-MM-DD` key in the venue's exchange clock (`VENUE_TIME_ZONE`),
 * the same clock the chart's anchor resolver reads bars in, so a date and a bar compare as plain
 * strings.
 *
 * Each upstream is cached and fails on its own: a Yahoo outage leaves earnings intact and the
 * other way round. A list that could not be read is reported in `unavailable` instead of being
 * passed off as "no events".
 */

export type StockEventKind = 'earnings' | 'dividends' | 'splits';

export interface StockEventsPayload {
  symbol: string;
  timeZone: string;
  earnings: string[];
  dividends: string[];
  splits: string[];
  /** Lists whose upstream failed with nothing cached. Absent when every list is real. */
  unavailable?: StockEventKind[];
}

export interface StockEventsTarget {
  /** The symbol as requested, trimmed and upper-cased. Echoed in the response. */
  symbol: string;
  timeZone: string;
  /** The Yahoo ticker to query, or `null` for a venue that has no corporate events. */
  ticker: string | null;
}

export interface YahooCorporateEvents {
  dividends: string[];
  splits: string[];
}

/** The subset of `redisJsonCache` the loader needs, so tests can pass an in-memory stand-in. */
export interface StockEventsSharedCache {
  get<Value>(key: string): Promise<Value | null>;
  set(key: string, value: unknown, ttlMs: number): Promise<void>;
}

export interface StockEventsLoaderOptions {
  fetch?: typeof fetch;
  now?: () => number;
  sharedCache?: StockEventsSharedCache;
  secUserAgent?: string;
  /** Minimum gap between two SEC requests from this process. */
  secRequestSpacingMs?: number;
}

const HOUR_MS = 60 * 60 * 1000;
/**
 * A list this young is served without asking upstream, so an event published upstream reaches the
 * route within this long. Events land at any hour (an 8-K at 16:20 ET, an ex-date at the open), so
 * the window is kept short. One refresh costs one Yahoo request and at most seven SEC requests.
 */
export const STOCK_EVENTS_FRESH_MS = HOUR_MS;
/** A list read with a missing SEC archive page is retried sooner than a complete one. */
const INCOMPLETE_FRESH_MS = 5 * 60 * 1000;
/** How long an expired list stays available as the answer when its upstream is failing. */
const STALE_RETENTION_MS = 7 * 24 * HOUR_MS;
/** After a failure the upstream is left alone for this long; stale or unavailable is served. */
const UPSTREAM_FAILURE_BACKOFF_MS = 60 * 1000;
const CACHE_VERSION = 'v2';
const MEMORY_CACHE_MAX_ENTRIES = 500;
const IN_FLIGHT_MAX_ENTRIES = 200;

const YAHOO_TIMEOUT_MS = 12_000;
// The same identity `app/api/stocks/_lib.ts` sends to Yahoo; that helper is not exported.
const YAHOO_USER_AGENT = 'Mozilla/5.0 (compatible; ProCharting/1.0)';
/**
 * Start of the Yahoo request, 1900-01-01 in unix seconds. Yahoo's history starts in 1962, so this
 * reaches every event; `period1=0` would stop at 1970 and drop older dividends.
 */
const YAHOO_HISTORY_START_SECONDS = Date.UTC(1900, 0, 1) / 1000;

const SEC_SEARCH_URL = 'https://efts.sec.gov/LATEST/search-index';
const SEC_SUBMISSIONS_BASE = 'https://data.sec.gov/submissions';
const SEC_TIMEOUT_MS = 10_000;
const DEFAULT_SEC_USER_AGENT = 'ProCharting/1.0';
/** SEC fair access allows 10 requests per second; ~6.7 per second leaves headroom. */
const DEFAULT_SEC_REQUEST_SPACING_MS = 150;
/** A request that would wait longer than this for its SEC slot fails instead of queueing. */
const SEC_MAX_QUEUE_WAIT_MS = 15_000;
/**
 * `filings.recent` holds at least a year or 1000 filings. Older filings sit in monthly-to-decade
 * archive pages, newest first. Five pages reach 2004 for most issuers; a bank that files
 * thousands of prospectuses a month gets about the last year and a half.
 */
const SEC_MAX_ARCHIVE_PAGES = 5;
/** Item 2.02 exists since this date; earlier results were furnished under Item 12 or 9. */
const SEC_ITEM_202_EFFECTIVE_DATE = '2004-08-23';
const SEC_EARNINGS_ITEM = '2.02';
/** Item 9.01 lists the exhibits (the press release itself); it is not an event. */
const SEC_EXHIBITS_ITEM = '9.01';
const SEC_ARCHIVE_PAGE_PATTERN = /^CIK\d{10}-submissions-\d{3}\.json$/;
const SEC_CIK_PATTERN = /^\d{1,10}$/;

const MAX_SYMBOL_LENGTH = 100;
const CRYPTO_TICKER_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,39}$/;
/** A US class share written with a dot (`BRK.B`); Yahoo and the SEC spell it `BRK-B`. */
const DOT_CLASS_SHARE_PATTERN = /^([A-Z]{1,5})\.([A-Z])$/;
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readArray = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

// ---------------------------------------------------------------------------------------------
// Symbols
// ---------------------------------------------------------------------------------------------

/**
 * Accepts both spellings the app uses for a symbol:
 * - the chart's prefixed key (`STOCK:NVDA`, `INDEX:^GSPC`, `BYBIT:BTCUSDT`, `A/B` expressions),
 *   whose prefix decides the venue;
 * - a bare Yahoo ticker (`NVDA`, `^GSPC`, `GC=F`), the form every other `/api/stocks` route takes,
 *   classified by `lakeVenueForSymbol` exactly as `/api/stocks` does.
 * A bare symbol is therefore never read as Binance spot. Only `stocks` has events; every other
 * venue resolves with `ticker: null`.
 * @returns `null` when the symbol is empty, too long or has characters no venue allows.
 */
export const resolveStockEventsTarget = (rawSymbol: string): StockEventsTarget | null => {
  const symbol = rawSymbol.trim().toUpperCase();
  if (symbol.length === 0 || symbol.length > MAX_SYMBOL_LENGTH) return null;

  const venue = getSymbolVenue(symbol);
  if (venue === 'expression') {
    return { symbol, timeZone: VENUE_TIME_ZONE.expression, ticker: null };
  }

  const prefix = VENUE_PREFIXES[venue];
  if (prefix === undefined) {
    if (!isValidStockSymbol(symbol)) return null;
    const lakeVenue = lakeVenueForSymbol(symbol);
    return {
      symbol,
      timeZone: VENUE_TIME_ZONE[lakeVenue],
      ticker: lakeVenue === 'stocks' ? symbol : null,
    };
  }

  const ticker = symbol.slice(prefix.length);
  if (isYahooFinanceVenue(venue)) {
    if (!isValidStockSymbol(ticker)) return null;
    return { symbol, timeZone: VENUE_TIME_ZONE[venue], ticker: venue === 'stocks' ? ticker : null };
  }

  if (!CRYPTO_TICKER_PATTERN.test(ticker)) return null;
  return { symbol, timeZone: VENUE_TIME_ZONE[venue], ticker: null };
};

/** The response for a venue without corporate events: real, empty lists. */
export const createEmptyStockEvents = ({
  symbol,
  timeZone,
}: StockEventsTarget): StockEventsPayload => ({
  symbol,
  timeZone,
  earnings: [],
  dividends: [],
  splits: [],
});

/** The SEC spelling of a class share: `BRK.B` becomes `BRK-B`, anything else is kept. */
const toHyphenClassShare = (ticker: string) => ticker.replace(DOT_CLASS_SHARE_PATTERN, '$1-$2');

// ---------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

const getDateFormatter = (timeZone: string) => {
  let formatter = dateFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dateFormatters.set(timeZone, formatter);
  }
  return formatter;
};

/**
 * The calendar date of an instant on an exchange's clock, as `YYYY-MM-DD`.
 * @returns `null` for an instant outside the `Date` range (including a non-finite one).
 */
export const formatExchangeDate = (epochMs: number, timeZone: string): string | null => {
  const instant = new Date(epochMs);
  if (Number.isNaN(instant.getTime())) return null;

  const parts = getDateFormatter(timeZone).formatToParts(instant);
  const readPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  const dateKey = `${readPart('year')}-${readPart('month')}-${readPart('day')}`;
  return DATE_KEY_PATTERN.test(dateKey) ? dateKey : null;
};

const toSortedUniqueDates = (dates: Iterable<string>): string[] => [...new Set(dates)].sort();

// ---------------------------------------------------------------------------------------------
// Yahoo dividends and splits
// ---------------------------------------------------------------------------------------------

/**
 * Reads one Yahoo event map. Each value's `date` (unix seconds, negative before 1970) is the event
 * day; the map key is the start of the bar Yahoo filed the event under, which is another day when
 * the ex-date had no session (2001-09-12) or the bars are wider than a day. Entries without a
 * usable `date`, and events dated after `today` on the exchange clock, are skipped. An event dated
 * today is kept even before the open: the bar it resets is today's.
 */
const readYahooEventDates = (eventMap: unknown, timeZone: string, today: string | null) => {
  if (!isRecord(eventMap)) return [];

  const dates: string[] = [];
  for (const event of Object.values(eventMap)) {
    if (!isRecord(event)) continue;
    const { date } = event;
    if (typeof date !== 'number') continue;
    const dateKey = formatExchangeDate(date * 1000, timeZone);
    if (dateKey && (today === null || dateKey <= today)) dates.push(dateKey);
  }
  return toSortedUniqueDates(dates);
};

/**
 * Dividend and split dates from a Yahoo chart response. A result with no `events` block has no
 * events; a malformed entry is skipped.
 * @throws When the payload carries no chart result (an unknown symbol or an error body), because
 *   that says nothing about the symbol's events.
 */
export const parseYahooCorporateEvents = (
  payload: unknown,
  { timeZone, now }: { timeZone: string; now: number },
): YahooCorporateEvents => {
  const chart = isRecord(payload) ? payload.chart : undefined;
  const result = isRecord(chart) ? readArray(chart.result)[0] : undefined;
  if (!isRecord(result)) {
    throw new Error('Yahoo chart response carried no result.');
  }

  const events = isRecord(result.events) ? result.events : {};
  const today = formatExchangeDate(now, timeZone);
  return {
    dividends: readYahooEventDates(events.dividends, timeZone, today),
    splits: readYahooEventDates(events.splits, timeZone, today),
  };
};

// ---------------------------------------------------------------------------------------------
// SEC earnings
// ---------------------------------------------------------------------------------------------

/**
 * The 10-digit CIK of the filer whose ticker list contains `ticker` exactly. EDGAR's entity
 * search ranks by name as well, so `BRK` also returns Bruker (`BRKR`); only an exact ticker counts.
 * Dots and hyphens in class shares are treated as the same spelling.
 * @returns `null` when no hit lists the ticker: the symbol is not an SEC filer.
 * @throws When the payload is not a search response at all.
 */
export const findSecCik = (payload: unknown, ticker: string): string | null => {
  const outerHits = isRecord(payload) ? payload.hits : undefined;
  const hits = isRecord(outerHits) ? outerHits.hits : undefined;
  if (!Array.isArray(hits)) {
    throw new Error('SEC entity search returned an unexpected payload.');
  }

  const wantedTicker = toHyphenClassShare(ticker);
  for (const hit of hits) {
    if (!isRecord(hit) || !isRecord(hit._source)) continue;
    const { tickers } = hit._source;
    if (typeof tickers !== 'string' || typeof hit._id !== 'string') continue;
    if (!SEC_CIK_PATTERN.test(hit._id)) continue;

    const listed = tickers
      .split(',')
      .map((entry) => toHyphenClassShare(entry.trim().toUpperCase()));
    if (listed.includes(wantedTicker)) return hit._id.padStart(10, '0');
  }
  return null;
};

/** A real calendar date written `YYYY-MM-DD`, or `null`. */
const readCalendarDate = (value: unknown): string | null => {
  if (typeof value !== 'string' || !DATE_KEY_PATTERN.test(value)) return null;
  const epochMs = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(epochMs) && new Date(epochMs).toISOString().slice(0, 10) === value
    ? value
    : null;
};

/**
 * The release date of one Item 2.02 filing. EDGAR's `reportDate` is the date of the 8-K's earliest
 * reported event. When Item 2.02 is its only event (9.01 lists exhibits), that is the day the
 * results came out. The acceptance time gets it wrong for two kinds of filer:
 * - filers that submit the evening before a pre-market release (PepsiCo, Duke, Danaher) are
 *   accepted after 17:30 ET the day before;
 * - filers that submit days later (Berkshire's Saturday releases, some Costco and Nike quarters).
 * With other items the earliest event can be an unrelated earlier one (a Monday officer change in
 * an 8-K that carries Thursday's results), so the filing date is used, which is the acceptance
 * day before 17:30 ET and the next business day after it.
 */
const readEarningsReleaseDate = (
  itemCodes: readonly string[],
  reportDate: unknown,
  filingDate: unknown,
): string | null => {
  const filedOn = readCalendarDate(filingDate);
  const reportedOn = readCalendarDate(reportDate);
  const isEarningsOnly = itemCodes.every(
    (item) => item === SEC_EARNINGS_ITEM || item === SEC_EXHIBITS_ITEM,
  );
  if (isEarningsOnly && reportedOn !== null && (filedOn === null || reportedOn <= filedOn)) {
    return reportedOn;
  }
  return filedOn;
};

/**
 * Earnings dates from one block of EDGAR's columnar filings (`filings.recent`, or an archive
 * page): every `8-K` whose items include `2.02`, dated by `readEarningsReleaseDate`. Amendments
 * (`8-K/A`) repeat a release and are left out; foreign private issuers file `6-K` and so yield
 * nothing. Dates after today on the exchange clock, and rows with missing or malformed columns,
 * are skipped.
 * @throws When the block has no `form` column, so it cannot be a filings block.
 */
export const parseSecEarningsDates = (
  filings: unknown,
  { timeZone, now }: { timeZone: string; now: number },
): string[] => {
  if (!isRecord(filings) || !Array.isArray(filings.form)) {
    throw new Error('SEC submissions carried no filings columns.');
  }

  const items = readArray(filings.items);
  const reportDates = readArray(filings.reportDate);
  const filingDates = readArray(filings.filingDate);
  const today = formatExchangeDate(now, timeZone);
  const dates: string[] = [];
  filings.form.forEach((form, index) => {
    if (form !== '8-K') return;
    const itemList = items[index];
    if (typeof itemList !== 'string') return;
    const itemCodes = itemList.split(',').map((item) => item.trim());
    if (!itemCodes.includes(SEC_EARNINGS_ITEM)) return;

    const dateKey = readEarningsReleaseDate(itemCodes, reportDates[index], filingDates[index]);
    if (dateKey && (today === null || dateKey <= today)) dates.push(dateKey);
  });
  return toSortedUniqueDates(dates);
};

/**
 * Archive pages worth reading, newest first: well-formed names whose filings reach Item 2.02's
 * effective date, capped at `SEC_MAX_ARCHIVE_PAGES`.
 */
export const readSecArchivePageNames = (submissions: unknown): string[] => {
  const filings = isRecord(submissions) ? submissions.filings : undefined;
  const files = isRecord(filings) ? readArray(filings.files) : [];

  const names: string[] = [];
  for (const file of files) {
    if (!isRecord(file) || typeof file.name !== 'string') continue;
    if (!SEC_ARCHIVE_PAGE_PATTERN.test(file.name)) continue;
    if (typeof file.filingTo === 'string' && file.filingTo < SEC_ITEM_202_EFFECTIVE_DATE) continue;
    names.push(file.name);
    if (names.length === SEC_MAX_ARCHIVE_PAGES) break;
  }
  return names;
};

// ---------------------------------------------------------------------------------------------
// Upstream requests
// ---------------------------------------------------------------------------------------------

class UpstreamStatusError extends Error {
  readonly status: number;

  constructor(source: string, status: number) {
    super(`${source} request failed with ${status}.`);
    this.name = 'UpstreamStatusError';
    this.status = status;
  }
}

const requestJson = async (
  fetchImpl: typeof fetch,
  url: URL,
  source: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<unknown> => {
  const response = await fetchImpl(url, {
    headers: { accept: 'application/json', ...headers },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new UpstreamStatusError(source, response.status);
  }
  return (await response.json()) as unknown;
};

/**
 * Spaces SEC requests from this process so bursts across symbols stay under SEC's per-IP limit.
 * A caller that would wait past `SEC_MAX_QUEUE_WAIT_MS` fails instead, which bounds the queue a
 * burst of uncached symbols can build.
 */
const createRequestSpacer = (spacingMs: number) => {
  let nextSlotAt = 0;
  return async () => {
    const current = Date.now();
    const slotAt = Math.max(current, nextSlotAt);
    if (slotAt - current > SEC_MAX_QUEUE_WAIT_MS) {
      throw new Error('SEC request queue is full.');
    }
    nextSlotAt = slotAt + spacingMs;
    if (slotAt > current) {
      await new Promise((resolve) => setTimeout(resolve, slotAt - current));
    }
  };
};

// ---------------------------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------------------------

interface CachedEventList<Value> {
  value: Value;
  fetchedAt: number;
  freshUntil: number;
}

interface LoadedEventList<Value> {
  value: Value;
  /** False when part of the history could not be read; the entry is then kept only briefly. */
  isComplete: boolean;
}

const isDateList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.every((date) => typeof date === 'string' && DATE_KEY_PATTERN.test(date));

const readCachedEventList = <Value>(
  entry: unknown,
  readValue: (value: unknown) => Value | null,
): CachedEventList<Value> | null => {
  if (!isRecord(entry)) return null;
  const { fetchedAt, freshUntil } = entry;
  if (typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt)) return null;
  if (typeof freshUntil !== 'number' || !Number.isFinite(freshUntil)) return null;
  const value = readValue(entry.value);
  return value === null ? null : { value, fetchedAt, freshUntil };
};

/**
 * One upstream's lists, per key: in-process L1, then the shared Redis copy, then the upstream.
 * Concurrent misses for a key share one upstream call. An expired entry is kept for
 * `STALE_RETENTION_MS` and answers when the upstream fails; after a failure the upstream is not
 * called again for `UPSTREAM_FAILURE_BACKOFF_MS`.
 * @returns The cached list with its freshness (a stale one has `freshUntil` in the past), or
 *   `null` when the upstream failed and nothing was cached.
 */
const createEventListCache = <Value>(options: {
  now: () => number;
  sharedCache: StockEventsSharedCache;
  readValue: (value: unknown) => Value | null;
}) => {
  const memoryEntries = new Map<string, CachedEventList<Value>>();
  const failedAtByKey = new Map<string, number>();
  const inFlight = new Map<string, Promise<CachedEventList<Value> | null>>();

  const resolveMiss = async (
    key: string,
    load: () => Promise<LoadedEventList<Value>>,
  ): Promise<CachedEventList<Value> | null> => {
    const memoryEntry = memoryEntries.get(key) ?? null;
    const sharedEntry = readCachedEventList(
      await options.sharedCache.get<unknown>(key),
      options.readValue,
    );
    const newestEntry =
      sharedEntry && (!memoryEntry || sharedEntry.fetchedAt > memoryEntry.fetchedAt)
        ? sharedEntry
        : memoryEntry;
    const now = options.now();
    if (newestEntry && newestEntry.freshUntil > now) {
      setBoundedCacheEntry(memoryEntries, key, newestEntry, MEMORY_CACHE_MAX_ENTRIES);
      return newestEntry;
    }

    const staleEntry =
      newestEntry && now - newestEntry.fetchedAt < STALE_RETENTION_MS ? newestEntry : null;
    const failedAt = failedAtByKey.get(key);
    if (failedAt !== undefined && now - failedAt < UPSTREAM_FAILURE_BACKOFF_MS) return staleEntry;

    try {
      const loaded = await load();
      const fetchedAt = options.now();
      const entry: CachedEventList<Value> = {
        value: loaded.value,
        fetchedAt,
        freshUntil: fetchedAt + (loaded.isComplete ? STOCK_EVENTS_FRESH_MS : INCOMPLETE_FRESH_MS),
      };
      failedAtByKey.delete(key);
      setBoundedCacheEntry(memoryEntries, key, entry, MEMORY_CACHE_MAX_ENTRIES);
      await options.sharedCache.set(key, entry, STALE_RETENTION_MS);
      return entry;
    } catch {
      setBoundedCacheEntry(failedAtByKey, key, options.now(), MEMORY_CACHE_MAX_ENTRIES);
      return staleEntry;
    }
  };

  return (
    key: string,
    load: () => Promise<LoadedEventList<Value>>,
  ): Promise<CachedEventList<Value> | null> => {
    const memoryEntry = memoryEntries.get(key);
    if (memoryEntry && memoryEntry.freshUntil > options.now()) {
      return Promise.resolve(memoryEntry);
    }

    const pending = inFlight.get(key);
    if (pending) return pending;

    const request = resolveMiss(key, load);
    setBoundedCacheEntry(inFlight, key, request, IN_FLIGHT_MAX_ENTRIES);
    const clear = () => {
      if (inFlight.get(key) === request) inFlight.delete(key);
    };
    request.then(clear, clear);
    return request;
  };
};

// ---------------------------------------------------------------------------------------------
// Loader
// ---------------------------------------------------------------------------------------------

export interface StockEventsResult {
  events: StockEventsPayload;
  /**
   * How much longer every list in `events` stays fresh. 0 when a list is served stale because its
   * upstream is failing, or is unavailable.
   */
  freshForMs: number;
}

export interface StockEventsLoader {
  /** @returns The events, or `null` when every list is unavailable and none was cached. */
  load(target: StockEventsTarget): Promise<StockEventsResult | null>;
}

export const createStockEventsLoader = (
  options: StockEventsLoaderOptions = {},
): StockEventsLoader => {
  const fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? Date.now;
  const sharedCache = options.sharedCache ?? redisJsonCache;
  const secUserAgent =
    options.secUserAgent ?? (process.env.SEC_EDGAR_USER_AGENT?.trim() || DEFAULT_SEC_USER_AGENT);
  const waitForSecSlot = createRequestSpacer(
    options.secRequestSpacingMs ?? DEFAULT_SEC_REQUEST_SPACING_MS,
  );

  const readCorporateEvents = createEventListCache<YahooCorporateEvents>({
    now,
    sharedCache,
    readValue: (value) =>
      isRecord(value) && isDateList(value.dividends) && isDateList(value.splits)
        ? { dividends: value.dividends, splits: value.splits }
        : null,
  });
  const readEarnings = createEventListCache<string[]>({
    now,
    sharedCache,
    readValue: (value) => (isDateList(value) ? value : null),
  });

  /**
   * Daily bars over an explicit period, the only form found to return every event. `range=max`
   * replaces the interval with coarse bars and returns part of the events without saying so
   * (Coca-Cola's dividends stopped in 2003 apart from the latest), and bars wider than a day merge
   * events that share a bar (monthly bars lose Main Street Capital's supplemental dividends). The
   * adjusted close is left out: only `events` is read.
   */
  const requestYahoo = (ticker: string) => {
    const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(ticker)}`);
    url.searchParams.set('period1', String(YAHOO_HISTORY_START_SECONDS));
    url.searchParams.set('period2', String(Math.ceil(now() / 1000)));
    url.searchParams.set('interval', '1d');
    url.searchParams.set('events', 'div,splits');
    url.searchParams.set('includeAdjustedClose', 'false');
    return requestJson(
      fetchImpl,
      url,
      'Yahoo chart',
      { 'user-agent': YAHOO_USER_AGENT },
      YAHOO_TIMEOUT_MS,
    );
  };

  const requestSec = async (url: URL) => {
    await waitForSecSlot();
    return requestJson(fetchImpl, url, 'SEC EDGAR', { 'user-agent': secUserAgent }, SEC_TIMEOUT_MS);
  };

  /**
   * Yahoo answers `BRK.B` and `AAC.U` with 404 and `BRK-B` and `AAC-UN` with data, while `VOD.L`
   * is a London listing that only exists with the dot. The ticker is tried as given first, Yahoo's
   * spelling (`yahooDotSuffixAlternative`) on a 404.
   */
  const loadCorporateEvents = async (
    ticker: string,
    timeZone: string,
  ): Promise<LoadedEventList<YahooCorporateEvents>> => {
    const alternative = yahooDotSuffixAlternative(ticker);
    const candidates = alternative === null ? [ticker] : [ticker, alternative];
    let lastError: unknown = null;
    for (const candidate of candidates) {
      try {
        const payload = await requestYahoo(candidate);
        return {
          value: parseYahooCorporateEvents(payload, { timeZone, now: now() }),
          isComplete: true,
        };
      } catch (error) {
        lastError = error;
        if (!(error instanceof UpstreamStatusError && error.status === 404)) break;
      }
    }
    throw lastError;
  };

  const loadEarnings = async (
    ticker: string,
    timeZone: string,
  ): Promise<LoadedEventList<string[]>> => {
    const searchUrl = new URL(SEC_SEARCH_URL);
    searchUrl.searchParams.set('keysTyped', toHyphenClassShare(ticker));
    const cik = findSecCik(await requestSec(searchUrl), ticker);
    if (cik === null) return { value: [], isComplete: true };

    const submissions = await requestSec(new URL(`${SEC_SUBMISSIONS_BASE}/CIK${cik}.json`));
    const filings = isRecord(submissions) ? submissions.filings : undefined;
    const dates = parseSecEarningsDates(isRecord(filings) ? filings.recent : undefined, {
      timeZone,
      now: now(),
    });

    // An unreadable archive page leaves the older history short, not the whole list missing:
    // the recent filings are kept and the entry is retried after INCOMPLETE_FRESH_MS.
    let isComplete = true;
    for (const pageName of readSecArchivePageNames(submissions)) {
      try {
        const page = await requestSec(new URL(`${SEC_SUBMISSIONS_BASE}/${pageName}`));
        dates.push(...parseSecEarningsDates(page, { timeZone, now: now() }));
      } catch {
        isComplete = false;
        break;
      }
    }
    return { value: toSortedUniqueDates(dates), isComplete };
  };

  return {
    load: async (target) => {
      const { ticker, timeZone } = target;
      if (ticker === null) {
        return { events: createEmptyStockEvents(target), freshForMs: STOCK_EVENTS_FRESH_MS };
      }

      const secTicker = toHyphenClassShare(ticker);
      const [corporateEvents, earnings] = await Promise.all([
        readCorporateEvents(`stock-events:${CACHE_VERSION}:yahoo:${timeZone}:${ticker}`, () =>
          loadCorporateEvents(ticker, timeZone),
        ),
        readEarnings(`stock-events:${CACHE_VERSION}:sec:${timeZone}:${secTicker}`, () =>
          loadEarnings(secTicker, timeZone),
        ),
      ]);
      if (corporateEvents === null && earnings === null) return null;

      const unavailable: StockEventKind[] = [];
      if (earnings === null) unavailable.push('earnings');
      if (corporateEvents === null) unavailable.push('dividends', 'splits');
      const freshUntil =
        corporateEvents && earnings
          ? Math.min(corporateEvents.freshUntil, earnings.freshUntil)
          : Number.NEGATIVE_INFINITY;
      return {
        events: {
          ...createEmptyStockEvents(target),
          earnings: earnings?.value ?? [],
          dividends: corporateEvents?.value.dividends ?? [],
          splits: corporateEvents?.value.splits ?? [],
          ...(unavailable.length > 0 ? { unavailable } : {}),
        },
        freshForMs: Math.max(0, freshUntil - now()),
      };
    },
  };
};

/** The process-wide loader: one SEC request spacer and one cache per app instance. */
export const stockEventsLoader = createStockEventsLoader();

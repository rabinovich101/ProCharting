import { isStockLogoIdentityMatch } from '../../../lib/stockIdentity.ts';

export const YAHOO_CHART_BASE = 'https://query2.finance.yahoo.com/v8/finance/chart';
export const YAHOO_SEARCH_URL = 'https://query2.finance.yahoo.com/v1/finance/search';
export const TRADINGVIEW_STOCK_SCAN_URL = 'https://scanner.tradingview.com/global/scan';
export const ALPACA_DATA_BASE = 'https://data.alpaca.markets';
export const ALPACA_CALENDAR_URL = 'https://api.alpaca.markets/v2/calendar';
const TRADINGVIEW_LOGO_CDN_URL = 'https://s3-symbol-logo.tradingview.com';

export const STOCK_SYMBOL_PATTERN = /^[A-Z]{1,5}(?:\.[A-Z])?$/;
// Yahoo index symbols use caret prefixes (for example, ^GSPC) and some
// international markets use numeric or multi-part tickers (000001.SS). The '='
// admits the forex and futures suffixes (EURUSD=X, GC=F, ZN=F).
// Keep this intentionally character-restricted before putting it in a URL.
export const YAHOO_SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.^=-]{0,29}$/;

const DAY_MS = 24 * 60 * 60 * 1000;
const INTRADAY_LOOKBACK_MS = 60 * DAY_MS;
const ONE_MINUTE_LOOKBACK_MS = 7 * DAY_MS;
const DAILY_LOOKBACK_MS = 5 * 365 * DAY_MS;
const FETCH_TIMEOUT_MS = 12_000;
/**
 * Search sits on a keystroke, so it does not get the candle paths' patience. A lookup that has not
 * answered in four seconds is not going to be useful to someone still typing, and the caller has a
 * local directory to fall back on.
 */
const SEARCH_FETCH_TIMEOUT_MS = 4_000;
/**
 * Logos are decoration. This budget is what keeps the identity provider off the critical path --
 * whatever has not arrived by then is filled in on the next request from cache.
 */
export const SEARCH_LOGO_TIMEOUT_MS = 600;
export const ALPACA_HISTORY_START_MS = Date.UTC(2020, 6, 27);
export const ALPACA_SIP_DELAY_MS = 15 * 60 * 1000;

const createFetchSignal = (signal?: AbortSignal, timeoutMs = FETCH_TIMEOUT_MS) => {
  signal?.throwIfAborted();
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
};

const ALPACA_INTRADAY_TIMEFRAMES: Record<string, string> = {
  '1m': '1Min',
  '5m': '5Min',
  '15m': '15Min',
  '30m': '30Min',
  // Alpaca's native hourly bars are UTC-aligned and include extended hours.
  // Build every hourly-or-larger intraday candle from regular-session 30m bars.
  '1h': '30Min',
  '4h': '30Min',
  '8h': '30Min',
  '12h': '30Min',
  '1d': '1Day',
};

const DIRECT_YAHOO_INTERVALS: Record<string, string> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '60m',
  '1d': '1d',
  '1w': '1wk',
  '1M': '1mo',
};

const AGGREGATED_INTERVAL_MS: Record<string, number> = {
  '4h': 4 * 60 * 60 * 1000,
  '8h': 8 * 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
};

const ALPACA_AGGREGATED_INTERVAL_MS: Record<string, number> = {
  '1h': 60 * 60 * 1000,
  ...AGGREGATED_INTERVAL_MS,
};

const ALPACA_SOURCE_INTERVAL_MS: Record<string, number> = {
  '1m': 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 30 * 60 * 1000,
  '4h': 30 * 60 * 1000,
  '8h': 30 * 60 * 1000,
  '12h': 30 * 60 * 1000,
};

export interface StockCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// Which session an instrument is trading in right now. Yahoo only models the three
// US-style windows (`currentTradingPeriod.pre/regular/post`); anything outside them
// is "closed".
export type MarketSession = 'pre' | 'regular' | 'post' | 'closed';

export interface TradingWindow {
  start: number;
  end: number;
}

export interface TradingWindows {
  pre?: TradingWindow;
  regular?: TradingWindow;
  post?: TradingWindow;
}

export interface YahooChartMeta {
  currency?: string;
  regularMarketPrice?: number;
  regularMarketTime?: number;
  exchangeTimezoneName?: string;
  instrumentType?: string;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketVolume?: number;
  previousClose?: number;
  chartPreviousClose?: number;
  shortName?: string;
  longName?: string;
  exchangeName?: string;
  fullExchangeName?: string;
  hasPrePostMarketData?: boolean;
  tradingWindows?: TradingWindows;
}

export interface MarketSessionQuote {
  session: MarketSession;
  // Extended-hours fields are only present while the symbol is in `pre`/`post` and
  // the exchange actually prints extended trades.
  extendedPrice?: number;
  extendedChange?: number;
  extendedChangePercent?: number;
  extendedTime?: number;
}

export interface YahooChartData {
  candles: StockCandle[];
  meta: YahooChartMeta;
  latestCandleTime?: number;
  candleTimes?: number[];
  /** Epoch ms of the dividends and splits Yahoo lists in the window (`events=div,splits`). */
  corporateActionTimes?: number[];
}

interface YahooSearchQuote {
  symbol?: unknown;
  quoteType?: unknown;
  shortname?: unknown;
  longname?: unknown;
  exchDisp?: unknown;
  exchange?: unknown;
}

export interface YahooSearchResult {
  symbol: string;
  name: string;
  exchange: string;
  kind: 'stock' | 'index';
  iconUrl?: string;
}

const TRADINGVIEW_EXCHANGE_ALIASES: Record<string, string> = {
  BUENOSAIRES: 'BCBA',
  BUE: 'BCBA',
  EBS: 'SIX',
  FRA: 'FWB',
  FRANKFURT: 'FWB',
  GER: 'XETR',
  JPX: 'TSE',
  NASDAQCM: 'NASDAQ',
  NASDAQGM: 'NASDAQ',
  NASDAQGS: 'NASDAQ',
  NYSEAMERICAN: 'AMEX',
  NYSEARCA: 'AMEX',
  SWISS: 'SIX',
  TOKYOSTOCKEXCHANGE: 'TSE',
  XETRA: 'XETR',
};

const TRADINGVIEW_YAHOO_SUFFIXES: Record<string, string> = {
  BUENOSAIRES: '.BA',
  BUE: '.BA',
  EBS: '.SW',
  FRA: '.F',
  FRANKFURT: '.F',
  GER: '.DE',
  JPX: '.T',
  SWISS: '.SW',
  TOKYOSTOCKEXCHANGE: '.T',
  XETRA: '.DE',
};

const getTradingViewSearchTicker = (result: YahooSearchResult) => {
  if (result.kind !== 'stock') return null;
  const normalizedExchange = result.exchange.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const exchange = TRADINGVIEW_EXCHANGE_ALIASES[normalizedExchange] ?? normalizedExchange;
  const yahooSuffix = TRADINGVIEW_YAHOO_SUFFIXES[normalizedExchange];
  const unsuffixedSymbol =
    yahooSuffix && result.symbol.endsWith(yahooSuffix)
      ? result.symbol.slice(0, -yahooSuffix.length)
      : result.symbol;
  const symbol = unsuffixedSymbol.replace(/-([A-Z])$/, '.$1');
  return exchange && YAHOO_SYMBOL_PATTERN.test(symbol) ? `${exchange}:${symbol}` : null;
};

export const parseTradingViewSearchLogoUrls = (
  payload: unknown,
  results: readonly YahooSearchResult[],
) => {
  const requestedSymbols = new Map(
    results.flatMap((result) => {
      const ticker = getTradingViewSearchTicker(result);
      return ticker ? [[ticker, result] as const] : [];
    }),
  );
  const rows =
    payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : [];
  const iconUrls: Record<string, string> = {};

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const ticker = (row as { s?: unknown }).s;
    const fields = (row as { d?: unknown }).d;
    if (typeof ticker !== 'string' || !Array.isArray(fields)) continue;
    const result = requestedSymbols.get(ticker);
    const logoId = fields[1];
    if (
      !result ||
      typeof logoId !== 'string' ||
      !/^[a-z0-9/_-]+$/i.test(logoId) ||
      !isStockLogoIdentityMatch(logoId, result.symbol, result.name)
    ) {
      continue;
    }
    iconUrls[result.symbol] = `${TRADINGVIEW_LOGO_CDN_URL}/${logoId}--big.svg`;
  }

  return iconUrls;
};

export const fetchTradingViewSearchLogoUrls = async (
  results: readonly YahooSearchResult[],
): Promise<Record<string, string>> => {
  const tickers = results.flatMap((result) => {
    const ticker = getTradingViewSearchTicker(result);
    return ticker ? [ticker] : [];
  });
  if (tickers.length === 0) return {};

  const controller = new AbortController();
  // The route stops *waiting* after SEARCH_LOGO_TIMEOUT_MS, but the request keeps running to
  // completion so the enriched payload still reaches the cache for the next keystroke.
  const timeout = setTimeout(() => controller.abort(), SEARCH_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(TRADINGVIEW_STOCK_SCAN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        symbols: { tickers, query: { types: [] } },
        columns: ['name', 'logoid'],
        range: [0, tickers.length],
      }),
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`TradingView logo lookup failed with ${response.status}.`);
    return parseTradingViewSearchLogoUrls(await response.json(), results);
  } finally {
    clearTimeout(timeout);
  }
};

export const normalizeStockSymbol = (value: string) => value.trim().toUpperCase();

export const isValidStockSymbol = (value: string) => YAHOO_SYMBOL_PATTERN.test(value);

export const supportsAlpacaIntradayHistory = (symbol: string, interval: string) =>
  STOCK_SYMBOL_PATTERN.test(normalizeStockSymbol(symbol)) &&
  ALPACA_INTRADAY_TIMEFRAMES[interval] !== undefined;

export const isSupportedStockInterval = (interval: string): boolean =>
  DIRECT_YAHOO_INTERVALS[interval] !== undefined || AGGREGATED_INTERVAL_MS[interval] !== undefined;

export const isAlpacaSipWindowComplete = (endTime: number, now = Date.now()): boolean =>
  endTime <= now - ALPACA_SIP_DELAY_MS;

export const parseYahooSearchResults = (payload: unknown): YahooSearchResult[] => {
  if (!payload || typeof payload !== 'object') return [];

  const quotes = (payload as { quotes?: unknown }).quotes;
  if (!Array.isArray(quotes)) return [];

  const seen = new Set<string>();
  return quotes
    .reduce<YahooSearchResult[]>((results, rawQuote) => {
      if (!rawQuote || typeof rawQuote !== 'object') return results;

      const quote = rawQuote as YahooSearchQuote;
      const rawSymbol = typeof quote.symbol === 'string' ? normalizeStockSymbol(quote.symbol) : '';
      const quoteType = typeof quote.quoteType === 'string' ? quote.quoteType : '';
      if (
        !isValidStockSymbol(rawSymbol) ||
        !['EQUITY', 'ETF', 'INDEX'].includes(quoteType) ||
        seen.has(rawSymbol)
      ) {
        return results;
      }

      seen.add(rawSymbol);
      const name =
        (typeof quote.longname === 'string' && quote.longname) ||
        (typeof quote.shortname === 'string' && quote.shortname) ||
        rawSymbol;
      const exchange =
        (typeof quote.exchDisp === 'string' && quote.exchDisp) ||
        (typeof quote.exchange === 'string' && quote.exchange) ||
        (quoteType === 'INDEX' ? 'Index' : 'Stock');

      results.push({ symbol: rawSymbol, name, exchange, kind: quoteType === 'INDEX' ? 'index' : 'stock' });
      return results;
    }, [])
    .slice(0, 30);
};

const toFiniteNumber = (value: unknown): number | undefined => {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

export const getAlpacaHeaders = (): Record<string, string> | null => {
  const keyId = process.env.ALPACA_API_KEY ?? process.env.ALPACA_API_KEY_ID;
  const secretKey = process.env.ALPACA_SECRET_KEY ?? process.env.ALPACA_API_SECRET_KEY;
  if (!keyId || !secretKey) return null;

  return {
    'APCA-API-KEY-ID': keyId,
    'APCA-API-SECRET-KEY': secretKey,
  };
};

interface AlpacaCalendarSession {
  open: number;
  close: number;
}

const NEW_YORK_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const getNewYorkParts = (time: number) => {
  const parts = Object.fromEntries(
    NEW_YORK_DATE_TIME_FORMATTER.formatToParts(new Date(time)).flatMap((part) =>
      part.type === 'literal' ? [] : [[part.type, Number(part.value)]],
    ),
  );
  return {
    year: parts.year!,
    month: parts.month!,
    day: parts.day!,
    hour: parts.hour!,
    minute: parts.minute!,
    second: parts.second!,
  };
};

const getNewYorkDateKey = (time: number) => {
  const { year, month, day } = getNewYorkParts(time);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const parseNewYorkTime = (date: string, localTime: string): number | null => {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(localTime);
  if (!dateMatch || !timeMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] ?? 0);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }

  const wallClockTime = Date.UTC(year, month - 1, day, hour, minute, second);
  let utcTime = wallClockTime;
  // Two passes resolve the New York UTC offset on both sides of DST.
  for (let pass = 0; pass < 2; pass += 1) {
    const parts = getNewYorkParts(utcTime);
    const representedAsUtc = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    utcTime = wallClockTime - (representedAsUtc - utcTime);
  }
  return utcTime;
};

const parseAlpacaCalendar = (payload: unknown): Map<string, AlpacaCalendarSession> => {
  if (!Array.isArray(payload)) throw new Error('Alpaca returned an incomplete market calendar.');

  const sessions = new Map<string, AlpacaCalendarSession>();
  for (const rawSession of payload) {
    if (!rawSession || typeof rawSession !== 'object') continue;
    const date = (rawSession as { date?: unknown }).date;
    const open = (rawSession as { open?: unknown }).open;
    const close = (rawSession as { close?: unknown }).close;
    if (typeof date !== 'string' || typeof open !== 'string' || typeof close !== 'string') continue;

    const openTime = parseNewYorkTime(date, open);
    const closeTime = parseNewYorkTime(date, close);
    if (openTime === null || closeTime === null || closeTime <= openTime) continue;
    sessions.set(date, { open: openTime, close: closeTime });
  }
  return sessions;
};

const fetchAlpacaCalendar = async (
  candles: readonly StockCandle[],
  headers: Record<string, string>,
  signal?: AbortSignal,
) => {
  const dates = candles.map((candle) => getNewYorkDateKey(candle.time)).sort();
  if (dates.length === 0) return new Map<string, AlpacaCalendarSession>();

  const url = new URL(ALPACA_CALENDAR_URL);
  url.searchParams.set('start', dates[0]!);
  url.searchParams.set('end', dates[dates.length - 1]!);
  const response = await fetch(url, {
    headers,
    cache: 'no-store',
    signal: createFetchSignal(signal),
  });
  const payload = (await response.json()) as unknown;
  if (!response.ok) {
    const message =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { message?: unknown }).message === 'string'
        ? (payload as { message: string }).message
        : 'Alpaca returned an error response.';
    throw new Error(message);
  }
  return parseAlpacaCalendar(payload);
};

const parseAlpacaPage = (
  payload: unknown,
  symbol: string,
): { candles: StockCandle[]; nextPageToken: string | null } => {
  if (!payload || typeof payload !== 'object') {
    throw new Error(`Alpaca returned no chart data for ${symbol}.`);
  }

  const rawBars = (payload as { bars?: unknown }).bars;
  const rawNextPageToken = (payload as { next_page_token?: unknown }).next_page_token;
  const nextPageToken = typeof rawNextPageToken === 'string' ? rawNextPageToken : null;
  if (rawBars === null) return { candles: [], nextPageToken };
  if (!Array.isArray(rawBars)) {
    throw new Error(`Alpaca returned an incomplete chart for ${symbol}.`);
  }

  const candles = rawBars
    .flatMap<StockCandle>((rawBar) => {
      if (!rawBar || typeof rawBar !== 'object') return [];

      const bar = rawBar as Record<string, unknown>;
      const time = typeof bar.t === 'string' ? Date.parse(bar.t) : Number.NaN;
      const open = toFiniteNumber(bar.o);
      const high = toFiniteNumber(bar.h);
      const low = toFiniteNumber(bar.l);
      const close = toFiniteNumber(bar.c);
      const volume = toFiniteNumber(bar.v);
      if (
        !Number.isFinite(time) ||
        open === undefined ||
        high === undefined ||
        low === undefined ||
        close === undefined ||
        volume === undefined
      ) {
        return [];
      }

      return [{ time, open, high, low, close, volume }];
    })
    .sort((left, right) => left.time - right.time);

  return { candles, nextPageToken };
};

interface AlpacaCandleCandidate {
  candle: StockCandle;
  completeAt: number;
  sessionOpen?: number;
  sessionClose?: number;
}

const buildAlpacaSessionCandles = (
  candles: readonly StockCandle[],
  sessions: ReadonlyMap<string, AlpacaCalendarSession>,
  interval: string,
): AlpacaCandleCandidate[] => {
  if (interval === '1d') {
    return candles.flatMap((candle) => {
      const session = sessions.get(getNewYorkDateKey(candle.time));
      return session
        ? [{ candle: { ...candle, time: session.open }, completeAt: session.close }]
        : [];
    });
  }

  const sourceIntervalMs = ALPACA_SOURCE_INTERVAL_MS[interval];
  if (sourceIntervalMs === undefined) return [];
  const aggregationIntervalMs = ALPACA_AGGREGATED_INTERVAL_MS[interval];
  const aggregated = new Map<number, AlpacaCandleCandidate>();

  for (const candle of candles) {
    const session = sessions.get(getNewYorkDateKey(candle.time));
    if (!session || candle.time < session.open || candle.time >= session.close) continue;

    const bucketTime = aggregationIntervalMs
      ? session.open +
        Math.floor((candle.time - session.open) / (60 * 60 * 1000)) * (60 * 60 * 1000)
      : candle.time;
    const completeAt = Math.min(
      bucketTime + (aggregationIntervalMs ? 60 * 60 * 1000 : sourceIntervalMs),
      session.close,
    );
    const existing = aggregated.get(bucketTime);
    if (existing) {
      existing.candle.high = Math.max(existing.candle.high, candle.high);
      existing.candle.low = Math.min(existing.candle.low, candle.low);
      existing.candle.close = candle.close;
      existing.candle.volume += candle.volume;
      continue;
    }

    aggregated.set(bucketTime, {
      candle: { ...candle, time: bucketTime },
      completeAt,
      ...(aggregationIntervalMs ? { sessionOpen: session.open, sessionClose: session.close } : {}),
    });
  }

  const regularSessionCandles = Array.from(aggregated.values()).sort(
    (left, right) => left.candle.time - right.candle.time,
  );
  if (aggregationIntervalMs === undefined || interval === '1h') return regularSessionCandles;

  // Yahoo's established 4h+ canonical keys are UTC-floor buckets. Aggregate the
  // clean, session-anchored 1h rows a second time so Alpaca replaces those keys
  // instead of creating a parallel 09:30-anchored series.
  const canonical = new Map<number, AlpacaCandleCandidate>();
  const expectedBucketEnd = (candidate: AlpacaCandleCandidate, bucketTime: number) => {
    if (candidate.sessionOpen === undefined || candidate.sessionClose === undefined) {
      return candidate.completeAt;
    }

    let completeAt = candidate.completeAt;
    for (
      let hourlyStart = candidate.sessionOpen;
      hourlyStart < candidate.sessionClose;
      hourlyStart += 60 * 60 * 1000
    ) {
      if (Math.floor(hourlyStart / aggregationIntervalMs) * aggregationIntervalMs !== bucketTime) {
        continue;
      }
      completeAt = Math.max(
        completeAt,
        Math.min(hourlyStart + 60 * 60 * 1000, candidate.sessionClose),
      );
    }
    return completeAt;
  };
  for (const candidate of regularSessionCandles) {
    const bucketTime =
      Math.floor(candidate.candle.time / aggregationIntervalMs) * aggregationIntervalMs;
    const completeAt = expectedBucketEnd(candidate, bucketTime);
    const existing = canonical.get(bucketTime);
    if (existing) {
      existing.candle.high = Math.max(existing.candle.high, candidate.candle.high);
      existing.candle.low = Math.min(existing.candle.low, candidate.candle.low);
      existing.candle.close = candidate.candle.close;
      existing.candle.volume += candidate.candle.volume;
      existing.completeAt = Math.max(existing.completeAt, completeAt);
      continue;
    }
    canonical.set(bucketTime, {
      candle: { ...candidate.candle, time: bucketTime },
      completeAt,
      sessionOpen: candidate.sessionOpen,
      sessionClose: candidate.sessionClose,
    });
  }
  return Array.from(canonical.values()).sort((left, right) => left.candle.time - right.candle.time);
};

export async function fetchAlpacaIntradayCandles(
  symbol: string,
  interval: string,
  endTime = Date.now(),
  limit = 1000,
  signal?: AbortSignal,
): Promise<StockCandle[] | null> {
  signal?.throwIfAborted();
  const now = Date.now();
  const normalizedSymbol = normalizeStockSymbol(symbol);
  const timeframe = ALPACA_INTRADAY_TIMEFRAMES[interval];
  const headers = getAlpacaHeaders();
  if (!timeframe || !STOCK_SYMBOL_PATTERN.test(normalizedSymbol) || !headers) return null;
  const settlementCutoff = now - ALPACA_SIP_DELAY_MS;
  const aggregationIntervalMs = ALPACA_AGGREGATED_INTERVAL_MS[interval];
  const completionLookaheadMs =
    interval === '1d'
      ? DAY_MS
      : AGGREGATED_INTERVAL_MS[interval] !== undefined
        ? AGGREGATED_INTERVAL_MS[interval]! + 60 * 60 * 1000
        : (aggregationIntervalMs ?? ALPACA_SOURCE_INTERVAL_MS[interval] ?? DAY_MS);
  const sourceEnd = Math.min(endTime + completionLookaheadMs, settlementCutoff);
  if (endTime <= ALPACA_HISTORY_START_MS || sourceEnd <= ALPACA_HISTORY_START_MS) return [];
  const safeLimit = Math.max(1, Math.min(10_000, Math.floor(limit)));
  const sourceBarFactor =
    interval === '1d'
      ? 1
      : Math.max(
          1,
          Math.ceil(
            (aggregationIntervalMs ?? ALPACA_SOURCE_INTERVAL_MS[interval]!) / (30 * 60 * 1000),
          ),
        ) * 3;
  const sourceTarget = (safeLimit + 1) * sourceBarFactor;
  const sourcePageLimit = Math.min(10_000, Math.max(100, sourceTarget));

  const url = new URL(`${ALPACA_DATA_BASE}/v2/stocks/${encodeURIComponent(normalizedSymbol)}/bars`);
  url.searchParams.set('timeframe', timeframe);
  url.searchParams.set('start', new Date(ALPACA_HISTORY_START_MS).toISOString());
  url.searchParams.set('end', new Date(sourceEnd).toISOString());
  url.searchParams.set('limit', String(sourcePageLimit));
  url.searchParams.set('feed', 'sip');
  url.searchParams.set('sort', 'desc');
  url.searchParams.set('adjustment', 'split');

  const fetchSignal = createFetchSignal(signal);
  const candles: StockCandle[] = [];
  let nextPageToken: string | null = null;

  for (let page = 0; page < 25; page += 1) {
    signal?.throwIfAborted();
    if (nextPageToken) url.searchParams.set('page_token', nextPageToken);
    else url.searchParams.delete('page_token');

    const response = await fetch(url, {
      headers,
      cache: 'no-store',
      signal: fetchSignal,
    });
    const payload = (await response.json()) as unknown;
    if (!response.ok) {
      const message =
        payload &&
        typeof payload === 'object' &&
        typeof (payload as { message?: unknown }).message === 'string'
          ? (payload as { message: string }).message
          : 'Alpaca returned an error response.';
      throw new Error(message);
    }

    const alpacaPage = parseAlpacaPage(payload, normalizedSymbol);
    candles.push(...alpacaPage.candles);
    nextPageToken = alpacaPage.nextPageToken;
    if (candles.length >= sourceTarget || !nextPageToken) break;
  }

  const uniqueCandles = Array.from(
    new Map(candles.map((candle) => [candle.time, candle])).values(),
  ).sort((left, right) => left.time - right.time);
  const sessions = await fetchAlpacaCalendar(uniqueCandles, headers, signal);
  return buildAlpacaSessionCandles(uniqueCandles, sessions, interval)
    .filter(
      (candidate) => candidate.candle.time <= endTime && candidate.completeAt <= settlementCutoff,
    )
    .map((candidate) => candidate.candle)
    .slice(-safeLimit);
}

const getLookbackMs = (interval: string) => {
  if (interval === '1m') return ONE_MINUTE_LOOKBACK_MS;
  if (interval === '1d' || interval === '1w' || interval === '1M') return DAILY_LOOKBACK_MS;
  return INTRADAY_LOOKBACK_MS;
};

const getYahooInterval = (interval: string) =>
  DIRECT_YAHOO_INTERVALS[interval] ?? (AGGREGATED_INTERVAL_MS[interval] ? '60m' : null);

const createChartUrl = (
  symbol: string,
  interval: string,
  start: number,
  end: number,
  includePrePost = false,
) => {
  const yahooInterval = getYahooInterval(interval);
  if (!yahooInterval) {
    throw new Error(`Unsupported stock interval: ${interval}.`);
  }

  const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}`);
  url.searchParams.set('period1', String(Math.floor(start / 1000)));
  url.searchParams.set('period2', String(Math.ceil(end / 1000)));
  url.searchParams.set('interval', yahooInterval);
  url.searchParams.set('events', 'div,splits');
  url.searchParams.set('includePrePost', includePrePost ? 'true' : 'false');
  return url;
};

const DOT_SUFFIX_SYMBOL_PATTERN = /^([A-Z]{1,5})\.([A-Z])$/;

/**
 * Yahoo's spelling of a US class share or unit the catalogue writes with a dot.
 *
 * The catalogue (TradingView names) and Alpaca spell these `BRK.B` and `AAC.U`; Yahoo spells them
 * `BRK-B` and, for NYSE and NYSE American units, `AAC-UN`, and answers the dot form with a
 * symbol-level `Not Found`. The same shape is also a genuine Yahoo exchange suffix (`LI.V`,
 * `VOD.L`), so this is only ever a second attempt after the symbol as given was not found. The
 * market-data upstream applies the same rule (`yahooDotSuffixAlternative` in
 * `services/market-data/src/upstream/stocks.ts`).
 */
export const yahooDotSuffixAlternative = (symbol: string): string | null => {
  const match = symbol.match(DOT_SUFFIX_SYMBOL_PATTERN);
  if (!match) return null;
  return match[2] === 'U' ? `${match[1]}-UN` : `${match[1]}-${match[2]}`;
};

/**
 * Yahoo's answer to a symbol it does not know, for any window. A known symbol asked about a window
 * before its listing answers `Bad Request` instead, so that never triggers a respelling.
 */
export class YahooSymbolNotFoundError extends Error {}

const isYahooSymbolNotFound = (body: string) => {
  try {
    const payload = JSON.parse(body) as { chart?: { error?: { code?: unknown } | null } } | null;
    return payload?.chart?.error?.code === 'Not Found';
  } catch {
    return false;
  }
};

/**
 * Dot key -> the alternative spelling Yahoo answered, kept for the life of the process so a symbol
 * the watchlist or chart polls asks once, not twice. Only a resolved spelling is kept, so the map
 * is bounded by the listed class shares and units.
 */
const yahooResolvedSpellings = new Map<string, string>();

async function fetchYahooJson(
  url: URL,
  signal?: AbortSignal,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      accept: 'application/json',
      'user-agent': 'Mozilla/5.0 (compatible; ProCharting/1.0)',
    },
    cache: 'no-store',
    signal: createFetchSignal(signal, timeoutMs),
  });
  const body = await response.text();

  if (!response.ok) {
    const message = `Stock data service request failed with ${response.status}.`;
    const error = isYahooSymbolNotFound(body)
      ? new YahooSymbolNotFoundError(message)
      : new Error(message);
    // The status rides on the error so a caller can tell a rate limit from an outage.
    throw Object.assign(error, { status: response.status });
  }

  try {
    return JSON.parse(body) as unknown;
  } catch (error) {
    throw new Error('Stock data service returned invalid JSON.', { cause: error });
  }
}

// `currentTradingPeriod` carries the pre/regular/post windows of the session Yahoo
// considers current — during the small hours that is the *upcoming* session, which is
// exactly what "closed" should compare against.
const parseTradingWindows = (value: unknown): TradingWindows | undefined => {
  if (!value || typeof value !== 'object') return undefined;

  const windows: TradingWindows = {};
  for (const name of ['pre', 'regular', 'post'] as const) {
    const rawWindow = (value as Record<string, unknown>)[name];
    if (!rawWindow || typeof rawWindow !== 'object') continue;

    const start = toFiniteNumber((rawWindow as { start?: unknown }).start);
    const end = toFiniteNumber((rawWindow as { end?: unknown }).end);
    if (start === undefined || end === undefined) continue;

    windows[name] = { start: start * 1000, end: end * 1000 };
  }

  return windows.pre || windows.regular || windows.post ? windows : undefined;
};

const isWithinWindow = (time: number, window?: TradingWindow) =>
  window !== undefined && time >= window.start && time < window.end;

const dayOffset = (time: number) => ((time % DAY_MS) + DAY_MS) % DAY_MS;

// Same window, any day. Yahoo only reports the *current* session's boundaries, but a
// 24-hour poll can also carry yesterday's extended prints — and an exchange keeps the
// same clock every day, so matching on time-of-day catches those too. Wraps across UTC
// midnight (a US post session ends at 00:00 UTC).
const isWithinDailyWindow = (time: number, window?: TradingWindow) => {
  if (window === undefined) return false;
  if (window.end - window.start >= DAY_MS) return true;

  const start = dayOffset(window.start);
  const end = dayOffset(window.end);
  const offset = dayOffset(time);
  return start <= end ? offset >= start && offset < end : offset >= start || offset < end;
};

export const getMarketSession = (
  windows: TradingWindows | undefined,
  now = Date.now(),
): MarketSession => {
  // No window data (some indices, some foreign listings): keep the neutral reading
  // rather than claiming the market is shut.
  if (!windows) return 'regular';
  if (isWithinWindow(now, windows.regular)) return 'regular';
  if (isWithinWindow(now, windows.pre)) return 'pre';
  if (isWithinWindow(now, windows.post)) return 'post';
  return 'closed';
};

// A candle printed inside the pre or post window. Those prints must stay out of the
// candle series (the chart draws regular hours only) but they are what the
// extended-hours quote is made of.
export const isExtendedHoursCandle = (
  candle: StockCandle,
  windows: TradingWindows | undefined,
) =>
  isWithinDailyWindow(candle.time, windows?.pre) ||
  isWithinDailyWindow(candle.time, windows?.post);

/**
 * Reduces one `includePrePost` chart payload to the session readout TradingView
 * shows next to the symbol: which session is running, and — in pre/post — the last
 * extended print with its change measured against the last *regular* close (TV's
 * base: AAPL's 312.15 pre-market prints as +2.77 / +0.90% off the 309.38 close).
 */
export const deriveMarketSessionQuote = (
  chartData: YahooChartData,
  now = Date.now(),
): MarketSessionQuote => {
  const windows = chartData.meta.tradingWindows;
  const session = getMarketSession(windows, now);
  if (session !== 'pre' && session !== 'post') return { session };

  const activeWindow = session === 'pre' ? windows?.pre : windows?.post;
  let latest: StockCandle | undefined;
  for (const candle of chartData.candles) {
    if (isWithinWindow(candle.time, activeWindow)) latest = candle;
  }

  const regularClose =
    chartData.meta.regularMarketPrice ??
    [...chartData.candles].reverse().find((candle) => !isExtendedHoursCandle(candle, windows))
      ?.close;
  if (!latest || regularClose === undefined || regularClose === 0) return { session };

  const extendedChange = latest.close - regularClose;
  return {
    session,
    extendedPrice: latest.close,
    extendedChange,
    extendedChangePercent: (extendedChange / regularClose) * 100,
    extendedTime: latest.time,
  };
};

const parseYahooChartData = (
  payload: unknown,
  symbol: string,
  allowEmptyCandles = false,
): YahooChartData => {
  if (!payload || typeof payload !== 'object') {
    throw new Error(`Stock data service returned no chart data for ${symbol}.`);
  }

  const chart = (payload as { chart?: unknown }).chart;
  if (!chart || typeof chart !== 'object') {
    throw new Error(`Stock data service returned no chart data for ${symbol}.`);
  }

  const result = (chart as { result?: unknown }).result;
  const firstResult = Array.isArray(result) ? result[0] : undefined;
  if (!firstResult || typeof firstResult !== 'object') {
    const error = (chart as { error?: { description?: unknown } }).error;
    const description =
      error && typeof error.description === 'string' ? error.description : 'unknown error';
    throw new Error(`Stock data service returned no chart data for ${symbol}: ${description}.`);
  }

  const timestamps = (firstResult as { timestamp?: unknown }).timestamp;
  const quote = (firstResult as { indicators?: { quote?: unknown } }).indicators?.quote;
  const values = Array.isArray(quote) ? quote[0] : undefined;
  if (
    (!Array.isArray(timestamps) || !values || typeof values !== 'object') &&
    !allowEmptyCandles
  ) {
    throw new Error(`Stock data service returned an incomplete chart for ${symbol}.`);
  }

  const candleValues = values && typeof values === 'object' ? values : {};
  const candleTimestamps = Array.isArray(timestamps) ? timestamps : [];
  const open = (candleValues as { open?: unknown }).open;
  const high = (candleValues as { high?: unknown }).high;
  const low = (candleValues as { low?: unknown }).low;
  const close = (candleValues as { close?: unknown }).close;
  const volume = (candleValues as { volume?: unknown }).volume;
  const candles: StockCandle[] = [];
  const candleTimes: number[] = [];
  let latestCandleTime: number | undefined;

  candleTimestamps.forEach((rawTimestamp, index) => {
    const time = toFiniteNumber(rawTimestamp);
    if (time !== undefined) {
      candleTimes.push(time * 1000);
      latestCandleTime = Math.max(latestCandleTime ?? -Infinity, time * 1000);
    }
    const candleOpen = Array.isArray(open) ? toFiniteNumber(open[index]) : undefined;
    const candleHigh = Array.isArray(high) ? toFiniteNumber(high[index]) : undefined;
    const candleLow = Array.isArray(low) ? toFiniteNumber(low[index]) : undefined;
    const candleClose = Array.isArray(close) ? toFiniteNumber(close[index]) : undefined;
    const candleVolume = Array.isArray(volume) ? (toFiniteNumber(volume[index]) ?? 0) : 0;

    if (
      time === undefined ||
      candleOpen === undefined ||
      candleHigh === undefined ||
      candleLow === undefined ||
      candleClose === undefined
    ) {
      return;
    }

    candles.push({
      time: time * 1000,
      open: candleOpen,
      high: candleHigh,
      low: candleLow,
      close: candleClose,
      volume: candleVolume,
    });
  });

  const meta = (firstResult as { meta?: unknown }).meta;
  const rawMeta = meta && typeof meta === 'object' ? meta : {};
  const parsedMeta: YahooChartMeta = {
    currency:
      typeof (rawMeta as { currency?: unknown }).currency === 'string'
        ? (rawMeta as { currency: string }).currency
        : undefined,
    regularMarketPrice: toFiniteNumber(
      (rawMeta as { regularMarketPrice?: unknown }).regularMarketPrice,
    ),
    regularMarketTime: toFiniteNumber(
      (rawMeta as { regularMarketTime?: unknown }).regularMarketTime,
    ),
    exchangeTimezoneName:
      typeof (rawMeta as { exchangeTimezoneName?: unknown }).exchangeTimezoneName === 'string'
        ? (rawMeta as { exchangeTimezoneName: string }).exchangeTimezoneName
        : undefined,
    instrumentType:
      typeof (rawMeta as { instrumentType?: unknown }).instrumentType === 'string'
        ? (rawMeta as { instrumentType: string }).instrumentType
        : undefined,
    regularMarketDayHigh: toFiniteNumber(
      (rawMeta as { regularMarketDayHigh?: unknown }).regularMarketDayHigh,
    ),
    regularMarketDayLow: toFiniteNumber(
      (rawMeta as { regularMarketDayLow?: unknown }).regularMarketDayLow,
    ),
    regularMarketVolume: toFiniteNumber(
      (rawMeta as { regularMarketVolume?: unknown }).regularMarketVolume,
    ),
    previousClose: toFiniteNumber((rawMeta as { previousClose?: unknown }).previousClose),
    chartPreviousClose: toFiniteNumber(
      (rawMeta as { chartPreviousClose?: unknown }).chartPreviousClose,
    ),
    shortName:
      typeof (rawMeta as { shortName?: unknown }).shortName === 'string'
        ? (rawMeta as { shortName: string }).shortName
        : undefined,
    longName:
      typeof (rawMeta as { longName?: unknown }).longName === 'string'
        ? (rawMeta as { longName: string }).longName
        : undefined,
    exchangeName:
      typeof (rawMeta as { exchangeName?: unknown }).exchangeName === 'string'
        ? (rawMeta as { exchangeName: string }).exchangeName
        : undefined,
    fullExchangeName:
      typeof (rawMeta as { fullExchangeName?: unknown }).fullExchangeName === 'string'
        ? (rawMeta as { fullExchangeName: string }).fullExchangeName
        : undefined,
    hasPrePostMarketData:
      typeof (rawMeta as { hasPrePostMarketData?: unknown }).hasPrePostMarketData === 'boolean'
        ? (rawMeta as { hasPrePostMarketData: boolean }).hasPrePostMarketData
        : undefined,
    tradingWindows: parseTradingWindows(
      (rawMeta as { currentTradingPeriod?: unknown }).currentTradingPeriod,
    ),
  };

  candles.sort((left, right) => left.time - right.time);
  if (candles.length === 0 && !allowEmptyCandles) {
    throw new Error(`Stock data service returned no usable candles for ${symbol}.`);
  }

  return {
    candles,
    meta: parsedMeta,
    latestCandleTime,
    candleTimes: candleTimes.sort((a, b) => a - b),
    corporateActionTimes: parseCorporateActionTimes((firstResult as { events?: unknown }).events),
  };
};

/** The ex-dates of the dividends and the dates of the splits in a chart's `events`. */
const parseCorporateActionTimes = (events: unknown): number[] => {
  if (!events || typeof events !== 'object') return [];
  const times: number[] = [];
  for (const kind of ['dividends', 'splits'] as const) {
    const entries = (events as Record<string, unknown>)[kind];
    if (!entries || typeof entries !== 'object') continue;
    for (const entry of Object.values(entries)) {
      const date = toFiniteNumber((entry as { date?: unknown } | null)?.date);
      if (date !== undefined) times.push(date * 1000);
    }
  }
  return times;
};

const aggregateCandles = (candles: readonly StockCandle[], intervalMs: number): StockCandle[] => {
  const aggregated = new Map<number, StockCandle>();

  for (const candle of candles) {
    const bucketTime = Math.floor(candle.time / intervalMs) * intervalMs;
    const existing = aggregated.get(bucketTime);

    if (existing) {
      existing.high = Math.max(existing.high, candle.high);
      existing.low = Math.min(existing.low, candle.low);
      existing.close = candle.close;
      existing.volume += candle.volume;
      continue;
    }

    aggregated.set(bucketTime, {
      time: bucketTime,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
    });
  }

  return Array.from(aggregated.values()).sort((left, right) => left.time - right.time);
};

export async function fetchYahooChartData(
  symbol: string,
  interval: string,
  endTime = Date.now(),
  startTime = endTime - getLookbackMs(interval),
  options: { allowEmptyCandles?: boolean; includePrePost?: boolean; signal?: AbortSignal } = {},
): Promise<YahooChartData> {
  const normalizedSymbol = normalizeStockSymbol(symbol);
  const requestChart = (yahooSymbol: string) =>
    fetchYahooJson(
      createChartUrl(yahooSymbol, interval, startTime, endTime, options.includePrePost),
      options.signal,
    );
  const resolvedSymbol = yahooResolvedSpellings.get(normalizedSymbol);
  let payload: unknown;
  try {
    payload = await requestChart(resolvedSymbol ?? normalizedSymbol);
  } catch (error) {
    const alternative = resolvedSymbol ? null : yahooDotSuffixAlternative(normalizedSymbol);
    if (!alternative || !(error instanceof YahooSymbolNotFoundError)) throw error;
    payload = await requestChart(alternative);
    yahooResolvedSpellings.set(normalizedSymbol, alternative);
  }
  const chartData = parseYahooChartData(payload, normalizedSymbol, options.allowEmptyCandles);
  const aggregationIntervalMs = AGGREGATED_INTERVAL_MS[interval];
  const candles = aggregationIntervalMs
    ? aggregateCandles(chartData.candles, aggregationIntervalMs)
    : chartData.candles;

  return { ...chartData, candles };
}

export const limitCandles = (candles: readonly StockCandle[], limit = 1000) => {
  const safeLimit = Math.max(1, Math.min(5000, Math.floor(limit)));
  return candles.slice(-safeLimit);
};

/**
 * Instruments whose daily row closes at the exchange's official close. A currency, crypto or index
 * daily row is a different measurement from `meta.previousClose` (a rounded or snapshot value), so
 * a disagreement there says nothing about which is right.
 */
const OFFICIAL_DAILY_CLOSE_TYPES = new Set(['EQUITY', 'ETF']);

/**
 * Preserve the selected baseline's provenance for quote consistency audits.
 *
 * The baseline is `meta.previousClose`, dated by the preceding daily row when that row closes at
 * it. When the row closes elsewhere, its close replaces `meta.previousClose` only for a stock or
 * ETF, only if `intradayCandleTimes` show the row is the session immediately before the quote's,
 * and only if no dividend or split falls on the quote's session. Yahoo's metadata can carry a sub-cent print as
 * the close (MU on 2026-12-09: 665.0546 against the official 665.15), while on an ex-date it
 * carries the dividend-adjusted close, which must stay undated.
 *
 * @param intradayCandleTimes - Candle times of the quote's intraday chart, which name the
 *   preceding session independently of the daily rows.
 * @returns The close and its candle time in milliseconds, or an undated provider fallback.
 */
export const getPreviousCloseReference = (
  { candles, meta, latestCandleTime, candleTimes, corporateActionTimes }: YahooChartData,
  intradayCandleTimes?: readonly number[],
) => {
  const previousClose = meta.previousClose ?? meta.chartPreviousClose;
  const fallback = previousClose === undefined ? undefined : { price: previousClose, time: null };
  // Yahoo can publish a fresh quote while its matching daily OHLC row is null.
  // Anchor the baseline to the quote's trading date, not the filtered array's position.
  const quoteTime =
    meta.regularMarketPrice !== undefined && meta.regularMarketTime !== undefined
      ? meta.regularMarketTime * 1000
      : candles.at(-1)?.time;
  if (quoteTime === undefined) return fallback;

  let dateFormatter: Intl.DateTimeFormat;
  try {
    dateFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: meta.exchangeTimezoneName ?? 'UTC',
    });
  } catch {
    dateFormatter = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' });
  }
  // Futures can label the evening session with tomorrow's date, even on a null row.
  const tradingTime =
    meta.instrumentType === 'FUTURE' && meta.regularMarketPrice !== undefined
      ? Math.max(quoteTime, latestCandleTime ?? quoteTime)
      : quoteTime;
  const quoteDate = dateFormatter.format(tradingTime);
  const times = candleTimes ?? candles.map((candle) => candle.time);
  for (let index = times.length - 1; index >= 0; index -= 1) {
    const time = times[index];
    if (time !== undefined && time < tradingTime && dateFormatter.format(time) !== quoteDate) {
      const candle = candles.find((candidate) => candidate.time === time);
      // Never date the official close with an older candle when the previous row
      // is incomplete. Yahoo serializes daily closes as float32 values.
      if (
        candle &&
        (meta.previousClose === undefined ||
          Math.fround(candle.close) === Math.fround(meta.previousClose))
      ) {
        return { price: meta.previousClose ?? candle.close, time };
      }
      const rowDate = dateFormatter.format(time);
      const precedingIntradayTime = intradayCandleTimes?.findLast(
        (intradayTime) =>
          intradayTime < tradingTime && dateFormatter.format(intradayTime) !== quoteDate,
      );
      if (
        candle &&
        candle.close > 0 &&
        meta.instrumentType !== undefined &&
        OFFICIAL_DAILY_CLOSE_TYPES.has(meta.instrumentType) &&
        precedingIntradayTime !== undefined &&
        dateFormatter.format(precedingIntradayTime) === rowDate &&
        !corporateActionTimes?.some((actionTime) => dateFormatter.format(actionTime) === quoteDate)
      ) {
        return { price: candle.close, time };
      }
      return fallback;
    }
  }
  return fallback;
};

export const getPreviousClose = (chartData: YahooChartData) =>
  getPreviousCloseReference(chartData)?.price;

export const buildYahooSearchUrl = (query: string) => {
  const url = new URL(YAHOO_SEARCH_URL);
  url.searchParams.set('q', query);
  url.searchParams.set('quotesCount', '30');
  url.searchParams.set('newsCount', '0');
  url.searchParams.set('enableFuzzyQuery', 'false');
  return url;
};

export async function fetchYahooSearch(query: string, signal?: AbortSignal): Promise<unknown> {
  return fetchYahooJson(buildYahooSearchUrl(query), signal, SEARCH_FETCH_TIMEOUT_MS);
}

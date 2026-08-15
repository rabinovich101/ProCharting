import { isStockLogoIdentityMatch } from '../../../lib/stockIdentity.ts';

export const YAHOO_CHART_BASE = 'https://query2.finance.yahoo.com/v8/finance/chart';
export const YAHOO_SEARCH_URL = 'https://query2.finance.yahoo.com/v1/finance/search';
export const TRADINGVIEW_STOCK_SCAN_URL = 'https://scanner.tradingview.com/global/scan';
export const ALPACA_DATA_BASE = 'https://data.alpaca.markets';
const TRADINGVIEW_LOGO_CDN_URL = 'https://s3-symbol-logo.tradingview.com';

export const STOCK_SYMBOL_PATTERN = /^[A-Z]{1,5}(?:\.[A-Z])?$/;
// Yahoo index symbols use caret prefixes (for example, ^GSPC) and some
// international markets use numeric or multi-part tickers (000001.SS).
// Keep this intentionally character-restricted before putting it in a URL.
export const YAHOO_SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.^-]{0,29}$/;

const DAY_MS = 24 * 60 * 60 * 1000;
const INTRADAY_LOOKBACK_MS = 60 * DAY_MS;
const ONE_MINUTE_LOOKBACK_MS = 7 * DAY_MS;
const DAILY_LOOKBACK_MS = 5 * 365 * DAY_MS;
const FETCH_TIMEOUT_MS = 12_000;
export const ALPACA_HISTORY_START_MS = Date.UTC(2020, 6, 27);

const createFetchSignal = (signal?: AbortSignal) => {
  signal?.throwIfAborted();
  const timeoutSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
};

const ALPACA_INTRADAY_TIMEFRAMES: Record<string, string> = {
  '1m': '1Min',
  '5m': '5Min',
  '15m': '15Min',
  '30m': '30Min',
  '1h': '1Hour',
  '4h': '4Hour',
  '8h': '8Hour',
  '12h': '12Hour',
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
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketVolume?: number;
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
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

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

export async function fetchAlpacaIntradayCandles(
  symbol: string,
  interval: string,
  endTime = Date.now(),
  limit = 1000,
  signal?: AbortSignal,
): Promise<StockCandle[] | null> {
  signal?.throwIfAborted();
  const normalizedSymbol = normalizeStockSymbol(symbol);
  const timeframe = ALPACA_INTRADAY_TIMEFRAMES[interval];
  const headers = getAlpacaHeaders();
  if (!timeframe || !STOCK_SYMBOL_PATTERN.test(normalizedSymbol) || !headers) return null;
  if (endTime <= ALPACA_HISTORY_START_MS) return [];
  const safeLimit = Math.max(1, Math.min(10_000, Math.floor(limit)));

  const url = new URL(`${ALPACA_DATA_BASE}/v2/stocks/${encodeURIComponent(normalizedSymbol)}/bars`);
  url.searchParams.set('timeframe', timeframe);
  url.searchParams.set('start', new Date(ALPACA_HISTORY_START_MS).toISOString());
  url.searchParams.set('end', new Date(endTime).toISOString());
  url.searchParams.set('limit', String(safeLimit));
  url.searchParams.set('feed', 'iex');
  url.searchParams.set('sort', 'desc');
  url.searchParams.set('adjustment', 'all');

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
    if (candles.length >= safeLimit || !nextPageToken) break;
  }

  return Array.from(new Map(candles.map((candle) => [candle.time, candle])).values())
    .sort((left, right) => left.time - right.time)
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

async function fetchYahooJson(url: URL, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      accept: 'application/json',
      'user-agent': 'Mozilla/5.0 (compatible; ProCharting/1.0)',
    },
    cache: 'no-store',
    signal: createFetchSignal(signal),
  });
  const body = await response.text();

  if (!response.ok) {
    throw new Error(`Stock data service request failed with ${response.status}.`);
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

const parseYahooChartData = (payload: unknown, symbol: string): YahooChartData => {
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
  if (!Array.isArray(timestamps) || !values || typeof values !== 'object') {
    throw new Error(`Stock data service returned an incomplete chart for ${symbol}.`);
  }

  const open = (values as { open?: unknown }).open;
  const high = (values as { high?: unknown }).high;
  const low = (values as { low?: unknown }).low;
  const close = (values as { close?: unknown }).close;
  const volume = (values as { volume?: unknown }).volume;
  const candles: StockCandle[] = [];

  timestamps.forEach((rawTimestamp, index) => {
    const time = toFiniteNumber(rawTimestamp);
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
    regularMarketDayHigh: toFiniteNumber(
      (rawMeta as { regularMarketDayHigh?: unknown }).regularMarketDayHigh,
    ),
    regularMarketDayLow: toFiniteNumber(
      (rawMeta as { regularMarketDayLow?: unknown }).regularMarketDayLow,
    ),
    regularMarketVolume: toFiniteNumber(
      (rawMeta as { regularMarketVolume?: unknown }).regularMarketVolume,
    ),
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
  if (candles.length === 0) {
    throw new Error(`Stock data service returned no usable candles for ${symbol}.`);
  }

  return { candles, meta: parsedMeta };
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
  options: { includePrePost?: boolean; signal?: AbortSignal } = {},
): Promise<YahooChartData> {
  const normalizedSymbol = normalizeStockSymbol(symbol);
  const url = createChartUrl(
    normalizedSymbol,
    interval,
    startTime,
    endTime,
    options.includePrePost,
  );
  const chartData = parseYahooChartData(
    await fetchYahooJson(url, options.signal),
    normalizedSymbol,
  );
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

export const getPreviousClose = (candles: readonly StockCandle[], fallback?: number) => {
  if (candles.length >= 2) return candles[candles.length - 2]!.close;
  return fallback;
};

export const buildYahooSearchUrl = (query: string) => {
  const url = new URL(YAHOO_SEARCH_URL);
  url.searchParams.set('q', query);
  url.searchParams.set('quotesCount', '30');
  url.searchParams.set('newsCount', '0');
  url.searchParams.set('enableFuzzyQuery', 'false');
  return url;
};

export async function fetchYahooSearch(query: string): Promise<unknown> {
  return fetchYahooJson(buildYahooSearchUrl(query));
}

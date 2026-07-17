export const YAHOO_CHART_BASE = 'https://query2.finance.yahoo.com/v8/finance/chart';
export const YAHOO_SEARCH_URL = 'https://query2.finance.yahoo.com/v1/finance/search';
export const TRADINGVIEW_STOCK_SCAN_URL = 'https://scanner.tradingview.com/global/scan';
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
      return ticker ? [[ticker, result.symbol] as const] : [];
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
    const symbol = requestedSymbols.get(ticker);
    const logoId = fields[1];
    if (!symbol || typeof logoId !== 'string' || !/^[a-z0-9/_-]+$/i.test(logoId)) continue;
    iconUrls[symbol] = `${TRADINGVIEW_LOGO_CDN_URL}/${logoId}--big.svg`;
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
        'Yahoo Finance';

      results.push({ symbol: rawSymbol, name, exchange, kind: quoteType === 'INDEX' ? 'index' : 'stock' });
      return results;
    }, [])
    .slice(0, 30);
};

const toFiniteNumber = (value: unknown): number | undefined => {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

const getLookbackMs = (interval: string) => {
  if (interval === '1m') return ONE_MINUTE_LOOKBACK_MS;
  if (interval === '1d' || interval === '1w' || interval === '1M') return DAILY_LOOKBACK_MS;
  return INTRADAY_LOOKBACK_MS;
};

const getYahooInterval = (interval: string) =>
  DIRECT_YAHOO_INTERVALS[interval] ?? (AGGREGATED_INTERVAL_MS[interval] ? '60m' : null);

const createChartUrl = (symbol: string, interval: string, start: number, end: number) => {
  const yahooInterval = getYahooInterval(interval);
  if (!yahooInterval) {
    throw new Error(`Unsupported stock interval: ${interval}.`);
  }

  const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}`);
  url.searchParams.set('period1', String(Math.floor(start / 1000)));
  url.searchParams.set('period2', String(Math.ceil(end / 1000)));
  url.searchParams.set('interval', yahooInterval);
  url.searchParams.set('events', 'div,splits');
  url.searchParams.set('includePrePost', 'false');
  return url;
};

async function fetchYahooJson(url: URL): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      headers: {
        accept: 'application/json',
        'user-agent': 'Mozilla/5.0 (compatible; ProCharting/1.0)',
      },
      cache: 'no-store',
      signal: controller.signal,
    });
    const body = await response.text();

    if (!response.ok) {
      throw new Error(`Yahoo Finance request failed with ${response.status}.`);
    }

    try {
      return JSON.parse(body) as unknown;
    } catch (error) {
      throw new Error('Yahoo Finance returned invalid JSON.', { cause: error });
    }
  } finally {
    clearTimeout(timeout);
  }
}

const parseYahooChartData = (payload: unknown, symbol: string): YahooChartData => {
  if (!payload || typeof payload !== 'object') {
    throw new Error(`Yahoo Finance returned no chart data for ${symbol}.`);
  }

  const chart = (payload as { chart?: unknown }).chart;
  if (!chart || typeof chart !== 'object') {
    throw new Error(`Yahoo Finance returned no chart data for ${symbol}.`);
  }

  const result = (chart as { result?: unknown }).result;
  const firstResult = Array.isArray(result) ? result[0] : undefined;
  if (!firstResult || typeof firstResult !== 'object') {
    const error = (chart as { error?: { description?: unknown } }).error;
    const description =
      error && typeof error.description === 'string' ? error.description : 'unknown error';
    throw new Error(`Yahoo Finance returned no chart data for ${symbol}: ${description}.`);
  }

  const timestamps = (firstResult as { timestamp?: unknown }).timestamp;
  const quote = (firstResult as { indicators?: { quote?: unknown } }).indicators?.quote;
  const values = Array.isArray(quote) ? quote[0] : undefined;
  if (!Array.isArray(timestamps) || !values || typeof values !== 'object') {
    throw new Error(`Yahoo Finance returned an incomplete chart for ${symbol}.`);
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
  };

  candles.sort((left, right) => left.time - right.time);
  if (candles.length === 0) {
    throw new Error(`Yahoo Finance returned no usable candles for ${symbol}.`);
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
): Promise<YahooChartData> {
  const normalizedSymbol = normalizeStockSymbol(symbol);
  const url = createChartUrl(normalizedSymbol, interval, startTime, endTime);
  const chartData = parseYahooChartData(await fetchYahooJson(url), normalizedSymbol);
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

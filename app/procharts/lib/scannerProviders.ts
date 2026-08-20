import 'server-only';

import { getAssetIconUrl } from '@/lib/assetIcons';
import { INDEX_SEEDS, STOCK_SEEDS } from '@/lib/marketCatalog';
import { redisJsonCache } from '@/lib/redis-cache';
import {
  isUsdEquivalentQuote,
  SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS,
  type ScannerAssetGroup,
  type ScannerRow,
} from '@/lib/scanner';
import {
  assertTradingViewIndexMembership,
  normalizeTradingViewStockRows,
  normalizeTradingViewTechnicals,
  TRADINGVIEW_STOCK_COLUMNS,
} from '@/lib/scannerTradingView';
import { fetchYahooChartData, getPreviousClose } from '@/app/api/stocks/_lib';

const CRYPTO_CACHE_MS = 5_000;
const YAHOO_CACHE_MS = 15_000;
const YAHOO_LOOKBACK_MS = 10 * 24 * 60 * 60 * 1000;
const TRADINGVIEW_STOCK_CACHE_MS = 60_000;
const TRADINGVIEW_TECHNICAL_CACHE_MAX_ENTRIES = 8;
const TRADINGVIEW_STOCK_SCAN_URL = 'https://scanner.tradingview.com/america/scan';

interface CachedRows {
  expiresAt: number;
  rows: ScannerRow[];
}

interface BinanceMarketConfig {
  key: string;
  assetGroup: 'spot' | 'futures';
  market: string;
  venue: string;
  prefix: string;
  exchangeInfoUrl: string;
  tickerUrl: string;
  statusField: 'status' | 'contractStatus';
}

interface BybitMarketConfig {
  key: string;
  category: 'spot' | 'linear' | 'inverse';
  assetGroup: 'spot' | 'futures';
  market: string;
  venue: string;
  prefix: string;
}

const memoryCache = new Map<string, CachedRows>();

const BINANCE_MARKETS: readonly BinanceMarketConfig[] = [
  {
    key: 'binance-spot',
    assetGroup: 'spot',
    market: 'Binance',
    venue: 'binance-spot',
    prefix: '',
    exchangeInfoUrl: 'https://api.binance.com/api/v3/exchangeInfo',
    tickerUrl: 'https://api.binance.com/api/v3/ticker/24hr',
    statusField: 'status',
  },
  {
    key: 'binance-futures',
    assetGroup: 'futures',
    market: 'Binance USD-M',
    venue: 'binance-futures',
    prefix: 'BINANCE_FUTURES:',
    exchangeInfoUrl: 'https://fapi.binance.com/fapi/v1/exchangeInfo',
    tickerUrl: 'https://fapi.binance.com/fapi/v1/ticker/24hr',
    statusField: 'status',
  },
  {
    key: 'binance-coinm',
    assetGroup: 'futures',
    market: 'Binance COIN-M',
    venue: 'binance-coinm',
    prefix: 'BINANCE_COINM:',
    exchangeInfoUrl: 'https://dapi.binance.com/dapi/v1/exchangeInfo',
    tickerUrl: 'https://dapi.binance.com/dapi/v1/ticker/24hr',
    statusField: 'contractStatus',
  },
];

const BYBIT_MARKETS: readonly BybitMarketConfig[] = [
  {
    key: 'bybit-spot',
    category: 'spot',
    assetGroup: 'spot',
    market: 'Bybit',
    venue: 'bybit-spot',
    prefix: 'BYBIT:',
  },
  {
    key: 'bybit-linear',
    category: 'linear',
    assetGroup: 'futures',
    market: 'Bybit Linear',
    venue: 'bybit-futures',
    prefix: 'BYBIT_FUTURES:',
  },
  {
    key: 'bybit-inverse',
    category: 'inverse',
    assetGroup: 'futures',
    market: 'Bybit Inverse',
    venue: 'bybit-inverse',
    prefix: 'BYBIT_INVERSE:',
  },
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textValue = (value: unknown) => (typeof value === 'string' ? value : '');

const numberValue = (value: unknown) => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const waitForSignal = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const handleAbort = () =>
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException('Scanner request cancelled.', 'AbortError'),
      );
    signal.addEventListener('abort', handleAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', handleAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', handleAbort);
        reject(error);
      },
    );
  });
};

const fetchJson = async (url: string, signal?: AbortSignal): Promise<unknown> => {
  const response = await fetch(url, { cache: 'no-store', signal });
  const data: unknown = await response.json();
  if (!response.ok) throw new Error(`Market provider returned HTTP ${response.status}.`);
  return data;
};

const fetchTradingViewStocks = async (signal?: AbortSignal): Promise<unknown> => {
  const response = await fetch(TRADINGVIEW_STOCK_SCAN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      filter: [{ left: 'type', operation: 'equal', right: 'stock' }],
      options: { lang: 'en' },
      markets: ['america'],
      symbols: { query: { types: [] }, tickers: [] },
      columns: TRADINGVIEW_STOCK_COLUMNS,
      sort: { sortBy: 'Value.Traded', sortOrder: 'desc' },
      range: [0, 20_000],
    }),
    cache: 'no-store',
    signal,
  });
  const data: unknown = await response.json();
  if (!response.ok) throw new Error(`TradingView scanner returned HTTP ${response.status}.`);
  return data;
};

const withCachedRows = async (
  key: string,
  ttlMs: number,
  load: () => Promise<ScannerRow[]>,
  options: { allowStale?: boolean; signal?: AbortSignal } = {},
) => {
  options.signal?.throwIfAborted();
  const now = Date.now();
  const cached = memoryCache.get(key);
  if (cached && cached.expiresAt > now) return cached.rows;

  const redisCached = await waitForSignal(
    redisJsonCache.get<ScannerRow[]>(`scanner:${key}`),
    options.signal,
  );
  if (redisCached) {
    memoryCache.set(key, { expiresAt: now + ttlMs, rows: redisCached });
    return redisCached;
  }

  try {
    const rows = await waitForSignal(load(), options.signal);
    options.signal?.throwIfAborted();
    memoryCache.set(key, { expiresAt: now + ttlMs, rows });
    await waitForSignal(redisJsonCache.set(`scanner:${key}`, rows, ttlMs), options.signal);
    return rows;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (options.allowStale !== false && cached) return cached.rows;
    throw error;
  }
};

export const normalizeBinanceScannerRows = (
  tickerPayload: unknown,
  exchangeInfoPayload: unknown,
  config: BinanceMarketConfig,
): ScannerRow[] => {
  if (!Array.isArray(tickerPayload) || !isRecord(exchangeInfoPayload) || !Array.isArray(exchangeInfoPayload.symbols)) {
    throw new Error(`${config.market} returned an unexpected scanner payload.`);
  }

  const instruments = new Map<string, { base: string; quote: string }>();
  for (const value of exchangeInfoPayload.symbols) {
    if (!isRecord(value)) continue;
    const symbol = textValue(value.symbol);
    const base = textValue(value.baseAsset);
    const quote = textValue(value.quoteAsset);
    const status = textValue(value[config.statusField]);
    if (!symbol || !base || !quote || status !== 'TRADING') continue;
    if (!isUsdEquivalentQuote(quote)) continue;
    if (config.assetGroup === 'futures' && textValue(value.contractType) && !textValue(value.contractType).includes('PERPETUAL')) continue;
    instruments.set(symbol, { base, quote });
  }

  return tickerPayload.flatMap((value): ScannerRow[] => {
    if (!isRecord(value)) return [];
    const symbol = textValue(value.symbol);
    const instrument = instruments.get(symbol);
    if (!instrument) return [];
    const price = numberValue(value.lastPrice);
    if (price <= 0) return [];

    return [{
      id: `${config.prefix}${symbol}`,
      symbol,
      name: `${instrument.base} / ${instrument.quote}`,
      assetGroup: config.assetGroup,
      venue: config.venue,
      market: config.market,
      currency: instrument.quote,
      price,
      change: numberValue(value.priceChange),
      changePercent: numberValue(value.priceChangePercent),
      high: numberValue(value.highPrice),
      low: numberValue(value.lowPrice),
      volume: numberValue(value.volume),
      quoteVolume: numberValue(value.quoteVolume),
      iconUrl: getAssetIconUrl(instrument.base),
    }];
  });
};

const loadBinanceMarket = (
  config: BinanceMarketConfig,
  signal?: AbortSignal,
  allowStale = true,
) =>
  withCachedRows(config.key, CRYPTO_CACHE_MS, async () => {
    const [exchangeInfo, tickers] = await Promise.all([
      fetchJson(config.exchangeInfoUrl, signal),
      fetchJson(config.tickerUrl, signal),
    ]);
    return normalizeBinanceScannerRows(tickers, exchangeInfo, config);
  }, { allowStale, signal });

const loadBybitInstruments = async (category: BybitMarketConfig['category'], signal?: AbortSignal) => {
  const instruments: unknown[] = [];
  let cursor = '';

  do {
    const url = new URL('https://api.bybit.com/v5/market/instruments-info');
    url.searchParams.set('category', category);
    url.searchParams.set('limit', '1000');
    if (cursor) url.searchParams.set('cursor', cursor);
    const payload = await fetchJson(url.toString(), signal);
    if (!isRecord(payload) || numberValue(payload.retCode) !== 0 || !isRecord(payload.result) || !Array.isArray(payload.result.list)) {
      throw new Error('Bybit returned an unexpected instruments payload.');
    }
    instruments.push(...payload.result.list);
    cursor = textValue(payload.result.nextPageCursor);
  } while (cursor);

  return instruments;
};

export const normalizeBybitScannerRows = (
  tickerPayload: unknown,
  instrumentPayload: unknown[],
  config: BybitMarketConfig,
): ScannerRow[] => {
  if (!isRecord(tickerPayload) || numberValue(tickerPayload.retCode) !== 0 || !isRecord(tickerPayload.result) || !Array.isArray(tickerPayload.result.list)) {
    throw new Error(`${config.market} returned an unexpected ticker payload.`);
  }

  const instruments = new Map<string, { base: string; quote: string }>();
  for (const value of instrumentPayload) {
    if (!isRecord(value) || textValue(value.status) !== 'Trading') continue;
    const symbol = textValue(value.symbol);
    const base = textValue(value.baseCoin);
    const quote = textValue(value.quoteCoin);
    if (symbol && base && quote && isUsdEquivalentQuote(quote)) instruments.set(symbol, { base, quote });
  }

  return tickerPayload.result.list.flatMap((value): ScannerRow[] => {
    if (!isRecord(value)) return [];
    const symbol = textValue(value.symbol);
    const instrument = instruments.get(symbol);
    if (!instrument) return [];
    const price = numberValue(value.lastPrice);
    if (price <= 0) return [];
    const previous = numberValue(value.prevPrice24h);
    const change = previous > 0 ? price - previous : 0;

    return [{
      id: `${config.prefix}${symbol}`,
      symbol,
      name: `${instrument.base} / ${instrument.quote}`,
      assetGroup: config.assetGroup,
      venue: config.venue,
      market: config.market,
      currency: instrument.quote,
      price,
      change,
      changePercent: numberValue(value.price24hPcnt) * 100,
      high: numberValue(value.highPrice24h),
      low: numberValue(value.lowPrice24h),
      volume: numberValue(value.volume24h),
      quoteVolume: numberValue(value.turnover24h),
      iconUrl: getAssetIconUrl(instrument.base),
    }];
  });
};

const loadBybitMarket = (
  config: BybitMarketConfig,
  signal?: AbortSignal,
  allowStale = true,
) =>
  withCachedRows(config.key, CRYPTO_CACHE_MS, async () => {
    const tickerUrl = new URL('https://api.bybit.com/v5/market/tickers');
    tickerUrl.searchParams.set('category', config.category);
    const [instruments, tickers] = await Promise.all([
      loadBybitInstruments(config.category, signal),
      fetchJson(tickerUrl.toString(), signal),
    ]);
    return normalizeBybitScannerRows(tickers, instruments, config);
  }, { allowStale, signal });

const mapWithConcurrency = async <T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
  signal?: AbortSignal,
) => {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (nextIndex < values.length) {
      signal?.throwIfAborted();
      const index = nextIndex++;
      results[index] = await mapper(values[index]!);
    }
  });
  await Promise.all(workers);
  return results;
};

const loadYahooGroup = (
  assetGroup: 'stocks' | 'indices',
  options: { signal?: AbortSignal; strict?: boolean } = {},
) =>
  withCachedRows(`yahoo-${assetGroup}${options.strict ? ':strict' : ''}`, YAHOO_CACHE_MS, async () => {
    const now = Date.now();
    const seeds = assetGroup === 'stocks'
      ? STOCK_SEEDS.map((seed) => ({ ...seed }))
      : INDEX_SEEDS.map(([symbol, name, exchange]) => ({ symbol, name, exchange, color: '#2962ff' }));
    let unavailable = 0;
    const results = await mapWithConcurrency(seeds, 6, async (seed): Promise<ScannerRow | null> => {
      try {
        const chart = await fetchYahooChartData(seed.symbol, '1d', now, now - YAHOO_LOOKBACK_MS, {
          signal: options.signal,
        });
        const latest = chart.candles[chart.candles.length - 1];
        if (!latest) {
          unavailable += 1;
          return null;
        }
        const price = chart.meta.regularMarketPrice ?? latest.close;
        const previous = getPreviousClose(chart.candles, chart.meta.chartPreviousClose) ?? price;
        const volume = chart.meta.regularMarketVolume ?? latest.volume;
        const change = price - previous;

        return {
          id: `${assetGroup === 'stocks' ? 'STOCK:' : 'INDEX:'}${seed.symbol}`,
          symbol: seed.symbol,
          name: seed.name,
          assetGroup,
          venue: assetGroup,
          market: chart.meta.fullExchangeName || seed.exchange,
          currency: chart.meta.currency || '',
          price,
          change,
          changePercent: previous ? (change / previous) * 100 : 0,
          high: chart.meta.regularMarketDayHigh ?? latest.high,
          low: chart.meta.regularMarketDayLow ?? latest.low,
          volume,
          quoteVolume: price * volume,
          color: seed.color,
        };
      } catch (error) {
        if (options.signal?.aborted) throw error;
        unavailable += 1;
        return null;
      }
    }, options.signal);
    if (options.strict && unavailable > 0) {
      throw new Error(`${unavailable} ${assetGroup} symbols are temporarily unavailable.`);
    }
    return results.filter((row): row is ScannerRow => row !== null);
  }, { allowStale: !options.strict, signal: options.signal });

const loadTradingViewStocks = async (
  signal?: AbortSignal,
  options: { allowStale?: boolean; requiresIndexData?: boolean } = {},
) => {
  const rows = await withCachedRows(
    'tradingview-stocks:v3',
    TRADINGVIEW_STOCK_CACHE_MS,
    async () => {
      const rows = normalizeTradingViewStockRows(await fetchTradingViewStocks(signal));
      if (rows.length === 0) throw new Error('TradingView returned no stock scanner rows.');
      return rows;
    },
    { allowStale: options.allowStale, signal },
  );
  if (options.requiresIndexData) assertTradingViewIndexMembership(rows);
  return rows;
};

type TechnicalsBySymbol = Record<string, Record<string, number>>;
type TechnicalsCacheEntry = { expiresAt: number; values: TechnicalsBySymbol };
const technicalsMemoryCache = new Map<string, TechnicalsCacheEntry>();
const technicalsInFlight = new Map<string, Promise<TechnicalsBySymbol>>();

const readTechnicalsMemoryCache = (key: string, now: number) => {
  for (const [cachedKey, entry] of technicalsMemoryCache) {
    if (entry.expiresAt <= now) technicalsMemoryCache.delete(cachedKey);
  }
  const cached = technicalsMemoryCache.get(key);
  if (!cached) return null;
  technicalsMemoryCache.delete(key);
  technicalsMemoryCache.set(key, cached);
  return cached.values;
};

const writeTechnicalsMemoryCache = (key: string, entry: TechnicalsCacheEntry) => {
  technicalsMemoryCache.delete(key);
  technicalsMemoryCache.set(key, entry);
  while (technicalsMemoryCache.size > TRADINGVIEW_TECHNICAL_CACHE_MAX_ENTRIES) {
    const oldestKey = technicalsMemoryCache.keys().next().value;
    if (!oldestKey) break;
    technicalsMemoryCache.delete(oldestKey);
  }
};

const fetchTradingViewTechnicals = async (columns: readonly string[], signal?: AbortSignal): Promise<unknown> => {
  const response = await fetch(TRADINGVIEW_STOCK_SCAN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      filter: [{ left: 'type', operation: 'equal', right: 'stock' }],
      options: { lang: 'en' },
      markets: ['america'],
      symbols: { query: { types: [] }, tickers: [] },
      columns: ['name', ...columns],
      sort: { sortBy: 'Value.Traded', sortOrder: 'desc' },
      range: [0, 20_000],
    }),
    cache: 'no-store',
    signal,
  });
  const data: unknown = await response.json();
  if (!response.ok) throw new Error(`TradingView scanner returned HTTP ${response.status}.`);
  return data;
};

const loadTradingViewTechnicals = async (
  columns: readonly string[],
  signal?: AbortSignal,
): Promise<TechnicalsBySymbol> => {
  const sorted = Array.from(new Set(columns)).slice(0, SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS).sort();
  const key = `tradingview-technicals:${sorted.join(',')}`;
  const now = Date.now();
  const cached = readTechnicalsMemoryCache(key, now);
  if (cached) {
    signal?.throwIfAborted();
    return cached;
  }
  if (signal) {
    const values = normalizeTradingViewTechnicals(await fetchTradingViewTechnicals(sorted, signal), sorted);
    if (Object.keys(values).length === 0) {
      throw new Error('TradingView returned no technical indicator rows.');
    }
    writeTechnicalsMemoryCache(key, {
      expiresAt: Date.now() + TRADINGVIEW_STOCK_CACHE_MS,
      values,
    });
    return values;
  }
  const inFlight = technicalsInFlight.get(key);
  if (inFlight) return inFlight;
  if (technicalsInFlight.size >= TRADINGVIEW_TECHNICAL_CACHE_MAX_ENTRIES) {
    throw new Error('TradingView technical scanner is busy.');
  }

  const request = (async () => {
    const values = normalizeTradingViewTechnicals(await fetchTradingViewTechnicals(sorted), sorted);
    if (Object.keys(values).length === 0) {
      throw new Error('TradingView returned no technical indicator rows.');
    }
    writeTechnicalsMemoryCache(key, {
      expiresAt: Date.now() + TRADINGVIEW_STOCK_CACHE_MS,
      values,
    });
    return values;
  })();
  technicalsInFlight.set(key, request);
  try {
    return await request;
  } finally {
    if (technicalsInFlight.get(key) === request) technicalsInFlight.delete(key);
  }
};

const mergeStockTechnicals = (
  rows: ScannerRow[],
  technicals: Awaited<ReturnType<typeof loadTradingViewTechnicals>> | null,
): ScannerRow[] => {
  if (!technicals) return rows;
  let mergedRows = 0;
  const rowsWithTechnicals = rows.map((row) => {
    const values = technicals[row.symbol];
    if (!values) return row;
    mergedRows += 1;
    return { ...row, technicals: values };
  });
  if (mergedRows === 0)
    throw new Error('TradingView technical indicators did not match stock rows.');
  return rowsWithTechnicals;
};

export const loadScannerAssetGroup = async (
  group: ScannerAssetGroup,
  indicatorColumns: readonly string[] = [],
  requiresIndicatorData = indicatorColumns.length > 0,
  options: { requiresIndexData?: boolean; signal?: AbortSignal; strict?: boolean } = {},
): Promise<ScannerRow[]> => {
  if (group === 'stocks') {
    try {
      // Two independent POSTs to scanner.tradingview.com with different column sets,
      // joined by symbol afterwards. Awaiting the rows first meant the technicals request
      // did not even start until the (larger) rows response had fully landed.
      const [stockRows, technicals] = await Promise.all([
        loadTradingViewStocks(options.signal, {
          allowStale: !options.strict && !options.requiresIndexData,
          requiresIndexData: options.requiresIndexData,
        }),
        indicatorColumns.length > 0
          ? loadTradingViewTechnicals(indicatorColumns, options.signal)
          : Promise.resolve(null),
      ]);
      return mergeStockTechnicals(stockRows, technicals);
    } catch (error) {
      if (
        options.signal?.aborted ||
        requiresIndicatorData ||
        options.requiresIndexData ||
        options.strict
      )
        throw error;
      return loadYahooGroup('stocks', options);
    }
  }
  if (requiresIndicatorData) {
    throw new Error('Technical indicator filters are currently available for stocks only.');
  }
  if (group === 'indices') return loadYahooGroup(group, options);
  const configs = group === 'spot'
    ? [BINANCE_MARKETS[0]!, BYBIT_MARKETS[0]!]
    : [...BINANCE_MARKETS.slice(1), ...BYBIT_MARKETS.slice(1)];
  const results = await Promise.allSettled(
    configs.map((config) =>
      'exchangeInfoUrl' in config
        ? loadBinanceMarket(config, options.signal, !options.strict)
        : loadBybitMarket(config, options.signal, !options.strict),
    ),
  );
  options.signal?.throwIfAborted();
  if (
    options.strict &&
    results.some((result) => result.status === 'rejected' || result.value.length === 0)
  ) {
    throw new Error(`The complete ${group} scanner universe is temporarily unavailable.`);
  }
  const rows = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
  if (rows.length === 0) throw new Error(`No ${group} scanner providers are available.`);
  return rows;
};

import 'server-only';

import { getAssetIconUrl } from '@/lib/assetIcons';
import { redisJsonCache } from '@/lib/redis-cache';
import { isUsdEquivalentQuote, type ScannerAssetGroup, type ScannerRow } from '@/lib/scanner';

/**
 * Direct exchange providers for the crypto asset groups.
 *
 * Stocks and indices no longer pass through here: they are served by `services/scanner` from the
 * market-data lake, which is what removed TradingView from the scan request path. Crypto stays
 * because it always read Binance and Bybit directly -- it never used TradingView -- and the lake
 * deliberately does not hold its candles.
 */
const CRYPTO_CACHE_MS = 5_000;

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

export const loadScannerAssetGroup = async (
  group: ScannerAssetGroup,
  options: { signal?: AbortSignal; strict?: boolean } = {},
): Promise<ScannerRow[]> => {
  if (group !== 'spot' && group !== 'futures') {
    throw new Error(`${group} rows come from the scanner service, not a direct provider.`);
  }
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

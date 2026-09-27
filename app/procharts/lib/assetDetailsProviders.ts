import type { AssetDetails, AssetDetailFieldKey } from './assetDetails';
import { stockSymbolsMatch } from './stockIdentity';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toFiniteNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const toPositiveTimestamp = (value: unknown): number | null => {
  const timestamp = toFiniteNumber(value);
  return timestamp !== null && timestamp > 0 ? timestamp : null;
};

const compactContractType = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value) return null;
  return value
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/^./, (character) => character.toUpperCase());
};

const withoutNullFields = (
  fields: Partial<Record<AssetDetailFieldKey, number | string | null>>,
): Partial<Record<AssetDetailFieldKey, number | string | null>> =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== ''));

export const normalizeStockDetails = (
  symbol: string,
  base: string,
  profilePayload: unknown,
  metricPayload: unknown,
  marketCurrency: unknown,
): AssetDetails => {
  const profile = isRecord(profilePayload) ? profilePayload : {};
  const metricRoot = isRecord(metricPayload) ? metricPayload : {};
  const metric = isRecord(metricRoot.metric) ? metricRoot.metric : {};
  const profileCurrency =
    typeof profile.currency === 'string' && profile.currency.trim()
      ? profile.currency.trim()
      : null;
  const profileTicker =
    typeof profile.ticker === 'string' && profile.ticker.trim() ? profile.ticker.trim() : null;
  const metricSymbol =
    typeof metricRoot.symbol === 'string' && metricRoot.symbol.trim()
      ? metricRoot.symbol.trim()
      : null;
  const priceCurrency =
    typeof marketCurrency === 'string' && marketCurrency.trim() ? marketCurrency.trim() : null;
  const hasMetricFields = Object.keys(metric).length > 0;
  const listingMismatch =
    priceCurrency === null ||
    profileCurrency !== priceCurrency ||
    profileTicker === null ||
    !stockSymbolsMatch(profileTicker, symbol) ||
    (hasMetricFields && (metricSymbol === null || !stockSymbolsMatch(metricSymbol, symbol)));
  const marketCapMillions = toFiniteNumber(profile.marketCapitalization);
  const sharesMillions = toFiniteNumber(profile.shareOutstanding);

  return {
    assetType: 'stock',
    base,
    currency: priceCurrency ?? profileCurrency ?? 'USD',
    fields: listingMismatch
      ? {}
      : withoutNullFields({
          marketCap: marketCapMillions === null ? null : marketCapMillions * 1_000_000,
          peRatioTtm: toFiniteNumber(metric.peTTM),
          epsTtm: toFiniteNumber(metric.epsTTM),
          dividendYield: toFiniteNumber(metric.dividendYieldIndicatedAnnual),
          beta: toFiniteNumber(metric.beta),
          fiftyTwoWeekHigh: toFiniteNumber(metric['52WeekHigh']),
          fiftyTwoWeekLow: toFiniteNumber(metric['52WeekLow']),
          sharesOutstanding: sharesMillions === null ? null : sharesMillions * 1_000_000,
        }),
    symbol,
    updatedAt: Date.now(),
  };
};

export const normalizeCryptoDetails = (
  symbol: string,
  base: string,
  payload: unknown,
): AssetDetails => {
  const entry = Array.isArray(payload) && isRecord(payload[0]) ? payload[0] : {};
  const marketCap = toFiniteNumber(entry.market_cap);
  const volume24h = toFiniteNumber(entry.total_volume);
  const last = toFiniteNumber(entry.current_price);
  const change = toFiniteNumber(entry.price_change_24h);
  const changePercent = toFiniteNumber(entry.price_change_percentage_24h);
  const high = toFiniteNumber(entry.high_24h);
  const low = toFiniteNumber(entry.low_24h);

  return {
    assetType: 'crypto',
    base,
    currency: 'USD',
    fields: withoutNullFields({
      marketCap,
      fullyDilutedMarketCap: toFiniteNumber(entry.fully_diluted_valuation),
      volume24h,
      volumeToMarketCap:
        marketCap !== null && marketCap > 0 && volume24h !== null ? volume24h / marketCap : null,
      allTimeHigh: toFiniteNumber(entry.ath),
      circulatingSupply: toFiniteNumber(entry.circulating_supply),
      totalSupply: toFiniteNumber(entry.total_supply),
      maxSupply: toFiniteNumber(entry.max_supply),
    }),
    quote:
      last !== null &&
      change !== null &&
      changePercent !== null &&
      high !== null &&
      low !== null &&
      volume24h !== null
        ? {
            change,
            changePercent,
            high,
            last,
            low,
            quoteVolume: volume24h,
            volume: last > 0 ? volume24h / last : 0,
          }
        : undefined,
    symbol,
    updatedAt: Date.now(),
  };
};

interface FuturesNormalizationInput {
  base: string;
  contractPayload: unknown;
  openInterestPayload?: unknown;
  premiumPayload?: unknown;
  symbol: string;
  tickerPayload: unknown;
  venue: string;
}

export const normalizeFuturesDetails = ({
  base,
  contractPayload,
  openInterestPayload,
  premiumPayload,
  symbol,
  tickerPayload,
  venue,
}: FuturesNormalizationInput): AssetDetails => {
  const isBybit = venue.startsWith('bybit-');
  const tickerRoot = isRecord(tickerPayload) ? tickerPayload : {};
  const tickerList =
    isBybit && isRecord(tickerRoot.result) && Array.isArray(tickerRoot.result.list)
      ? tickerRoot.result.list
      : [];
  const ticker = isBybit
    ? isRecord(tickerList[0])
      ? tickerList[0]
      : {}
    : Array.isArray(tickerPayload) && isRecord(tickerPayload[0])
      ? tickerPayload[0]
      : isRecord(tickerPayload)
        ? tickerPayload
        : {};

  const contractRoot = isRecord(contractPayload) ? contractPayload : {};
  const bybitContracts =
    isBybit && isRecord(contractRoot.result) && Array.isArray(contractRoot.result.list)
      ? contractRoot.result.list
      : [];
  const binanceContracts =
    !isBybit && Array.isArray(contractRoot.symbols) ? contractRoot.symbols : [];
  const contract = isBybit
    ? isRecord(bybitContracts[0])
      ? bybitContracts[0]
      : {}
    : ((binanceContracts.find((candidate) => isRecord(candidate) && candidate.symbol === symbol) as
        | Record<string, unknown>
        | undefined) ?? {});
  // COIN-M's premiumIndex answers `?symbol=` with a one-element array; USD-M answers with the object.
  const premium =
    Array.isArray(premiumPayload) && isRecord(premiumPayload[0])
      ? premiumPayload[0]
      : isRecord(premiumPayload)
        ? premiumPayload
        : {};
  const openInterestPayloadRecord = isRecord(openInterestPayload) ? openInterestPayload : {};

  const markPrice =
    toFiniteNumber(ticker.markPrice) ??
    toFiniteNumber(premium.markPrice) ??
    toFiniteNumber(ticker.lastPrice);
  const rawOpenInterest =
    toFiniteNumber(ticker.openInterest) ??
    toFiniteNumber(openInterestPayloadRecord.openInterest) ??
    toFiniteNumber(premium.openInterest);
  const bybitOpenInterestValue = toFiniteNumber(ticker.openInterestValue);
  const contractSize = toFiniteNumber(contract.contractSize);
  const openInterest =
    bybitOpenInterestValue ??
    (rawOpenInterest !== null && markPrice !== null
      ? venue === 'binance-coinm'
        ? rawOpenInterest * (contractSize ?? 1)
        : rawOpenInterest * markPrice
      : null);
  const quoteVolume = toFiniteNumber(ticker.turnover24h) ?? toFiniteNumber(ticker.quoteVolume);
  const coinMBaseVolume = toFiniteNumber(ticker.baseVolume);
  const volume24h =
    quoteVolume ??
    (coinMBaseVolume !== null && markPrice !== null ? coinMBaseVolume * markPrice : null);

  const priceFilter = isRecord(contract.priceFilter) ? contract.priceFilter : {};
  const binanceFilters = Array.isArray(contract.filters) ? contract.filters : [];
  const binancePriceFilter = binanceFilters.find(
    (candidate) => isRecord(candidate) && candidate.filterType === 'PRICE_FILTER',
  );
  const tickSize =
    toFiniteNumber(priceFilter.tickSize) ??
    (isRecord(binancePriceFilter) ? toFiniteNumber(binancePriceFilter.tickSize) : null);
  // The tick is a price, so it is in the quote coin. That differs from the settle coin only on
  // inverse contracts: Bybit BTCUSD ticks 0.1 USD while its turnover and open interest are BTC.
  const priceCurrency =
    typeof contract.quoteCoin === 'string'
      ? contract.quoteCoin
      : typeof contract.quoteAsset === 'string'
        ? contract.quoteAsset
        : undefined;
  const contractTypeRaw = contract.contractType;
  const contractType = compactContractType(contractTypeRaw);
  const perpetual =
    typeof contractTypeRaw === 'string' && contractTypeRaw.toUpperCase().includes('PERPETUAL');
  const expiryTime = perpetual
    ? null
    : (toPositiveTimestamp(contract.deliveryTime) ?? toPositiveTimestamp(contract.deliveryDate));
  const settlementAsset =
    typeof contract.settleCoin === 'string'
      ? contract.settleCoin
      : typeof contract.marginAsset === 'string'
        ? contract.marginAsset
        : typeof contract.quoteAsset === 'string'
          ? contract.quoteAsset
          : 'USD';
  // A COIN-M contract settles in the coin but is sized and priced in USD, and volume and open
  // interest above are USD notional, so its figures are labelled with the quote asset.
  const valueCurrency =
    venue === 'binance-coinm' && typeof contract.quoteAsset === 'string'
      ? contract.quoteAsset
      : settlementAsset;
  // A delivery contract pays no funding; Binance still reports its lastFundingRate as "0.00000000".
  const fundingRate =
    expiryTime !== null
      ? null
      : (toFiniteNumber(ticker.fundingRate) ?? toFiniteNumber(premium.lastFundingRate));
  const nextFundingTime =
    toPositiveTimestamp(ticker.nextFundingTime) ?? toPositiveTimestamp(premium.nextFundingTime);
  const last = toFiniteNumber(ticker.lastPrice) ?? markPrice;
  const priceChange = toFiniteNumber(ticker.priceChange);
  const rawChangePercent =
    toFiniteNumber(ticker.priceChangePercent) ?? toFiniteNumber(ticker.price24hPcnt);
  const changePercent = rawChangePercent === null ? null : rawChangePercent * (isBybit ? 100 : 1);
  const previousPrice = toFiniteNumber(ticker.prevPrice24h);
  const change =
    priceChange ?? (last !== null && previousPrice !== null ? last - previousPrice : null);
  const high = toFiniteNumber(ticker.highPrice) ?? toFiniteNumber(ticker.highPrice24h);
  const low = toFiniteNumber(ticker.lowPrice) ?? toFiniteNumber(ticker.lowPrice24h);
  const baseVolume = toFiniteNumber(ticker.volume) ?? toFiniteNumber(ticker.volume24h);

  return {
    assetType: 'futures',
    base,
    currency: valueCurrency,
    fields: withoutNullFields({
      volume24h,
      openInterest,
      contractType,
      contractSize:
        contractSize === null ? null : `${contractSize.toLocaleString('en-US')} ${valueCurrency}`,
      settlementAsset,
      fundingRate: fundingRate === null ? null : fundingRate * 100,
      nextFundingTime,
      tickSize,
      expiryTime,
    }),
    priceCurrency,
    quote:
      last !== null &&
      change !== null &&
      changePercent !== null &&
      high !== null &&
      low !== null &&
      baseVolume !== null
        ? {
            change,
            changePercent,
            high,
            last,
            low,
            quoteVolume: volume24h ?? 0,
            volume: baseVolume,
          }
        : undefined,
    symbol,
    updatedAt: Date.now(),
  };
};

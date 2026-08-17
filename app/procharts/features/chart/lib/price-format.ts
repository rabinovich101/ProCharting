import { priceToScaleValue, scaleValueToPrice } from '@/features/chart/lib/price-scale';
import { getSymbolVenue, isYahooFinanceVenue } from '@/features/chart/lib/symbol-venue';
import type { PriceScaleMode } from '@/features/chart/types/rendering';

export const MAX_PRICE_DECIMALS = 8;

// Yahoo serialises its candles as float32, so NVDA's 190.01 arrives as
// 190.00999450683594 — digits that are storage noise, not precision. Float32 carries
// ~7 significant decimal digits, so re-reading the value at that width drops the tail
// (and 1857.2299999999999 with it) before anything downstream counts it.
const withoutFloatNoise = (value: number) => Number(value.toPrecision(7));

// Decimals a value actually carries.
const countPriceDecimals = (value: number) => {
  if (!Number.isFinite(value) || value === 0) return 0;
  const trimmed = Math.abs(withoutFloatNoise(value))
    .toFixed(MAX_PRICE_DECIMALS)
    .replace(/0+$/, '');
  const dot = trimmed.indexOf('.');
  return dot === -1 ? 0 : trimmed.length - dot - 1;
};

// Feeds send prices already aligned to the instrument's tick size, so a symbol's
// real precision can be learned from its own values — no per-venue tick-size
// endpoint needed, which matters because this app spans seven venues. Bucketing by
// magnitude instead (">= 1 means 2 decimals") rendered XRP's 1.0802 as "1.08", so
// live movement was invisible until a tick crossed a whole cent and the row looked
// frozen. The remembered maximum is what keeps it from flickering back to "1.08"
// on a tick that happens to land round.
const priceDecimalsBySymbol = new Map<string, number>();

// Equities are the exception to learning precision from the feed: they trade on a
// regulated tick ($0.01 at or above $1, $0.0001 below it), yet odd-lot and
// price-improved prints arrive finer than it — Alpaca sends NVDA closes like 211.105.
// TradingView renders those at the instrument's tick via its per-symbol pricescale,
// so the learned value is capped the same way instead of trailing a half-cent print.
const getPriceDecimalsCap = (symbol: string, value: number) => {
  if (!isYahooFinanceVenue(getSymbolVenue(symbol))) return MAX_PRICE_DECIMALS;
  return Math.abs(value) >= 1 ? 2 : 4;
};

export const getPriceDecimals = (symbol: string | null | undefined, value: number) => {
  const observed = countPriceDecimals(value);
  if (!symbol) return Math.max(observed, 2);
  const cap = getPriceDecimalsCap(symbol, value);
  const remembered = priceDecimalsBySymbol.get(symbol) ?? 0;
  const decimals = Math.min(Math.max(remembered, observed, 2), cap);
  if (decimals > remembered) priceDecimalsBySymbol.set(symbol, decimals);
  return decimals;
};

export const formatPrice = (price: number, decimals?: number) => {
  if (!Number.isFinite(price)) return '-';
  const fractionDigits = decimals ?? 2;
  return price.toLocaleString(undefined, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
};

export const formatPriceScaleValue = (
  value: number,
  mode: PriceScaleMode,
  basePrice: number,
  decimals?: number
) => {
  if (!Number.isFinite(value)) return '-';
  if (mode === 'percent') {
    return `${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
  }
  if (mode === 'indexed-to-100') {
    return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  const price = mode === 'logarithmic' ? scaleValueToPrice(value, mode, basePrice) : value;
  return formatPrice(price, decimals);
};

export const formatPriceForScale = (
  price: number,
  mode: PriceScaleMode,
  basePrice: number,
  decimals?: number
) => formatPriceScaleValue(priceToScaleValue(price, mode, basePrice), mode, basePrice, decimals);

import { clamp } from '@/features/chart/lib/math';
import type { Candle } from '@/features/chart/types/market';
import type {
  ChartCanvasArea,
  PriceRange,
  PriceScaleMode,
  ViewRange,
} from '@/features/chart/types/rendering';

/** The scale every pane starts on, and the fallback wherever a pane's own mode is absent. */
export const DEFAULT_PRICE_SCALE_MODE: PriceScaleMode = 'regular';

export const scalePriceRange = (
  range: PriceRange,
  anchorPrice: number,
  scaleFactor: number
): PriceRange => {
  const factor = clamp(scaleFactor, 0.05, 20);

  return {
    minPrice: anchorPrice - (anchorPrice - range.minPrice) * factor,
    maxPrice: anchorPrice + (range.maxPrice - anchorPrice) * factor,
  };
};

export const priceToChartY = (
  price: number,
  range: PriceRange,
  chartArea: ChartCanvasArea,
  inverted: boolean
) => {
  const priceSpan = range.maxPrice - range.minPrice || 1;
  const priceRatio = (price - range.minPrice) / priceSpan;
  return chartArea.top + (inverted ? priceRatio : 1 - priceRatio) * chartArea.height;
};

export const chartYToPrice = (
  y: number,
  range: PriceRange,
  chartArea: ChartCanvasArea,
  inverted: boolean
) => {
  const yRatio = clamp((y - chartArea.top) / Math.max(1, chartArea.height), 0, 1);
  const priceRatio = inverted ? yRatio : 1 - yRatio;
  return range.minPrice + priceRatio * (range.maxPrice - range.minPrice);
};

export const normalizePriceScaleBase = (basePrice: number) =>
  Number.isFinite(basePrice) && Math.abs(basePrice) > Number.EPSILON ? basePrice : 1;

export const priceToScaleValue = (price: number, mode: PriceScaleMode, basePrice: number) => {
  if (!Number.isFinite(price)) return Number.NaN;

  const base = normalizePriceScaleBase(basePrice);
  switch (mode) {
    case 'percent':
      return (price / base - 1) * 100;
    case 'indexed-to-100':
      return (price / base) * 100;
    case 'logarithmic':
      return price > 0 ? Math.log10(price) : Number.NaN;
    case 'regular':
      return price;
    default: {
      // `regular` was this switch's `default`, so a new PriceScaleMode would have been
      // silently drawn on the linear scale. It is a real case now, and the guard below makes
      // adding a mode a build error. Still no throw: `mode` is restored from persisted chart
      // layouts, and a stale one must degrade to linear rather than break the chart.
      const unhandled: never = mode;
      void unhandled;
      return price;
    }
  }
};

export const scaleValueToPrice = (value: number, mode: PriceScaleMode, basePrice: number) => {
  const base = normalizePriceScaleBase(basePrice);
  switch (mode) {
    case 'percent':
      return base * (1 + value / 100);
    case 'indexed-to-100':
      return base * (value / 100);
    case 'logarithmic':
      return 10 ** value;
    case 'regular':
      return value;
    default: {
      const unhandled: never = mode;
      void unhandled;
      return value;
    }
  }
};

export const getPriceScaleBase = (candles: Candle[], viewRange: ViewRange) => {
  const firstVisibleIndex = clamp(
    Math.floor(viewRange.startIndex),
    0,
    Math.max(0, candles.length - 1)
  );
  const basePrice = candles[firstVisibleIndex]?.close ?? candles[0]?.close ?? 1;
  return normalizePriceScaleBase(basePrice);
};

export const translatePriceByScaleDelta = (
  price: number,
  delta: number,
  mode: PriceScaleMode,
  basePrice: number
) => {
  const scaleValue = priceToScaleValue(price, mode, basePrice);
  return Number.isFinite(scaleValue)
    ? scaleValueToPrice(scaleValue + delta, mode, basePrice)
    : price;
};

export const getPriceDeltaForScaleStep = (
  price: number,
  step: number,
  mode: PriceScaleMode,
  basePrice: number
) => {
  const translatedPrice = translatePriceByScaleDelta(price, step, mode, basePrice);
  const delta = Math.abs(translatedPrice - price);
  return Number.isFinite(delta) && delta > Number.EPSILON
    ? delta
    : Math.max(Number.EPSILON, Math.abs(price) * 0.0001);
};

export const getVisibleBarCount = (viewRange: ViewRange) =>
  Math.max(1, viewRange.endIndex - viewRange.startIndex);

export const isLatestCandleVisible = (viewRange: ViewRange, candleCount: number) =>
  viewRange.startIndex < candleCount && viewRange.endIndex >= candleCount;

export const getPriceToBarRatio = (range: PriceRange, viewRange: ViewRange) =>
  (range.maxPrice - range.minPrice) / getVisibleBarCount(viewRange);

export const resizePriceRangeToBarRatio = (
  range: PriceRange,
  viewRange: ViewRange,
  priceToBarRatio: number
): PriceRange => {
  const centerPrice = (range.minPrice + range.maxPrice) / 2;
  const nextSpan = Math.max(Number.EPSILON, priceToBarRatio * getVisibleBarCount(viewRange));

  return {
    minPrice: centerPrice - nextSpan / 2,
    maxPrice: centerPrice + nextSpan / 2,
  };
};

export const formatPriceToBarRatio = (ratio: number | null) => {
  if (!ratio || !Number.isFinite(ratio)) return '—';
  const fractionDigits = ratio >= 1 ? 4 : ratio >= 0.01 ? 6 : 8;
  return ratio.toLocaleString(undefined, { maximumFractionDigits: fractionDigits });
};

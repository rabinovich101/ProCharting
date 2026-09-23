import { clamp } from '@/features/chart/lib/math';
import {
  DEFAULT_PRICE_SCALE_MODE,
  priceToScaleValue,
  translatePriceByScaleDelta,
} from '@/features/chart/lib/price-scale';
import type { DrawingToolId } from '@/features/chart/types/drawing-tools';
import type { Candle } from '@/features/chart/types/market';
import type { PriceScaleMode } from '@/features/chart/types/rendering';
import type { ChartDrawingAnchor, DrawingPatternBar } from '@/features/chart/types/drawings';

/**
 * The candle math behind the drawings that read the series rather than only the
 * pointer: ghost feed, bars pattern, anchored VWAP, the volume profile's rows and
 * value area, the regression trend's fit, and the forecast/projection curves. All pure over `Candle[]` plus
 * anchors, so the painter and the hit tests get the same numbers.
 */
const mulberry32 = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
export interface GhostFeedCandle {
  logicalIndex: number;
  open: number;
  high: number;
  low: number;
  close: number;
}
export const buildGhostFeedCandles = (anchors: ChartDrawingAnchor[], seed: number): GhostFeedCandle[] => {
  const random = mulberry32(Number.isFinite(seed) ? Math.floor(Math.abs(seed)) : 7);
  const candles: GhostFeedCandle[] = [];
  let previousClose: number | null = null;

  for (let segment = 0; segment < anchors.length - 1; segment += 1) {
    const start = anchors[segment]!;
    const end = anchors[segment + 1]!;
    const span = end.logicalIndex - start.logicalIndex;
    if (span < 0.5) continue;

    const count = Math.max(1, Math.round(span));
    const step = (end.price - (previousClose ?? start.price)) / count;
    const amplitude = Math.abs(step) * 0.9 + Math.abs(end.price - start.price) * 0.03;
    let open = previousClose ?? start.price;

    for (let index = 0; index < count; index += 1) {
      const close = index === count - 1 ? end.price : open + step * (0.2 + 1.6 * random());
      const high = Math.max(open, close) + amplitude * random();
      const low = Math.min(open, close) - amplitude * random();
      candles.push({
        logicalIndex: start.logicalIndex + (index / count) * span,
        open,
        high,
        low,
        close,
      });
      open = close;
    }
    previousClose = end.price;
  }

  return candles;
};
export const captureBarsPatternData = (candles: Candle[], anchors: ChartDrawingAnchor[]): DrawingPatternBar[] => {
  const [first, second] = anchors;
  if (!first || !second || candles.length === 0) return [];

  const leftAnchor = first.logicalIndex <= second.logicalIndex ? first : second;
  const rightAnchor = first.logicalIndex <= second.logicalIndex ? second : first;
  const startIndex = clamp(Math.round(leftAnchor.logicalIndex), 0, candles.length - 1);
  const endIndex = clamp(Math.round(rightAnchor.logicalIndex), 0, candles.length - 1);
  if (endIndex < startIndex) return [];

  const basePrice = leftAnchor.price;
  return candles.slice(startIndex, Math.min(endIndex + 1, startIndex + 500)).map((candle) => ({
    open: candle.open - basePrice,
    high: candle.high - basePrice,
    low: candle.low - basePrice,
    close: candle.close - basePrice,
  }));
};
export const createPositionDrawingAnchors = (
  kind: DrawingToolId,
  anchor: ChartDrawingAnchor,
  candlesPerView: number,
  visiblePriceSpan: number,
  priceScaleMode: PriceScaleMode = DEFAULT_PRICE_SCALE_MODE,
  priceScaleBase = 1
): ChartDrawingAnchor[] => {
  const barSpan = Math.max(4, Math.round(candlesPerView * 0.16));
  const anchorScaleValue = priceToScaleValue(anchor.price, priceScaleMode, priceScaleBase);
  const priceDelta = Math.max(visiblePriceSpan * 0.16, Math.abs(anchorScaleValue) * 0.0001);
  const direction = kind === 'long-position' ? 1 : -1;

  return [
    { logicalIndex: anchor.logicalIndex, price: anchor.price },
    { logicalIndex: anchor.logicalIndex + barSpan, price: anchor.price },
    {
      logicalIndex: anchor.logicalIndex,
      price: translatePriceByScaleDelta(anchor.price, priceDelta * direction, priceScaleMode, priceScaleBase),
    },
    {
      logicalIndex: anchor.logicalIndex,
      price: translatePriceByScaleDelta(anchor.price, -priceDelta * direction, priceScaleMode, priceScaleBase),
    },
  ];
};
export const normalizePositionDrawingAnchors = (
  kind: DrawingToolId,
  anchors: ChartDrawingAnchor[],
  draggedIndex: number
) => {
  const entry = anchors[0];
  const entryEnd = anchors[1];
  const target = anchors[2];
  const stop = anchors[3];
  if (!entry || !entryEnd || !target || !stop) return;

  const direction = kind === 'long-position' ? 1 : -1;
  entryEnd.price = entry.price;
  entryEnd.logicalIndex = Math.max(entryEnd.logicalIndex, entry.logicalIndex + 1);
  target.logicalIndex = entry.logicalIndex;
  stop.logicalIndex = entry.logicalIndex;
  if (draggedIndex === 2) {
    target.price = direction === 1 ? Math.max(target.price, entry.price) : Math.min(target.price, entry.price);
  } else if (draggedIndex === 3) {
    stop.price = direction === 1 ? Math.min(stop.price, entry.price) : Math.max(stop.price, entry.price);
  } else {
    target.price = direction === 1 ? Math.max(target.price, entry.price) : Math.min(target.price, entry.price);
    stop.price = direction === 1 ? Math.min(stop.price, entry.price) : Math.max(stop.price, entry.price);
  }
};
export const sampleForecastCurve = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  segments = 24
): Array<{ x: number; y: number }> => {
  const control = { x: start.x + (end.x - start.x) * 0.55, y: start.y };
  const points: Array<{ x: number; y: number }> = [];
  for (let index = 0; index <= segments; index += 1) {
    const t = index / segments;
    const inverse = 1 - t;
    points.push({
      x: inverse * inverse * start.x + 2 * inverse * t * control.x + t * t * end.x,
      y: inverse * inverse * start.y + 2 * inverse * t * control.y + t * t * end.y,
    });
  }
  return points;
};
export const buildProjectionSectorPolygon = (
  apex: { x: number; y: number },
  first: { x: number; y: number },
  second: { x: number; y: number },
  segments = 32
): Array<{ x: number; y: number }> => {
  const firstRadius = Math.hypot(first.x - apex.x, first.y - apex.y);
  const secondRadius = Math.hypot(second.x - apex.x, second.y - apex.y);
  const firstAngle = Math.atan2(first.y - apex.y, first.x - apex.x);
  const secondAngle = Math.atan2(second.y - apex.y, second.x - apex.x);
  let sweep = secondAngle - firstAngle;
  if (sweep > Math.PI) sweep -= Math.PI * 2;
  if (sweep < -Math.PI) sweep += Math.PI * 2;

  const polygon: Array<{ x: number; y: number }> = [{ x: apex.x, y: apex.y }];
  for (let index = 0; index <= segments; index += 1) {
    const t = index / segments;
    const angle = firstAngle + sweep * t;
    const radius = firstRadius + (secondRadius - firstRadius) * t;
    polygon.push({ x: apex.x + Math.cos(angle) * radius, y: apex.y + Math.sin(angle) * radius });
  }
  return polygon;
};
export const computeAnchoredVwap = (candles: Candle[], anchorIndex: number): Array<{ logicalIndex: number; value: number }> => {
  const startIndex = clamp(Math.round(anchorIndex), 0, Math.max(0, candles.length - 1));
  const series: Array<{ logicalIndex: number; value: number }> = [];
  let cumulativeVolume = 0;
  let cumulativeTypicalVolume = 0;

  for (let index = startIndex; index < candles.length; index += 1) {
    const candle = candles[index]!;
    const typicalPrice = (candle.high + candle.low + candle.close) / 3;
    const volume = Math.max(0, candle.volume);
    cumulativeVolume += volume;
    cumulativeTypicalVolume += typicalPrice * volume;
    series.push({
      logicalIndex: index,
      value: cumulativeVolume > 0 ? cumulativeTypicalVolume / cumulativeVolume : typicalPrice,
    });
  }
  return series;
};
/**
 * TradingView's regression trend, in the form its `RegressionTrend@tv-basicstudies` study
 * returns: an ordinary least-squares fit of the close over the bars from `fromIndex` to
 * `toIndex` inclusive (bar offsets 0..n-1, so session gaps do not count), the fit's value at the
 * first and last bar, the sample standard deviation (n - 1) of the residuals that sets the band
 * width, and Pearson's R as |r|. It reproduces the study to ~1e-13 on TradingView's demo, and on
 * AVGO 1D from 30 Apr 2025 to 23 Mar 2026 gives 255.13 -> 373.63, R 0.7389899566716333 — the
 * values its recording shows.
 */
export interface RegressionTrendResult {
  startIndex: number;
  endIndex: number;
  startPrice: number;
  endPrice: number;
  deviation: number;
  pearson: number;
}
export const computeRegressionTrend = (
  candles: Candle[],
  fromIndex: number,
  toIndex: number
): RegressionTrendResult | null => {
  if (candles.length === 0) return null;

  const lastIndex = candles.length - 1;
  const startIndex = clamp(Math.floor(Math.min(fromIndex, toIndex)), 0, lastIndex);
  const endIndex = clamp(Math.floor(Math.max(fromIndex, toIndex)), 0, lastIndex);
  const count = endIndex - startIndex + 1;
  if (count < 2) return null;

  const meanX = (count - 1) / 2;
  let meanY = 0;
  for (let index = startIndex; index <= endIndex; index += 1) meanY += candles[index]!.close;
  meanY /= count;

  let sumXX = 0;
  let sumXY = 0;
  let sumYY = 0;
  for (let offset = 0; offset < count; offset += 1) {
    const dx = offset - meanX;
    const dy = candles[startIndex + offset]!.close - meanY;
    sumXX += dx * dx;
    sumXY += dx * dy;
    sumYY += dy * dy;
  }
  const slope = sumXY / sumXX;
  const intercept = meanY - slope * meanX;

  let sumResidualSquares = 0;
  for (let offset = 0; offset < count; offset += 1) {
    const residual = candles[startIndex + offset]!.close - (intercept + slope * offset);
    sumResidualSquares += residual * residual;
  }

  return {
    startIndex,
    endIndex,
    startPrice: intercept,
    endPrice: intercept + slope * (count - 1),
    deviation: Math.sqrt(sumResidualSquares / (count - 1)),
    // A flat series has no correlation: report 0 rather than 0/0.
    pearson: sumYY > 0 ? Math.abs(sumXY / Math.sqrt(sumXX * sumYY)) : 0,
  };
};
/**
 * The bar a regression trend anchor stands for: the bar under it, never one past the last loaded
 * bar (TradingView stores the tool by bar and clamps a point in the future to the last bar).
 * It is stored as the bar's own index, so its time is the bar's open: a bar-centre time can lie
 * past the next intraday bar's open across a session gap, and that bar would take the anchor
 * over. Bars older than the loaded history are left as they are.
 */
export const snapRegressionTrendLogicalIndex = (logicalIndex: number, candleCount: number) =>
  Math.min(Math.floor(logicalIndex), Math.max(0, candleCount - 1));
interface VolumeProfileRow {
  priceLow: number;
  priceHigh: number;
  upVolume: number;
  downVolume: number;
}
export interface VolumeProfileData {
  rows: VolumeProfileRow[];
  minPrice: number;
  maxPrice: number;
  maxRowVolume: number;
  totalVolume: number;
  pocIndex: number;
  valueAreaLow: number;
  valueAreaHigh: number;
}
const VOLUME_PROFILE_ROW_COUNT = 24;
export const computeVolumeProfile = (candles: Candle[], fromIndex: number, toIndex: number): VolumeProfileData | null => {
  if (candles.length === 0) return null;

  const startIndex = clamp(Math.round(Math.min(fromIndex, toIndex)), 0, candles.length - 1);
  const endIndex = clamp(Math.round(Math.max(fromIndex, toIndex)), 0, candles.length - 1);
  const slice = candles.slice(startIndex, endIndex + 1);
  if (slice.length === 0) return null;

  let minPrice = Number.POSITIVE_INFINITY;
  let maxPrice = Number.NEGATIVE_INFINITY;
  slice.forEach((candle) => {
    minPrice = Math.min(minPrice, candle.low);
    maxPrice = Math.max(maxPrice, candle.high);
  });
  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice)) return null;
  if (maxPrice - minPrice <= 0) {
    maxPrice = minPrice + Math.max(Math.abs(minPrice) * 0.001, 0.0001);
  }

  const rowHeight = (maxPrice - minPrice) / VOLUME_PROFILE_ROW_COUNT;
  const rows: VolumeProfileRow[] = Array.from({ length: VOLUME_PROFILE_ROW_COUNT }, (_, index) => ({
    priceLow: minPrice + rowHeight * index,
    priceHigh: minPrice + rowHeight * (index + 1),
    upVolume: 0,
    downVolume: 0,
  }));

  slice.forEach((candle) => {
    const span = Math.max(candle.high - candle.low, rowHeight * 0.01);
    const volume = Math.max(0, candle.volume);
    const isUp = candle.close >= candle.open;
    const firstRow = clamp(Math.floor((candle.low - minPrice) / rowHeight), 0, VOLUME_PROFILE_ROW_COUNT - 1);
    const lastRow = clamp(Math.floor((candle.high - minPrice) / rowHeight), 0, VOLUME_PROFILE_ROW_COUNT - 1);
    for (let rowIndex = firstRow; rowIndex <= lastRow; rowIndex += 1) {
      const row = rows[rowIndex]!;
      const overlap = Math.min(candle.high, row.priceHigh) - Math.max(candle.low, row.priceLow);
      const portion = volume * clamp(overlap / span, 0, 1);
      if (isUp) {
        row.upVolume += portion;
      } else {
        row.downVolume += portion;
      }
    }
  });

  let maxRowVolume = 0;
  let totalVolume = 0;
  let pocIndex = 0;
  rows.forEach((row, index) => {
    const rowTotal = row.upVolume + row.downVolume;
    totalVolume += rowTotal;
    if (rowTotal > maxRowVolume) {
      maxRowVolume = rowTotal;
      pocIndex = index;
    }
  });
  if (maxRowVolume <= 0) return null;

  let valueAreaLow = pocIndex;
  let valueAreaHigh = pocIndex;
  let coveredVolume = rows[pocIndex]!.upVolume + rows[pocIndex]!.downVolume;
  while (coveredVolume < totalVolume * 0.7 && (valueAreaLow > 0 || valueAreaHigh < rows.length - 1)) {
    const lowerRow = valueAreaLow > 0 ? rows[valueAreaLow - 1]! : null;
    const upperRow = valueAreaHigh < rows.length - 1 ? rows[valueAreaHigh + 1]! : null;
    const lowerTotal = lowerRow ? lowerRow.upVolume + lowerRow.downVolume : -1;
    const upperTotal = upperRow ? upperRow.upVolume + upperRow.downVolume : -1;
    if (upperTotal >= lowerTotal && upperRow) {
      valueAreaHigh += 1;
      coveredVolume += upperTotal;
    } else if (lowerRow) {
      valueAreaLow -= 1;
      coveredVolume += lowerTotal;
    } else {
      break;
    }
  }

  return { rows, minPrice, maxPrice, maxRowVolume, totalVolume, pocIndex, valueAreaLow, valueAreaHigh };
};

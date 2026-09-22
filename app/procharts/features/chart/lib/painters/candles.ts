import { getCanvasFont } from '@/features/chart/lib/canvas-text';
import { hexToRgba } from '@/features/chart/lib/color';
import { clamp, maxOf } from '@/features/chart/lib/math';
import { formatCompact } from '@/features/chart/lib/number-format';
import {
  drawLinePath,
  type ChartSeriesPaintEnv,
  type IndexedCandle,
} from '@/features/chart/lib/painters/series';
import { formatPrice } from '@/features/chart/lib/price-format';
import { getPriceDeltaForScaleStep, scaleValueToPrice } from '@/features/chart/lib/price-scale';
import type { PriceScaleMode, ThemeName } from '@/features/chart/types/rendering';
import {
  SESSION_VOLUME_PROFILE_BOX_ALPHA,
  SESSION_VOLUME_PROFILE_DOWN_COLOR,
  SESSION_VOLUME_PROFILE_OUTSIDE_ALPHA,
  SESSION_VOLUME_PROFILE_UP_COLOR,
  SESSION_VOLUME_PROFILE_VALUE_AREA_ALPHA,
  type SessionVolumeProfile,
} from '@/lib/sessionVolumeProfile';
import {
  computeTimePriceOpportunityProfiles,
  getTimePriceOpportunityPeriod,
} from '@/lib/timePriceOpportunity';
import { computeVolumeFootprint } from '@/lib/volumeFootprint';

/**
 * The candle family reads a wider slice of `drawChart`'s scope than the nine leaf
 * painters in `./series` do, because volume footprint, TPO and the session volume profile all
 * bucket price into rows: they need the padded range, the scale mode and base to size a row,
 * and the timeframe to pick a TPO period. Extends `ChartSeriesPaintEnv` rather than restating
 * it, so there is still exactly one env object per draw and one convention.
 */
export interface ChartCandlePaintEnv extends ChartSeriesPaintEnv {
  candleSpacing: number;
  compactChart: boolean;
  theme: ThemeName;
  timeframe: string;
  paddedPriceRange: number;
  minPaddedPrice: number;
  maxPaddedPrice: number;
  priceScaleMode: PriceScaleMode;
  priceScaleBase: number;
  /**
   * Session Volume Profile only, and null for every other style. Built outside the painter
   * because the legend reads the same profiles, and rebuilding them per frame would mean
   * bucketing thousands of hourly bars on every pan.
   */
  sessionVolumeProfiles: readonly SessionVolumeProfile[] | null;
  /** Joins a pane bar to the profile covering it. Same resolver the profiles were grouped by. */
  resolveSessionKey: ((time: number) => string) | null;
}

export const drawCandleBodies = (
  { ctx, palette, candleWidth, renderCandles, priceToY, xForIndex }: ChartSeriesPaintEnv,
  items: IndexedCandle[],
  bodyMode: 'filled' | 'hollow-by-trend'
) => {
  items.forEach(({ candle, index }) => {
    const x = xForIndex(index);
    const highY = priceToY(candle.high);
    const lowY = priceToY(candle.low);
    const openY = priceToY(candle.open);
    const closeY = priceToY(candle.close);
    const isBullishBody = candle.close >= candle.open;
    const prevClose = renderCandles[index - 1]?.close ?? candle.open;
    const trendColor =
      bodyMode === 'hollow-by-trend'
        ? candle.close >= prevClose
          ? palette.green
          : palette.red
        : isBullishBody
          ? palette.green
          : palette.red;

    ctx.strokeStyle = trendColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, highY);
    ctx.lineTo(x, lowY);
    ctx.stroke();

    const bodyHeight = Math.max(1, Math.abs(closeY - openY));
    const bodyY = Math.min(openY, closeY);
    const hollow = bodyMode === 'hollow-by-trend' && isBullishBody;

    if (hollow) {
      ctx.strokeStyle = trendColor;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(
        x - candleWidth / 2 + 0.7,
        bodyY + 0.7,
        Math.max(0, candleWidth - 1.4),
        Math.max(0, bodyHeight - 1.4)
      );
    } else {
      ctx.fillStyle = trendColor;
      ctx.fillRect(x - candleWidth / 2, bodyY, candleWidth, bodyHeight);
    }
  });
};

export const drawVolumeScaledCandles = (
  { ctx, palette, candleSpacing, priceToY, xForIndex }: ChartCandlePaintEnv,
  items: IndexedCandle[]
) => {
  const maxVolume = maxOf(
    items.map(({ candle }) => candle.volume),
    1
  );
  items.forEach(({ candle, index }) => {
    const x = xForIndex(index);
    const highY = priceToY(candle.high);
    const lowY = priceToY(candle.low);
    const openY = priceToY(candle.open);
    const closeY = priceToY(candle.close);
    const isBullish = candle.close >= candle.open;
    const width = clamp(
      (candle.volume / maxVolume) * candleSpacing * 0.92,
      1,
      candleSpacing * 0.92
    );

    ctx.strokeStyle = isBullish ? palette.green : palette.red;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, highY);
    ctx.lineTo(x, lowY);
    ctx.stroke();

    const bodyHeight = Math.max(1, Math.abs(closeY - openY));
    const bodyY = Math.min(openY, closeY);
    ctx.fillStyle = isBullish ? palette.green : palette.red;
    ctx.fillRect(x - width / 2, bodyY, width, bodyHeight);
  });
};

export const drawVolumeFootprints = (
  {
    ctx,
    palette,
    chartArea,
    candleSpacing,
    compactChart,
    theme,
    paddedPriceRange,
    priceScaleMode,
    priceScaleBase,
    renderCandles,
    priceToY,
    xForIndex,
  }: ChartCandlePaintEnv,
  items: IndexedCandle[]
) => {
  if (items.length === 0) return;

  const targetRowPixels = compactChart ? 12 : 14;
  const scaleRowSize = paddedPriceRange * (targetRowPixels / Math.max(1, chartArea.height));
  const footprintWidth = Math.min(88, Math.max(1, candleSpacing * 0.9));
  const halfWidth = footprintWidth / 2;
  const showRowText = candleSpacing >= 44;
  const showSummary = candleSpacing >= 56;
  const footprintFontSize = clamp(candleSpacing * 0.14, 8, 11);

  ctx.save();
  ctx.font = getCanvasFont(footprintFontSize);
  ctx.textBaseline = 'middle';

  items.forEach(({ candle, index }) => {
    const rowSize = getPriceDeltaForScaleStep(
      candle.close,
      scaleRowSize,
      priceScaleMode,
      priceScaleBase
    );
    const footprint = computeVolumeFootprint(candle, renderCandles[index - 1], rowSize, {
      imbalancePercent: 300,
      maxRows: 72,
      valueAreaPercent: 70,
    });
    if (!footprint) return;

    const x = xForIndex(index);
    const left = x - halfWidth;
    const right = x + halfWidth;
    const highY = priceToY(candle.high);
    const lowY = priceToY(candle.low);
    const openY = priceToY(candle.open);
    const closeY = priceToY(candle.close);
    const trendColor = candle.close >= candle.open ? palette.green : palette.red;

    ctx.strokeStyle = hexToRgba(trendColor, 0.7);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, highY);
    ctx.lineTo(x, lowY);
    ctx.stroke();

    const bodyTop = Math.min(openY, closeY);
    const bodyHeight = Math.max(1, Math.abs(closeY - openY));
    ctx.strokeStyle = hexToRgba(trendColor, 0.68);
    ctx.strokeRect(
      x - Math.max(1, footprintWidth * 0.08),
      bodyTop,
      Math.max(2, footprintWidth * 0.16),
      bodyHeight
    );

    footprint.rows.forEach((row, rowIndex) => {
      const rowTopRaw = priceToY(row.priceHigh);
      const rowBottomRaw = priceToY(row.priceLow);
      const top = Math.max(chartArea.top, Math.min(rowTopRaw, rowBottomRaw));
      const bottom = Math.min(chartArea.top + chartArea.height, Math.max(rowTopRaw, rowBottomRaw));
      const height = Math.max(1, bottom - top);
      if (bottom < chartArea.top || top > chartArea.top + chartArea.height) return;

      const buyIntensity = footprint.maxBuyVolume > 0 ? row.buyVolume / footprint.maxBuyVolume : 0;
      const sellIntensity =
        footprint.maxSellVolume > 0 ? row.sellVolume / footprint.maxSellVolume : 0;
      const buyWidth = Math.max(1, halfWidth * buyIntensity);
      const sellWidth = Math.max(1, halfWidth * sellIntensity);
      const rowCenterY = top + height / 2;
      const inValueArea =
        rowIndex >= footprint.valueAreaLowIndex && rowIndex <= footprint.valueAreaHighIndex;

      ctx.fillStyle = inValueArea
        ? hexToRgba(palette.textBright, theme === 'dark' ? 0.035 : 0.045)
        : hexToRgba(palette.textBright, 0.018);
      ctx.fillRect(left, top, footprintWidth, height);

      ctx.fillStyle = hexToRgba(palette.red, 0.1 + sellIntensity * 0.36);
      ctx.fillRect(x - sellWidth, top + 0.5, sellWidth, Math.max(1, height - 1));
      ctx.fillStyle = hexToRgba(palette.green, 0.1 + buyIntensity * 0.36);
      ctx.fillRect(x, top + 0.5, buyWidth, Math.max(1, height - 1));

      if (rowIndex === footprint.pocIndex) {
        ctx.strokeStyle = hexToRgba(palette.ma, 0.9);
        ctx.lineWidth = 1;
        ctx.strokeRect(
          left + 0.5,
          top + 0.5,
          Math.max(1, footprintWidth - 1),
          Math.max(1, height - 1)
        );
      }

      if (row.sellImbalance) {
        ctx.strokeStyle = hexToRgba(palette.red, 0.95);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(left + 1, top + 1);
        ctx.lineTo(left + 1, bottom - 1);
        ctx.stroke();
      }

      if (row.buyImbalance) {
        ctx.strokeStyle = hexToRgba(palette.green, 0.95);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(right - 1, top + 1);
        ctx.lineTo(right - 1, bottom - 1);
        ctx.stroke();
      }

      if (showRowText && height >= 8 && halfWidth >= 18) {
        // TradingView highlights imbalanced sides by coloring the number itself.
        const neutralText = theme === 'dark' ? 'rgba(255, 250, 255, 0.82)' : 'rgba(31, 22, 51, 0.78)';
        ctx.textAlign = 'right';
        ctx.fillStyle = row.sellImbalance ? hexToRgba(palette.red, 1) : neutralText;
        ctx.fillText(formatCompact(row.sellVolume), x - 3, rowCenterY, halfWidth - 5);
        ctx.textAlign = 'left';
        ctx.fillStyle = row.buyImbalance ? hexToRgba(palette.green, 1) : neutralText;
        ctx.fillText(formatCompact(row.buyVolume), x + 3, rowCenterY, halfWidth - 5);
      }
    });

    const valueAreaHigh = footprint.rows[footprint.valueAreaHighIndex];
    const valueAreaLow = footprint.rows[footprint.valueAreaLowIndex];
    if (valueAreaHigh && valueAreaLow) {
      const vahY = priceToY(valueAreaHigh.priceHigh);
      const valY = priceToY(valueAreaLow.priceLow);
      ctx.strokeStyle = hexToRgba(palette.textBright, 0.46);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, vahY);
      ctx.lineTo(right, vahY);
      ctx.moveTo(left, valY);
      ctx.lineTo(right, valY);
      ctx.stroke();
    }

    if (showSummary) {
      const summaryY = clamp(
        priceToY(candle.low) + 12,
        chartArea.top + 8,
        chartArea.top + chartArea.height - 8
      );
      const deltaPrefix = footprint.delta > 0 ? '+' : '';
      const summaryText =
        candleSpacing >= 72
          ? `${formatCompact(footprint.totalVolume)} ${deltaPrefix}${formatCompact(footprint.delta)}`
          : `Δ ${deltaPrefix}${formatCompact(footprint.delta)}`;
      ctx.fillStyle = hexToRgba(footprint.delta >= 0 ? palette.green : palette.red, 0.9);
      ctx.textAlign = 'center';
      ctx.fillText(summaryText, x, summaryY, footprintWidth + 18);
    }
  });

  ctx.restore();
};

export const drawTimePriceOpportunity = (
  {
    ctx,
    palette,
    chartArea,
    candleSpacing,
    compactChart,
    theme,
    timeframe,
    paddedPriceRange,
    minPaddedPrice,
    maxPaddedPrice,
    priceScaleMode,
    priceScaleBase,
    closePoints,
    priceToY,
    xForIndex,
  }: ChartCandlePaintEnv,
  items: IndexedCandle[]
) => {
  if (items.length === 0) return;

  const targetRowPixels = compactChart ? 12 : 14;
  const scaleRowSize = paddedPriceRange * (targetRowPixels / Math.max(1, chartArea.height));
  const rangeMidpointPrice = scaleValueToPrice(
    (minPaddedPrice + maxPaddedPrice) / 2,
    priceScaleMode,
    priceScaleBase
  );
  const rowSize = getPriceDeltaForScaleStep(
    rangeMidpointPrice,
    scaleRowSize,
    priceScaleMode,
    priceScaleBase
  );
  const profiles = computeTimePriceOpportunityProfiles(
    items.map(({ candle, index }) => ({ ...candle, sourceIndex: index })),
    rowSize,
    {
      initialBalanceBlockCount: 2,
      maxRows: 84,
      period: getTimePriceOpportunityPeriod(timeframe),
      valueAreaPercent: 70,
    }
  );

  if (profiles.length === 0) return;

  const letterFontSize = clamp(candleSpacing * 0.24, 7, 11);
  const summaryFontSize = clamp(candleSpacing * 0.18, 8, 10);
  const showSummary = !compactChart && candleSpacing >= 5;

  drawLinePath(ctx, closePoints, hexToRgba(palette.line, 0.58), 1.4);

  ctx.save();
  ctx.textBaseline = 'middle';

  profiles.forEach((profile) => {
    const periodLeft = clamp(
      xForIndex(profile.sourceStartIndex) - candleSpacing / 2,
      chartArea.left,
      chartArea.left + chartArea.width
    );
    const periodRight = clamp(
      xForIndex(profile.sourceEndIndex) + candleSpacing / 2,
      chartArea.left,
      chartArea.left + chartArea.width
    );
    const profileWidth = Math.max(1, periodRight - periodLeft);
    const profileInset = clamp(candleSpacing * 0.28, 2, 9);
    const availableWidth = Math.max(1, profileWidth - profileInset * 2);
    const maxRowBlocks = Math.max(1, profile.maxTpoCount);
    const cellWidth = clamp(
      Math.min(candleSpacing * 0.78, availableWidth / maxRowBlocks),
      2.2,
      12
    );
    const profileBodyWidth = Math.min(availableWidth, maxRowBlocks * cellWidth);
    const showLetters = cellWidth >= 7 && letterFontSize >= 7.5 && !compactChart;
    const profileStartX = periodLeft + profileInset;

    ctx.strokeStyle = hexToRgba(palette.gridStrong, theme === 'dark' ? 0.72 : 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(periodLeft + 0.5, chartArea.top);
    ctx.lineTo(periodLeft + 0.5, chartArea.top + chartArea.height);
    ctx.stroke();

    profile.rows.forEach((row, rowIndex) => {
      if (row.tpoCount === 0) return;

      const rowTopRaw = priceToY(row.priceHigh);
      const rowBottomRaw = priceToY(row.priceLow);
      const top = Math.max(chartArea.top, Math.min(rowTopRaw, rowBottomRaw));
      const bottom = Math.min(chartArea.top + chartArea.height, Math.max(rowTopRaw, rowBottomRaw));
      const height = Math.max(1, bottom - top);
      const centerY = top + height / 2;
      const inValueArea =
        rowIndex >= profile.valueAreaLowIndex && rowIndex <= profile.valueAreaHighIndex;
      const rowWidth = Math.min(profileBodyWidth, row.tpoCount * cellWidth);

      ctx.fillStyle = inValueArea
        ? hexToRgba(palette.textBright, theme === 'dark' ? 0.055 : 0.07)
        : hexToRgba(palette.textBright, 0.022);
      ctx.fillRect(profileStartX, top, rowWidth, height);

      row.letters.forEach((letter, letterIndex) => {
        const blockX = profileStartX + letterIndex * cellWidth;
        if (blockX > periodRight - 1) return;

        const blockIndex = row.blockIndices[letterIndex] ?? letterIndex;
        const blockAlpha = 0.22 + ((blockIndex % 26) / 25) * 0.42;
        const blockColor = blockIndex % 52 < 26 ? palette.green : palette.ma;

        ctx.fillStyle = hexToRgba(blockColor, blockAlpha);
        ctx.fillRect(blockX + 0.5, top + 0.5, Math.max(1, cellWidth - 1), Math.max(1, height - 1));

        if (showLetters && height >= 8) {
          ctx.fillStyle = theme === 'dark' ? 'rgba(246, 248, 255, 0.84)' : 'rgba(18, 27, 38, 0.76)';
          ctx.font = getCanvasFont(letterFontSize);
          ctx.textAlign = 'center';
          ctx.fillText(letter, blockX + cellWidth / 2, centerY, Math.max(1, cellWidth - 1));
        }
      });

      if (rowIndex === profile.pocIndex) {
        ctx.strokeStyle = hexToRgba(palette.ma, 0.95);
        ctx.lineWidth = 1.2;
        ctx.strokeRect(profileStartX + 0.5, top + 0.5, rowWidth, Math.max(1, height - 1));
      }

      if (row.isSinglePrint) {
        ctx.fillStyle = hexToRgba(palette.red, 0.82);
        ctx.fillRect(profileStartX + rowWidth + 1, top + 1, 2, Math.max(1, height - 2));
      }
    });

    const pocRow = profile.rows[profile.pocIndex];
    const valueAreaHigh = profile.rows[profile.valueAreaHighIndex];
    const valueAreaLow = profile.rows[profile.valueAreaLowIndex];
    const labelX = clamp(profileStartX + profileBodyWidth + 4, periodLeft + 18, periodRight - 4);

    ctx.lineWidth = 1;
    if (valueAreaHigh && valueAreaLow) {
      const vahY = priceToY(valueAreaHigh.priceHigh);
      const valY = priceToY(valueAreaLow.priceLow);
      ctx.strokeStyle = hexToRgba(palette.textBright, 0.44);
      ctx.beginPath();
      ctx.moveTo(profileStartX, vahY);
      ctx.lineTo(periodRight, vahY);
      ctx.moveTo(profileStartX, valY);
      ctx.lineTo(periodRight, valY);
      ctx.stroke();
    }

    if (pocRow) {
      const pocY = priceToY((pocRow.priceHigh + pocRow.priceLow) / 2);
      ctx.strokeStyle = hexToRgba(palette.ma, 0.86);
      ctx.beginPath();
      ctx.moveTo(profileStartX, pocY);
      ctx.lineTo(periodRight, pocY);
      ctx.stroke();
    }

    const midpointY = priceToY(profile.midpointPrice);
    ctx.strokeStyle = hexToRgba(palette.textBright, 0.32);
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(profileStartX, midpointY);
    ctx.lineTo(periodRight, midpointY);
    ctx.stroke();
    ctx.setLineDash([]);

    const initialBalanceHighY = priceToY(profile.initialBalanceHigh);
    const initialBalanceLowY = priceToY(profile.initialBalanceLow);
    const initialBalanceX = periodLeft + 2;
    ctx.strokeStyle = hexToRgba(palette.line, 0.76);
    ctx.beginPath();
    ctx.moveTo(initialBalanceX, initialBalanceHighY);
    ctx.lineTo(initialBalanceX, initialBalanceLowY);
    ctx.moveTo(initialBalanceX, initialBalanceHighY);
    ctx.lineTo(initialBalanceX + 5, initialBalanceHighY);
    ctx.moveTo(initialBalanceX, initialBalanceLowY);
    ctx.lineTo(initialBalanceX + 5, initialBalanceLowY);
    ctx.stroke();

    if (showSummary && profileWidth >= 72) {
      const summaryY = clamp(
        priceToY(profile.high) + 12,
        chartArea.top + 10,
        chartArea.top + chartArea.height - 10
      );
      const pocPrice = pocRow ? (pocRow.priceHigh + pocRow.priceLow) / 2 : profile.close;
      ctx.font = getCanvasFont(summaryFontSize);
      ctx.fillStyle = hexToRgba(palette.textBright, 0.78);
      ctx.textAlign = 'left';
      ctx.fillText(
        `TPO ${profile.totalTpo}  POC ${formatPrice(pocPrice)}`,
        profileStartX,
        summaryY,
        Math.max(36, periodRight - profileStartX - 4)
      );
    }

    if (profile.hasPoorHigh && profileWidth >= 40) {
      ctx.font = getCanvasFont(summaryFontSize);
      ctx.fillStyle = hexToRgba(palette.red, 0.9);
      ctx.textAlign = 'right';
      ctx.fillText('PH', labelX, priceToY(profile.high) + 6, 22);
    }

    if (profile.hasPoorLow && profileWidth >= 40) {
      ctx.font = getCanvasFont(summaryFontSize);
      ctx.fillStyle = hexToRgba(palette.red, 0.9);
      ctx.textAlign = 'right';
      ctx.fillText('PL', labelX, priceToY(profile.low) - 6, 22);
    }
  });

  ctx.restore();
};

export const drawBars = (
  { ctx, palette, candleWidth, priceToY, xForIndex }: ChartSeriesPaintEnv,
  items: IndexedCandle[]
) => {
  const tick = Math.max(2, candleWidth * 0.42);
  items.forEach(({ candle, index }) => {
    const x = xForIndex(index);
    const isBullish = candle.close >= candle.open;
    ctx.strokeStyle = isBullish ? palette.green : palette.red;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x, priceToY(candle.high));
    ctx.lineTo(x, priceToY(candle.low));
    ctx.moveTo(x - tick, priceToY(candle.open));
    ctx.lineTo(x, priceToY(candle.open));
    ctx.moveTo(x, priceToY(candle.close));
    ctx.lineTo(x + tick, priceToY(candle.close));
    ctx.stroke();
  });
};

/** The longest visible row stops just short of its session's right edge (measured 124 of 126px). */
const SESSION_VOLUME_PROFILE_WIDTH_RATIO = 0.98;

/**
 * One volume-by-price histogram per session and no price series at all — the shape TradingView's
 * chart type of the same name draws. Rows are bucketed in `lib/sessionVolumeProfile.ts`; this
 * only places them, so every price scale mode works by mapping row prices through `priceToY`.
 */
export const drawSessionVolumeProfile = (
  {
    ctx,
    palette,
    chartArea,
    candleSpacing,
    renderCandles,
    priceToY,
    xForIndex,
    sessionVolumeProfiles,
    resolveSessionKey,
  }: ChartCandlePaintEnv,
  items: IndexedCandle[]
) => {
  if (!sessionVolumeProfiles || !resolveSessionKey || items.length === 0) return;

  // The pane's own bars decide where a session sits; the profile decides what fills it.
  const spans = new Map<string, { startIndex: number; endIndex: number }>();
  items.forEach(({ candle, index }) => {
    const key = resolveSessionKey(candle.time);
    const span = spans.get(key);
    if (span) span.endIndex = index;
    else spans.set(key, { startIndex: index, endIndex: index });
  });

  // A session straddling a viewport edge still anchors on its own first bar rather than on the
  // edge, so panning neither re-anchors nor narrows its profile. Only the two edge sessions can
  // be cut; `xForIndex` happily returns an off-plot x and `drawChart` has already clipped.
  const firstItem = items[0]!;
  const lastItem = items[items.length - 1]!;
  const firstKey = resolveSessionKey(firstItem.candle.time);
  const lastKey = resolveSessionKey(lastItem.candle.time);
  const firstSpan = spans.get(firstKey)!;
  const lastSpan = spans.get(lastKey)!;

  for (let index = firstItem.index - 1; index >= 0; index -= 1) {
    const candle = renderCandles[index];
    if (!candle || resolveSessionKey(candle.time) !== firstKey) break;
    firstSpan.startIndex = index;
  }
  for (let index = lastItem.index + 1; index < renderCandles.length; index += 1) {
    const candle = renderCandles[index];
    if (!candle || resolveSessionKey(candle.time) !== lastKey) break;
    lastSpan.endIndex = index;
  }

  const visible = sessionVolumeProfiles.filter((profile) => spans.has(profile.key));
  if (visible.length === 0) return;

  const chartBottom = chartArea.top + chartArea.height;
  let slotWidth = 0;
  let maxRowVolume = 0;
  visible.forEach((profile) => {
    const span = spans.get(profile.key)!;
    const width = xForIndex(span.endIndex) - xForIndex(span.startIndex) + candleSpacing;
    if (width > slotWidth) slotWidth = width;
    if (profile.maxRowVolume > maxRowVolume) maxRowVolume = profile.maxRowVolume;
  });
  if (maxRowVolume <= 0 || slotWidth <= 0) return;

  // One scale across every visible profile, so a quiet session reads short beside a busy one
  // instead of each profile normalising to its own widest row.
  const pixelsPerVolume = (slotWidth * SESSION_VOLUME_PROFILE_WIDTH_RATIO) / maxRowVolume;

  ctx.save();

  visible.forEach((profile) => {
    const span = spans.get(profile.key)!;
    const left = xForIndex(span.startIndex) - candleSpacing / 2;
    const right = xForIndex(span.endIndex) + candleSpacing / 2;
    if (right < chartArea.left || left > chartArea.left + chartArea.width) return;

    const highY = priceToY(profile.high);
    const lowY = priceToY(profile.low);
    const boxTop = Math.max(chartArea.top, Math.min(highY, lowY));
    const boxBottom = Math.min(chartBottom, Math.max(highY, lowY));
    if (boxBottom > boxTop) {
      ctx.fillStyle = hexToRgba(SESSION_VOLUME_PROFILE_UP_COLOR, SESSION_VOLUME_PROFILE_BOX_ALPHA);
      ctx.fillRect(left, boxTop, Math.max(1, right - left), boxBottom - boxTop);
    }

    const available = Math.max(0, right - left);
    const rowPitch = Math.abs(lowY - highY) / profile.rows.length;
    // 12% of the pitch at each end, measured off TradingView (a 5.5px bar in a 7.2px row). A
    // proportion rather than a fixed gap, so the bars stay separate as the chart zooms in; a
    // session with a small price range still collapses into one stepped block, as it does there.
    const barInset = clamp(rowPitch * 0.12, 0.5, 2.5);

    profile.rows.forEach((row, rowIndex) => {
      if (row.totalVolume <= 0) return;

      const rowTopRaw = priceToY(row.priceHigh);
      const rowBottomRaw = priceToY(row.priceLow);
      const top = Math.max(chartArea.top, Math.min(rowTopRaw, rowBottomRaw) + barInset);
      const bottom = Math.min(chartBottom, Math.max(rowTopRaw, rowBottomRaw) - barInset);
      if (bottom <= chartArea.top || top >= chartBottom) return;

      const height = Math.max(1, bottom - top);
      const inValueArea =
        rowIndex >= profile.valueAreaLowIndex && rowIndex <= profile.valueAreaHighIndex;
      const alpha = inValueArea
        ? SESSION_VOLUME_PROFILE_VALUE_AREA_ALPHA
        : SESSION_VOLUME_PROFILE_OUTSIDE_ALPHA;
      const upWidth = Math.min(available, row.upVolume * pixelsPerVolume);
      const downWidth = Math.min(available - upWidth, row.downVolume * pixelsPerVolume);

      if (upWidth > 0) {
        ctx.fillStyle = hexToRgba(SESSION_VOLUME_PROFILE_UP_COLOR, alpha);
        ctx.fillRect(left, top, Math.max(1, upWidth), height);
      }
      if (downWidth > 0) {
        ctx.fillStyle = hexToRgba(SESSION_VOLUME_PROFILE_DOWN_COLOR, alpha);
        ctx.fillRect(left + upWidth, top, Math.max(1, downWidth), height);
      }
    });

    const pocRow = profile.rows[profile.pocIndex];
    if (!pocRow) return;
    const pocY = priceToY((pocRow.priceLow + pocRow.priceHigh) / 2);
    if (pocY < chartArea.top || pocY > chartBottom) return;
    // TradingView draws the point of control in the theme's foreground, not in a signal
    // colour: the row it marks is already the longest one.
    ctx.strokeStyle = palette.textBright;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left, pocY);
    ctx.lineTo(right, pocY);
    ctx.stroke();
  });

  ctx.restore();
};

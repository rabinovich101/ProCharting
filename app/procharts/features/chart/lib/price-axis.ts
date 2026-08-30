import { getCanvasFont } from '@/features/chart/lib/canvas-text';
import { clamp } from '@/features/chart/lib/math';
import { AXIS_BADGE_GAP, getAxisFontSize } from '@/features/chart/lib/painters/axis-badge';
import type {
  ChartCanvasArea,
  PriceScalePosition,
  ThemeName,
} from '@/features/chart/types/rendering';

export const PRICE_AXIS_TEXT_INSET = 8;
export const PRICE_AXIS_MIN_WIDTH = 52;
const COMPACT_PRICE_AXIS_MIN_WIDTH = 52;
const PRICE_AXIS_MAX_WIDTH = 136;
const COMPACT_PRICE_AXIS_MAX_WIDTH = 112;

// TradingView keeps price-scale values regular-weight. Only their foreground
// changes with the chart theme; the live-price badge stays white in both.
export const PRICE_SCALE_FONT_WEIGHT = '400';
export const LAST_PRICE_TEXT_COLOR = '#FFFFFF';
export const PRICE_SCALE_TEXT_COLORS: Record<ThemeName, string> = {
  dark: '#B8B8B8',
  light: '#0F0F0F',
};

/**
 * Where the price axis puts its boundary, its tick text and its badges, for one
 * `priceScalePosition`. Named so the chrome painters can take it in their env
 * instead of re-deriving `left`/`right` at every call site.
 */
export interface PriceAxisRenderMetrics {
  boundaryX: number;
  labelX: (width: number) => number;
  labelTextAlign: 'left' | 'right';
  labelTextX: number;
  tickTextAlign: 'left' | 'right';
  tickTextX: number;
}

export const getPriceAxisRenderMetrics = (
  chartArea: ChartCanvasArea,
  canvasWidth: number,
  position: PriceScalePosition
): PriceAxisRenderMetrics => {
  const boundaryX = position === 'left' ? chartArea.left : chartArea.left + chartArea.width;

  return {
    boundaryX,
    labelX: (width: number) => (position === 'left' ? boundaryX - width : boundaryX),
    labelTextAlign: position === 'left' ? ('left' as const) : ('right' as const),
    labelTextX:
      position === 'left' ? PRICE_AXIS_TEXT_INSET : canvasWidth - PRICE_AXIS_TEXT_INSET,
    tickTextAlign: position === 'left' ? ('left' as const) : ('right' as const),
    tickTextX:
      position === 'left' ? PRICE_AXIS_TEXT_INSET : canvasWidth - PRICE_AXIS_TEXT_INSET,
  };
};

export const getDynamicPriceAxisWidth = (
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  labels: readonly string[]
) => {
  const compactChart = canvasWidth < 520;
  const axisFontSize = getAxisFontSize(canvasWidth);

  ctx.save();
  ctx.font = getCanvasFont(axisFontSize);
  const widestLabel = labels.reduce(
    (widest, label) => Math.max(widest, ctx.measureText(label).width),
    0
  );
  ctx.restore();

  return Math.ceil(
    clamp(
      widestLabel + PRICE_AXIS_TEXT_INSET * 2,
      compactChart ? COMPACT_PRICE_AXIS_MIN_WIDTH : PRICE_AXIS_MIN_WIDTH,
      compactChart ? COMPACT_PRICE_AXIS_MAX_WIDTH : PRICE_AXIS_MAX_WIDTH
    )
  );
};

export const getRenderedPriceAxisWidth = (canvas: HTMLCanvasElement, canvasWidth: number) =>
  Number(canvas.dataset.priceScaleWidth) ||
  (canvasWidth < 520 ? COMPACT_PRICE_AXIS_MIN_WIDTH : PRICE_AXIS_MIN_WIDTH);

/**
 * `anchorOffset` is the distance from a badge's top to the point that must land on
 * `targetY` — half its height for an ordinary badge, but only half the *value row*
 * for the two-row countdown badge, so the price stays on the line it labels and the
 * timer hangs below it rather than shoving the price off.
 */
export function layoutPriceAxisLabels<
  T extends { height: number; targetY: number; priority?: number; anchorOffset?: number },
>(
  labels: T[],
  minY: number,
  maxY: number,
  avoidOverlap: boolean
): Array<T & { top: number }> {
  const availableHeight = Math.max(0, maxY - minY);
  const gap = AXIS_BADGE_GAP;
  let visibleLabels = labels;

  if (avoidOverlap && labels.length > 1) {
    const byPriority = labels
      .map((label, index) => ({ label, index }))
      .sort(
        (left, right) =>
          (right.label.priority ?? 0) - (left.label.priority ?? 0) || left.index - right.index
      );
    const selected = new Set<T>();
    let usedHeight = 0;

    for (const { label } of byPriority) {
      const nextHeight = usedHeight + (selected.size > 0 ? gap : 0) + label.height;
      if (nextHeight > availableHeight) continue;
      selected.add(label);
      usedHeight = nextHeight;
    }

    visibleLabels = labels.filter((label) => selected.has(label));
  }

  const positioned = visibleLabels
    .map((label) => ({
      ...label,
      top: clamp(
        label.targetY - (label.anchorOffset ?? label.height / 2),
        minY,
        Math.max(minY, maxY - label.height)
      ),
    }))
    .sort((left, right) => left.targetY - right.targetY);

  if (!avoidOverlap || positioned.length < 2) return positioned;

  for (let index = 1; index < positioned.length; index += 1) {
    const previous = positioned[index - 1]!;
    const current = positioned[index]!;
    current.top = Math.max(current.top, previous.top + previous.height + gap);
  }

  const last = positioned[positioned.length - 1]!;
  if (last.top + last.height > maxY) {
    last.top = maxY - last.height;
    for (let index = positioned.length - 2; index >= 0; index -= 1) {
      const current = positioned[index]!;
      const next = positioned[index + 1]!;
      current.top = Math.min(current.top, next.top - current.height - gap);
    }
  }

  return positioned.filter(
    (label) => label.top >= minY && label.top + label.height <= maxY
  );
}

/**
 * The nearest 1/2/2.5/5/10 × 10ⁿ step for a range. Kept private: every caller
 * wants `createPriceTicks`, which is the same decision plus the tick list.
 */
const calculateNiceInterval = (range: number, targetTickCount = 8) => {
  if (!Number.isFinite(range) || range <= 0) return 1;

  const roughStep = range / Math.max(1, targetTickCount);
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;
  const candidates = [1, 2, 2.5, 5, 10];
  const closest = candidates.reduce((best, candidate) => {
    return Math.abs(candidate - normalized) < Math.abs(best - normalized) ? candidate : best;
  }, candidates[0]);

  return closest * magnitude;
};

/**
 * Tick geometry for a value axis — the price grid, and the oscillator panes'
 * own scales. Lives here with the axis metrics it shares a scale with.
 */
export const createPriceTicks = (minPrice: number, maxPrice: number, chartHeight: number) => {
  const range = maxPrice - minPrice || 1;
  const targetTickCount = Math.max(3, Math.round(chartHeight / 60));
  const step = calculateNiceInterval(range, targetTickCount);
  const ticks: number[] = [];
  const startPrice = Math.floor(minPrice / step) * step;

  for (let price = startPrice; price <= maxPrice + step; price += step) {
    if (price >= minPrice - step * 0.1 && price <= maxPrice + step * 0.1) {
      ticks.push(price);
    }
  }

  return { step, ticks };
};

/**
 * Geometry of the Financials charts (design/gallery/components/financials-statements.html,
 * financials-charts.html § shared geometry): the value axis (five rules, zero always on one), the
 * span axis of a percent line, the bar slots inside a column, the bar outlines and line paths.
 * Pure functions, so the specimens' numbers are unit-tested.
 */
import type { ChartValueKind } from '@/features/financials/types';
import {
  MINUS_SIGN,
  NO_VALUE,
  formatCompactFigure,
  formatPerShareFigure,
} from '@/lib/financial-number-format';

/** Five rules, four bands. */
export const VALUE_BAND_COUNT = 4;

export interface ValueScale {
  /** Distance between two rules, in value units. */
  step: number;
  /** The five rule values, top rule first ("600.00 M" … "−200.00 M"). */
  ticks: number[];
  /** Index into `ticks` of the zero rule. */
  zeroIndex: number;
}

/**
 * Rounds a raw step up to a step a reader can add in their head. The mantissa goes up to the
 * next whole number when that costs at most 10% (186.7 → 200, 95.95 → 100, 292.1 → 300), and to
 * the next tenth otherwise (210.6 → 220, 113.9 → 120). This reproduces every axis TradingView drew
 * on the reference frames: 600/400/200/0/−200 M, 200/100/0/−100/−200 M, 1.20 B/900/600/300/0 and
 * 660/440/220/0/−220 M.
 */
export const roundStepUp = (raw: number): number => {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const mantissa = raw / magnitude;
  const whole = Math.ceil(mantissa - 1e-9);
  const rounded = whole <= mantissa * 1.1 ? whole : Math.ceil(mantissa * 10 - 1e-9) / 10;
  return Number((rounded * magnitude).toPrecision(12));
};

/**
 * The axis for a set of values: zero sits on one of the five rules, and of every rule it could sit
 * on, the one that gives the smallest step wins. Missing values are skipped; with nothing finite
 * (or only zeros) the axis is 4/3/2/1/0 in units of 1.
 */
export const buildValueScale = (values: Iterable<number | null | undefined>): ValueScale => {
  let highest = 0;
  let lowest = 0;
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (value > highest) highest = value;
    if (value < lowest) lowest = value;
  }
  let best: { step: number; bandsBelow: number } | null = null;
  for (let bandsBelow = 0; bandsBelow <= VALUE_BAND_COUNT; bandsBelow += 1) {
    const bandsAbove = VALUE_BAND_COUNT - bandsBelow;
    if (highest > 0 && bandsAbove === 0) continue;
    if (lowest < 0 && bandsBelow === 0) continue;
    const raw = Math.max(
      bandsAbove > 0 ? highest / bandsAbove : 0,
      bandsBelow > 0 ? -lowest / bandsBelow : 0,
    );
    const step = roundStepUp(raw);
    if (best === null || step < best.step) best = { step, bandsBelow };
  }
  const { step, bandsBelow } = best ?? { step: 1, bandsBelow: 0 };
  const zeroIndex = VALUE_BAND_COUNT - bandsBelow;
  const ticks = Array.from(
    { length: VALUE_BAND_COUNT + 1 },
    (_, index) =>
      // toPrecision drops float noise (3 × 0.1); `+ 0` turns −0 into 0.
      Number((step * (zeroIndex - index)).toPrecision(12)) + 0,
  );
  return { step, ticks, zeroIndex };
};

/** How a value axis prints its rules: "600.00 M", a ratio's "6.40", a percent's "−8%". */
export type AxisValueKind = 'figure' | 'ratio' | 'percent';

/**
 * A rule label: "600.00 M", "0.00", "−200.00 M". A ratio axis prints two decimals without a
 * magnitude ("6.40", "1.04"). A percent axis prints whole numbers on a whole step ("−8%", "−25%")
 * and two decimals otherwise ("0.63%"), so every rule of one axis reads at one precision.
 */
export const formatScaleTick = (
  value: number,
  kind: AxisValueKind = 'figure',
  step = 1,
): string => {
  if (kind === 'ratio') return formatPerShareFigure(value);
  if (kind === 'percent') {
    const fractionDigits = Number.isInteger(step) ? 0 : 2;
    const digits = Math.abs(value).toLocaleString('en-US', {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    });
    const isZero = Number(Math.abs(value).toFixed(fractionDigits)) === 0;
    return `${value < 0 && !isZero ? MINUS_SIGN : ''}${digits}%`;
  }
  return formatCompactFigure(value, { fixedSmallFigures: true });
};

/** The axis a series' figures print on: money on figures, per-share amounts and ratios plain. */
export const resolveAxisValueKind = (kind: ChartValueKind | undefined): AxisValueKind => {
  if (kind === 'percent') return 'percent';
  return kind === 'ratio' || kind === 'per-share' ? 'ratio' : 'figure';
};

/**
 * A tooltip figure: money "455.71 M", per-share "0.94", ratio "6.15x", percent "−8.39%" (no plus
 * sign: the tooltip reads a level, not a change). Missing values print "—".
 */
export const formatChartValue = (value: number | null, kind: ChartValueKind): string => {
  if (value === null || !Number.isFinite(value)) return NO_VALUE;
  if (kind === 'money') return formatCompactFigure(value, { fixedSmallFigures: true });
  const digits = formatPerShareFigure(value);
  if (kind === 'ratio') return `${digits}x`;
  return kind === 'percent' ? `${digits}%` : digits;
};

/** Money and per-share figures carry the currency after them; ratios and percents do not. */
export const hasChartValueUnit = (kind: ChartValueKind): boolean =>
  kind === 'money' || kind === 'per-share';

export interface SpanScale {
  /** Distance between two rules, in value units. */
  step: number;
  /** The five rule values, top rule first ("−8%" … "−76%"). */
  ticks: number[];
}

/** Decimals a step is written with: 17 → 0, 1.7 → 1, 0.07 → 2. */
const countStepDecimals = (step: number): number => {
  let decimals = 0;
  while (
    decimals < 12 &&
    Math.abs(Math.round(step * 10 ** decimals) - step * 10 ** decimals) > 1e-6
  ) {
    decimals += 1;
  }
  return decimals;
};

/**
 * The axis of a percent line beside a value axis (Performance's net margin, Dividend history's
 * yield): five rules over the data span, with no zero rule. The step is the span over four bands
 * rounded up (`roundStepUp`); the top rule is the highest value rounded up at the step's
 * precision; a step whose bottom rule misses the lowest value widens to the next round step.
 * Performance's −74.88 … −8.39% gives −8 / −25 / −42 / −59 / −76, as TradingView draws it. The
 * rule is inferred from that one frame (TradingView's own rule was not measured). Missing values
 * are skipped; with nothing finite the axis is 4/3/2/1/0 in units of 1.
 */
export const buildSpanScale = (values: Iterable<number | null | undefined>): SpanScale => {
  let highest = -Infinity;
  let lowest = Infinity;
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (value > highest) highest = value;
    if (value < lowest) lowest = value;
  }
  if (highest === -Infinity) return { step: 1, ticks: [4, 3, 2, 1, 0] };
  let step = roundStepUp((highest - lowest) / VALUE_BAND_COUNT);
  for (;;) {
    const unit = 10 ** -countStepDecimals(step);
    const top = Number((Math.ceil(highest / unit - 1e-9) * unit).toPrecision(12));
    if (top - VALUE_BAND_COUNT * step <= lowest + 1e-9) {
      const ticks = Array.from(
        { length: VALUE_BAND_COUNT + 1 },
        (_, index) => Number((top - index * step).toPrecision(12)) + 0,
      );
      return { step, ticks };
    }
    // The next round step up: 17 → 18, 2 → 2.1, 10 → 11.
    step = roundStepUp(step * (1 + 1e-6));
  }
};

/** Padding inside a period column on each side of its bar group. */
export const COLUMN_PADDING = 24;
/** Grouped bars wider than this stop growing, abut and centre as a group. */
export const GROUPED_BAR_CAP = 80;

export interface BarSlot {
  /** Left edge, from the column's left edge. */
  x: number;
  width: number;
}

export interface BarSlotOptions {
  /** Padding on each side of the bar group; default 24 (waterfalls: 3). */
  columnPadding?: number;
  /** Width past which bars abut and centre; default 80 (waterfalls: 40). */
  barCap?: number;
}

/**
 * The bars of one period column. The inner width (pitch − 2 × 24) splits into one slot per series
 * and each bar is its slot less max(2, slot / 24) a side. With TradingView's plot widths this is
 * the gallery to the hundredth: 5 series in a 190.99 pitch give 24.60 bars 4 apart from +26;
 * 3 series give 43.66 bars from +26; 2 series in a 192 pitch give 66 bars centred in 72 slots
 * (+27, +99). Past 80 the bars abut and the group centres in the column. A waterfall column
 * (padding 3, cap 40) centres its one 40px bar: +19.92 in a 79.84 pitch.
 */
export const layoutBarSlots = (
  pitch: number,
  seriesCount: number,
  options: BarSlotOptions = {},
): BarSlot[] => {
  const { columnPadding = COLUMN_PADDING, barCap = GROUPED_BAR_CAP } = options;
  if (seriesCount <= 0 || pitch <= 0) return [];
  const slot = Math.max(pitch - 2 * columnPadding, 0) / seriesCount;
  const inset = Math.max(2, slot / 24);
  const width = slot - 2 * inset;
  if (width > barCap) {
    const start = (pitch - barCap * seriesCount) / 2;
    return Array.from({ length: seriesCount }, (_, index) => ({
      x: start + index * barCap,
      width: barCap,
    }));
  }
  return Array.from({ length: seriesCount }, (_, index) => ({
    x: columnPadding + index * slot + inset,
    width: Math.max(width, 1),
  }));
};

const BAR_RADIUS = 2;
const BAR_ZERO_GAP = 0.5;

/** Two decimals: enough for a crisp edge, short enough to keep the SVG small. */
export const roundCoordinate = (value: number) => Math.round(value * 100) / 100;

export interface BarPathOptions {
  /** Corner radius of the end away from the base; default 2, 0 draws a square bar (waterfalls). */
  radius?: number;
  /** Gap between the base row and the bar; default 0.5 (half the 1px rule), 0 for a floating bar. */
  zeroGap?: number;
}

/**
 * A bar from the zero rule to its value, 2px rounded on the end away from zero. Bars stop half a
 * pixel short of the 1px zero rule on either side; a bar that would be no taller than that gap is
 * not drawn. A waterfall step passes its running total as the base, with no gap and no radius.
 */
export const buildBarPath = (
  x: number,
  width: number,
  zeroY: number,
  valueY: number,
  options: BarPathOptions = {},
): string | null => {
  const { radius: cornerRadius = BAR_RADIUS, zeroGap = BAR_ZERO_GAP } = options;
  const isPositive = valueY < zeroY;
  const base = isPositive ? zeroY - zeroGap : zeroY + zeroGap;
  const height = isPositive ? base - valueY : valueY - base;
  if (height <= 0) return null;
  const radius = Math.min(cornerRadius, height, width / 2);
  const left = roundCoordinate(x);
  const right = roundCoordinate(x + width);
  const end = roundCoordinate(valueY);
  const bottom = roundCoordinate(base);
  if (radius <= 0) return `M${left} ${bottom}V${end}H${right}V${bottom}Z`;
  const inner = roundCoordinate(isPositive ? valueY + radius : valueY - radius);
  const leftCorner = roundCoordinate(x + radius);
  const rightCorner = roundCoordinate(x + width - radius);
  return (
    `M${left} ${bottom}V${inner}Q${left} ${end} ${leftCorner} ${end}` +
    `H${rightCorner}Q${right} ${end} ${right} ${inner}V${bottom}Z`
  );
};

export interface ChartPoint {
  x: number;
  y: number;
}

/**
 * A line through the points, broken where a point is missing: "M66.94 123.08L200.82 131.41…".
 * A point with no neighbour draws no segment (its marker still shows where it is).
 */
export const buildLinePath = (points: readonly (ChartPoint | null)[]): string => {
  const runs: ChartPoint[][] = [[]];
  for (const point of points) {
    if (point) runs[runs.length - 1].push(point);
    else if (runs[runs.length - 1].length > 0) runs.push([]);
  }
  return runs
    .filter((run) => run.length > 1)
    .map((run) =>
      run
        .map(
          (point, index) =>
            `${index === 0 ? 'M' : 'L'}${roundCoordinate(point.x)} ${roundCoordinate(point.y)}`,
        )
        .join(''),
    )
    .join('');
};

/**
 * Geometry of the Financials charts (design/gallery/components/financials-statements.html,
 * financials-charts.html § shared geometry): the value axis (five rules, zero always on one), the
 * axis without zero of a percent line, the bar slots inside a column, the bar outlines and line
 * paths. Pure functions, so the specimens' numbers are unit-tested.
 */
import type { ChartValueKind } from '../types.ts';
import {
  MINUS_SIGN,
  NO_VALUE,
  formatCompactFigure,
  formatFixed,
  formatPerShareFigure,
} from '../../../lib/financial-number-format.ts';

/** Five rules, four bands. */
export const VALUE_BAND_COUNT = 4;

export interface ValueScale {
  /** Distance between two rules, in value units. */
  step: number;
  /** The five rule values, top rule first ("600.00 M" … "−200.00 M"). */
  ticks: number[];
  /** Index into `ticks` of the zero rule. */
  zeroIndex: number;
  /**
   * The zero rule when TradingView's card draws it bold with a bold 0.00, else null. Its
   * `HIGHLIGHT_ZERO_LINE` bolds a rule whose value is exactly 0, and it adds up the rule values in
   * floating point (`readBoldRuleIndex`): zero on the bottom rule always is; zero higher up is only
   * when the raw step carries no float noise. AAOI's Quarterly EPS (−0.16 … 0.16, a step of 0.08)
   * bolds its middle rule; its Annual EPS (−1.20 … 1.20, a step of 6 × 0.1 =
   * 0.6000000000000001) does not.
   */
  boldRuleIndex: number | null;
}

/**
 * Integer digits of a magnitude, truncated toward zero: 640 → 3, 3.5 → 1, 0.35 → 0, 0.005 → −1.
 * TradingView's own arithmetic (`log × LOG10E`, not `log10`): it counts 0.01 as 0 digits, like
 * every value from there up to 1.
 */
const countIntegerDigits = (value: number): number =>
  Math.trunc(Math.log(Math.abs(value)) * Math.LOG10E + 1);

/**
 * `value` rounded up at one of TradingView's four precisions: level 0 one significant digit,
 * 1 half steps of it, 2 two significant digits, 3 half steps of the second. Digits count from
 * the units place, so 0.071 rounds at tenths (0.1, 0.1, 0.08, 0.075).
 */
const roundUpAtLevel = (value: number, level: number): number => {
  const base = level % 2 === 0 ? 1 : 5;
  const place = Math.floor((level + 1) / 2) + 1;
  const unit = base * 10 ** (countIntegerDigits(value) - place);
  return Math.ceil(value / unit) * unit;
};

/** TradingView's `fixComputationError`: a value rounded to 10 decimals. */
const fixComputationError = (value: number): number => Math.round(1e10 * value) / 1e10;

/**
 * The zero rule's index when TradingView's arithmetic lands it on exactly 0, else null
 * (`getBoundingParams` and `getVerticalScaleParams`, its DetailsChart bundle, read 2026-11-06).
 * Its bottom rule is 0 with zero at the bottom, and otherwise −step × the bands under zero rounded
 * to 10 decimals; a rule is the bottom rule plus its index from the bottom times the raw step. So
 * the bottom zero rule is always exactly 0, and a zero rule above it is only when the raw step
 * times those bands has no float noise past the 10th decimal: 0.08 × 2 is 0.16, but
 * 0.6000000000000001 × 2 is 1.2000000000000002, and −1.2 plus it is 2.2e−16.
 */
const readBoldRuleIndex = (rawStep: number, zeroIndex: number): number | null => {
  const bandsBelowZero = VALUE_BAND_COUNT - zeroIndex;
  if (bandsBelowZero === 0) return zeroIndex;
  const bottomRule = fixComputationError(-rawStep * bandsBelowZero);
  return bottomRule + rawStep * bandsBelowZero === 0 ? zeroIndex : null;
};

const BOUNDED_STEP_LEVELS = 4;
/** A step wins once it wastes less than this share of the axis it spans. */
const BOUNDED_STEP_SLACK = 0.15;

/**
 * The step that spans `range` in `bands`: the first level whose axis wastes less than 15%
 * (bands × step − range < 0.15 × bands × step); if none does, the last stands.
 */
const resolveBoundedStep = (range: number, bands: number): number => {
  const raw = range / bands;
  let step = roundUpAtLevel(raw, 0);
  for (
    let level = 1;
    level < BOUNDED_STEP_LEVELS && step * bands - range >= BOUNDED_STEP_SLACK * bands * step;
    level += 1
  ) {
    step = roundUpAtLevel(raw, level);
  }
  return step;
};

/**
 * TradingView's financials value axis (its page bundle's `getBoundingParams`, measured
 * 2026-10-11; DESIGN § Financials view, Value axes), over every value the chart holds: every
 * Financials chart's zero-based axis, paged or not. Five
 * rules, zero on one. One sign: zero is the bottom rule (or the top, all negative) and the step
 * spans the largest magnitude in four bands. Both signs: the larger side takes ⌈3 × its share⌉
 * bands and the smaller side the rest; the smaller of the two side steps wins when it reaches
 * both ends (or the two are equal), else the larger. AAOI Annual EPS 10.67 … −1.12 gives
 * 12 / 8 / 4 / 0 / −4; AAPL Annual revenue to 618.06 B gives 640 B … 0 by 160 B. Missing values
 * are skipped; with nothing finite (or only zeros) the axis is 4/3/2/1/0 in units of 1. The rule a
 * card draws bold is `boldRuleIndex`'s.
 */
export const buildBoundedValueScale = (values: Iterable<number | null | undefined>): ValueScale => {
  let highest = 0;
  let lowest = 0;
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (value > highest) highest = value;
    if (value < lowest) lowest = value;
  }
  let rawStep = 1;
  let zeroIndex = VALUE_BAND_COUNT;
  if (highest > 0 && lowest < 0) {
    const below = -lowest;
    const larger = Math.max(highest, below);
    const smaller = Math.min(highest, below);
    const largerBands = Math.ceil((larger / (highest + below)) * (VALUE_BAND_COUNT - 1));
    const smallerBands = VALUE_BAND_COUNT - largerBands;
    const largerStep = resolveBoundedStep(larger, largerBands);
    const smallerStep = resolveBoundedStep(smaller, smallerBands);
    const finer = Math.min(largerStep, smallerStep);
    const reachesBothEnds = finer * largerBands > larger && finer * smallerBands > smaller;
    rawStep =
      largerStep === smallerStep || reachesBothEnds ? finer : Math.max(largerStep, smallerStep);
    zeroIndex = highest > below ? largerBands : smallerBands;
  } else if (highest > 0) {
    rawStep = resolveBoundedStep(highest, VALUE_BAND_COUNT);
  } else if (lowest < 0) {
    rawStep = resolveBoundedStep(-lowest, VALUE_BAND_COUNT);
    zeroIndex = 0;
  }
  // toPrecision drops float noise (0.35000000000000003); `+ 0` turns −0 into 0.
  const step = Number(rawStep.toPrecision(12));
  const ticks = Array.from(
    { length: VALUE_BAND_COUNT + 1 },
    (_, index) => Number((step * (zeroIndex - index)).toPrecision(12)) + 0,
  );
  return { step, ticks, zeroIndex, boldRuleIndex: readBoldRuleIndex(rawStep, zeroIndex) };
};

/**
 * `value` floored to half of its second digit, TradingView's lowest rule for an axis without zero:
 * 0.3993 → 0.35, 20.4 → 20, 0 → 0.
 */
const floorToHalfSecondDigit = (value: number): number => {
  if (value === 0) return 0;
  const unit = 5 * 10 ** (countIntegerDigits(value) - 2);
  return Math.floor(value / unit) * unit;
};

/**
 * TradingView's value axis without zero (`considerZero: false`: every percent line, Performance's
 * net margin and Dividend history's yield on the cards and the Dividends tab's yield): the
 * nearest value to zero floored to half of its second digit is the bottom rule (the top, all
 * negative), and the step spans the rest in four bands on `buildBoundedValueScale`'s rule. Values
 * of both signs keep zero on a rule, as TradingView does. AAPL's FY2020–FY2025 yields 0.71 …
 * 0.40% give 0.75 / 0.65 / 0.55 / 0.45 / 0.35; with a zero year (2006–2025) 2.4 … 0.0 by 0.6.
 * One repeated value has no span and falls back to the zero-based axis.
 */
export const buildBoundedSpanScale = (values: Iterable<number | null | undefined>): SpanScale => {
  const finite: number[] = [];
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) finite.push(value);
  }
  const highest = finite.length > 0 ? Math.max(...finite) : 0;
  const lowest = finite.length > 0 ? Math.min(...finite) : 0;
  const allNegative = highest <= 0 && lowest < 0;
  const farthest = allNegative ? -lowest : highest;
  const base = floorToHalfSecondDigit(allNegative ? -highest : lowest);
  if ((highest > 0 && lowest < 0) || !(farthest > base)) {
    const { step, ticks } = buildBoundedValueScale(finite);
    return { step, ticks };
  }
  const step = Number(resolveBoundedStep(farthest - base, VALUE_BAND_COUNT).toPrecision(12));
  const ticks = Array.from({ length: VALUE_BAND_COUNT + 1 }, (_, index) => {
    const rule = allNegative ? -base - step * index : base + step * (VALUE_BAND_COUNT - index);
    return Number(rule.toPrecision(12)) + 0;
  });
  return { step, ticks };
};

/** How a value axis prints its rules: "600.00 M", a ratio's "6.40", a percent's "−8%". */
export type AxisValueKind = 'figure' | 'ratio' | 'percent';

/**
 * A percent rule at a fixed precision; a value that prints as zero takes no sign. The digits round
 * half up on every engine (`formatFixed`), as V8's Intl prints them; Hermes's Intl rounds a tie to
 * even.
 */
const formatPercentTick = (value: number, fractionDigits: number): string => {
  const digits = formatFixed(Math.abs(value), fractionDigits);
  const isZero = Number(Math.abs(value).toFixed(fractionDigits)) === 0;
  return `${value < 0 && !isZero ? MINUS_SIGN : ''}${digits}%`;
};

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
  if (kind === 'percent') return formatPercentTick(value, Number.isInteger(step) ? 0 : 2);
  return formatCompactFigure(value, { fixedSmallFigures: true });
};

/** The axis a series' figures print on: money on figures, per-share amounts and ratios plain. */
export const resolveAxisValueKind = (kind: ChartValueKind | undefined): AxisValueKind => {
  if (kind === 'percent') return 'percent';
  return kind === 'ratio' || kind === 'per-share' ? 'ratio' : 'figure';
};

/**
 * A tooltip figure: money "455.71 M", per-share "0.94", ratio "6.15" (TradingView's chart tooltip
 * prints a ratio bare; the Valuation summary's "6.15x" is another formatter), percent "−8.39%" (no
 * plus sign: the tooltip reads a level, not a change). Missing values print "—".
 */
export const formatChartValue = (value: number | null, kind: ChartValueKind): string => {
  if (value === null || !Number.isFinite(value)) return NO_VALUE;
  if (kind === 'money') return formatCompactFigure(value, { fixedSmallFigures: true });
  const digits = formatPerShareFigure(value);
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
 * A percent axis' rules at the decimals its rules need, as TradingView prints them: "2.4%" …
 * "0.0%" on the Dividends tab's 0 … 2.4 by 0.6 (AAPL), "0.35%" … "0.63%" on the Overview's
 * Dividend history. Each rule counts its decimals after rounding to two (TradingView's
 * `toFixed(2)`), so 0.75 stays "0.75%" and no axis prints more than two.
 */
export const formatPercentTicks = (ticks: readonly number[]): string[] => {
  const fractionDigits = Math.max(
    0,
    ...ticks.map((tick) => countStepDecimals(Number(tick.toFixed(2)))),
  );
  return ticks.map((tick) => formatPercentTick(tick, fractionDigits));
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

/** TradingView's least bar width (`min-width: 3px`). */
const BAR_MIN_WIDTH = 3;
/** A bar's spacers are its slot / 22 a side: 4 beside an 80px bar (TradingView's `emptySpace`). */
const BAR_INSET_DIVISOR = 22;

export interface BarSlotOptions {
  /** Padding on each side of the bar group; default 24 (waterfalls: 3). */
  columnPadding?: number;
  /** Width past which bars abut and centre; default 80 (waterfalls: 40). */
  barCap?: number;
  /** The least inset a side; default 2. 1 at a column gap of 24, none at 16. */
  insetFloor?: number;
  /** The bars touch, with no inset at all: TradingView's category bars (Financial position). */
  isAbutting?: boolean;
}

/**
 * The bars of one period column. The inner width (pitch − 2 × 24) splits into one slot per series
 * and each bar is its slot less max(2, slot / 22) a side: TradingView's two spacers, 4 against an
 * 88 slot's 80px bar, shrink with it. 5 series in a 190.99 pitch give 24.60 bars 4 apart from +26;
 * 3 series give 43.33 bars from +26.17; 2 series in a 192 pitch give 65.45 bars in 72 slots
 * (+27.27, +99.27). Past 80 (a slot of 88) the bars abut and the group centres in the column. A
 * waterfall column (padding 3, cap 40) centres its one 40px bar: +19.92 in a 79.84 pitch. Every
 * grouped bar chart passes TradingView's column gap as the padding and its spacer floor
 * (`resolveBarSlotOptions`): at a 390 window 5 series in a 38.99 pitch give 4.18 bars from +8.21.
 * A bar is at least 3px, and a group then wider than its column centres on it: 5 series in a
 * 37.27 pitch on a padding of 12 give 3px bars from +7.14. Abutting bars fill their slots:
 * 2 series in a 141.2 pitch give 62.6 from +8.
 */
export const layoutBarSlots = (
  pitch: number,
  seriesCount: number,
  options: BarSlotOptions = {},
): BarSlot[] => {
  const {
    columnPadding = COLUMN_PADDING,
    barCap = GROUPED_BAR_CAP,
    insetFloor = 2,
    isAbutting = false,
  } = options;
  if (seriesCount <= 0 || pitch <= 0) return [];
  const slot = Math.max(pitch - 2 * columnPadding, 0) / seriesCount;
  const inset = isAbutting ? 0 : Math.max(insetFloor, slot / BAR_INSET_DIVISOR);
  const width = slot - 2 * inset;
  if (width > barCap) {
    const start = (pitch - barCap * seriesCount) / 2;
    return Array.from({ length: seriesCount }, (_, index) => ({
      x: start + index * barCap,
      width: barCap,
    }));
  }
  const barWidth = Math.max(width, BAR_MIN_WIDTH);
  // The group starts at the padding, unless 3px bars make it wider than the column's inner width.
  const step = barWidth + 2 * inset;
  const start = (pitch - step * seriesCount) / 2;
  return Array.from({ length: seriesCount }, (_, index) => ({
    x: start + index * step + inset,
    width: barWidth,
  }));
};

const BAR_RADIUS = 2;
/** TradingView's least bar height (`height: max(h, 1px)`). */
const BAR_MIN_HEIGHT = 1;

/** Two decimals: enough for a crisp edge, short enough to keep the SVG small. */
export const roundCoordinate = (value: number) => Math.round(value * 100) / 100;

/**
 * A box edge on the nearest device pixel row, half up, as Chromium paints TradingView's bar boxes:
 * 104.75 gives 105 at a pixel ratio of 1 and of 2; 70.641 gives 71 at 1, 70.5 at 2.
 */
export const snapToDevicePixel = (value: number, pixelRatio: number) =>
  Math.round(value * pixelRatio) / pixelRatio;

export interface BarPathOptions {
  /** Corner radius of the end away from the base; default 2, 0 draws a square bar (waterfalls). */
  radius?: number;
  /** Zero is the top rule (an all-negative axis): an exact 0 hangs under it instead of rising. */
  isZeroAtTop?: boolean;
  /** Height added over the bar's upper end after the 1px floor: a waterfall bar's 1px padding. */
  topPadding?: number;
  /**
   * The device pixel ratio every edge snaps to (`snapToDevicePixel`), as Chromium snaps
   * TradingView's CSS bar boxes; omitted, the edges stay exact (the native charts).
   */
  pixelRatio?: number;
}

export interface BarEnds {
  /** The square end's row, on zero unless a drop under 1px lifts it. */
  start: number;
  /** The rounded end's row. */
  stop: number;
  isPositive: boolean;
}

/**
 * A bar's two end rows before any snapping, as TradingView's DetailsChart bar box: it starts on
 * the value zero row (`valueToY(frame, scale, 0)`) and is at least 1px tall
 * (`height: max(h, 1px)`), so a 0 or a value under a pixel still draws:
 * - above zero, or an exact 0, it rises from zero; an exact 0 on a top zero rule hangs under it;
 * - below zero it hangs from zero; a drop under 1px keeps its lower edge on the value and rises
 *   1px across the zero row, its rounded end down.
 * `topPadding` then adds over the upper end (a waterfall bar's 1px padding).
 */
export const readBarEnds = (
  zeroY: number,
  valueY: number,
  options: Pick<BarPathOptions, 'isZeroAtTop' | 'topPadding'> = {},
): BarEnds => {
  const { isZeroAtTop = false, topPadding = 0 } = options;
  const isPositive = valueY < zeroY || (valueY === zeroY && !isZeroAtTop);
  let start = zeroY;
  let stop = valueY;
  if (Math.abs(valueY - zeroY) < BAR_MIN_HEIGHT) {
    if (isPositive) stop = zeroY - BAR_MIN_HEIGHT;
    else if (valueY > zeroY) start = valueY - BAR_MIN_HEIGHT;
    else stop = zeroY + BAR_MIN_HEIGHT;
  }
  // The upper end is the value's above zero and the zero row's below it.
  if (isPositive) stop -= topPadding;
  else start -= topPadding;
  return { start, stop, isPositive };
};

export interface BarBox {
  left: number;
  right: number;
  /** The square end's row (`BarEnds.start`). */
  start: number;
  /** The rounded end's row (`BarEnds.stop`). */
  stop: number;
  /** The rounded end's radius, as a CSS radius clamps it to the box; 0 draws a square bar. */
  radius: number;
  isPositive: boolean;
}

/**
 * A bar's box from the zero row to its value (`readBarEnds`), 2px rounded on the end away from
 * zero, as TradingView's DetailsChart bar. A waterfall step passes its running total as the zero
 * row, with no radius. With a pixel ratio the edges then snap to device pixels and the radius
 * follows the snapped box, as a CSS radius clamps: 70.641 to 104.75 at a ratio of 1 fills rows 71
 * to 104.
 */
export const readBarBox = (
  x: number,
  width: number,
  zeroY: number,
  valueY: number,
  options: BarPathOptions = {},
): BarBox => {
  const { radius: cornerRadius = BAR_RADIUS, pixelRatio } = options;
  const ends = readBarEnds(zeroY, valueY, options);
  const snap = (value: number) =>
    pixelRatio === undefined ? value : snapToDevicePixel(value, pixelRatio);
  const left = snap(x);
  const right = snap(x + width);
  const start = snap(ends.start);
  const stop = snap(ends.stop);
  const radius = Math.min(cornerRadius, Math.abs(stop - start), (right - left) / 2);
  return { left, right, start, stop, radius, isPositive: ends.isPositive };
};

/** `readBarBox` as an SVG path, the rounded corners as quadratic curves (the native charts). */
export const buildBarPath = (
  x: number,
  width: number,
  zeroY: number,
  valueY: number,
  options: BarPathOptions = {},
): string => {
  const box = readBarBox(x, width, zeroY, valueY, options);
  const { left: leftEdge, right: rightEdge, start, stop, radius, isPositive } = box;
  const left = roundCoordinate(leftEdge);
  const right = roundCoordinate(rightEdge);
  const end = roundCoordinate(stop);
  const bottom = roundCoordinate(start);
  if (radius <= 0) return `M${left} ${bottom}V${end}H${right}V${bottom}Z`;
  const inner = roundCoordinate(isPositive ? stop + radius : stop - radius);
  const leftCorner = roundCoordinate(leftEdge + radius);
  const rightCorner = roundCoordinate(rightEdge - radius);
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
  let run: ChartPoint[] = [];
  const runs = [run];
  for (const point of points) {
    if (point) run.push(point);
    else if (run.length > 0) {
      run = [];
      runs.push(run);
    }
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

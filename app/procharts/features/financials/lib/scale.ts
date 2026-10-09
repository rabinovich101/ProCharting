/**
 * Geometry of the large grouped bar chart above the statement table
 * (design/gallery/components/financials-statements.html, financials-charts.html § shared geometry):
 * the value axis (five rules, zero always on one), the bar slots inside a period column and the
 * bar outlines.
 * Pure functions, so the specimens' numbers are unit-tested.
 */
import { formatCompactFigure } from '@/lib/financial-number-format';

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

/** A rule label: "600.00 M", "0.00", "−200.00 M". */
export const formatScaleTick = (value: number): string =>
  formatCompactFigure(value, { fixedSmallFigures: true });

/** Padding inside a period column on each side of its bar group. */
export const COLUMN_PADDING = 24;
/** Grouped bars wider than this stop growing, abut and centre as a group. */
export const GROUPED_BAR_CAP = 80;

export interface BarSlot {
  /** Left edge, from the column's left edge. */
  x: number;
  width: number;
}

/**
 * The bars of one period column. The inner width (pitch − 2 × 24) splits into one slot per series
 * and each bar is its slot less max(2, slot / 24) a side. With TradingView's plot widths this is
 * the gallery to the hundredth: 5 series in a 190.99 pitch give 24.60 bars 4 apart from +26;
 * 3 series give 43.66 bars from +26; 2 series in a 192 pitch give 66 bars centred in 72 slots
 * (+27, +99). Past 80 the bars abut and the group centres in the column.
 */
export const layoutBarSlots = (pitch: number, seriesCount: number): BarSlot[] => {
  if (seriesCount <= 0 || pitch <= 0) return [];
  const slot = Math.max(pitch - 2 * COLUMN_PADDING, 0) / seriesCount;
  const inset = Math.max(2, slot / 24);
  const width = slot - 2 * inset;
  if (width > GROUPED_BAR_CAP) {
    const start = (pitch - GROUPED_BAR_CAP * seriesCount) / 2;
    return Array.from({ length: seriesCount }, (_, index) => ({
      x: start + index * GROUPED_BAR_CAP,
      width: GROUPED_BAR_CAP,
    }));
  }
  return Array.from({ length: seriesCount }, (_, index) => ({
    x: COLUMN_PADDING + index * slot + inset,
    width: Math.max(width, 1),
  }));
};

const BAR_RADIUS = 2;

/** Two decimals: enough for a crisp edge, short enough to keep the SVG small. */
export const roundCoordinate = (value: number) => Math.round(value * 100) / 100;

/**
 * A bar from the zero rule to its value, 2px rounded on the end away from zero. Bars stop half a
 * pixel short of the 1px zero rule on either side; a bar that would be no taller than that gap is
 * not drawn.
 */
export const buildBarPath = (
  x: number,
  width: number,
  zeroY: number,
  valueY: number,
): string | null => {
  const isPositive = valueY < zeroY;
  const base = isPositive ? zeroY - 0.5 : zeroY + 0.5;
  const height = isPositive ? base - valueY : valueY - base;
  if (height <= 0) return null;
  const radius = Math.min(BAR_RADIUS, height, width / 2);
  const left = roundCoordinate(x);
  const right = roundCoordinate(x + width);
  const end = roundCoordinate(valueY);
  const bottom = roundCoordinate(base);
  const inner = roundCoordinate(isPositive ? valueY + radius : valueY - radius);
  const leftCorner = roundCoordinate(x + radius);
  const rightCorner = roundCoordinate(x + width - radius);
  return (
    `M${left} ${bottom}V${inner}Q${left} ${end} ${leftCorner} ${end}` +
    `H${rightCorner}Q${right} ${end} ${right} ${inner}V${bottom}Z`
  );
};

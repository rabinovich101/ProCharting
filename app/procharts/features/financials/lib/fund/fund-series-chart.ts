/**
 * The fund Profile's AUM and Fund Flows charts (design/gallery/components/financials-profile.html
 * § Assets under management, Fund Flows): TradingView's lightweight-charts grammar, measured on
 * its signed-out Profile on 2026-10-17. Pure, so the specimens' numbers are unit-tested.
 *
 * - One point per weekday (FactSet's daily series keep holidays), spaced `plot width / count`.
 *   AUM points sit on slot centres; a flow bar fills its slot less a 1px gap, both edges floored.
 * - The value axis maps the range's lowest and highest value 1% inside the plot's bottom and top.
 *   Its labels step by {1, 2, 2.5, 4, 5} × 10^k, the smallest step that keeps them 30px apart.
 * - Time labels are chosen by weight (year, then month, then day), each at least 80px from every
 *   label already placed. A label of a higher weight than the lowest one shown is bold.
 */
import { formatCompactCount } from '../../../../lib/financial-number-format.ts';

import type { TradingViewFundDailySeries } from '../../../../../../packages/scanner-core/src/financials/document.ts';

export type FundAumRange = '1M' | '3M' | '1Y' | '5Y' | 'ALL';
export type FundFlowsRange = '1M' | '3M' | '6M' | 'YTD' | '1Y';
export type FundSeriesRange = FundAumRange | FundFlowsRange;

/** The AUM chart's range buttons, TradingView's order; 5Y and ALL are its Pro ranges. */
export const FUND_AUM_RANGES: readonly FundAumRange[] = ['1M', '3M', '1Y', '5Y', 'ALL'];
export const FUND_FLOWS_RANGES: readonly FundFlowsRange[] = ['1M', '3M', '6M', 'YTD', '1Y'];
/** Both charts open on one month, as TradingView's do. */
export const DEFAULT_FUND_SERIES_RANGE = '1M';

const MONTHS_BACK: Readonly<Record<Exclude<FundSeriesRange, 'YTD' | 'ALL'>, number>> = {
  '1M': 1,
  '3M': 3,
  '6M': 6,
  '1Y': 12,
  '5Y': 60,
};

const DAY_MS = 86_400_000;

/** One session of a daily series: the UTC day number (days since 1970-01-01) and its value. */
export interface FundSeriesPoint {
  day: number;
  value: number;
}

/** The UTC day number of a calendar date. */
export const toDayNumber = (year: number, monthIndex: number, day: number): number =>
  Date.UTC(year, monthIndex, day) / DAY_MS;

const toUtcDate = (day: number): Date => new Date(day * DAY_MS);

/**
 * The first day a range shows when its last point is `lastDay`: the same calendar date N months
 * back (clamped to that month's length), 1 January for YTD, `null` for ALL. TradingView's 1M on
 * Oct 16 starts at Sep 16, inclusive.
 */
export const findRangeStartDay = (range: FundSeriesRange, lastDay: number): number | null => {
  if (range === 'ALL') return null;
  const last = toUtcDate(lastDay);
  const year = last.getUTCFullYear();
  if (range === 'YTD') return toDayNumber(year, 0, 1);
  const monthIndex = last.getUTCMonth() - MONTHS_BACK[range];
  const monthLength = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return toDayNumber(year, monthIndex, Math.min(last.getUTCDate(), monthLength));
};

/** The points a range draws, oldest first; every point for ALL or a range longer than the series. */
export const selectRangePoints = (
  points: readonly FundSeriesPoint[],
  range: FundSeriesRange,
): FundSeriesPoint[] => {
  const last = points.at(-1);
  if (!last) return [];
  const start = findRangeStartDay(range, last.day);
  return start === null ? [...points] : points.filter((point) => point.day >= start);
};

/** A daily series as points; a day the values do not reach has no point. */
export const toFundSeriesPoints = (series: TradingViewFundDailySeries): FundSeriesPoint[] =>
  series.days.flatMap((day, index) => {
    const value = series.values[index];
    return value === undefined ? [] : [{ day, value }];
  });

/** A range whose first day precedes the series has no history for its span; ALL always has. */
export const isFundRangeAvailable = (
  points: readonly FundSeriesPoint[],
  range: FundSeriesRange,
): boolean => {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return false;
  const start = findRangeStartDay(range, last.day);
  return start === null || start >= first.day;
};

export interface FundRangeWindow {
  /** The points the range draws, oldest first. */
  points: FundSeriesPoint[];
  /** The session before the range's first point, `null` when the range starts the series. */
  previousDay: number | null;
}

/** A range's points and the session before them, which labels a month the range opens on. */
export const selectFundRangeWindow = (
  allPoints: readonly FundSeriesPoint[],
  range: FundSeriesRange,
): FundRangeWindow => {
  const points = selectRangePoints(allPoints, range);
  const previous = allPoints[allPoints.length - points.length - 1];
  return { points, previousDay: previous === undefined ? null : previous.day };
};

// ---------------------------------------------------------------------------------------------
// Value axis
// ---------------------------------------------------------------------------------------------

/** Labels of the value axis are at least this far apart (2.5 × the 12px label size). */
export const FUND_PRICE_TICK_SPACING = 30;
/** The range's extremes sit this share of the plot height inside its top and bottom. */
const SCALE_MARGIN = 0.01;
/** lightweight-charts' three tick-span ladders, merged: 10, 5, 4, 2.5, 2, 1, 0.5, … */
const TICK_SPAN_FACTORS = [5, 4, 2.5, 2, 1] as const;

export interface FundValueScale {
  /** The value at the plot's top and bottom edges (the extremes plus the 1% margins). */
  top: number;
  bottom: number;
  /** Plot height in px. */
  height: number;
}

/**
 * The value axis of a range: its lowest and highest value 1% inside the plot. A flat range
 * (one value) is centred, one unit either side. Flow bars stand on zero, so their range takes
 * zero in.
 */
export const buildFundValueScale = (
  values: readonly number[],
  height: number,
  options: { includeZero?: boolean } = {},
): FundValueScale | null => {
  const finite = values.filter((value) => Number.isFinite(value));
  if (options.includeZero) finite.push(0);
  if (finite.length === 0 || height <= 0) return null;
  let low = Math.min(...finite);
  let high = Math.max(...finite);
  if (low === high) {
    const pad = Math.abs(low) > 0 ? Math.abs(low) * 0.01 : 1;
    low -= pad;
    high += pad;
  }
  // The margins are a share of the plot, so the value span grows by 2 × 1% / 98%.
  const pad = ((high - low) * SCALE_MARGIN) / (1 - 2 * SCALE_MARGIN);
  return { top: high + pad, bottom: low - pad, height };
};

/** A value's y from the plot's top edge. */
export const fundValueToY = (scale: FundValueScale, value: number): number =>
  ((scale.top - value) / (scale.top - scale.bottom)) * scale.height;

export interface FundValueTick {
  value: number;
  /** From the plot's top edge. */
  y: number;
  /** "810 B", "777.5 B", "1.2 B", "−4 B", "0". */
  label: string;
}

/** The smallest tick span on the ladder that keeps two labels `minSpacing` px apart. */
export const findFundTickSpan = (
  scale: FundValueScale,
  minSpacing = FUND_PRICE_TICK_SPACING,
): number => {
  const pxPerUnit = scale.height / (scale.top - scale.bottom);
  const minSpan = minSpacing / pxPerUnit;
  let exponent = Math.floor(Math.log10(minSpan));
  for (;;) {
    for (const factor of [...TICK_SPAN_FACTORS].reverse()) {
      const span = factor * 10 ** exponent;
      if (span >= minSpan * (1 - 1e-9)) return span;
    }
    exponent += 1;
  }
};

/**
 * The axis labels of a range, top first: every multiple of the span inside the plot, printed as
 * a compact figure with its trailing zeros dropped, as TradingView prints them.
 */
export const buildFundValueTicks = (
  scale: FundValueScale,
  minSpacing = FUND_PRICE_TICK_SPACING,
): FundValueTick[] => {
  const span = findFundTickSpan(scale, minSpacing);
  const ticks: FundValueTick[] = [];
  for (let index = Math.floor(scale.top / span); index * span >= scale.bottom; index -= 1) {
    // Rounded to the span's precision, so 0.1 + 0.2 never prints as 0.30000000000000004.
    const value = Number((index * span).toPrecision(12));
    ticks.push({ value, y: fundValueToY(scale, value), label: formatCompactCount(value) });
  }
  return ticks;
};

/**
 * The last-value badge, the hover tooltip and the chart's name: a compact figure to two decimals
 * with its trailing zeros dropped, as TradingView's lightweight chart prints them ("166.5 B",
 * "802 B", "−8.2 B", "0"; BND and SPY, both charts, re-measured 2026-11-08).
 */
export const formatFundSeriesValue = (value: number): string => formatCompactCount(value);

// ---------------------------------------------------------------------------------------------
// Time axis
// ---------------------------------------------------------------------------------------------

/** Two time labels are at least this far apart (lightweight-charts: (12 + 4) × 5). */
export const FUND_TIME_TICK_SPACING = 80;

const MONTH_ABBREVIATIONS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** 3: the first point of a calendar year; 2: of a month; 1: any other day. */
type TickWeight = 1 | 2 | 3;

const readTickWeight = (day: number, previousDay: number | null): TickWeight => {
  if (previousDay === null) return 1;
  const date = toUtcDate(day);
  const previous = toUtcDate(previousDay);
  if (date.getUTCFullYear() !== previous.getUTCFullYear()) return 3;
  if (date.getUTCMonth() !== previous.getUTCMonth()) return 2;
  return 1;
};

const formatTickLabel = (day: number, weight: TickWeight): string => {
  const date = toUtcDate(day);
  if (weight === 3) return String(date.getUTCFullYear());
  if (weight === 2) return MONTH_ABBREVIATIONS[date.getUTCMonth()] ?? '';
  return String(date.getUTCDate());
};

export interface FundTimeTick {
  /** Index of the point the label sits under. */
  index: number;
  /** "2026", "Oct", "16". */
  label: string;
  /** A year among months, a month among days. */
  isBoundary: boolean;
}

/**
 * The time labels of a range, in index order. `previousDay` is the session before the range's
 * first point (from the whole series), so a range that opens on the 1st of a month labels the
 * month; `null` when the range starts the series.
 */
export const buildFundTimeTicks = (
  days: readonly number[],
  slotWidth: number,
  previousDay: number | null,
  minSpacing = FUND_TIME_TICK_SPACING,
): FundTimeTick[] => {
  if (days.length === 0 || slotWidth <= 0) return [];
  let previous = previousDay;
  const candidates = days.map((day, index) => {
    const weight = readTickWeight(day, previous);
    previous = day;
    return { index, day, weight };
  });
  const minIndexGap = minSpacing / slotWidth;
  const placed: typeof candidates = [];
  for (const weight of [3, 2, 1] as const) {
    candidates.forEach((candidate) => {
      if (candidate.weight !== weight) return;
      if (placed.every((other) => Math.abs(other.index - candidate.index) >= minIndexGap - 1e-9)) {
        placed.push(candidate);
      }
    });
  }
  placed.sort((left, right) => left.index - right.index);
  const lowest = Math.min(...placed.map((tick) => tick.weight));
  return placed.map(({ index, day, weight }) => ({
    index,
    label: formatTickLabel(day, weight),
    isBoundary: weight > lowest,
  }));
};

// ---------------------------------------------------------------------------------------------
// Marks
// ---------------------------------------------------------------------------------------------

/** A range's slot width: the plot divided among its points. */
export const resolveFundSlotWidth = (plotWidth: number, count: number): number =>
  count > 0 ? plotWidth / count : 0;

/** An AUM point's x from the plot's left edge: the centre of its slot. */
export const resolveFundPointX = (index: number, slotWidth: number): number =>
  slotWidth * (index + 0.5);

export interface FundBarSpan {
  /** From the plot's left edge, whole px. */
  x: number;
  width: number;
}

/**
 * A flow bar: its slot less a 1px gap on the right, both edges floored in the plot's own
 * coordinates (`plotLeft` is where the plot starts in the SVG). A slot under 2px still draws 1px.
 */
export const resolveFundBarSpan = (
  index: number,
  slotWidth: number,
  plotLeft: number,
): FundBarSpan => {
  const left = Math.floor(plotLeft + index * slotWidth);
  const right = Math.floor(plotLeft + (index + 1) * slotWidth);
  return { x: left - plotLeft, width: Math.max(1, right - left - 1) };
};

/** The hovered point under a pointer x (from the plot's left edge), clamped to the range. */
export const findFundPointIndex = (x: number, slotWidth: number, count: number): number =>
  count === 0 ? -1 : Math.min(count - 1, Math.max(0, Math.floor(x / slotWidth)));

/** Whether a range closes at or above where it opened: TradingView's green, else its red. */
export const isFundRangeRising = (points: readonly FundSeriesPoint[]): boolean =>
  (points.at(-1)?.value ?? 0) >= (points[0]?.value ?? 0);

/** The tooltip's date, TradingView's "06 Oct '26". */
export const formatFundSeriesDate = (day: number): string => {
  const date = toUtcDate(day);
  const dayOfMonth = String(date.getUTCDate()).padStart(2, '0');
  const year = String(date.getUTCFullYear() % 100).padStart(2, '0');
  return `${dayOfMonth} ${MONTH_ABBREVIATIONS[date.getUTCMonth()]} '${year}`;
};

// ---------------------------------------------------------------------------------------------
// Chart box and names
// ---------------------------------------------------------------------------------------------

/** The plot over its 28px time row (financials-profile.html § AUM, Fund Flows). */
export const FUND_SERIES_PLOT_HEIGHT = 240;
export const FUND_SERIES_TIME_ROW_HEIGHT = 28;
/**
 * A value-axis label's text starts this far into the axis column, as TradingView's lightweight
 * chart draws it (its 5px tick and 5px padding). The native chart still sizes its axis as the
 * widest label plus this a side (G5d); the web uses `resolveFundAxisWidth`.
 */
export const FUND_SERIES_AXIS_PADDING = 10;
/** Native's last-value badge: 16 tall, centred on the last value's row (G5d moves it to 17). */
export const FUND_SERIES_BADGE_HALF_HEIGHT = 8;
/** The web's last-value badge: 12px text 2.5px from its top and bottom, as TradingView's. */
export const FUND_SERIES_BADGE_HEIGHT = 17;
/** The radius of the badge's two outer corners; the plot side is square. */
export const FUND_SERIES_BADGE_RADIUS = 2;
/**
 * What TradingView's lightweight chart adds to the widest label for the value axis: its 1px
 * border, 5px tick, 5px inner and 5px outer padding and 5px more.
 */
const FUND_AXIS_LABEL_ALLOWANCE = 21;

/**
 * The value axis width as TradingView's lightweight chart sizes it: the widest of the first tick
 * label, the last tick label and the last-value badge's text, plus 21, rounded up to a whole px
 * and then to an even one. SPY's AUM "775.44 B" (50.93) gives 72, its Fund Flows "−4 B" (24.69)
 * 46 (re-measured 2026-11-08).
 */
export const resolveFundAxisWidth = (widestLabel: number): number => {
  const width = Math.ceil(widestLabel + FUND_AXIS_LABEL_ALLOWANCE);
  return width + (width % 2);
};

/**
 * The chart's width (plot and value axis) in its box, as TradingView's lightweight chart sizes
 * itself: the box floored to a whole px and then down to an even one, so an odd box leaves its
 * last px empty (re-measured 2026-11-08, SPY: 710 in 711 at a 751 area, 712 in 712 at 752, 410
 * in 411 and, at a ratio of 2, 910 in 911).
 */
export const resolveFundChartWidth = (boxWidth: number): number => {
  const width = Math.floor(boxWidth);
  return width - (width % 2);
};

export interface FundBadgeBox {
  /** From the plot's top edge, CSS px. */
  top: number;
  height: number;
  /** The text's line box from the badge's top. */
  lineHeight: number;
}

/**
 * The last-value badge's box, as lightweight-charts snaps its price label to device pixels: the
 * 17px height in device px, kept to the parity of its 1-device-px tick, with its top half of that
 * above the value's device row. A ratio of 1 gives round(y) − 8 to round(y) + 9, a ratio of 2
 * round(2y) / 2 − 8.5 to + 8.5 (TradingView's SPY, 2026-11-08: rows 55–71 and 109–142 at 1Y).
 * Its canvas text inks the figures' rows 4–12 of the box at a ratio of 1 and 4–12.5 at 2; a line
 * box of the box's height inks 4–12 at 1 and 4.5–13 at 2 (macOS Chrome), so at 2 the line box is
 * half a px shorter.
 */
export const resolveFundBadgeBox = (valueY: number, pixelRatio: number): FundBadgeBox => {
  const tickRows = Math.max(1, Math.floor(pixelRatio));
  let rows = Math.round(FUND_SERIES_BADGE_HEIGHT * pixelRatio);
  if (rows % 2 !== tickRows % 2) rows += 1;
  const middle = Math.round(valueY * pixelRatio) - Math.floor(0.5 * pixelRatio);
  const top = Math.floor(middle + tickRows / 2 - rows / 2);
  const height = rows / pixelRatio;
  return { top: top / pixelRatio, height, lineHeight: pixelRatio >= 2 ? height - 0.5 : height };
};

// Built on first use: most pages never draw a fund chart.
let newYorkClock: Intl.DateTimeFormat | null = null;

/**
 * Whether TradingView's AUM symbol (FUND:{EX};{SYM};AUM_D, session 0930-1600 in New York) is open
 * at `time`: Monday to Friday, 09:30 to 16:00 New York time, with no holiday list. Its chart draws
 * the last-point disc only when the symbol resolves inside that session.
 */
export const isFundAumSessionOpen = (time: number): boolean => {
  newYorkClock ??= new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hourCycle: 'h23',
    hour: 'numeric',
    minute: 'numeric',
  });
  const parts = Object.fromEntries(
    newYorkClock.formatToParts(time).map((part) => [part.type, part.value]),
  );
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return false;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
};

/**
 * The badge's width: its text rounded up to a whole px, 10 before it (TradingView's 1px border,
 * 5px tick and 5px padding) and 6 after it ("775.44 B": 67).
 */
export const resolveFundBadgeWidth = (textWidth: number): number => Math.ceil(textWidth) + 16;

/**
 * The badge's fill as an SVG path: square at the plot, its two outer corners 2px arcs. TradingView
 * fills `roundRect(x, y, w, h, [0, 2, 2, 0])` on its axis canvas; a path anti-aliases its corners
 * as that canvas does in GPU-raster Chrome (corner coverage 64 and 191 at a ratio of 1), where a
 * CSS border-radius draws 96 and 249 (re-measured 2026-11-08, SPY at 1916).
 */
export const buildFundBadgePath = (width: number, height: number): string => {
  const radius = FUND_SERIES_BADGE_RADIUS;
  return `M0 0H${width - radius}A${radius} ${radius} 0 0 1 ${width} ${radius}V${height - radius}A${radius} ${radius} 0 0 1 ${width - radius} ${height}H0Z`;
};

/** The AUM chart's last-point disc in the session: 1.5 × the 2px line, as TradingView's. */
export const FUND_SERIES_LAST_POINT_RADIUS = 3;
/** The hovered AUM point's dot. */
export const FUND_SERIES_DOT_RADIUS = 4.5;
/** The tooltip sits this far from the pointer, on its right unless that crosses the chart edge. */
export const FUND_SERIES_TIP_GAP = 12;

/** The range as the accessible name reads it. */
export const FUND_SERIES_RANGE_PHRASES: Readonly<Record<FundSeriesRange, string>> = {
  '1M': 'last month',
  '3M': 'last 3 months',
  '6M': 'last 6 months',
  YTD: 'year to date',
  '1Y': 'last year',
  '5Y': 'last 5 years',
  ALL: 'all history',
};

export type FundSeriesKind = 'aum' | 'flows';

interface FundSeriesChartNameInput {
  kind: FundSeriesKind;
  title: string;
  range: FundSeriesRange;
  /** The range's points. */
  points: readonly FundSeriesPoint[];
}

/**
 * The chart's accessible name: SPY's "Assets under management (AUM), last month, 778.09 B to
 * 823.4 B", "Daily fund flows, last month, inflows up and outflows down"; the title alone with no
 * points.
 */
export const describeFundSeriesChart = ({
  kind,
  title,
  range,
  points,
}: FundSeriesChartNameInput): string => {
  if (points.length === 0) return title;
  if (kind === 'flows') {
    return `Daily fund flows, ${FUND_SERIES_RANGE_PHRASES[range]}, inflows up and outflows down`;
  }
  const values = points.map((point) => point.value);
  return `${title}, ${FUND_SERIES_RANGE_PHRASES[range]}, ${formatFundSeriesValue(
    Math.min(...values),
  )} to ${formatFundSeriesValue(Math.max(...values))}`;
};

/** A value-axis label this close to the last-value badge's centre is under the 16px badge. */
export const FUND_BADGE_LABEL_CLEARANCE = 16;

/**
 * Whether the native chart's 16px last-value badge covers a value-axis label (both 16px lines
 * overlap); the native chart then leaves the label out. TradingView's lightweight chart draws
 * every label and paints the badge over it, so a label's ink outside the badge stays visible
 * (SPY 3M, 2026-10-26: "810 B" inks the 6 rows under the badge). The web paints over too; native
 * keeps this until G5d.
 */
export const isFundTickUnderBadge = (tickY: number, badgeCentreY: number): boolean =>
  Math.abs(tickY - badgeCentreY) < FUND_BADGE_LABEL_CLEARANCE;

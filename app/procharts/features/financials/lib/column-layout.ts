/**
 * TradingView's DetailsChart columns as Chromium lays them out: in layout units (a 64th of a
 * device pixel), with its flex algorithm's rounding, so every bar and connector edge lands on the
 * same unit as TradingView's DOM boxes and snaps to the same device pixel. Pure.
 */
import { WATERFALL_SLOT } from './chart-marks.ts';
import type { ChartWindow } from './page-window.ts';
import { GROUPED_BAR_CAP, snapToDevicePixel, type BarSlot } from './scale.ts';
import { resolveBarSlotOptions } from './stacked-bars.ts';

/** Layout units in a CSS px: 64 a device pixel, so 64 at a pixel ratio of 1 and 128 at 2. */
export const readLayoutUnits = (pixelRatio: number): number => 64 * pixelRatio;

/** Float noise allowed over a whole unit before a width rounds up past it. */
const UNIT_EPSILON = 1e-4;

/**
 * A max-content box's width as Chromium sizes it, rounded up to a layout unit: TradingView's y
 * label column around its widest label ("-76%" 32.828125 at a pixel ratio of 1, "-200.00 M"
 * 60.1796875 at 2; both labels print a U+2212 minus).
 */
export const ceilToLayoutUnit = (width: number, pixelRatio: number): number => {
  const units = readLayoutUnits(pixelRatio);
  return Math.ceil(width * units - UNIT_EPSILON) / units;
};

interface FlexItem {
  /** Flex base size (the content box), in layout units. */
  base: number;
  /** Padding around the content box, in layout units. */
  outer: number;
  min: number;
  max: number;
  grow: number;
  shrink: number;
}

/** std::round: half away from zero. */
const roundHalfAway = (value: number) => Math.sign(value) * Math.floor(Math.abs(value) + 0.5);

/**
 * Chromium's flex line (line_flexer.cc), in integer layout units: from the last unfrozen item to
 * the first, each takes its share of the free space still left (rounded half away from zero), so
 * the first takes the remainder and the line fills exactly; an item its min or max clamps
 * freezes, and the rest flex again. Returns each item's content size.
 */
const flexLine = (available: number, items: readonly FlexItem[]): number[] => {
  const hypothetical = items.map((item) => Math.min(Math.max(item.base, item.min), item.max));
  const isGrowing =
    hypothetical.reduce((sum, size, index) => sum + size + items[index].outer, 0) < available;
  const sizes = [...hypothetical];
  const isFrozen = items.map((item, index) => {
    if ((isGrowing ? item.grow : item.shrink) === 0) return true;
    return isGrowing ? item.base > hypothetical[index] : item.base < hypothetical[index];
  });
  for (;;) {
    let freeSpace = available;
    let totalWeight = 0;
    const fractions = items.map((item, index) => {
      if (isFrozen[index]) {
        freeSpace -= sizes[index] + item.outer;
        return 0;
      }
      sizes[index] = hypothetical[index];
      freeSpace -= item.base + item.outer;
      // Growth shares by flex-grow; shrinking by flex-shrink × base size.
      const weight = isGrowing ? item.grow : item.shrink * item.base;
      totalWeight += weight;
      return totalWeight > 0 ? weight / totalWeight : Number.NaN;
    });
    if (isGrowing ? freeSpace <= 0 : freeSpace >= 0) return sizes;
    let totalViolation = 0;
    const violations = items.map(() => 0);
    for (let index = items.length - 1; index >= 0; index -= 1) {
      if (isFrozen[index]) continue;
      const fraction = fractions[index];
      const extra =
        fraction === 1
          ? freeSpace
          : Number.isNaN(fraction)
            ? 0
            : roundHalfAway(freeSpace * fraction);
      freeSpace -= extra;
      const size = items[index].base + extra;
      sizes[index] = Math.min(Math.max(size, items[index].min), items[index].max);
      violations[index] = sizes[index] - size;
      totalViolation += violations[index];
    }
    if (totalViolation === 0) return sizes;
    // Freeze the items clamped the way the total leans, and flex the rest again.
    violations.forEach((violation, index) => {
      if (Math.sign(violation) === Math.sign(totalViolation)) isFrozen[index] = true;
    });
  }
};

/**
 * How TradingView sizes a chart's columns: `share`, each 1/n of the plot and the remainder spread
 * (Statements, Statistics, Earnings and the Dividends tab; a paged chart lays seven equal columns
 * of its strip, `layoutPageColumns`); `content`, grown or shrunk from their bars' widths (the
 * Overview cards, the waterfalls, the fund Dividends chart).
 */
export type ColumnSizing = 'share' | 'content';

export interface BarColumnOptions {
  sizing: ColumnSizing;
  /** Padding on each side of the bars (half the column gap). */
  columnPadding: number;
  /** A bar's width before it shrinks: 80, 40 on a waterfall. */
  barWidth: number;
  /** A spacer's width on each side of a bar before it shrinks: 4, none where bars abut. */
  spacerWidth: number;
  /** The least spacer: 2 at a column gap of 32 or 48, 1 at 24, none at 16. */
  spacerFloor: number;
  pixelRatio: number;
}

export interface BarColumn {
  /** From the plot's left edge. */
  left: number;
  width: number;
  /**
   * The centre of the column's content box, as Chromium places an absolutely positioned child's
   * static position: a waterfall connector starts there.
   */
  center: number;
  /** Each series' bar, from the plot's left edge. */
  bars: BarSlot[];
}

/** TradingView's least bar width (`min-width: 3px`). */
const BAR_MIN_WIDTH = 3;
const UNBOUNDED = Number.MAX_SAFE_INTEGER;

/**
 * The columns of a DetailsChart plot and each column's bars, as Chromium lays TradingView's out:
 * `columnCount` flex columns across the plot, each a flex row of spacer, bar, spacer per series
 * that shrinks by width (a spacer to its floor, a bar to 3px) or, when it fits, centres. Every
 * edge is a whole layout unit: AAOI's Performance card on a 785.984375 plot has 157.203125 and
 * 157.1875 columns and 56.921875 and 56.90625 bars, as TradingView's.
 */
export const layoutBarColumns = (
  plotWidth: number,
  columnCount: number,
  seriesCount: number,
  options: BarColumnOptions,
): BarColumn[] => {
  if (columnCount <= 0 || plotWidth <= 0) return [];
  const units = readLayoutUnits(options.pixelRatio);
  const toUnits = (px: number) => Math.round(px * units);
  const available = toUnits(plotWidth);
  const padding = toUnits(options.columnPadding);
  const spacer = toUnits(options.spacerWidth);
  const spacerItem: FlexItem = {
    base: spacer,
    outer: 0,
    min: Math.min(toUnits(options.spacerFloor), spacer),
    max: UNBOUNDED,
    grow: 0,
    shrink: 1,
  };
  const barItem: FlexItem = {
    base: toUnits(options.barWidth),
    outer: 0,
    min: toUnits(BAR_MIN_WIDTH),
    max: UNBOUNDED,
    grow: 0,
    shrink: 1,
  };
  const kids = Array.from({ length: seriesCount }, () => [spacerItem, barItem, spacerItem]).flat();
  const contentBase =
    options.sizing === 'share'
      ? Math.floor(available / columnCount) - 2 * padding
      : kids.reduce((sum, kid) => sum + kid.base, 0);
  const contents = flexLine(
    available,
    Array.from({ length: columnCount }, () => ({
      base: contentBase,
      outer: 2 * padding,
      min: 0,
      max: UNBOUNDED,
      grow: 1,
      shrink: 1,
    })),
  );
  let left = 0;
  return contents.map((content) => {
    const sizes = flexLine(content, kids);
    const used = sizes.reduce((sum, size) => sum + size, 0);
    // justify-content: center, the offset a LayoutUnit halved (truncated).
    let x = left + padding + Math.trunc((content - used) / 2);
    const bars: BarSlot[] = [];
    sizes.forEach((size, index) => {
      if (index % 3 === 1) bars.push({ x: x / units, width: size / units });
      x += size;
    });
    const column: BarColumn = {
      left: left / units,
      width: (content + 2 * padding) / units,
      center: (left + padding + Math.trunc(content / 2)) / units,
      bars,
    };
    left += content + 2 * padding;
    return column;
  });
};

export interface PageColumns {
  /** The page's first column's left edge, from the plot's left edge. */
  left: number;
  /** Column width. */
  pitch: number;
  /** The page's columns end to end: the plot, or seven columns of a strip. */
  width: number;
}

/**
 * Where a large chart's page of columns sits on its plot. Seven or fewer columns divide the plot.
 * More are TradingView's filmstrip (`hasOverflow`): every column on one strip, each a seventh of
 * the plot floored to a layout unit, the strip scrolled by whole device pixels (the plot's left
 * edge sits on one): to its end on the newest page, the strip's snapped width less the plot's,
 * and back from there a page at a time by the scroller's `offsetWidth` (FilmstripWrapper's pager
 * adds `±offsetWidth` to `scrollLeft`), the plot rounded to a whole pixel, stopping at 0. AAOI's
 * ten Earnings years on a 1364.203125 plot: a 194.875 pitch, the strip 1948.75 wide scrolled
 * 1949 - 1364 = 585, so 2022 starts at -0.375; its earlier page scrolls 0. Fourteen quarters on
 * 1344.46875 scroll 1345, then 1345 - 1344 = 1; at a ratio of 2, 1344.5 then 0.5.
 */
export const layoutPageColumns = (
  plotWidth: number,
  columnCount: number,
  chartWindow: ChartWindow,
  pixelRatio: number,
): PageColumns => {
  const { pageWindow, slotCount, isPaged } = chartWindow;
  if (!isPaged) return { left: 0, pitch: plotWidth / slotCount, width: plotWidth };
  const units = readLayoutUnits(pixelRatio);
  const pitch = Math.floor(Math.round(plotWidth * units) / slotCount) / units;
  const snap = (value: number) => snapToDevicePixel(value, pixelRatio);
  const maxScroll = Math.max(snap(columnCount * pitch) - snap(plotWidth), 0);
  const scroll = Math.max(maxScroll - pageWindow.page * Math.round(plotWidth), 0);
  return { left: pageWindow.start * pitch - scroll, pitch, width: slotCount * pitch };
};

/** TradingView's spacer on each side of a bar (`--details-chart-column-bars-gap` 8, halved). */
const BAR_SPACER = 4;

/**
 * A grouped bar chart's columns at a column gap: TradingView's 80px bars between 4px spacers
 * (none where the bars abut, as Financial position's), the padding half the gap and the spacer
 * floor `resolveBarSlotOptions` gives.
 */
export const resolveBarColumnOptions = (
  columnGap: number,
  sizing: ColumnSizing,
  pixelRatio: number,
  isAbutting = false,
): BarColumnOptions => {
  const { columnPadding = 0, insetFloor = 0 } = resolveBarSlotOptions(columnGap);
  return {
    sizing,
    columnPadding,
    barWidth: GROUPED_BAR_CAP,
    spacerWidth: isAbutting ? 0 : BAR_SPACER,
    spacerFloor: isAbutting ? 0 : insetFloor,
    pixelRatio,
  };
};

/** A waterfall's columns: one 40px bar, no spacers, 3px padding a side (`WATERFALL_SLOT`). */
export const resolveWaterfallColumnOptions = (pixelRatio: number): BarColumnOptions => ({
  sizing: 'content',
  columnPadding: WATERFALL_SLOT.columnPadding ?? 0,
  barWidth: WATERFALL_SLOT.barCap ?? 0,
  spacerWidth: 0,
  spacerFloor: 0,
  pixelRatio,
});

/**
 * A waterfall connector's width: `calc(100% / count)` of the plot, as TradingView's `.line`
 * (Chromium resolves the percentage in single precision and truncates to a unit): 104.34375 on
 * AAOI's 834.8125 plot of 8 columns, 148.484375 on Capital structure's 445.5 of 3.
 */
export const readConnectorWidth = (
  plotWidth: number,
  columnCount: number,
  pixelRatio: number,
): number => {
  const units = readLayoutUnits(pixelRatio);
  const percent = Math.fround(100 / columnCount);
  return Math.floor((Math.round(plotWidth * units) * percent) / 100) / units;
};

/**
 * Chromium's SelectBestDashGap, in single precision: the gap nearest `gap` that lets a whole
 * number of dashes start and end the line.
 */
const selectBestDashGap = (length: number, dash: number, gap: number): number => {
  const f = Math.fround;
  const minDashes = Math.floor(f(f(length + gap) / f(dash + gap)));
  const maxDashes = minDashes + 1;
  const minGap = f(f(length - f(minDashes * dash)) / (minDashes - 1));
  const maxGap = f(f(length - f(maxDashes * dash)) / (maxDashes - 1));
  return maxGap <= 0 || Math.abs(minGap - gap) < Math.abs(maxGap - gap) ? minGap : maxGap;
};

export interface DashedBorderLine {
  x1: number;
  x2: number;
  /** The line's centre row. */
  y: number;
  /** "dash gap" in CSS px; null for a line too short for two dashes, which draws solid. */
  dashArray: string | null;
}

/**
 * A box's 1px dashed top border as Chromium paints it (box_border_painter.cc,
 * styled_stroke_data.cc): a line between the box's edges rounded to device pixels, on the middle
 * of the border's device row, its dashes 3 border widths long with the gap SelectBestDashGap fits
 * to the length, so it starts and ends on a dash; anti-aliased, the first dash at the left end.
 * A 79.34375 box from 854.671875 at a ratio of 1 runs 855 to 934 with 2.0667px gaps.
 */
export const layoutDashedBorder = (
  left: number,
  width: number,
  top: number,
  pixelRatio: number,
): DashedBorderLine => {
  // Chromium snaps a border to whole device pixels.
  const thickness = Math.max(1, Math.floor(pixelRatio));
  const start = Math.round(left * pixelRatio);
  const length = Math.round((left + width) * pixelRatio) - start;
  const dash = thickness * (thickness >= 3 ? 2 : 3);
  const gap = thickness * (thickness >= 3 ? 1 : 2);
  let dashArray: string | null = null;
  if (length > 2 * dash) {
    const twoDashes = 2 * dash + gap;
    const [on, off] =
      length <= twoDashes
        ? [(dash * length) / twoDashes, (gap * length) / twoDashes]
        : [dash, selectBestDashGap(length, dash, gap)];
    dashArray = `${on / pixelRatio} ${off / pixelRatio}`;
  }
  return {
    x1: start / pixelRatio,
    x2: (start + length) / pixelRatio,
    y: (Math.round(top * pixelRatio) + thickness / 2) / pixelRatio,
    dashArray,
  };
};

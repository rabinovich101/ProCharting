/**
 * The native Financials chart measures: the text of the axes, labels, chips and tooltips, the
 * chart colours, and the pager, legend, tooltip and forecast boxes (design/gallery/preview.css
 * `.pc-fin-chart`, `.pc-fin-legend`, `.pc-fin-tooltip`, `.pc-native-fin-pager`; the web's
 * globals.css `.fin-forecast*`). Layout gaps between blocks are `finLayout`.
 */
import { FIN_COLORS, mixColors } from '../../lib/financials-colors';
import { TOOLTIP_NOTCH } from '../../lib/chart-slots';

/**
 * One chart text style. Figures take tabular digits; labels and names do not. `lineHeight` is the
 * box one line is laid out in, centred on its row: 17 for the 11 and 12px chart text, so the
 * system font's content area (13 and 15) leaves an even leading and its glyphs centre where the
 * gallery's `dominant-baseline="central"` text does, to the pixel row on a probe of the gallery
 * (Chromium floors an odd half-leading; iOS centres either way). Wrapped lines sit the frame's
 * `xLabelLeading` apart, not `lineHeight`.
 */
export interface ChartFont {
  fontSize: number;
  lineHeight: number;
  fontWeight: '400' | '600' | '700';
  isTabular: boolean;
}

/** The box a line of 11 or 12px chart text centres in (see `ChartFont`). */
const CHART_LINE_BOX = 17;

export const CHART_FONTS = {
  /** Card axes and period labels: 11px, tabular. */
  card: { fontSize: 11, lineHeight: CHART_LINE_BOX, fontWeight: '400', isTabular: true },
  /** A card's zero label, bold. */
  cardZero: { fontSize: 11, lineHeight: CHART_LINE_BOX, fontWeight: '700', isTabular: true },
  /** Large charts' axes and period labels: 12px, tabular. */
  large: { fontSize: 12, lineHeight: CHART_LINE_BOX, fontWeight: '400', isTabular: true },
  /** Category labels (Financial position, the waterfall steps): card size, proportional. */
  category: { fontSize: 11, lineHeight: CHART_LINE_BOX, fontWeight: '400', isTabular: false },
  /** Legend chips: 12/16 in muted ink. */
  legend: { fontSize: 12, lineHeight: 16, fontWeight: '400', isTabular: false },
  /** Tooltip rows: 13/18; the figures take tabular digits. */
  tooltip: { fontSize: 13, lineHeight: 18, fontWeight: '400', isTabular: false },
  /** A tooltip figure's unit: 11px, uppercase, 3 after the figure. */
  tooltipUnit: { fontSize: 11, lineHeight: 16, fontWeight: '400', isTabular: false },
} as const satisfies Record<string, ChartFont>;

/** The Earnings list tooltip: one column of 17px lines. */
export const TOOLTIP_LIST_LINE_HEIGHT = 17;
/** The tooltip unit's tracking (`--type-micro-cap-tracking`). */
export const TOOLTIP_UNIT_TRACKING = 0.25;

export const CHART_COLORS = {
  grid: FIN_COLORS.rule,
  baseline: FIN_COLORS.inkMuted,
  band: FIN_COLORS.hoverBand,
  connector: FIN_COLORS.inkMuted,
  tooltipBg: FIN_COLORS.tooltipBg,
  tooltipInk: FIN_COLORS.tooltipInk,
  /** The Earnings list's dimmer ink: the tooltip ink at 81% on its background. */
  listInk: mixColors(FIN_COLORS.tooltipInk, FIN_COLORS.tooltipBg, 0.81),
} as const;

/**
 * The paged chart's pagers: 36px columns, a 44px target overhanging 8 above, below and outside,
 * holding a 28px ring and an 18px glyph; 45% when it cannot page.
 */
export const PAGER = {
  column: 36,
  target: 44,
  ring: 28,
  overhang: 8,
  glyph: 18,
  disabledOpacity: 0.45,
} as const;

/** A legend chip: an 8px dot 4 before its label, 8 of padding a side. */
export const LEGEND = { dot: 8, dotGap: 4, chipPaddingX: 8 } as const;

/** The tooltip box: padding 6 8, radius 4, a 12 × 4 notch, its two columns 8 apart. */
export const TOOLTIP = {
  paddingY: 6,
  paddingX: 8,
  radius: 4,
  notchWidth: TOOLTIP_NOTCH.width,
  notchHeight: TOOLTIP_NOTCH.height,
  columnGap: 8,
  /** The dot before a series label, 4 before it. */
  dot: 8,
  dotGap: 4,
  /** Above every other layer of the chart and of what it hangs over. */
  zIndex: 10,
} as const;

/** The FORECAST chip: 20 tall at 109, padding 0 8, 11/600 tracked 0.55, uppercase, radius 4. */
export const FORECAST_CHIP = {
  top: 109,
  height: 20,
  paddingX: 8,
  fontSize: 11,
  fontWeight: '600',
  letterSpacing: 0.55,
  radius: 4,
} as const;

/** The forecast hatch: from 8 for 129 over the zone, a 1px stripe every 7. */
export const FORECAST_HATCH = { top: 8, height: 129, period: 7, stripe: 1 } as const;

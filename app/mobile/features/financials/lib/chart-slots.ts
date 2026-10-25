/**
 * Where a tap lands on a native Financials chart and where its selection draws (design/DESIGN.md
 * "Native app financials and fund Profile", Selection and tooltips; the gallery's `?states=1`
 * "Chart selection (a tap)"). Pure, so the gallery's numbers are unit-tested.
 */
import type { ChartFrame } from '../../../../procharts/features/financials/lib/chart-frame.ts';
import { readRuleRow, TOOLTIP_OFFSET } from './financials-view-models.ts';

/** The tooltip's notch: 12 wide and 4 tall under the box, its edge at least 6 inside the box. */
export const TOOLTIP_NOTCH = { width: 12, height: 4, edgeInset: 6 } as const;

export interface ChartSlotInput {
  /** Column width. */
  pitch: number;
  /** Slots before this one are empty (a large chart's short oldest page). */
  firstSlot: number;
  slotCount: number;
  plotWidth: number;
}

/**
 * The column slot under a tap `x` px from the plot's left edge, the web's hover rule
 * (`use-chart-hover.ts`): `null` past the plot's right edge, left of it and over an empty slot.
 */
export const findChartSlot = (
  x: number,
  { pitch, firstSlot, slotCount, plotWidth }: ChartSlotInput,
): number | null => {
  if (!(pitch > 0) || x < 0 || x >= plotWidth) return null;
  const slot = Math.floor(x / pitch);
  return slot >= firstSlot && slot < slotCount ? slot : null;
};

export interface TooltipPlacement {
  /** The box's left edge, from the chart box's left edge. */
  left: number;
  /** The notch's left edge, from the tooltip box's left edge. */
  notchLeft: number;
}

/**
 * The tooltip centred on its column and clamped inside the chart box, the notch kept on the
 * column but never nearer than 6 to the box's edge (the gallery's page script: the notch centre in
 * 12 … width − 12). A tooltip wider than the chart box starts at `boxWidth − tooltipWidth`, as the
 * gallery's does.
 */
export const placeTooltip = (
  centreX: number,
  tooltipWidth: number,
  boxWidth: number,
): TooltipPlacement => {
  const left = Math.min(Math.max(centreX - tooltipWidth / 2, 0), boxWidth - tooltipWidth);
  const notchHalf = TOOLTIP_NOTCH.width / 2;
  const nearest = TOOLTIP_NOTCH.edgeInset + notchHalf;
  const notchCentre = Math.min(Math.max(centreX - left, nearest), tooltipWidth - nearest);
  return { left, notchLeft: notchCentre - notchHalf };
};

export interface BandSpan {
  top: number;
  height: number;
}

/**
 * The selected column's `--fin-hover-band` band, in px from the chart's top: from the pixel row
 * under the top rule to the bottom rule's pixel row, over every value row. The large frame's is
 * 8 … 138 (the gallery's `pc-fin-band`, y 8, height 130).
 */
export const resolveBandSpan = (frame: ChartFrame): BandSpan => {
  const top = readRuleRow(frame, 0);
  return { top: top + 0.5, height: readRuleRow(frame, 4) - top };
};

/**
 * Where a column tooltip's notch points, in px from the chart's top: 4 above the band, so the box
 * of the large frame ends on the chart's top edge and its notch reaches 4 (the gallery).
 */
export const resolveTooltipNotchY = (frame: ChartFrame): number =>
  resolveBandSpan(frame).top - TOOLTIP_OFFSET;

/**
 * The Earnings tab's forecast zone (financials-charts.html "estimate bars with forecast hatch"):
 * the −45° hatch from the first unreported period to the plot's right edge, and the FORECAST chip
 * centred on it. Pure, in px from the plot's left edge.
 */
import type { PageWindow } from './page-window.ts';

export interface ForecastZone {
  left: number;
  width: number;
  /** The chip's centre. */
  chipLeft: number;
}

interface ForecastZoneInput {
  pageWindow: PageWindow;
  /** Index into all the columns of the first forecast period; `null`: none. */
  forecastFromIndex: number | null;
  /**
   * The chart's slot of the page's first column: 0 on the web, where a short history divides the
   * plot; native's `resolveFirstSlot` until G5e.
   */
  firstSlot: number;
  /** Column width. */
  pitch: number;
}

/**
 * The zone over the page's forecast columns; `null` when the page shows none (no forecast, or an
 * older page). AAOI Annual's newest page at a 1364.2 plot: 779.54 wide 584.66, chip at 1071.87.
 */
export const resolveForecastZone = ({
  pageWindow,
  forecastFromIndex,
  firstSlot,
  pitch,
}: ForecastZoneInput): ForecastZone | null => {
  if (forecastFromIndex === null || forecastFromIndex >= pageWindow.end) return null;
  const left = (firstSlot + Math.max(forecastFromIndex - pageWindow.start, 0)) * pitch;
  const right = (firstSlot + pageWindow.end - pageWindow.start) * pitch;
  return { left, width: right - left, chipLeft: (left + right) / 2 };
};

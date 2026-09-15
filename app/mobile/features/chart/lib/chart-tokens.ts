/**
 * Native mirror of the `--mobile-chart-*` tokens promoted in `design/DESIGN.md`.
 * These must stay identical to `design/tokens.css`; the gallery page is the spec.
 */
export const chartLayout = {
  priceSize: 32,
  axisWidth: 56,
  axisHeight: 20,
  /** Gap between the plot edge and its price labels. */
  axisInset: 8,
  /** Baseline offset of the time labels from the bottom of the plot. */
  timeLabelBaseline: 6,
  timeframeHeight: 36,
  timeframePadding: 13,
  timeframeRadius: 14,
  timeframeLabelSize: 17,
  dimmedOpacity: 0.45,
} as const;

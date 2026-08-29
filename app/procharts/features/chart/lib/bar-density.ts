import { clamp } from './math.ts';
import type { ViewRange } from '../types/rendering.ts';

/**
 * Bar density: how wide a candle is, how many fit on screen, and how many to load.
 *
 * Every constant here was measured against tradingview.com/chart across 225 viewport
 * widths (320-2560 px in 10 px steps), 8 timeframes and 3 asset classes. See
 * `research/tv-candle-load-report.md`. Two laws fit the data:
 *
 *   slots   = ceil(pane_px / 6)     225/225 rows exact
 *   visible = slots - 10            225/225 rows exact
 *   loaded  = max(300, slots - 4)   215/225 rows exact, max error 2 bars
 *
 * TradingView pins bar spacing and lets the candle count float with the window; it never
 * refits spacing so a fixed count fills the pane. Its initial request is a flat 300 at
 * every width, topped up by the exact deficit once a pane grows past ~1828 px. We issue
 * one correctly-sized request instead of two, which reaches the same steady state in one
 * round-trip.
 */

/** TradingView's default bar spacing, pinned and never refit to the window. */
export const TV_BAR_SPACING_PX = 6;
/** Empty bar slots TradingView leaves between the newest bar and the price axis. Flat at every width. */
export const TV_RIGHT_MARGIN_BARS = 10;
/** TradingView's client constant: the first create_series always asks for 300. */
export const TV_MIN_LOAD_BARS = 300;
/** Bars held beyond the visible window once TV has topped up: loaded = slots - 4 = visible + 6. */
export const TV_LOAD_HEADROOM_BARS = 6;
/** Bars per request_more_data page when the trader scrolls back into history. */
export const TV_HISTORY_PAGE_BARS = 120;

export const MIN_VISIBLE_BARS = 10;
export const MAX_VISIBLE_BARS = 50_000;
/** TradingView zoom-out parity: bars can shrink to half a CSS pixel before zoom-out stops. */
export const MIN_PLOT_BAR_SPACING_PX = 0.5;
/** Pane width assumed before the first paint has measured one. */
export const DEFAULT_CHART_PANE_WIDTH_PX = 980;

/** Binance and Bybit reject a klines limit above 1000. */
export const MAX_CRYPTO_REQUEST_BARS = 1000;
/** `/api/stocks` clamps its limit to this. */
export const MAX_STOCK_REQUEST_BARS = 5000;

export const getMaxVisibleBarsForWidth = (chartWidth: number) =>
  Math.round(clamp(chartWidth / MIN_PLOT_BAR_SPACING_PX, MIN_VISIBLE_BARS, MAX_VISIBLE_BARS));

/** Total plot slots at the default zoom. This is `candlesPerView`, not the drawn candle count. */
export const getBarSlotsForWidth = (chartWidth: number): number =>
  Math.max(MIN_VISIBLE_BARS, Math.ceil(Math.max(0, chartWidth) / TV_BAR_SPACING_PX));

/** Slots that hold a real bar once the right margin is reserved. */
export const getDefaultVisibleBars = (chartWidth: number): number =>
  Math.max(1, getBarSlotsForWidth(chartWidth) - TV_RIGHT_MARGIN_BARS);

/**
 * Request sizes are rounded up to this step.
 *
 * The pane width feeding the first request is an estimate — the price axis sizes itself to
 * the labels it ends up drawing — so an exact width-derived limit would change by a few
 * bars between the pre-measure and measured passes. Since the limit is part of the
 * request-pool key, that churn would turn a cache hit into a second network round-trip.
 * Bucketing costs at most a step of extra bars and keeps the key stable.
 */
export const CANDLE_REQUEST_STEP_BARS = 100;

export interface CandleLoadOptions {
  /** Bars a study needs before its first non-null value, so no visible bar is blank. */
  warmupBars?: number;
  /** Provider ceiling for a single request. */
  maxRequestBars?: number;
}

/** Bars to ask for on first paint. */
export const getInitialCandleLoadBars = (
  chartWidth: number,
  { warmupBars = 0, maxRequestBars = MAX_CRYPTO_REQUEST_BARS }: CandleLoadOptions = {},
): number => {
  const visible = getDefaultVisibleBars(chartWidth);
  const required = Math.max(TV_MIN_LOAD_BARS, visible + TV_LOAD_HEADROOM_BARS, visible + warmupBars);

  return Math.min(
    maxRequestBars,
    Math.ceil(required / CANDLE_REQUEST_STEP_BARS) * CANDLE_REQUEST_STEP_BARS,
  );
};

/**
 * Bars a pane should hold for its width and its studies. Drives the history top-up, so it
 * is deliberately not clamped to a provider ceiling — a deficit larger than one request
 * is filled by successive pages.
 */
export const getRequiredLoadedBars = (chartWidth: number, warmupBars = 0): number =>
  Math.max(
    TV_MIN_LOAD_BARS,
    getDefaultVisibleBars(chartWidth) + Math.max(TV_LOAD_HEADROOM_BARS, warmupBars),
  );

/**
 * The default view: bar spacing pinned at ~6 px with the newest bar `TV_RIGHT_MARGIN_BARS`
 * slots from the price axis.
 *
 * `maxVisibleBars` comes from the caller so the default is always a range the pan/zoom
 * clamps can reproduce — otherwise a very wide pane would default to a view that snaps on
 * the first drag. It also keeps a short series fitted rather than showing a screen of dead
 * space, which is a deliberate deviation from pinned spacing in the degenerate case.
 */
export const planDefaultViewRange = (
  chartWidth: number,
  candleCount: number,
  maxVisibleBars: number,
): ViewRange => {
  const candlesPerView = Math.round(
    clamp(
      getBarSlotsForWidth(chartWidth),
      MIN_VISIBLE_BARS,
      Math.max(MIN_VISIBLE_BARS, maxVisibleBars),
    ),
  );

  if (candleCount <= 0) {
    return { startIndex: 0, endIndex: candlesPerView, candlesPerView };
  }

  const rightMargin = Math.min(TV_RIGHT_MARGIN_BARS, Math.max(0, candlesPerView - 1));
  const endIndex = candleCount + rightMargin;

  return { startIndex: endIndex - candlesPerView, endIndex, candlesPerView };
};

/** True when a re-measured default differs enough from the applied one to be worth re-applying. */
export const defaultViewRangeNeedsRefit = (applied: ViewRange, next: ViewRange): boolean =>
  Math.abs(applied.candlesPerView - next.candlesPerView) >= 1;

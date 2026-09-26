import { getIndicatorDefinition, sanitizePeriod } from '../../../lib/indicators.ts';
import type { ActiveIndicator, IndicatorSettings } from '../../../lib/indicators.ts';

/**
 * How much history a study needs before its first non-null value.
 *
 * Indicators emit nulls at the head of the series until enough bars have accumulated, so a
 * pane that loads only what fits on screen would draw an SMA(200) as blank across most of
 * the visible window. The initial fetch adds this many bars so every visible bar is painted.
 *
 * Known gaps, accepted: ProScript indicators declare no periods and report 0 — their lookback
 * is script-defined and not statically knowable. Automatic trend lines are a drawing tool
 * with their own `lookbackBars` option (default 750), not an indicator setting, so they are
 * outside this bound. `24h-volume` derives its window from the interval but degrades
 * gracefully via `rollingSumValues(..., min(window, candles.length))` rather than emitting
 * nulls, so it needs nothing here. Anchored VWAP declares no periods either: it has a value from
 * the first loaded bar, and TradingView also opens the first period at the first bar it loaded.
 * That period is partial (a Year anchor on 1h starts mid-year) and its values change as history
 * paging prepends bars; a bounded warmup could not complete a Year or Decade period anyway.
 */

/** The inputs `IndicatorSettings` measures in bars. Every other key is a colour, ratio or enum. */
const PERIOD_KEYS = [
  'period',
  'period2',
  'period3',
  'period4',
  'fastPeriod',
  'slowPeriod',
  'signalPeriod',
] as const satisfies readonly (keyof IndicatorSettings)[];

/** One study's warmup stays well inside the provider request ceilings. */
export const MAX_INDICATOR_WARMUP_BARS = 600;

/**
 * Bars of history one study needs.
 *
 * `definition.defaults` declares exactly the inputs its formula consumes — MACD declares
 * fastPeriod/slowPeriod/signalPeriod and nothing else — so summing the bar-valued inputs it
 * declares is a tight upper bound for chained pipelines (MACD 12+26+9 = 47, Ichimoku
 * 9+26+52 = 87, SMA(200) = 200) without a per-formula table for ~92 definitions.
 */
export const getIndicatorWarmupBars = (indicator: ActiveIndicator): number => {
  if (!indicator.visible) return 0;
  // SNR owns full D/W/M source history; chart-timeframe warmup cannot initialize it.
  if (indicator.definitionId === 'sr-multi-timeframe') return 0;

  const { defaults } = getIndicatorDefinition(indicator.definitionId);
  let total = 0;

  for (const key of PERIOD_KEYS) {
    const fallback = defaults[key];
    // An input the definition does not declare is one the formula does not consume.
    if (fallback === undefined) continue;
    total += sanitizePeriod(indicator.settings[key], fallback);
  }

  return Math.min(MAX_INDICATOR_WARMUP_BARS, total);
};

/**
 * Bars of history a pane needs for all of its studies.
 *
 * The maximum, not the sum: each study independently needs its own bars before the first
 * visible bar, and they warm up over the same history.
 */
export const getIndicatorsWarmupBars = (indicators: readonly ActiveIndicator[]): number =>
  indicators.reduce((widest, indicator) => Math.max(widest, getIndicatorWarmupBars(indicator)), 0);

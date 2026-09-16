import {
  compileProScriptIndicator,
  getProScriptWarmupBars,
} from '../../../../../packages/proscript/src/index.ts';
import { getIndicatorDefinition, sanitizePeriod } from '../../../lib/indicators.ts';
import type { ActiveIndicator, IndicatorSettings } from '../../../lib/indicators.ts';

/**
 * How much history a study needs before its first non-null value.
 *
 * Indicators emit nulls at the head of the series until enough bars have accumulated, so a
 * pane that loads only what fits on screen would draw an SMA(200) as blank across most of
 * the visible window. The initial fetch adds this many bars so every visible bar is painted.
 *
 * A ProScript study declares no `IndicatorSettings` periods, so it is measured from its
 * compiled program instead — see `getProScriptWarmupBars`. Reporting 0 for these used to cost
 * them the only history they had: a study whose widest series is `sma(close, 150)` was handed
 * the bare ~300-bar default, leaving ~150 live bars, and any signal needing the full window
 * fired on none of them.
 *
 * Known gaps, accepted: automatic trend lines are a drawing tool with their own `lookbackBars`
 * option (default 750), not an indicator setting, so they are
 * outside this bound. `24h-volume` derives its window from the interval but degrades
 * gracefully via `rollingSumValues(..., min(window, candles.length))` rather than emitting
 * nulls, so it needs nothing here.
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
/**
 * Compiled warmups by source text. `getIndicatorWarmupBars` is called from render-adjacent
 * paths, and a study's source does not change without its row changing, so parsing once per
 * distinct script keeps this off the hot path.
 */
const proScriptWarmupCache = new Map<string, number>();

export const getIndicatorWarmupBars = (indicator: ActiveIndicator): number => {
  if (!indicator.visible) return 0;
  // SNR owns full D/W/M source history; chart-timeframe warmup cannot initialize it.
  if (indicator.definitionId === 'sr-multi-timeframe') return 0;

  const script = indicator.proScript;
  if (script) {
    const cached = proScriptWarmupCache.get(script.source);
    if (cached !== undefined) return cached;
    let warmup = 0;
    try {
      warmup = Math.min(
        MAX_INDICATOR_WARMUP_BARS,
        getProScriptWarmupBars(compileProScriptIndicator(script.source)),
      );
    } catch {
      // A study that no longer compiles draws nothing; it does not get to size the fetch.
      warmup = 0;
    }
    proScriptWarmupCache.set(script.source, warmup);
    return warmup;
  }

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

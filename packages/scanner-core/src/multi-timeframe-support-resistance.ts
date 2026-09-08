import { emptySeries, sanitizePeriod, type Candle, type Series } from './indicators.ts';

export const SNR_DEFAULT_PERIOD = 34;
export const SNR_TIMEFRAMES = ['1D', '1W', '1M'] as const;
export type SupportResistanceTimeframe = (typeof SNR_TIMEFRAMES)[number];

export interface SupportResistanceSeries {
  resistance: Series;
  support: Series;
}

export interface SupportResistanceSnapshot {
  resistance: number | null;
  support: number | null;
  complete: boolean;
}

export interface MultiTimeframeSupportOptions {
  chartTimeframe: string;
  /** Only a live terminal bar may expose a still-forming higher timeframe value. */
  live?: boolean;
  /** Last revealed instant, in milliseconds; replay must pass its actual sub-bar close. */
  asOfTime?: number;
}

/** Retain the last qualifying extreme, including ties and the initial partial window. */
const retainedExtremeSeries = (
  candles: readonly Candle[],
  field: 'high' | 'low',
  period: number,
): Series => {
  const result = emptySeries(candles.length);
  const candidates: number[] = [];
  let head = 0;
  let retained: number | null = null;
  const direction = field === 'high' ? 1 : -1;
  candles.forEach((candle, index) => {
    while (head < candidates.length && candidates[head] <= index - period) head += 1;
    while (
      candidates.length > head &&
      direction * candles[candidates[candidates.length - 1]][field] <= direction * candle[field]
    ) {
      candidates.pop();
    }
    candidates.push(index);
    if (candidates[head] === index) retained = candle[field];
    result[index] = retained;
  });
  return result;
};

/**
 * Pine v4 valuewhen(high >= highest(high, length), high, 0), and the low equivalent.
 * A previous extreme remains active after it leaves the rolling window until a new event.
 * Pass the full available history: valuewhen has no finite maximum retention period.
 */
export const calculateSupportResistanceSeries = (
  candles: readonly Candle[],
  period = SNR_DEFAULT_PERIOD,
): SupportResistanceSeries => {
  const length = sanitizePeriod(period, SNR_DEFAULT_PERIOD);
  return {
    resistance: retainedExtremeSeries(candles, 'high', length),
    support: retainedExtremeSeries(candles, 'low', length),
  };
};

const DAY_MS = 86_400_000;

const periodOpen = (time: number, timeframe: SupportResistanceTimeframe): number => {
  const date = new Date(time);
  const day = date.getUTCDate();
  if (timeframe === '1M') return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    timeframe === '1W' ? day - ((date.getUTCDay() + 6) % 7) : day,
  );
};

/**
 * Derive all three resolutions from the same complete daily history so chart and scanner agree.
 * US provider daily timestamps retain their session's UTC date; weeks start Monday, including
 * holiday-shortened weeks, and an inception week/month correctly remains a partial period.
 */
export const aggregateSupportResistanceCandles = (
  daily: readonly Candle[],
  timeframe: SupportResistanceTimeframe,
): Candle[] => {
  if (timeframe === '1D') return [...daily];
  const result: Candle[] = [];
  for (const candle of daily) {
    const open = periodOpen(candle.time, timeframe);
    const last = result.at(-1);
    if (last?.time === open) {
      last.high = Math.max(last.high, candle.high);
      last.low = Math.min(last.low, candle.low);
      last.close = candle.close;
      last.volume += candle.volume;
    } else {
      result.push({ ...candle, time: open });
    }
  }
  return result;
};

const certifiedRetainedLevel = (
  candles: readonly Candle[],
  values: Series,
  field: 'high' | 'low',
  period: number,
): number | null => {
  for (let index = candles.length - 1; index >= period - 1; index -= 1) {
    if (candles[index][field] === values[index]) return values.at(-1) ?? null;
  }
  return null;
};

/**
 * Certify a bounded tail only after each retained event has a complete local comparison window.
 * Otherwise callers must fetch older daily bars; an uncertain boundary seed is never a level.
 */
export const calculateSupportResistanceSnapshot = (
  daily: readonly Candle[],
  timeframe: SupportResistanceTimeframe,
  period: number,
  historyComplete: boolean,
): SupportResistanceSnapshot => {
  const aggregated = aggregateSupportResistanceCandles(daily, timeframe);
  // A truncated first week/month may omit earlier sessions and invent a qualifying extreme.
  const candles = !historyComplete && timeframe !== '1D' ? aggregated.slice(1) : aggregated;
  const length = sanitizePeriod(period, SNR_DEFAULT_PERIOD);
  const series = calculateSupportResistanceSeries(candles, length);
  const resistance = historyComplete
    ? (series.resistance.at(-1) ?? null)
    : certifiedRetainedLevel(candles, series.resistance, 'high', length);
  const support = historyComplete
    ? (series.support.at(-1) ?? null)
    : certifiedRetainedLevel(candles, series.support, 'low', length);
  return {
    resistance,
    support,
    complete: historyComplete || (resistance !== null && support !== null),
  };
};

const periodClose = (time: number, timeframe: SupportResistanceTimeframe): number => {
  const open = periodOpen(time, timeframe);
  if (timeframe !== '1M') return open + (timeframe === '1W' ? 7 : 1) * DAY_MS;
  const date = new Date(open);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
};

const chartPeriod = (timeframe: string): SupportResistanceTimeframe | undefined => {
  if (timeframe === '1d') return '1D';
  if (timeframe === '1w') return '1W';
  if (timeframe === '1M') return '1M';
  return undefined;
};

const chartCandleClose = (time: number, timeframe: string): number => {
  const calendar = chartPeriod(timeframe);
  if (calendar) return periodClose(time, calendar);
  const interval = /^(\d+)([mh])$/.exec(timeframe);
  return interval ? time + Number(interval[1]) * (interval[2] === 'h' ? 3_600_000 : 60_000) : time;
};

const refreshTerminalSource = (
  chart: readonly Candle[],
  source: readonly Candle[],
  timeframe: SupportResistanceTimeframe,
  options: MultiTimeframeSupportOptions,
): readonly Candle[] => {
  const terminal = chart.at(-1);
  const last = source.at(-1);
  if (!terminal || !last) return source;
  if (options.asOfTime !== undefined && terminal.time > options.asOfTime) return source;
  const open = periodOpen(terminal.time, timeframe);
  if (chartPeriod(options.chartTimeframe) === timeframe) {
    return [...source.filter((bar) => periodOpen(bar.time, timeframe) < open), terminal];
  }
  const chartFrame = chartPeriod(options.chartTimeframe);
  const shorterChart =
    !chartFrame || SNR_TIMEFRAMES.indexOf(chartFrame) < SNR_TIMEFRAMES.indexOf(timeframe);
  if (!options.live || !shorterChart || periodOpen(last.time, timeframe) !== open) return source;
  const knownEnd = Math.min(
    options.asOfTime ?? Infinity,
    chartCandleClose(terminal.time, options.chartTimeframe),
  );
  if (knownEnd > periodClose(last.time, timeframe)) return source;
  return [
    ...source.slice(0, -1),
    { ...last, high: Math.max(last.high, terminal.high), low: Math.min(last.low, terminal.low) },
  ];
};

const availableSourceCandles = (
  chart: readonly Candle[],
  source: readonly Candle[],
  timeframe: SupportResistanceTimeframe,
  options: MultiTimeframeSupportOptions,
): readonly Candle[] => {
  if (source.length === 0) return source;
  if (options.asOfTime === undefined)
    return refreshTerminalSource(chart, source, timeframe, options);
  const cutoff = options.asOfTime;
  const available = source.filter((bar) =>
    options.live ? bar.time <= cutoff : periodClose(bar.time, timeframe) <= cutoff,
  );
  const terminal = chart.at(-1);
  // A replay's partial same-timeframe candle is authoritative even though its source is unfinished.
  if (terminal && terminal.time <= cutoff && chartPeriod(options.chartTimeframe) === timeframe) {
    const open = periodOpen(terminal.time, timeframe);
    return [...available.filter((bar) => periodOpen(bar.time, timeframe) < open), terminal];
  }
  return refreshTerminalSource(chart, available, timeframe, options);
};

const higherSourceCutoff = (
  chart: readonly Candle[],
  index: number,
  timeframe: SupportResistanceTimeframe,
  options: MultiTimeframeSupportOptions,
): { time: number; requireClose: boolean } => {
  const current = chart[index];
  const open = periodOpen(current.time, timeframe);
  const next = chart[index + 1];
  const confirmed = next !== undefined && periodOpen(next.time, timeframe) > open;
  const live = options.live && index === chart.length - 1;
  if (live && options.asOfTime !== undefined) {
    const terminalTime = Math.min(
      options.asOfTime,
      chartCandleClose(current.time, options.chartTimeframe) - 1,
    );
    return { time: periodOpen(terminalTime, timeframe), requireClose: false };
  }
  return { time: confirmed || live ? open : open - 1, requireClose: false };
};

const sourceCutoff = (
  chart: readonly Candle[],
  index: number,
  timeframe: SupportResistanceTimeframe,
  options: MultiTimeframeSupportOptions,
): { time: number; requireClose: boolean } => {
  const current = chart[index];
  const chartFrame = chartPeriod(options.chartTimeframe);
  if (chartFrame === timeframe) {
    return { time: periodOpen(current.time, timeframe), requireClose: false };
  }
  if (chartFrame && SNR_TIMEFRAMES.indexOf(chartFrame) > SNR_TIMEFRAMES.indexOf(timeframe)) {
    const live = options.live && index === chart.length - 1;
    return {
      time: periodClose(current.time, chartFrame) - (live ? 1 : 0),
      requireClose: !live,
    };
  }
  return higherSourceCutoff(chart, index, timeframe, options);
};

const mapSupportResistanceSeries = (
  chart: readonly Candle[],
  history: readonly Candle[],
  timeframe: SupportResistanceTimeframe,
  period: number,
  options: MultiTimeframeSupportOptions,
): SupportResistanceSeries => {
  const source = availableSourceCandles(chart, history, timeframe, options);
  const computed = calculateSupportResistanceSeries(source, period);
  const resistance = emptySeries(chart.length);
  const support = emptySeries(chart.length);
  let sourceIndex = -1;
  chart.forEach((_, index) => {
    const cutoff = sourceCutoff(chart, index, timeframe, options);
    while (sourceIndex + 1 < source.length) {
      const next = source[sourceIndex + 1];
      const available = cutoff.requireClose
        ? periodClose(next.time, timeframe)
        : periodOpen(next.time, timeframe);
      if (available > cutoff.time) break;
      sourceIndex += 1;
    }
    if (sourceIndex < 0) return;
    resistance[index] = computed.resistance[sourceIndex];
    support[index] = computed.support[sourceIndex];
  });
  return { resistance, support };
};

/**
 * Map independently fetched D/W/M values with Pine's historical lookahead-off behavior.
 * A higher timeframe updates on its final chart bar; earlier bars retain the preceding value.
 * Weekly boundaries use Monday and months use calendar boundaries, matching the candle lake.
 * Replay omits unfinished external candles at asOfTime; its rendered same-timeframe terminal
 * candle replaces the provider snapshot so unrevealed sub-bars cannot change the level.
 */
export const calculateMultiTimeframeSupportResistance = (
  chart: readonly Candle[],
  sources: Record<SupportResistanceTimeframe, readonly Candle[]>,
  period = SNR_DEFAULT_PERIOD,
  options: MultiTimeframeSupportOptions = { chartTimeframe: '1d' },
): Record<SupportResistanceTimeframe, SupportResistanceSeries> => ({
  '1D': mapSupportResistanceSeries(chart, sources['1D'], '1D', period, options),
  '1W': mapSupportResistanceSeries(chart, sources['1W'], '1W', period, options),
  '1M': mapSupportResistanceSeries(chart, sources['1M'], '1M', period, options),
});

// Pure TradingView-style indicator math, shared by the chart (app/procharts/lib/indicators.ts)
// and the scanner microservice (services/scanner). Formulas follow the published
// TradingView/Pine v5 reference implementations.
//
// This module must stay free of runtime dependencies and of anything browser- or
// framework-specific: `services/scanner` imports it by relative path under
// `node --experimental-strip-types`, exactly as `services/market-data` imports
// `packages/proscript`. One implementation, so a scanner hit is the same event the chart draws.

import type { VwapAnchor, VwapBandsMode } from './vwap.ts';

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type IndicatorPaneKind = 'price' | 'volume' | 'oscillator';
export type IndicatorSource =
  | 'open'
  | 'high'
  | 'low'
  | 'close'
  | 'hl2'
  | 'hlc3'
  | 'ohlc4'
  | 'hlcc4';
export type IndicatorMaType = 'EMA' | 'SMA';
export type IndicatorSmoothingType = 'RMA' | 'SMA' | 'EMA' | 'WMA';

export type IndicatorFormula =
  | 'volume'
  | 'sma'
  | 'ema'
  | 'wma'
  | 'smma'
  | 'vwma'
  | 'hma'
  | 'dema'
  | 'tema'
  | 'alma'
  | 'lsma'
  | 'mcginley'
  | 'median'
  | 'ema-ma'
  | 'ma-cross'
  | 'ema-cross'
  | 'pps'
  | 'ema-ribbon'
  | 'ma-ribbon'
  | 'bb'
  | 'bb-percent'
  | 'bb-width'
  | 'keltner'
  | 'donchian'
  | 'env'
  | 'ichimoku'
  | 'supertrend'
  | 'psar'
  | 'vstop'
  | 'chande-kroll'
  | 'pivots-std'
  | 'pivots-hl'
  | 'auto-trendlines'
  | 'vwsr'
  | 'srbreaks'
  | 'snr'
  | 'zigzag'
  | 'fractals'
  | 'alligator'
  | 'linreg-channel'
  | 'vwap'
  | 'twap'
  | 'rsi'
  | 'macd'
  | 'macd-divergence'
  | 'pmc'
  | 'stochastic'
  | 'stoch-rsi'
  | 'smi'
  | 'cmo'
  | 'momentum'
  | 'roc'
  | 'dpo'
  | 'ppo'
  | 'ma-distance'
  | 'awesome'
  | 'adx'
  | 'dmi'
  | 'aroon'
  | 'cci'
  | 'crsi'
  | 'coppock'
  | 'kst'
  | 'tsi'
  | 'trix'
  | 'uo'
  | 'willr'
  | 'fisher'
  | 'rvgi'
  | 'rvi'
  | 'smi-ergodic'
  | 'smi-ergodic-osc'
  | 'bop'
  | 'bbtrend'
  | 'bbp'
  | 'chop'
  | 'chop-zone'
  | 'atr'
  | 'atr-percent'
  | 'adr'
  | 'hv'
  | 'mass'
  | 'vortex'
  | 'efi'
  | 'eom'
  | 'obv'
  | 'pvt'
  | 'adl'
  | 'cmf'
  | 'chaikin-osc'
  | 'klinger'
  | 'mfi'
  | 'net-volume'
  | 'vol-osc'
  | '24h-volume'
  | 'rvol'
  | 'asi'
  | 'woodies-cci'
  | 'proscript'
  | 'fundamental';

export interface IndicatorSettings {
  period?: number;
  period2?: number;
  period3?: number;
  period4?: number;
  fastPeriod?: number;
  slowPeriod?: number;
  signalPeriod?: number;
  stdDev?: number;
  multiplier?: number;
  percent?: number;
  offset?: number;
  sigma?: number;
  startValue?: number;
  increment?: number;
  maxValue?: number;
  showBreaks?: boolean;
  smoothingType?: IndicatorSmoothingType;
  source?: IndicatorSource;
  oscillatorMaType?: IndicatorMaType;
  signalMaType?: IndicatorMaType;
  color?: string;
  secondaryColor?: string;
  tertiaryColor?: string;
  quaternaryColor?: string;
  quinaryColor?: string;
  senaryColor?: string;
  lineVisibility?: Record<string, boolean>;
  lineStyles?: Record<string, IndicatorLineStyle>;
  linePriceLines?: Record<string, boolean>;
  fillColor?: string;
  histogramPositiveColor?: string;
  histogramNegativeColor?: string;
  automaticTrendLineVersion?: number;
  automaticTrendLineMinLength?: number;
  automaticTrendLineMaxLength?: number;
  // VWAP inputs (packages/scanner-core/src/vwap.ts). Flat and independently optional because edits
  // shallow-merge into stored settings and a reset stores `{}`: toggling one band must not rewrite
  // the others, and every reader falls back to VWAP_DEFAULT_SETTINGS.
  vwapAnchor?: VwapAnchor;
  vwapBandsMode?: VwapBandsMode;
  isVwapBand1Enabled?: boolean;
  vwapBand1Multiplier?: number;
  isVwapBand2Enabled?: boolean;
  vwapBand2Multiplier?: number;
  isVwapBand3Enabled?: boolean;
  vwapBand3Multiplier?: number;
  /** Whole bars to shift the plot right, into the future. ALMA and LSMA read `offset` instead. */
  plotOffset?: number;
  /** 'chart', or a longer chart timeframe ('4h', '1w') whose bars the indicator is computed on. */
  calculationTimeframe?: string;
  /** Show a longer timeframe's value only on the chart bar that completes its period. */
  shouldWaitForTimeframeCloses?: boolean;
  /** Plot nothing while the calculation timeframe is 1D or above. */
  isHiddenOnDailyPlus?: boolean;
  /**
   * Plot colours for indicators with more plots than IndicatorSettings has colour slots (VWAP
   * has seven lines and three fills), keyed like `lineVisibility`.
   */
  plotColors?: Record<string, string>;
}

export type IndicatorCategory = 'Volume' | 'Trend' | 'Momentum' | 'Volatility' | 'Fundamental';

export interface IndicatorDefinition {
  id: string;
  name: string;
  shortName: string;
  description: string;
  category: IndicatorCategory;
  pane: IndicatorPaneKind;
  formula: IndicatorFormula;
  defaults: IndicatorSettings;
  singleton?: boolean;
}

export interface ActiveIndicator {
  id: string;
  definitionId: string;
  paneIndex?: number;
  /** Pane indexes hidden from a legacy shared indicator that otherwise applies everywhere. */
  excludedPaneIndexes?: number[];
  visible: boolean;
  settings: IndicatorSettings;
  proScript?: {
    scriptId: string;
    title: string;
    source: string;
    pane: Exclude<IndicatorPaneKind, 'volume'>;
  };
}

export const INDICATOR_LINE_STYLES = [
  'line',
  'line-breaks',
  'step',
  'step-breaks',
  'step-diamonds',
  'histogram',
  'cross',
  'area',
  'area-breaks',
  'columns',
  'dots',
] as const;

export type IndicatorLineStyle = (typeof INDICATOR_LINE_STYLES)[number];

/** Persisted layouts from older clients may contain unsupported plot styles. */
export const normalizeIndicatorLineStyle = (value: unknown): IndicatorLineStyle =>
  INDICATOR_LINE_STYLES.find((style) => style === value) ?? 'line';

export interface IndicatorLineSeries {
  label: string;
  color: string;
  values: Array<number | null>;
  /** Keep this series available to fills without drawing or exposing it as an indicator value. */
  hidden?: boolean;
  /** With `hidden`, still show this series' value in the legend and data window. */
  legendOnly?: boolean;
  /** Printed after the value in the legend and data window, such as `%`. */
  valueSuffix?: string;
  style?: IndicatorLineStyle;
  lineWidth?: number;
  /** Extend the latest available value across the visible plot. */
  priceLine?: boolean;
  /** Draw the stroke dashed: the series is history rather than a level in force. */
  dashed?: boolean;
  colors?: Array<string | null>;
  /**
   * Draw the segment into each point in that point's colour, so a colour change never leaves a gap
   * (thinkScript's AssignValueColor). Without it a colour change starts a new path at the point.
   */
  joinColorChanges?: boolean;
  connectNulls?: boolean;
  /** Break the stroke before this index, so no segment joins it to the previous point. */
  breakBefore?: boolean[];
}

export interface IndicatorMarker {
  index: number;
  /** The pane's own value space: a price on price panes, the oscillator value on oscillator panes. */
  price: number;
  shape: 'triangleUp' | 'triangleDown' | 'arrowUp' | 'arrowDown' | 'cross' | 'label';
  color: string;
  text?: string;
  position: 'above' | 'below';
  /** Set on a 'label' marker to draw it as a filled badge with the text in this colour. */
  textColor?: string;
}

export interface IndicatorFill {
  upper: number;
  lower: number;
  color?: string;
  upColor?: string;
  downColor?: string;
}

/**
 * A straight connector between two bars in the pane's value space, for indicators that join two
 * non-adjacent points — the divergence line between two MACD pivots. A line series cannot express
 * this: consecutive divergences may share a pivot, and one series cannot both end and start there.
 */
export interface IndicatorSegment {
  fromIndex: number;
  fromValue: number;
  toIndex: number;
  toValue: number;
  color: string;
  dashed?: boolean;
  lineWidth?: number;
}

export interface IndicatorComputedSeries {
  lines: IndicatorLineSeries[];
  histogram?: Array<number | null>;
  histogramPositive?: string;
  histogramNegative?: string;
  histogramColors?: Array<string | null>;
  fillColor?: string;
  fills?: IndicatorFill[];
  segments?: IndicatorSegment[];
  markers?: IndicatorMarker[];
  min?: number;
  max?: number;
  guideLines?: Array<{ value: number; label?: string }>;
  guideBand?: { from: number; to: number; color: string };
  noData?: boolean;
  /**
   * Bars every plot is shifted by (Pine's plot `offset`): the value computed on candle i sits at
   * index i + plotOffset. Absent means 0.
   */
  plotOffset?: number;
}

export const INDICATOR_SOURCE_OPTIONS: IndicatorSource[] = [
  'open',
  'high',
  'low',
  'close',
  'hl2',
  'hlc3',
  'ohlc4',
  'hlcc4',
];
export const INDICATOR_MA_TYPE_OPTIONS: IndicatorMaType[] = ['EMA', 'SMA'];
export const INDICATOR_SMOOTHING_OPTIONS: IndicatorSmoothingType[] = ['RMA', 'SMA', 'EMA', 'WMA'];

export const DAY_MS = 24 * 60 * 60 * 1000;

export const clampValue = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

export const sanitizePeriod = (value: number | undefined, fallback: number, min = 1, max = 500): number => {
  if (value === undefined || Number.isNaN(value)) return fallback;
  return clampValue(Math.round(value), min, max);
};

export const sanitizeFloat = (value: number | undefined, fallback: number, min: number, max: number): number => {
  if (value === undefined || Number.isNaN(value)) return fallback;
  return clampValue(value, min, max);
};

export const getSourceValue = (candle: Candle, source: IndicatorSource = 'close'): number => {
  switch (source) {
    case 'open':
      return candle.open;
    case 'high':
      return candle.high;
    case 'low':
      return candle.low;
    case 'hl2':
      return (candle.high + candle.low) / 2;
    case 'hlc3':
      return (candle.high + candle.low + candle.close) / 3;
    case 'ohlc4':
      return (candle.open + candle.high + candle.low + candle.close) / 4;
    case 'hlcc4':
      return (candle.high + candle.low + candle.close + candle.close) / 4;
    case 'close':
      return candle.close;
    default: {
      // Compile-time exhaustiveness without a runtime throw: `source` arrives from persisted
      // indicator settings, so an unknown value must degrade to close rather than break the
      // scan. Adding a source to IndicatorSource now fails the build (code.md 2.4).
      const unhandled: never = source;
      void unhandled;
      return candle.close;
    }
  }
};

/**
 * Column views over a candle series, cached on the array's identity.
 *
 * `computeIndicatorSeries` builds five of these — the source values plus
 * closes, highs, lows and volumes — and it is called from seventeen sites,
 * several of them per draw. Every one of those calls used to walk the whole
 * series five more times before any branch had decided which columns it needed.
 *
 * Identity is a sound key because candle arrays are replaced, never mutated:
 * every writer in the app copies first (`pane.candles.slice()`,
 * `[...pane.candles]`) and the arrays handed out here are only ever read —
 * indicators that write a series build their own with `emptySeries()`. A
 * `WeakMap` lets the columns be collected along with the pane that held them.
 */
interface CandleColumnCache {
  closes?: number[];
  highs?: number[];
  lows?: number[];
  volumes?: number[];
  sources?: Map<IndicatorSource, number[]>;
}

const candleColumns = new WeakMap<Candle[], CandleColumnCache>();

const columnsFor = (candles: Candle[]): CandleColumnCache => {
  const existing = candleColumns.get(candles);
  if (existing) return existing;
  const created: CandleColumnCache = {};
  candleColumns.set(candles, created);
  return created;
};

export const getSourceValues = (candles: Candle[], source: IndicatorSource = 'close'): number[] => {
  const columns = columnsFor(candles);
  const sources = (columns.sources ??= new Map<IndicatorSource, number[]>());
  const cached = sources.get(source);
  if (cached) return cached;
  const values = candles.map((candle) => getSourceValue(candle, source));
  sources.set(source, values);
  return values;
};

export const getCandleCloses = (candles: Candle[]): number[] =>
  (columnsFor(candles).closes ??= candles.map((candle) => candle.close));

export const getCandleHighs = (candles: Candle[]): number[] =>
  (columnsFor(candles).highs ??= candles.map((candle) => candle.high));

export const getCandleLows = (candles: Candle[]): number[] =>
  (columnsFor(candles).lows ??= candles.map((candle) => candle.low));

export const getCandleVolumes = (candles: Candle[]): number[] =>
  (columnsFor(candles).volumes ??= candles.map((candle) => candle.volume));

export type Series = Array<number | null>;

export const emptySeries = (length: number): Series => new Array(length).fill(null);

export const simpleMovingAverageValues = (values: number[], period: number): Series => {
  const result = emptySeries(values.length);
  let rollingSum = 0;

  values.forEach((value, index) => {
    rollingSum += value;
    if (index >= period) rollingSum -= values[index - period];
    if (index >= period - 1) result[index] = rollingSum / period;
  });

  return result;
};

export const simpleMovingAverageNullable = (values: Series, period: number): Series => {
  const result = emptySeries(values.length);
  const window: number[] = [];

  values.forEach((value, index) => {
    if (value === null) {
      window.length = 0;
      return;
    }

    window.push(value);
    if (window.length > period) window.shift();
    if (window.length === period) {
      result[index] = window.reduce((sum, item) => sum + item, 0) / period;
    }
  });

  return result;
};

// Pine ta.ema: seeded with SMA(length) on the first complete window.
export const exponentialMovingAverageValues = (values: number[], period: number): Series => {
  const result = emptySeries(values.length);
  const multiplier = 2 / (period + 1);
  let rollingSum = 0;
  let previous: number | null = null;

  values.forEach((value, index) => {
    if (previous === null) {
      rollingSum += value;
      if (index === period - 1) {
        previous = rollingSum / period;
        result[index] = previous;
      }
      return;
    }

    previous = (value - previous) * multiplier + previous;
    result[index] = previous;
  });

  return result;
};

export const exponentialMovingAverageNullable = (values: Series, period: number): Series => {
  const result = emptySeries(values.length);
  const multiplier = 2 / (period + 1);
  let rollingSum = 0;
  let count = 0;
  let previous: number | null = null;

  values.forEach((value, index) => {
    if (value === null) return;

    if (previous === null) {
      rollingSum += value;
      count += 1;
      if (count === period) {
        previous = rollingSum / period;
        result[index] = previous;
      }
      return;
    }

    previous = (value - previous) * multiplier + previous;
    result[index] = previous;
  });

  return result;
};

// Pine ta.rma (Wilder): alpha = 1/length, seeded with SMA.
export const wilderMovingAverageValues = (values: number[], period: number): Series => {
  const result = emptySeries(values.length);
  let rollingSum = 0;
  let previous: number | null = null;

  values.forEach((value, index) => {
    if (previous === null) {
      rollingSum += value;
      if (index === period - 1) {
        previous = rollingSum / period;
        result[index] = previous;
      }
      return;
    }

    previous = (previous * (period - 1) + value) / period;
    result[index] = previous;
  });

  return result;
};

export const wilderMovingAverageNullable = (values: Series, period: number): Series => {
  const result = emptySeries(values.length);
  let rollingSum = 0;
  let count = 0;
  let previous: number | null = null;

  values.forEach((value, index) => {
    if (value === null) return;

    if (previous === null) {
      rollingSum += value;
      count += 1;
      if (count === period) {
        previous = rollingSum / period;
        result[index] = previous;
      }
      return;
    }

    previous = (previous * (period - 1) + value) / period;
    result[index] = previous;
  });

  return result;
};

export const weightedMovingAverageValues = (values: number[], period: number): Series => {
  const result = emptySeries(values.length);
  const denominator = (period * (period + 1)) / 2;

  for (let index = period - 1; index < values.length; index += 1) {
    let weightedSum = 0;
    for (let offset = 0; offset < period; offset += 1) {
      weightedSum += values[index - offset] * (period - offset);
    }
    result[index] = weightedSum / denominator;
  }

  return result;
};

export const weightedMovingAverageNullable = (values: Series, period: number): Series => {
  const result = emptySeries(values.length);
  const denominator = (period * (period + 1)) / 2;

  for (let index = period - 1; index < values.length; index += 1) {
    let weightedSum = 0;
    let valid = true;

    for (let offset = 0; offset < period; offset += 1) {
      const value = values[index - offset];
      if (value === null) {
        valid = false;
        break;
      }
      weightedSum += value * (period - offset);
    }

    if (valid) result[index] = weightedSum / denominator;
  }

  return result;
};

export const calculateMovingAverageValues = (values: number[], period: number, maType: IndicatorMaType): Series =>
  maType === 'SMA' ? simpleMovingAverageValues(values, period) : exponentialMovingAverageValues(values, period);

export const calculateMovingAverageNullable = (values: Series, period: number, maType: IndicatorMaType): Series =>
  maType === 'SMA' ? simpleMovingAverageNullable(values, period) : exponentialMovingAverageNullable(values, period);

export const smoothedAverageBy = (values: number[], period: number, smoothing: IndicatorSmoothingType): Series => {
  if (smoothing === 'SMA') return simpleMovingAverageValues(values, period);
  if (smoothing === 'EMA') return exponentialMovingAverageValues(values, period);
  if (smoothing === 'WMA') return weightedMovingAverageValues(values, period);
  return wilderMovingAverageValues(values, period);
};

export const rollingSumNullable = (values: Series, period: number): Series => {
  const result = emptySeries(values.length);

  for (let index = period - 1; index < values.length; index += 1) {
    let sum = 0;
    let valid = true;

    for (let offset = 0; offset < period; offset += 1) {
      const value = values[index - offset];
      if (value === null) {
        valid = false;
        break;
      }
      sum += value;
    }

    if (valid) result[index] = sum;
  }

  return result;
};

export const rollingSumValues = (values: number[], period: number): Series => {
  const result = emptySeries(values.length);
  let rollingSum = 0;

  values.forEach((value, index) => {
    rollingSum += value;
    if (index >= period) rollingSum -= values[index - period];
    if (index >= period - 1) result[index] = rollingSum;
  });

  return result;
};

export const highestValues = (values: number[], period: number): Series => {
  const result = emptySeries(values.length);

  for (let index = period - 1; index < values.length; index += 1) {
    let highest = -Infinity;
    for (let offset = 0; offset < period; offset += 1) {
      highest = Math.max(highest, values[index - offset]);
    }
    result[index] = highest;
  }

  return result;
};

export const lowestValues = (values: number[], period: number): Series => {
  const result = emptySeries(values.length);

  for (let index = period - 1; index < values.length; index += 1) {
    let lowest = Infinity;
    for (let offset = 0; offset < period; offset += 1) {
      lowest = Math.min(lowest, values[index - offset]);
    }
    result[index] = lowest;
  }

  return result;
};

// Pine ta.stdev default (biased = population stdev).
export const standardDeviationValues = (values: number[], period: number): Series => {
  const result = emptySeries(values.length);

  for (let index = period - 1; index < values.length; index += 1) {
    let mean = 0;
    for (let offset = 0; offset < period; offset += 1) mean += values[index - offset];
    mean /= period;

    let variance = 0;
    for (let offset = 0; offset < period; offset += 1) {
      variance += (values[index - offset] - mean) ** 2;
    }
    result[index] = Math.sqrt(variance / period);
  }

  return result;
};

export const changeValues = (values: number[]): Series =>
  values.map((value, index) => (index > 0 ? value - values[index - 1] : null));

export const trueRangeValues = (candles: Candle[]): number[] =>
  candles.map((candle, index) => {
    const previousClose = candles[index - 1]?.close ?? candle.close;
    return Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previousClose),
      Math.abs(candle.low - previousClose)
    );
  });

export const averageTrueRangeValues = (candles: Candle[], period: number): Series =>
  wilderMovingAverageValues(trueRangeValues(candles), period);

// Pine ta.linreg(source, length, offset): endpoint of the least-squares fit.
export const linearRegressionValues = (values: number[], period: number, offset = 0): Series => {
  const result = emptySeries(values.length);
  const sumX = ((period - 1) * period) / 2;
  const sumXX = ((period - 1) * period * (2 * period - 1)) / 6;

  for (let index = period - 1; index < values.length; index += 1) {
    let sumY = 0;
    let sumXY = 0;
    for (let x = 0; x < period; x += 1) {
      const y = values[index - period + 1 + x];
      sumY += y;
      sumXY += x * y;
    }

    const denominator = period * sumXX - sumX * sumX;
    const slope = denominator === 0 ? 0 : (period * sumXY - sumX * sumY) / denominator;
    const intercept = (sumY - slope * sumX) / period;
    result[index] = intercept + slope * (period - 1 - offset);
  }

  return result;
};

// Pine ta.median uses percentile (nearest rank).
export const medianValues = (values: number[], period: number): Series => {
  const result = emptySeries(values.length);

  for (let index = period - 1; index < values.length; index += 1) {
    const window = values.slice(index - period + 1, index + 1).sort((a, b) => a - b);
    result[index] = window[Math.ceil(period / 2) - 1];
  }

  return result;
};

export const hullMovingAverageValues = (values: number[], period: number): Series => {
  const half = weightedMovingAverageValues(values, Math.max(1, Math.round(period / 2)));
  const full = weightedMovingAverageValues(values, period);
  const diff: Series = values.map((_, index) =>
    half[index] !== null && full[index] !== null ? 2 * half[index] - full[index] : null
  );
  return weightedMovingAverageNullable(diff, Math.max(1, Math.floor(Math.sqrt(period))));
};

export const volumeWeightedMovingAverageValues = (candles: Candle[], source: IndicatorSource, period: number): Series => {
  const priceVolume = candles.map((candle) => getSourceValue(candle, source) * candle.volume);
  const volume = candles.map((candle) => candle.volume);
  const pvSum = rollingSumValues(priceVolume, period);
  const volSum = rollingSumValues(volume, period);

  return candles.map((_, index) => {
    const pv = pvSum[index];
    const vol = volSum[index];
    if (pv === null || vol === null || vol === 0) return null;
    return pv / vol;
  });
};

export const arnaudLegouxMovingAverageValues = (
  values: number[],
  period: number,
  offset: number,
  sigma: number
): Series => {
  const result = emptySeries(values.length);
  const m = offset * (period - 1);
  const s = period / sigma;
  const weights: number[] = [];
  let weightSum = 0;

  for (let i = 0; i < period; i += 1) {
    const weight = Math.exp(-((i - m) ** 2) / (2 * s * s));
    weights.push(weight);
    weightSum += weight;
  }

  for (let index = period - 1; index < values.length; index += 1) {
    let sum = 0;
    for (let i = 0; i < period; i += 1) {
      sum += values[index - (period - 1 - i)] * weights[i];
    }
    result[index] = sum / weightSum;
  }

  return result;
};

export const mcginleyDynamicValues = (values: number[], period: number): Series => {
  const seed = exponentialMovingAverageValues(values, period);
  const result = emptySeries(values.length);
  let previous: number | null = null;

  values.forEach((value, index) => {
    if (previous === null) {
      if (seed[index] !== null) {
        previous = seed[index];
        result[index] = previous;
      }
      return;
    }

    const ratio = previous === 0 ? 1 : value / previous;
    previous = previous + (value - previous) / (period * ratio ** 4);
    result[index] = previous;
  });

  return result;
};

export const calculateBollingerBands = (values: number[], period: number, stdDev: number): { basis: Series; upper: Series; lower: Series; } => {
  const basis = simpleMovingAverageValues(values, period);
  const deviation = standardDeviationValues(values, period);
  const upper: Series = values.map((_, index) =>
    basis[index] !== null && deviation[index] !== null ? basis[index] + deviation[index] * stdDev : null
  );
  const lower: Series = values.map((_, index) =>
    basis[index] !== null && deviation[index] !== null ? basis[index] - deviation[index] * stdDev : null
  );

  return { basis, upper, lower };
};

export const calculateRsiValues = (values: number[], period: number): Series => {
  const gains = values.map((value, index) => (index > 0 ? Math.max(value - values[index - 1], 0) : 0));
  const losses = values.map((value, index) => (index > 0 ? Math.max(values[index - 1] - value, 0) : 0));
  const avgGain = wilderMovingAverageValues(gains.slice(1), period);
  const avgLoss = wilderMovingAverageValues(losses.slice(1), period);
  const result = emptySeries(values.length);

  for (let index = 1; index < values.length; index += 1) {
    const gain = avgGain[index - 1];
    const loss = avgLoss[index - 1];
    if (gain === null || loss === null) continue;
    result[index] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }

  return result;
};

export const rsiNullable = (values: Series, period: number): Series => {
  const result = emptySeries(values.length);
  const compact: Array<{ index: number; value: number }> = [];
  values.forEach((value, index) => {
    if (value !== null) compact.push({ index, value });
  });

  if (compact.length < period + 1) return result;
  const rsi = calculateRsiValues(compact.map((item) => item.value), period);
  rsi.forEach((value, position) => {
    if (value !== null) result[compact[position].index] = value;
  });

  return result;
};

export const calculateStochasticRaw = (
  highs: number[],
  lows: number[],
  closes: number[],
  period: number
): Series => {
  const highest = highestValues(highs, period);
  const lowest = lowestValues(lows, period);

  return closes.map((close, index) => {
    const hh = highest[index];
    const ll = lowest[index];
    if (hh === null || ll === null) return null;
    const range = hh - ll;
    return range === 0 ? null : ((close - ll) / range) * 100;
  });
};

/**
 * The Stochastic oscillator's two plots. `kSmoothing` of 1 leaves the raw %K untouched, which is
 * what the shipped 14/1/3 means: a fast %K and a 3-period %D.
 */
export const calculateStochasticSeries = (
  candles: Candle[],
  period: number,
  kSmoothing: number,
  dSmoothing: number,
): { k: Series; d: Series } => {
  const raw = calculateStochasticRaw(
    getCandleHighs(candles),
    getCandleLows(candles),
    getCandleCloses(candles),
    period,
  );
  const k = simpleMovingAverageNullable(raw, kSmoothing);
  return { k, d: simpleMovingAverageNullable(k, dSmoothing) };
};

/**
 * The Stochastic oscillator applied to an RSI instead of to price. The stochastic window walks the
 * RSI series itself, so it must skip the leading bars the RSI has not filled and abandon any window
 * that still contains one -- an RSI hole is missing information, not a zero.
 */
export const calculateStochasticRsiSeries = (
  values: number[],
  stochasticPeriod: number,
  rsiPeriod: number,
  kSmoothing: number,
  dSmoothing: number,
): { k: Series; d: Series } => {
  const rsi = calculateRsiValues(values, rsiPeriod);
  const stochOfRsi = emptySeries(values.length);

  for (let index = stochasticPeriod - 1; index < values.length; index += 1) {
    const current = rsi[index];
    if (current === null) continue;

    let highest: number | null = null;
    let lowest: number | null = null;
    let valid = true;
    for (let back = 0; back < stochasticPeriod; back += 1) {
      const value = rsi[index - back];
      if (value === null) {
        valid = false;
        break;
      }
      highest = highest === null ? value : Math.max(highest, value);
      lowest = lowest === null ? value : Math.min(lowest, value);
    }
    if (!valid || highest === null || lowest === null) continue;
    const range = highest - lowest;
    stochOfRsi[index] = range === 0 ? null : ((current - lowest) / range) * 100;
  }

  const k = simpleMovingAverageNullable(stochOfRsi, kSmoothing);
  return { k, d: simpleMovingAverageNullable(k, dSmoothing) };
};

/**
 * Commodity Channel Index: how far the source sits from its own average, scaled by the average
 * distance it usually sits from it. Takes a source series rather than candles because the chart
 * lets the user pick one and ships `hlc3`, which is the series the scanner feeds it.
 *
 * A window whose values never leave the average has no distance to scale by; that reads as 0
 * rather than as an infinite deviation, matching the chart and TradingView alike.
 */
export const calculateCommodityChannelIndexValues = (
  values: readonly number[],
  period: number,
): Series => {
  const average = simpleMovingAverageValues(values as number[], period);
  const result = emptySeries(values.length);

  for (let index = period - 1; index < values.length; index += 1) {
    const mean = average[index];
    if (mean === null) continue;

    let deviation = 0;
    for (let offset = 0; offset < period; offset += 1) {
      deviation += Math.abs(values[index - offset] - mean);
    }
    deviation /= period;
    result[index] = deviation === 0 ? 0 : (values[index] - mean) / (0.015 * deviation);
  }

  return result;
};

/**
 * Money Flow Index: an RSI of typical price weighted by volume. A bar whose typical price is
 * unchanged contributes to neither side, which is what keeps a flat session from reading as
 * distribution.
 */
export const calculateMoneyFlowIndexValues = (candles: Candle[], period: number): Series => {
  const typical = candles.map((candle) => (candle.high + candle.low + candle.close) / 3);
  const positiveFlow: number[] = Array.from({ length: candles.length }, () => 0);
  const negativeFlow: number[] = Array.from({ length: candles.length }, () => 0);

  for (let index = 1; index < candles.length; index += 1) {
    const rawFlow = typical[index] * candles[index].volume;
    if (typical[index] > typical[index - 1]) positiveFlow[index] = rawFlow;
    else if (typical[index] < typical[index - 1]) negativeFlow[index] = rawFlow;
  }

  const positiveSum = rollingSumValues(positiveFlow.slice(1), period);
  const negativeSum = rollingSumValues(negativeFlow.slice(1), period);
  const result = emptySeries(candles.length);

  for (let index = 1; index < candles.length; index += 1) {
    const positive = positiveSum[index - 1];
    const negative = negativeSum[index - 1];
    if (positive === null || negative === null) continue;
    result[index] = negative === 0 ? 100 : 100 - 100 / (1 + positive / negative);
  }

  return result;
};

export const calculateVwapValues = (candles: Candle[], source: IndicatorSource): Series => {
  const result = emptySeries(candles.length);
  let sessionKey = '';
  let cumulativePriceVolume = 0;
  let cumulativeVolume = 0;

  candles.forEach((candle, index) => {
    const date = new Date(candle.time);
    const nextSessionKey = `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`;

    if (nextSessionKey !== sessionKey) {
      sessionKey = nextSessionKey;
      cumulativePriceVolume = 0;
      cumulativeVolume = 0;
    }

    cumulativePriceVolume += getSourceValue(candle, source) * candle.volume;
    cumulativeVolume += candle.volume;
    result[index] = cumulativeVolume > 0 ? cumulativePriceVolume / cumulativeVolume : null;
  });

  return result;
};

export const calculateTwapValues = (candles: Candle[]): Series => {
  const result = emptySeries(candles.length);
  let sessionKey = '';
  let cumulative = 0;
  let count = 0;

  candles.forEach((candle, index) => {
    const date = new Date(candle.time);
    const nextSessionKey = `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`;

    if (nextSessionKey !== sessionKey) {
      sessionKey = nextSessionKey;
      cumulative = 0;
      count = 0;
    }

    cumulative += (candle.open + candle.high + candle.low + candle.close) / 4;
    count += 1;
    result[index] = cumulative / count;
  });

  return result;
};

export const calculateAccumulationDistributionValues = (candles: Candle[]): Series => {
  const result = emptySeries(candles.length);
  let runningTotal = 0;

  candles.forEach((candle, index) => {
    const range = candle.high - candle.low;
    const moneyFlowMultiplier = range === 0 ? 0 : (candle.close - candle.low - (candle.high - candle.close)) / range;
    runningTotal += moneyFlowMultiplier * candle.volume;
    result[index] = runningTotal;
  });

  return result;
};

export const calculateMacdSeries = (
  values: number[],
  fastPeriod: number,
  slowPeriod: number,
  signalPeriod: number,
  oscillatorMaType: IndicatorMaType,
  signalMaType: IndicatorMaType
): { macd: Series; signal: Series; histogram: Series; } => {
  const fast = calculateMovingAverageValues(values, fastPeriod, oscillatorMaType);
  const slow = calculateMovingAverageValues(values, slowPeriod, oscillatorMaType);
  const macd: Series = values.map((_, index) =>
    fast[index] !== null && slow[index] !== null ? fast[index] - slow[index] : null
  );
  const signal = calculateMovingAverageNullable(macd, signalPeriod, signalMaType);
  const histogram: Series = macd.map((value, index) =>
    value !== null && signal[index] !== null ? value - signal[index] : null
  );

  return { macd, signal, histogram };
};

export type MacdDivergenceDirection = 'bullish' | 'bearish';

export interface MacdDivergenceSignal {
  direction: MacdDivergenceDirection;
  /** The earlier MACD pivot the divergence is measured from. */
  fromIndex: number;
  fromValue: number;
  /** The confirming MACD pivot; the BUY/SELL badge sits on this bar. */
  toIndex: number;
  toValue: number;
  /** The bar where the pivot's right-hand window closed, so the signal could first be acted on. */
  confirmedIndex: number;
}

interface OscillatorPivot {
  index: number;
  value: number;
}

/**
 * Pine's `ta.pivothigh` / `ta.pivotlow` over a nullable oscillator series, with the same
 * asymmetric comparison `calculatePivotPointsFromSeries` uses on price: ties on the left
 * disqualify a pivot, ties on the right do not. A bar whose window is not fully warmed up
 * yields no pivot rather than a pivot judged against missing values.
 */
const findOscillatorPivots = (
  values: Array<number | null>,
  leftBars: number,
  rightBars: number
): { highs: OscillatorPivot[]; lows: OscillatorPivot[] } => {
  const highs: OscillatorPivot[] = [];
  const lows: OscillatorPivot[] = [];

  for (let index = leftBars; index < values.length - rightBars; index += 1) {
    const value = values[index];
    if (value === null || value === undefined || !Number.isFinite(value)) continue;

    let isHigh = true;
    let isLow = true;

    for (let offset = 1; offset <= leftBars && (isHigh || isLow); offset += 1) {
      const neighbour = values[index - offset];
      if (neighbour === null || neighbour === undefined) {
        isHigh = false;
        isLow = false;
        break;
      }
      if (neighbour >= value) isHigh = false;
      if (neighbour <= value) isLow = false;
    }
    for (let offset = 1; offset <= rightBars && (isHigh || isLow); offset += 1) {
      const neighbour = values[index + offset];
      if (neighbour === null || neighbour === undefined) {
        isHigh = false;
        isLow = false;
        break;
      }
      if (neighbour > value) isHigh = false;
      if (neighbour < value) isLow = false;
    }

    if (isHigh) highs.push({ index, value });
    if (isLow) lows.push({ index, value });
  }

  return { highs, lows };
};

/**
 * Regular MACD/price divergence, following TradingView's Divergence Indicator: each MACD pivot is
 * compared with the immediately preceding pivot of the same kind, and only when the two sit
 * `minLookback`..`maxLookback` bars apart.
 *
 * Bullish (BUY): price cuts a lower low while MACD turns a higher low.
 * Bearish (SELL): price prints a higher high while MACD turns a lower high.
 */
export const calculateMacdDivergenceSignals = (
  candles: Candle[],
  macdLine: Array<number | null>,
  leftBars: number,
  rightBars: number,
  minLookback: number,
  maxLookback: number
): MacdDivergenceSignal[] => {
  const { highs, lows } = findOscillatorPivots(macdLine, leftBars, rightBars);
  const signals: MacdDivergenceSignal[] = [];

  const collect = (
    pivots: OscillatorPivot[],
    direction: MacdDivergenceDirection,
    diverges: (previous: OscillatorPivot, current: OscillatorPivot) => boolean
  ): void => {
    for (let pivot = 1; pivot < pivots.length; pivot += 1) {
      const previous = pivots[pivot - 1];
      const current = pivots[pivot];
      const distance = current.index - previous.index;
      if (distance < minLookback || distance > maxLookback) continue;
      if (!diverges(previous, current)) continue;

      signals.push({
        direction,
        fromIndex: previous.index,
        fromValue: previous.value,
        toIndex: current.index,
        toValue: current.value,
        confirmedIndex: current.index + rightBars,
      });
    }
  };

  collect(lows, 'bullish', (previous, current) => {
    const previousLow = candles[previous.index]?.low;
    const currentLow = candles[current.index]?.low;
    if (previousLow === undefined || currentLow === undefined) return false;
    return current.value > previous.value && currentLow < previousLow;
  });

  collect(highs, 'bearish', (previous, current) => {
    const previousHigh = candles[previous.index]?.high;
    const currentHigh = candles[current.index]?.high;
    if (previousHigh === undefined || currentHigh === undefined) return false;
    return current.value < previous.value && currentHigh > previousHigh;
  });

  return signals.sort((first, second) => first.toIndex - second.toIndex);
};

export const calculateDonchianSeries = (candles: Candle[], period: number): { upper: Series; lower: Series; middle: Series; } => {
  const upper = highestValues(candles.map((candle) => candle.high), period);
  const lower = lowestValues(candles.map((candle) => candle.low), period);
  const middle: Series = candles.map((_, index) =>
    upper[index] !== null && lower[index] !== null ? (upper[index] + lower[index]) / 2 : null
  );

  return { upper, lower, middle };
};

/**
 * Keltner Channels: an EMA basis with an ATR envelope. Extracted from the chart's inline `keltner`
 * case so the scanner reads the same three lines the chart draws.
 */
export const calculateKeltnerSeries = (
  candles: Candle[],
  values: number[],
  period: number,
  atrPeriod: number,
  multiplier: number
): { basis: Series; upper: Series; lower: Series; } => {
  const basis = exponentialMovingAverageValues(values, period);
  const atr = averageTrueRangeValues(candles, atrPeriod);
  return {
    basis,
    upper: combineSeries(basis, atr, (b, a) => b + a * multiplier),
    lower: combineSeries(basis, atr, (b, a) => b - a * multiplier),
  };
};

export const calculateSupertrendSeries = (candles: Candle[], atrPeriod: number, factor: number): { supertrend: Series; direction: (1 | -1 | null)[]; } => {
  const atr = averageTrueRangeValues(candles, atrPeriod);
  const upperBand = emptySeries(candles.length);
  const lowerBand = emptySeries(candles.length);
  const supertrend = emptySeries(candles.length);
  const direction: Array<1 | -1 | null> = new Array(candles.length).fill(null);

  candles.forEach((candle, index) => {
    const atrValue = atr[index];
    const mid = (candle.high + candle.low) / 2;
    let upper = atrValue === null ? null : mid + factor * atrValue;
    let lower = atrValue === null ? null : mid - factor * atrValue;
    const previousClose = candles[index - 1]?.close;
    const previousUpper = upperBand[index - 1] ?? 0;
    const previousLower = lowerBand[index - 1] ?? 0;

    const keepRawLower =
      (lower !== null && lower > previousLower) ||
      (previousClose !== undefined && previousClose < previousLower);
    const keepRawUpper =
      (upper !== null && upper < previousUpper) ||
      (previousClose !== undefined && previousClose > previousUpper);
    if (!keepRawLower) lower = previousLower;
    if (!keepRawUpper) upper = previousUpper;

    upperBand[index] = upper;
    lowerBand[index] = lower;

    let trendDirection: 1 | -1;
    if (atr[index - 1] === null || atr[index - 1] === undefined) {
      trendDirection = 1;
    } else if (supertrend[index - 1] === previousUpper) {
      trendDirection = candle.close > upper! ? -1 : 1;
    } else {
      trendDirection = candle.close < lower! ? 1 : -1;
    }

    supertrend[index] = trendDirection === -1 ? lower : upper;
    direction[index] = trendDirection;
  });

  return { supertrend, direction };
};

export const calculateParabolicSarValues = (
  candles: Candle[],
  start: number,
  increment: number,
  maximum: number
): Series => {
  const result = emptySeries(candles.length);
  if (candles.length < 2) return result;

  let isUptrend = candles[1].close >= candles[0].close;
  let sar = isUptrend ? candles[0].low : candles[0].high;
  let extremePoint = isUptrend ? candles[0].high : candles[0].low;
  let acceleration = start;

  for (let index = 1; index < candles.length; index += 1) {
    const candle = candles[index];
    sar = sar + acceleration * (extremePoint - sar);

    if (isUptrend) {
      sar = Math.min(sar, candles[index - 1].low, candles[index - 2]?.low ?? candles[index - 1].low);
      if (candle.low < sar) {
        isUptrend = false;
        sar = extremePoint;
        extremePoint = candle.low;
        acceleration = start;
      } else if (candle.high > extremePoint) {
        extremePoint = candle.high;
        acceleration = Math.min(maximum, acceleration + increment);
      }
    } else {
      sar = Math.max(sar, candles[index - 1].high, candles[index - 2]?.high ?? candles[index - 1].high);
      if (candle.high > sar) {
        isUptrend = true;
        sar = extremePoint;
        extremePoint = candle.high;
        acceleration = start;
      } else if (candle.low < extremePoint) {
        extremePoint = candle.low;
        acceleration = Math.min(maximum, acceleration + increment);
      }
    }

    result[index] = sar;
  }

  return result;
};

export const calculateVolatilityStopSeries = (
  candles: Candle[],
  source: IndicatorSource,
  period: number,
  multiplier: number
): { stop: Series; direction: (1 | -1 | null)[]; } => {
  const atr = averageTrueRangeValues(candles, period);
  const stop = emptySeries(candles.length);
  const direction: Array<1 | -1 | null> = new Array(candles.length).fill(null);
  let isUptrend = true;
  let max = -Infinity;
  let min = Infinity;
  let currentStop: number | null = null;

  candles.forEach((candle, index) => {
    const src = getSourceValue(candle, source);
    const atrValue = atr[index];
    if (atrValue === null) return;

    const atrM = atrValue * multiplier;

    if (currentStop === null) {
      max = src;
      min = src;
      currentStop = isUptrend ? src - atrM : src + atrM;
      stop[index] = currentStop;
      direction[index] = isUptrend ? 1 : -1;
      return;
    }

    max = Math.max(max, src);
    min = Math.min(min, src);

    if (isUptrend) {
      currentStop = Math.max(currentStop, max - atrM);
      if (src < currentStop) {
        isUptrend = false;
        max = src;
        min = src;
        currentStop = src + atrM;
      }
    } else {
      currentStop = Math.min(currentStop, min + atrM);
      if (src > currentStop) {
        isUptrend = true;
        max = src;
        min = src;
        currentStop = src - atrM;
      }
    }

    stop[index] = currentStop;
    direction[index] = isUptrend ? 1 : -1;
  });

  return { stop, direction };
};

export const calculateIchimokuSeries = (
  candles: Candle[],
  conversionPeriod: number,
  basePeriod: number,
  spanBPeriod: number,
  displacement: number
): { conversion: Series; base: Series; spanA: Series; spanB: Series; lagging: Series; } => {
  const highs = candles.map((candle) => candle.high);
  const lows = candles.map((candle) => candle.low);
  const donchianMiddle = (period: number): Series => {
    const hh = highestValues(highs, period);
    const ll = lowestValues(lows, period);
    return candles.map((_, index) =>
      hh[index] !== null && ll[index] !== null ? (hh[index] + ll[index]) / 2 : null
    );
  };

  const conversion = donchianMiddle(conversionPeriod);
  const base = donchianMiddle(basePeriod);
  const spanBRaw = donchianMiddle(spanBPeriod);
  const shift = Math.max(0, displacement - 1);
  const extendedLength = candles.length + shift;
  const spanA: Series = new Array(extendedLength).fill(null);
  const spanB: Series = new Array(extendedLength).fill(null);
  const lagging: Series = emptySeries(candles.length);

  candles.forEach((candle, index) => {
    if (conversion[index] !== null && base[index] !== null) {
      spanA[index + shift] = (conversion[index] + base[index]) / 2;
    }
    if (spanBRaw[index] !== null) {
      spanB[index + shift] = spanBRaw[index];
    }
    if (index - shift >= 0) {
      lagging[index - shift] = candle.close;
    }
  });

  return { conversion, base, spanA, spanB, lagging };
};

export const calculateAlligatorSeries = (
  candles: Candle[],
  jawPeriod: number,
  jawOffset: number,
  teethPeriod: number,
  teethOffset: number,
  lipsPeriod: number,
  lipsOffset: number
): { jaw: Series; teeth: Series; lips: Series; } => {
  const hl2 = candles.map((candle) => (candle.high + candle.low) / 2);
  const maxOffset = Math.max(jawOffset, teethOffset, lipsOffset);
  const extendedLength = candles.length + maxOffset;
  const shiftSeries = (values: Series, offset: number): Series => {
    const shifted: Series = new Array(extendedLength).fill(null);
    values.forEach((value, index) => {
      if (value !== null) shifted[index + offset] = value;
    });
    return shifted;
  };

  return {
    jaw: shiftSeries(wilderMovingAverageValues(hl2, jawPeriod), jawOffset),
    teeth: shiftSeries(wilderMovingAverageValues(hl2, teethPeriod), teethOffset),
    lips: shiftSeries(wilderMovingAverageValues(hl2, lipsPeriod), lipsOffset),
  };
};

export const calculateDmiSeries = (candles: Candle[], diPeriod: number, adxPeriod: number): { plusDi: Series; minusDi: Series; adx: Series; } => {
  const length = candles.length;
  const plusDm: number[] = new Array(length).fill(0);
  const minusDm: number[] = new Array(length).fill(0);

  for (let index = 1; index < length; index += 1) {
    const upMove = candles[index].high - candles[index - 1].high;
    const downMove = candles[index - 1].low - candles[index].low;
    plusDm[index] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDm[index] = downMove > upMove && downMove > 0 ? downMove : 0;
  }

  const trSmoothed = wilderMovingAverageValues(trueRangeValues(candles), diPeriod);
  const plusSmoothed = wilderMovingAverageValues(plusDm.slice(1), diPeriod);
  const minusSmoothed = wilderMovingAverageValues(minusDm.slice(1), diPeriod);
  const plusDi = emptySeries(length);
  const minusDi = emptySeries(length);
  const dx: Series = emptySeries(length);

  for (let index = 1; index < length; index += 1) {
    const tr = trSmoothed[index];
    const plus = plusSmoothed[index - 1];
    const minus = minusSmoothed[index - 1];
    if (tr === null || plus === null || minus === null || tr === 0) continue;

    const pdi = (100 * plus) / tr;
    const mdi = (100 * minus) / tr;
    plusDi[index] = pdi;
    minusDi[index] = mdi;
    const sum = pdi + mdi;
    dx[index] = sum === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / sum;
  }

  const adx = wilderMovingAverageNullable(dx, adxPeriod);
  return { plusDi, minusDi, adx };
};

/**
 * Pine's `pivothigh`/`pivotlow` over bare high and low series, so a caller that holds no
 * candles — the scanner rebuilding levels from daily bars — runs the very rule the chart draws.
 */
export const calculatePivotPointsFromSeries = (
  highs: readonly number[],
  lows: readonly number[],
  leftBars: number,
  rightBars: number,
): { highs: { index: number; price: number; }[]; lows: { index: number; price: number; }[]; } => {
  const pivotHighs: Array<{ index: number; price: number }> = [];
  const pivotLows: Array<{ index: number; price: number }> = [];

  for (let index = leftBars; index < highs.length - rightBars; index += 1) {
    const high = highs[index];
    const low = lows[index];
    let isPivotHigh = true;
    let isPivotLow = true;

    for (let offset = 1; offset <= leftBars && (isPivotHigh || isPivotLow); offset += 1) {
      if (highs[index - offset] >= high) isPivotHigh = false;
      if (lows[index - offset] <= low) isPivotLow = false;
    }
    for (let offset = 1; offset <= rightBars && (isPivotHigh || isPivotLow); offset += 1) {
      if (highs[index + offset] > high) isPivotHigh = false;
      if (lows[index + offset] < low) isPivotLow = false;
    }

    if (isPivotHigh) pivotHighs.push({ index, price: high });
    if (isPivotLow) pivotLows.push({ index, price: low });
  }

  return { highs: pivotHighs, lows: pivotLows };
};

export const calculatePivotPointsHighLow = (candles: Candle[], leftBars: number, rightBars: number): { highs: { index: number; price: number; }[]; lows: { index: number; price: number; }[]; } =>
  calculatePivotPointsFromSeries(
    candles.map((candle) => candle.high),
    candles.map((candle) => candle.low),
    leftBars,
    rightBars,
  );

export type AutomaticTrendLineKind = 'support' | 'resistance';

export interface AutomaticTrendLineOptions {
  pivotBars: number;
  lookbackBars: number;
  minTouches: number;
  maxLinesPerSide: number;
  atrTolerance: number;
  /** Confirmed touch span in bars; zero retains the automatic minimum. */
  minLengthBars?: number;
  /** Confirmed touch span in bars; zero imposes no maximum. */
  maxLengthBars?: number;
}

export const AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS: AutomaticTrendLineOptions = {
  pivotBars: 5,
  lookbackBars: 750,
  minTouches: 3,
  maxLinesPerSide: 3,
  atrTolerance: 0.35,
  minLengthBars: 0,
  maxLengthBars: 0,
};

export const AUTOMATIC_TREND_LINE_SETTINGS_VERSION = 3;
const AUTOMATIC_TREND_LINE_LEGACY_DEFAULT_LOOKBACK = 250;
const AUTOMATIC_TREND_LINE_LEGACY_DEFAULT_LINES_PER_SIDE = 2;

/**
 * Every bar a chart pane can hold (`MAX_CANDLE_SERIES_LENGTH`), which bounds all three settings
 * measured in bars. The search window resolves to `min(lookbackBars, candles.length)` and a length
 * bound filters spans inside it, so this bounds the request, not the work: the study reads the
 * history it is actually given.
 */
const AUTOMATIC_TREND_LINE_MAX_BARS = 50_000;

export const AUTOMATIC_TREND_LINE_INPUT_LIMITS = {
  pivotBars: { min: 2, max: 20 },
  lookbackBars: { min: 30, max: AUTOMATIC_TREND_LINE_MAX_BARS },
  minTouches: { min: 2, max: 8 },
  maxLinesPerSide: { min: 1, max: 8 },
  atrTolerance: { min: 0.1, max: 3, step: 0.05 },
  minLengthBars: { min: 0, max: AUTOMATIC_TREND_LINE_MAX_BARS, step: 1 },
  maxLengthBars: { min: 0, max: AUTOMATIC_TREND_LINE_MAX_BARS, step: 1 },
} as const;

export const getAutomaticTrendLineMinimumLookbackBars = (
  pivotBars: number,
  minTouches: number,
): number =>
  Math.max(
    AUTOMATIC_TREND_LINE_INPUT_LIMITS.lookbackBars.min,
    pivotBars + 1 + Math.max(pivotBars * 4, (minTouches - 1) * (pivotBars + 2)),
  );

export const normalizeAutomaticTrendLineOptions = (
  options: Partial<AutomaticTrendLineOptions>,
): AutomaticTrendLineOptions => {
  const pivotBars = sanitizePeriod(
    options.pivotBars,
    AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.pivotBars,
    AUTOMATIC_TREND_LINE_INPUT_LIMITS.pivotBars.min,
    AUTOMATIC_TREND_LINE_INPUT_LIMITS.pivotBars.max,
  );
  const minTouches = sanitizePeriod(
    options.minTouches,
    AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.minTouches,
    AUTOMATIC_TREND_LINE_INPUT_LIMITS.minTouches.min,
    AUTOMATIC_TREND_LINE_INPUT_LIMITS.minTouches.max,
  );
  const minLengthBars = sanitizePeriod(
    options.minLengthBars,
    0,
    AUTOMATIC_TREND_LINE_INPUT_LIMITS.minLengthBars.min,
    AUTOMATIC_TREND_LINE_INPUT_LIMITS.minLengthBars.max,
  );
  const requestedMaxLength = sanitizePeriod(
    options.maxLengthBars,
    0,
    AUTOMATIC_TREND_LINE_INPUT_LIMITS.maxLengthBars.min,
    AUTOMATIC_TREND_LINE_INPUT_LIMITS.maxLengthBars.max,
  );
  const maxLengthBars = requestedMaxLength === 0 ? 0 : Math.max(minLengthBars, requestedMaxLength);

  return {
    pivotBars,
    minLengthBars,
    maxLengthBars,
    lookbackBars: sanitizePeriod(
      options.lookbackBars,
      AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.lookbackBars,
      getAutomaticTrendLineMinimumLookbackBars(pivotBars, minTouches),
      AUTOMATIC_TREND_LINE_INPUT_LIMITS.lookbackBars.max,
    ),
    minTouches,
    maxLinesPerSide: sanitizePeriod(
      options.maxLinesPerSide,
      AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.maxLinesPerSide,
      AUTOMATIC_TREND_LINE_INPUT_LIMITS.maxLinesPerSide.min,
      AUTOMATIC_TREND_LINE_INPUT_LIMITS.maxLinesPerSide.max,
    ),
    atrTolerance: sanitizeFloat(
      options.atrTolerance,
      AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.atrTolerance,
      AUTOMATIC_TREND_LINE_INPUT_LIMITS.atrTolerance.min,
      AUTOMATIC_TREND_LINE_INPUT_LIMITS.atrTolerance.max,
    ),
  };
};

/**
 * The study's geometry as the chart stores it: generic `period…` slots, not named options.
 *
 * `defaults` is the `auto-trend-lines` definition's own `defaults`, which every caller already
 * holds; a stored `settings` is sparse, because resetting a study writes `{}` rather than the
 * full set. Kept here beside `normalizeAutomaticTrendLineOptions` so the slot-to-option mapping
 * has one definition -- it was written out by hand at three call sites, and the scanner reading
 * the chart's settings would have made a fourth.
 */
export const automaticTrendLineOptionsFromSettings = (
  settings: IndicatorSettings,
  defaults: IndicatorSettings,
): AutomaticTrendLineOptions =>
  normalizeAutomaticTrendLineOptions({
    pivotBars: settings.period ?? defaults.period,
    lookbackBars: settings.period2 ?? defaults.period2,
    minTouches: settings.period3 ?? defaults.period3,
    maxLinesPerSide: settings.period4 ?? defaults.period4,
    atrTolerance: settings.multiplier ?? defaults.multiplier,
    minLengthBars: settings.automaticTrendLineMinLength ?? defaults.automaticTrendLineMinLength,
    maxLengthBars: settings.automaticTrendLineMaxLength ?? defaults.automaticTrendLineMaxLength,
  });

/**
 * Each step is gated on the version that introduced it, not on "older than current". A blanket
 * check would re-run every earlier promotion on the next version bump and overwrite the value a
 * user deliberately chose in between — the 250-bar lookback someone re-selected after the v2
 * promotion is theirs to keep.
 */
export const migrateAutomaticTrendLineSettings = (
  settings: IndicatorSettings,
): IndicatorSettings => {
  const version = settings.automaticTrendLineVersion ?? 1;
  if (version >= AUTOMATIC_TREND_LINE_SETTINGS_VERSION) {
    return { ...settings };
  }

  return {
    ...settings,
    ...(version < 2 && settings.period2 === AUTOMATIC_TREND_LINE_LEGACY_DEFAULT_LOOKBACK
      ? { period2: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.lookbackBars }
      : {}),
    ...(version < 3 && settings.period4 === AUTOMATIC_TREND_LINE_LEGACY_DEFAULT_LINES_PER_SIDE
      ? { period4: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.maxLinesPerSide }
      : {}),
    automaticTrendLineVersion: AUTOMATIC_TREND_LINE_SETTINGS_VERSION,
  };
};

export const migrateActiveIndicatorSettings = (indicator: ActiveIndicator): ActiveIndicator => ({
  ...indicator,
  settings:
    indicator.definitionId === 'auto-trend-lines'
      ? migrateAutomaticTrendLineSettings(indicator.settings)
      : { ...indicator.settings },
});

export interface AutomaticTrendLine {
  kind: AutomaticTrendLineKind;
  touches: number;
  firstIndex: number;
  lastTouchIndex: number;
  anchorIndices: [number, number];
  slope: number;
  intercept: number;
  score: number;
  values: Array<number | null>;
  /**
   * Price has left the line behind. The structure was intact through every touch and was
   * broken afterwards, recently enough to still describe what price just did, so it stays on
   * the chart as history rather than vanishing the moment it matters most. Nothing that reads
   * these lines as a current boundary -- a scan, an alert -- may count a broken one.
   */
  broken: boolean;
  /** The bar that broke it, or null while it holds. */
  breakIndex: number | null;
}

interface AutomaticTrendLineCandidate extends Omit<AutomaticTrendLine, 'values'> {
  candleTouches: number;
  /** Eighths of the touch span in which a wick came within one ATR of the line. */
  coveredBins: number;
  /** Contacts left after merging those close enough together to be one swing. */
  independentTouches: number;
  /** Price is making a contact with this line at the last candle. */
  live: boolean;
  /**
   * Farther from the last close than the distance bound allows. Drawn only as one rail of a
   * channel whose other rail is drawn: price left it behind together with the rail it broke, so
   * it is still part of the structure the chart is showing.
   */
  distant: boolean;
  shallowPair: boolean;
  moveOrigin: boolean;
  established: boolean;
  currentValue: number;
  medianResidual: number;
  touchSpan: number;
  softSeverity: number;
  touchIndices: number[];
}

const AUTO_TRENDLINE_MAX_PIVOTS_PER_SIDE = 40;
const AUTO_TRENDLINE_RECENT_PIVOTS = 24;
const AUTO_TRENDLINE_ATR_PERIOD = 14;
const AUTO_TRENDLINE_RECOVERY_TOLERANCE_ATR = 0.35;
const AUTO_TRENDLINE_MAX_EXCURSION_ATR = 1.5;
const AUTO_TRENDLINE_MAX_DETACHMENT_ATR = 12;
const AUTO_TRENDLINE_MAX_DETACHED_SHARE = 0.25;
/** A recovered trend must remain a price boundary for most of its history. */
const AUTO_TRENDLINE_MAX_RECOVERED_BREAK_SHARE = 0.1;
/** Share of both touch sets two candidates must agree on to count as one structure. */
const AUTO_TRENDLINE_DUPLICATE_TOUCH_SHARE = 0.6;
const AUTO_TRENDLINE_FAMILY_DEVIATION_ATR = 1.1;
/** Candles price must be holding the line for a contact still in progress to count as a visit. */
const AUTO_TRENDLINE_LIVE_VISIT_BARS = 3;
/**
 * Share of a line's own touch span within which two contacts describe one event. `pivotBars`
 * alone is an absolute bar count, so on a long line two swings a fortnight apart pass as
 * independent confirmation and any two points become a three-touch line. Independence has to be
 * read at the scale of the structure being confirmed as well as at the scale of a swing.
 */
const AUTO_TRENDLINE_INDEPENDENT_TOUCH_SHARE = 0.15;
/**
 * ...and capped there, because the span alone would call a run of genuinely separate swings one
 * event purely for sitting on a long line. Three pivot windows apart is three swings by any
 * reading, however much history the line covers.
 */
const AUTO_TRENDLINE_INDEPENDENT_TOUCH_PIVOTS = 3;
/** Eighths of its span a line must have visited to stand without a matching opposite rail. */
const AUTO_TRENDLINE_MIN_COVERED_BINS = 5;
/** Independent contacts past `minTouches` that stand on their own, whatever the shape around them. */
const AUTO_TRENDLINE_SELF_EVIDENT_TOUCHES = 2;
/**
 * Drift away from price, in ATR across the span, past which a line is fleeing rather than sloping.
 * Below it the path is level enough that its direction is not what is holding price back.
 */
const AUTO_TRENDLINE_FLIGHT_ATR = 1;
/**
 * Rail-width drift, in ATR across the shared span, within which the opposite side is still
 * describing the same channel. A resistance that rises while the lows fall is not a boundary of
 * anything: it runs away from price, which is exactly why nothing ever breaks it.
 */
const AUTO_TRENDLINE_CHANNEL_DRIFT_ATR = 3;
/**
 * Widest-to-narrowest ratio of a channel's width across the shared span of its two rails. Drift
 * in ATR alone reads a broadening wedge on a volatile chart as parallel; a width that grows or
 * shrinks by half across the span is not a channel whatever it measures in ATR.
 */
const AUTO_TRENDLINE_CHANNEL_WIDTH_RATIO = 1.5;
/**
 * How far from the last close a line may be, in ATR, and still be one a reader can see on the
 * same screen as the price. A channel rail is allowed the channel's own width on top of it.
 */
const AUTO_TRENDLINE_REACH_ATR = 6;
/**
 * How long a broken structure stays on the chart, in pivot windows. Scaling this to the line's
 * own span would keep a long structure long after its break stopped being the news -- a
 * ten-month path would hold its exit on screen for a quarter. Recent is recent in swing terms,
 * so it is the same `pivotBars * 4` that sets the shortest span worth drawing at all.
 */
const AUTO_TRENDLINE_BROKEN_AGE_PIVOTS = 4;
/**
 * Share of the contact tolerance a visit still in progress may use. No pivot confirms it, and the
 * band widens with volatility, so a bar that is merely inside a blown-out band is not evidence of
 * anything. Requiring it well inside keeps the rule to price that is genuinely on the line.
 */
const AUTO_TRENDLINE_LIVE_VISIT_BAND = 0.5;
/**
 * Candles that must follow a swing still forming at the right edge before it counts as a contact;
 * the last of them may itself still be forming, as it is for every pivot. The next candle takes
 * out a one-candle turn often enough that counting it drew lines which vanished a bar later; two
 * is the shortest turn that mostly holds.
 */
const AUTO_TRENDLINE_FORMING_CONTACT_BARS = 2;

const medianNumber = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
};

/**
 * Agreement must cover both touch sets: a short local line sharing a few swings with a long
 * structure is not necessarily the same path. Chronological contact arrays allow a linear scan.
 */
const sharedTouchRatio = (
  left: readonly number[],
  right: readonly number[],
  tolerance: number,
): number => {
  const smaller = left.length <= right.length ? left : right;
  const larger = smaller === left ? right : left;
  if (smaller.length === 0) return 0;

  let shared = 0;
  let position = 0;
  for (const index of smaller) {
    while (position < larger.length && larger[position] < index - tolerance) position += 1;
    if (position < larger.length && larger[position] <= index + tolerance) shared += 1;
  }
  return shared / larger.length;
};

const boundAutomaticTrendLinePivots = <T extends { index: number }>(pivots: T[]): T[] => {
  if (pivots.length <= AUTO_TRENDLINE_MAX_PIVOTS_PER_SIDE) return pivots;

  const recent = pivots.slice(-AUTO_TRENDLINE_RECENT_PIVOTS);
  const older = pivots.slice(0, -AUTO_TRENDLINE_RECENT_PIVOTS);
  const olderLimit = AUTO_TRENDLINE_MAX_PIVOTS_PER_SIDE - recent.length;
  const sampledOlder: T[] = [];

  for (let sampleIndex = 0; sampleIndex < olderLimit; sampleIndex += 1) {
    const position =
      olderLimit === 1 ? 0 : Math.round((sampleIndex * (older.length - 1)) / (olderLimit - 1));
    const pivot = older[position];
    if (pivot && sampledOlder[sampledOlder.length - 1]?.index !== pivot.index)
      sampledOlder.push(pivot);
  }

  return [...sampledOlder, ...recent].sort((a, b) => a.index - b.index);
};

/** Finds the extreme starting the latest sequence of lower highs or higher lows. */
const findTrendMoveOrigin = (
  pivots: ReadonlyArray<{ index: number; price: number }>,
  kind: AutomaticTrendLineKind,
): number => {
  let origin = pivots[pivots.length - 1];
  if (!origin) return -1;
  for (let index = pivots.length - 2; index >= 0; index -= 1) {
    const previous = pivots[index];
    if (kind === 'resistance' ? previous.price < origin.price : previous.price > origin.price) break;
    origin = previous;
  }
  return origin.index;
};

/**
 * Finds currently valid support and resistance trend lines from confirmed swing pivots.
 * Every bounded pivot pair proposes an exact line. Independent swings and price integrity
 * establish validity; candle-edge consensus selects one representative per contact family.
 */
export const calculateAutomaticTrendLines = (
  candles: Candle[],
  options: AutomaticTrendLineOptions,
): AutomaticTrendLine[] => {
  const {
    pivotBars,
    lookbackBars,
    minTouches,
    maxLinesPerSide,
    atrTolerance,
    minLengthBars = 0,
    maxLengthBars = 0,
  } = normalizeAutomaticTrendLineOptions(options);
  const windowBars = Math.min(lookbackBars, candles.length);
  // Loading older history must not increase the minimum length of a recent structure.
  const automaticTouchSpan = pivotBars * 4;
  const minimumTouchSpan = minLengthBars || Math.min(automaticTouchSpan, maxLengthBars || Infinity);
  const minimumPairSpan = pivotBars * 2;
  const establishedTouchSpan =
    minLengthBars ||
    Math.min(Math.max(automaticTouchSpan, Math.round(windowBars * 0.1)), maxLengthBars || Infinity);
  const establishedPairSpan = Math.max(
    minimumPairSpan,
    Math.min(Math.round(windowBars * 0.04), establishedTouchSpan),
  );

  if (
    candles.length < pivotBars * 2 + minimumPairSpan + 1 ||
    candles.some(
      (candle) =>
        !Number.isFinite(candle.open) ||
        !Number.isFinite(candle.high) ||
        !Number.isFinite(candle.low) ||
        !Number.isFinite(candle.close) ||
        candle.high < candle.low ||
        candle.low > Math.min(candle.open, candle.close) ||
        candle.high < Math.max(candle.open, candle.close),
    )
  ) {
    return [];
  }

  const lastIndex = candles.length - 1;
  const lookbackStart = Math.max(0, candles.length - lookbackBars);
  const maximumTouchAge = Math.max(pivotBars * 3, Math.round(windowBars * 0.25));
  const trueRanges = trueRangeValues(candles);
  const positiveRanges = trueRanges
    .slice(lookbackStart)
    .filter((value) => Number.isFinite(value) && value > 0);
  const fallbackAtr = Math.max(
    medianNumber(positiveRanges),
    Math.abs(candles[lastIndex].close) * 1e-6,
    1e-8,
  );
  const atrValues = averageTrueRangeValues(
    candles,
    Math.min(AUTO_TRENDLINE_ATR_PERIOD, candles.length),
  );
  const atrAt = (index: number): number => Math.max(atrValues[index] ?? fallbackAtr, 1e-8);
  const toleranceAt = (index: number, projectedPrice: number): number =>
    Math.max(atrAt(index) * atrTolerance, Math.abs(projectedPrice) * 1e-6, 1e-8);
  const lineAt = (candidate: { slope: number; intercept: number }, index: number): number =>
    candidate.intercept + candidate.slope * index;
  const geometryAgrees = (
    left: AutomaticTrendLineCandidate,
    right: AutomaticTrendLineCandidate,
    start: number,
    end: number,
    deviationAtr = 1,
    minimumAgreement = 7,
  ): boolean => {
    // Compare across formation, using volatility at each sample. Today's ATR alone can hide
    // different paths after a volatility spike, or split a single path after volatility falls.
    let nearby = 0;
    for (let sample = 0; sample < 9; sample += 1) {
      const index = Math.round(start + ((end - start) * sample) / 8);
      if (Math.abs(lineAt(left, index) - lineAt(right, index)) <= atrAt(index) * deviationAtr)
        nearby += 1;
    }
    return nearby >= minimumAgreement;
  };
  const compareCandidates = (
    left: AutomaticTrendLineCandidate,
    right: AutomaticTrendLineCandidate,
  ): number => {
    if (right.candleTouches !== left.candleTouches)
      return right.candleTouches - left.candleTouches;
    const scoreDifference = right.score - left.score;
    if (Math.abs(scoreDifference) > 1e-12) return scoreDifference;
    if (right.touches !== left.touches) return right.touches - left.touches;

    const residualDifference = left.medianResidual - right.medianResidual;
    if (Math.abs(residualDifference) > 1e-12) return residualDifference;
    return (
      right.touchSpan - left.touchSpan ||
      right.lastTouchIndex - left.lastTouchIndex ||
      right.anchorIndices[1] - left.anchorIndices[1] ||
      left.anchorIndices[0] - right.anchorIndices[0]
    );
  };
  const pivots = calculatePivotPointsHighLow(candles, pivotBars, pivotBars);
  // Coarser daily pivots expose the weekly-scale move while keeping anchors on actual wicks.
  const majorPivotBars = pivotBars * (inferIntervalMs(candles) < 7 * DAY_MS ? 5 : 1);
  const majorPivots = calculatePivotPointsHighLow(candles, majorPivotBars, majorPivotBars);
  const moveOriginsByKind = {
    resistance: findTrendMoveOrigin(majorPivots.highs, 'resistance'),
    support: findTrendMoveOrigin(majorPivots.lows, 'support'),
  };
  const anchorsByKind: Record<AutomaticTrendLineKind, Array<{ index: number; price: number }>> = {
    resistance: pivots.highs.filter((pivot) => pivot.index >= lookbackStart),
    support: pivots.lows.filter((pivot) => pivot.index >= lookbackStart),
  };
  // Confirmation is counted at half the anchor strength. A hand-drawn line is respected by every
  // swing that turned on it, not only by the ones deep enough to be `pivotBars` pivots: the
  // shallow pullbacks inside a trend are what take a visually three-touch line past the confidence
  // floor. The additional shallow-anchor pass below only fills paths this strict set cannot find.
  const contactBars = Math.max(2, Math.ceil(pivotBars / 2));
  const contacts = calculatePivotPointsHighLow(candles, contactBars, contactBars);
  const contactsByKind: Record<AutomaticTrendLineKind, Array<{ index: number; price: number }>> = {
    resistance: contacts.highs.filter((contact) => contact.index >= lookbackStart),
    support: contacts.lows.filter((contact) => contact.index >= lookbackStart),
  };
  // A contact needs `contactBars` candles after it, so the newest swing stays invisible for that
  // long even once price has visibly turned on the line -- a gap the live visit below does not
  // cover, because price has already left. The swing counts when it is a contact on its left side
  // (the same strict comparison as the pivots) and nothing since has reached past it.
  const findFormingContact = (
    kind: AutomaticTrendLineKind,
  ): { index: number; price: number } | null => {
    const candleEdge = (candle: Candle): number => (kind === 'support' ? candle.low : candle.high);
    const beyond = (price: number, reference: number): boolean =>
      kind === 'support' ? price < reference : price > reference;
    for (
      let index = lastIndex - AUTO_TRENDLINE_FORMING_CONTACT_BARS;
      index > lastIndex - contactBars && index >= Math.max(contactBars, lookbackStart);
      index -= 1
    ) {
      const price = candleEdge(candles[index]);
      let forming = true;
      for (let offset = 1; offset <= contactBars && forming; offset += 1)
        if (!beyond(price, candleEdge(candles[index - offset]))) forming = false;
      for (let later = index + 1; later <= lastIndex && forming; later += 1)
        if (beyond(candleEdge(candles[later]), price)) forming = false;
      if (forming) return { index, price };
    }
    return null;
  };
  const formingContactByKind: Record<
    AutomaticTrendLineKind,
    { index: number; price: number } | null
  > = {
    resistance: findFormingContact('resistance'),
    support: findFormingContact('support'),
  };

  const shallowBars = Math.max(2, Math.floor(pivotBars / 2));
  const shallow = calculatePivotPointsHighLow(candles, shallowBars, shallowBars);
  const shallowByKind = { support: shallow.lows, resistance: shallow.highs };
  const shallowStart = Math.max(
    lookbackStart,
    lastIndex - Math.max(pivotBars * 12, Math.round(windowBars * 0.25)),
  );

  const buildCandidates = (kind: AutomaticTrendLineKind): AutomaticTrendLineCandidate[] => {
    const consensusContacts = contactsByKind[kind];
    const strongAnchors = boundAutomaticTrendLinePivots(anchorsByKind[kind]);
    const origin = anchorsByKind[kind].find((pivot) => pivot.index === moveOriginsByKind[kind]);
    // Keep the move's actual extreme even when historical sampling would skip it.
    if (origin && !strongAnchors.some((pivot) => pivot.index === origin.index))
      strongAnchors.push(origin);
    const strongIndices = new Set(strongAnchors.map((pivot) => pivot.index));
    // Steep trends can have repeated shallow pullbacks without any full-strength pivot. Keep
    // the full confirmation delay and a bounded recent supplement, rather than lowering the
    // configured strength for all historical structures.
    const shallowContacts = shallowByKind[kind].filter(
      (pivot) => pivot.index >= lookbackStart && pivot.index + pivotBars <= lastIndex,
    );
    const extraAnchors = shallowContacts
      .filter((pivot) => !strongIndices.has(pivot.index) && pivot.index >= shallowStart)
      .slice(-AUTO_TRENDLINE_RECENT_PIVOTS);
    const anchorPivots = [...strongAnchors, ...extraAnchors].sort((a, b) => a.index - b.index);
    const candidates: AutomaticTrendLineCandidate[] = [];

    for (let firstAnchor = 0; firstAnchor < anchorPivots.length - 1; firstAnchor += 1) {
      const first = anchorPivots[firstAnchor];

      for (
        let secondAnchor = firstAnchor + 1;
        secondAnchor < anchorPivots.length;
        secondAnchor += 1
      ) {
        const second = anchorPivots[secondAnchor];
        if (second.index - first.index < minimumPairSpan) continue;

        const slope = (second.price - first.price) / (second.index - first.index);
        const intercept = first.price - slope * first.index;
        const currentValue = intercept + slope * lastIndex;
        if (
          !Number.isFinite(slope) ||
          !Number.isFinite(intercept) ||
          !Number.isFinite(currentValue)
        ) {
          continue;
        }

        const shallowPair = !strongIndices.has(first.index) || !strongIndices.has(second.index);
        const moveOrigin =
          moveOriginsByKind[kind] === first.index &&
          (kind === 'resistance' ? slope < 0 : slope > 0);
        // A shallow pivot may define a line only where directional drift is substantial
        // relative to the anchor's volatility; ordinary ranges use the strict pivot set.
        // Drift over one pivot window is the wrong yardstick on its own, because a trend
        // covers the same ground on every timeframe while the lower one spreads it over
        // proportionally more bars and a bar's range shrinks only with the square root of
        // that -- which is how a daily chart loses the rising support its own weekly draws.
        // So the floor applies across the pair, and a line that drifts too gently to clear
        // the per-window bar has to earn it below instead, by never having been broken.
        const driftFloor = atrAt(first.index) * 0.5;
        if (shallowPair && Math.abs(slope) * (second.index - first.index) < driftFloor) continue;
        const gentleDrift = shallowPair && Math.abs(slope) * pivotBars < driftFloor;

        type TouchCluster = {
          endIndex: number;
          startIndex: number;
          representative: { index: number; residual: number };
        };
        const touchClusters: TouchCluster[] = [];

        (shallowPair ? shallowContacts : consensusContacts).forEach((contact) => {
          const projected = intercept + slope * contact.index;
          const residual =
            Math.abs(contact.price - projected) / toleranceAt(contact.index, projected);
          if (residual > 1) return;

          const previousCluster = touchClusters[touchClusters.length - 1];
          if (
            previousCluster &&
            contact.index - (shallowPair ? previousCluster.startIndex : previousCluster.endIndex) <=
              pivotBars + 1
          ) {
            previousCluster.endIndex = contact.index;
            if (
              residual < previousCluster.representative.residual ||
              (residual === previousCluster.representative.residual &&
                contact.index < previousCluster.representative.index)
            ) {
              previousCluster.representative = { index: contact.index, residual };
            }
            return;
          }

          touchClusters.push({
            endIndex: contact.index,
            startIndex: contact.index,
            representative: { index: contact.index, residual },
          });
        });

        // The newest visit can never be a confirmed pivot: the bars that would confirm it have
        // not formed yet. On a weekly chart that costs a line the very contact price is making,
        // while the same structure on a daily chart has bars to spare and keeps it -- which is
        // why the two timeframes disagreed. Only a contact the last candle is still making
        // counts, so this adds what a reader can see happening, never a guess about a swing.
        const confirmedTouches = touchClusters.length;
        const lastCluster = touchClusters[touchClusters.length - 1];
        const lastProjected = intercept + slope * lastIndex;
        const lastPenetration =
          kind === 'support'
            ? lastProjected - candles[lastIndex].low
            : candles[lastIndex].high - lastProjected;
        const lastTolerance = toleranceAt(lastIndex, lastProjected);
        const live = Math.abs(lastPenetration) <= lastTolerance * AUTO_TRENDLINE_LIVE_VISIT_BAND;
        if (lastCluster && live) {
          let visitStart = lastIndex;
          while (visitStart > lastCluster.endIndex + 1) {
            const previous = visitStart - 1;
            const projected = intercept + slope * previous;
            const penetration =
              kind === 'support'
                ? projected - candles[previous].low
                : candles[previous].high - projected;
            if (Math.abs(penetration) > toleranceAt(previous, projected)) break;
            visitStart = previous;
          }
          if (
            visitStart - lastCluster.endIndex > pivotBars + 1 &&
            lastIndex - visitStart + 1 >= AUTO_TRENDLINE_LIVE_VISIT_BARS
          ) {
            touchClusters.push({
              endIndex: lastIndex,
              startIndex: visitStart,
              // Every fit of one path must date this visit identically, or two of them would
              // stop recognising each other as the same structure.
              representative: {
                index: lastIndex,
                residual: Math.abs(lastPenetration) / lastTolerance,
              },
            });
          }
        }

        // ...and the swing that price has already turned on, which a reader counts as a touch while
        // its pivot is still a few candles from confirming. Strict pairs only: the shallow pass
        // keeps the full confirmation delay on purpose. It yields to a live visit, and like one it
        // is left out of `touchIndices`, so duplicate detection still compares confirmed swings.
        const formingContact = formingContactByKind[kind];
        if (
          formingContact &&
          !shallowPair &&
          lastCluster &&
          touchClusters.length === confirmedTouches &&
          formingContact.index - lastCluster.endIndex > pivotBars + 1
        ) {
          const projected = intercept + slope * formingContact.index;
          const residual =
            Math.abs(formingContact.price - projected) /
            toleranceAt(formingContact.index, projected);
          // The last close (still moving while its candle forms) must be clear of the line, or
          // nothing has turned on it yet.
          const lastClearance =
            kind === 'support'
              ? candles[lastIndex].close - lastProjected
              : lastProjected - candles[lastIndex].close;
          if (residual <= 1 && lastClearance > lastTolerance) {
            touchClusters.push({
              endIndex: formingContact.index,
              startIndex: formingContact.index,
              representative: { index: formingContact.index, residual },
            });
          }
        }

        if (touchClusters.length < minTouches) continue;
        const touches = touchClusters.map((cluster) => cluster.representative);
        const firstTouch = touches[0];
        const lastTouch = touches[touches.length - 1];
        const touchSpan = lastTouch.index - firstTouch.index;
        const lastTouchAge = lastIndex - lastTouch.index;
        if (
          touchSpan < minimumTouchSpan ||
          (maxLengthBars > 0 && touchSpan > maxLengthBars) ||
          lastTouchAge > Math.min(maximumTouchAge, Math.max(pivotBars * 3, touchSpan))
        )
          continue;

        // Independence read at the scale of the structure. Two contacts inside a small share of
        // the line's own span are one swing however deep each pivot is, and a line confirmed by
        // one swing plus one distant point is a line through two points: it fits anything.
        const independentSpacing = Math.max(
          pivotBars + 1,
          Math.min(
            Math.round(touchSpan * AUTO_TRENDLINE_INDEPENDENT_TOUCH_SHARE),
            pivotBars * AUTO_TRENDLINE_INDEPENDENT_TOUCH_PIVOTS,
          ),
        );
        let independentTouches = 1;
        let lastIndependentIndex = firstTouch.index;
        for (const touch of touches) {
          if (touch.index - lastIndependentIndex <= independentSpacing) continue;
          independentTouches += 1;
          lastIndependentIndex = touch.index;
        }
        if (independentTouches < minTouches) continue;

        let severitySum = 0;
        let evaluatedBars = 0;
        let candleTouches = 0;
        let detachedBars = 0;
        let consecutiveCloseExcursions = 0;
        let recovered = false;
        let hadBreak = false;
        let breachedBars = 0;
        let invalid = false;
        let breakIndex: number | null = null;
        const coveredBins = new Set<number>();
        const maximumConsecutiveCloseExcursions = Math.min(5, pivotBars);
        // The record of the line while it was still a boundary: every bar before the break in force.
        let held = { hadBreak: false, breachedBars: 0, evaluatedBars: 0 };

        for (let index = firstTouch.index; index <= lastIndex; index += 1) {
          const candle = candles[index];
          let brokeAt: number | null = null;
          if (breakIndex === null) held = { hadBreak, breachedBars, evaluatedBars };
          const projected = intercept + slope * index;
          if (!Number.isFinite(projected)) {
            invalid = true;
            break;
          }

          const atr = atrAt(index);
          const recoveryTolerance = Math.max(
            atr * AUTO_TRENDLINE_RECOVERY_TOLERANCE_ATR,
            Math.abs(projected) * 1e-6,
            1e-8,
          );
          const closePenetration =
            kind === 'support' ? projected - candle.close : candle.close - projected;
          const wickPenetration =
            kind === 'support' ? projected - candle.low : candle.high - projected;
          recovered = closePenetration <= recoveryTolerance;

          // A few endpoint contacts cannot validate a line detached from price for much of
          // its life. Moderate rallies/corrections and long gaps in contacts remain allowed.
          if (
            index <= lastTouch.index &&
            Math.abs(wickPenetration) > AUTO_TRENDLINE_MAX_DETACHMENT_ATR * atr
          )
            detachedBars += 1;

          // Independent confirmed swings establish validity; every wick resting on the path
          // contributes to its consensus, including shallow candles between those swings.
          if (Math.abs(wickPenetration) <= toleranceAt(index, projected)) candleTouches += 1;

          // Where the line has actually governed price. Touch counting says how often price came
          // back; this says whether it kept coming back across the whole life of the line, which
          // is what separates a boundary from two coincidences with a void between them.
          if (index <= lastTouch.index && Math.abs(wickPenetration) <= atr)
            coveredBins.add(
              Math.min(7, Math.floor(((index - firstTouch.index) / Math.max(1, touchSpan)) * 8)),
            );

          if (wickPenetration > AUTO_TRENDLINE_MAX_EXCURSION_ATR * atr) {
            hadBreak = true;
            brokeAt = index;
            if (!moveOrigin) {
              breakIndex = index;
              break;
            }
          }

          consecutiveCloseExcursions =
            closePenetration > recoveryTolerance ? consecutiveCloseExcursions + 1 : 0;
          if (consecutiveCloseExcursions > maximumConsecutiveCloseExcursions) {
            hadBreak = true;
            brokeAt ??= index - consecutiveCloseExcursions + 1;
            if (!moveOrigin) {
              breakIndex = index - consecutiveCloseExcursions + 1;
              break;
            }
          }

          if (wickPenetration > recoveryTolerance) {
            breachedBars += 1;
            severitySum += clampValue((wickPenetration - recoveryTolerance) / atr, 0, 1);
          }

          // Which break is still in force. A path anchored at the move's origin is allowed to
          // trade through itself and come back, so its early breaks are not what the reader is
          // being shown; the one that matters is the first of the run price has not closed back
          // from. Clearing it on recovery is what keeps the age window below meaning "recently",
          // rather than "price has been on the wrong side for months and every bar is a break".
          if (recovered) breakIndex = null;
          else if (brokeAt !== null && breakIndex === null) breakIndex = brokeAt;
          evaluatedBars += 1;
        }

        // A break that comes after the last touch is the structure's history, not a reason it
        // never existed: it held for everything it was fitted to, and then price left it. That
        // exit is the most informative thing on the chart for a while, so the line stays while
        // it is still recent. A break at or before the last touch means the fit was never a
        // boundary, and is rejected exactly as before.
        if (
          breakIndex !== null &&
          (breakIndex <= lastTouch.index ||
            lastIndex - breakIndex > pivotBars * AUTO_TRENDLINE_BROKEN_AGE_PIVOTS)
        )
          continue;
        const broken = breakIndex !== null;
        // A broken line is judged over the life it had before the break: the line price left
        // must be one that would have been drawn the bar before. A path anchored at the move's
        // origin may trade through itself, so read over its whole life it is rejected while it
        // holds for spending weeks under price and accepted the moment it breaks -- a support
        // that first appears as broken describes nothing price ever respected.
        const life = broken ? held : { hadBreak, breachedBars, evaluatedBars };

        if (
          invalid ||
          // The price record is what a gently drifting shallow pair has instead of slope. A
          // break it recovered from would be tolerated on a line two confirmed pivots
          // proposed; here it is the whole difference between a boundary price respected and
          // one of the many near-flat paths this pivot set can always fit through a swing.
          (gentleDrift && hadBreak) ||
          // Recovery only has to be shown by a line still claiming to be a boundary.
          (!broken && hadBreak && !recovered) ||
          (life.hadBreak &&
            life.breachedBars > life.evaluatedBars * AUTO_TRENDLINE_MAX_RECOVERED_BREAK_SHARE) ||
          evaluatedBars === 0 ||
          detachedBars > Math.max(pivotBars * 4, touchSpan * AUTO_TRENDLINE_MAX_DETACHED_SHARE)
        )
          continue;

        const currentClose = candles[lastIndex].close;
        const currentAtr = atrAt(lastIndex);
        const currentExcursionAllowance = AUTO_TRENDLINE_MAX_EXCURSION_ATR * currentAtr;
        // Price standing on the wrong side of a line is what being broken means, so only an
        // unbroken line is held to it. Both are still held to the distance bound: a path price
        // cannot reach from here describes nothing a reader is about to trade.
        if (
          !broken &&
          ((kind === 'support' && currentValue > currentClose + currentExcursionAllowance) ||
            (kind === 'resistance' && currentValue < currentClose - currentExcursionAllowance))
        ) {
          continue;
        }
        // A line still claiming to be a boundary is measured against the quieter of the two
        // volatility regimes, so a calm structure cannot borrow a distance today's noise would
        // excuse. A broken one is read at today's volatility instead: the gap to it is the
        // size of the move that broke it, and only today's ATR says whether that gap is still
        // one a reader can see on the same screen as the price. A path beyond that is not
        // rejected here: it may be the far rail of a channel whose near rail is drawn, which
        // only the selection below can tell once both sides are known.
        const distant =
          Math.abs(currentClose - currentValue) >
          AUTO_TRENDLINE_REACH_ATR *
            (broken ? currentAtr : Math.min(currentAtr, atrAt(lastTouch.index)));

        const medianResidual = medianNumber(touches.map((touch) => touch.residual));
        const softSeverity = severitySum / evaluatedBars;
        const distanceAtr = Math.abs(currentClose - currentValue) / currentAtr;
        const touchQuality = touches.length / (touches.length + minTouches);
        const fitQuality = 1 - clampValue(medianResidual, 0, 1);
        // Duration on a log scale. Linear against half the window, everything a reader actually
        // looks at scores the same near zero once the window is long: at a 15000-bar lookback a
        // 121-bar line and a 169-bar line were 0.16 and 0.23 apart from nothing. What separates
        // structures is how many times longer one is than the shortest line worth drawing.
        const spanQuality = clampValue(
          Math.log(Math.max(1, touchSpan / Math.max(1, minimumTouchSpan))) /
            Math.log(Math.max(2, (windowBars * 0.5) / Math.max(1, minimumTouchSpan))),
          0,
          1,
        );
        // Candle edges resting on the path -- lows for support, highs for resistance. The count
        // a reader makes when they decide a line is real, and the reason a longer line that
        // price keeps returning to outranks a short one fitted through two swings.
        const edgeQuality = clampValue(candleTouches / (minTouches * 4), 0, 1);
        const recencyQuality = Math.exp(-lastTouchAge / Math.max(1, windowBars * 0.15));
        const integrityQuality = Math.exp(-20 * softSeverity);
        const proximityQuality = Math.exp(-Math.max(0, distanceAtr - 0.5) / 2.5);
        const score =
          0.22 * touchQuality +
          0.15 * fitQuality +
          0.22 * spanQuality +
          0.15 * edgeQuality +
          0.1 * recencyQuality +
          0.13 * integrityQuality +
          0.03 * proximityQuality;

        candidates.push({
          kind,
          candleTouches,
          coveredBins: coveredBins.size,
          independentTouches,
          broken,
          breakIndex,
          live,
          distant,
          shallowPair,
          moveOrigin,
          established:
            (!shallowPair || moveOrigin) &&
            second.index - first.index >= establishedPairSpan &&
            touchSpan >= establishedTouchSpan,
          touches: touches.length,
          firstIndex: firstTouch.index,
          lastTouchIndex: lastTouch.index,
          anchorIndices: [first.index, second.index],
          slope,
          intercept,
          score,
          currentValue,
          medianResidual,
          touchSpan,
          softSeverity,
          // Duplicate and family detection compares confirmed swings only: an in-progress visit
          // starts wherever each fit first reached the line, and letting that differ would stop
          // two fits of one path recognising each other.
          touchIndices: touches.slice(0, confirmedTouches).map((touch) => touch.index),
        });
      }
    }

    // The shallow pass fills missing structures; it must not replace an already valid strict
    // fit merely by collecting more low-strength contacts from the same region.
    const strictCandidates = candidates.filter((candidate) => !candidate.shallowPair);
    // ...within the same reach: a far strict fit is not what a near shallow fit is competing with,
    // since only the lines within reach are ever weighed against each other.
    const supportedCandidates = candidates.filter(
      (candidate) =>
        candidate.moveOrigin ||
        !candidate.shallowPair ||
        !strictCandidates.some((existing) => {
          if (existing.distant !== candidate.distant) return false;
          const start = Math.max(candidate.firstIndex, existing.firstIndex);
          const end = Math.min(candidate.lastTouchIndex, existing.lastTouchIndex);
          return (
            end - start >= Math.min(candidate.touchSpan, existing.touchSpan) * 0.5 &&
            geometryAgrees(candidate, existing, start, end)
          );
        }),
    );
    return supportedCandidates.sort(compareCandidates);
  };

  const candidatesByKind: Record<AutomaticTrendLineKind, AutomaticTrendLineCandidate[]> = {
    resistance: buildCandidates('resistance'),
    support: buildCandidates('support'),
  };

  /**
   * The slope the opposite side is drawing over the same stretch: a Theil-Sen median of the
   * pairwise slopes between its contacts, so one spike inside the span cannot rotate the answer
   * the way a least-squares fit would.
   */
  const oppositeSlope = (candidate: AutomaticTrendLineCandidate): number | null => {
    const contacts = boundAutomaticTrendLinePivots(
      contactsByKind[candidate.kind === 'resistance' ? 'support' : 'resistance'].filter(
        (contact) =>
          contact.index >= candidate.firstIndex && contact.index <= candidate.lastTouchIndex,
      ),
    );
    const slopes: number[] = [];
    for (let left = 0; left < contacts.length; left += 1) {
      for (let right = left + 1; right < contacts.length; right += 1) {
        const run = contacts[right].index - contacts[left].index;
        if (run > 0) slopes.push((contacts[right].price - contacts[left].price) / run);
      }
    }
    return slopes.length === 0 ? null : medianNumber(slopes);
  };

  /**
   * Every gate above proves a line by what did not happen to it: price never got through. That
   * proof is only worth something for a path price can reach. A resistance that rises, or a
   * support that falls, retreats from the very candles it claims to cap or hold, so it survives
   * the integrity test by being irrelevant, and there is nothing further up this function that
   * can ever reject it. Without a floor here `maxLinesPerSide` is a quota to fill rather than a
   * cap: when the real structure breaks, its slots go to whatever geometry is left over.
   *
   * So a fleeing line has to show what the others get for free -- that it governed price across
   * its own span, or that it is one rail of a channel the other side is drawing too. A path that
   * shows neither is not a boundary with a direction; a horizontal level is the honest form of
   * that, and the volume S/R study already draws those.
   */
  const admitted = (candidate: AutomaticTrendLineCandidate): boolean => {
    const flight =
      ((candidate.kind === 'resistance' ? candidate.slope : -candidate.slope) *
        candidate.touchSpan) /
      atrAt(candidate.lastTouchIndex);
    // A falling resistance or a rising support is pressed against price and breaks when it fails,
    // so not being broken is real evidence. So is a path level enough that its slope is not what
    // price is respecting.
    if (flight < AUTO_TRENDLINE_FLIGHT_ATR) return true;
    // Enough separate swings turned on it that nothing else has to vouch for the line. The floor
    // is about three-contact fits, where two anchors and one coincidence are the whole case.
    if (candidate.independentTouches >= minTouches + AUTO_TRENDLINE_SELF_EVIDENT_TOUCHES)
      return true;
    if (candidate.coveredBins >= AUTO_TRENDLINE_MIN_COVERED_BINS) return true;
    const opposite = oppositeSlope(candidate);
    if (opposite === null) return false;
    return (
      (Math.abs(candidate.slope - opposite) * candidate.touchSpan) /
        atrAt(candidate.lastTouchIndex) <=
      AUTO_TRENDLINE_CHANNEL_DRIFT_ATR
    );
  };

  const selectDistinctCandidates = (
    kind: AutomaticTrendLineKind,
    candidates: AutomaticTrendLineCandidate[],
  ): AutomaticTrendLineCandidate[] => {
    const retained: AutomaticTrendLineCandidate[] = [];
    const currentThreshold = Math.max(0.5 * atrAt(lastIndex), 1e-8);
    const remaining = new Set(candidates);
    const duplicate = (
      candidate: AutomaticTrendLineCandidate,
      existing: AutomaticTrendLineCandidate,
    ): boolean => {
      const comparisonSpan = Math.min(
        Math.floor(windowBars / 2),
        candidate.touchSpan,
        existing.touchSpan,
      );
      const olderIndex = Math.max(lookbackStart, lastIndex - comparisonSpan);
      if (
        Math.abs(candidate.currentValue - existing.currentValue) <= currentThreshold &&
        Math.abs(lineAt(candidate, olderIndex) - lineAt(existing, olderIndex)) <= currentThreshold
      ) {
        return true;
      }

      const sharedStart = Math.max(candidate.firstIndex, existing.firstIndex);
      const sharedEnd = Math.min(candidate.lastTouchIndex, existing.lastTouchIndex);
      const sharedLength = sharedEnd - sharedStart;
      if (
        sharedLength >= Math.max(candidate.touchSpan, existing.touchSpan) * 0.5 &&
        geometryAgrees(candidate, existing, sharedStart, sharedEnd)
      )
        return true;

      // Geometry alone misses anchor pairs fitted through different swings on the same path.
      const sharedSpan =
        Math.min(candidate.lastTouchIndex, existing.lastTouchIndex) -
        Math.max(candidate.firstIndex, existing.firstIndex);
      return (
        sharedSpan >= Math.max(candidate.touchSpan, existing.touchSpan) / 2 &&
        sharedTouchRatio(candidate.touchIndices, existing.touchIndices, pivotBars) >=
          AUTO_TRENDLINE_DUPLICATE_TOUCH_SHARE
      );
    };

    for (const candidate of candidates) {
      if (!remaining.delete(candidate)) continue;
      const family = [candidate];
      const eligible = new Set(
        [...remaining].filter((other) => {
          const sharedSpan =
            Math.min(candidate.lastTouchIndex, other.lastTouchIndex) -
            Math.max(candidate.firstIndex, other.firstIndex);
          return (
            sharedSpan >= Math.max(candidate.touchSpan, other.touchSpan) / 2 &&
            sharedTouchRatio(candidate.touchIndices, other.touchIndices, pivotBars * 2) > 0
          );
        }),
      );
      // A suppressed pair can bridge alternate fits of the winning path. Each member must
      // overlap a winner's two-sided swing window, so a chain cannot swallow a separate shelf.
      for (let index = 0; index < family.length; index += 1) {
        for (const other of index === 0 ? remaining : eligible) {
          if (!remaining.has(other)) continue;
          if (!duplicate(family[index], other)) continue;
          remaining.delete(other);
          eligible.delete(other);
          family.push(other);
        }
      }
      // Alternate fits of one path are one structure, and which of them is drawn is the whole
      // question a reader sees. Candle edges alone answer it with the count a line collects by
      // riding price, which favours a steep fit through a region price has since left over the
      // boundary price is on now. A contact in progress settles that between fits of one path,
      // while leaving the choice between different paths to their own evidence.
      // ...and among fits of one path, whether price is still respecting it is the thing the
      // reader most needs the drawn line to answer, so a fit price has already left cannot speak
      // for a path other fits show intact.
      const holding = family.filter((member) => !member.broken);
      const pool = holding.length > 0 ? holding : family;
      const seed = pool.includes(candidate) ? candidate : pool[0];
      const representative =
        pool.find((member) => member.live && member.touches >= seed.touches) ?? seed;
      retained.push({
        ...representative,
        established: family.some((member) => member.established),
      });
    }

    // Candle consensus chooses the representative. Reserve capacity for established paths
    // before adding newly discoverable short/shallow structures; within each group, quality
    // favors relevant recent evidence. Explicit length bounds can select either scale. A broken
    // structure never takes a slot from a line still holding: it is what price just left.
    const admissible = retained.filter(admitted);
    const ranked = admissible.sort(
      (left, right) =>
        Number(left.broken) - Number(right.broken) ||
        Number(right.established) - Number(left.established) ||
        right.score - left.score ||
        right.candleTouches - left.candleTouches,
    );
    if (ranked.length < 2) return ranked;
    // Prefer the move origin only when both swing and candle-edge evidence support the change.
    // Within one validity class: promoting a broken path over a line price is still respecting
    // would undo the ordering above, which is the whole guarantee that a structure price has
    // left never takes a slot from one it has not.
    let primary = ranked[0];
    for (const candidate of ranked) {
      if (
        candidate.broken === primary.broken &&
        candidate.moveOrigin &&
        Number(candidate.established) >= Number(primary.established) &&
        candidate.touches >= primary.touches &&
        candidate.touchSpan >= primary.touchSpan &&
        candidate.candleTouches > primary.candleTouches
      )
        primary = candidate;
    }
    ranked.splice(ranked.indexOf(primary), 1);
    ranked.unshift(primary);

    // Alternate fits may miss one another's strict contacts. Compare their shared swings
    // with each candle's own ATR, without widening discovery or changing an isolated fit.
    const familyContacts = new Map(
      admissible.map((candidate) => [
        candidate,
        contactsByKind[kind]
          .filter(
            (contact) =>
              contact.index >= candidate.firstIndex &&
              atrValues[contact.index] !== null &&
              Math.abs(contact.price - lineAt(candidate, contact.index)) <=
                atrAt(contact.index) * AUTO_TRENDLINE_FAMILY_DEVIATION_ATR,
          )
          .map((contact) => contact.index),
      ]),
    );
    const sameFormation = (
      left: AutomaticTrendLineCandidate,
      right: AutomaticTrendLineCandidate,
    ): boolean => {
      // Consolidation replaces one drawn line with another, so it must never hand a reader a
      // path price has left in place of one it is still respecting. Whatever their geometry, a
      // broken fit and a holding fit are not answering the same question.
      if (left.broken !== right.broken) return false;
      if (Math.sign(left.slope) !== Math.sign(right.slope)) return false;
      if (Math.min(left.touchSpan, right.touchSpan) < Math.max(left.touchSpan, right.touchSpan) / 2)
        return false;
      const leftContacts = familyContacts.get(left) ?? [];
      const rightContacts = familyContacts.get(right) ?? [];
      if (leftContacts.length < minTouches || rightContacts.length < minTouches) return false;
      const start = Math.max(leftContacts[0], rightContacts[0]);
      const end = Math.min(
        leftContacts[leftContacts.length - 1],
        rightContacts[rightContacts.length - 1],
      );
      const span = Math.max(
        leftContacts[leftContacts.length - 1] - leftContacts[0],
        rightContacts[rightContacts.length - 1] - rightContacts[0],
      );
      const shared =
        (sharedTouchRatio(leftContacts, rightContacts, pivotBars) *
          Math.max(leftContacts.length, rightContacts.length)) /
        Math.min(leftContacts.length, rightContacts.length);
      const sharedStart = leftContacts.find(
        (index) =>
          index >= start && rightContacts.some((other) => Math.abs(index - other) <= pivotBars),
      );
      return (
        end - start >= span / 2 &&
        shared >= AUTO_TRENDLINE_DUPLICATE_TOUCH_SHARE &&
        sharedStart !== undefined &&
        geometryAgrees(left, right, sharedStart, end, AUTO_TRENDLINE_FAMILY_DEVIATION_ATR, 9)
      );
    };
    const merged = new Map<AutomaticTrendLineCandidate, AutomaticTrendLineCandidate>();
    const byOrigin = [...admissible].sort((left, right) => {
      const leftOrigin = candles[left.anchorIndices[0]];
      const rightOrigin = candles[right.anchorIndices[0]];
      return kind === 'support'
        ? leftOrigin.low - rightOrigin.low
        : rightOrigin.high - leftOrigin.high;
    });
    for (const candidate of byOrigin) {
      if (merged.has(candidate)) continue;
      const candidateContacts = familyContacts.get(candidate) ?? [];
      merged.set(candidate, candidate);
      for (const other of admissible) {
        if (merged.has(other)) continue;
        const otherContacts = familyContacts.get(other) ?? [];
        if (candidateContacts.length < otherContacts.length) continue;
        if (
          candidateContacts[candidateContacts.length - 1] < otherContacts[otherContacts.length - 1]
        )
          continue;
        if (sameFormation(candidate, other)) merged.set(other, candidate);
      }
    }
    // Consolidation reduces the chosen lines; freed slots must not introduce weaker paths.
    return [
      ...new Set(
        ranked.slice(0, maxLinesPerSide).map((candidate) => merged.get(candidate) ?? candidate),
      ),
    ];
  };

  const nearByKind: Record<AutomaticTrendLineKind, AutomaticTrendLineCandidate[]> = {
    resistance: candidatesByKind.resistance.filter((candidate) => !candidate.distant),
    support: candidatesByKind.support.filter((candidate) => !candidate.distant),
  };
  const drawnNearByKind: Record<AutomaticTrendLineKind, AutomaticTrendLineCandidate[]> = {
    resistance: selectDistinctCandidates('resistance', nearByKind.resistance),
    support: selectDistinctCandidates('support', nearByKind.support),
  };

  /**
   * The drawn rail on the other side that this line runs parallel to: over at least half the
   * longer span, with rail width drifting no more than the channel bound across the shared
   * stretch. A channel is one structure. When price leaves it through one rail, the other is
   * not a level price failed at, only one it is now far from -- and it is what the reader
   * needs on the chart to see the channel that just broke, so the distance bound that keeps a
   * stale level from reviving does not apply to it while its partner is drawn.
   */
  const channelRail = (
    candidate: AutomaticTrendLineCandidate,
    rails: readonly AutomaticTrendLineCandidate[],
  ): AutomaticTrendLineCandidate | null => {
    for (const rail of rails) {
      const start = Math.max(candidate.firstIndex, rail.firstIndex);
      const end = Math.min(candidate.lastTouchIndex, rail.lastTouchIndex);
      const shared = end - start;
      if (shared < Math.max(candidate.touchSpan, rail.touchSpan) * 0.5) continue;
      if (
        (Math.abs(candidate.slope - rail.slope) * shared) / atrAt(end) >
        AUTO_TRENDLINE_CHANNEL_DRIFT_ATR
      )
        continue;
      const widthAtStart = Math.abs(lineAt(rail, start) - lineAt(candidate, start));
      const widthAtEnd = Math.abs(lineAt(rail, end) - lineAt(candidate, end));
      if (
        Math.max(widthAtStart, widthAtEnd) >
        Math.min(widthAtStart, widthAtEnd) * AUTO_TRENDLINE_CHANNEL_WIDTH_RATIO
      )
        continue;
      // Within reach of the near rail: its own distance budget plus the channel's width. The
      // near rail is read at today's volatility, so the far one is too.
      if (
        Math.abs(candles[lastIndex].close - candidate.currentValue) >
        AUTO_TRENDLINE_REACH_ATR * atrAt(lastIndex) + widthAtEnd
      )
        continue;
      return rail;
    }
    return null;
  };

  /**
   * Rails only fill the slots the near lines left free, and are selected among themselves: the
   * lines within reach are the chart's answer already, and letting a far rail into their
   * families would change which of them is drawn.
   */
  const selectWithChannelRails = (kind: AutomaticTrendLineKind): AutomaticTrendLineCandidate[] => {
    const drawn = drawnNearByKind[kind];
    if (drawn.length >= maxLinesPerSide) return drawn;
    const drawnOpposite = drawnNearByKind[kind === 'resistance' ? 'support' : 'resistance'];
    const rails = candidatesByKind[kind].flatMap((candidate) => {
      if (!candidate.distant) return [];
      const rail = channelRail(candidate, drawnOpposite);
      if (!rail) return [];
      // A channel breaks as one structure: the rail price left behind carries the break of
      // the rail price went through, so both age out together and neither is a boundary a
      // scan may count as still in force.
      return [
        candidate.broken || !rail.broken
          ? candidate
          : { ...candidate, broken: true, breakIndex: rail.breakIndex },
      ];
    });
    if (rails.length === 0) return drawn;
    return [
      ...drawn,
      ...selectDistinctCandidates(kind, rails).slice(0, maxLinesPerSide - drawn.length),
    ];
  };

  return [...selectWithChannelRails('resistance'), ...selectWithChannelRails('support')].map(
    (candidate) => {
      const values = emptySeries(candles.length);
      for (let index = candidate.firstIndex; index <= lastIndex; index += 1) {
        values[index] = lineAt(candidate, index);
      }

      return {
        kind: candidate.kind,
        touches: candidate.touches,
        firstIndex: candidate.firstIndex,
        lastTouchIndex: candidate.lastTouchIndex,
        anchorIndices: candidate.anchorIndices,
        slope: candidate.slope,
        intercept: candidate.intercept,
        score: candidate.score,
        values,
        broken: candidate.broken,
        breakIndex: candidate.breakIndex,
      };
    },
  );
};

export interface VolumeSupportResistanceLevel {
  price: number;
  score: number;
  kind: 'support' | 'resistance';
  touches: number;
  turnover: number;
  /** 0-1 agreement with Fibonacci levels of the window's significant swings. */
  fibConfluence: number;
  firstIndex: number;
  lastIndex: number;
  /**
   * The band's share of every dollar traded in the window. Unlike `score`'s turnover term this is
   * an absolute fraction rather than a ratio to the busiest level here, so it is comparable
   * between symbols and between timeframes -- which is what the zone layer ranks on.
   */
  volumeShare: number;
  /** Share of the window's bars that entered the band at all. */
  occupancy: number;
  /** Bars since the band was last visited. */
  restBars: number;
  /** Closes straight through the band per touch. A zone price slices through is not a level. */
  failureRate: number;
  /** The most decisive departure from the band after a touch, in ATR. */
  rejection: number;
}

export interface VolumeSupportResistanceOptions {
  pivotBars: number;
  mergePercent: number;
  maxLevels: number;
  minScore: number;
  lookbackBars: number;
  fibWeight: number;
}

/** Shared computational defaults used by both the chart catalog and the scanner. */
export const VOLUME_SUPPORT_RESISTANCE_DEFAULTS = {
  pivotBars: 10,
  maxLevels: 8,
  minScore: 1,
  lookbackBars: 300,
  mergePercent: 0.5,
  fibWeightPercent: 30,
} as const;

/** The six settings a trader dials, in the order the chart's own Inputs dialog renders them. */
export interface VolumeZoneOptions {
  pivotBars: number;
  maxLevels: number;
  minScore: number;
  lookbackBars: number;
  /** Dialled as a percentage; the engine takes `fibWeight` in 0-1, so every caller divides. */
  fibWeightPercent: number;
  mergePercent: number;
}

/**
 * The bounds the chart's settings dialog already enforces on these six inputs, restated once so
 * the scanner can hold every geometry the study can.
 *
 * They are the composition `renderIndicator` applies before calling the engine: `sanitizePeriod`'s
 * generic 1-500 for the four period slots, `sanitizeFloat(…, 0.01, 100)` for `percent`, and the
 * `vwsr` branch's own `sanitizeFloat(…, 0, 100)` for `multiplier`. Matching them exactly is the
 * point: a filter seeded from the trader's chart must never be clamped into a geometry the chart
 * is not drawing, which is the failure the scanner's trend-line settings exist to remove.
 *
 * The engine's own effective ceilings are narrower and deliberately not repeated here -- it
 * rounds and clamps `maxLevels` to 20 and `minScore` to 10 internally, and a level set's window
 * to 20-5000 bars per timeframe. Enforcing them twice would refuse values the chart accepts.
 *
 * Key order is the suffix order, so a stored column key reads in the dialog's order.
 */
export const VOLUME_ZONE_INPUT_LIMITS = {
  pivotBars: { min: 1, max: 500, step: 1 },
  maxLevels: { min: 1, max: 500, step: 1 },
  minScore: { min: 1, max: 500, step: 1 },
  lookbackBars: { min: 1, max: 500, step: 1 },
  fibWeightPercent: { min: 0, max: 100, step: 0.1 },
  mergePercent: { min: 0.01, max: 100, step: 0.01 },
} as const;

export type VolumeZoneOptionKey = keyof typeof VOLUME_ZONE_INPUT_LIMITS;

/** The four slots the dialog renders as whole numbers; the other two are free floats. */
const VOLUME_ZONE_INTEGER_KEYS: readonly VolumeZoneOptionKey[] = [
  'pivotBars',
  'maxLevels',
  'minScore',
  'lookbackBars',
];

export const isVolumeZoneIntegerOption = (key: VolumeZoneOptionKey): boolean =>
  VOLUME_ZONE_INTEGER_KEYS.includes(key);

/** Total function: an absent or unreadable field falls back to the shipped default. */
export const normalizeVolumeZoneOptions = (
  options: Partial<VolumeZoneOptions>,
): VolumeZoneOptions => ({
  pivotBars: sanitizePeriod(
    options.pivotBars,
    VOLUME_SUPPORT_RESISTANCE_DEFAULTS.pivotBars,
    VOLUME_ZONE_INPUT_LIMITS.pivotBars.min,
    VOLUME_ZONE_INPUT_LIMITS.pivotBars.max,
  ),
  maxLevels: sanitizePeriod(
    options.maxLevels,
    VOLUME_SUPPORT_RESISTANCE_DEFAULTS.maxLevels,
    VOLUME_ZONE_INPUT_LIMITS.maxLevels.min,
    VOLUME_ZONE_INPUT_LIMITS.maxLevels.max,
  ),
  minScore: sanitizePeriod(
    options.minScore,
    VOLUME_SUPPORT_RESISTANCE_DEFAULTS.minScore,
    VOLUME_ZONE_INPUT_LIMITS.minScore.min,
    VOLUME_ZONE_INPUT_LIMITS.minScore.max,
  ),
  lookbackBars: sanitizePeriod(
    options.lookbackBars,
    VOLUME_SUPPORT_RESISTANCE_DEFAULTS.lookbackBars,
    VOLUME_ZONE_INPUT_LIMITS.lookbackBars.min,
    VOLUME_ZONE_INPUT_LIMITS.lookbackBars.max,
  ),
  fibWeightPercent: sanitizeFloat(
    options.fibWeightPercent,
    VOLUME_SUPPORT_RESISTANCE_DEFAULTS.fibWeightPercent,
    VOLUME_ZONE_INPUT_LIMITS.fibWeightPercent.min,
    VOLUME_ZONE_INPUT_LIMITS.fibWeightPercent.max,
  ),
  mergePercent: sanitizeFloat(
    options.mergePercent,
    VOLUME_SUPPORT_RESISTANCE_DEFAULTS.mergePercent,
    VOLUME_ZONE_INPUT_LIMITS.mergePercent.min,
    VOLUME_ZONE_INPUT_LIMITS.mergePercent.max,
  ),
});

/**
 * The `period…`/`percent`/`multiplier` slots of the `sr-volume` study, resolved into named options.
 *
 * This is the mapping the *scanner* reads a saved study through; the chart's own `vwsr` branch in
 * `app/procharts/lib/indicators.ts` still writes it out inline, so the two are kept in step by the
 * clamps in `VOLUME_ZONE_INPUT_LIMITS` being exactly the ones that branch applies, not by there
 * being one copy. Collapsing the chart onto this function would make it one, and is the obvious
 * next tidy -- it was left alone here because it is the chart's render path.
 *
 * Stored settings are sparse (resetting a study writes `{}`), so every slot falls back to the
 * definition's own defaults before normalizing.
 */
export const volumeZoneOptionsFromSettings = (
  settings: IndicatorSettings,
  defaults: IndicatorSettings,
): VolumeZoneOptions =>
  normalizeVolumeZoneOptions({
    pivotBars: settings.period ?? defaults.period,
    maxLevels: settings.period2 ?? defaults.period2,
    minScore: settings.period3 ?? defaults.period3,
    lookbackBars: settings.period4 ?? defaults.period4,
    fibWeightPercent: settings.multiplier ?? defaults.multiplier,
    mergePercent: settings.percent ?? defaults.percent,
  });

const SR_MAX_LEVELS = 20;
const SR_TOUCH_CAP = 5;
const SR_REJECTION_CAP = 4;
const SR_ATR_PERIOD = 14;
const SR_MIN_LOOKBACK = 20;
const SR_MAX_LOOKBACK = 5000;
const SR_MAX_PROFILE_BINS = 400;
const SR_MAX_VOLUME_NODES = 40;
const SR_NODE_NEIGHBOURHOOD = 2;
// Profile bins are deliberately several merge-distances wide. At one merge-distance a bin is
// the same order as the tick step, so whether a bin catches one price or two is decided by
// where its edge happens to fall — a 100% ripple of pure alignment noise that reads as a
// volume node. Wider bins catch several steps each, so the same off-by-one moves them by a
// quarter. Node prices lose no useful accuracy: the cluster centre is recomputed as a
// volume-weighted mean and turnover is re-measured around it.
const SR_PROFILE_BIN_MULTIPLE = 4;
// Ratios traders actually watch, and how much authority each carries. The three middle
// retracements are the ones price respects most often; the shallow and deep pair and the
// extensions matter, but less.
const SR_FIB_RETRACEMENTS = [
  { ratio: 0.236, weight: 0.6 },
  { ratio: 0.382, weight: 1 },
  { ratio: 0.5, weight: 1 },
  { ratio: 0.618, weight: 1 },
  { ratio: 0.786, weight: 0.6 },
];
const SR_FIB_EXTENSIONS = [
  { ratio: 1.272, weight: 0.8 },
  { ratio: 1.618, weight: 0.8 },
];
// Agreement worth this much stacked weight counts as fully confirmed.
const SR_FIB_SATURATION = 1.6;
// Confluence above this reads as confirmed, and the level's badge says so.
export const SR_FIB_CONFIRMED = 0.3;
// Legs smaller than this share of the widest one are noise inside a bigger move.
const SR_MIN_SWING_SHARE = 0.2;
const SR_MAX_FIB_LEVELS = 80;
// Fibonacci agrees with a level when it lands this many merge-distances from it. Matching on
// the merge band alone is far too strict — on MU the 0.382 retracement of the dominant swing
// sits 1.4% from the 942 level, which is real confluence a 0.5% band would throw away.
const SR_FIB_TOLERANCE_MULTIPLE = 3;
// Two levels closer than this multiple of the merge distance are one zone as far as the eye
// is concerned. A broad consolidation puts a local maximum in nearly every profile bin, so
// without suppression a single zone can eat every slot as a ladder of near-identical lines
// and push the levels a trader actually wants off the chart.
const SR_DISPLAY_SEPARATION = 3;

// Traded value rather than share count. A symbol that has moved 10x trades far fewer shares
// at the top than at the bottom, so ranking levels by share volume makes the prices it left
// behind look an order of magnitude more important than where it is actually trading now.
const barTurnover = (candle: Candle, price: number): number => Math.max(candle.volume, 0) * price;

// High-volume nodes of the window's volume profile — the prices where business was actually
// done. These are candidate levels in their own right, because swing pivots are structurally
// NOT where volume sits: a pivot is the extreme of a swing, while volume piles up in the
// middle of the consolidations between swings. On real data (MU daily) not one of the six
// heaviest volume nodes had a pivot within 1% of it, so a pivot-only candidate set can never
// surface the levels this indicator claims to rank.
//
// Bins are geometric, so one bin means the same percentage move at $10 and at $1,000.
const volumeProfileNodes = (candles: Candle[], tolerance: number): { price: number; weight: number; }[] => {
  let low = Infinity;
  let high = -Infinity;
  candles.forEach((candle) => {
    if (candle.low < low) low = candle.low;
    if (candle.high > high) high = candle.high;
  });
  if (!(low > 0) || !(high > low)) return [];

  const span = Math.log(high / low);
  const binCount = clampValue(
    Math.round(span / Math.log1p(tolerance * SR_PROFILE_BIN_MULTIPLE)),
    1,
    SR_MAX_PROFILE_BINS
  );
  const binWidth = span / binCount;
  const binOf = (price: number): number => clampValue(Math.floor(Math.log(price / low) / binWidth), 0, binCount - 1);
  const priceOf = (bin: number): number => low * Math.exp(binWidth * (bin + 0.5));

  const profile = new Array<number>(binCount).fill(0);
  candles.forEach((candle) => {
    const first = binOf(candle.low);
    const last = binOf(candle.high);
    const shares = Math.max(candle.volume, 0) / (last - first + 1);
    for (let bin = first; bin <= last; bin += 1) profile[bin] += shares * priceOf(bin);
  });

  // Smooth before looking for peaks. Bin edges do not line up with a symbol's tick grid, so
  // neighbouring bins catch different numbers of ticks and the raw profile is jagged even
  // where price traded perfectly evenly; every one of those aliasing ripples would otherwise
  // register as its own level.
  const smoothed = profile.map((value, bin) => {
    const before = bin > 0 ? profile[bin - 1] : value;
    const after = bin < binCount - 1 ? profile[bin + 1] : value;
    return (before + value + after) / 3;
  });

  // Peaks only, and only ones that stand above the average bin. Testing a bin against its two
  // immediate neighbours with `>=` is not enough: on a flat profile every bin passes, they all
  // become candidates, and because neighbouring bins sit exactly one merge-distance apart they
  // chain-merge into a single meaningless level at the midpoint of the range. Requiring a peak
  // over a wider neighbourhood, strictly above the average, means a featureless profile
  // correctly yields nothing and the pivots carry the indicator on their own.
  const average = smoothed.reduce((sum, value) => sum + value, 0) / binCount;
  const nodes: Array<{ price: number; weight: number }> = [];
  for (let bin = 0; bin < binCount; bin += 1) {
    const value = smoothed[bin];
    if (!(value > average)) continue;

    let isPeak = true;
    for (let offset = 1; offset <= SR_NODE_NEIGHBOURHOOD && isPeak; offset += 1) {
      if (bin - offset >= 0 && smoothed[bin - offset] > value) isPeak = false;
      if (bin + offset < binCount && smoothed[bin + offset] > value) isPeak = false;
    }
    // Strict on the left so a plateau of equal bins contributes one node, not one per bin.
    if (isPeak && (bin === 0 || smoothed[bin - 1] < value)) nodes.push({ price: priceOf(bin), weight: profile[bin] });
  }

  return nodes.sort((a, b) => b.weight - a.weight).slice(0, SR_MAX_VOLUME_NODES);
};

// Retracement and extension levels of every significant swing in the window.
//
// These earn their place twice over. As candidates they cover ground neither other source
// can reach: a fast impulse leaves no pivot and no volume node anywhere in the middle of its
// range, yet price routinely turns at its retracements. MU's 471 -> 1255 run is exactly that
// shape, and its 0.236 retracement lands at 1070 — inside the 1000-1150 gap that pivots and
// volume nodes both left empty. As confirmation they lift levels that independent evidence
// already supports, which is the whole point of confluence: a price that is at once heavily
// traded and a golden-ratio retracement of the dominant swing is a far better level than
// either signal alone.
//
// Swings are chained from the confirmed pivots this indicator already has, deliberately not
// from calculateZigZagSeries: that helper deadlocks on exactly the charts this matters for.
// Once it records a pivot its extreme index only advances when a fresh extreme prints, so a
// reversal inside `depth` bars followed by a trend away leaves the separation check
// permanently unsatisfiable. On MU's window it stops after four pivots at bar 59 of 300 and
// never sees the run to 1255 at all.
const fibonacciLevels = (
  window: Candle[],
  highs: Array<{ index: number; price: number }>,
  lows: Array<{ index: number; price: number }>
): Array<{ price: number; weight: number }> => {
  const marks = [
    ...highs.map((pivot) => ({ ...pivot, isHigh: true })),
    ...lows.map((pivot) => ({ ...pivot, isHigh: false })),
  ].sort((a, b) => a.index - b.index);
  if (marks.length === 0) return [];

  // Collapse runs of the same kind down to the most extreme of the run, so the chain
  // alternates high, low, high and every consecutive pair is a genuine impulse leg.
  const chain: typeof marks = [];
  marks.forEach((mark) => {
    const previous = chain[chain.length - 1];
    if (previous && previous.isHigh === mark.isHigh) {
      if (mark.isHigh ? mark.price > previous.price : mark.price < previous.price) {
        chain[chain.length - 1] = mark;
      }
      return;
    }
    chain.push(mark);
  });

  // The leg in progress has no confirmed pivot to close it yet, but its retracements are the
  // ones price is trading against right now — so close it with the running extreme since the
  // last pivot, which is what drawing the tool by hand would do.
  const tail = chain[chain.length - 1];
  let running = tail.isHigh ? Infinity : -Infinity;
  let runningIndex = -1;
  for (let index = tail.index + 1; index < window.length; index += 1) {
    const candidate = tail.isHigh ? window[index].low : window[index].high;
    if (tail.isHigh ? candidate < running : candidate > running) {
      running = candidate;
      runningIndex = index;
    }
  }
  if (runningIndex >= 0) chain.push({ index: runningIndex, price: running, isHigh: !tail.isHigh });
  if (chain.length < 2) return [];

  let widest = 0;
  for (let index = 1; index < chain.length; index += 1) {
    widest = Math.max(widest, Math.abs(chain[index].price - chain[index - 1].price));
  }
  if (!(widest > 0)) return [];

  const levels: Array<{ price: number; weight: number }> = [];
  for (let index = 1; index < chain.length; index += 1) {
    const from = chain[index - 1].price;
    const to = chain[index].price;
    const move = to - from;
    // A leg's authority scales with its size, so the dominant swing's ratios outrank those of
    // the small legs sitting inside it, and the smallest legs are dropped as noise.
    const scale = Math.abs(move) / widest;
    if (scale < SR_MIN_SWING_SHARE) continue;
    SR_FIB_RETRACEMENTS.forEach(({ ratio, weight }) =>
      levels.push({ price: to - move * ratio, weight: weight * scale })
    );
    SR_FIB_EXTENSIONS.forEach(({ ratio, weight }) =>
      levels.push({ price: from + move * ratio, weight: weight * scale })
    );
  }

  return levels
    .filter((level) => level.price > 0 && Number.isFinite(level.price))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, SR_MAX_FIB_LEVELS);
};

// Volume-weighted support and resistance, confirmed against Fibonacci.
//
// Candidate levels come from three sources that cover each other's blind spots: confirmed swing
// pivots (which catch spike highs and lows that little volume ever traded at) and high-volume
// nodes of the volume profile (which catch consolidations price never pivoted out of). MU ran
// 471 -> 1255 without printing a single 10-bar pivot, so on pivots alone there was no
// candidate within 400 points of the price — the level a trader sees at 800 could not be
// drawn at any score.
//
// Candidates are clustered into price bands and each band is rated 1-10. Turnover carries
// half the weight, as asked; the other half separates a level retested five times from a
// single fat bar. Highs and lows cluster together on purpose, so a broken resistance that
// later holds as support stays one level — the band is classified against the last close.
//
// Only the last `lookbackBars` are considered. Running over everything loaded is actively
// wrong: on a chart holding decades of history the heaviest bands sit at prices the symbol
// left behind long ago, so the strongest-rated levels would all be untradeable. A bounded
// window also keeps turnover comparable between the levels being ranked against each other.
export const calculateVolumeSupportResistance = (
  candles: Candle[],
  { pivotBars, mergePercent, maxLevels, minScore, lookbackBars, fibWeight }: VolumeSupportResistanceOptions
): VolumeSupportResistanceLevel[] => {
  const lookback = clampValue(Math.round(lookbackBars), SR_MIN_LOOKBACK, SR_MAX_LOOKBACK);
  const offset = Math.max(0, candles.length - lookback);
  const window = offset > 0 ? candles.slice(offset) : candles;
  const barCount = window.length;
  if (barCount < pivotBars * 2 + 2) return [];

  const tolerance = mergePercent / 100;
  const fibShare = clampValue(fibWeight, 0, 1);
  const { highs, lows } = calculatePivotPointsHighLow(window, pivotBars, pivotBars);

  // ATR comes from the full history so the window's opening bars have a warmed-up unit.
  const atr = averageTrueRangeValues(candles, SR_ATR_PERIOD);
  const fibs = fibShare > 0 ? fibonacciLevels(window, highs, lows) : [];

  // Pivots and volume nodes are weighted in traded value, so the cluster centre settles where
  // the business was. A node aggregating fifty bars outweighs a single pivot bar, which is the
  // intent: the level belongs at the volume, not on the wick that happened to reach furthest.
  //
  // Fibonacci is deliberately NOT a candidate source. Letting ratios open levels of their own
  // was tried and reverted: in any range-bound market the mid-range retracements collect more
  // turnover than either genuine turn, because price crosses the middle of a range twice per
  // cycle and only reaches its edges once. On an even oscillation between 100 and 119.5 the
  // ratios in between measured 2774 against 2364 at the actual high, so no turnover test can
  // separate a ratio price paused at from one it merely passes through. Ratios confirm what
  // volume and pivots already found; they do not get to invent structure of their own.
  const candidates = [
    ...highs.map((pivot) => ({ price: pivot.price, weight: barTurnover(window[pivot.index], pivot.price) })),
    ...lows.map((pivot) => ({ price: pivot.price, weight: barTurnover(window[pivot.index], pivot.price) })),
    ...volumeProfileNodes(window, tolerance),
  ].sort((a, b) => a.price - b.price);
  if (candidates.length === 0) return [];

  const lastClose = window[barCount - 1].close;

  // Agglomerate the price-sorted candidates while the next one sits within the merge distance
  // of the running centre.
  type Cluster = { weight: number; weighted: number; priceSum: number; count: number };
  const centerOf = (cluster: Cluster): number =>
    cluster.weight > 0 ? cluster.weighted / cluster.weight : cluster.priceSum / cluster.count;

  const clusters: Cluster[] = [];
  candidates.forEach((candidate) => {
    const current = clusters[clusters.length - 1];
    const center = current ? centerOf(current) : 0;

    if (current && center > 0 && (candidate.price - center) / center <= tolerance) {
      current.weight += candidate.weight;
      current.weighted += candidate.price * candidate.weight;
      current.priceSum += candidate.price;
      current.count += 1;
      return;
    }

    clusters.push({
      weight: candidate.weight,
      weighted: candidate.price * candidate.weight,
      priceSum: candidate.price,
      count: 1,
    });
  });

  const halfLife = Math.max(20, barCount / 4);

  const measured = clusters.map((cluster) => {
    const center = centerOf(cluster);
    const bandTop = center * (1 + tolerance);
    const bandBottom = center * (1 - tolerance);

    // Independent agreement from Fibonacci, over a looser band than the one used to measure
    // turnover. Ratios of different legs landing together stack, so a price that retraces one
    // swing and extends another counts twice.
    const fibReach = center * tolerance * SR_FIB_TOLERANCE_MULTIPLE;
    let fibAgreement = 0;
    fibs.forEach((level) => {
      if (Math.abs(level.price - center) <= fibReach) fibAgreement += level.weight;
    });
    const fibConfluence = Math.min(fibAgreement / SR_FIB_SATURATION, 1);

    let turnover = 0;
    let touches = 0;
    let rejection = 0;
    let previousTouch = -Infinity;
    let firstVisit = -1;
    let lastVisit = -1;
    let barsInBand = 0;
    let closesThrough = 0;

    for (let index = 0; index < barCount; index += 1) {
      const candle = window[index];
      // A close on each side of the band on consecutive bars is price cutting straight through it.
      if (index > 0) {
        const previousClose = window[index - 1].close;
        if (
          (previousClose < bandBottom && candle.close > bandTop) ||
          (previousClose > bandTop && candle.close < bandBottom)
        ) {
          closesThrough += 1;
        }
      }
      if (candle.high < bandBottom || candle.low > bandTop) continue;
      barsInBand += 1;

      // Turnover that actually traded inside the band, prorated by how much of the bar's range
      // overlaps it, so one wide-range bar cannot donate its full volume to every level it spans.
      const range = candle.high - candle.low;
      const overlap = Math.min(candle.high, bandTop) - Math.max(candle.low, bandBottom);
      const share = range > 0 ? Math.min(Math.max(overlap, 0) / range, 1) : 1;
      turnover += barTurnover(candle, center) * share;

      if (firstVisit < 0) firstVisit = index;
      lastVisit = index;

      // A touch is any bar entering the band, not only a pivot landing in it: a level price
      // respected without printing a swing still counts. Under the pivot-only rule every level
      // on real data came back with exactly one touch, which made this term dead weight.
      // Visits closer together than the pivot lookback are one visit, so chop is not five.
      if (index - previousTouch < pivotBars) continue;
      previousTouch = index;
      touches += 1;

      const unit = atr[offset + index];
      if (unit === null || !(unit > 0)) continue;

      // How decisively price left, in ATR. Direction comes from which side the bar closed.
      const limit = Math.min(barCount - 1, index + pivotBars);
      let away: number;
      if (candle.close >= center) {
        let peak = candle.high;
        for (let step = index + 1; step <= limit; step += 1) peak = Math.max(peak, window[step].high);
        away = peak - center;
      } else {
        let trough = candle.low;
        for (let step = index + 1; step <= limit; step += 1) trough = Math.min(trough, window[step].low);
        away = center - trough;
      }
      rejection = Math.max(rejection, away / unit);
    }

    return {
      price: center,
      turnover,
      touches,
      rejection,
      fibConfluence,
      firstVisit,
      lastVisit,
      barsInBand,
      closesThrough,
    };
  });

  // Denominator for the absolute volume share. Bar turnover is priced at the bar's midpoint so a
  // level's share is not inflated simply by sitting high on a chart that has trended a long way.
  const windowTurnover = window.reduce(
    (total, candle) => total + barTurnover(candle, (candle.high + candle.low) / 2),
    0,
  );

  const maxTurnover = measured.reduce((peak, level) => Math.max(peak, level.turnover), 0);
  const floorScore = clampValue(Math.round(minScore), 1, 10);

  const ranked = measured
    .filter((level) => level.firstVisit >= 0)
    .map((level): VolumeSupportResistanceLevel => {
      const turnoverScore = maxTurnover > 0 ? level.turnover / maxTurnover : 0;
      const touchScore = Math.min(level.touches, SR_TOUCH_CAP) / SR_TOUCH_CAP;
      // Back to full-history indices, which is what the renderer draws against.
      const lastIndex = offset + level.lastVisit;
      const recencyScore = Math.pow(0.5, (candles.length - 1 - lastIndex) / halfLife);
      const rejectionScore = Math.min(level.rejection, SR_REJECTION_CAP) / SR_REJECTION_CAP;
      const evidence =
        0.5 * turnoverScore + 0.2 * touchScore + 0.15 * recencyScore + 0.15 * rejectionScore;
      // Fibonacci confirms rather than creates. Applying it as a multiplier means a level the
      // other evidence already backs gets a real lift, while a ratio sitting in dead space
      // gains almost nothing — which is what "confirmation" has to mean if the score is to
      // stay honest about volume being the thing being measured.
      const rating = Math.min(evidence * (1 + fibShare * level.fibConfluence), 1);

      return {
        price: level.price,
        score: clampValue(Math.round(1 + 9 * rating), 1, 10),
        kind: level.price > lastClose ? 'resistance' : 'support',
        touches: level.touches,
        turnover: level.turnover,
        fibConfluence: level.fibConfluence,
        firstIndex: offset + level.firstVisit,
        lastIndex,
        rejection: level.rejection,
        volumeShare: windowTurnover > 0 ? level.turnover / windowTurnover : 0,
        occupancy: barCount > 0 ? level.barsInBand / barCount : 0,
        restBars: barCount - 1 - level.lastVisit,
        failureRate: level.touches > 0 ? level.closesThrough / level.touches : 0,
      };
    })
    .filter((level) => level.score >= floorScore)
    .sort((a, b) => b.score - a.score || b.turnover - a.turnover);

  // Take the strongest levels, skipping any that would land on top of one already taken, so
  // `Max levels` means that many *distinct* zones rather than that many lines.
  const limit = clampValue(Math.round(maxLevels), 1, SR_MAX_LEVELS);
  const separation = tolerance * SR_DISPLAY_SEPARATION;
  const selected: VolumeSupportResistanceLevel[] = [];
  const sides = [
    ranked.filter((level) => level.kind === 'resistance'),
    ranked.filter((level) => level.kind === 'support'),
  ];
  const cursors = [0, 0];

  const takeFrom = (side: number): boolean => {
    while (cursors[side] < sides[side].length) {
      const level = sides[side][cursors[side]];
      cursors[side] += 1;
      // Only ever grows, so a level crowded now stays crowded — skip it for good.
      const crowded = selected.some((kept) => Math.abs(kept.price - level.price) / level.price <= separation);
      if (!crowded) {
        selected.push(level);
        return true;
      }
    }
    return false;
  };

  // Alternate sides so the chart answers both questions a trader is asking — what is overhead,
  // and what would catch a fall. Ranking purely by score buries the nearest support under a
  // stack of resistance whenever price has just run up into a heavily traded zone. Whichever
  // side runs out hands its remaining slots to the other.
  let side = 0;
  while (selected.length < limit) {
    if (!takeFrom(side) && !takeFrom(1 - side)) break;
    side = 1 - side;
  }

  return selected.sort((a, b) => b.price - a.price);
};

export const calculateZigZagSeries = (candles: Candle[], deviationPercent: number, depth: number): Series => {
  const values = emptySeries(candles.length);
  if (candles.length < 2) return values;

  type Pivot = { index: number; price: number; isHigh: boolean };
  const pivots: Pivot[] = [];
  let direction: 1 | -1 = candles[1].close >= candles[0].close ? 1 : -1;
  let extremeIndex = 0;
  let extremePrice = direction === 1 ? candles[0].high : candles[0].low;

  for (let index = 1; index < candles.length; index += 1) {
    const candle = candles[index];

    if (direction === 1) {
      if (candle.high >= extremePrice) {
        extremePrice = candle.high;
        extremeIndex = index;
        continue;
      }

      const retrace = ((extremePrice - candle.low) / extremePrice) * 100;
      if (retrace >= deviationPercent && index - extremeIndex >= 1 && (pivots.length === 0 || extremeIndex - pivots[pivots.length - 1].index >= depth)) {
        pivots.push({ index: extremeIndex, price: extremePrice, isHigh: true });
        direction = -1;
        extremePrice = candle.low;
        extremeIndex = index;
      }
    } else {
      if (candle.low <= extremePrice) {
        extremePrice = candle.low;
        extremeIndex = index;
        continue;
      }

      const retrace = ((candle.high - extremePrice) / extremePrice) * 100;
      if (retrace >= deviationPercent && index - extremeIndex >= 1 && (pivots.length === 0 || extremeIndex - pivots[pivots.length - 1].index >= depth)) {
        pivots.push({ index: extremeIndex, price: extremePrice, isHigh: false });
        direction = 1;
        extremePrice = candle.high;
        extremeIndex = index;
      }
    }
  }

  pivots.forEach((pivot) => {
    values[pivot.index] = pivot.price;
  });
  if (extremeIndex > 0 && values[extremeIndex] === null) {
    values[extremeIndex] = extremePrice;
  }

  return values;
};

type PivotAnchor = 'day' | 'month' | 'year';

const getPivotAnchorKey = (time: number, anchor: PivotAnchor): string => {
  const date = new Date(time);
  if (anchor === 'day') return `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`;
  if (anchor === 'month') return `${date.getUTCFullYear()}-${date.getUTCMonth()}`;
  return `${date.getUTCFullYear()}`;
};

export const calculatePivotPointsStandard = (candles: Candle[], intervalMs: number): { p: Series; r1: Series; s1: Series; r2: Series; s2: Series; r3: Series; s3: Series; } => {
  const anchor: PivotAnchor = intervalMs < DAY_MS ? 'day' : intervalMs < 7 * DAY_MS ? 'month' : 'year';
  const length = candles.length;
  const levels = {
    p: emptySeries(length),
    r1: emptySeries(length),
    s1: emptySeries(length),
    r2: emptySeries(length),
    s2: emptySeries(length),
    r3: emptySeries(length),
    s3: emptySeries(length),
  };

  let currentKey = '';
  let periodHigh = 0;
  let periodLow = 0;
  let periodClose = 0;
  let hasPrevious = false;
  let prevHigh = 0;
  let prevLow = 0;
  let prevClose = 0;

  candles.forEach((candle, index) => {
    const key = getPivotAnchorKey(candle.time, anchor);

    if (key !== currentKey) {
      if (currentKey !== '') {
        prevHigh = periodHigh;
        prevLow = periodLow;
        prevClose = periodClose;
        hasPrevious = true;
      }
      currentKey = key;
      periodHigh = candle.high;
      periodLow = candle.low;
    } else {
      periodHigh = Math.max(periodHigh, candle.high);
      periodLow = Math.min(periodLow, candle.low);
    }
    periodClose = candle.close;

    if (!hasPrevious) return;

    const p = (prevHigh + prevLow + prevClose) / 3;
    const range = prevHigh - prevLow;
    levels.p[index] = p;
    levels.r1[index] = 2 * p - prevLow;
    levels.s1[index] = 2 * p - prevHigh;
    levels.r2[index] = p + range;
    levels.s2[index] = p - range;
    levels.r3[index] = prevHigh + 2 * (p - prevLow);
    levels.s3[index] = prevLow - 2 * (prevHigh - p);
  });

  return levels;
};

export const inferIntervalMs = (candles: Candle[]): number => {
  if (candles.length < 2) return 60 * 1000;
  const diffs: number[] = [];
  for (let index = 1; index < Math.min(candles.length, 50); index += 1) {
    const diff = candles[index].time - candles[index - 1].time;
    if (diff > 0) diffs.push(diff);
  }
  if (diffs.length === 0) return 60 * 1000;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
};

export const combineSeries = (a: Series, b: Series, combine: (x: number, y: number) => number): Series =>
  a.map((value, index) => {
    const other = b[index];
    return value !== null && other !== null ? combine(value, other) : null;
  });

export const mapSeries = (a: Series, map: (x: number) => number): Series =>
  a.map((value) => (value !== null ? map(value) : null));

export const subtractSeries = (a: Series, b: Series): Series => combineSeries(a, b, (x, y) => x - y);

// Symmetrical weighted MA used by RVGI: (x + 2x[1] + 2x[2] + x[3]) / 6.
export const symmetricalWeightedValues = (values: number[]): Series =>
  values.map((_, index) => {
    if (index < 3) return null;
    return (values[index - 3] + 2 * values[index - 2] + 2 * values[index - 1] + values[index]) / 6;
  });

export const percentRankValues = (values: Series, period: number): Series => {
  const result = emptySeries(values.length);

  for (let index = 0; index < values.length; index += 1) {
    const current = values[index];
    if (current === null || index < period) continue;

    let count = 0;
    let valid = true;
    for (let offset = 1; offset <= period; offset += 1) {
      const past = values[index - offset];
      if (past === null) {
        valid = false;
        break;
      }
      if (past <= current) count += 1;
    }
    if (valid) result[index] = (count / period) * 100;
  }

  return result;
};

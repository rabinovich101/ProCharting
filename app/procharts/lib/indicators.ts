import { calculateMacdFourBarDivergenceEvents, runProScriptIndicator } from './strategy';

// TradingView-style indicator engine: types, math, definitions, and series computation.
// Formulas follow the published TradingView/Pine v5 reference implementations.

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type IndicatorPaneKind = 'price' | 'volume' | 'oscillator';
export type IndicatorSource = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'ohlc4';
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
  | 'zigzag'
  | 'fractals'
  | 'alligator'
  | 'linreg-channel'
  | 'vwap'
  | 'twap'
  | 'rsi'
  | 'macd'
  | 'macd-divergence'
  | 'macd-four-bar-divergence'
  | 'stochastic'
  | 'stoch-rsi'
  | 'smi'
  | 'cmo'
  | 'momentum'
  | 'roc'
  | 'dpo'
  | 'ppo'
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
  fillColor?: string;
  histogramPositiveColor?: string;
  histogramNegativeColor?: string;
  automaticTrendLineVersion?: number;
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
  visible: boolean;
  settings: IndicatorSettings;
  proScript?: {
    scriptId: string;
    title: string;
    source: string;
    pane: Exclude<IndicatorPaneKind, 'volume'>;
  };
}

export type IndicatorLineStyle = 'line' | 'step' | 'dots' | 'cross';

export interface IndicatorLineSeries {
  label: string;
  color: string;
  values: Array<number | null>;
  /** Keep this series available to fills without drawing or exposing it as an indicator value. */
  hidden?: boolean;
  style?: IndicatorLineStyle;
  lineWidth?: number;
  colors?: Array<string | null>;
  connectNulls?: boolean;
  /** Break the stroke before this index, so no segment joins it to the previous point. */
  breakBefore?: boolean[];
}

export interface IndicatorMarker {
  index: number;
  /** The pane's own value space: a price on price panes, the oscillator value on oscillator panes. */
  price: number;
  shape: 'triangleUp' | 'triangleDown' | 'cross' | 'label';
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
}

export const INDICATOR_SOURCE_OPTIONS: IndicatorSource[] = ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4'];
export const INDICATOR_MA_TYPE_OPTIONS: IndicatorMaType[] = ['EMA', 'SMA'];
export const INDICATOR_SMOOTHING_OPTIONS: IndicatorSmoothingType[] = ['RMA', 'SMA', 'EMA', 'WMA'];

const DAY_MS = 24 * 60 * 60 * 1000;

const clampValue = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export const sanitizePeriod = (value: number | undefined, fallback: number, min = 1, max = 500) => {
  if (value === undefined || Number.isNaN(value)) return fallback;
  return clampValue(Math.round(value), min, max);
};

export const sanitizeFloat = (value: number | undefined, fallback: number, min: number, max: number) => {
  if (value === undefined || Number.isNaN(value)) return fallback;
  return clampValue(value, min, max);
};

export const getSourceValue = (candle: Candle, source: IndicatorSource = 'close') => {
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
    case 'close':
    default:
      return candle.close;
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

export const getSourceValues = (candles: Candle[], source: IndicatorSource = 'close') => {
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

type Series = Array<number | null>;

const emptySeries = (length: number): Series => new Array(length).fill(null);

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

export const calculateMovingAverageValues = (values: number[], period: number, maType: IndicatorMaType) =>
  maType === 'SMA' ? simpleMovingAverageValues(values, period) : exponentialMovingAverageValues(values, period);

export const calculateMovingAverageNullable = (values: Series, period: number, maType: IndicatorMaType) =>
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
    half[index] !== null && full[index] !== null ? 2 * half[index]! - full[index]! : null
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

export const calculateBollingerBands = (values: number[], period: number, stdDev: number) => {
  const basis = simpleMovingAverageValues(values, period);
  const deviation = standardDeviationValues(values, period);
  const upper: Series = values.map((_, index) =>
    basis[index] !== null && deviation[index] !== null ? basis[index]! + deviation[index]! * stdDev : null
  );
  const lower: Series = values.map((_, index) =>
    basis[index] !== null && deviation[index] !== null ? basis[index]! - deviation[index]! * stdDev : null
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
) => {
  const fast = calculateMovingAverageValues(values, fastPeriod, oscillatorMaType);
  const slow = calculateMovingAverageValues(values, slowPeriod, oscillatorMaType);
  const macd: Series = values.map((_, index) =>
    fast[index] !== null && slow[index] !== null ? fast[index]! - slow[index]! : null
  );
  const signal = calculateMovingAverageNullable(macd, signalPeriod, signalMaType);
  const histogram: Series = macd.map((value, index) =>
    value !== null && signal[index] !== null ? value - signal[index]! : null
  );

  return { macd, signal, histogram };
};

export type MacdFourBarDivergenceDirection = 'bullish' | 'bearish';

export interface MacdFourBarDivergenceSignal {
  /** The bar where all histogram and price conditions first became true. */
  confirmedIndex: number;
  direction: MacdFourBarDivergenceDirection;
  /** The non-repainting price marker, which may anchor to an earlier wave extreme. */
  marker: IndicatorMarker;
}

/**
 * Finds the strict, symmetric four-bar MACD/price divergence shown in the reference
 * recording. Each current value is compared chronologically with the final four values
 * of the immediately previous same-sign wave; price compares whole-wave extremes.
 * Markers stay at the first qualifying extreme instead of repainting later in the wave.
 */
export const calculateMacdFourBarDivergenceSignals = (
  candles: Candle[],
  histogram: Array<number | null>,
  bullishColor = '#26a69a',
  bearishColor = '#ef5350'
): MacdFourBarDivergenceSignal[] =>
  calculateMacdFourBarDivergenceEvents(candles, histogram).map((event) => {
    const extreme = candles[event.priceExtremeIndex]!;
    const bullish = event.direction === 'bullish';
    return {
      confirmedIndex: event.confirmedIndex,
      direction: event.direction,
      marker: {
        index: event.priceExtremeIndex,
        price: bullish ? extreme.low : extreme.high,
        shape: bullish ? 'triangleUp' : 'triangleDown',
        color: bullish ? bullishColor : bearishColor,
        position: bullish ? 'below' : 'above',
      },
    };
  });

export const calculateMacdFourBarDivergenceMarkers = (
  candles: Candle[],
  histogram: Array<number | null>,
  bullishColor = '#26a69a',
  bearishColor = '#ef5350'
): IndicatorMarker[] =>
  calculateMacdFourBarDivergenceSignals(candles, histogram, bullishColor, bearishColor).map(
    (signal) => signal.marker
  );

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
  ) => {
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

export const calculateDonchianSeries = (candles: Candle[], period: number) => {
  const upper = highestValues(candles.map((candle) => candle.high), period);
  const lower = lowestValues(candles.map((candle) => candle.low), period);
  const middle: Series = candles.map((_, index) =>
    upper[index] !== null && lower[index] !== null ? (upper[index]! + lower[index]!) / 2 : null
  );

  return { upper, lower, middle };
};

export const calculateSupertrendSeries = (candles: Candle[], atrPeriod: number, factor: number) => {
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
) => {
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
) => {
  const highs = candles.map((candle) => candle.high);
  const lows = candles.map((candle) => candle.low);
  const donchianMiddle = (period: number): Series => {
    const hh = highestValues(highs, period);
    const ll = lowestValues(lows, period);
    return candles.map((_, index) =>
      hh[index] !== null && ll[index] !== null ? (hh[index]! + ll[index]!) / 2 : null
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
      spanA[index + shift] = (conversion[index]! + base[index]!) / 2;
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
) => {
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

export const calculateDmiSeries = (candles: Candle[], diPeriod: number, adxPeriod: number) => {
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
) => {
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

export const calculatePivotPointsHighLow = (candles: Candle[], leftBars: number, rightBars: number) =>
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
}

export const AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS: AutomaticTrendLineOptions = {
  pivotBars: 5,
  lookbackBars: 750,
  minTouches: 3,
  maxLinesPerSide: 3,
  atrTolerance: 0.35,
};

export const AUTOMATIC_TREND_LINE_SETTINGS_VERSION = 3;
const AUTOMATIC_TREND_LINE_LEGACY_DEFAULT_LOOKBACK = 250;
const AUTOMATIC_TREND_LINE_LEGACY_DEFAULT_LINES_PER_SIDE = 2;

export const AUTOMATIC_TREND_LINE_INPUT_LIMITS = {
  pivotBars: { min: 2, max: 20 },
  lookbackBars: { min: 30, max: 1500 },
  minTouches: { min: 2, max: 8 },
  maxLinesPerSide: { min: 1, max: 8 },
  atrTolerance: { min: 0.1, max: 3, step: 0.05 },
} as const;

export const getAutomaticTrendLineMinimumLookbackBars = (
  pivotBars: number,
  minTouches: number,
) =>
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

  return {
    pivotBars,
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
}

interface AutomaticTrendLineCandidate extends Omit<AutomaticTrendLine, 'values'> {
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
/** Share of the smaller touch set two candidates must agree on to count as one structure. */
const AUTO_TRENDLINE_DUPLICATE_TOUCH_SHARE = 0.6;

const medianNumber = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
};

/**
 * The share of the smaller touch set that the larger one also contains, matching indices within
 * `tolerance` bars. Two anchor pairs that ride the same swings describe one structure however far
 * their projections drift apart early in the window, which is what pure geometry cannot see.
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
  for (const index of smaller) {
    if (larger.some((other) => Math.abs(other - index) <= tolerance)) shared += 1;
  }
  return shared / smaller.length;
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
    if (pivot && sampledOlder[sampledOlder.length - 1]?.index !== pivot.index) sampledOlder.push(pivot);
  }

  return [...sampledOlder, ...recent].sort((a, b) => a.index - b.index);
};

/**
 * Finds currently valid support and resistance trend lines from confirmed swing pivots.
 * Every bounded pivot pair proposes an exact line; multi-touch consensus, price integrity,
 * recency, span, fit, and current relevance decide which non-duplicate lines survive.
 */
export const calculateAutomaticTrendLines = (
  candles: Candle[],
  options: AutomaticTrendLineOptions,
): AutomaticTrendLine[] => {
  const { pivotBars, lookbackBars, minTouches, maxLinesPerSide, atrTolerance } =
    normalizeAutomaticTrendLineOptions(options);
  const windowBars = Math.min(lookbackBars, candles.length);
  const minimumPairSpan = Math.max(pivotBars * 2, Math.round(windowBars * 0.04));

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
  const minimumTouchSpan = Math.max(pivotBars * 4, Math.round(windowBars * 0.1));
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
  const atrValues = averageTrueRangeValues(candles, Math.min(AUTO_TRENDLINE_ATR_PERIOD, candles.length));
  const atrAt = (index: number) => Math.max(atrValues[index] ?? fallbackAtr, 1e-8);
  const toleranceAt = (index: number, projectedPrice: number) =>
    Math.max(atrAt(index) * atrTolerance, Math.abs(projectedPrice) * 1e-6, 1e-8);
  const lineAt = (candidate: { slope: number; intercept: number }, index: number) =>
    candidate.intercept + candidate.slope * index;
  const pivots = calculatePivotPointsHighLow(candles, pivotBars, pivotBars);
  const anchorsByKind: Record<AutomaticTrendLineKind, Array<{ index: number; price: number }>> = {
    resistance: pivots.highs.filter((pivot) => pivot.index >= lookbackStart),
    support: pivots.lows.filter((pivot) => pivot.index >= lookbackStart),
  };
  // Confirmation is counted at half the anchor strength. A hand-drawn line is respected by every
  // swing that turned on it, not only by the ones deep enough to be `pivotBars` pivots: the
  // shallow pullbacks inside a trend are what take a visually three-touch line past the confidence
  // floor. Anchors keep the strict two-sided pivot set, so a weaker swing can confirm geometry but
  // never define it.
  const contactBars = Math.max(2, Math.ceil(pivotBars / 2));
  const contacts = calculatePivotPointsHighLow(candles, contactBars, contactBars);
  const contactsByKind: Record<AutomaticTrendLineKind, Array<{ index: number; price: number }>> = {
    resistance: contacts.highs.filter((contact) => contact.index >= lookbackStart),
    support: contacts.lows.filter((contact) => contact.index >= lookbackStart),
  };

  const buildCandidates = (kind: AutomaticTrendLineKind): AutomaticTrendLineCandidate[] => {
    const consensusContacts = contactsByKind[kind];
    const anchorPivots = boundAutomaticTrendLinePivots(anchorsByKind[kind]);
    const candidates: AutomaticTrendLineCandidate[] = [];

    for (let firstAnchor = 0; firstAnchor < anchorPivots.length - 1; firstAnchor += 1) {
      const first = anchorPivots[firstAnchor];

      for (let secondAnchor = firstAnchor + 1; secondAnchor < anchorPivots.length; secondAnchor += 1) {
        const second = anchorPivots[secondAnchor];
        if (second.index - first.index < minimumPairSpan) continue;

        const slope = (second.price - first.price) / (second.index - first.index);
        const intercept = first.price - slope * first.index;
        const currentValue = intercept + slope * lastIndex;
        if (!Number.isFinite(slope) || !Number.isFinite(intercept) || !Number.isFinite(currentValue)) {
          continue;
        }

        type TouchCluster = {
          endIndex: number;
          representative: { index: number; residual: number };
        };
        const touchClusters: TouchCluster[] = [];

        consensusContacts.forEach((contact) => {
          const projected = intercept + slope * contact.index;
          const residual =
            Math.abs(contact.price - projected) / toleranceAt(contact.index, projected);
          if (residual > 1) return;

          const previousCluster = touchClusters[touchClusters.length - 1];
          if (previousCluster && contact.index - previousCluster.endIndex <= pivotBars + 1) {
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
            representative: { index: contact.index, residual },
          });
        });

        if (touchClusters.length < minTouches) continue;
        const touches = touchClusters.map((cluster) => cluster.representative);
        const firstTouch = touches[0];
        const lastTouch = touches[touches.length - 1];
        const touchSpan = lastTouch.index - firstTouch.index;
        const lastTouchAge = lastIndex - lastTouch.index;
        if (touchSpan < minimumTouchSpan || lastTouchAge > maximumTouchAge) continue;

        let severitySum = 0;
        let evaluatedBars = 0;
        let consecutiveCloseExcursions = 0;
        let invalid = false;
        const maximumConsecutiveCloseExcursions = Math.min(5, pivotBars);

        for (let index = firstTouch.index; index <= lastIndex; index += 1) {
          const candle = candles[index];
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

          if (wickPenetration > AUTO_TRENDLINE_MAX_EXCURSION_ATR * atr) {
            invalid = true;
            break;
          }

          consecutiveCloseExcursions =
            closePenetration > recoveryTolerance ? consecutiveCloseExcursions + 1 : 0;
          if (consecutiveCloseExcursions > maximumConsecutiveCloseExcursions) {
            invalid = true;
            break;
          }

          if (wickPenetration > recoveryTolerance) {
            severitySum += clampValue((wickPenetration - recoveryTolerance) / atr, 0, 1);
          }
          evaluatedBars += 1;
        }

        if (invalid || evaluatedBars === 0) continue;

        const currentClose = candles[lastIndex].close;
        const currentAtr = atrAt(lastIndex);
        const currentExcursionAllowance = AUTO_TRENDLINE_MAX_EXCURSION_ATR * currentAtr;
        if (
          (kind === 'support' && currentValue > currentClose + currentExcursionAllowance) ||
          (kind === 'resistance' && currentValue < currentClose - currentExcursionAllowance) ||
          Math.abs(currentClose - currentValue) > 6 * currentAtr
        ) {
          continue;
        }

        const medianResidual = medianNumber(touches.map((touch) => touch.residual));
        const softSeverity = severitySum / evaluatedBars;
        const distanceAtr = Math.abs(currentClose - currentValue) / currentAtr;
        const touchQuality = Math.min(1, touches.length / 4);
        const fitQuality = 1 - clampValue(medianResidual, 0, 1);
        const spanQuality = Math.min(1, touchSpan / Math.max(1, windowBars * 0.5));
        const recencyQuality = Math.exp(-lastTouchAge / Math.max(1, windowBars * 0.15));
        const integrityQuality = Math.exp(-20 * softSeverity);
        const proximityQuality = Math.exp(-Math.max(0, distanceAtr - 0.5) / 2.5);
        const score =
          0.3 * touchQuality +
          0.2 * fitQuality +
          0.15 * spanQuality +
          0.15 * recencyQuality +
          0.15 * integrityQuality +
          0.05 * proximityQuality;

        candidates.push({
          kind,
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
          touchIndices: touches.map((touch) => touch.index),
        });
      }
    }

    return candidates.sort((left, right) => {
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
    });
  };

  const selectDistinctCandidates = (kind: AutomaticTrendLineKind) => {
    const retained: AutomaticTrendLineCandidate[] = [];
    const currentThreshold = Math.max(0.5 * atrAt(lastIndex), 1e-8);

    for (const candidate of buildCandidates(kind)) {
      const duplicate = retained.some((existing) => {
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

        // Geometry alone keeps two anchor pairs that ride the same swings but were fitted through
        // different ones: they converge at the right edge and fan apart at the left, so the older
        // sample clears the threshold and both are drawn over each other. Shared confirmation is
        // the honest test of whether a trader would call them one line.
        return (
          sharedTouchRatio(candidate.touchIndices, existing.touchIndices, pivotBars) >=
          AUTO_TRENDLINE_DUPLICATE_TOUCH_SHARE
        );
      });

      if (duplicate) continue;
      retained.push(candidate);
      if (retained.length === maxLinesPerSide) break;
    }

    return retained;
  };

  return [
    ...selectDistinctCandidates('resistance'),
    ...selectDistinctCandidates('support'),
  ].map((candidate) => {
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
    };
  });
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
const SR_FIB_CONFIRMED = 0.3;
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
const barTurnover = (candle: Candle, price: number) => Math.max(candle.volume, 0) * price;

// High-volume nodes of the window's volume profile — the prices where business was actually
// done. These are candidate levels in their own right, because swing pivots are structurally
// NOT where volume sits: a pivot is the extreme of a swing, while volume piles up in the
// middle of the consolidations between swings. On real data (MU daily) not one of the six
// heaviest volume nodes had a pivot within 1% of it, so a pivot-only candidate set can never
// surface the levels this indicator claims to rank.
//
// Bins are geometric, so one bin means the same percentage move at $10 and at $1,000.
const volumeProfileNodes = (candles: Candle[], tolerance: number) => {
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
  const binOf = (price: number) => clampValue(Math.floor(Math.log(price / low) / binWidth), 0, binCount - 1);
  const priceOf = (bin: number) => low * Math.exp(binWidth * (bin + 0.5));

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
  const centerOf = (cluster: Cluster) =>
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

    for (let index = 0; index < barCount; index += 1) {
      const candle = window[index];
      if (candle.high < bandBottom || candle.low > bandTop) continue;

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
    };
  });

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

  const takeFrom = (side: number) => {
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

export const calculateZigZagSeries = (candles: Candle[], deviationPercent: number, depth: number) => {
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

const getPivotAnchorKey = (time: number, anchor: PivotAnchor) => {
  const date = new Date(time);
  if (anchor === 'day') return `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`;
  if (anchor === 'month') return `${date.getUTCFullYear()}-${date.getUTCMonth()}`;
  return `${date.getUTCFullYear()}`;
};

export const calculatePivotPointsStandard = (candles: Candle[], intervalMs: number) => {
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

const combineSeries = (a: Series, b: Series, combine: (x: number, y: number) => number): Series =>
  a.map((value, index) => {
    const other = b[index];
    return value !== null && other !== null ? combine(value, other) : null;
  });

const mapSeries = (a: Series, map: (x: number) => number): Series =>
  a.map((value) => (value !== null ? map(value) : null));

const subtractSeries = (a: Series, b: Series) => combineSeries(a, b, (x, y) => x - y);

// Symmetrical weighted MA used by RVGI: (x + 2x[1] + 2x[2] + x[3]) / 6.
const symmetricalWeightedValues = (values: number[]): Series =>
  values.map((_, index) => {
    if (index < 3) return null;
    return (values[index - 3] + 2 * values[index - 2] + 2 * values[index - 1] + values[index]) / 6;
  });

const percentRankValues = (values: Series, period: number): Series => {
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

const FOUR_COLOR_POS_RISE = '#26a69a';
const FOUR_COLOR_POS_FALL = '#b2dfdb';
const FOUR_COLOR_NEG_RISE = '#ffcdd2';
const FOUR_COLOR_NEG_FALL = '#ff5252';

const fourColorHistogram = (histogram: Series): Array<string | null> =>
  histogram.map((value, index) => {
    if (value === null) return null;
    const previous = index > 0 ? histogram[index - 1] : null;
    const rising = previous === null ? true : value >= previous;
    if (value >= 0) return rising ? FOUR_COLOR_POS_RISE : FOUR_COLOR_POS_FALL;
    return rising ? FOUR_COLOR_NEG_RISE : FOUR_COLOR_NEG_FALL;
  });

const deltaColorHistogram = (histogram: Series, riseColor: string, fallColor: string): Array<string | null> =>
  histogram.map((value, index) => {
    if (value === null) return null;
    const previous = index > 0 ? histogram[index - 1] : null;
    return previous === null || value >= previous ? riseColor : fallColor;
  });

const signColorHistogram = (histogram: Series, positive: string, negative: string): Array<string | null> =>
  histogram.map((value) => (value === null ? null : value >= 0 ? positive : negative));

export const computeIndicatorSeries = (indicator: ActiveIndicator, candles: Candle[]): IndicatorComputedSeries => {
  const definition = getIndicatorDefinition(indicator.definitionId);
  const settings = indicator.settings;
  const defaults = definition.defaults;
  const source = settings.source ?? defaults.source ?? 'close';
  // Read-only column views, computed once per candle array and shared across
  // every indicator on it — see the cache above `getSourceValues`.
  const values = getSourceValues(candles, source);
  const closes = getCandleCloses(candles);
  const highs = getCandleHighs(candles);
  const lows = getCandleLows(candles);
  const volumes = getCandleVolumes(candles);
  const isSupertrend = definition.formula === 'supertrend';
  const period = sanitizePeriod(
    settings.period,
    defaults.period ?? 20,
    1,
    isSupertrend ? Number.MAX_SAFE_INTEGER : 500
  );
  const period2 = sanitizePeriod(settings.period2, defaults.period2 ?? 20);
  const period3 = sanitizePeriod(settings.period3, defaults.period3 ?? 20);
  const period4 = sanitizePeriod(settings.period4, defaults.period4 ?? 20);
  const fastPeriod = sanitizePeriod(settings.fastPeriod, defaults.fastPeriod ?? 12);
  const slowPeriod = sanitizePeriod(settings.slowPeriod, defaults.slowPeriod ?? 26);
  const signalPeriod = sanitizePeriod(
    settings.signalPeriod,
    defaults.signalPeriod ?? 9,
    1,
    definition.formula === 'macd' ||
      definition.formula === 'macd-divergence' ||
      definition.formula === 'macd-four-bar-divergence'
      ? 50
      : 500
  );
  const stdDev = sanitizeFloat(settings.stdDev, defaults.stdDev ?? 2, 0.1, 10);
  const multiplier = sanitizeFloat(
    settings.multiplier,
    defaults.multiplier ?? 2,
    isSupertrend ? 0.01 : 0.1,
    isSupertrend ? Number.MAX_VALUE : 50
  );
  const percent = sanitizeFloat(settings.percent, defaults.percent ?? 10, 0.01, 100);
  const offsetValue = sanitizeFloat(settings.offset, defaults.offset ?? 0, -100, 100);
  const sigma = sanitizeFloat(settings.sigma, defaults.sigma ?? 6, 0.1, 100);
  const startValue = sanitizeFloat(settings.startValue, defaults.startValue ?? 0.02, 0.001, 1);
  const increment = sanitizeFloat(settings.increment, defaults.increment ?? 0.02, 0.001, 1);
  const maxValue = sanitizeFloat(settings.maxValue, defaults.maxValue ?? 0.2, 0.01, 1);
  const smoothingType = settings.smoothingType ?? defaults.smoothingType ?? 'RMA';
  const oscillatorMaType = settings.oscillatorMaType ?? defaults.oscillatorMaType ?? 'EMA';
  const signalMaType = settings.signalMaType ?? defaults.signalMaType ?? 'EMA';
  const color = settings.color ?? defaults.color ?? '#2962ff';
  const secondaryColor = settings.secondaryColor ?? defaults.secondaryColor ?? '#ff6d00';
  const tertiaryColor = settings.tertiaryColor ?? defaults.tertiaryColor ?? '#7c8da6';
  const quaternaryColor = settings.quaternaryColor ?? defaults.quaternaryColor ?? '#43a047';
  const quinaryColor = settings.quinaryColor ?? defaults.quinaryColor ?? '#f23645';
  const fillColor = settings.fillColor ?? defaults.fillColor;
  const histogramPositiveColor =
    settings.histogramPositiveColor ?? defaults.histogramPositiveColor ?? '#26a69a';
  const histogramNegativeColor =
    settings.histogramNegativeColor ?? defaults.histogramNegativeColor ?? '#ef5350';
  const shortName = definition.shortName;

  switch (definition.formula) {
    case 'volume':
      return { lines: [] };

    case 'fundamental':
      return { lines: [], noData: true };

    case 'proscript': {
      if (!indicator.proScript || candles.length < 2) {
        return { lines: [], noData: true };
      }

      try {
        const result = runProScriptIndicator(indicator.proScript.source, candles);
        const plotColors = [color, secondaryColor, tertiaryColor, quaternaryColor, quinaryColor];

        return {
          lines: result.plots.map((plot, index) => ({
            label: plot.label,
            color: plotColors[index] ?? color,
            values: plot.values,
          })),
        };
      } catch {
        return { lines: [], noData: true };
      }
    }

    case 'sma':
      return { lines: [{ label: shortName, color, values: simpleMovingAverageValues(values, period) }] };

    case 'ema':
      return { lines: [{ label: shortName, color, values: exponentialMovingAverageValues(values, period) }] };

    case 'wma':
      return { lines: [{ label: shortName, color, values: weightedMovingAverageValues(values, period) }] };

    case 'smma':
      return { lines: [{ label: shortName, color, values: wilderMovingAverageValues(values, period) }] };

    case 'vwma':
      return { lines: [{ label: shortName, color, values: volumeWeightedMovingAverageValues(candles, source, period) }] };

    case 'hma':
      return { lines: [{ label: shortName, color, values: hullMovingAverageValues(values, period) }] };

    case 'dema': {
      const ema1 = exponentialMovingAverageValues(values, period);
      const ema2 = exponentialMovingAverageNullable(ema1, period);
      const dema = combineSeries(ema1, ema2, (a, b) => 2 * a - b);
      return { lines: [{ label: shortName, color, values: dema }] };
    }

    // Three independent EMAs (fast/medium/slow), not the single de-lagged TEMA line.
    case 'tema':
      return {
        lines: [
          { label: `EMA ${period}`, color, values: exponentialMovingAverageValues(values, period) },
          { label: `EMA ${period2}`, color: secondaryColor, values: exponentialMovingAverageValues(values, period2) },
          { label: `EMA ${period3}`, color: tertiaryColor, values: exponentialMovingAverageValues(values, period3) },
        ],
      };

    case 'alma':
      return {
        lines: [
          { label: shortName, color, values: arnaudLegouxMovingAverageValues(values, period, offsetValue, sigma) },
        ],
      };

    case 'lsma':
      return { lines: [{ label: shortName, color, values: linearRegressionValues(values, period, offsetValue) }] };

    case 'mcginley':
      return { lines: [{ label: shortName, color, values: mcginleyDynamicValues(values, period) }] };

    case 'median':
      return { lines: [{ label: shortName, color, values: medianValues(values, period) }] };

    case 'ema-ma':
      return {
        lines: [
          { label: `EMA ${period}`, color, values: exponentialMovingAverageValues(values, period) },
          { label: `MA ${period2}`, color: secondaryColor, values: simpleMovingAverageValues(values, period2) },
        ],
      };

    case 'ma-cross':
    case 'ema-cross': {
      // Same two-average crossover shape; only the averaging function differs.
      const crossAverage =
        definition.formula === 'ema-cross' ? exponentialMovingAverageValues : simpleMovingAverageValues;
      const crossLabel = definition.formula === 'ema-cross' ? 'EMA' : 'SMA';
      const shortMa = crossAverage(values, period);
      const longMa = crossAverage(values, period2);
      const markers: IndicatorMarker[] = [];

      for (let index = 1; index < candles.length; index += 1) {
        const prevShort = shortMa[index - 1];
        const prevLong = longMa[index - 1];
        const curShort = shortMa[index];
        const curLong = longMa[index];
        if (prevShort === null || prevLong === null || curShort === null || curLong === null) continue;
        if ((prevShort - prevLong) * (curShort - curLong) < 0 || (prevShort === prevLong && curShort !== curLong)) {
          markers.push({
            index,
            price: (curShort + curLong) / 2,
            shape: 'cross',
            color: tertiaryColor,
            position: 'above',
          });
        }
      }

      return {
        lines: [
          { label: `${crossLabel} ${period}`, color, values: shortMa },
          { label: `${crossLabel} ${period2}`, color: secondaryColor, values: longMa },
        ],
        markers,
      };
    }

    case 'ma-ribbon':
      return {
        lines: [
          { label: `MA ${period}`, color, values: simpleMovingAverageValues(values, period) },
          { label: `MA ${period2}`, color: secondaryColor, values: simpleMovingAverageValues(values, period2) },
          { label: `MA ${period3}`, color: tertiaryColor, values: simpleMovingAverageValues(values, period3) },
          { label: `MA ${period4}`, color: quaternaryColor, values: simpleMovingAverageValues(values, period4) },
        ],
      };

    case 'bb': {
      const bands = calculateBollingerBands(values, period, stdDev);
      return {
        fillColor,
        fills: fillColor ? [{ upper: 1, lower: 2, color: fillColor }] : undefined,
        lines: [
          { label: 'Basis', color, values: bands.basis },
          { label: 'Upper', color: secondaryColor, values: bands.upper },
          { label: 'Lower', color: tertiaryColor, values: bands.lower },
        ],
      };
    }

    case 'bb-percent': {
      const bands = calculateBollingerBands(values, period, stdDev);
      const line = values.map((value, index) => {
        const upper = bands.upper[index];
        const lower = bands.lower[index];
        if (upper === null || lower === null || upper === lower) return null;
        return (value - lower) / (upper - lower);
      });
      return {
        lines: [{ label: shortName, color, values: line }],
        guideLines: [{ value: 1 }, { value: 0.5 }, { value: 0 }],
        guideBand: { from: 0, to: 1, color: 'rgba(41, 98, 255, 0.08)' },
      };
    }

    case 'bb-width': {
      const bands = calculateBollingerBands(values, period, stdDev);
      const line = values.map((_, index) => {
        const upper = bands.upper[index];
        const lower = bands.lower[index];
        const basis = bands.basis[index];
        if (upper === null || lower === null || basis === null || basis === 0) return null;
        return (upper - lower) / basis;
      });
      return { lines: [{ label: shortName, color, values: line }] };
    }

    case 'keltner': {
      const basis = exponentialMovingAverageValues(values, period);
      const atr = averageTrueRangeValues(candles, period2);
      const upper = combineSeries(basis, atr, (b, a) => b + a * multiplier);
      const lower = combineSeries(basis, atr, (b, a) => b - a * multiplier);
      return {
        fills: fillColor ? [{ upper: 1, lower: 2, color: fillColor }] : undefined,
        lines: [
          { label: 'Basis', color, values: basis },
          { label: 'Upper', color: secondaryColor, values: upper },
          { label: 'Lower', color: tertiaryColor, values: lower },
        ],
      };
    }

    case 'donchian': {
      const channels = calculateDonchianSeries(candles, period);
      return {
        fills: fillColor ? [{ upper: 0, lower: 1, color: fillColor }] : undefined,
        lines: [
          { label: 'Upper', color, values: channels.upper },
          { label: 'Lower', color: secondaryColor, values: channels.lower },
          { label: 'Basis', color: tertiaryColor, values: channels.middle },
        ],
      };
    }

    case 'env': {
      const basis =
        oscillatorMaType === 'EMA'
          ? exponentialMovingAverageValues(values, period)
          : simpleMovingAverageValues(values, period);
      const upper = mapSeries(basis, (value) => value * (1 + percent / 100));
      const lower = mapSeries(basis, (value) => value * (1 - percent / 100));
      return {
        fills: fillColor ? [{ upper: 1, lower: 2, color: fillColor }] : undefined,
        lines: [
          { label: 'Basis', color, values: basis },
          { label: 'Upper', color: secondaryColor, values: upper },
          { label: 'Lower', color: tertiaryColor, values: lower },
        ],
      };
    }

    case 'ichimoku': {
      const ichimoku = calculateIchimokuSeries(candles, period, period2, period3, period4);
      return {
        fills: [
          {
            upper: 3,
            lower: 4,
            upColor: 'rgba(8, 153, 129, 0.12)',
            downColor: 'rgba(242, 54, 69, 0.12)',
          },
        ],
        lines: [
          { label: 'Conversion', color, values: ichimoku.conversion },
          { label: 'Base', color: secondaryColor, values: ichimoku.base },
          { label: 'Lagging', color: tertiaryColor, values: ichimoku.lagging },
          { label: 'Lead 1', color: quaternaryColor, values: ichimoku.spanA },
          { label: 'Lead 2', color: quinaryColor, values: ichimoku.spanB },
        ],
      };
    }

    case 'supertrend': {
      const { supertrend, direction } = calculateSupertrendSeries(candles, period, multiplier);
      const plottedSupertrend = supertrend.map((value, index) => (index === 0 ? null : value));
      const upTrend = plottedSupertrend.map((value, index) => (direction[index] === -1 ? value : null));
      const downTrend = plottedSupertrend.map((value, index) => (direction[index] === 1 ? value : null));
      const bodyMiddle = candles.map((candle, index) =>
        index === 0 ? null : (candle.open + candle.close) / 2
      );

      return {
        fills: [
          { upper: 2, lower: 0, color: 'rgba(76, 175, 80, 0.1)' },
          { upper: 2, lower: 1, color: 'rgba(242, 54, 69, 0.1)' },
        ],
        lines: [
          {
            label: 'Up Trend',
            color,
            values: upTrend,
            lineWidth: 1,
          },
          {
            label: 'Down Trend',
            color: secondaryColor,
            values: downTrend,
            lineWidth: 1,
          },
          {
            label: 'Body Middle',
            color: 'rgba(0, 0, 0, 0)',
            hidden: true,
            values: bodyMiddle,
          },
        ],
      };
    }

    case 'psar':
      return {
        lines: [
          {
            label: shortName,
            color,
            values: calculateParabolicSarValues(candles, startValue, increment, maxValue),
            style: 'cross',
          },
        ],
      };

    case 'vstop': {
      const { stop, direction } = calculateVolatilityStopSeries(candles, source, period, multiplier);
      const colors = direction.map((trend) => (trend === null ? null : trend === 1 ? color : secondaryColor));
      return {
        lines: [{ label: shortName, color, values: stop, colors, style: 'dots' }],
      };
    }

    case 'chande-kroll': {
      const atrP = averageTrueRangeValues(candles, period);
      const highestP = highestValues(highs, period);
      const lowestP = lowestValues(lows, period);
      const firstHighStop = combineSeries(highestP, atrP, (h, a) => h - multiplier * a);
      const firstLowStop = combineSeries(lowestP, atrP, (l, a) => l + multiplier * a);
      const stopShort = emptySeries(candles.length);
      const stopLong = emptySeries(candles.length);

      for (let index = 0; index < candles.length; index += 1) {
        let highestStop: number | null = null;
        let lowestStop: number | null = null;
        let valid = true;

        for (let back = 0; back < period2; back += 1) {
          const position = index - back;
          if (position < 0) {
            valid = false;
            break;
          }
          const highValue = firstHighStop[position];
          const lowValue = firstLowStop[position];
          if (highValue === null || lowValue === null) {
            valid = false;
            break;
          }
          highestStop = highestStop === null ? highValue : Math.max(highestStop, highValue);
          lowestStop = lowestStop === null ? lowValue : Math.min(lowestStop, lowValue);
        }

        if (valid) {
          stopShort[index] = highestStop;
          stopLong[index] = lowestStop;
        }
      }

      return {
        lines: [
          { label: 'Stop Long', color, values: stopLong },
          { label: 'Stop Short', color: secondaryColor, values: stopShort },
        ],
      };
    }

    case 'pivots-std': {
      const levels = calculatePivotPointsStandard(candles, inferIntervalMs(candles));
      const lineOf = (label: string, lineValues: Series, lineColor: string): IndicatorLineSeries => ({
        label,
        color: lineColor,
        values: lineValues,
        style: 'step',
        lineWidth: 1,
      });
      return {
        lines: [
          lineOf('P', levels.p, color),
          lineOf('R1', levels.r1, secondaryColor),
          lineOf('S1', levels.s1, tertiaryColor),
          lineOf('R2', levels.r2, secondaryColor),
          lineOf('S2', levels.s2, tertiaryColor),
          lineOf('R3', levels.r3, secondaryColor),
          lineOf('S3', levels.s3, tertiaryColor),
        ],
      };
    }

    case 'pivots-hl': {
      const { highs: pivotHighs, lows: pivotLows } = calculatePivotPointsHighLow(candles, period, period2);
      const markers: IndicatorMarker[] = [
        ...pivotHighs.map((pivot): IndicatorMarker => ({
          index: pivot.index,
          price: pivot.price,
          shape: 'label',
          color,
          position: 'above',
        })),
        ...pivotLows.map((pivot): IndicatorMarker => ({
          index: pivot.index,
          price: pivot.price,
          shape: 'label',
          color: secondaryColor,
          position: 'below',
        })),
      ];
      return { lines: [], markers };
    }

    case 'auto-trendlines': {
      const trendLines = calculateAutomaticTrendLines(
        candles,
        normalizeAutomaticTrendLineOptions({
          pivotBars: settings.period ?? defaults.period,
          lookbackBars: settings.period2 ?? defaults.period2,
          minTouches: settings.period3 ?? defaults.period3,
          maxLinesPerSide: settings.period4 ?? defaults.period4,
          atrTolerance: settings.multiplier ?? defaults.multiplier,
        }),
      );
      if (trendLines.length === 0) return { lines: [], noData: true };

      return {
        lines: trendLines.map((trendLine) => ({
          label: `${trendLine.kind === 'resistance' ? 'R' : 'S'}${trendLine.touches}`,
          color: trendLine.kind === 'resistance' ? color : secondaryColor,
          values: trendLine.values,
          lineWidth: trendLine.touches >= 4 ? 3 : trendLine.touches >= 3 ? 2 : 1,
        })),
      };
    }

    case 'vwsr': {
      const levels = calculateVolumeSupportResistance(candles, {
        pivotBars: period,
        mergePercent: percent,
        maxLevels: period2,
        minScore: period3,
        lookbackBars: period4,
        // Dialled as a percentage in the settings; 0 turns Fibonacci confirmation off.
        fibWeight: sanitizeFloat(settings.multiplier, defaults.multiplier ?? 30, 0, 100) / 100,
      });
      if (levels.length === 0) return { lines: [], noData: true };

      const lines: IndicatorLineSeries[] = [];
      const markers: IndicatorMarker[] = [];

      levels.forEach((level) => {
        const levelColor = level.kind === 'resistance' ? color : secondaryColor;
        const initial = level.kind === 'resistance' ? 'R' : 'S';
        // A trailing dot marks a level Fibonacci independently agrees with.
        const confirmed = level.fibConfluence >= SR_FIB_CONFIRMED ? '·' : '';
        // A level is never drawn before the swing that formed it.
        const values: Series = emptySeries(candles.length);
        for (let index = level.firstIndex; index < candles.length; index += 1) {
          values[index] = level.price;
        }

        lines.push({
          label: `${initial}${level.score}${confirmed}`,
          color: levelColor,
          values,
          lineWidth: level.score >= 8 ? 3 : level.score >= 5 ? 2 : 1,
        });
        markers.push({
          index: level.lastIndex,
          price: level.price,
          shape: 'label',
          color: levelColor,
          text: `${initial} ${level.score}${confirmed}`,
          position: level.kind === 'resistance' ? 'above' : 'below',
        });
      });

      return { lines, markers };
    }

    // Faithful port of LuxAlgo "Support and Resistance Levels with Breaks" (Pine v4).
    case 'srbreaks': {
      const leftBars = period;
      const rightBars = period2;
      const volumeThreshold = percent;
      const showBreaks = settings.showBreaks ?? defaults.showBreaks ?? true;
      const { highs: pivotHighs, lows: pivotLows } = calculatePivotPointsHighLow(candles, leftBars, rightBars);

      // fixnan(pivothigh(left, right)[1]): a pivot at bar p is only knowable at p + right, and
      // the [1] delays it one bar further. So at bar i this holds the most recent pivot p with
      // p + right + 1 <= i. Breaks are judged against this lagged value, never against the plot.
      const levelKnownAt = (pivots: Array<{ index: number; price: number }>): Series => {
        const series = emptySeries(candles.length);
        let cursor = 0;
        let current: number | null = null;

        for (let index = 0; index < candles.length; index += 1) {
          while (cursor < pivots.length && pivots[cursor].index + rightBars + 1 <= index) {
            current = pivots[cursor].price;
            cursor += 1;
          }
          series[index] = current;
        }

        return series;
      };

      const pineHigh = levelKnownAt(pivotHighs);
      const pineLow = levelKnownAt(pivotLows);

      // plot(..., offset=-(rightBars + 1)) drags each level back onto the bar that formed it, so
      // the drawn value at bar j is the most recent pivot at or before j. The same shift is why
      // the lines stop rightBars + 1 bars short of the last candle.
      const drawLevel = (known: Series) => {
        const shift = rightBars + 1;
        const values = emptySeries(candles.length);
        const breakBefore = new Array<boolean>(candles.length).fill(false);

        for (let index = 0; index + shift < candles.length; index += 1) {
          values[index] = known[index + shift];
        }

        // color = change(x) ? na : c drops only the segment that would join two levels, so the
        // run keeps its last bar and the next one still starts on the pivot that formed it.
        for (let index = 1; index < candles.length; index += 1) {
          const value = values[index];
          const previous = values[index - 1];
          breakBefore[index] = value !== null && previous !== null && value !== previous;
        }

        return { values, breakBefore };
      };

      const resistance = drawLevel(pineHigh);
      const support = drawLevel(pineLow);
      const lines: IndicatorLineSeries[] = [
        {
          label: 'Resistance',
          color,
          values: resistance.values,
          lineWidth: 3,
          breakBefore: resistance.breakBefore,
        },
        {
          label: 'Support',
          color: secondaryColor,
          values: support.values,
          lineWidth: 3,
          breakBefore: support.breakBefore,
        },
      ];

      if (!showBreaks) return { lines };

      const fastVolume = exponentialMovingAverageValues(volumes, 5);
      const slowVolume = exponentialMovingAverageValues(volumes, 10);
      const markers: IndicatorMarker[] = [];

      for (let index = 1; index < candles.length; index += 1) {
        const candle = candles[index];
        const previousClose = candles[index - 1].close;
        // Pine comparisons against na are false, so a level nobody knows yet breaks nothing.
        const crossedOver =
          pineHigh[index] !== null &&
          pineHigh[index - 1] !== null &&
          previousClose <= (pineHigh[index - 1] as number) &&
          candle.close > (pineHigh[index] as number);
        const crossedUnder =
          pineLow[index] !== null &&
          pineLow[index - 1] !== null &&
          previousClose >= (pineLow[index - 1] as number) &&
          candle.close < (pineLow[index] as number);
        if (!crossedOver && !crossedUnder) continue;

        const fast = fastVolume[index];
        const slow = slowVolume[index];
        const oscillator = fast === null || slow === null || slow === 0 ? null : (100 * (fast - slow)) / slow;
        const volumeConfirmed = oscillator !== null && oscillator > volumeThreshold;
        const bearWick = candle.open - candle.close < candle.high - candle.open;
        const bullWick = candle.open - candle.low > candle.close - candle.open;
        const badge = (text: string, bullish: boolean): IndicatorMarker => ({
          index,
          // location.abovebar / location.belowbar anchor to the bar's extreme, not its close.
          price: bullish ? candle.low : candle.high,
          shape: 'label',
          color: bullish ? tertiaryColor : quaternaryColor,
          text,
          position: bullish ? 'below' : 'above',
          textColor: '#FFFFFF',
        });

        if (crossedUnder && !bearWick && volumeConfirmed) markers.push(badge('B', false));
        if (crossedOver && !bullWick && volumeConfirmed) markers.push(badge('B', true));
        // The wick variants deliberately carry no volume filter in the original script.
        if (crossedOver && bullWick) markers.push(badge('Bull Wick', true));
        if (crossedUnder && bearWick) markers.push(badge('Bear Wick', false));
      }

      return { lines, markers };
    }

    case 'zigzag':
      return {
        lines: [
          {
            label: shortName,
            color,
            values: calculateZigZagSeries(candles, percent, period),
            connectNulls: true,
            lineWidth: 2,
          },
        ],
      };

    case 'fractals': {
      const { highs: pivotHighs, lows: pivotLows } = calculatePivotPointsHighLow(candles, period, period);
      const markers: IndicatorMarker[] = [
        ...pivotHighs.map((pivot): IndicatorMarker => ({
          index: pivot.index,
          price: pivot.price,
          shape: 'triangleUp',
          color,
          position: 'above',
        })),
        ...pivotLows.map((pivot): IndicatorMarker => ({
          index: pivot.index,
          price: pivot.price,
          shape: 'triangleDown',
          color: secondaryColor,
          position: 'below',
        })),
      ];
      return { lines: [], markers };
    }

    case 'alligator': {
      const alligator = calculateAlligatorSeries(candles, period, 8, period2, 5, period3, 3);
      return {
        lines: [
          { label: 'Jaw', color, values: alligator.jaw },
          { label: 'Teeth', color: secondaryColor, values: alligator.teeth },
          { label: 'Lips', color: tertiaryColor, values: alligator.lips },
        ],
      };
    }

    case 'linreg-channel': {
      const length = Math.min(period, candles.length);
      const basis = emptySeries(candles.length);
      const upper = emptySeries(candles.length);
      const lower = emptySeries(candles.length);

      if (length >= 2) {
        const startIndex = candles.length - length;
        const window = values.slice(startIndex);
        const sumX = ((length - 1) * length) / 2;
        const sumXX = ((length - 1) * length * (2 * length - 1)) / 6;
        let sumY = 0;
        let sumXY = 0;
        window.forEach((y, x) => {
          sumY += y;
          sumXY += x * y;
        });
        const denominator = length * sumXX - sumX * sumX;
        const slope = denominator === 0 ? 0 : (length * sumXY - sumX * sumY) / denominator;
        const interceptValue = (sumY - slope * sumX) / length;

        let variance = 0;
        window.forEach((y, x) => {
          variance += (y - (interceptValue + slope * x)) ** 2;
        });
        const deviation = Math.sqrt(variance / length);

        window.forEach((_, x) => {
          const fitted = interceptValue + slope * x;
          basis[startIndex + x] = fitted;
          upper[startIndex + x] = fitted + multiplier * deviation;
          lower[startIndex + x] = fitted - multiplier * deviation;
        });
      }

      return {
        fills: fillColor ? [{ upper: 1, lower: 2, color: fillColor }] : undefined,
        lines: [
          { label: 'Basis', color, values: basis },
          { label: 'Upper', color: secondaryColor, values: upper },
          { label: 'Lower', color: tertiaryColor, values: lower },
        ],
      };
    }

    case 'vwap':
      return { lines: [{ label: shortName, color, values: calculateVwapValues(candles, source) }] };

    case 'twap':
      return { lines: [{ label: shortName, color, values: calculateTwapValues(candles) }] };

    case 'rsi': {
      const rsi = calculateRsiValues(values, period);
      const rsiMa = calculateMovingAverageNullable(rsi, period2, oscillatorMaType);
      return {
        lines: [
          { label: shortName, color, values: rsi },
          { label: `${oscillatorMaType} ${period2}`, color: secondaryColor, values: rsiMa },
        ],
        guideLines: [{ value: 70 }, { value: 50 }, { value: 30 }],
        guideBand: { from: 30, to: 70, color: 'rgba(126, 87, 194, 0.08)' },
      };
    }

    case 'macd': {
      const macd = calculateMacdSeries(values, fastPeriod, slowPeriod, signalPeriod, oscillatorMaType, signalMaType);
      const hasCustomHistogramColors =
        settings.histogramPositiveColor !== undefined || settings.histogramNegativeColor !== undefined;
      return {
        lines: [
          { label: 'MACD', color, values: macd.macd },
          { label: 'Signal', color: secondaryColor, values: macd.signal },
        ],
        histogram: macd.histogram,
        histogramPositive: histogramPositiveColor,
        histogramNegative: histogramNegativeColor,
        histogramColors: hasCustomHistogramColors
          ? signColorHistogram(macd.histogram, histogramPositiveColor, histogramNegativeColor)
          : fourColorHistogram(macd.histogram),
        guideLines: [{ value: 0 }],
      };
    }

    case 'macd-divergence': {
      const macd = calculateMacdSeries(values, fastPeriod, slowPeriod, signalPeriod, oscillatorMaType, signalMaType);
      const signals = calculateMacdDivergenceSignals(candles, macd.macd, period, period2, period3, period4);
      const segments: IndicatorSegment[] = [];
      const markers: IndicatorMarker[] = [];

      signals.forEach((signal) => {
        const bullish = signal.direction === 'bullish';
        const signalColor = bullish ? tertiaryColor : quaternaryColor;

        segments.push({
          fromIndex: signal.fromIndex,
          fromValue: signal.fromValue,
          toIndex: signal.toIndex,
          toValue: signal.toValue,
          color: signalColor,
          lineWidth: 1.4,
        });
        markers.push({
          index: signal.toIndex,
          price: signal.toValue,
          shape: 'label',
          text: bullish ? 'BUY' : 'SELL',
          color: signalColor,
          textColor: '#ffffff',
          position: bullish ? 'below' : 'above',
        });
      });

      return {
        lines: [
          { label: 'MACD', color, values: macd.macd },
          { label: 'Signal', color: secondaryColor, values: macd.signal },
        ],
        histogram: macd.histogram,
        histogramPositive: histogramPositiveColor,
        histogramNegative: histogramNegativeColor,
        histogramColors: signColorHistogram(macd.histogram, histogramPositiveColor, histogramNegativeColor),
        guideLines: [{ value: 0 }],
        segments,
        markers,
      };
    }

    case 'macd-four-bar-divergence': {
      const macd = calculateMacdSeries(values, fastPeriod, slowPeriod, signalPeriod, oscillatorMaType, signalMaType);
      return {
        lines: [],
        markers: calculateMacdFourBarDivergenceMarkers(candles, macd.histogram, color, secondaryColor),
      };
    }

    case 'stochastic': {
      const raw = calculateStochasticRaw(highs, lows, closes, period);
      const k = simpleMovingAverageNullable(raw, period2);
      const d = simpleMovingAverageNullable(k, signalPeriod);
      return {
        lines: [
          { label: '%K', color, values: k },
          { label: '%D', color: secondaryColor, values: d },
        ],
        guideLines: [{ value: 80 }, { value: 20 }],
        guideBand: { from: 20, to: 80, color: 'rgba(41, 98, 255, 0.06)' },
      };
    }

    case 'stoch-rsi': {
      const rsi = calculateRsiValues(values, period2);
      const rsiNumbers = rsi.map((value) => value);
      const stochOfRsi = emptySeries(candles.length);

      for (let index = 0; index < candles.length; index += 1) {
        const current = rsiNumbers[index];
        if (current === null || index < period - 1) continue;

        let highest: number | null = null;
        let lowest: number | null = null;
        let valid = true;
        for (let back = 0; back < period; back += 1) {
          const value = rsiNumbers[index - back];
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

      const k = simpleMovingAverageNullable(stochOfRsi, period3);
      const d = simpleMovingAverageNullable(k, signalPeriod);
      return {
        lines: [
          { label: '%K', color, values: k },
          { label: '%D', color: secondaryColor, values: d },
        ],
        guideLines: [{ value: 80 }, { value: 20 }],
        guideBand: { from: 20, to: 80, color: 'rgba(41, 98, 255, 0.06)' },
      };
    }

    case 'smi': {
      const highest = highestValues(highs, period);
      const lowest = lowestValues(lows, period);
      const relative: Series = closes.map((close, index) => {
        const hh = highest[index];
        const ll = lowest[index];
        return hh !== null && ll !== null ? close - (hh + ll) / 2 : null;
      });
      const range: Series = candles.map((_, index) => {
        const hh = highest[index];
        const ll = lowest[index];
        return hh !== null && ll !== null ? hh - ll : null;
      });
      const relSmoothed = exponentialMovingAverageNullable(
        exponentialMovingAverageNullable(relative, period2),
        period2
      );
      const rangeSmoothed = exponentialMovingAverageNullable(
        exponentialMovingAverageNullable(range, period2),
        period2
      );
      const smi: Series = candles.map((_, index) => {
        const rel = relSmoothed[index];
        const rng = rangeSmoothed[index];
        if (rel === null || rng === null || rng === 0) return null;
        return (200 * rel) / rng;
      });
      const signal = exponentialMovingAverageNullable(smi, period2);
      return {
        lines: [
          { label: 'SMI', color, values: smi },
          { label: 'Signal', color: secondaryColor, values: signal },
        ],
        guideLines: [{ value: 40 }, { value: -40 }],
      };
    }

    case 'cmo': {
      const momUp: number[] = values.map((value, index) =>
        index > 0 ? Math.max(value - values[index - 1], 0) : 0
      );
      const momDown: number[] = values.map((value, index) =>
        index > 0 ? Math.max(values[index - 1] - value, 0) : 0
      );
      const upSum = rollingSumValues(momUp.slice(1), period);
      const downSum = rollingSumValues(momDown.slice(1), period);
      const cmo = emptySeries(values.length);

      for (let index = 1; index < values.length; index += 1) {
        const up = upSum[index - 1];
        const down = downSum[index - 1];
        if (up === null || down === null) continue;
        const total = up + down;
        cmo[index] = total === 0 ? 0 : (100 * (up - down)) / total;
      }

      return {
        lines: [{ label: shortName, color, values: cmo }],
        guideLines: [{ value: 50 }, { value: 0 }, { value: -50 }],
      };
    }

    case 'momentum':
      return {
        lines: [
          {
            label: shortName,
            color,
            values: values.map((value, index) => (index >= period ? value - values[index - period] : null)),
          },
        ],
        guideLines: [{ value: 0 }],
      };

    case 'roc':
      return {
        lines: [
          {
            label: shortName,
            color,
            values: values.map((value, index) => {
              if (index < period || values[index - period] === 0) return null;
              return ((value - values[index - period]) / values[index - period]) * 100;
            }),
          },
        ],
        guideLines: [{ value: 0 }],
      };

    case 'dpo': {
      const barsBack = Math.floor(period / 2) + 1;
      const ma = simpleMovingAverageValues(values, period);
      const dpo = values.map((value, index) => {
        const reference = index - barsBack >= 0 ? ma[index - barsBack] : null;
        return reference !== null ? value - reference : null;
      });
      return { lines: [{ label: shortName, color, values: dpo }], guideLines: [{ value: 0 }] };
    }

    case 'ppo': {
      const fast =
        oscillatorMaType === 'EMA'
          ? exponentialMovingAverageValues(values, fastPeriod)
          : simpleMovingAverageValues(values, fastPeriod);
      const slow =
        oscillatorMaType === 'EMA'
          ? exponentialMovingAverageValues(values, slowPeriod)
          : simpleMovingAverageValues(values, slowPeriod);
      const ppo = combineSeries(fast, slow, (f, s) => (s === 0 ? 0 : ((f - s) / s) * 100));
      return { lines: [{ label: shortName, color, values: ppo }], guideLines: [{ value: 0 }] };
    }

    case 'awesome': {
      const median = candles.map((candle) => (candle.high + candle.low) / 2);
      const ao = subtractSeries(
        simpleMovingAverageValues(median, fastPeriod),
        simpleMovingAverageValues(median, slowPeriod)
      );
      return {
        lines: [],
        histogram: ao,
        histogramColors: deltaColorHistogram(ao, histogramPositiveColor, histogramNegativeColor),
        histogramPositive: histogramPositiveColor,
        histogramNegative: histogramNegativeColor,
        guideLines: [{ value: 0 }],
      };
    }

    case 'adx': {
      const { adx } = calculateDmiSeries(candles, period2, period);
      return { lines: [{ label: shortName, color, values: adx }] };
    }

    case 'dmi': {
      const { plusDi, minusDi, adx } = calculateDmiSeries(candles, period2, period);
      return {
        lines: [
          { label: '+DI', color, values: plusDi },
          { label: '-DI', color: secondaryColor, values: minusDi },
          { label: 'ADX', color: tertiaryColor, values: adx },
        ],
      };
    }

    case 'aroon': {
      const upper = emptySeries(candles.length);
      const lower = emptySeries(candles.length);

      for (let index = period; index < candles.length; index += 1) {
        let highestOffset = 0;
        let lowestOffset = 0;
        let highest = -Infinity;
        let lowest = Infinity;

        for (let offset = 0; offset <= period; offset += 1) {
          const high = highs[index - offset];
          const low = lows[index - offset];
          if (high > highest) {
            highest = high;
            highestOffset = offset;
          }
          if (low < lowest) {
            lowest = low;
            lowestOffset = offset;
          }
        }

        upper[index] = ((period - highestOffset) / period) * 100;
        lower[index] = ((period - lowestOffset) / period) * 100;
      }

      return {
        lines: [
          { label: 'Up', color, values: upper },
          { label: 'Down', color: secondaryColor, values: lower },
        ],
        guideLines: [{ value: 70 }, { value: 30 }],
      };
    }

    case 'cci': {
      const ma = simpleMovingAverageValues(values, period);
      const cci = emptySeries(values.length);

      for (let index = period - 1; index < values.length; index += 1) {
        const mean = ma[index];
        if (mean === null) continue;

        let deviation = 0;
        for (let offset = 0; offset < period; offset += 1) {
          deviation += Math.abs(values[index - offset] - mean);
        }
        deviation /= period;
        cci[index] = deviation === 0 ? 0 : (values[index] - mean) / (0.015 * deviation);
      }

      return {
        lines: [{ label: shortName, color, values: cci }],
        guideLines: [{ value: 100 }, { value: 0 }, { value: -100 }],
        guideBand: { from: -100, to: 100, color: 'rgba(41, 98, 255, 0.06)' },
      };
    }

    case 'crsi': {
      const priceRsi = calculateRsiValues(values, period);
      const streaks: number[] = new Array(values.length).fill(0);
      for (let index = 1; index < values.length; index += 1) {
        const change = values[index] - values[index - 1];
        if (change > 0) streaks[index] = streaks[index - 1] > 0 ? streaks[index - 1] + 1 : 1;
        else if (change < 0) streaks[index] = streaks[index - 1] < 0 ? streaks[index - 1] - 1 : -1;
        else streaks[index] = 0;
      }
      const streakRsi = calculateRsiValues(streaks, period2);
      const oneDayRoc: Series = values.map((value, index) => {
        if (index === 0 || values[index - 1] === 0) return null;
        return ((value - values[index - 1]) / values[index - 1]) * 100;
      });
      const rank = percentRankValues(oneDayRoc, period3);
      const crsi: Series = values.map((_, index) => {
        const a = priceRsi[index];
        const b = streakRsi[index];
        const c = rank[index];
        return a !== null && b !== null && c !== null ? (a + b + c) / 3 : null;
      });
      return {
        lines: [{ label: shortName, color, values: crsi }],
        guideLines: [{ value: 70 }, { value: 30 }],
      };
    }

    case 'coppock': {
      const longRoc: Series = values.map((value, index) => {
        if (index < slowPeriod || values[index - slowPeriod] === 0) return null;
        return ((value - values[index - slowPeriod]) / values[index - slowPeriod]) * 100;
      });
      const shortRoc: Series = values.map((value, index) => {
        if (index < fastPeriod || values[index - fastPeriod] === 0) return null;
        return ((value - values[index - fastPeriod]) / values[index - fastPeriod]) * 100;
      });
      const summed = combineSeries(longRoc, shortRoc, (a, b) => a + b);
      const coppock = weightedMovingAverageNullable(summed, period);
      return { lines: [{ label: shortName, color, values: coppock }], guideLines: [{ value: 0 }] };
    }

    case 'kst': {
      const rocSeries = (length: number): Series =>
        values.map((value, index) => {
          if (index < length || values[index - length] === 0) return null;
          return ((value - values[index - length]) / values[index - length]) * 100;
        });
      const smaRoc1 = simpleMovingAverageNullable(rocSeries(period), 10);
      const smaRoc2 = simpleMovingAverageNullable(rocSeries(period2), 10);
      const smaRoc3 = simpleMovingAverageNullable(rocSeries(period3), 10);
      const smaRoc4 = simpleMovingAverageNullable(rocSeries(period4), 15);
      const kst: Series = values.map((_, index) => {
        const a = smaRoc1[index];
        const b = smaRoc2[index];
        const c = smaRoc3[index];
        const d = smaRoc4[index];
        return a !== null && b !== null && c !== null && d !== null ? a + 2 * b + 3 * c + 4 * d : null;
      });
      const signal = simpleMovingAverageNullable(kst, signalPeriod);
      return {
        lines: [
          { label: 'KST', color, values: kst },
          { label: 'Signal', color: secondaryColor, values: signal },
        ],
        guideLines: [{ value: 0 }],
      };
    }

    case 'tsi': {
      const pc = changeValues(values);
      const absPc = mapSeries(pc, Math.abs);
      const doubleSmoothed = exponentialMovingAverageNullable(
        exponentialMovingAverageNullable(pc, slowPeriod),
        fastPeriod
      );
      const doubleSmoothedAbs = exponentialMovingAverageNullable(
        exponentialMovingAverageNullable(absPc, slowPeriod),
        fastPeriod
      );
      const tsi: Series = values.map((_, index) => {
        const numerator = doubleSmoothed[index];
        const denominator = doubleSmoothedAbs[index];
        if (numerator === null || denominator === null || denominator === 0) return null;
        return (100 * numerator) / denominator;
      });
      const signal = exponentialMovingAverageNullable(tsi, signalPeriod);
      return {
        lines: [
          { label: 'TSI', color, values: tsi },
          { label: 'Signal', color: secondaryColor, values: signal },
        ],
        guideLines: [{ value: 0 }],
      };
    }

    case 'trix': {
      const logValues = values.map((value) => Math.log(Math.max(value, Number.EPSILON)));
      const ema1 = exponentialMovingAverageValues(logValues, period);
      const ema2 = exponentialMovingAverageNullable(ema1, period);
      const ema3 = exponentialMovingAverageNullable(ema2, period);
      const trix: Series = values.map((_, index) => {
        const current = ema3[index];
        const previous = index > 0 ? ema3[index - 1] : null;
        return current !== null && previous !== null ? (current - previous) * 10000 : null;
      });
      return { lines: [{ label: shortName, color, values: trix }], guideLines: [{ value: 0 }] };
    }

    case 'uo': {
      const buyingPressure: number[] = [];
      const trueRange: number[] = [];

      candles.forEach((candle, index) => {
        const previousClose = candles[index - 1]?.close ?? candle.close;
        const trueLow = Math.min(candle.low, previousClose);
        const trueHigh = Math.max(candle.high, previousClose);
        buyingPressure.push(candle.close - trueLow);
        trueRange.push(trueHigh - trueLow);
      });

      const average = (length: number): Series => {
        const bpSum = rollingSumValues(buyingPressure, length);
        const trSum = rollingSumValues(trueRange, length);
        return combineSeries(bpSum, trSum, (bp, tr) => (tr === 0 ? 0 : bp / tr));
      };

      const fast = average(fastPeriod);
      const middle = average(period);
      const slow = average(slowPeriod);
      const uo: Series = candles.map((_, index) => {
        const f = fast[index];
        const m = middle[index];
        const s = slow[index];
        if (f === null || m === null || s === null) return null;
        return (100 * (4 * f + 2 * m + s)) / 7;
      });

      return { lines: [{ label: shortName, color, values: uo }] };
    }

    case 'willr': {
      const highest = highestValues(highs, period);
      const lowest = lowestValues(lows, period);
      const willr: Series = closes.map((close, index) => {
        const hh = highest[index];
        const ll = lowest[index];
        if (hh === null || ll === null || hh === ll) return null;
        return (100 * (close - hh)) / (hh - ll);
      });
      return {
        lines: [{ label: shortName, color, values: willr }],
        guideLines: [{ value: -20 }, { value: -80 }],
        guideBand: { from: -80, to: -20, color: 'rgba(126, 87, 194, 0.08)' },
      };
    }

    case 'fisher': {
      const hl2 = candles.map((candle) => (candle.high + candle.low) / 2);
      const highest = highestValues(hl2, period);
      const lowest = lowestValues(hl2, period);
      const fisher = emptySeries(candles.length);
      let value = 0;
      let previousFisher = 0;
      let started = false;

      for (let index = 0; index < candles.length; index += 1) {
        const hh = highest[index];
        const ll = lowest[index];
        if (hh === null || ll === null) continue;

        const range = hh - ll;
        const position = range === 0 ? 0 : (hl2[index] - ll) / range;
        value = 0.66 * (position - 0.5) + 0.67 * value;
        value = clampValue(value, -0.999, 0.999);
        const current = 0.5 * Math.log((1 + value) / (1 - value)) + 0.5 * previousFisher;
        fisher[index] = current;
        previousFisher = current;
        started = true;
      }

      const trigger: Series = fisher.map((_, index) => (index > 0 ? fisher[index - 1] : null));
      if (!started) return { lines: [] };

      return {
        lines: [
          { label: 'Fisher', color, values: fisher },
          { label: 'Trigger', color: secondaryColor, values: trigger },
        ],
        guideLines: [{ value: 1.5 }, { value: 0.75 }, { value: 0 }, { value: -0.75 }, { value: -1.5 }],
      };
    }

    case 'rvgi': {
      const closeOpen = candles.map((candle) => candle.close - candle.open);
      const highLow = candles.map((candle) => candle.high - candle.low);
      const numerator = rollingSumNullable(symmetricalWeightedValues(closeOpen), period);
      const denominator = rollingSumNullable(symmetricalWeightedValues(highLow), period);
      const rvgi = combineSeries(numerator, denominator, (n, d) => (d === 0 ? 0 : n / d));
      const rvgiNumbers = rvgi.map((value) => value);
      const signal: Series = rvgiNumbers.map((_, index) => {
        const v0 = rvgiNumbers[index];
        const v1 = index >= 1 ? rvgiNumbers[index - 1] : null;
        const v2 = index >= 2 ? rvgiNumbers[index - 2] : null;
        const v3 = index >= 3 ? rvgiNumbers[index - 3] : null;
        if (v0 === null || v1 === null || v2 === null || v3 === null) return null;
        return (v0 + 2 * v1 + 2 * v2 + v3) / 6;
      });
      return {
        lines: [
          { label: 'RVGI', color, values: rvgi },
          { label: 'Signal', color: secondaryColor, values: signal },
        ],
        guideLines: [{ value: 0 }],
      };
    }

    case 'rvi': {
      const deviation = standardDeviationValues(values, period);
      const upMove: Series = values.map((value, index) => {
        if (index === 0 || deviation[index] === null) return null;
        return value - values[index - 1] <= 0 ? 0 : deviation[index];
      });
      const downMove: Series = values.map((value, index) => {
        if (index === 0 || deviation[index] === null) return null;
        return value - values[index - 1] > 0 ? 0 : deviation[index];
      });
      const upper = exponentialMovingAverageNullable(upMove, period2);
      const lower = exponentialMovingAverageNullable(downMove, period2);
      const rvi = combineSeries(upper, lower, (up, down) => (up + down === 0 ? 0 : (100 * up) / (up + down)));
      return {
        lines: [{ label: shortName, color, values: rvi }],
        guideLines: [{ value: 80 }, { value: 20 }],
      };
    }

    case 'smi-ergodic':
    case 'smi-ergodic-osc': {
      const pc = changeValues(values);
      const absPc = mapSeries(pc, Math.abs);
      const doubleSmoothed = exponentialMovingAverageNullable(
        exponentialMovingAverageNullable(pc, fastPeriod),
        slowPeriod
      );
      const doubleSmoothedAbs = exponentialMovingAverageNullable(
        exponentialMovingAverageNullable(absPc, fastPeriod),
        slowPeriod
      );
      const smi: Series = values.map((_, index) => {
        const numerator = doubleSmoothed[index];
        const denominator = doubleSmoothedAbs[index];
        if (numerator === null || denominator === null || denominator === 0) return null;
        return numerator / denominator;
      });
      const signal = exponentialMovingAverageNullable(smi, signalPeriod);

      if (definition.formula === 'smi-ergodic') {
        return {
          lines: [
            { label: 'SMI', color, values: smi },
            { label: 'Signal', color: secondaryColor, values: signal },
          ],
          guideLines: [{ value: 0 }],
        };
      }

      const oscillator = subtractSeries(smi, signal);
      return {
        lines: [],
        histogram: oscillator,
        histogramColors: signColorHistogram(oscillator, histogramPositiveColor, histogramNegativeColor),
        histogramPositive: histogramPositiveColor,
        histogramNegative: histogramNegativeColor,
        guideLines: [{ value: 0 }],
      };
    }

    case 'bop': {
      const bop = candles.map((candle) => {
        const range = candle.high - candle.low;
        return range === 0 ? 0 : (candle.close - candle.open) / range;
      });
      return { lines: [{ label: shortName, color, values: bop }], guideLines: [{ value: 0 }] };
    }

    case 'bbtrend': {
      const shortBands = calculateBollingerBands(values, period, stdDev);
      const longBands = calculateBollingerBands(values, period2, stdDev);
      const bbtrend: Series = values.map((_, index) => {
        const lowerShort = shortBands.lower[index];
        const upperShort = shortBands.upper[index];
        const basisShort = shortBands.basis[index];
        const lowerLong = longBands.lower[index];
        const upperLong = longBands.upper[index];
        if (
          lowerShort === null ||
          upperShort === null ||
          basisShort === null ||
          lowerLong === null ||
          upperLong === null ||
          basisShort === 0
        ) {
          return null;
        }
        return ((Math.abs(lowerShort - lowerLong) - Math.abs(upperShort - upperLong)) / basisShort) * 100;
      });
      return {
        lines: [],
        histogram: bbtrend,
        histogramColors: signColorHistogram(bbtrend, histogramPositiveColor, histogramNegativeColor),
        histogramPositive: histogramPositiveColor,
        histogramNegative: histogramNegativeColor,
        guideLines: [{ value: 0 }],
      };
    }

    case 'bbp': {
      const ema = exponentialMovingAverageValues(closes, period);
      const bbp: Series = candles.map((candle, index) => {
        const emaValue = ema[index];
        return emaValue !== null ? candle.high + candle.low - 2 * emaValue : null;
      });
      return { lines: [{ label: shortName, color, values: bbp }], guideLines: [{ value: 0 }] };
    }

    case 'chop': {
      const atrSum = rollingSumValues(trueRangeValues(candles), period);
      const highest = highestValues(highs, period);
      const lowest = lowestValues(lows, period);
      const chop: Series = candles.map((_, index) => {
        const sum = atrSum[index];
        const hh = highest[index];
        const ll = lowest[index];
        if (sum === null || hh === null || ll === null || hh === ll || sum <= 0) return null;
        return (100 * Math.log10(sum / (hh - ll))) / Math.log10(period);
      });
      return {
        lines: [{ label: shortName, color, values: chop }],
        guideLines: [{ value: 61.8 }, { value: 38.2 }],
        guideBand: { from: 38.2, to: 61.8, color: 'rgba(41, 98, 255, 0.06)' },
      };
    }

    case 'chop-zone': {
      const hlc3 = candles.map((candle) => (candle.high + candle.low + candle.close) / 3);
      const highest = highestValues(highs, period);
      const lowest = lowestValues(lows, period);
      const ema34 = exponentialMovingAverageValues(closes, period2);
      const columnValues = emptySeries(candles.length);
      const colors: Array<string | null> = new Array(candles.length).fill(null);

      for (let index = 0; index < candles.length; index += 1) {
        const hh = highest[index];
        const ll = lowest[index];
        const emaCurrent = ema34[index];
        const emaPrevious = index > 0 ? ema34[index - 1] : null;
        if (hh === null || ll === null || emaCurrent === null || emaPrevious === null || hh === ll) continue;

        const span = (25 / (hh - ll)) * ll;
        const y2 = ((emaPrevious - emaCurrent) / hlc3[index]) * span;
        const c = Math.sqrt(1 + y2 * y2);
        const angleMagnitude = Math.round((Math.acos(1 / c) * 180) / Math.PI);
        const angle = y2 > 0 ? -angleMagnitude : angleMagnitude;

        columnValues[index] = 1;
        if (angle >= 5) colors[index] = '#26c6da';
        else if (angle >= 3.57) colors[index] = '#43a047';
        else if (angle >= 2.14) colors[index] = '#a5d6a7';
        else if (angle >= 0.71) colors[index] = '#009688';
        else if (angle <= -5) colors[index] = '#d50000';
        else if (angle <= -3.57) colors[index] = '#e57373';
        else if (angle <= -2.14) colors[index] = '#ff6d00';
        else if (angle <= -0.71) colors[index] = '#ffb74d';
        else colors[index] = '#fdd835';
      }

      return {
        lines: [],
        histogram: columnValues,
        histogramColors: colors,
        min: 0,
        max: 1,
      };
    }

    case 'atr':
      return {
        lines: [
          { label: shortName, color, values: smoothedAverageBy(trueRangeValues(candles), period, smoothingType) },
        ],
      };

    case 'adr': {
      const ranges = candles.map((candle) => candle.high - candle.low);
      return { lines: [{ label: shortName, color, values: simpleMovingAverageValues(ranges, period) }] };
    }

    case 'hv': {
      const intervalMs = inferIntervalMs(candles);
      const annual = 365;
      const per = intervalMs <= DAY_MS ? 1 : intervalMs <= 7 * DAY_MS ? 7 : 30;
      const logReturns: Series = closes.map((close, index) => {
        if (index === 0 || closes[index - 1] === 0) return null;
        return Math.log(close / closes[index - 1]);
      });
      const compact: number[] = [];
      const positions: number[] = [];
      logReturns.forEach((value, index) => {
        if (value !== null) {
          compact.push(value);
          positions.push(index);
        }
      });
      const deviation = standardDeviationValues(compact, period);
      const hv = emptySeries(candles.length);
      deviation.forEach((value, position) => {
        if (value !== null) hv[positions[position]] = 100 * value * Math.sqrt(annual / per);
      });
      return { lines: [{ label: shortName, color, values: hv }] };
    }

    case 'mass': {
      const range = candles.map((candle) => candle.high - candle.low);
      const ema9 = exponentialMovingAverageValues(range, 9);
      const ema9of9 = exponentialMovingAverageNullable(ema9, 9);
      const ratio = combineSeries(ema9, ema9of9, (a, b) => (b === 0 ? 0 : a / b));
      const mass = rollingSumNullable(ratio, period);
      return { lines: [{ label: shortName, color, values: mass }] };
    }

    case 'vortex': {
      const trSum = rollingSumValues(trueRangeValues(candles), period);
      const vmPlus: number[] = candles.map((candle, index) =>
        index > 0 ? Math.abs(candle.high - candles[index - 1].low) : 0
      );
      const vmMinus: number[] = candles.map((candle, index) =>
        index > 0 ? Math.abs(candle.low - candles[index - 1].high) : 0
      );
      const vmPlusSum = rollingSumValues(vmPlus.slice(1), period);
      const vmMinusSum = rollingSumValues(vmMinus.slice(1), period);
      const viPlus = emptySeries(candles.length);
      const viMinus = emptySeries(candles.length);

      for (let index = 1; index < candles.length; index += 1) {
        const tr = trSum[index];
        const plus = vmPlusSum[index - 1];
        const minus = vmMinusSum[index - 1];
        if (tr === null || plus === null || minus === null || tr === 0) continue;
        viPlus[index] = plus / tr;
        viMinus[index] = minus / tr;
      }

      return {
        lines: [
          { label: 'VI+', color, values: viPlus },
          { label: 'VI-', color: secondaryColor, values: viMinus },
        ],
      };
    }

    case 'efi': {
      const force: Series = candles.map((candle, index) =>
        index > 0 ? (candle.close - candles[index - 1].close) * candle.volume : null
      );
      return {
        lines: [{ label: shortName, color, values: exponentialMovingAverageNullable(force, period) }],
        guideLines: [{ value: 0 }],
      };
    }

    case 'eom': {
      const divisor = 10000;
      const eomRaw: Series = candles.map((candle, index) => {
        if (index === 0 || candle.volume === 0) return null;
        const previous = candles[index - 1];
        const midMove = (candle.high + candle.low) / 2 - (previous.high + previous.low) / 2;
        return (divisor * midMove * (candle.high - candle.low)) / candle.volume;
      });
      return {
        lines: [{ label: shortName, color, values: simpleMovingAverageNullable(eomRaw, period) }],
        guideLines: [{ value: 0 }],
      };
    }

    case 'obv': {
      const obv = emptySeries(candles.length);
      let runningTotal = 0;
      candles.forEach((candle, index) => {
        if (index > 0) {
          const change = candle.close - candles[index - 1].close;
          if (change > 0) runningTotal += candle.volume;
          else if (change < 0) runningTotal -= candle.volume;
        }
        obv[index] = runningTotal;
      });
      return { lines: [{ label: shortName, color, values: obv }] };
    }

    case 'pvt': {
      const pvt = emptySeries(candles.length);
      let runningTotal = 0;
      candles.forEach((candle, index) => {
        if (index > 0 && candles[index - 1].close !== 0) {
          runningTotal +=
            ((candle.close - candles[index - 1].close) / candles[index - 1].close) * candle.volume;
        }
        pvt[index] = runningTotal;
      });
      return { lines: [{ label: shortName, color, values: pvt }] };
    }

    case 'adl':
      return { lines: [{ label: shortName, color, values: calculateAccumulationDistributionValues(candles) }] };

    case 'cmf': {
      const moneyFlowVolume = candles.map((candle) => {
        const range = candle.high - candle.low;
        const multiplierValue =
          range === 0 ? 0 : (candle.close - candle.low - (candle.high - candle.close)) / range;
        return multiplierValue * candle.volume;
      });
      const mfvSum = rollingSumValues(moneyFlowVolume, period);
      const volSum = rollingSumValues(volumes, period);
      const cmf = combineSeries(mfvSum, volSum, (mfv, vol) => (vol === 0 ? 0 : mfv / vol));
      return { lines: [{ label: shortName, color, values: cmf }], guideLines: [{ value: 0 }] };
    }

    case 'chaikin-osc': {
      const adl = calculateAccumulationDistributionValues(candles);
      const fast = exponentialMovingAverageNullable(adl, fastPeriod);
      const slow = exponentialMovingAverageNullable(adl, slowPeriod);
      return {
        lines: [{ label: shortName, color, values: subtractSeries(fast, slow) }],
        guideLines: [{ value: 0 }],
      };
    }

    case 'klinger': {
      const hlc3 = candles.map((candle) => (candle.high + candle.low + candle.close) / 3);
      const signedVolume: Series = candles.map((candle, index) => {
        if (index === 0) return null;
        return hlc3[index] >= hlc3[index - 1] ? candle.volume : -candle.volume;
      });
      const fast = exponentialMovingAverageNullable(signedVolume, 34);
      const slow = exponentialMovingAverageNullable(signedVolume, 55);
      const kvo = subtractSeries(fast, slow);
      const signal = exponentialMovingAverageNullable(kvo, 13);
      return {
        lines: [
          { label: 'KVO', color, values: kvo },
          { label: 'Signal', color: secondaryColor, values: signal },
        ],
        guideLines: [{ value: 0 }],
      };
    }

    case 'mfi': {
      const typical = candles.map((candle) => (candle.high + candle.low + candle.close) / 3);
      const positiveFlow: number[] = new Array(candles.length).fill(0);
      const negativeFlow: number[] = new Array(candles.length).fill(0);

      for (let index = 1; index < candles.length; index += 1) {
        const rawFlow = typical[index] * candles[index].volume;
        if (typical[index] > typical[index - 1]) positiveFlow[index] = rawFlow;
        else if (typical[index] < typical[index - 1]) negativeFlow[index] = rawFlow;
      }

      const positiveSum = rollingSumValues(positiveFlow.slice(1), period);
      const negativeSum = rollingSumValues(negativeFlow.slice(1), period);
      const mfi = emptySeries(candles.length);

      for (let index = 1; index < candles.length; index += 1) {
        const positive = positiveSum[index - 1];
        const negative = negativeSum[index - 1];
        if (positive === null || negative === null) continue;
        mfi[index] = negative === 0 ? 100 : 100 - 100 / (1 + positive / negative);
      }

      return {
        lines: [{ label: shortName, color, values: mfi }],
        guideLines: [{ value: 80 }, { value: 50 }, { value: 20 }],
        guideBand: { from: 20, to: 80, color: 'rgba(126, 87, 194, 0.08)' },
      };
    }

    case 'net-volume': {
      const netVolume: Series = candles.map((candle, index) => {
        if (index === 0) return 0;
        const change = candle.close - candles[index - 1].close;
        if (change > 0) return candle.volume;
        if (change < 0) return -candle.volume;
        return 0;
      });
      return {
        lines: [],
        histogram: netVolume,
        histogramColors: signColorHistogram(netVolume, histogramPositiveColor, histogramNegativeColor),
        histogramPositive: histogramPositiveColor,
        histogramNegative: histogramNegativeColor,
        guideLines: [{ value: 0 }],
      };
    }

    case 'vol-osc': {
      const shortEma = exponentialMovingAverageValues(volumes, fastPeriod);
      const longEma = exponentialMovingAverageValues(volumes, slowPeriod);
      const osc = combineSeries(shortEma, longEma, (short, long) =>
        long === 0 ? 0 : (100 * (short - long)) / long
      );
      return { lines: [{ label: shortName, color, values: osc }], guideLines: [{ value: 0 }] };
    }

    case '24h-volume': {
      const intervalMs = inferIntervalMs(candles);
      const window = Math.max(1, Math.round(DAY_MS / intervalMs));
      const quoteVolume = candles.map((candle) => candle.volume * candle.close);
      const summed = rollingSumValues(quoteVolume, Math.min(window, candles.length));
      return { lines: [{ label: shortName, color, values: summed }] };
    }

    case 'rvol': {
      const intervalMs = inferIntervalMs(candles);
      const cumulativeByDay = emptySeries(candles.length);
      let dayKey = '';
      let cumulative = 0;
      const history = new Map<number, number[]>();
      const result = emptySeries(candles.length);

      candles.forEach((candle, index) => {
        const date = new Date(candle.time);
        const nextKey = `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`;
        if (nextKey !== dayKey) {
          dayKey = nextKey;
          cumulative = 0;
        }
        cumulative += candle.volume;
        cumulativeByDay[index] = cumulative;

        const bucket = Math.floor((candle.time % DAY_MS) / intervalMs);
        const past = history.get(bucket) ?? [];
        if (past.length > 0) {
          const window = past.slice(-period);
          const mean = window.reduce((sum, item) => sum + item, 0) / window.length;
          result[index] = mean === 0 ? null : cumulative / mean;
        }
        past.push(cumulative);
        history.set(bucket, past);
      });

      return {
        lines: [],
        histogram: result,
        histogramColors: result.map((value) =>
          value === null ? null : value >= 1 ? histogramPositiveColor : histogramNegativeColor
        ),
        histogramPositive: histogramPositiveColor,
        histogramNegative: histogramNegativeColor,
        guideLines: [{ value: 1 }],
      };
    }

    case 'asi': {
      const limit = sanitizeFloat(settings.multiplier, defaults.multiplier ?? 10000, 0.0001, 1000000);
      const asi = emptySeries(candles.length);
      let runningTotal = 0;

      for (let index = 1; index < candles.length; index += 1) {
        const candle = candles[index];
        const previous = candles[index - 1];
        const r1 = Math.abs(candle.high - previous.close);
        const r2 = Math.abs(candle.low - previous.close);
        const r3 = candle.high - candle.low;
        const r4 = Math.abs(previous.close - previous.open);
        let r: number;
        if (r1 >= r2 && r1 >= r3) r = r1 - 0.5 * r2 + 0.25 * r4;
        else if (r2 >= r1 && r2 >= r3) r = r2 - 0.5 * r1 + 0.25 * r4;
        else r = r3 + 0.25 * r4;

        const k = Math.max(r1, r2);
        if (r === 0 || limit === 0) {
          asi[index] = runningTotal;
          continue;
        }

        const swing =
          50 *
          ((candle.close - previous.close +
            0.5 * (candle.close - candle.open) +
            0.25 * (previous.close - previous.open)) /
            r) *
          (k / limit);
        runningTotal += swing;
        asi[index] = runningTotal;
      }

      return { lines: [{ label: shortName, color, values: asi }], guideLines: [{ value: 0 }] };
    }

    case 'woodies-cci': {
      const computeCci = (length: number): Series => {
        const typical = candles.map((candle) => (candle.high + candle.low + candle.close) / 3);
        const ma = simpleMovingAverageValues(typical, length);
        const cci = emptySeries(candles.length);

        for (let index = length - 1; index < candles.length; index += 1) {
          const mean = ma[index];
          if (mean === null) continue;
          let deviation = 0;
          for (let offset = 0; offset < length; offset += 1) {
            deviation += Math.abs(typical[index - offset] - mean);
          }
          deviation /= length;
          cci[index] = deviation === 0 ? 0 : (typical[index] - mean) / (0.015 * deviation);
        }

        return cci;
      };

      const cciMain = computeCci(period);
      const cciTurbo = computeCci(period2);
      return {
        lines: [{ label: 'Turbo', color: secondaryColor, values: cciTurbo }],
        histogram: cciMain,
        histogramColors: signColorHistogram(cciMain, histogramPositiveColor, histogramNegativeColor),
        histogramPositive: histogramPositiveColor,
        histogramNegative: histogramNegativeColor,
        guideLines: [{ value: 100 }, { value: 0 }, { value: -100 }],
      };
    }

    default:
      return { lines: [] };
  }
};

const TECHNICAL_DEFINITIONS: IndicatorDefinition[] = [
  {
    id: 'volume',
    name: 'Volume',
    shortName: 'Vol',
    description: 'Exchange volume bars',
    category: 'Volume',
    pane: 'volume',
    formula: 'volume',
    defaults: { color: '#26a69a', secondaryColor: '#ef5350' },
    singleton: true,
  },
  {
    id: '24h-volume',
    name: '24-hour Volume',
    shortName: '24h Vol',
    description: 'Rolling 24-hour traded volume in quote currency',
    category: 'Volume',
    pane: 'oscillator',
    formula: '24h-volume',
    defaults: { color: '#2962ff' },
  },
  {
    id: 'adl',
    name: 'Accumulation/Distribution',
    shortName: 'A/D',
    description: 'Volume accumulation distribution line',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'adl',
    defaults: { color: '#2962ff' },
  },
  {
    id: 'asi',
    name: 'Accumulative Swing Index',
    shortName: 'ASI',
    description: 'Cumulative Wilder swing index',
    category: 'Trend',
    pane: 'oscillator',
    formula: 'asi',
    defaults: { multiplier: 10000, color: '#2962ff' },
  },
  {
    id: 'alma',
    name: 'Arnaud Legoux Moving Average',
    shortName: 'ALMA',
    description: 'Gaussian weighted moving average',
    category: 'Trend',
    pane: 'price',
    formula: 'alma',
    defaults: { period: 9, offset: 0.85, sigma: 6, source: 'close', color: '#2962ff' },
  },
  {
    id: 'aroon',
    name: 'Aroon',
    shortName: 'Aroon',
    description: 'Bars since highest high and lowest low',
    category: 'Trend',
    pane: 'oscillator',
    formula: 'aroon',
    defaults: { period: 14, color: '#ff6d00', secondaryColor: '#2962ff' },
  },
  {
    id: 'auto-trend-lines',
    name: 'Auto Trend Lines',
    shortName: 'Auto TL',
    description: 'Confirmed pivot trend lines ranked by structural strength',
    category: 'Trend',
    pane: 'price',
    formula: 'auto-trendlines',
    defaults: {
      period: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.pivotBars,
      period2: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.lookbackBars,
      period3: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.minTouches,
      period4: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.maxLinesPerSide,
      multiplier: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.atrTolerance,
      automaticTrendLineVersion: AUTOMATIC_TREND_LINE_SETTINGS_VERSION,
      color: '#f23645',
      secondaryColor: '#089981',
    },
  },
  {
    id: 'adr',
    name: 'Average Day Range',
    shortName: 'ADR',
    description: 'Average bar range over the period',
    category: 'Volatility',
    pane: 'oscillator',
    formula: 'adr',
    defaults: { period: 14, color: '#2962ff' },
  },
  {
    id: 'adx',
    name: 'Average Directional Index',
    shortName: 'ADX',
    description: 'Trend strength from directional movement',
    category: 'Trend',
    pane: 'oscillator',
    formula: 'adx',
    defaults: { period: 14, period2: 14, color: '#f23645' },
  },
  {
    id: 'atr',
    name: 'Average True Range',
    shortName: 'ATR',
    description: 'Average true range volatility',
    category: 'Volatility',
    pane: 'oscillator',
    formula: 'atr',
    defaults: { period: 14, smoothingType: 'RMA', color: '#b71c1c' },
  },
  {
    id: 'awesome',
    name: 'Awesome Oscillator',
    shortName: 'AO',
    description: 'Median price momentum histogram',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'awesome',
    defaults: { fastPeriod: 5, slowPeriod: 34, histogramPositiveColor: '#089981', histogramNegativeColor: '#f23645' },
  },
  {
    id: 'bop',
    name: 'Balance of Power',
    shortName: 'BOP',
    description: 'Close versus open strength inside the bar range',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'bop',
    defaults: { color: '#f23645' },
  },
  {
    id: 'bbtrend',
    name: 'BBTrend',
    shortName: 'BBTrend',
    description: 'Bollinger Bands trend strength histogram',
    category: 'Trend',
    pane: 'oscillator',
    formula: 'bbtrend',
    defaults: {
      period: 20,
      period2: 50,
      stdDev: 2,
      histogramPositiveColor: '#089981',
      histogramNegativeColor: '#f23645',
    },
  },
  {
    id: 'bb',
    name: 'Bollinger Bands',
    shortName: 'BB',
    description: 'SMA envelope with standard deviation bands',
    category: 'Volatility',
    pane: 'price',
    formula: 'bb',
    defaults: {
      period: 20,
      source: 'close',
      stdDev: 2,
      color: '#2962ff',
      secondaryColor: '#f23645',
      tertiaryColor: '#089981',
      fillColor: 'rgba(41, 98, 255, 0.08)',
    },
  },
  {
    id: 'bb-percent',
    name: 'Bollinger Bands %B',
    shortName: 'BB %B',
    description: 'Close position inside Bollinger Bands',
    category: 'Volatility',
    pane: 'oscillator',
    formula: 'bb-percent',
    defaults: { period: 20, source: 'close', stdDev: 2, color: '#2962ff' },
  },
  {
    id: 'bb-width',
    name: 'Bollinger BandWidth',
    shortName: 'BBW',
    description: 'Relative Bollinger Band width',
    category: 'Volatility',
    pane: 'oscillator',
    formula: 'bb-width',
    defaults: { period: 20, source: 'close', stdDev: 2, color: '#7e57c2' },
  },
  {
    id: 'bbp',
    name: 'Bull Bear Power',
    shortName: 'BBP',
    description: 'Combined bull and bear power versus EMA',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'bbp',
    defaults: { period: 13, color: '#f23645' },
  },
  {
    id: 'cmf',
    name: 'Chaikin Money Flow',
    shortName: 'CMF',
    description: 'Volume-weighted accumulation over the period',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'cmf',
    defaults: { period: 20, color: '#43a047' },
  },
  {
    id: 'chaikin-osc',
    name: 'Chaikin Oscillator',
    shortName: 'Chaikin Osc',
    description: 'EMA difference of accumulation distribution',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'chaikin-osc',
    defaults: { fastPeriod: 3, slowPeriod: 10, color: '#2962ff' },
  },
  {
    id: 'chande-kroll',
    name: 'Chande Kroll Stop',
    shortName: 'CKS',
    description: 'ATR based long and short stop levels',
    category: 'Trend',
    pane: 'price',
    formula: 'chande-kroll',
    defaults: { period: 10, multiplier: 1, period2: 9, color: '#089981', secondaryColor: '#f23645' },
  },
  {
    id: 'cmo',
    name: 'Chande Momentum Oscillator',
    shortName: 'CMO',
    description: 'Momentum of gains versus losses',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'cmo',
    defaults: { period: 9, source: 'close', color: '#2962ff' },
  },
  {
    id: 'chop-zone',
    name: 'Chop Zone',
    shortName: 'CZ',
    description: 'EMA slope angle classification columns',
    category: 'Trend',
    pane: 'oscillator',
    formula: 'chop-zone',
    defaults: { period: 30, period2: 34 },
  },
  {
    id: 'chop',
    name: 'Choppiness Index',
    shortName: 'CHOP',
    description: 'Trendiness versus sideways chop',
    category: 'Volatility',
    pane: 'oscillator',
    formula: 'chop',
    defaults: { period: 14, color: '#2962ff' },
  },
  {
    id: 'cci',
    name: 'Commodity Channel Index',
    shortName: 'CCI',
    description: 'Deviation from typical price average',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'cci',
    defaults: { period: 20, source: 'hlc3', color: '#2962ff' },
  },
  {
    id: 'crsi',
    name: 'Connors RSI',
    shortName: 'CRSI',
    description: 'Composite RSI of price, streak, and rank',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'crsi',
    defaults: { period: 3, period2: 2, period3: 100, source: 'close', color: '#2962ff' },
  },
  {
    id: 'coppock',
    name: 'Coppock Curve',
    shortName: 'Coppock',
    description: 'Weighted moving average of summed ROCs',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'coppock',
    defaults: { period: 10, slowPeriod: 14, fastPeriod: 11, source: 'close', color: '#2962ff' },
  },
  {
    id: 'dpo',
    name: 'Detrended Price Oscillator',
    shortName: 'DPO',
    description: 'Price distance from displaced moving average',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'dpo',
    defaults: { period: 21, color: '#2962ff' },
  },
  {
    id: 'dmi',
    name: 'Directional Movement Index',
    shortName: 'DMI',
    description: 'Directional movement with ADX',
    category: 'Trend',
    pane: 'oscillator',
    formula: 'dmi',
    defaults: { period: 14, period2: 14, color: '#2962ff', secondaryColor: '#ff6d00', tertiaryColor: '#f23645' },
  },
  {
    id: 'donchian',
    name: 'Donchian Channels',
    shortName: 'DC',
    description: 'High and low price channels',
    category: 'Volatility',
    pane: 'price',
    formula: 'donchian',
    defaults: {
      period: 20,
      color: '#2962ff',
      secondaryColor: '#2962ff',
      tertiaryColor: '#ff6d00',
      fillColor: 'rgba(41, 98, 255, 0.06)',
    },
  },
  {
    id: 'dema',
    name: 'Double EMA',
    shortName: 'DEMA',
    description: 'Double exponential moving average',
    category: 'Trend',
    pane: 'price',
    formula: 'dema',
    defaults: { period: 9, source: 'close', color: '#43a047' },
  },
  {
    id: 'eom',
    name: 'Ease of Movement',
    shortName: 'EOM',
    description: 'Price movement relative to volume',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'eom',
    defaults: { period: 14, color: '#2962ff' },
  },
  {
    id: 'efi',
    name: 'Elder Force Index',
    shortName: 'EFI',
    description: 'Price change weighted by volume',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'efi',
    defaults: { period: 13, color: '#2962ff' },
  },
  {
    id: 'env',
    name: 'Envelope',
    shortName: 'ENV',
    description: 'Percent envelope around a moving average',
    category: 'Trend',
    pane: 'price',
    formula: 'env',
    defaults: {
      period: 20,
      percent: 10,
      source: 'close',
      oscillatorMaType: 'SMA',
      color: '#ff6d00',
      secondaryColor: '#2962ff',
      tertiaryColor: '#2962ff',
      fillColor: 'rgba(41, 98, 255, 0.06)',
    },
  },
  {
    id: 'fisher',
    name: 'Fisher Transform',
    shortName: 'Fisher',
    description: 'Gaussian transform of price extremes',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'fisher',
    defaults: { period: 9, color: '#2962ff', secondaryColor: '#ff6d00' },
  },
  {
    id: 'hv',
    name: 'Historical Volatility',
    shortName: 'HV',
    description: 'Annualized standard deviation of returns',
    category: 'Volatility',
    pane: 'oscillator',
    formula: 'hv',
    defaults: { period: 10, color: '#2962ff' },
  },
  {
    id: 'hma',
    name: 'Hull Moving Average',
    shortName: 'HMA',
    description: 'Fast low-lag weighted moving average',
    category: 'Trend',
    pane: 'price',
    formula: 'hma',
    defaults: { period: 9, source: 'close', color: '#ff6d00' },
  },
  {
    id: 'ichimoku',
    name: 'Ichimoku Cloud',
    shortName: 'Ichimoku',
    description: 'Cloud with conversion, base, and spans',
    category: 'Trend',
    pane: 'price',
    formula: 'ichimoku',
    defaults: {
      period: 9,
      period2: 26,
      period3: 52,
      period4: 26,
      color: '#2962ff',
      secondaryColor: '#b71c1c',
      tertiaryColor: '#43a047',
      quaternaryColor: '#a5d6a7',
      quinaryColor: '#ef9a9a',
    },
  },
  {
    id: 'keltner',
    name: 'Keltner Channels',
    shortName: 'KC',
    description: 'EMA bands offset by average true range',
    category: 'Volatility',
    pane: 'price',
    formula: 'keltner',
    defaults: {
      period: 20,
      multiplier: 2,
      period2: 10,
      source: 'close',
      color: '#2962ff',
      secondaryColor: '#2962ff',
      tertiaryColor: '#2962ff',
      fillColor: 'rgba(41, 98, 255, 0.06)',
    },
  },
  {
    id: 'klinger',
    name: 'Klinger Oscillator',
    shortName: 'KVO',
    description: 'Volume force oscillator with signal',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'klinger',
    defaults: { color: '#2962ff', secondaryColor: '#43a047' },
  },
  {
    id: 'kst',
    name: 'Know Sure Thing',
    shortName: 'KST',
    description: 'Weighted sum of smoothed rate of change',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'kst',
    defaults: {
      period: 10,
      period2: 15,
      period3: 20,
      period4: 30,
      signalPeriod: 9,
      source: 'close',
      color: '#43a047',
      secondaryColor: '#f23645',
    },
  },
  {
    id: 'lsma',
    name: 'Least Squares Moving Average',
    shortName: 'LSMA',
    description: 'Linear regression endpoint average',
    category: 'Trend',
    pane: 'price',
    formula: 'lsma',
    defaults: { period: 25, offset: 0, source: 'close', color: '#43a047' },
  },
  {
    id: 'linreg-channel',
    name: 'Linear Regression Channel',
    shortName: 'LinReg',
    description: 'Regression line with deviation channel',
    category: 'Trend',
    pane: 'price',
    formula: 'linreg-channel',
    defaults: {
      period: 100,
      multiplier: 2,
      source: 'close',
      color: '#f23645',
      secondaryColor: '#2962ff',
      tertiaryColor: '#2962ff',
      fillColor: 'rgba(41, 98, 255, 0.06)',
    },
  },
  {
    id: 'ma-cross',
    name: 'SMA Cross',
    shortName: 'SMA Cross',
    description: 'Two simple moving averages with cross markers',
    category: 'Trend',
    pane: 'price',
    formula: 'ma-cross',
    defaults: { period: 9, period2: 21, source: 'close', color: '#2962ff', secondaryColor: '#ff6d00', tertiaryColor: '#ff9800' },
  },
  {
    id: 'ema-cross',
    name: 'EMA Cross',
    shortName: 'EMA Cross',
    description: 'Two exponential moving averages with cross markers',
    category: 'Trend',
    pane: 'price',
    formula: 'ema-cross',
    defaults: { period: 9, period2: 21, source: 'close', color: '#2962ff', secondaryColor: '#ff6d00', tertiaryColor: '#ff9800' },
  },
  {
    id: 'ema-ma',
    name: 'EMA + MA',
    shortName: 'EMA+MA',
    description: 'Exponential and simple moving averages together',
    category: 'Trend',
    pane: 'price',
    formula: 'ema-ma',
    defaults: { period: 9, period2: 21, source: 'close', color: '#2962ff', secondaryColor: '#ff6d00' },
  },
  {
    id: 'macd',
    name: 'MACD',
    shortName: 'MACD',
    description: 'Moving average convergence divergence',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'macd',
    defaults: {
      fastPeriod: 12,
      slowPeriod: 26,
      signalPeriod: 9,
      source: 'close',
      oscillatorMaType: 'EMA',
      signalMaType: 'EMA',
      color: '#2962ff',
      secondaryColor: '#ff6d00',
      histogramPositiveColor: '#26a69a',
      histogramNegativeColor: '#ef5350',
    },
  },
  {
    id: 'macd-divergence',
    name: 'MACD Divergence',
    shortName: 'MACD Div',
    description: 'MACD with regular price divergence and BUY/SELL signals',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'macd-divergence',
    defaults: {
      fastPeriod: 12,
      slowPeriod: 26,
      signalPeriod: 9,
      period: 5,
      period2: 5,
      period3: 5,
      period4: 60,
      source: 'close',
      oscillatorMaType: 'EMA',
      signalMaType: 'EMA',
      color: '#2962ff',
      secondaryColor: '#ff6d00',
      tertiaryColor: '#089981',
      quaternaryColor: '#f23645',
      histogramPositiveColor: '#26a69a',
      histogramNegativeColor: '#ef5350',
    },
  },
  {
    id: 'macd-four-bar-divergence',
    name: 'MACD 4-Bar Divergence',
    shortName: 'MACD 4D',
    description: 'Four-bar MACD histogram divergence against price highs and lows',
    category: 'Momentum',
    pane: 'price',
    formula: 'macd-four-bar-divergence',
    defaults: {
      fastPeriod: 12,
      slowPeriod: 26,
      signalPeriod: 9,
      source: 'close',
      oscillatorMaType: 'EMA',
      signalMaType: 'EMA',
      color: '#26a69a',
      secondaryColor: '#ef5350',
    },
  },
  {
    id: 'mass',
    name: 'Mass Index',
    shortName: 'Mass',
    description: 'Range expansion from EMA ratio sums',
    category: 'Volatility',
    pane: 'oscillator',
    formula: 'mass',
    defaults: { period: 10, color: '#2962ff' },
  },
  {
    id: 'mcginley',
    name: 'McGinley Dynamic',
    shortName: 'MD',
    description: 'Self-adjusting smoothing average',
    category: 'Trend',
    pane: 'price',
    formula: 'mcginley',
    defaults: { period: 14, source: 'close', color: '#2962ff' },
  },
  {
    id: 'median',
    name: 'Median',
    shortName: 'Median',
    description: 'Rolling median of source price',
    category: 'Trend',
    pane: 'price',
    formula: 'median',
    defaults: { period: 3, source: 'hl2', color: '#2962ff' },
  },
  {
    id: 'momentum',
    name: 'Momentum',
    shortName: 'Mom',
    description: 'Close price momentum',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'momentum',
    defaults: { period: 10, source: 'close', color: '#2962ff' },
  },
  {
    id: 'mfi',
    name: 'Money Flow Index',
    shortName: 'MFI',
    description: 'Volume-weighted RSI of typical price',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'mfi',
    defaults: { period: 14, color: '#7e57c2' },
  },
  {
    id: 'ema',
    name: 'Moving Average Exponential',
    shortName: 'EMA',
    description: 'Exponential moving average',
    category: 'Trend',
    pane: 'price',
    formula: 'ema',
    defaults: { period: 9, source: 'close', color: '#2962ff' },
  },
  {
    id: 'ma-ribbon',
    name: 'Moving Average Ribbon',
    shortName: 'Ribbon',
    description: 'Four moving averages as a ribbon',
    category: 'Trend',
    pane: 'price',
    formula: 'ma-ribbon',
    defaults: {
      period: 20,
      period2: 50,
      period3: 100,
      period4: 200,
      source: 'close',
      color: '#fbc02d',
      secondaryColor: '#fb8c00',
      tertiaryColor: '#f23645',
      quaternaryColor: '#880e4f',
    },
  },
  {
    id: 'sma',
    name: 'Moving Average Simple',
    shortName: 'SMA',
    description: 'Simple moving average',
    category: 'Trend',
    pane: 'price',
    formula: 'sma',
    defaults: { period: 9, source: 'close', color: '#2962ff' },
  },
  {
    id: 'wma',
    name: 'Moving Average Weighted',
    shortName: 'WMA',
    description: 'Weighted moving average',
    category: 'Trend',
    pane: 'price',
    formula: 'wma',
    defaults: { period: 9, source: 'close', color: '#2962ff' },
  },
  {
    id: 'net-volume',
    name: 'Net Volume',
    shortName: 'NV',
    description: 'Signed volume by price direction',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'net-volume',
    defaults: { histogramPositiveColor: '#26a69a', histogramNegativeColor: '#ef5350' },
  },
  {
    id: 'obv',
    name: 'On Balance Volume',
    shortName: 'OBV',
    description: 'Cumulative signed volume',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'obv',
    defaults: { color: '#2962ff' },
  },
  {
    id: 'psar',
    name: 'Parabolic SAR',
    shortName: 'SAR',
    description: 'Stop and reverse trailing dots',
    category: 'Trend',
    pane: 'price',
    formula: 'psar',
    defaults: { startValue: 0.02, increment: 0.02, maxValue: 0.2, color: '#2962ff' },
  },
  {
    id: 'pivots-hl',
    name: 'Pivot Points High Low',
    shortName: 'Pivots HL',
    description: 'Local high and low pivot labels',
    category: 'Trend',
    pane: 'price',
    formula: 'pivots-hl',
    defaults: { period: 10, period2: 10, color: '#f23645', secondaryColor: '#089981' },
  },
  {
    id: 'pivots-std',
    name: 'Pivot Points Standard',
    shortName: 'Pivots',
    description: 'Traditional floor trader pivot levels',
    category: 'Trend',
    pane: 'price',
    formula: 'pivots-std',
    defaults: { color: '#fb8c00', secondaryColor: '#f23645', tertiaryColor: '#089981' },
  },
  {
    id: 'ppo',
    name: 'Price Oscillator',
    shortName: 'PPO',
    description: 'Percent difference of moving averages',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'ppo',
    defaults: { fastPeriod: 10, slowPeriod: 21, source: 'close', oscillatorMaType: 'SMA', color: '#2962ff' },
  },
  {
    id: 'pvt',
    name: 'Price Volume Trend',
    shortName: 'PVT',
    description: 'Cumulative volume scaled by percent change',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'pvt',
    defaults: { color: '#2962ff' },
  },
  {
    id: 'roc',
    name: 'Rate Of Change',
    shortName: 'ROC',
    description: 'Percent rate of change',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'roc',
    defaults: { period: 9, source: 'close', color: '#2962ff' },
  },
  {
    id: 'rsi',
    name: 'Relative Strength Index',
    shortName: 'RSI',
    description: 'Momentum oscillator',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'rsi',
    defaults: {
      period: 14,
      period2: 14,
      source: 'close',
      oscillatorMaType: 'SMA',
      color: '#7e57c2',
      secondaryColor: '#fbc02d',
    },
  },
  {
    id: 'rvgi',
    name: 'Relative Vigor Index',
    shortName: 'RVGI',
    description: 'Close strength relative to range',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'rvgi',
    defaults: { period: 10, color: '#089981', secondaryColor: '#f23645' },
  },
  {
    id: 'rvi',
    name: 'Relative Volatility Index',
    shortName: 'RVI',
    description: 'RSI computed on standard deviation',
    category: 'Volatility',
    pane: 'oscillator',
    formula: 'rvi',
    defaults: { period: 10, period2: 14, source: 'close', color: '#2962ff' },
  },
  {
    id: 'rvol',
    name: 'Relative Volume at Time',
    shortName: 'RVOL',
    description: 'Session volume versus prior sessions',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'rvol',
    defaults: { period: 10, histogramPositiveColor: '#26a69a', histogramNegativeColor: '#ef5350' },
  },
  {
    id: 'smi-ergodic',
    name: 'SMI Ergodic Indicator',
    shortName: 'SMIE',
    description: 'True strength index with signal line',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'smi-ergodic',
    defaults: { fastPeriod: 5, slowPeriod: 20, signalPeriod: 5, source: 'close', color: '#2962ff', secondaryColor: '#ff6d00' },
  },
  {
    id: 'smi-ergodic-osc',
    name: 'SMI Ergodic Oscillator',
    shortName: 'SMIEO',
    description: 'SMI ergodic histogram oscillator',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'smi-ergodic-osc',
    defaults: {
      fastPeriod: 5,
      slowPeriod: 20,
      signalPeriod: 5,
      source: 'close',
      histogramPositiveColor: '#089981',
      histogramNegativeColor: '#f23645',
    },
  },
  {
    id: 'smma',
    name: 'Smoothed Moving Average',
    shortName: 'SMMA',
    description: 'Wilder smoothed moving average',
    category: 'Trend',
    pane: 'price',
    formula: 'smma',
    defaults: { period: 7, source: 'close', color: '#673ab7' },
  },
  {
    id: 'sr-volume',
    name: 'Support & Resistance (Volume)',
    shortName: 'S/R Vol',
    description: 'Volume-scored support and resistance rated 1-10, confirmed by Fibonacci',
    category: 'Trend',
    pane: 'price',
    formula: 'vwsr',
    defaults: {
      period: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.pivotBars,
      period2: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.maxLevels,
      period3: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.minScore,
      period4: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.lookbackBars,
      percent: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.mergePercent,
      multiplier: VOLUME_SUPPORT_RESISTANCE_DEFAULTS.fibWeightPercent,
      color: '#f23645',
      secondaryColor: '#089981',
    },
  },
  {
    id: 'sr-breaks',
    name: 'Support and Resistance Levels with Breaks',
    shortName: 'S/R Breaks',
    description: 'Pivot support and resistance levels with volume-confirmed break and wick labels',
    category: 'Trend',
    pane: 'price',
    formula: 'srbreaks',
    defaults: {
      period: 15,
      period2: 15,
      percent: 20,
      showBreaks: true,
      color: '#FF0000',
      secondaryColor: '#233DEE',
      tertiaryColor: '#4CAF50',
      quaternaryColor: '#FF5252',
    },
  },
  {
    id: 'stochastic',
    name: 'Stochastic',
    shortName: 'Stoch',
    description: 'Stochastic oscillator',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'stochastic',
    defaults: { period: 14, period2: 1, signalPeriod: 3, color: '#2962ff', secondaryColor: '#ff6d00' },
  },
  {
    id: 'smi',
    name: 'Stochastic Momentum Index',
    shortName: 'SMI',
    description: 'Double-smoothed stochastic momentum',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'smi',
    defaults: { period: 10, period2: 3, color: '#2962ff', secondaryColor: '#ff6d00' },
  },
  {
    id: 'stoch-rsi',
    name: 'Stochastic RSI',
    shortName: 'Stoch RSI',
    description: 'Stochastic applied to RSI values',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'stoch-rsi',
    defaults: {
      period: 14,
      period2: 14,
      period3: 3,
      signalPeriod: 3,
      source: 'close',
      color: '#2962ff',
      secondaryColor: '#ff6d00',
    },
  },
  {
    id: 'supertrend',
    name: 'Supertrend',
    shortName: 'Supertrend',
    description: 'ATR trailing stop trend line',
    category: 'Trend',
    pane: 'price',
    formula: 'supertrend',
    defaults: { period: 10, multiplier: 3, color: '#4caf50', secondaryColor: '#f23645' },
  },
  {
    id: 'twap',
    name: 'TWAP',
    shortName: 'TWAP',
    description: 'Time weighted average price',
    category: 'Trend',
    pane: 'price',
    formula: 'twap',
    defaults: { color: '#2962ff' },
    singleton: true,
  },
  {
    id: 'trix',
    name: 'TRIX',
    shortName: 'TRIX',
    description: 'Rate of change of triple smoothed EMA',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'trix',
    defaults: { period: 18, color: '#2962ff' },
  },
  {
    id: 'tema',
    name: 'Triple EMA',
    shortName: 'Triple EMA',
    description: 'Three exponential moving averages (fast, medium, slow)',
    category: 'Trend',
    pane: 'price',
    formula: 'tema',
    defaults: {
      period: 9,
      period2: 21,
      period3: 50,
      source: 'close',
      color: '#2962ff',
      secondaryColor: '#ff6d00',
      tertiaryColor: '#f23645',
    },
  },
  {
    id: 'tsi',
    name: 'True Strength Index',
    shortName: 'TSI',
    description: 'Double smoothed momentum oscillator',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'tsi',
    defaults: { slowPeriod: 25, fastPeriod: 13, signalPeriod: 13, source: 'close', color: '#2962ff', secondaryColor: '#f23645' },
  },
  {
    id: 'uo',
    name: 'Ultimate Oscillator',
    shortName: 'UO',
    description: 'Weighted buying pressure across three windows',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'uo',
    defaults: { fastPeriod: 7, period: 14, slowPeriod: 28, color: '#f23645' },
  },
  {
    id: 'vstop',
    name: 'Volatility Stop',
    shortName: 'VStop',
    description: 'ATR trailing stop dots',
    category: 'Trend',
    pane: 'price',
    formula: 'vstop',
    defaults: { period: 20, multiplier: 2, source: 'close', color: '#089981', secondaryColor: '#f23645' },
  },
  {
    id: 'vol-osc',
    name: 'Volume Oscillator',
    shortName: 'Vol Osc',
    description: 'Percent spread of volume EMAs',
    category: 'Volume',
    pane: 'oscillator',
    formula: 'vol-osc',
    defaults: { fastPeriod: 5, slowPeriod: 10, color: '#2962ff' },
  },
  {
    id: 'vortex',
    name: 'Vortex Indicator',
    shortName: 'VI',
    description: 'Positive and negative trend movement',
    category: 'Trend',
    pane: 'oscillator',
    formula: 'vortex',
    defaults: { period: 14, color: '#2962ff', secondaryColor: '#f23645' },
  },
  {
    id: 'vwap',
    name: 'VWAP',
    shortName: 'VWAP',
    description: 'Session volume weighted average price',
    category: 'Trend',
    pane: 'price',
    formula: 'vwap',
    defaults: { source: 'hlc3', color: '#2962ff' },
    singleton: true,
  },
  {
    id: 'vwma',
    name: 'VWMA',
    shortName: 'VWMA',
    description: 'Volume weighted moving average',
    category: 'Trend',
    pane: 'price',
    formula: 'vwma',
    defaults: { period: 20, source: 'close', color: '#2962ff' },
  },
  {
    id: 'alligator',
    name: 'Williams Alligator',
    shortName: 'Alligator',
    description: 'Three smoothed averages with offsets',
    category: 'Trend',
    pane: 'price',
    formula: 'alligator',
    defaults: { period: 13, period2: 8, period3: 5, color: '#2962ff', secondaryColor: '#e91e63', tertiaryColor: '#66bb6a' },
  },
  {
    id: 'fractals',
    name: 'Williams Fractals',
    shortName: 'Fractals',
    description: 'Fractal reversal markers',
    category: 'Trend',
    pane: 'price',
    formula: 'fractals',
    defaults: { period: 2, color: '#f23645', secondaryColor: '#089981' },
  },
  {
    id: 'willr',
    name: 'Williams Percent Range',
    shortName: '%R',
    description: 'Close relative to the high low range',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'willr',
    defaults: { period: 14, color: '#7e57c2' },
  },
  {
    id: 'woodies-cci',
    name: 'Woodies CCI',
    shortName: 'Woodies',
    description: 'CCI histogram with turbo line',
    category: 'Momentum',
    pane: 'oscillator',
    formula: 'woodies-cci',
    defaults: {
      period: 14,
      period2: 6,
      secondaryColor: '#ff6d00',
      histogramPositiveColor: '#26a69a',
      histogramNegativeColor: '#ef5350',
    },
  },
  {
    id: 'zigzag',
    name: 'Zig Zag',
    shortName: 'ZigZag',
    description: 'Pivot swings filtered by deviation',
    category: 'Trend',
    pane: 'price',
    formula: 'zigzag',
    defaults: { percent: 5, period: 10, color: '#2962ff' },
  },
];

interface FundamentalSpec {
  id: string;
  name: string;
  shortName: string;
  group: 'Income statement' | 'Balance sheet' | 'Cash flow' | 'Statistics' | 'Dividends';
}

const FUNDAMENTAL_SPECS: FundamentalSpec[] = [
  { id: 'fund-total-revenue', name: 'Total revenue', shortName: 'Revenue', group: 'Income statement' },
  { id: 'fund-gross-profit', name: 'Gross profit', shortName: 'Gross profit', group: 'Income statement' },
  { id: 'fund-operating-income', name: 'Operating income', shortName: 'Op income', group: 'Income statement' },
  { id: 'fund-net-income', name: 'Net income', shortName: 'Net income', group: 'Income statement' },
  { id: 'fund-ebitda', name: 'EBITDA', shortName: 'EBITDA', group: 'Income statement' },
  { id: 'fund-eps-diluted', name: 'EPS diluted', shortName: 'EPS', group: 'Income statement' },
  { id: 'fund-net-margin', name: 'Net margin', shortName: 'Net margin', group: 'Income statement' },
  { id: 'fund-total-assets', name: 'Total assets', shortName: 'Assets', group: 'Balance sheet' },
  { id: 'fund-total-liabilities', name: 'Total liabilities', shortName: 'Liabilities', group: 'Balance sheet' },
  { id: 'fund-total-equity', name: 'Total equity', shortName: 'Equity', group: 'Balance sheet' },
  { id: 'fund-total-debt', name: 'Total debt', shortName: 'Debt', group: 'Balance sheet' },
  { id: 'fund-cash-equivalents', name: 'Cash & equivalents', shortName: 'Cash', group: 'Balance sheet' },
  { id: 'fund-current-ratio', name: 'Current ratio', shortName: 'Current ratio', group: 'Balance sheet' },
  { id: 'fund-debt-to-equity', name: 'Debt to equity ratio', shortName: 'D/E', group: 'Balance sheet' },
  { id: 'fund-free-cash-flow', name: 'Free cash flow', shortName: 'FCF', group: 'Cash flow' },
  { id: 'fund-operating-cash-flow', name: 'Cash from operating activities', shortName: 'CFO', group: 'Cash flow' },
  { id: 'fund-capex', name: 'Capital expenditures', shortName: 'CapEx', group: 'Cash flow' },
  { id: 'fund-market-cap', name: 'Market capitalization', shortName: 'Mkt cap', group: 'Statistics' },
  { id: 'fund-enterprise-value', name: 'Enterprise value', shortName: 'EV', group: 'Statistics' },
  { id: 'fund-pe', name: 'Price to earnings ratio', shortName: 'P/E', group: 'Statistics' },
  { id: 'fund-ps', name: 'Price to sales ratio', shortName: 'P/S', group: 'Statistics' },
  { id: 'fund-pb', name: 'Price to book ratio', shortName: 'P/B', group: 'Statistics' },
  { id: 'fund-roe', name: 'Return on equity', shortName: 'ROE', group: 'Statistics' },
  { id: 'fund-roa', name: 'Return on assets', shortName: 'ROA', group: 'Statistics' },
  { id: 'fund-dividends-per-share', name: 'Dividends per share', shortName: 'DPS', group: 'Dividends' },
  { id: 'fund-dividend-yield', name: 'Dividend yield', shortName: 'Div yield', group: 'Dividends' },
];

const FUNDAMENTAL_DEFINITIONS: IndicatorDefinition[] = FUNDAMENTAL_SPECS.map((spec) => ({
  id: spec.id,
  name: spec.name,
  shortName: spec.shortName,
  description: spec.group,
  category: 'Fundamental',
  pane: 'oscillator',
  formula: 'fundamental',
  defaults: { color: '#2962ff' },
  singleton: true,
}));

export const PROSCRIPT_INDICATOR_DEFINITION_ID = 'proscript';

const PROSCRIPT_INDICATOR_DEFINITION: IndicatorDefinition = {
  id: PROSCRIPT_INDICATOR_DEFINITION_ID,
  name: 'ProScript indicator',
  shortName: 'ProScript',
  description: 'Custom ProScript v1 indicator',
  category: 'Trend',
  pane: 'price',
  formula: 'proscript',
  defaults: {
    color: '#2962ff',
    secondaryColor: '#ff6d00',
    tertiaryColor: '#7c8da6',
    quaternaryColor: '#43a047',
    quinaryColor: '#f23645',
  },
};

export const INDICATOR_DEFINITIONS: IndicatorDefinition[] = [
  ...TECHNICAL_DEFINITIONS,
  ...FUNDAMENTAL_DEFINITIONS,
];

// Saved layouts may reference pre-rework definition ids.
const LEGACY_INDICATOR_IDS: Record<string, string> = {
  'sma-20': 'sma',
  'sma-200': 'sma',
  'ema-7': 'ema',
  'ema-20': 'ema',
  'wma-20': 'wma',
  'bb-20': 'bb',
  'vwap-session': 'vwap',
  'donchian-20': 'donchian',
  'rsi-14': 'rsi',
  // Short-lived standalone "3 EMAs" id, folded into Triple EMA.
  'ema-triple': 'tema',
};

/**
 * Definitions indexed by id, beside the LEGACY_INDICATOR_IDS record that resolves aliases.
 *
 * getIndicatorDefinition is called from seventeen places, including the top of
 * computeIndicatorSeries and five render/draw paths, so the linear .find() over ~92
 * definitions ran per indicator per recompute and per painted frame.
 */
const INDICATOR_DEFINITION_BY_ID = new Map(
  INDICATOR_DEFINITIONS.map((definition) => [definition.id, definition])
);

export const hasIndicatorDefinition = (definitionId: string): boolean =>
  definitionId === PROSCRIPT_INDICATOR_DEFINITION_ID ||
  INDICATOR_DEFINITION_BY_ID.has(definitionId) ||
  Object.prototype.hasOwnProperty.call(LEGACY_INDICATOR_IDS, definitionId);

export const getIndicatorDefinition = (definitionId: string): IndicatorDefinition => {
  if (definitionId === PROSCRIPT_INDICATOR_DEFINITION_ID) {
    return PROSCRIPT_INDICATOR_DEFINITION;
  }

  const direct = INDICATOR_DEFINITION_BY_ID.get(definitionId);
  if (direct) return direct;

  const legacyId = LEGACY_INDICATOR_IDS[definitionId];
  if (legacyId) {
    const legacy = INDICATOR_DEFINITION_BY_ID.get(legacyId);
    if (legacy) return legacy;
  }

  return INDICATOR_DEFINITIONS[0];
};

export const getIndicatorPane = (indicator: ActiveIndicator): IndicatorPaneKind =>
  indicator.proScript?.pane ?? getIndicatorDefinition(indicator.definitionId).pane;

export const getIndicatorLegendSuffix = (definition: IndicatorDefinition, settings: IndicatorSettings): string => {
  const defaults = definition.defaults;
  const period = sanitizePeriod(settings.period, defaults.period ?? 20);
  const period2 = sanitizePeriod(settings.period2, defaults.period2 ?? 20);
  const period3 = sanitizePeriod(settings.period3, defaults.period3 ?? 20);
  const period4 = sanitizePeriod(settings.period4, defaults.period4 ?? 20);
  const fastPeriod = sanitizePeriod(settings.fastPeriod, defaults.fastPeriod ?? 12);
  const slowPeriod = sanitizePeriod(settings.slowPeriod, defaults.slowPeriod ?? 26);
  const signalPeriod = sanitizePeriod(settings.signalPeriod, defaults.signalPeriod ?? 9);
  const stdDev = sanitizeFloat(settings.stdDev, defaults.stdDev ?? 2, 0.1, 10);
  const multiplier = sanitizeFloat(settings.multiplier, defaults.multiplier ?? 2, 0.0001, 1000000);
  const percent = sanitizeFloat(settings.percent, defaults.percent ?? 10, 0.01, 100);
  const source = settings.source ?? defaults.source ?? 'close';
  const oscillatorMaType = settings.oscillatorMaType ?? defaults.oscillatorMaType ?? 'EMA';
  const trim = (value: number) => `${Number(value.toFixed(4))}`;

  switch (definition.formula) {
    case 'volume':
    case 'fundamental':
    case 'vwap':
    case 'twap':
    case '24h-volume':
    case 'obv':
    case 'pvt':
    case 'adl':
    case 'bop':
    case 'klinger':
      return '';
    case 'sma':
    case 'ema':
    case 'wma':
    case 'smma':
    case 'vwma':
    case 'hma':
    case 'dema':
    case 'lsma':
    case 'mcginley':
    case 'median':
      return `${period} ${source}`;
    case 'alma':
      return `${period} ${trim(sanitizeFloat(settings.offset, defaults.offset ?? 0.85, -100, 100))} ${trim(
        sanitizeFloat(settings.sigma, defaults.sigma ?? 6, 0.1, 100)
      )}`;
    case 'ema-ma':
    case 'ma-cross':
    case 'ema-cross':
    case 'pivots-hl':
      return `${period} ${period2}`;
    case 'ma-ribbon':
      return `${period} ${period2} ${period3} ${period4}`;
    case 'bb':
    case 'bb-percent':
    case 'bb-width':
      return `${period} ${trim(stdDev)}`;
    case 'bbtrend':
      return `${period} ${period2}`;
    case 'keltner':
      return `${period} ${trim(multiplier)} ${period2}`;
    case 'donchian':
      return `${period}`;
    case 'env':
      return `${period} ${trim(percent)}%`;
    case 'ichimoku':
      return `${period} ${period2} ${period3} ${period4}`;
    case 'supertrend':
      return `${period} ${trim(multiplier)}`;
    case 'psar':
      return `${trim(sanitizeFloat(settings.startValue, defaults.startValue ?? 0.02, 0.001, 1))} ${trim(
        sanitizeFloat(settings.increment, defaults.increment ?? 0.02, 0.001, 1)
      )} ${trim(sanitizeFloat(settings.maxValue, defaults.maxValue ?? 0.2, 0.01, 1))}`;
    case 'vstop':
      return `${period} ${trim(multiplier)}`;
    case 'chande-kroll':
      return `${period} ${trim(multiplier)} ${period2}`;
    case 'auto-trendlines': {
      const trendLineOptions = normalizeAutomaticTrendLineOptions({
        pivotBars: settings.period ?? defaults.period,
        lookbackBars: settings.period2 ?? defaults.period2,
        minTouches: settings.period3 ?? defaults.period3,
        maxLinesPerSide: settings.period4 ?? defaults.period4,
        atrTolerance: settings.multiplier ?? defaults.multiplier,
      });
      return `${trendLineOptions.pivotBars} ${trendLineOptions.lookbackBars} ${trendLineOptions.minTouches} ${trendLineOptions.maxLinesPerSide} ${trim(trendLineOptions.atrTolerance)} ATR`;
    }
    case 'zigzag':
      return `${trim(percent)}% ${period}`;
    case 'vwsr':
      return `${period4} ${period} ${trim(percent)}%`;
    case 'srbreaks':
      return `${period} ${period2} ${trim(percent)}`;
    case 'fractals':
      return `${period}`;
    case 'alligator':
    case 'tema':
      return `${period} ${period2} ${period3}`;
    case 'linreg-channel':
      return `${period}`;
    case 'rsi':
      return `${period} ${source} ${oscillatorMaType} ${period2}`;
    case 'macd':
    case 'macd-four-bar-divergence':
      return `${fastPeriod} ${slowPeriod} ${signalPeriod}`;
    case 'macd-divergence':
      return `${fastPeriod} ${slowPeriod} ${signalPeriod} ${period} ${period2}`;
    case 'stochastic':
      return `${period} ${period2} ${signalPeriod}`;
    case 'stoch-rsi':
      return `${period3} ${signalPeriod} ${period2} ${period}`;
    case 'smi':
      return `${period} ${period2}`;
    case 'crsi':
      return `${period} ${period2} ${period3}`;
    case 'coppock':
      return `${period} ${slowPeriod} ${fastPeriod}`;
    case 'kst':
      return `${period} ${period2} ${period3} ${period4} ${signalPeriod}`;
    case 'tsi':
      return `${slowPeriod} ${fastPeriod} ${signalPeriod}`;
    case 'uo':
      return `${fastPeriod} ${period} ${slowPeriod}`;
    case 'smi-ergodic':
    case 'smi-ergodic-osc':
      return `${fastPeriod} ${slowPeriod} ${signalPeriod}`;
    case 'ppo':
    case 'chaikin-osc':
    case 'vol-osc':
    case 'awesome':
      return `${fastPeriod} ${slowPeriod}`;
    case 'dmi':
    case 'adx':
      return `${period} ${period2}`;
    case 'atr':
      return `${period} ${settings.smoothingType ?? defaults.smoothingType ?? 'RMA'}`;
    case 'rvi':
      return `${period} ${period2}`;
    case 'woodies-cci':
      return `${period} ${period2}`;
    case 'chop-zone':
      return `${period} ${period2}`;
    case 'asi':
      return `${trim(multiplier)}`;
    case 'pivots-std':
      return 'Auto';
    default:
      return defaults.period !== undefined || settings.period !== undefined ? `${period}` : '';
  }
};

const GENERIC_SETTING_LABELS: Record<string, string> = {
  period: 'Length',
  period2: 'Length 2',
  period3: 'Length 3',
  period4: 'Length 4',
  fastPeriod: 'Fast length',
  slowPeriod: 'Slow length',
  signalPeriod: 'Signal',
  stdDev: 'StdDev',
  multiplier: 'Multiplier',
  percent: 'Percent',
  offset: 'Offset',
  sigma: 'Sigma',
  startValue: 'Start',
  increment: 'Increment',
  maxValue: 'Max value',
  showBreaks: 'Show Breaks',
};

const SETTING_LABEL_OVERRIDES: Partial<Record<IndicatorFormula, Record<string, string>>> = {
  stochastic: { period: '%K length', period2: '%K smoothing', signalPeriod: '%D smoothing' },
  'stoch-rsi': {
    period: 'Stochastic length',
    period2: 'RSI length',
    period3: '%K smoothing',
    signalPeriod: '%D smoothing',
  },
  smi: { period: '%K length', period2: '%D length' },
  supertrend: { period: 'ATR Length', multiplier: 'Factor' },
  keltner: { period: 'Length', multiplier: 'Multiplier', period2: 'ATR length' },
  'chande-kroll': { period: 'P', multiplier: 'X', period2: 'Q' },
  ichimoku: {
    period: 'Conversion line length',
    period2: 'Base line length',
    period3: 'Leading span B length',
    period4: 'Displacement',
  },
  adx: { period: 'ADX smoothing', period2: 'DI length' },
  dmi: { period: 'ADX smoothing', period2: 'DI length' },
  uo: { fastPeriod: 'Fast length', period: 'Middle length', slowPeriod: 'Slow length' },
  tsi: { slowPeriod: 'Long length', fastPeriod: 'Short length', signalPeriod: 'Signal length' },
  kst: {
    period: 'ROC length 1',
    period2: 'ROC length 2',
    period3: 'ROC length 3',
    period4: 'ROC length 4',
    signalPeriod: 'Signal length',
  },
  coppock: { period: 'WMA length', slowPeriod: 'Long ROC length', fastPeriod: 'Short ROC length' },
  crsi: { period: 'RSI length', period2: 'Up/down length', period3: 'ROC length' },
  'ma-cross': { period: 'Short length', period2: 'Long length' },
  'ema-cross': { period: 'Short length', period2: 'Long length' },
  tema: { period: 'Fast length', period2: 'Medium length', period3: 'Slow length' },
  'ema-ma': { period: 'EMA length', period2: 'MA length' },
  'ma-ribbon': { period: 'Length 1', period2: 'Length 2', period3: 'Length 3', period4: 'Length 4' },
  alligator: { period: 'Jaw length', period2: 'Teeth length', period3: 'Lips length' },
  'pivots-hl': { period: 'Pivot high bars', period2: 'Pivot low bars' },
  'auto-trendlines': {
    period: 'Pivot strength',
    period2: 'Lookback bars',
    period3: 'Minimum touches',
    period4: 'Lines per side',
    multiplier: 'ATR tolerance',
  },
  vwsr: {
    period: 'Pivot lookback bars',
    period2: 'Max levels',
    period3: 'Min score',
    period4: 'History bars',
    percent: 'Merge distance %',
    multiplier: 'Fib confirmation %',
  },
  srbreaks: { period: 'Left Bars', period2: 'Right Bars', percent: 'Volume Threshold' },
  zigzag: { percent: 'Deviation %', period: 'Depth' },
  'linreg-channel': { period: 'Length', multiplier: 'Deviation' },
  env: { percent: 'Percent' },
  alma: { period: 'Window size', offset: 'Offset', sigma: 'Sigma' },
  asi: { multiplier: 'Limit move value' },
  rvi: { period: 'Length', period2: 'EMA length' },
  'woodies-cci': { period: 'CCI length', period2: 'Turbo length' },
  'chop-zone': { period: 'Lookback', period2: 'EMA length' },
  bbtrend: { period: 'Short length', period2: 'Long length' },
  rsi: { period: 'RSI length', period2: 'MA length' },
  'macd-divergence': {
    period: 'Pivot lookback left',
    period2: 'Pivot lookback right',
    period3: 'Min lookback range',
    period4: 'Max lookback range',
  },
  fractals: { period: 'Periods' },
};

export const getIndicatorSettingLabel = (formula: IndicatorFormula, field: string): string =>
  SETTING_LABEL_OVERRIDES[formula]?.[field] ?? GENERIC_SETTING_LABELS[field] ?? field;

const COLOR_LABEL_OVERRIDES: Partial<Record<IndicatorFormula, Partial<Record<string, string>>>> = {
  proscript: {
    color: 'Plot 1 color',
    secondaryColor: 'Plot 2 color',
    tertiaryColor: 'Plot 3 color',
    quaternaryColor: 'Plot 4 color',
    quinaryColor: 'Plot 5 color',
  },
  volume: { color: 'Up color', secondaryColor: 'Down color' },
  bb: { color: 'Basis color', secondaryColor: 'Upper color', tertiaryColor: 'Lower color' },
  keltner: { color: 'Basis color', secondaryColor: 'Upper color', tertiaryColor: 'Lower color' },
  env: { color: 'Basis color', secondaryColor: 'Upper color', tertiaryColor: 'Lower color' },
  donchian: { color: 'Upper color', secondaryColor: 'Lower color', tertiaryColor: 'Basis color' },
  'linreg-channel': { color: 'Basis color', secondaryColor: 'Upper color', tertiaryColor: 'Lower color' },
  macd: { color: 'MACD color', secondaryColor: 'Signal color' },
  'macd-four-bar-divergence': { color: 'Bullish marker color', secondaryColor: 'Bearish marker color' },
  'macd-divergence': {
    color: 'MACD color',
    secondaryColor: 'Signal color',
    tertiaryColor: 'Bullish (BUY) color',
    quaternaryColor: 'Bearish (SELL) color',
  },
  rsi: { color: 'RSI color', secondaryColor: 'RSI-based MA color' },
  stochastic: { color: '%K color', secondaryColor: '%D color' },
  'stoch-rsi': { color: '%K color', secondaryColor: '%D color' },
  smi: { color: 'SMI color', secondaryColor: 'Signal color' },
  supertrend: { color: 'Up Trend', secondaryColor: 'Down Trend' },
  vstop: { color: 'Up trend', secondaryColor: 'Down trend' },
  'chande-kroll': { color: 'Long stop', secondaryColor: 'Short stop' },
  ichimoku: {
    color: 'Conversion line',
    secondaryColor: 'Base line',
    tertiaryColor: 'Lagging span',
    quaternaryColor: 'Lead 1',
    quinaryColor: 'Lead 2',
  },
  alligator: { color: 'Jaw', secondaryColor: 'Teeth', tertiaryColor: 'Lips' },
  aroon: { color: 'Up color', secondaryColor: 'Down color' },
  dmi: { color: '+DI color', secondaryColor: '-DI color', tertiaryColor: 'ADX color' },
  vortex: { color: 'VI+ color', secondaryColor: 'VI- color' },
  rvgi: { color: 'RVGI color', secondaryColor: 'Signal color' },
  kst: { color: 'KST color', secondaryColor: 'Signal color' },
  tsi: { color: 'TSI color', secondaryColor: 'Signal color' },
  klinger: { color: 'KVO color', secondaryColor: 'Signal color' },
  fisher: { color: 'Fisher color', secondaryColor: 'Trigger color' },
  'smi-ergodic': { color: 'SMI color', secondaryColor: 'Signal color' },
  'ma-cross': { color: 'Short SMA', secondaryColor: 'Long SMA', tertiaryColor: 'Crosses' },
  'ema-cross': { color: 'Short EMA', secondaryColor: 'Long EMA', tertiaryColor: 'Crosses' },
  tema: { color: 'Fast EMA', secondaryColor: 'Medium EMA', tertiaryColor: 'Slow EMA' },
  'ema-ma': { color: 'EMA', secondaryColor: 'MA' },
  'ma-ribbon': {
    color: 'MA 1 color',
    secondaryColor: 'MA 2 color',
    tertiaryColor: 'MA 3 color',
    quaternaryColor: 'MA 4 color',
  },
  'pivots-std': { color: 'P color', secondaryColor: 'R color', tertiaryColor: 'S color' },
  'pivots-hl': { color: 'High color', secondaryColor: 'Low color' },
  'auto-trendlines': { color: 'Resistance color', secondaryColor: 'Support color' },
  vwsr: { color: 'Resistance color', secondaryColor: 'Support color' },
  srbreaks: {
    color: 'Resistance',
    secondaryColor: 'Support',
    tertiaryColor: 'Bullish break',
    quaternaryColor: 'Bearish break',
  },
  fractals: { color: 'Up fractal', secondaryColor: 'Down fractal' },
  'woodies-cci': { secondaryColor: 'Turbo color' },
};

export const getIndicatorColorLabel = (formula: IndicatorFormula, field: string): string | null => {
  const override = COLOR_LABEL_OVERRIDES[formula]?.[field];
  if (override) return override;
  if (field === 'color') return 'Color';
  return null;
};

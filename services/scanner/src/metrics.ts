import {
  SCANNER_CCI_LENGTH,
  SCANNER_DMI_LENGTH,
  SCANNER_INDICATOR_LENGTHS,
  SCANNER_INDICATOR_LINES,
  scannerExtremeColumn,
  scannerExtremeWindowStart,
  averageTrueRangeValues,
  calculateBollingerBands,
  calculateCommodityChannelIndexValues,
  calculateDmiSeries,
  calculateDonchianSeries,
  calculateIchimokuSeries,
  calculateKeltnerSeries,
  calculateMacdSeries,
  calculateMoneyFlowIndexValues,
  calculateParabolicSarValues,
  calculateRsiValues,
  calculateStochasticRsiSeries,
  calculateStochasticSeries,
  calculateVwapValues,
  exponentialMovingAverageValues,
  getCalendarPeriodKey,
  hullMovingAverageValues,
  resolveExchangeDays,
  scannerCandlestickPatternValues,
  scannerIndicatorColumn,
  scannerMacdPivotDivergenceValues,
  scannerSupertrendValues,
  simpleMovingAverageValues,
  volumeWeightedMovingAverageValues,
  type Candle,
  type ScannerExtremePeriod,
  type ScannerIndicatorField,
  type Series,
} from '../../../packages/scanner-core/src/index.ts';

/**
 * Indicator settings are the chart's shipped defaults, taken from `INDICATOR_DEFINITIONS`. That is
 * the whole point of the shared core: a scanner hit describes the same event the chart draws, so
 * these must never be tuned independently. Changing one is a `SCANNER_ALGO_VERSION` bump.
 */
const DEFAULTS = {
  bollingerStdDev: 2,
  donchianPeriod: 20,
  keltnerPeriod: 20,
  keltnerAtrPeriod: 10,
  keltnerMultiplier: 2,
  ichimokuConversion: 9,
  ichimokuBase: 26,
  ichimokuSpanB: 52,
  ichimokuDisplacement: 26,
  psarStart: 0.02,
  psarIncrement: 0.02,
  psarMax: 0.2,
  // The chart ships the DMI and the ADX at 14/14, which is also the single period the filter
  // panel states for both, so the constant that names it there is the one computed from.
  adxDiPeriod: Number(SCANNER_DMI_LENGTH),
  adxSmoothing: Number(SCANNER_DMI_LENGTH),
  atrPeriod: 14,
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  vwmaPeriod: 20,
  // The Stochastic RSI and Money Flow ship at one parameterization each, which
  // `INDICATOR_FIXED_PARAMETERS` states in the filter panel. The Stochastic's own five sets are
  // parsed out of `SCANNER_INDICATOR_LENGTHS.stochastic` instead, so the served grid and the
  // computed keys cannot fall out of step.
  stochasticRsiStochastic: 14,
  stochasticRsiRsi: 14,
  stochasticRsiK: 3,
  stochasticRsiD: 3,
  mfiPeriod: 14,
  // The chart's shipped Commodity Channel Index: 20 periods of the typical price. Its period is
  // also the one the filter panel states, so it is read from `SCANNER_CCI_LENGTH` rather than
  // written twice.
  cciPeriod: Number(SCANNER_CCI_LENGTH),
  // Supertrend and MACD-divergence periods are deliberately absent: `packages/scanner-core` owns
  // them, and a second copy here would be free to drift from the one the filters actually use.
} as const;

/**
 * Calendar-day windows for the performance columns, which are timeframe-independent by definition.
 * These are TradingView's `Perf.*` spans, verified against its scanner: 3M is 90 days, 6M is 180.
 */
const PERFORMANCE_WINDOWS: ReadonlyArray<readonly [string, number]> = [
  ['Perf.W', 7],
  ['Perf.1M', 30],
  ['Perf.3M', 90],
  ['Perf.6M', 180],
  ['Perf.Y', 365],
];

/**
 * Calendar windows for the price extremes, timeframe-independent for the same reason the
 * performance columns are: a 52-week high has to mean the same span whichever interval the scan
 * runs on. `All` is deliberately absent -- it reaches further back than the tail this function is
 * handed, so it arrives as an argument instead.
 */
const EXTREME_PERIODS: readonly Exclude<ScannerExtremePeriod, 'All'>[] = ['52W', '1M', '3M', '6M'];

/** A series' extremes over its whole stored history, which outruns the snapshot's tail. */
export interface SeriesExtremes {
  high: number;
  low: number;
}

export interface SeriesMetrics {
  asOf: number;
  bars: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  values: Record<string, number>;
  previousValues: Record<string, number>;
}

const finite = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Writes a key only when the value is a real number, so absence means "not computable here". */
const put = (target: Record<string, number>, key: string, value: number | null | undefined): void => {
  const parsed = finite(value);
  if (parsed !== null) target[key] = parsed;
};

/** The last and second-to-last defined values of a computed series. */
const tail = (series: Series): { last: number | null; previous: number | null } => ({
  last: finite(series[series.length - 1]),
  previous: finite(series[series.length - 2]),
});

const putSeries = (
  values: Record<string, number>,
  previous: Record<string, number>,
  key: string,
  series: Series,
): void => {
  const { last, previous: prior } = tail(series);
  put(values, key, last);
  put(previous, key, prior);
};

const column = (field: ScannerIndicatorField, length?: string, line?: string): string =>
  scannerIndicatorColumn(field, length, undefined, 0, line);

/**
 * TradingView's `Perf.*`: the last close against the open of the last bar dated on or before the
 * last bar's exchange-local date minus `windowDays`, so a weekend or holiday shifts the anchor to
 * the session before it rather than dropping the figure. Dates are compared rather than instants
 * because a daily bar is stamped an hour later in winter, which would push a same-date anchor
 * past a millisecond cutoff. Returns null when the history does not reach back that far, which is
 * a real distinction: a young listing has no one-year performance, it does not have zero.
 */
const performanceOver = (
  candles: Candle[],
  days: readonly number[],
  windowDays: number,
): number | null => {
  const target = days[days.length - 1] - windowDays;
  let anchor: Candle | null = null;
  for (let index = candles.length - 1; index >= 0; index -= 1) {
    if (days[index] <= target) {
      anchor = candles[index];
      break;
    }
  }
  if (!anchor || !(anchor.open > 0)) return null;
  const close = candles[candles.length - 1].close;
  return ((close - anchor.open) / anchor.open) * 100;
};

/**
 * The close of the last bar before the calendar week or month the last bar falls in, by the
 * exchange-local `days`: TradingView's `close[1]|1W` / `close[1]|1M`, the reference of its
 * `change|1W` / `change|1M`. Null when the tail starts inside that period.
 */
const closeBeforePeriod = (
  candles: readonly Candle[],
  days: readonly number[],
  period: 'week' | 'month',
): number | null => {
  const current = getCalendarPeriodKey(days[days.length - 1], period);
  for (let index = candles.length - 2; index >= 0; index -= 1) {
    if (getCalendarPeriodKey(days[index], period) !== current) return candles[index].close;
  }
  return null;
};

/**
 * A daily tail's `previous_week_close` and `previous_month_close` (Chg % 1W / 1M, read in
 * `rows.ts`), dated in `timeZone`, UTC when absent. Absent keys are omitted.
 */
export const previousPeriodCloses = (
  candles: readonly Candle[],
  timeZone?: string,
): Record<string, number> => {
  const values: Record<string, number> = {};
  if (candles.length === 0) return values;
  const days = resolveExchangeDays(candles, timeZone);
  put(values, 'previous_week_close', closeBeforePeriod(candles, days, 'week'));
  put(values, 'previous_month_close', closeBeforePeriod(candles, days, 'month'));
  return values;
};

/**
 * The highest high or lowest low of the trailing window, or null when the series does not reach
 * back past the window's start -- the same distinction `performanceOver` draws, and for the same
 * reason: a listing eight months old has no 52-week high, it does not have a lower one.
 *
 * The window is the bars at or after its opening instant; the older bar is read only as proof
 * that the series predates the window.
 */
const extremeOver = (
  candles: Candle[],
  opened: number,
  side: 'high' | 'low',
): number | null => {
  if (candles.length === 0 || candles[0].time > opened) return null;
  let extreme: number | null = null;
  for (let index = candles.length - 1; index >= 0; index -= 1) {
    const candle = candles[index];
    if (candle.time < opened) break;
    const reading = side === 'high' ? candle.high : candle.low;
    if (!Number.isFinite(reading)) continue;
    if (extreme === null) extreme = reading;
    else extreme = side === 'high' ? Math.max(extreme, reading) : Math.min(extreme, reading);
  }
  return extreme;
};

const performanceYtd = (candles: Candle[], asOf: number): number | null => {
  const yearStart = Date.UTC(new Date(asOf).getUTCFullYear(), 0, 1);
  let anchor: Candle | null = null;
  for (const candle of candles) {
    if (candle.time >= yearStart) {
      anchor = candle;
      break;
    }
  }
  // The opening bar of the year is the anchor, so the figure is measured from its open rather than
  // from a close that already contains part of the year's move.
  if (!anchor || anchor.open <= 0) return null;
  const close = candles[candles.length - 1].close;
  return ((close - anchor.open) / anchor.open) * 100;
};

const averageOfLast = (values: readonly number[], period: number): number | null => {
  if (values.length < period || period <= 0) return null;
  let total = 0;
  for (let index = values.length - period; index < values.length; index += 1) {
    total += values[index];
  }
  return total / period;
};

/**
 * Every precomputable metric for one series at its latest settled candle.
 *
 * Returns null when the history is too short to describe anything: a single bar has no change, no
 * average and no indicator, and writing zeros for it would make an empty series look like a flat
 * one to every filter.
 *
 * `timeZone` is the exchange's, which dates the bars for the performance windows; UTC when absent.
 */
export const computeSeriesMetrics = (
  candles: Candle[],
  allTime?: SeriesExtremes | null,
  timeZone?: string,
): SeriesMetrics | null => {
  if (candles.length < 2) return null;

  const last = candles[candles.length - 1];
  const prior = candles[candles.length - 2];
  const closes = candles.map((candle) => candle.close);
  const volumes = candles.map((candle) => candle.volume);
  const values: Record<string, number> = {};
  const previousValues: Record<string, number> = {};

  // The bar itself, under the names a comparison target uses (`TARGET_BASE_COLUMNS`).
  put(values, 'open', last.open);
  put(values, 'high', last.high);
  put(values, 'low', last.low);
  put(values, 'close', last.close);
  put(values, 'volume', last.volume);
  put(previousValues, 'open', prior.open);
  put(previousValues, 'high', prior.high);
  put(previousValues, 'low', prior.low);
  put(previousValues, 'close', prior.close);
  put(previousValues, 'volume', prior.volume);

  // Quote derivatives. `change` is the percentage, matching the upstream column of that name;
  // `change_abs` is the absolute move.
  if (prior.close > 0) {
    put(values, 'change', ((last.close - prior.close) / prior.close) * 100);
    put(values, 'change_abs', last.close - prior.close);
    put(values, 'gap', ((last.open - prior.close) / prior.close) * 100);
  }
  if (last.open > 0) {
    put(values, 'change_from_open', ((last.close - last.open) / last.open) * 100);
  }
  if (last.low > 0) {
    put(values, 'Volatility.D', ((last.high - last.low) / last.low) * 100);
  }

  const averageVolume10 = averageOfLast(volumes, 10);
  const averageVolume30 = averageOfLast(volumes, 30);
  put(values, 'average_volume_10d_calc', averageVolume10);
  put(values, 'average_volume_30d_calc', averageVolume30);
  // TradingView's `average_volume_10d_calc[1]`, the 10 bars ending at the prior bar: the divisor of
  // its `relative_volume_10d_calc`, which `rows.ts` applies when rows are read. The stored relative
  // volume below keeps today's bar in its mean, for rows and readers that lack this key.
  put(previousValues, 'average_volume_10d_calc', averageOfLast(volumes.slice(0, -1), 10));
  if (averageVolume10 !== null && averageVolume10 > 0) {
    put(values, column('relativeVolume'), last.volume / averageVolume10);
  }

  const days = resolveExchangeDays(candles, timeZone);
  for (const [key, windowDays] of PERFORMANCE_WINDOWS) {
    put(values, key, performanceOver(candles, days, windowDays));
  }
  put(values, 'Perf.YTD', performanceYtd(candles, last.time));

  for (const period of EXTREME_PERIODS) {
    const opened = scannerExtremeWindowStart(last.time, period);
    if (opened === null) continue;
    put(values, scannerExtremeColumn('high', period), extremeOver(candles, opened, 'high'));
    put(values, scannerExtremeColumn('low', period), extremeOver(candles, opened, 'low'));
  }
  // `All` is aggregated over the whole stored series rather than this tail, so it is written only
  // when the caller supplied it. An absent key cannot match a filter, which is the honest answer
  // when the series' true extremes are not known here.
  if (allTime) {
    put(values, scannerExtremeColumn('high', 'All'), allTime.high);
    put(values, scannerExtremeColumn('low', 'All'), allTime.low);
  }

  for (const length of SCANNER_INDICATOR_LENGTHS.sma) {
    putSeries(values, previousValues, column('sma', length), simpleMovingAverageValues(closes, Number(length)));
  }
  for (const length of SCANNER_INDICATOR_LENGTHS.ema) {
    putSeries(values, previousValues, column('ema', length), exponentialMovingAverageValues(closes, Number(length)));
  }
  for (const length of SCANNER_INDICATOR_LENGTHS.hma) {
    putSeries(values, previousValues, column('hma', length), hullMovingAverageValues(closes, Number(length)));
  }
  for (const length of SCANNER_INDICATOR_LENGTHS.rsi) {
    putSeries(values, previousValues, column('rsi', length), calculateRsiValues(closes, Number(length)));
  }

  putSeries(
    values,
    previousValues,
    column('vwma'),
    volumeWeightedMovingAverageValues(candles, 'close', DEFAULTS.vwmaPeriod),
  );
  putSeries(values, previousValues, column('vwap'), calculateVwapValues(candles, 'hlc3'));

  for (const length of SCANNER_INDICATOR_LENGTHS.bollingerBands) {
    const bands = calculateBollingerBands(closes, Number(length), DEFAULTS.bollingerStdDev);
    const lines = { upper: bands.upper, basis: bands.basis, lower: bands.lower };
    for (const line of SCANNER_INDICATOR_LINES.bollingerBands ?? []) {
      putSeries(values, previousValues, column('bollingerBands', length, line), lines[line as keyof typeof lines]);
    }
  }

  const donchian = calculateDonchianSeries(candles, DEFAULTS.donchianPeriod);
  const donchianLines = { upper: donchian.upper, middle: donchian.middle, lower: donchian.lower };
  for (const line of SCANNER_INDICATOR_LINES.donchianChannels ?? []) {
    putSeries(
      values,
      previousValues,
      column('donchianChannels', undefined, line),
      donchianLines[line as keyof typeof donchianLines],
    );
  }

  const keltner = calculateKeltnerSeries(
    candles,
    closes,
    DEFAULTS.keltnerPeriod,
    DEFAULTS.keltnerAtrPeriod,
    DEFAULTS.keltnerMultiplier,
  );
  const keltnerLines = { upper: keltner.upper, basis: keltner.basis, lower: keltner.lower };
  for (const line of SCANNER_INDICATOR_LINES.keltnerChannels ?? []) {
    putSeries(
      values,
      previousValues,
      column('keltnerChannels', undefined, line),
      keltnerLines[line as keyof typeof keltnerLines],
    );
  }

  const ichimoku = calculateIchimokuSeries(
    candles,
    DEFAULTS.ichimokuConversion,
    DEFAULTS.ichimokuBase,
    DEFAULTS.ichimokuSpanB,
    DEFAULTS.ichimokuDisplacement,
  );
  // `spanA`/`spanB` are displaced forward, so the array runs past the last candle. The upstream
  // `Lead1`/`Lead2` columns report the cloud *at* the current bar, not the projected tip, so the
  // spans are trimmed back to the candle count before their tail is read.
  const ichimokuLines: Record<string, Series> = {
    conversion: ichimoku.conversion,
    base: ichimoku.base,
    lead1: ichimoku.spanA.slice(0, candles.length),
    lead2: ichimoku.spanB.slice(0, candles.length),
  };
  for (const line of SCANNER_INDICATOR_LINES.ichimokuCloud ?? []) {
    const series = ichimokuLines[line];
    if (series) putSeries(values, previousValues, column('ichimokuCloud', undefined, line), series);
  }

  putSeries(
    values,
    previousValues,
    column('psar'),
    calculateParabolicSarValues(candles, DEFAULTS.psarStart, DEFAULTS.psarIncrement, DEFAULTS.psarMax),
  );

  // `atrPercent` deliberately has no stored key: it shares the `ATR` column upstream and both the
  // SQL compiler and the app's matcher derive it as `ATR / price * 100`. Storing it as well would
  // be a second source of truth for the same number.
  putSeries(values, previousValues, column('atr'), averageTrueRangeValues(candles, DEFAULTS.atrPeriod));

  // One calculation, three columns: the two directional lines and the average smoothed from
  // them. The pair was always computed here and discarded.
  const dmi = calculateDmiSeries(candles, DEFAULTS.adxDiPeriod, DEFAULTS.adxSmoothing);
  putSeries(values, previousValues, column('adx'), dmi.adx);
  const dmiLines = { plusDi: dmi.plusDi, minusDi: dmi.minusDi };
  for (const line of SCANNER_INDICATOR_LINES.dmi ?? []) {
    putSeries(
      values,
      previousValues,
      column('dmi', undefined, line),
      dmiLines[line as keyof typeof dmiLines],
    );
  }

  putSeries(
    values,
    previousValues,
    column('cci'),
    // `hlc3`, the source the chart's definition ships and the one TradingView's own column uses.
    calculateCommodityChannelIndexValues(
      candles.map((candle) => (candle.high + candle.low + candle.close) / 3),
      DEFAULTS.cciPeriod,
    ),
  );

  // `%K length, %K smoothing, %D smoothing` -- the reference screener's own order, which is also
  // the order `calculateStochasticSeries` takes and the order the chart's definition ships.
  for (const parameters of SCANNER_INDICATOR_LENGTHS.stochastic) {
    const [period, kSmoothing, dSmoothing] = parameters.split(',').map(Number);
    const stochastic = calculateStochasticSeries(candles, period, kSmoothing, dSmoothing);
    const lines = { k: stochastic.k, d: stochastic.d };
    for (const line of SCANNER_INDICATOR_LINES.stochastic ?? []) {
      putSeries(
        values,
        previousValues,
        column('stochastic', parameters, line),
        lines[line as keyof typeof lines],
      );
    }
  }

  const stochasticRsi = calculateStochasticRsiSeries(
    closes,
    DEFAULTS.stochasticRsiStochastic,
    DEFAULTS.stochasticRsiRsi,
    DEFAULTS.stochasticRsiK,
    DEFAULTS.stochasticRsiD,
  );
  const stochasticRsiLines = { srK: stochasticRsi.k, srD: stochasticRsi.d };
  for (const line of SCANNER_INDICATOR_LINES.stochasticRsi ?? []) {
    putSeries(
      values,
      previousValues,
      column('stochasticRsi', undefined, line),
      stochasticRsiLines[line as keyof typeof stochasticRsiLines],
    );
  }

  putSeries(
    values,
    previousValues,
    column('mfi'),
    calculateMoneyFlowIndexValues(candles, DEFAULTS.mfiPeriod),
  );

  const macd = calculateMacdSeries(
    closes,
    DEFAULTS.macdFast,
    DEFAULTS.macdSlow,
    DEFAULTS.macdSignal,
    'EMA',
    'EMA',
  );
  putSeries(values, previousValues, column('macd'), macd.macd);
  putSeries(values, previousValues, 'MACD.signal', macd.signal);
  putSeries(values, previousValues, 'MACD.hist', macd.histogram);

  // Supertrend (`STD`/`STA`) and the MACD pivot divergence (`MPD`) are computed here rather than
  // per scan. Each is fully determined by the series and the timeframe -- their periods are fixed
  // constants, and the filters expose no parameter to tune -- so there is a finite set of values to
  // store, unlike the pivot S/R, trend-line and slope conditions whose geometry the filter itself
  // parameterizes.
  //
  // Precomputing them is what lets these filters see the whole universe. Evaluated per scan they
  // were subject to the candidate cap, which is ordered by traded value, and a bullish divergence
  // lives in beaten-down low-liquidity names -- so "MACD Divergence buy" reliably returned nothing
  // while "sell" returned matches. The volume-scored S/R levels had the same defect for the same
  // reason: distance to a support level is uncorrelated with how heavily a name trades, so the cap
  // was not sampling the market, it was hiding every mid- and small-cap the screen exists to find.
  // They are equally parameterless but live with the SNR levels in the snapshot worker instead,
  // because their three strength tiers are all derived from the complete daily history rather
  // than from the row's own interval.
  //
  // Auto trend lines deliberately stay in `refine.ts` even though they are equally parameterless.
  // They are the one geometry here whose cost does not fit a snapshot that runs for every symbol on
  // every maintained interval: measured against this function they add ~3.9ms per symbol to ~2.6ms
  // of existing work, so precomputing them would make every refresh roughly 2.5x more expensive
  // whether or not any scan asks for them.
  //
  // The shared helpers own the key names and the direction convention (Pine reports -1 while the
  // uptrend line is active, which they invert). Passing the default timeframe yields the bare keys
  // the snapshot stores; the row's `interval` carries the timeframe.
  Object.assign(values, scannerSupertrendValues(candles, { timeframe: '1D' }));
  Object.assign(values, scannerCandlestickPatternValues(candles));
  Object.assign(
    values,
    scannerMacdPivotDivergenceValues(candles, { field: 'macdDivergence', timeframe: '1D' }),
  );

  return {
    asOf: last.time,
    bars: candles.length,
    open: last.open,
    high: last.high,
    low: last.low,
    close: last.close,
    volume: last.volume,
    values,
    previousValues,
  };
};

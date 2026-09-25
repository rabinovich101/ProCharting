import type { Candle } from './indicators.ts';

/**
 * Names and order match TradingView's screener catalog:
 * https://www.tradingview.com/support/solutions/43000752737-candlestick-pattern-in-screener/
 * Geometry follows TradingView's All Candlestick Patterns Pine source, version 37.0:
 * EMA14 body length, SMA50 trend, 5% doji/shadow thresholds, 2:1 hammer shadows.
 * https://pine-facade.tradingview.com/pine-facade/get/STD%3BCandlestick%251Pattern%251All%251Candlestick%251Patterns/37.0
 * The screener's separate implementation is not published; column names match its metainfo API.
 */
const PATTERN_DEFINITIONS = [
  ['abandonedBabyBearish', 'Abandoned Baby - Bearish', 'AbandonedBaby.Bearish', 'bearish', 3, 52],
  ['abandonedBabyBullish', 'Abandoned Baby - Bullish', 'AbandonedBaby.Bullish', 'bullish', 3, 52],
  [
    'darkCloudCoverBearish',
    'Dark Cloud Cover - Bearish',
    'DarkCloudCover.Bearish',
    'bearish',
    2,
    51,
  ],
  ['doji', 'Doji', 'Doji', 'neutral', 1, 1],
  ['dojiStarBearish', 'Doji Star - Bearish', 'DojiStar.Bearish', 'bearish', 2, 50],
  ['dojiStarBullish', 'Doji Star - Bullish', 'DojiStar.Bullish', 'bullish', 2, 50],
  [
    'downsideTasukiGapBearish',
    'Downside Tasuki Gap - Bearish',
    'DownsideTasukiGap.Bearish',
    'bearish',
    3,
    50,
  ],
  ['dragonflyDojiBullish', 'Dragonfly Doji - Bullish', 'Doji.Dragonfly', 'bullish', 1, 1],
  ['engulfingBearish', 'Engulfing - Bearish', 'Engulfing.Bearish', 'bearish', 2, 50],
  ['engulfingBullish', 'Engulfing - Bullish', 'Engulfing.Bullish', 'bullish', 2, 50],
  [
    'eveningDojiStarBearish',
    'Evening Doji Star - Bearish',
    'EveningDojiStar.Bearish',
    'bearish',
    3,
    50,
  ],
  ['eveningStarBearish', 'Evening Star - Bearish', 'EveningStar', 'bearish', 3, 50],
  [
    'fallingThreeMethodsBearish',
    'Falling Three Methods - Bearish',
    'FallingThreeMethods.Bearish',
    'bearish',
    5,
    54,
  ],
  ['fallingWindowBearish', 'Falling Window - Bearish', 'FallingWindow.Bearish', 'bearish', 2, 51],
  ['gravestoneDojiBearish', 'Gravestone Doji - Bearish', 'Doji.Gravestone', 'bearish', 1, 1],
  ['hammerBullish', 'Hammer - Bullish', 'Hammer', 'bullish', 1, 50],
  ['hangingManBearish', 'Hanging Man - Bearish', 'HangingMan', 'bearish', 1, 50],
  ['haramiBearish', 'Harami - Bearish', 'Harami.Bearish', 'bearish', 2, 51],
  ['haramiBullish', 'Harami - Bullish', 'Harami.Bullish', 'bullish', 2, 51],
  ['haramiCrossBearish', 'Harami Cross - Bearish', 'HaramiCross.Bearish', 'bearish', 2, 51],
  ['haramiCrossBullish', 'Harami Cross - Bullish', 'HaramiCross.Bullish', 'bullish', 2, 51],
  ['invertedHammerBullish', 'Inverted Hammer - Bullish', 'InvertedHammer', 'bullish', 1, 50],
  ['kickingBearish', 'Kicking - Bearish', 'Kicking.Bearish', 'bearish', 2, 2],
  ['kickingBullish', 'Kicking - Bullish', 'Kicking.Bullish', 'bullish', 2, 2],
  ['longLowerShadowBullish', 'Long Lower Shadow - Bullish', 'LongShadow.Lower', 'bullish', 1, 1],
  ['longUpperShadowBearish', 'Long Upper Shadow - Bearish', 'LongShadow.Upper', 'bearish', 1, 1],
  ['marubozuBlackBearish', 'Marubozu Black - Bearish', 'Marubozu.Black', 'bearish', 1, 1],
  ['marubozuWhiteBullish', 'Marubozu White - Bullish', 'Marubozu.White', 'bullish', 1, 1],
  [
    'morningDojiStarBullish',
    'Morning Doji Star - Bullish',
    'MorningDojiStar.Bullish',
    'bullish',
    3,
    50,
  ],
  ['morningStarBullish', 'Morning Star - Bullish', 'MorningStar', 'bullish', 3, 50],
  ['onNeckBearish', 'On Neck - Bearish', 'OnNeck.Bearish', 'bearish', 2, 50],
  ['piercingBullish', 'Piercing - Bullish', 'Piercing.Bullish', 'bullish', 2, 51],
  [
    'risingThreeMethodsBullish',
    'Rising Three Methods - Bullish',
    'RisingThreeMethods.Bullish',
    'bullish',
    5,
    54,
  ],
  ['risingWindowBullish', 'Rising Window - Bullish', 'RisingWindow.Bullish', 'bullish', 2, 51],
  ['shootingStarBearish', 'Shooting Star - Bearish', 'ShootingStar', 'bearish', 1, 50],
  ['spinningTopBlack', 'Spinning Top Black', 'SpinningTop.Black', 'neutral', 1, 1],
  ['spinningTopWhite', 'Spinning Top White', 'SpinningTop.White', 'neutral', 1, 1],
  ['threeBlackCrowsBearish', 'Three Black Crows - Bearish', '3BlackCrows', 'bearish', 3, 3],
  [
    'threeWhiteSoldiersBullish',
    'Three White Soldiers - Bullish',
    '3WhiteSoldiers',
    'bullish',
    3,
    3,
  ],
  ['triStarBearish', 'Tri-Star - Bearish', 'TriStar.Bearish', 'bearish', 3, 52],
  ['triStarBullish', 'Tri-Star - Bullish', 'TriStar.Bullish', 'bullish', 3, 52],
  ['tweezerBottomBullish', 'Tweezer Bottom - Bullish', 'TweezerBottom.Bullish', 'bullish', 2, 51],
  ['tweezerTopBearish', 'Tweezer Top - Bearish', 'TweezerTop.Bearish', 'bearish', 2, 51],
  [
    'upsideTasukiGapBullish',
    'Upside Tasuki Gap - Bullish',
    'UpsideTasukiGap.Bullish',
    'bullish',
    3,
    50,
  ],
] as const;

export type ScannerCandlestickPattern = (typeof PATTERN_DEFINITIONS)[number][0];

export const SCANNER_CANDLESTICK_PATTERNS = PATTERN_DEFINITIONS.map(
  ([id, label, column, category, bars, requiredBars]) => ({
    id,
    label,
    column: `Candle.${column}`,
    category,
    bars,
    requiredBars,
  }),
);

const PATTERN_IDS = new Set<string>(SCANNER_CANDLESTICK_PATTERNS.map(({ id }) => id));
const PATTERN_COLUMNS = new Map(SCANNER_CANDLESTICK_PATTERNS.map(({ id, column }) => [id, column]));

export const isScannerCandlestickPattern = (value: unknown): value is ScannerCandlestickPattern =>
  typeof value === 'string' && PATTERN_IDS.has(value);

const timeframeSuffix = (timeframe?: string): string =>
  !timeframe || timeframe === '1D' ? '' : `|${timeframe}`;

export const scannerCandlestickPatternColumn = (
  pattern: ScannerCandlestickPattern,
  timeframe?: string,
): string => `${PATTERN_COLUMNS.get(pattern)}${timeframeSuffix(timeframe)}`;

/** Marks evaluated history, including listings too young for trend-dependent patterns. */
export const scannerCandlestickReadyColumn = (timeframe?: string): string =>
  `Candle.Ready${timeframeSuffix(timeframe)}`;

const BODY_PERIOD = 14;
const TREND_PERIOD = 50;
const SHADOW_RATIO = 0.05;
const DOJI_RATIO = 0.05;
const LONG_SHADOW_RATIO = 0.75;
const SPINNING_SHADOW_RATIO = 0.34;

const isValidCandle = (candle: Candle): boolean =>
  [candle.open, candle.high, candle.low, candle.close].every(Number.isFinite) &&
  candle.high >= Math.max(candle.open, candle.close) &&
  candle.low <= Math.min(candle.open, candle.close);

type CandleShape = Candle & {
  bodyHigh: number;
  bodyLow: number;
  body: number;
  bodyAverage: number;
  bodyMiddle: number;
  upperShadow: number;
  lowerShadow: number;
  range: number;
  isWhite: boolean;
  isBlack: boolean;
  isSmall: boolean;
  isLong: boolean;
  isUptrend: boolean;
  isDowntrend: boolean;
  hasUpperShadow: boolean;
  hasLowerShadow: boolean;
  isDojiBody: boolean;
  isDoji: boolean;
  isMarubozu: boolean;
};

/** Pine seeds EMA14 with the first available body; SMA50 needs 50 closes. */
const candleShapes = (candles: readonly Candle[]): CandleShape[] => {
  let bodyAverage = Math.abs(candles[0].close - candles[0].open);
  let closeTotal = 0;
  const shapes = [];
  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index];
    const body = Math.abs(candle.close - candle.open);
    bodyAverage += (2 / (BODY_PERIOD + 1)) * (body - bodyAverage);
    closeTotal += candle.close;
    if (index >= TREND_PERIOD) closeTotal -= candles[index - TREND_PERIOD].close;
    // History seeds the averages; only the final five shapes can belong to a current pattern.
    if (index < candles.length - 5) continue;
    const bodyHigh = Math.max(candle.open, candle.close);
    const bodyLow = Math.min(candle.open, candle.close);
    const upperShadow = candle.high - bodyHigh;
    const lowerShadow = bodyLow - candle.low;
    const range = candle.high - candle.low;
    const trendAverage = index >= TREND_PERIOD - 1 ? closeTotal / TREND_PERIOD : null;
    const isDojiBody = range > 0 && body <= range * DOJI_RATIO;
    const equalShadows =
      upperShadow === lowerShadow ||
      (Math.abs(upperShadow - lowerShadow) < lowerShadow &&
        Math.abs(lowerShadow - upperShadow) < upperShadow);
    shapes.push({
      ...candle,
      bodyHigh,
      bodyLow,
      body,
      bodyAverage,
      bodyMiddle: (bodyHigh + bodyLow) / 2,
      upperShadow,
      lowerShadow,
      range,
      isWhite: candle.close > candle.open,
      isBlack: candle.close < candle.open,
      isSmall: body < bodyAverage,
      isLong: body > bodyAverage,
      isUptrend: trendAverage !== null && candle.close > trendAverage,
      isDowntrend: trendAverage !== null && candle.close < trendAverage,
      hasUpperShadow: upperShadow > SHADOW_RATIO * body,
      hasLowerShadow: lowerShadow > SHADOW_RATIO * body,
      isDojiBody,
      isDoji: isDojiBody && equalShadows,
      isMarubozu:
        body > bodyAverage &&
        upperShadow <= SHADOW_RATIO * body &&
        lowerShadow <= SHADOW_RATIO * body,
    });
  }
  return shapes;
};

/**
 * Reports patterns ending on the latest supplied candle as 1 (present) or 0 (absent).
 * Insufficient history and invalid OHLC remain absent, never false zero readings. Callers decide
 * whether the final candle is settled; this function neither drops it nor shifts signals forward.
 */
export const scannerCandlestickPatternValues = (
  candles: readonly Candle[],
  timeframe?: string,
): Record<string, number> => {
  if (candles.length === 0 || !candles.every(isValidCandle)) return {};
  const shapes = candleShapes(candles);
  const current = shapes[shapes.length - 1];
  // Missing operands are never published: every catalog entry declares its full history need.
  const previous = shapes[shapes.length - 2] ?? current;
  const earlier = shapes[shapes.length - 3] ?? previous;
  const fourth = shapes[shapes.length - 4] ?? earlier;
  const fifth = shapes[shapes.length - 5] ?? fourth;
  const lastThree = [earlier, previous, current];
  const middleThree = [fourth, earlier, previous];
  const hammer =
    current.isSmall &&
    current.body > 0 &&
    current.bodyLow > (current.high + current.low) / 2 &&
    current.lowerShadow >= 2 * current.body &&
    !current.hasUpperShadow;
  const invertedHammer =
    current.isSmall &&
    current.body > 0 &&
    current.bodyHigh < (current.high + current.low) / 2 &&
    current.upperShadow >= 2 * current.body &&
    !current.hasLowerShadow;
  const morningStar =
    earlier.isLong &&
    current.isLong &&
    current.isDowntrend &&
    earlier.isBlack &&
    previous.bodyHigh < earlier.bodyLow &&
    current.isWhite &&
    current.bodyHigh >= earlier.bodyMiddle &&
    current.bodyHigh < earlier.bodyHigh &&
    previous.bodyHigh < current.bodyLow;
  const eveningStar =
    earlier.isLong &&
    current.isLong &&
    current.isUptrend &&
    earlier.isWhite &&
    previous.bodyLow > earlier.bodyHigh &&
    current.isBlack &&
    current.bodyLow <= earlier.bodyMiddle &&
    current.bodyLow > earlier.bodyLow &&
    previous.bodyLow > current.bodyHigh;
  const insidePrevious = current.high <= previous.bodyHigh && current.low >= previous.bodyLow;
  const spinningTop =
    !current.isDojiBody &&
    current.lowerShadow >= current.range * SPINNING_SHADOW_RATIO &&
    current.upperShadow >= current.range * SPINNING_SHADOW_RATIO;
  const tweezerBody = !current.isDojiBody || (current.hasUpperShadow && current.hasLowerShadow);

  const matches: Record<ScannerCandlestickPattern, boolean> = {
    abandonedBabyBearish:
      earlier.isUptrend &&
      earlier.isWhite &&
      previous.isDojiBody &&
      earlier.high < previous.low &&
      current.isBlack &&
      previous.low > current.high,
    abandonedBabyBullish:
      earlier.isDowntrend &&
      earlier.isBlack &&
      previous.isDojiBody &&
      earlier.low > previous.high &&
      current.isWhite &&
      previous.high < current.low,
    darkCloudCoverBearish:
      previous.isUptrend &&
      previous.isWhite &&
      previous.isLong &&
      current.isBlack &&
      current.open >= previous.high &&
      current.close < previous.bodyMiddle &&
      current.close > previous.open,
    doji:
      current.isDoji && current.upperShadow > current.body && current.lowerShadow > current.body,
    dojiStarBearish:
      current.isUptrend &&
      previous.isWhite &&
      previous.isLong &&
      current.isDojiBody &&
      current.bodyLow > previous.bodyHigh,
    dojiStarBullish:
      current.isDowntrend &&
      previous.isBlack &&
      previous.isLong &&
      current.isDojiBody &&
      current.bodyHigh < previous.bodyLow,
    downsideTasukiGapBearish:
      earlier.isLong &&
      previous.isSmall &&
      current.isDowntrend &&
      earlier.isBlack &&
      previous.bodyHigh < earlier.bodyLow &&
      previous.isBlack &&
      current.isWhite &&
      current.bodyHigh <= earlier.bodyLow &&
      current.bodyHigh >= previous.bodyHigh,
    dragonflyDojiBullish: current.isDojiBody && current.upperShadow <= current.body,
    engulfingBearish:
      current.isUptrend &&
      current.isBlack &&
      current.isLong &&
      previous.isWhite &&
      previous.isSmall &&
      current.close <= previous.open &&
      current.open >= previous.close &&
      (current.close < previous.open || current.open > previous.close),
    engulfingBullish:
      current.isDowntrend &&
      current.isWhite &&
      current.isLong &&
      previous.isBlack &&
      previous.isSmall &&
      current.close >= previous.open &&
      current.open <= previous.close &&
      (current.close > previous.open || current.open < previous.close),
    eveningDojiStarBearish: eveningStar && previous.isDojiBody,
    eveningStarBearish: eveningStar && previous.isSmall,
    fallingThreeMethodsBearish:
      fifth.isDowntrend &&
      fifth.isLong &&
      fifth.isBlack &&
      middleThree.every(
        (candle) =>
          candle.isSmall && candle.isWhite && candle.open > fifth.low && candle.close < fifth.high,
      ) &&
      current.isLong &&
      current.isBlack &&
      current.close < fifth.close,
    fallingWindowBearish:
      previous.isDowntrend &&
      current.range > 0 &&
      previous.range > 0 &&
      current.high < previous.low,
    gravestoneDojiBearish: current.isDojiBody && current.lowerShadow <= current.body,
    hammerBullish: hammer && current.isDowntrend,
    hangingManBearish: hammer && current.isUptrend,
    haramiBearish:
      previous.isLong &&
      previous.isWhite &&
      previous.isUptrend &&
      current.isBlack &&
      current.isSmall &&
      insidePrevious,
    haramiBullish:
      previous.isLong &&
      previous.isBlack &&
      previous.isDowntrend &&
      current.isWhite &&
      current.isSmall &&
      insidePrevious,
    haramiCrossBearish:
      previous.isLong &&
      previous.isWhite &&
      previous.isUptrend &&
      current.isDojiBody &&
      insidePrevious,
    haramiCrossBullish:
      previous.isLong &&
      previous.isBlack &&
      previous.isDowntrend &&
      current.isDojiBody &&
      insidePrevious,
    invertedHammerBullish: invertedHammer && current.isDowntrend,
    kickingBearish:
      previous.isMarubozu &&
      previous.isWhite &&
      current.isMarubozu &&
      current.isBlack &&
      previous.low > current.high,
    kickingBullish:
      previous.isMarubozu &&
      previous.isBlack &&
      current.isMarubozu &&
      current.isWhite &&
      previous.high < current.low,
    longLowerShadowBullish: current.lowerShadow > current.range * LONG_SHADOW_RATIO,
    longUpperShadowBearish: current.upperShadow > current.range * LONG_SHADOW_RATIO,
    marubozuBlackBearish: current.isMarubozu && current.isBlack,
    marubozuWhiteBullish: current.isMarubozu && current.isWhite,
    morningDojiStarBullish: morningStar && previous.isDojiBody,
    morningStarBullish: morningStar && previous.isSmall,
    onNeckBearish:
      current.isDowntrend &&
      previous.isBlack &&
      previous.isLong &&
      current.isWhite &&
      current.open < previous.close &&
      current.isSmall &&
      current.range > 0 &&
      Math.abs(current.close - previous.low) <= current.bodyAverage * SHADOW_RATIO,
    piercingBullish:
      previous.isDowntrend &&
      previous.isBlack &&
      previous.isLong &&
      current.isWhite &&
      current.open <= previous.low &&
      current.close > previous.bodyMiddle &&
      current.close < previous.open,
    risingThreeMethodsBullish:
      fifth.isUptrend &&
      fifth.isLong &&
      fifth.isWhite &&
      middleThree.every(
        (candle) =>
          candle.isSmall && candle.isBlack && candle.open < fifth.high && candle.close > fifth.low,
      ) &&
      current.isLong &&
      current.isWhite &&
      current.close > fifth.close,
    risingWindowBullish:
      previous.isUptrend && current.range > 0 && previous.range > 0 && current.low > previous.high,
    shootingStarBearish: invertedHammer && current.isUptrend,
    spinningTopBlack: spinningTop && current.isBlack,
    spinningTopWhite: spinningTop && current.isWhite,
    threeBlackCrowsBearish:
      lastThree.every(
        (candle) =>
          candle.isLong && candle.isBlack && candle.lowerShadow < candle.range * SHADOW_RATIO,
      ) &&
      current.close < previous.close &&
      previous.close < earlier.close &&
      current.open > previous.close &&
      current.open < previous.open &&
      previous.open > earlier.close &&
      previous.open < earlier.open,
    threeWhiteSoldiersBullish:
      lastThree.every(
        (candle) =>
          candle.isLong && candle.isWhite && candle.upperShadow < candle.range * SHADOW_RATIO,
      ) &&
      current.close > previous.close &&
      previous.close > earlier.close &&
      current.open < previous.close &&
      current.open > previous.open &&
      previous.open < earlier.close &&
      previous.open > earlier.open,
    triStarBearish:
      lastThree.every((candle) => candle.isDoji) &&
      earlier.isUptrend &&
      earlier.bodyHigh < previous.bodyLow &&
      previous.bodyLow > current.bodyHigh,
    triStarBullish:
      lastThree.every((candle) => candle.isDoji) &&
      earlier.isDowntrend &&
      earlier.bodyLow > previous.bodyHigh &&
      previous.bodyHigh < current.bodyLow,
    // TradingView's official definition requires a downtrend for a Tweezer Bottom.
    tweezerBottomBullish:
      previous.isDowntrend &&
      tweezerBody &&
      previous.isBlack &&
      current.isWhite &&
      previous.isLong &&
      Math.abs(current.low - previous.low) <= current.bodyAverage * SHADOW_RATIO,
    tweezerTopBearish:
      previous.isUptrend &&
      tweezerBody &&
      previous.isWhite &&
      current.isBlack &&
      previous.isLong &&
      Math.abs(current.high - previous.high) <= current.bodyAverage * SHADOW_RATIO,
    upsideTasukiGapBullish:
      earlier.isLong &&
      previous.isSmall &&
      current.isUptrend &&
      earlier.isWhite &&
      previous.bodyLow > earlier.bodyHigh &&
      previous.isWhite &&
      current.isBlack &&
      current.bodyLow >= earlier.bodyHigh &&
      current.bodyLow <= previous.bodyLow,
  };

  const values: Record<string, number> = { [scannerCandlestickReadyColumn(timeframe)]: 1 };
  for (const { id, requiredBars } of SCANNER_CANDLESTICK_PATTERNS) {
    if (candles.length >= requiredBars) {
      values[scannerCandlestickPatternColumn(id, timeframe)] = Number(matches[id]);
    }
  }
  return values;
};

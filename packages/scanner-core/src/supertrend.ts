import { calculateSupertrendSeries, type Candle } from './indicators.ts';
import {
  SCANNER_MAX_SUPERTREND_AGE,
  resolveScannerSupertrendAge,
  resolveScannerSupertrendDirection,
  scannerSupertrendAgeColumn,
  scannerSupertrendDirectionColumn,
  type ScannerRow,
  type ScannerSupertrendRequest,
} from './query.ts';
import { SCANNER_MAX_DAILY_BARS } from './slope.ts';

/** The scanner deliberately uses the built-in chart overlay's shipped settings. */
export const SCANNER_SUPERTREND_ATR_PERIOD = 10;
export const SCANNER_SUPERTREND_FACTOR = 3;

/**
 * Wilder ATR needs history before the exact-age window begins. If no flip is visible across the
 * complete age window, the stored sentinel means "older than the supported exact range".
 */
const SUPERTREND_WARMUP_BARS = 100;
export const SCANNER_SUPERTREND_AGE_OVERFLOW = SCANNER_MAX_SUPERTREND_AGE + 1;

export const requiredSupertrendBars = (requests: readonly ScannerSupertrendRequest[]): number =>
  requests.length === 0
    ? 0
    : Math.min(
        SCANNER_MAX_DAILY_BARS,
        SCANNER_SUPERTREND_ATR_PERIOD + SCANNER_MAX_SUPERTREND_AGE + SUPERTREND_WARMUP_BARS,
      );

/** Current direction plus consecutive candles in that direction; the current candle counts as 1. */
export const scannerSupertrendValues = (
  candles: Candle[],
  request: ScannerSupertrendRequest,
): Record<string, number> => {
  if (candles.length < SCANNER_SUPERTREND_ATR_PERIOD) return {};
  const { direction } = calculateSupertrendSeries(
    candles,
    SCANNER_SUPERTREND_ATR_PERIOD,
    SCANNER_SUPERTREND_FACTOR,
  );
  const current = direction[direction.length - 1];
  if (current === null || current === undefined) return {};

  let age = 0;
  let boundaryIndex = direction.length - 1;
  for (; boundaryIndex >= 0 && direction[boundaryIndex] === current; boundaryIndex -= 1) {
    age += 1;
    if (age > SCANNER_MAX_SUPERTREND_AGE) break;
  }
  const observedFlip =
    age <= SCANNER_MAX_SUPERTREND_AGE &&
    boundaryIndex >= 0 &&
    direction[boundaryIndex] !== null &&
    direction[boundaryIndex] !== undefined;

  return {
    // Pine/TradingView's Supertrend direction is -1 while the lower (uptrend) line is active.
    [scannerSupertrendDirectionColumn(request.timeframe)]: current === -1 ? 1 : -1,
    [scannerSupertrendAgeColumn(request.timeframe)]: observedFlip
      ? age
      : SCANNER_SUPERTREND_AGE_OVERFLOW,
  };
};

export interface ScannerSupertrendEvidence {
  direction: 'up' | 'down';
  candlesSinceFlip?: number | string;
}

export const scannerSupertrendEvidence = (
  row: ScannerRow,
  requests: readonly ScannerSupertrendRequest[],
): Record<string, ScannerSupertrendEvidence> => {
  const evidence: Record<string, ScannerSupertrendEvidence> = {};
  for (const { timeframe } of requests) {
    const direction = resolveScannerSupertrendDirection(row, timeframe);
    if (direction !== 1 && direction !== -1) continue;
    const age = resolveScannerSupertrendAge(row, timeframe);
    evidence[timeframe] = {
      direction: direction === 1 ? 'up' : 'down',
      ...(age === undefined
        ? {}
        : {
            candlesSinceFlip:
              age > SCANNER_MAX_SUPERTREND_AGE ? `${SCANNER_MAX_SUPERTREND_AGE}+` : Math.trunc(age),
          }),
    };
  }
  return evidence;
};

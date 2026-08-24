// Moved to `packages/scanner-core/src/macd-pivot-divergence.ts` so `services/scanner` evaluates the same
// catalog and maths this app does. Kept as an explicit re-export so no call site changed;
// named re-exports (not `export *`) stay statically enumerable for the `.mts` tests.

export {
  SCANNER_MACD_PIVOT_DIVERGENCE_HISTORY_BARS,
  SCANNER_MACD_PIVOT_DIVERGENCE_MINIMUM_BARS,
  SCANNER_MACD_PIVOT_FAST_PERIOD,
  SCANNER_MACD_PIVOT_LEFT_BARS,
  SCANNER_MACD_PIVOT_MAX_LOOKBACK,
  SCANNER_MACD_PIVOT_MA_TYPE,
  SCANNER_MACD_PIVOT_MIN_LOOKBACK,
  SCANNER_MACD_PIVOT_RIGHT_BARS,
  SCANNER_MACD_PIVOT_SIGNAL_PERIOD,
  SCANNER_MACD_PIVOT_SLOW_PERIOD,
  latestMacdPivotDivergenceValue,
  requiredMacdPivotDivergenceBars,
  scannerMacdPivotDivergenceValues,
} from '../../../packages/scanner-core/src/macd-pivot-divergence.ts';

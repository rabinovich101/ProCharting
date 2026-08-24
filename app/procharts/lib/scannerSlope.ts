// Moved to `packages/scanner-core/src/slope.ts` so `services/scanner` evaluates the same
// catalog and maths this app does. Kept as an explicit re-export so no call site changed;
// named re-exports (not `export *`) stay statically enumerable for the `.mts` tests.

export {
  SCANNER_MAX_DAILY_BARS,
  requiredDailyBars,
  scannerSlopeValues,
} from '../../../packages/scanner-core/src/slope.ts';

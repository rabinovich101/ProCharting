// Moved to `packages/scanner-core/src/supertrend.ts` so `services/scanner` evaluates the same
// catalog and maths this app does. Kept as an explicit re-export so no call site changed;
// named re-exports (not `export *`) stay statically enumerable for the `.mts` tests.

export {
  SCANNER_SUPERTREND_AGE_OVERFLOW,
  SCANNER_SUPERTREND_ATR_PERIOD,
  SCANNER_SUPERTREND_FACTOR,
  requiredSupertrendBars,
  scannerSupertrendEvidence,
  scannerSupertrendValues,
} from '../../../packages/scanner-core/src/supertrend.ts';
export type {
  ScannerSupertrendEvidence,
} from '../../../packages/scanner-core/src/supertrend.ts';

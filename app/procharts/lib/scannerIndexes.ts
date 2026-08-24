// Moved to `packages/scanner-core/src/indexes.ts` so `services/scanner` evaluates the same
// catalog and maths this app does. Kept as an explicit re-export so no call site changed;
// named re-exports (not `export *`) stay statically enumerable for the `.mts` tests.

export {
  SCANNER_INDEXES,
  isScannerIndexId,
} from '../../../packages/scanner-core/src/indexes.ts';
export type {
  ScannerIndexDefinition,
  ScannerIndexId,
} from '../../../packages/scanner-core/src/indexes.ts';

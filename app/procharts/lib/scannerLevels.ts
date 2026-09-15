// Moved to `packages/scanner-core/src/levels.ts` so `services/scanner` evaluates the same
// catalog and maths this app does. Kept as an explicit re-export so no call site changed;
// named re-exports (not `export *`) stay statically enumerable for the `.mts` tests.

export {
  requiredLevelBars,
  requiredVolumeLevelBars,
  scannerLevelValues,
  scannerVolumeLevelSnapshotValues,
  scannerVolumeLevelValues,
  scannerVolumeZoneSnapshotValues,
} from '../../../packages/scanner-core/src/levels.ts';

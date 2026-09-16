// The implementation moved to `lib/chart-layout-storage.ts` so `/scanner` can read the same
// cache without importing across features. Re-exported here so the chart's own call sites and
// the layout tests keep their existing import path.
export {
  getChartLayoutStorageKey,
  readChartLayoutStorage,
  readLegacyChartLayouts,
  writeChartLayoutStorage,
} from '../../../lib/chart-layout-storage.ts';

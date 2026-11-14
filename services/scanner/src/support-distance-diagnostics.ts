import {
  filterScannerRows,
  isScannerFieldFilterActive,
  isScannerTrendlineLevelField,
  isScannerVolumeLevelField,
  matchesScannerFieldFilter,
  resolveScannerLevelValue,
  scannerLevelTimeframe,
  scannerTrendlineOptionsSuffix,
  scannerTrendlineReadyColumn,
  scannerVolumeLevelStrengthFloor,
  scannerVolumeZoneOptionsSuffix,
  scannerVolumeZoneReadyColumn,
  stripScannerLocalFilters,
  type ScannerFieldFilter,
  type ScannerQuery,
  type ScannerRow,
  type ScannerTrendlineLevelField,
  type ScannerVolumeLevelField,
} from '../../../packages/scanner-core/src/index.ts';
import { SCANNER_TIMEFRAME_TO_INTERVAL, type SnapshotInterval } from './intervals.ts';

export interface SupportDistanceDiagnostic {
  event: 'scanner-support-distance';
  reason: 'missing-calculations' | 'no-levels' | 'healthy-no-matches' | 'unmaintained-series';
  family: 'auto-trend-lines' | 'sr-volume';
  field: ScannerTrendlineLevelField | ScannerVolumeLevelField;
  timeframe: string;
  geometrySignature: string;
  minStrength?: number;
  candidateCount: number;
  readyCount: number;
  missingCount: number;
  unmaintainedCount: number;
  availableLevelCount: number;
  matchingCount: number;
  finalResultCount: number;
}

const isSupportDistanceFilter = (filter: ScannerFieldFilter): boolean =>
  isScannerFieldFilterActive(filter) &&
  (isScannerTrendlineLevelField(filter.field) || isScannerVolumeLevelField(filter.field));

/** Reports only missing calculations or empty scans, without retaining user or symbol identifiers. */
export const buildSupportDistanceDiagnostics = (
  rows: readonly ScannerRow[],
  query: ScannerQuery,
  finalResultCount: number,
  symbolsByInterval?: ReadonlyMap<SnapshotInterval, ReadonlySet<string>>,
): SupportDistanceDiagnostic[] => {
  const filters = (query.fieldFilters ?? []).filter(isSupportDistanceFilter);
  if (filters.length === 0) return [];

  // A missing support value must not remove the rows whose missing calculation we are measuring.
  const candidates = filterScannerRows(rows, {
    ...query,
    fieldFilters: stripScannerLocalFilters(
      (query.fieldFilters ?? []).filter((filter) => !isSupportDistanceFilter(filter)),
    ),
  });

  return filters.flatMap((filter): SupportDistanceDiagnostic[] => {
    const field = filter.field;
    if (!isScannerTrendlineLevelField(field) && !isScannerVolumeLevelField(field)) return [];
    const isTrendline = isScannerTrendlineLevelField(field);

    const timeframe = isTrendline ? scannerLevelTimeframe(filter) : '1D/1W/1M';
    const interval = isTrendline ? SCANNER_TIMEFRAME_TO_INTERVAL[timeframe] : undefined;
    const series = interval === undefined ? undefined : symbolsByInterval?.get(interval);
    // A missing native series cannot gain this timeframe's marker from a snapshot sweep.
    const scopedCandidates =
      series === undefined ? candidates : candidates.filter((row) => series.has(row.symbol));
    const unmaintainedCount = candidates.length - scopedCandidates.length;
    const readyColumn = isTrendline
      ? scannerTrendlineReadyColumn(timeframe, filter.trendlineOptions)
      : scannerVolumeZoneReadyColumn(filter.volumeZoneOptions);
    // Shipped zones predate required ready markers; legacy rows remain valid scan inputs.
    const missingCount =
      readyColumn === null
        ? 0
        : scopedCandidates.filter((row) => row.technicals?.[readyColumn] !== 1).length;
    if (finalResultCount > 0 && missingCount === 0) return [];

    const availableLevelCount = scopedCandidates.filter((row) =>
      Number.isFinite(resolveScannerLevelValue(row, filter)),
    ).length;
    const matchingCount = scopedCandidates.filter((row) =>
      matchesScannerFieldFilter(row, filter),
    ).length;

    return [
      {
        event: 'scanner-support-distance',
        reason:
          missingCount > 0
            ? 'missing-calculations'
            : scopedCandidates.length === 0 && unmaintainedCount > 0
              ? 'unmaintained-series'
              : scopedCandidates.length > 0 && availableLevelCount === 0
                ? 'no-levels'
                : 'healthy-no-matches',
        family: isTrendline ? 'auto-trend-lines' : 'sr-volume',
        field,
        timeframe,
        geometrySignature:
          (isTrendline
            ? scannerTrendlineOptionsSuffix(filter.trendlineOptions)
            : scannerVolumeZoneOptionsSuffix(filter.volumeZoneOptions)) || 'default',
        ...(isTrendline ? {} : { minStrength: scannerVolumeLevelStrengthFloor(filter) }),
        candidateCount: scopedCandidates.length,
        readyCount: scopedCandidates.length - missingCount,
        missingCount,
        unmaintainedCount,
        availableLevelCount,
        matchingCount,
        finalResultCount,
      },
    ];
  });
};

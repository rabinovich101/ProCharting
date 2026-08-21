import {
  applyScannerQuery,
  collectScannerIndicatorColumns,
  hasActiveScannerIndicatorFilters,
  type ScannerQuery,
  type ScannerResponse,
  type ScannerRow,
} from '@/lib/scanner';
import { resolveScannerLocalSeries, ScannerLocalSeriesLimitError } from '@/lib/scannerBars';
import { loadScannerAssetGroup } from '@/lib/scannerProviders';

export class ScannerDataError extends Error {
  readonly warnings: string[];
  readonly status: number;

  constructor(message: string, warnings: string[], status = 502) {
    super(message);
    this.name = 'ScannerDataError';
    this.warnings = warnings;
    this.status = status;
  }
}

interface ScannerQueryExecutionOptions {
  completeLocalSeries?: boolean;
  signal?: AbortSignal;
  strictProviders?: boolean;
}

const stripScannerIndexMembership = ({ indexIds: _indexIds, ...row }: ScannerRow): ScannerRow =>
  row;

export const executeScannerQuery = async (
  query: ScannerQuery,
  options: ScannerQueryExecutionOptions = {},
): Promise<ScannerResponse> => {
  options.signal?.throwIfAborted();
  const indicatorColumns = collectScannerIndicatorColumns(query.fieldFilters);
  const requiresIndicatorData = hasActiveScannerIndicatorFilters(query.fieldFilters);
  const requiresIndexData = (query.indexIds?.length ?? 0) > 0;
  if (requiresIndexData && !query.assetGroups.includes('stocks')) {
    return {
      rows: [],
      total: 0,
      offset: query.offset,
      limit: query.limit,
      updatedAt: Date.now(),
      warnings: [],
    };
  }
  const assetGroups = requiresIndexData ? (['stocks'] as const) : query.assetGroups;
  const results = await Promise.allSettled(
    assetGroups.map((group) =>
      loadScannerAssetGroup(group, indicatorColumns, requiresIndicatorData, {
        requiresIndexData,
        signal: options.signal,
        strict: options.strictProviders,
      }),
    ),
  );
  const rows = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  const warnings = results.flatMap((result, index) =>
    result.status === 'rejected'
      ? [`${assetGroups[index]} data is temporarily unavailable.`]
      : [],
  );
  options.signal?.throwIfAborted();

  if (options.strictProviders && warnings.length > 0) {
    throw new ScannerDataError(
      'The complete scan is temporarily unavailable. Try again when all selected markets are available.',
      warnings,
      503,
    );
  }

  if (rows.length === 0) {
    throw new ScannerDataError('Scanner data is temporarily unavailable.', warnings);
  }

  let local: Awaited<ReturnType<typeof resolveScannerLocalSeries>>;
  try {
    local = await resolveScannerLocalSeries(rows, query, {
      complete: options.completeLocalSeries,
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ScannerDataError(
      error instanceof Error ? error.message : 'Historical scanner conditions are unavailable.',
      warnings,
      error instanceof ScannerLocalSeriesLimitError ? 413 : 502,
    );
  }

  const result = applyScannerQuery(local.rows, query);
  return {
    ...result,
    rows: result.rows.map(stripScannerIndexMembership),
    offset: query.offset,
    limit: query.limit,
    updatedAt: Date.now(),
    warnings: [...warnings, ...local.warnings],
  };
};

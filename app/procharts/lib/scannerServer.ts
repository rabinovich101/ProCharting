import {
  applyScannerQuery,
  collectScannerIndicatorColumns,
  hasActiveScannerIndicatorFilters,
  type ScannerQuery,
  type ScannerResponse,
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

export const executeScannerQuery = async (
  query: ScannerQuery,
  options: ScannerQueryExecutionOptions = {},
): Promise<ScannerResponse> => {
  options.signal?.throwIfAborted();
  const indicatorColumns = collectScannerIndicatorColumns(query.fieldFilters);
  const requiresIndicatorData = hasActiveScannerIndicatorFilters(query.fieldFilters);
  const results = await Promise.allSettled(
    query.assetGroups.map((group) =>
      loadScannerAssetGroup(group, indicatorColumns, requiresIndicatorData, {
        signal: options.signal,
        strict: options.strictProviders,
      }),
    ),
  );
  const rows = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  const warnings = results.flatMap((result, index) =>
    result.status === 'rejected'
      ? [`${query.assetGroups[index]} data is temporarily unavailable.`]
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
      error instanceof Error ? error.message : 'Slope and S/R conditions are unavailable.',
      warnings,
      error instanceof ScannerLocalSeriesLimitError ? 413 : 502,
    );
  }

  const result = applyScannerQuery(local.rows, query);
  return {
    ...result,
    offset: query.offset,
    limit: query.limit,
    updatedAt: Date.now(),
    warnings: [...warnings, ...local.warnings],
  };
};

import {
  applyScannerQuery,
  isScannerFieldFilterActive,
  type ScannerAssetGroup,
  type ScannerLocalSeriesCoverage,
  type ScannerQuery,
  type ScannerResponse,
  type ScannerRow,
} from '@/lib/scanner';
import { loadScannerAssetGroup } from '@/lib/scannerProviders';
import {
  fetchScannerServiceRows,
  isScannerServiceConfigured,
  ScannerServiceError,
  type ScannerServiceVenue,
} from '@/lib/scanner-service';
import type { ServerDiagnosticCode } from './server-error-diagnostics';

export class ScannerDataError extends Error {
  readonly warnings: string[];
  readonly status: number;
  readonly diagnosticCode?: ServerDiagnosticCode;

  constructor(
    message: string,
    warnings: string[],
    status = 502,
    cause?: unknown,
    diagnosticCode?: ServerDiagnosticCode,
  ) {
    super(message, { cause });
    this.name = 'ScannerDataError';
    this.warnings = warnings;
    this.status = status;
    this.diagnosticCode = diagnosticCode;
  }
}

interface ScannerQueryExecutionOptions {
  requestId?: string;
  completeLocalSeries?: boolean;
  signal?: AbortSignal;
  strictProviders?: boolean;
}

const stripScannerIndexMembership = ({ indexIds: _indexIds, ...row }: ScannerRow): ScannerRow =>
  row;

/**
 * Asset groups the local scanner engine answers. Everything price, volume, technical and
 * fundamental for these comes from the market-data lake and the engine's own snapshot; no request
 * reaches a third party. Crypto is deliberately excluded -- it has always read Binance and Bybit
 * directly, never TradingView, and the lake does not hold its candles.
 */
const LAKE_GROUPS: Record<string, ScannerServiceVenue> = {
  stocks: 'stocks',
  indices: 'indices',
};

const isLakeGroup = (group: ScannerAssetGroup): group is 'stocks' | 'indices' =>
  group in LAKE_GROUPS;

export const executeScannerQuery = async (
  query: ScannerQuery,
  options: ScannerQueryExecutionOptions = {},
): Promise<ScannerResponse> => {
  const scanTime = Date.now();
  options.signal?.throwIfAborted();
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
  // An index-membership filter is a stocks-only concept, so it narrows the query rather than
  // loading groups whose rows could never satisfy it.
  const assetGroups = requiresIndexData ? (['stocks'] as const) : query.assetGroups;

  if (!isScannerServiceConfigured() && assetGroups.some(isLakeGroup)) {
    throw new ScannerDataError(
      'The scanner service is not configured. Set SCANNER_URL so scans can be served from the local market-data lake.',
      [],
      503,
      undefined,
      'SCANNER_NOT_CONFIGURED',
    );
  }

  const lakeGroups = assetGroups.filter(isLakeGroup);
  const directGroups = assetGroups.filter((group) => !isLakeGroup(group));
  const hasCandlestickFilter = (query.fieldFilters ?? []).some(
    (filter) => filter.field === 'candlestickPattern' && isScannerFieldFilterActive(filter),
  );
  if (hasCandlestickFilter && directGroups.length > 0 && (options.strictProviders || options.completeLocalSeries)) {
    throw new ScannerDataError(
      'Candlestick pattern scans support stocks and indices. Select those markets before exporting.',
      [],
      422,
    );
  }

  const results = await Promise.allSettled([
    ...lakeGroups.map(async (group) => {
      const result = await fetchScannerServiceRows(LAKE_GROUPS[group]!, query, {
        strict: options.completeLocalSeries || options.strictProviders,
        signal: options.signal,
        requestId: options.requestId,
      });
      return result;
    }),
    ...(hasCandlestickFilter ? [] : directGroups).map(async (group) => ({
      rows: await loadScannerAssetGroup(group, {
        signal: options.signal,
        strict: options.strictProviders,
      }),
      warnings: [] as string[],
      localSeries: null as ScannerLocalSeriesCoverage | null,
    })),
  ]);
  options.signal?.throwIfAborted();

  const groupOrder = [...lakeGroups, ...directGroups];
  const pending = results.find(
    (result) =>
      result.status === 'rejected' &&
      result.reason instanceof ScannerServiceError &&
      result.reason.status === 202,
  );
  if (pending?.status === 'rejected') {
    // Keep the whole requested universe pending; never present completed venues alone.
    throw new ScannerDataError(pending.reason.message, [], 202);
  }
  const rows = results.flatMap((result) => (result.status === 'fulfilled' ? result.value.rows : []));
  const warnings = results.flatMap((result, index) => {
    if (result.status === 'fulfilled') return result.value.warnings;
    // The engine's message names the actual problem -- an unmaintained timeframe, a scan too wide
    // to export -- so it is kept instead of being flattened into "temporarily unavailable".
    const reason = result.reason;
    return reason instanceof ScannerServiceError
      ? [reason.message]
      : [`${groupOrder[index]} data is temporarily unavailable.`];
  });
  if (hasCandlestickFilter && directGroups.length > 0) {
    warnings.push('Candlestick patterns are available for stocks and indices. Spot crypto and perpetual futures are not evaluated.');
  }

  if (options.strictProviders || options.completeLocalSeries) {
    const failure = results.find((result) => result.status === 'rejected');
    if (failure && failure.status === 'rejected') {
      const reason = failure.reason;
      // An export that quietly dropped a group would look complete and be wrong.
      throw new ScannerDataError(
        reason instanceof ScannerServiceError
          ? reason.message
          : 'The complete scan is temporarily unavailable. Try again when all selected markets are available.',
        warnings,
        reason instanceof ScannerServiceError ? reason.status : 503,
        reason,
      );
    }
  }

  if (rows.length === 0 && results.length > 0 && results.every((result) => result.status === 'rejected')) {
    const first = results[0];
    throw new ScannerDataError(
      first && first.status === 'rejected' && first.reason instanceof ScannerServiceError
        ? first.reason.message
        : 'Scanner data is temporarily unavailable.',
      warnings,
      first?.status === 'rejected' && first.reason instanceof ScannerServiceError
        ? first.reason.status
        : 502,
      first?.status === 'rejected' ? first.reason : undefined,
    );
  }

  // Coverage is summed across the groups that have a local-series stage. A scan spanning several
  // venues is only as complete as its least complete leg, so `complete` is an AND: one truncated
  // group makes the whole answer partial, and saying otherwise would be the same lie in aggregate.
  const localSeriesParts = results.flatMap((result) =>
    result.status === 'fulfilled' && result.value.localSeries ? [result.value.localSeries] : [],
  );
  const localSeries: ScannerLocalSeriesCoverage | undefined =
    localSeriesParts.length === 0
      ? undefined
      : {
          candidates: localSeriesParts.reduce((sum, part) => sum + part.candidates, 0),
          evaluated: localSeriesParts.reduce((sum, part) => sum + part.evaluated, 0),
          complete: localSeriesParts.every((part) => part.complete),
        };

  // The engine already filtered and sorted its own rows, but a query may span both it and the
  // direct crypto providers, and only one global pass can decide the order and the page.
  const result = applyScannerQuery(rows, query, scanTime);
  return {
    ...result,
    rows: result.rows.map(stripScannerIndexMembership),
    offset: query.offset,
    limit: query.limit,
    updatedAt: Date.now(),
    warnings,
    ...(localSeries ? { localSeries } : {}),
  };
};

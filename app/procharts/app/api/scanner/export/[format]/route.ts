import { createClient } from '@supabase/supabase-js';
import { type NextRequest } from 'next/server';

import {
  isScannerFilterState,
  isScannerTableView,
  parseScannerSearchParams,
  scannerFilterStateError,
  type ScannerFilterState,
  type ScannerTableView,
} from '@/lib/scanner';
import {
  createScannerCsv,
  createScannerPdf,
  scannerExportFilename,
  type ScannerExportFormat,
} from '@/lib/scannerReport.server';
import { executeScannerQuery, ScannerDataError } from '@/lib/scannerServer';
import { distributedAdmission } from '@/lib/distributed-admission';
import {
  createScannerExportAbortContext,
  SCANNER_EXPORT_ADMISSION_LEASE_MS,
} from '@/lib/scanner-export-operation';
import {
  parseScannerExportColumns,
  scannerExportRowLimit,
  SCANNER_PDF_MAX_COLUMNS,
} from '@/lib/scannerTable';
import { trustedClientAddress } from '@/lib/trusted-client-address';
import { apiErrorResponse } from '@/lib/api-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ format: string }>;
}

const EXPORT_RATE_WINDOW_MS = 5 * 60 * 1_000;
const MAX_EXPORTS_PER_USER_WINDOW = 6;
const MAX_EXPORTS_PER_IP_WINDOW = 30;
const MAX_CONCURRENT_EXPORTS_PER_IP = 3;
const MAX_CONCURRENT_EXPORTS = 6;
/**
 * How long an admitted export waits out the engine's "being calculated" answer (custom SNR levels,
 * custom price windows) before passing it on. The engine reads on into its cache meanwhile, so a
 * later attempt finds what an earlier one started, and the export spends one quota slot, not one
 * per retry. Well under the 100 s a proxied request may stay open.
 */
const EXPORT_PENDING_WAIT_MS = 60_000;
const EXPORT_PENDING_POLL_MS = 2_000;
const VIEW_LABELS: Record<ScannerTableView, string> = {
  custom: 'Custom',
  overview: 'Overview',
  performance: 'Performance',
  technicals: 'Technicals',
  extendedHours: 'Extended hours',
  valuation: 'Valuation',
  dividends: 'Dividends',
  profitability: 'Profitability',
  incomeStatement: 'Income statement',
};

const waitOrAbort = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

const executeScannerExportQuery = async (
  query: Parameters<typeof executeScannerQuery>[0],
  signal: AbortSignal,
) => {
  const deadline = Date.now() + EXPORT_PENDING_WAIT_MS;
  for (;;) {
    try {
      return await executeScannerQuery(query, {
        completeLocalSeries: true,
        signal,
        strictProviders: true,
      });
    } catch (error) {
      if (
        !(error instanceof ScannerDataError) ||
        error.status !== 202 ||
        Date.now() + EXPORT_PENDING_POLL_MS > deadline
      ) {
        throw error;
      }
      await waitOrAbort(EXPORT_PENDING_POLL_MS, signal);
    }
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeTitle = (value: unknown) => {
  if (typeof value !== 'string') return 'All markets';
  const normalized = Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127 ? ' ' : character;
  })
    .join('')
    .trim()
    .slice(0, 80);
  return normalized || 'All markets';
};

const filterSearchParams = (filters: ScannerFilterState) => {
  const params = new URLSearchParams({
    assets: filters.assetGroups.join(','),
    indexes: (filters.indexIds ?? []).join(','),
    query: filters.query,
    minPrice: filters.minPrice,
    maxPrice: filters.maxPrice,
    minChange: filters.minChange,
    maxChange: filters.maxChange,
    minVolume: filters.minVolume,
    maxVolume: filters.maxVolume,
    sort: filters.sort,
    direction: filters.direction,
    offset: '0',
    limit: '100',
  });
  params.set('filters', JSON.stringify(filters.fieldFilters ?? []));
  return params;
};

const errorResponse = (message: string, status: number, warnings: string[] = []) =>
  apiErrorResponse(message, status, {
    headers: { 'Cache-Control': 'private, no-store' },
    ...(warnings.length > 0 ? { extra: { warnings } } : {}),
  });

const getFirstEnv = (...names: string[]): string | null => {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return null;
};

const authenticateExport = async (
  request: NextRequest,
): Promise<{ error?: Response; userId?: string }> => {
  const authorization = request.headers.get('authorization')?.trim();
  const token = authorization?.toLowerCase().startsWith('bearer ')
    ? authorization.slice('bearer '.length).trim()
    : '';
  if (!token) {
    return { error: errorResponse('Log in to export scanner results.', 401) };
  }

  const supabaseUrl = getFirstEnv('SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL');
  const publishableKey = getFirstEnv(
    'SUPABASE_PUBLISHABLE_KEY',
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_ANON_KEY',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  );
  if (!supabaseUrl || !publishableKey) {
    return { error: errorResponse('Scanner exports are not configured on this deployment.', 503) };
  }

  try {
    const supabase = createClient(supabaseUrl, publishableKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { 'X-Client-Info': 'procharting-scanner-export' } },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      return { error: errorResponse('Your session expired. Log in again to export.', 401) };
    }
    return { userId: data.user.id };
  } catch {
    return {
      error: errorResponse('Scanner export authentication is temporarily unavailable.', 503),
    };
  }
};

export async function POST(request: NextRequest, context: RouteContext) {
  const { format: requestedFormat } = await context.params;
  if (requestedFormat !== 'csv' && requestedFormat !== 'pdf') {
    return errorResponse('Report format must be csv or pdf.', 400);
  }
  const format: ScannerExportFormat = requestedFormat;

  const authentication = await authenticateExport(request);
  if (authentication.error || !authentication.userId) {
    return authentication.error ?? errorResponse('Log in to export scanner results.', 401);
  }
  request.signal.throwIfAborted();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse('Invalid scanner export request.', 400);
  }
  if (!isRecord(body) || !isScannerFilterState(body.filters) || !isScannerTableView(body.view)) {
    return errorResponse('Invalid scanner export request.', 400);
  }
  const filtersError = scannerFilterStateError(body.filters);
  if (filtersError) return errorResponse(filtersError, 400);

  const parsedQuery = parseScannerSearchParams(filterSearchParams(body.filters));
  const columns = parseScannerExportColumns(body.columns, parsedQuery.fieldFilters ?? []);
  if (!columns) {
    return errorResponse('The selected scanner columns cannot be exported.', 400);
  }
  if (format === 'pdf' && columns.length > SCANNER_PDF_MAX_COLUMNS) {
    return errorResponse(
      `PDF exports support up to ${SCANNER_PDF_MAX_COLUMNS} columns so the report stays readable. Choose a smaller table view or use CSV.`,
      413,
    );
  }
  const maxRows = scannerExportRowLimit(format, columns.length);
  const query = { ...parsedQuery, offset: 0, limit: maxRows };

  const ip = trustedClientAddress(request.headers);
  const exportAdmission = await distributedAdmission.acquire({
    group: 'scanner-export',
    leaseTtlMs: SCANNER_EXPORT_ADMISSION_LEASE_MS,
    rates: [
      {
        identity: authentication.userId,
        limit: MAX_EXPORTS_PER_USER_WINDOW,
        scope: 'user',
        windowMs: EXPORT_RATE_WINDOW_MS,
      },
      {
        identity: ip,
        limit: MAX_EXPORTS_PER_IP_WINDOW,
        scope: 'ip',
        windowMs: EXPORT_RATE_WINDOW_MS,
      },
    ],
    concurrency: [
      { identity: authentication.userId, limit: 1, scope: 'user' },
      { identity: ip, limit: MAX_CONCURRENT_EXPORTS_PER_IP, scope: 'ip' },
      { identity: 'global', limit: MAX_CONCURRENT_EXPORTS, scope: 'global' },
      ...(format === 'pdf' ? [{ identity: 'global', limit: 1, scope: 'pdf' }] : []),
    ],
  });
  if (exportAdmission.status !== 'acquired') {
    if (exportAdmission.status === 'unavailable') {
      return errorResponse('Scanner export protection is temporarily unavailable.', 503);
    }
    return errorResponse('Scanner export limit reached. Wait a few minutes and try again.', 429);
  }

  const operation = createScannerExportAbortContext(request.signal);
  try {
    const result = await executeScannerExportQuery(query, operation.signal);
    operation.signal.throwIfAborted();
    // No blanket refusal on warnings any more. `strictProviders` and `completeLocalSeries` make
    // `executeScannerQuery` throw for anything that leaves the result incomplete -- a failed group,
    // an unmaintained timeframe, a scan too wide to resolve. What can still arrive as a warning is
    // context, such as how old the fundamentals snapshot is, and an export is not wrong because of
    // it. Refusing on those would fail a purely technical export over data it never read.
    if (result.total > maxRows) {
      return errorResponse(
        `This scan exceeds the ${format.toUpperCase()} export limit of ${maxRows.toLocaleString('en-US')} rows for ${columns.length.toLocaleString('en-US')} selected columns. Narrow the filters or choose a smaller table view.`,
        413,
        result.warnings,
      );
    }
    if (result.rows.length === 0) {
      return errorResponse('There are no scanner results to export.', 409, result.warnings);
    }

    const generatedAt = new Date();
    const report = {
      rows: result.rows,
      columns,
      title: normalizeTitle(body.title),
      viewLabel: VIEW_LABELS[body.view],
      generatedAt,
    };
    const buffer =
      format === 'csv'
        ? Buffer.from(await createScannerCsv(report, operation.signal), 'utf8')
        : await createScannerPdf(report, operation.signal);
    operation.signal.throwIfAborted();
    const filename = scannerExportFilename(format, generatedAt);
    const responseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(buffer);
        controller.close();
      },
    });

    return new Response(responseBody, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(buffer.byteLength),
        'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    const abortCause = operation.cause();
    if (abortCause === 'cancelled') {
      return errorResponse('Scanner export cancelled.', 499);
    }
    if (abortCause === 'timed-out') {
      return errorResponse('Scanner export timed out. Narrow the scan and try again.', 504);
    }
    if (error instanceof ScannerDataError) {
      return errorResponse(error.message, error.status, error.warnings);
    }
    return errorResponse('The scanner report could not be generated.', 500);
  } finally {
    operation.dispose();
    await exportAdmission.release();
  }
}

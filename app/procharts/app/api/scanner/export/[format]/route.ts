import { createClient } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';

import {
  isScannerFilterState,
  isScannerTableView,
  parseScannerSearchParams,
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
import {
  parseScannerExportColumns,
  scannerExportRowLimit,
  SCANNER_PDF_MAX_COLUMNS,
} from '@/lib/scannerTable';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  params: Promise<{ format: string }>;
}

let pdfExportInFlight = false;
const EXPORT_RATE_WINDOW_MS = 5 * 60 * 1_000;
const MAX_EXPORTS_PER_USER_WINDOW = 6;
const MAX_EXPORTS_PER_IP_WINDOW = 30;
const MAX_CONCURRENT_EXPORTS_PER_IP = 3;
const MAX_CONCURRENT_EXPORTS = 6;
let activeExports = 0;
const activeExportUsers = new Set<string>();
const activeExportIps = new Map<string, number>();
const exportUserAttempts = new Map<string, number[]>();
const exportIpAttempts = new Map<string, number[]>();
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
  NextResponse.json(
    { error: message, ...(warnings.length > 0 ? { warnings } : {}) },
    { headers: { 'Cache-Control': 'private, no-store' }, status },
  );

const getFirstEnv = (...names: string[]): string | null => {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return null;
};

const authenticateExport = async (
  request: NextRequest,
): Promise<{ error?: NextResponse; userId?: string }> => {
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
    return { error: errorResponse('Scanner export authentication is temporarily unavailable.', 503) };
  }
};

const clientAddress = (request: NextRequest) =>
  request.headers.get('cf-connecting-ip')?.trim() ||
  request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
  'unknown';

const pruneAttempts = (attempts: Map<string, number[]>, now: number) => {
  for (const [key, timestamps] of attempts) {
    const recent = timestamps.filter((timestamp) => timestamp > now - EXPORT_RATE_WINDOW_MS);
    if (recent.length > 0) attempts.set(key, recent);
    else attempts.delete(key);
  }
};

const reserveExport = (userId: string, ip: string): (() => void) | null => {
  const now = Date.now();
  pruneAttempts(exportUserAttempts, now);
  pruneAttempts(exportIpAttempts, now);
  const userAttempts = exportUserAttempts.get(userId) ?? [];
  const ipAttempts = exportIpAttempts.get(ip) ?? [];
  if (
    activeExportUsers.has(userId) ||
    activeExports >= MAX_CONCURRENT_EXPORTS ||
    (activeExportIps.get(ip) ?? 0) >= MAX_CONCURRENT_EXPORTS_PER_IP ||
    userAttempts.length >= MAX_EXPORTS_PER_USER_WINDOW ||
    ipAttempts.length >= MAX_EXPORTS_PER_IP_WINDOW
  ) {
    return null;
  }

  exportUserAttempts.set(userId, [...userAttempts, now]);
  exportIpAttempts.set(ip, [...ipAttempts, now]);
  activeExportUsers.add(userId);
  activeExports += 1;
  activeExportIps.set(ip, (activeExportIps.get(ip) ?? 0) + 1);

  return () => {
    activeExportUsers.delete(userId);
    activeExports = Math.max(0, activeExports - 1);
    const activeForIp = (activeExportIps.get(ip) ?? 1) - 1;
    if (activeForIp > 0) activeExportIps.set(ip, activeForIp);
    else activeExportIps.delete(ip);
  };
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

  if (format === 'pdf' && pdfExportInFlight) {
    return errorResponse('Another scanner PDF is being prepared. Try again shortly.', 429);
  }
  const releaseExport = reserveExport(authentication.userId, clientAddress(request));
  if (!releaseExport) {
    return errorResponse('Scanner export limit reached. Wait a few minutes and try again.', 429);
  }
  if (format === 'pdf') pdfExportInFlight = true;

  try {
    const result = await executeScannerQuery(query, {
      completeLocalSeries: true,
      signal: request.signal,
      strictProviders: true,
    });
    request.signal.throwIfAborted();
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
        ? Buffer.from(await createScannerCsv(report, request.signal), 'utf8')
        : await createScannerPdf(report, request.signal);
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
    if (request.signal.aborted) {
      return errorResponse('Scanner export cancelled.', 499);
    }
    if (error instanceof ScannerDataError) {
      return errorResponse(error.message, error.status, error.warnings);
    }
    return errorResponse('The scanner report could not be generated.', 500);
  } finally {
    if (format === 'pdf') pdfExportInFlight = false;
    releaseExport();
  }
}

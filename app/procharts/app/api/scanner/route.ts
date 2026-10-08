import { NextResponse } from 'next/server';

import { parseScannerSearchParams, ScannerQueryError, type ScannerQuery } from '@/lib/scanner';
import { executeScannerQuery, ScannerDataError } from '@/lib/scannerServer';
import { logHandledProjectFailure } from '@/lib/project-logger';
import { apiErrorResponse } from '@/lib/api-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  let query: ScannerQuery;
  try {
    query = parseScannerSearchParams(new URL(request.url).searchParams);
  } catch (error) {
    if (!(error instanceof ScannerQueryError)) throw error;
    return apiErrorResponse(error.message, 400, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }
  try {
    // A client that leaves before the engine answers closes the engine connection with it, so the
    // engine releases the scan's admission slot instead of finishing it for nobody.
    const result = await executeScannerQuery(query, {
      signal: request.signal,
      requestId: request.headers.get('x-request-id') ?? undefined,
    });
    return NextResponse.json(result, {
      headers: {
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    if (request.signal.aborted || (error instanceof Error && error.name === 'AbortError'))
      return new Response(null, { status: 499 });
    const scannerError =
      error instanceof ScannerDataError
        ? error
        : new ScannerDataError('Scanner data is temporarily unavailable.', []);
    if (scannerError.status === 202) {
      return NextResponse.json(
        { status: 'pending', message: scannerError.message, retryAfterMs: 2000 },
        { status: 202, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '2' } },
      );
    }
    const status =
      scannerError.status >= 400 && scannerError.status < 600 ? scannerError.status : 502;
    if (status >= 500) logHandledProjectFailure('/api/scanner', error, { request, status });
    return apiErrorResponse(scannerError.message, status, {
      extra: { warnings: scannerError.warnings },
    });
  }
}

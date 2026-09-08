import { NextResponse } from 'next/server';

import { parseScannerSearchParams } from '@/lib/scanner';
import { executeScannerQuery, ScannerDataError } from '@/lib/scannerServer';
import { apiErrorResponse } from '@/lib/api-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const query = parseScannerSearchParams(new URL(request.url).searchParams);
  try {
    const result = await executeScannerQuery(query);
    return NextResponse.json(result, {
      headers: {
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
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
    return apiErrorResponse(scannerError.message, 502, {
      extra: { warnings: scannerError.warnings },
    });
  }
}

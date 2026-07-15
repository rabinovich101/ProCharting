import { NextResponse } from 'next/server';

import { applyScannerQuery, parseScannerSearchParams } from '@/lib/scanner';
import { loadScannerAssetGroup } from '@/lib/scannerProviders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const query = parseScannerSearchParams(new URL(request.url).searchParams);
  const results = await Promise.allSettled(query.assetGroups.map(loadScannerAssetGroup));
  const rows = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
  const warnings = results.flatMap((result, index) =>
    result.status === 'rejected'
      ? [`${query.assetGroups[index]} data is temporarily unavailable.`]
      : [],
  );

  if (rows.length === 0) {
    return NextResponse.json(
      { error: 'Scanner data is temporarily unavailable.', warnings },
      { status: 502 },
    );
  }

  const result = applyScannerQuery(rows, query);
  return NextResponse.json({
    ...result,
    offset: query.offset,
    limit: query.limit,
    updatedAt: Date.now(),
    warnings,
  }, {
    headers: {
      'Cache-Control': 'private, no-store',
    },
  });
}

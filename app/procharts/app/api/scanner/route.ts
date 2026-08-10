import { NextResponse } from 'next/server';

import {
  applyScannerQuery,
  collectScannerIndicatorColumns,
  hasActiveScannerIndicatorFilters,
  parseScannerSearchParams,
} from '@/lib/scanner';
import { resolveScannerSlopes } from '@/lib/scannerBars';
import { loadScannerAssetGroup } from '@/lib/scannerProviders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const query = parseScannerSearchParams(new URL(request.url).searchParams);
  const indicatorColumns = collectScannerIndicatorColumns(query.fieldFilters);
  const requiresIndicatorData = hasActiveScannerIndicatorFilters(query.fieldFilters);
  const results = await Promise.allSettled(
    query.assetGroups.map((group) =>
      loadScannerAssetGroup(group, indicatorColumns, requiresIndicatorData),
    ),
  );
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

  let slopes: { rows: typeof rows; warnings: string[] };
  try {
    slopes = await resolveScannerSlopes(rows, query);
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Slope conditions are unavailable.',
        warnings,
      },
      { status: 502 },
    );
  }

  const result = applyScannerQuery(slopes.rows, query);
  return NextResponse.json({
    ...result,
    offset: query.offset,
    limit: query.limit,
    updatedAt: Date.now(),
    warnings: [...warnings, ...slopes.warnings],
  }, {
    headers: {
      'Cache-Control': 'private, no-store',
    },
  });
}

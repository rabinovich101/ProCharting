import 'client-only';

import type { ScannerFilterState, ScannerResponse, ScannerTableView } from '@/lib/scanner';
import { serializeScannerExportColumns, type ScannerTableColumn } from '@/lib/scannerTable';

import { createScannerSearchParams } from '../lib/scanner-client';

export type ScannerExportFormat = 'csv' | 'pdf';

export async function fetchScannerPage(
  filters: ScannerFilterState,
  offset: number,
  signal: AbortSignal,
) {
  const response = await fetch(`/api/scanner?${createScannerSearchParams(filters, offset)}`, {
    signal,
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : 'Scanner data could not be loaded.';
    throw new Error(message);
  }
  return data as ScannerResponse;
}

interface DownloadScannerExportOptions {
  accessToken: string;
  columns: ScannerTableColumn[];
  filters: ScannerFilterState;
  format: ScannerExportFormat;
  signal: AbortSignal;
  title: string;
  view: ScannerTableView;
}

const scannerExportFilename = (response: Response, format: ScannerExportFormat) => {
  const disposition = response.headers.get('content-disposition');
  const match = disposition?.match(/filename="?([^";]+)"?/i);
  return match?.[1] ?? `procharts-scanner-results.${format}`;
};

export async function downloadScannerExport({
  accessToken,
  columns,
  filters,
  format,
  signal,
  title,
  view,
}: DownloadScannerExportOptions) {
  const response = await fetch(`/api/scanner/export/${format}`, {
    body: JSON.stringify({
      columns: serializeScannerExportColumns(columns),
      filters,
      title,
      view,
    }),
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
    signal,
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
    throw new Error(
      typeof payload?.error === 'string'
        ? payload.error
        : `Scanner export failed with HTTP ${response.status}.`,
    );
  }

  const blob = await response.blob();
  signal.throwIfAborted();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = scannerExportFilename(response, format);
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

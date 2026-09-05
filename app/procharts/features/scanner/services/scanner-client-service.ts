import 'client-only';

import type { ScannerFilterState, ScannerResponse, ScannerTableView } from '@/lib/scanner';
import { serializeScannerExportColumns, type ScannerTableColumn } from '@/lib/scannerTable';

import { readApiErrorMessage } from '@/lib/api-error';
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
  signal.throwIfAborted();
  if (!response.ok) {
    throw new Error(readApiErrorMessage(data, 'Scanner data could not be loaded.'));
  }
  if (
    !data ||
    typeof data !== 'object' ||
    !('rows' in data) ||
    !Array.isArray(data.rows) ||
    !('total' in data) ||
    typeof data.total !== 'number' ||
    !Number.isFinite(data.total) ||
    !('warnings' in data) ||
    !Array.isArray(data.warnings) ||
    !('updatedAt' in data) ||
    typeof data.updatedAt !== 'number'
  ) {
    throw new Error('Scanner returned an invalid response. Please retry.');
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
    const payload: unknown = await response.json().catch(() => null);
    throw new Error(
      readApiErrorMessage(payload, `Scanner export failed with HTTP ${response.status}.`),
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

import 'client-only';

import {
  SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
  collectScannerMultiTimeframeLevelRequests,
  isScannerExtremeField,
  isScannerFieldFilterActive,
  type ScannerFilterState,
  type ScannerResponse,
  type ScannerTableView,
} from '@/lib/scanner';
import { serializeScannerExportColumns, type ScannerTableColumn } from '@/lib/scannerTable';

import { readApiErrorMessage } from '@/lib/api-error';
import { createScannerSearchParams } from '../lib/scanner-client';

export type ScannerExportFormat = 'csv' | 'pdf';

const SCANNER_POLL_TIMEOUT_MS = 5 * 60_000;
const SCANNER_POLL_DELAY_MS = 2_000;

/** Stops a pending scan immediately when its filter, page, or export is retired. */
const waitForScannerPoll = (delay: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const handleAbort = () => {
      window.clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', handleAbort);
      resolve();
    }, delay);
    signal.addEventListener('abort', handleAbort, { once: true });
  });

export async function fetchScannerPage(
  filters: ScannerFilterState,
  offset: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const controller = new AbortController();
  const handleAbort = () => controller.abort(signal.reason);
  signal.addEventListener('abort', handleAbort, { once: true });
  const timeout = window.setTimeout(
    () => controller.abort(new Error('Scanner is taking longer than expected. Please retry.')),
    SCANNER_POLL_TIMEOUT_MS,
  );
  const url = `/api/scanner?${createScannerSearchParams(filters, offset)}`;
  try {
    for (;;) {
      controller.signal.throwIfAborted();
      const response = await fetch(url, { signal: controller.signal });
      const data: unknown = await response.json().catch(() => null);
      controller.signal.throwIfAborted();
      if (response.status === 202) {
        const retryAfter = Number(response.headers.get('retry-after'));
        const delay =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(30_000, retryAfter * 1000)
            : SCANNER_POLL_DELAY_MS;
        await waitForScannerPoll(delay, controller.signal);
        continue;
      }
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
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener('abort', handleAbort);
  }
}

interface DownloadScannerExportOptions {
  /** Read after any prewarm, which can poll for minutes: a token read before it may expire. */
  getAccessToken: () => Promise<string | undefined>;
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
  return match?.[1] ?? `tradingvoo-scanner-results.${format}`;
};

export async function downloadScannerExport({
  getAccessToken,
  columns,
  filters,
  format,
  signal,
  title,
  view,
}: DownloadScannerExportOptions) {
  if (
    collectScannerMultiTimeframeLevelRequests(filters.fieldFilters).some(
      ({ period }) => period !== Number(SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT),
    ) ||
    (filters.fieldFilters ?? []).some(
      (filter) => isScannerExtremeField(filter.field) && isScannerFieldFilterActive(filter),
    )
  ) {
    // Custom SNR levels and price high/low windows (custom ones, and the lake check behind a preset
    // a row lacks) can answer 202 while they are read. GET polls share that full-universe read
    // without spending the export POST quota.
    await fetchScannerPage(filters, 0, signal);
  }
  signal.throwIfAborted();
  const accessToken = await getAccessToken();
  signal.throwIfAborted();
  if (!accessToken) throw new Error('Log in again to export scanner results.');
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
  if (response.status === 202) {
    throw new Error('Scanner results are still being prepared. Please retry the export shortly.');
  }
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

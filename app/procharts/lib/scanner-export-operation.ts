export const SCANNER_EXPORT_ADMISSION_LEASE_MS = 10 * 60_000;
export const SCANNER_EXPORT_OPERATION_TIMEOUT_MS = 9 * 60_000;

export type ScannerExportAbortCause = 'cancelled' | 'timed-out' | null;

export interface ScannerExportAbortContext {
  cause(): ScannerExportAbortCause;
  dispose(): void;
  signal: AbortSignal;
}

/**
 * Keep protected export work inside its distributed-admission lease while also respecting a
 * disconnected caller. The deployment-owned deadline deliberately leaves a full minute for the
 * route to unwind and release its lease before Redis expires it.
 */
export const createScannerExportAbortContext = (
  requestSignal: AbortSignal,
  timeoutMs = SCANNER_EXPORT_OPERATION_TIMEOUT_MS,
): ScannerExportAbortContext => {
  const controller = new AbortController();
  let abortCause: ScannerExportAbortCause = null;
  const abort = (cause: Exclude<ScannerExportAbortCause, null>, reason: unknown) => {
    if (controller.signal.aborted) return;
    abortCause = cause;
    controller.abort(reason);
  };
  const abortFromRequest = () => abort('cancelled', requestSignal.reason);
  if (requestSignal.aborted) abortFromRequest();
  else requestSignal.addEventListener('abort', abortFromRequest, { once: true });

  const timeout = setTimeout(() => {
    const error = new Error('Scanner export operation timed out.');
    error.name = 'TimeoutError';
    abort('timed-out', error);
  }, timeoutMs);

  return {
    cause: () => abortCause,
    dispose: () => {
      clearTimeout(timeout);
      requestSignal.removeEventListener('abort', abortFromRequest);
    },
    signal: controller.signal,
  };
};

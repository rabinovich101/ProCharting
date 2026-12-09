import { errorCategory } from './telemetry-event.ts';

export const SERVER_DIAGNOSTIC_CODES = [
  'SCANNER_NOT_CONFIGURED',
  'SCANNER_INVALID_JSON',
  'SCANNER_INVALID_PAYLOAD',
  'SCANNER_INVALID_ROW',
  'SCANNER_UPSTREAM_STATUS',
  'SCANNER_PENDING',
  'SCANNER_TIMEOUT',
  'SCANNER_TRANSPORT_FAILED',
  'SCANNER_QUERY_UNSUPPORTED',
] as const;
export type ServerDiagnosticCode = (typeof SERVER_DIAGNOSTIC_CODES)[number];

/** Transport error codes safe to log; any other code is dropped as possibly provider text. */
export const NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'ABORT_ERR',
]);

/** Fixed cause codes retain the failure path while omitting arbitrary provider/user error text. */
export function serverErrorDiagnostic(error: Error, depth = 0): Record<string, unknown> {
  const diagnosticCode =
    'diagnosticCode' in error &&
    SERVER_DIAGNOSTIC_CODES.includes(error.diagnosticCode as ServerDiagnosticCode)
      ? error.diagnosticCode
      : undefined;
  const code =
    'code' in error && typeof error.code === 'string' && NETWORK_CODES.has(error.code)
      ? error.code
      : undefined;
  return {
    name: ['ScannerDataError', 'ScannerServiceError', 'SymbolDirectoryError'].includes(error.name)
      ? error.name
      : errorCategory(error),
    ...('status' in error &&
    typeof error.status === 'number' &&
    error.status >= 100 &&
    error.status < 600
      ? { status: error.status }
      : {}),
    ...(code ? { code } : {}),
    ...(diagnosticCode ? { diagnosticCode } : {}),
    ...(depth < 2 && error.cause instanceof Error
      ? { cause: serverErrorDiagnostic(error.cause, depth + 1) }
      : {}),
  };
}

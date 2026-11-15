import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// What the route reached: the export quota and the scan itself.
const state = { admissions: 0, scans: 0 };
const engine = { pending: 0, admit: false };
Object.assign(globalThis, { __scannerExportRouteTest: state, __scannerExportRouteEngine: engine });
const mocks: Record<string, string> = {
  'next/server': 'export {};',
  '@supabase/supabase-js':
    "export const createClient = () => ({ auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) } });",
  '@/lib/scannerReport.server':
    'export const createScannerCsv = async () => ""; export const createScannerPdf = async () => new Uint8Array(); export const scannerExportFilename = () => "scanner.csv";',
  // `engine.pending` answers that many 202s first; `engine.admit` lets the export past its quota.
  '@/lib/scannerServer':
    'export class ScannerDataError extends Error { constructor(message, warnings = [], status = 502) { super(message); this.warnings = warnings; this.status = status; } } export async function executeScannerQuery() { globalThis.__scannerExportRouteTest.scans += 1; const engine = globalThis.__scannerExportRouteEngine; if (engine.pending > 0) { engine.pending -= 1; throw new ScannerDataError("being calculated", [], 202); } return engine.admit ? { rows: [{ id: "STOCK:AAPL" }], total: 1, warnings: [] } : { rows: [], total: 0, warnings: [] }; }',
  '@/lib/distributed-admission':
    "export const distributedAdmission = { acquire: async () => { globalThis.__scannerExportRouteTest.admissions += 1; return globalThis.__scannerExportRouteEngine.admit ? { status: 'acquired', release: async () => {} } : { status: 'unavailable' }; } };",
  '@/lib/scannerTable':
    "export const parseScannerExportColumns = () => [{ id: 'symbol' }]; export const scannerExportRowLimit = () => 100; export const SCANNER_PDF_MAX_COLUMNS = 16;",
  '@/lib/trusted-client-address': "export const trustedClientAddress = () => '127.0.0.1';",
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (mocks[specifier])
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`,
      };
    if (specifier.startsWith('@/'))
      return {
        shortCircuit: true,
        url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
      };
    return nextResolve(specifier, context);
  },
});
process.env.SUPABASE_URL = 'http://127.0.0.1:8000';
process.env.SUPABASE_PUBLISHABLE_KEY = 'test-publishable-key';
const { POST } = await import('../app/api/scanner/export/[format]/route.ts');
const { DEFAULT_SCANNER_FILTERS } = await import('../lib/scanner.ts');

const exportRequest = (fieldFilters: unknown[]) =>
  POST(
    new Request('https://app.test/api/scanner/export/csv', {
      method: 'POST',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
      body: JSON.stringify({
        filters: { ...DEFAULT_SCANNER_FILTERS, fieldFilters },
        view: 'custom',
        columns: ['symbol'],
        title: 'Caps',
      }),
    }) as never,
    { params: Promise.resolve({ format: 'csv' }) },
  );

test('an unreadable filter is a 400 before the export quota or the scan', async () => {
  const response = await exportRequest([{ field: 'marketCap', operator: 'gt', value: '1C' }]);
  assert.equal(response.status, 400);
  assert.equal(
    ((await response.json()) as { error: { message: string } }).error.message,
    'filters[0] has no active condition: value "1C" is not a number. Use digits with an optional K, M, B or T suffix, such as 2.5B.',
  );
  assert.deepEqual(state, { admissions: 0, scans: 0 });
});

test('a readable filter goes on to the export quota', async () => {
  // The mocked quota is unavailable, so the request stops there with a 503.
  const response = await exportRequest([{ field: 'marketCap', operator: 'gt', value: '1B' }]);
  assert.equal(response.status, 503);
  assert.deepEqual(state, { admissions: 1, scans: 0 });
});

test('an admitted export waits out a pending answer instead of spending another quota slot', async () => {
  engine.admit = true;
  engine.pending = 1;
  state.admissions = 0;
  state.scans = 0;
  try {
    const response = await exportRequest([{ field: 'marketCap', operator: 'gt', value: '1B' }]);
    assert.equal(response.status, 200);
    assert.deepEqual(state, { admissions: 1, scans: 2 });
  } finally {
    engine.admit = false;
    engine.pending = 0;
  }
});

import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

/**
 * `scan_market` rebuilds every filter from an allowlist before validating it, so a property that
 * is not on the list is dropped without an error. These tests drive the tool against a stub of the
 * scanner service and read the query it was sent. The resolve hooks are the ones
 * tests/mcp-backtester.test.mts uses for the app's `@/` alias and `server-only`.
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') return { shortCircuit: true, url: 'data:text/javascript,' };
    if (specifier.startsWith('@/')) {
      return {
        shortCircuit: true,
        url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
      };
    }
    if (
      /^\.{1,2}\//.test(specifier) &&
      !/\.[a-z]+$/i.test(specifier) &&
      /\.tsx?$/.test(context.parentURL ?? '')
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

interface ScanRequest {
  venue: string;
  query: { fieldFilters: Array<Record<string, unknown>> };
}

const scanRequests: ScanRequest[] = [];
const server = http.createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    scanRequests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as ScanRequest);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        rows: [
          {
            id: 'STOCK:NVDA',
            symbol: 'NVDA',
            name: 'NVIDIA Corporation',
            assetGroup: 'stocks',
            venue: 'stocks',
            market: 'NASDAQ',
            currency: 'USD',
            price: 120,
            change: 0,
            changePercent: 0,
            high: 121,
            low: 119,
            volume: 1,
            quoteVolume: 120,
            // Year VWAP 100 with a deviation of 5: the x2 upper band is 110, under the price.
            technicals: { 'VWAP@Y': 100, 'VWAP.sd@Y': 5, VWAPOK: 1 },
          },
        ],
        total: 1,
        warnings: [],
        coverage: { localSeries: { candidates: 1, evaluated: 1, complete: true } },
      }),
    );
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert.ok(address && typeof address === 'object');
const previousScannerUrl = process.env.SCANNER_URL;
process.env.SCANNER_URL = `http://127.0.0.1:${address.port}`;

const { MCP_TOOL_DEFINITIONS, callMcpTool } = await import('../lib/mcp/tools.ts');

after(async () => {
  if (previousScannerUrl === undefined) delete process.env.SCANNER_URL;
  else process.env.SCANNER_URL = previousScannerUrl;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

const YEAR_UPPER = {
  field: 'vwap',
  operator: 'lt',
  value: '',
  target: 'price',
  line: 'upper',
  timeframe: '1D',
  vwapOptions: { anchor: 'year', bandsMode: 'stdev', bandMultiplier: 2 },
};

test('scan_market passes VWAP settings through to the scanner and answers with them', async () => {
  scanRequests.length = 0;
  const result = (await callMcpTool('scan_market', {
    assetGroups: ['stocks'],
    filters: [YEAR_UPPER],
  })) as { total: number; rows: Array<{ symbol: string }> };
  assert.equal(scanRequests.length, 1);
  assert.equal(scanRequests[0]!.venue, 'stocks');
  assert.deepEqual(scanRequests[0]!.query.fieldFilters, [YEAR_UPPER]);
  // The app re-applies the query to the service rows, with the same settings.
  assert.deepEqual(
    result.rows.map((row) => row.symbol),
    ['NVDA'],
  );
});

test('scan_market drops a VWAP chip whose settings do not validate, rather than widening it', async () => {
  scanRequests.length = 0;
  await callMcpTool('scan_market', {
    assetGroups: ['stocks'],
    filters: [
      { ...YEAR_UPPER, vwapOptions: { anchor: 'year', bandsMode: 'stdev', bandMultiplier: -1 } },
      { ...YEAR_UPPER, vwapOptions: { anchor: 'dividends' } },
    ],
  });
  assert.deepEqual(scanRequests[0]!.query.fieldFilters, []);
});

test('the scan_market schema offers the VWAP settings and plots', () => {
  const tool = MCP_TOOL_DEFINITIONS.find((definition) => definition.name === 'scan_market');
  const schema = tool?.inputSchema as { properties: Record<string, unknown> } | undefined;
  const filters = schema?.properties.filters as {
    items: {
      properties: Record<
        string,
        { enum?: unknown[]; properties?: Record<string, { enum?: unknown[] }> }
      >;
    };
  };
  const properties = filters.items.properties;
  assert.deepEqual(properties.vwapOptions?.properties?.anchor?.enum, [
    'session',
    'week',
    'month',
    'quarter',
    'year',
    'decade',
    'century',
    'earnings',
  ]);
  assert.deepEqual(properties.vwapOptions?.properties?.bandsMode?.enum, ['stdev', 'percent']);
  assert.ok(properties.line?.enum?.includes('vwap'));
  assert.match(tool?.description ?? '', /vwapOptions/);
});

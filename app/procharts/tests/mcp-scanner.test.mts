import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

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
  query: { fieldFilters: Array<Record<string, unknown>>; indexIds?: string[] };
  strict?: boolean;
}

const scanRequests: ScanRequest[] = [];
const stockRow = {
  id: 'STOCK:NVDA',
  symbol: 'NVDA',
  name: 'NVIDIA Corporation',
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NASDAQ',
  currency: 'USD',
  price: 120,
  change: 1,
  changePercent: 1,
  high: 121,
  low: 119,
  volume: 100,
  quoteVolume: 12000,
  indexIds: ['SP:SPX'],
};
let responseRows: Array<Record<string, unknown>> = [stockRow];
let responseStatus = 200;
let responseCoverage:
  | { localSeries: { candidates: number; evaluated: number; complete: boolean } }
  | undefined = {
  localSeries: { candidates: 2, evaluated: 2, complete: true },
};
const server = http.createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    scanRequests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as ScanRequest);
    response.writeHead(responseStatus, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        rows: responseRows,
        total: responseRows.length,
        warnings: [],
        coverage: responseCoverage,
        ...(responseStatus === 200 ? {} : { error: 'Local-series coverage is incomplete.' }),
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

const { callMcpTool, MCP_TOOL_DEFINITIONS } = await import('../lib/mcp/tools.ts');
const { parseMcpScannerQuery } = await import('../lib/mcp/scanner-input.ts');
const scanner = await import('../lib/scanner.ts');

after(async () => {
  if (previousScannerUrl === undefined) delete process.env.SCANNER_URL;
  else process.env.SCANNER_URL = previousScannerUrl;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

test('capabilities derive supported fields and geometry defaults from shared metadata', async () => {
  scanRequests.length = 0;
  const result = (await callMcpTool('get_scanner_capabilities', {
    fields: ['sma', 'srVolumeSupportDistance', 'trendlineResistanceDistance', 'percentAboveLow'],
  })) as {
    fields: Array<Record<string, unknown>>;
    filterParameters: Record<string, { properties?: Record<string, { default: number }> }>;
    indexes: Array<{ id: string }>;
    examples: Record<string, unknown>[];
  };
  assert.deepEqual(
    result.fields.map(({ field }) => field),
    ['sma', 'srVolumeSupportDistance', 'trendlineResistanceDistance', 'percentAboveLow'],
  );
  assert.deepEqual(result.fields[0]!.lengths, scanner.SCANNER_INDICATOR_LENGTHS.sma);
  assert.deepEqual(result.fields[0]!.operators, scanner.scannerFilterOperatorsFor('sma'));
  assert.equal(result.filterParameters.trendlineOptions?.properties?.lookbackBars?.default, 750);
  assert.equal(result.filterParameters.volumeZoneOptions?.properties?.pivotBars?.default, 10);
  assert.ok(result.indexes.some(({ id }) => id === 'SP:SPX'));
  for (const example of result.examples) assert.doesNotThrow(() => parseMcpScannerQuery(example));
  assert.equal(scanRequests.length, 0);
});

test('sector capabilities list the shared vocabulary under its own key', async () => {
  const result = (await callMcpTool('get_scanner_capabilities', { fields: ['sector'] })) as {
    fields: Array<Record<string, unknown>>;
    filterParameters: Record<string, { items?: { enum?: string[] }; maxItems?: number }>;
  };
  const [sector] = result.fields;
  assert.deepEqual(sector!.sectors, scanner.SCANNER_SECTORS);
  // `values` on a field's capabilities means its allowed `value` strings; sector keeps free text.
  assert.equal('values' in sector!, false);
  assert.deepEqual(result.filterParameters.values?.items?.enum, scanner.SCANNER_SECTORS);
  assert.equal(result.filterParameters.values?.maxItems, scanner.SCANNER_SECTORS.length);
});

test('new scanner settings reach the service unchanged', async () => {
  const filters = [
    {
      field: 'trendlineResistanceDistance',
      operator: 'near',
      value: '2',
      timeframe: '1W',
      trendlineOptions: { pivotBars: 6, lookbackBars: 500, minLengthBars: 30, maxLengthBars: 100 },
    },
    {
      field: 'srVolumeSupportDistance',
      operator: 'between',
      value: '-2',
      valueTo: '2',
      minStrength: '7',
      volumeZoneOptions: { pivotBars: 20, mergePercent: 1.25 },
    },
    {
      field: 'sma',
      operator: 'gt',
      value: '',
      length: '50',
      timeframe: '1D',
      target: 'sma',
      targetLength: '200',
      targetTimeframe: '1W',
    },
    {
      field: 'proscriptSignal',
      operator: 'is',
      value: 'buy',
      timeframe: '1W',
      indicatorId: '12345678-1234-1234-1234-123456789abc',
      indicatorHash: '123456789abc',
      withinDays: '7',
    },
    { field: 'percentAboveLow', operator: 'lte', value: '3', length: '18M' },
    { field: 'sector', operator: 'is', value: '', values: [...scanner.SCANNER_SECTORS] },
    // Row sectors are title case; the list is matched ignoring case and forwarded as written.
    { field: 'sector', operator: 'is', value: '', values: ['Finance', 'technology Services'] },
  ];
  for (const filter of filters) {
    scanRequests.length = 0;
    await callMcpTool('scan_market', { assetGroups: ['stocks'], filters: [filter] });
    assert.equal(scanRequests.length, 1);
    assert.deepEqual(scanRequests[0]!.query.fieldFilters, [filter]);
  }
});

test('scan returns coverage, reusable applied query and pagination without private index memberships', async () => {
  responseRows = [stockRow, { ...stockRow, id: 'STOCK:AMD', symbol: 'AMD', quoteVolume: 10000 }];
  const first = (await callMcpTool('scan_market', {
    assetGroups: ['stocks'],
    indexIds: ['SP:SPX'],
    limit: 1,
  })) as {
    localSeries: unknown;
    nextOffset: number | null;
    appliedQuery: Record<string, unknown>;
    rows: Array<Record<string, unknown>>;
  };
  assert.deepEqual(first.localSeries, responseCoverage?.localSeries);
  assert.equal(first.nextOffset, 1);
  assert.deepEqual(first.appliedQuery.indexIds, ['SP:SPX']);
  assert.deepEqual(first.appliedQuery.filters, []);
  assert.equal(first.appliedQuery.limit, 1);
  assert.equal(first.rows[0]!.symbol, 'NVDA');
  assert.equal(first.rows[0]!.indexIds, undefined);
  const second = (await callMcpTool('scan_market', {
    ...first.appliedQuery,
    offset: first.nextOffset,
  })) as typeof first;
  assert.equal(second.rows[0]!.symbol, 'AMD');
  assert.equal(second.nextOffset, null);
  responseRows = [stockRow];
});

test('missing local coverage stays absent and a strict service failure stays an error', async () => {
  const coverage = responseCoverage;
  responseCoverage = undefined;
  const result = (await callMcpTool('scan_market', { assetGroups: ['stocks'] })) as Record<
    string,
    unknown
  >;
  assert.equal('localSeries' in result, false);
  responseStatus = 422;
  await assert.rejects(
    callMcpTool('scan_market', { assetGroups: ['stocks'] }),
    /coverage is incomplete/,
  );
  responseStatus = 200;
  responseCoverage = coverage;
});

test('listing type stays on screen: the tools neither describe it nor accept it', async () => {
  scanRequests.length = 0;
  assert.ok(scanner.SCANNER_FILTER_FIELDS.includes('listingType'), 'the screen has the field');
  const catalog = (await callMcpTool('get_scanner_capabilities', {})) as {
    fields: Array<{ field: string }>;
  };
  const offered = catalog.fields.map(({ field }) => field);
  assert.equal(offered.includes('listingType'), false);
  assert.equal(offered.length, scanner.SCANNER_FILTER_FIELDS.length - 1, 'and nothing else is hidden');
  assert.equal(JSON.stringify(MCP_TOOL_DEFINITIONS).includes('listingType'), false);
  await assert.rejects(
    () => callMcpTool('get_scanner_capabilities', { fields: ['listingType'] }),
    /supported scanner field names/,
  );
  const listingFilter = { field: 'listingType', operator: 'is', value: '', values: ['Dual-listed'] };
  assert.equal(scanner.isScannerFieldFilter(listingFilter), true, 'a valid screen filter');
  for (const filter of [listingFilter, { field: 'listingType', operator: 'is', value: 'Dual-listed' }]) {
    await assert.rejects(
      () => callMcpTool('scan_market', { assetGroups: ['stocks'], filters: [filter] }),
      /filters\[0\] is invalid/,
    );
  }
  // Country keeps its single value here; the screen's country list is not offered.
  await assert.rejects(
    () =>
      callMcpTool('scan_market', {
        assetGroups: ['stocks'],
        filters: [{ field: 'country', operator: 'is', value: '', values: ['Israel'] }],
      }),
    /filters\[0\]\.values is supported for the sector field only/,
  );
  assert.doesNotThrow(() =>
    parseMcpScannerQuery({
      assetGroups: ['stocks'],
      filters: [{ field: 'country', operator: 'is', value: 'Israel' }],
    }),
  );
  assert.equal(scanRequests.length, 0);
});

test('invalid conditions fail before fetching rather than broadening the scan', async () => {
  const invalidArgs: Array<Record<string, unknown>> = [
    { filters: [{ field: 'price', operator: 'gt', value: 'not a number' }] },
    { filters: [{ field: 'price', operator: 'outside', value: '1' }] },
    { filters: [{ field: 'price', operator: 'gt', value: '1', minStrenght: '7' }] },
    {
      filters: [
        {
          field: 'srVolumeSupportDistance',
          operator: 'lt',
          value: '3',
          volumeZoneOptions: { pivotBars: 0 },
        },
      ],
    },
    {
      filters: [
        { field: 'sma', operator: 'gt', value: '', target: 'price', targetTimeframe: '1W' },
      ],
    },
    {
      filters: [
        { field: 'sma', operator: 'gt', value: '1' },
        { field: 'sma', operator: 'lt', value: '3' },
      ],
    },
    { filters: [{ field: 'candlestickPattern', operator: 'is', value: '', patterns: [] }] },
    { filters: Array.from({ length: 21 }, () => ({ field: 'price', operator: 'gt', value: '1' })) },
    { assetGroups: ['stock'] },
    { assetGroups: [] },
    { assetGroups: ['stocks'], indexIds: ['no-index'] },
    { assetGroups: null },
    { indexIds: null },
    { sort: null },
    { indexIds: ['SP:SPX'] },
    { limit: 101 },
    { limit: 0 },
    { offset: 0.5 },
    { direction: 'sideways' },
    { sort: 'levelStrength:srVolumeSupportDistance:7' },
    { filters: 'price > 1' },
  ];
  scanRequests.length = 0;
  for (const args of invalidArgs) await assert.rejects(callMcpTool('scan_market', args));
  assert.equal(scanRequests.length, 0);
});

test('sector lists outside the checklist contract fail validation before fetching', async () => {
  // On stocks, a list that slipped past validation would reach the mocked service and count.
  const invalidFilters: Array<Record<string, unknown>> = [
    { field: 'sector', operator: 'is', value: '', values: [] },
    { field: 'sector', operator: 'is', value: '', values: ['Finance', 'finance'] },
    { field: 'sector', operator: 'is', value: '', values: 'Finance' },
    { field: 'sector', operator: 'isNot', value: '', values: ['Finance'] },
    { field: 'sector', operator: 'is', value: 'Finance', values: ['Utilities'] },
    { field: 'sector', operator: 'is', value: '', values: ['Finance'], timeframe: '1D' },
    { field: 'industry', operator: 'is', value: '', values: ['Finance'] },
    // Not a TradingView sector: it would match no row and read as "no stocks match".
    { field: 'sector', operator: 'is', value: '', values: ['Finance', 'Financials'] },
  ];
  scanRequests.length = 0;
  for (const filter of invalidFilters) {
    await assert.rejects(
      callMcpTool('scan_market', { assetGroups: ['stocks'], filters: [filter] }),
      /filters\[0\].*(is invalid|no active condition|must list sector names)/,
    );
  }
  assert.equal(scanRequests.length, 0);
});

test('unreadable values fail with the HTTP scanner messages before fetching', async () => {
  scanRequests.length = 0;
  for (const [filter, message] of [
    [
      { field: 'marketCap', operator: 'gt', value: '1C' },
      'filters[0] has no active condition: value "1C" is not a number.',
    ],
    [
      { field: 'marketCap', operator: 'between', value: '1B', valueTo: '1C' },
      'filters[0].valueTo is required for between and must be a valid bound.',
    ],
    // An unreadable percentage To would otherwise read as an open-ended band.
    [
      { field: 'sma', operator: 'abovePercent', value: '10', valueTo: '20C', target: 'price', length: '50' },
      'filters[0].valueTo "20C" is not a number.',
    ],
  ] as const) {
    await assert.rejects(
      callMcpTool('scan_market', { assetGroups: ['stocks'], filters: [filter] }),
      (error: unknown) => error instanceof Error && error.message.includes(message),
    );
  }
  assert.equal(scanRequests.length, 0);
});

test('custom geometry and strength sorts match both runtime and advertised schema', () => {
  const filters = [
    {
      field: 'trendlineResistanceDistance',
      operator: 'near',
      value: '2',
      trendlineOptions: { minTouches: 4 },
    },
    {
      field: 'srVolumeSupportDistance',
      operator: 'between',
      value: '-2',
      valueTo: '2',
      minStrength: '7',
    },
  ] as const;
  const tool = MCP_TOOL_DEFINITIONS.find(({ name }) => name === 'scan_market')!;
  const schema = tool.inputSchema as {
    properties: { sort: { anyOf: Array<{ pattern?: string }> } };
  };
  const pattern = new RegExp(schema.properties.sort.anyOf.find(({ pattern }) => pattern)!.pattern!);
  for (const filter of filters) {
    const sort =
      filter.field === 'srVolumeSupportDistance'
        ? scanner.scannerVolumeLevelStrengthSort(filter)
        : scanner.scannerLevelSort(filter);
    assert.match(sort, pattern);
    assert.equal(
      parseMcpScannerQuery({ assetGroups: ['stocks'], filters: [filter], sort }).sort,
      sort,
    );
  }
});

test('legacy all-timeframe Supertrend and documented Year VWAP remain valid', () => {
  const supertrend = parseMcpScannerQuery({
    filters: [
      { field: 'supertrend', operator: 'is', value: 'up', allTimeframes: true, timeframe: '1W' },
    ],
  });
  assert.equal(supertrend.fieldFilters?.[0]?.timeframe, undefined);
  assert.doesNotThrow(() =>
    parseMcpScannerQuery({
      assetGroups: ['stocks'],
      filters: [
        {
          field: 'vwap',
          operator: 'lt',
          value: '',
          line: 'upper',
          timeframe: '1D',
          target: 'price',
          vwapOptions: { anchor: 'year', bandsMode: 'stdev', bandMultiplier: 2 },
        },
      ],
    }),
  );
  const slope = parseMcpScannerQuery({
    assetGroups: ['stocks'],
    filters: [
      { field: 'sma', operator: 'gt', value: '', slopeOperator: 'gt', slopeLookback: '10' },
    ],
  });
  assert.equal(slope.fieldFilters?.length, 1);
  assert.doesNotThrow(() =>
    parseMcpScannerQuery({
      assetGroups: ['stocks'],
      filters: [
        { field: 'sma', operator: 'between', value: '', slopeOperator: 'gt', slopeLookback: '5' },
      ],
    }),
  );
});

test('Price range advertises its window, reaches the service unchanged and reports its band', async () => {
  const capabilities = (await callMcpTool('get_scanner_capabilities', {
    fields: ['priceRangePercent'],
  })) as { fields: Array<Record<string, unknown>> };
  const [range] = capabilities.fields;
  assert.deepEqual(range!.operators, ['gt', 'gte', 'lt', 'lte', 'eq', 'between']);
  assert.equal((range!.period as { parameter: string }).parameter, 'length');

  const filter = { field: 'priceRangePercent', operator: 'lte', value: '10', length: '30D' };
  const sort = scanner.scannerPriceRangeColumn('30D');
  const tool = MCP_TOOL_DEFINITIONS.find(({ name }) => name === 'scan_market')!;
  const schema = tool.inputSchema as {
    properties: { sort: { anyOf: Array<{ pattern?: string }> } };
  };
  const matchesSortSchema = (value: string) =>
    schema.properties.sort.anyOf.some(({ pattern }) => pattern && new RegExp(pattern).test(value));
  assert.equal(matchesSortSchema(sort), true);
  assert.equal(matchesSortSchema('priceRange|All'), true);
  assert.equal(matchesSortSchema('priceRange|30'), false);
  assert.equal(
    parseMcpScannerQuery({ assetGroups: ['stocks'], filters: [filter], sort }).sort,
    sort,
  );

  scanRequests.length = 0;
  responseRows = [{ ...stockRow, technicals: { 'High.30D': 126, 'Low.30D': 120 } }];
  const result = (await callMcpTool('scan_market', {
    assetGroups: ['stocks'],
    filters: [filter],
    sort,
  })) as { rows: Array<Record<string, unknown>> };
  assert.deepEqual(scanRequests[0]!.query.fieldFilters, [filter]);
  assert.equal(result.rows[0]!['priceRange|30D'], 5);
  responseRows = [stockRow];
});

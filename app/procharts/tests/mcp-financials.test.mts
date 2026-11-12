import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test, type TestContext } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

/**
 * `get_financials` against a mocked `/api/financials`. The tool's modules use the app's `@/` alias
 * and `server-only`, resolved here as `packages/mcp/build.mjs` resolves them.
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

const { callMcpTool, listMcpTools } = await import('../lib/mcp/tools.ts');
const { FINANCIALS_MAX_PERIODS, FINANCIALS_SECTIONS, getFinancials } = await import(
  '../lib/mcp/financials.ts'
);
const { createProChartingMcpServer } = await import('../lib/mcp/server.ts');
const { buildStatementTableModel } = await import(
  '../features/financials/lib/statement-view-model.ts'
);
const { buildStatisticsTabModel } = await import(
  '../features/financials/lib/statistics-view-model.ts'
);
const { buildOverviewModel } = await import('../features/financials/lib/overview-view-model.ts');
const { DIVIDEND_METRIC_ROWS, buildDividendsTabModel } = await import(
  '../features/financials/lib/dividends-view-model.ts'
);
const { isDividendNonPayer } = await import(
  '../features/financials/lib/overview/overview-tradingview.ts'
);
const { FIXTURE_NOW_MS, loadReadyFixture } = await import(
  './fixtures/financials/financials-fixtures.mts'
);
const { TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS, TRADINGVIEW_QUOTE_HISTORY_FIELDS } = await import(
  '../../../packages/scanner-core/src/financials/tradingview-quote-fields.ts'
);

type FinancialsReady = ReturnType<typeof loadReadyFixture>;
type Json = Record<string, unknown>;

const ORIGIN = 'https://app.test';
const TOKEN = 'test-access-token';
const configured = {
  PROCHARTING_API_URL: ORIGIN,
  PROCHARTING_ACCESS_TOKEN: TOKEN,
  PROCHARTING_MCP_TIMEOUT_MS: undefined,
};
const HOSTED_SCOPE = { durableBacktester: false, accountTools: false };

const withEnv = async <T,>(env: Record<string, string | undefined>, run: () => Promise<T>) => {
  const previous = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

interface RouteCall {
  url: string;
  headers: Headers;
}

/** Answers `/api/financials` with `replies` in order (the last one repeats) and records each call. */
const mockRoute = (
  context: TestContext,
  ...replies: (() => Response)[]
): { calls: RouteCall[]; count: () => number } => {
  const calls: RouteCall[] = [];
  const fetchMock = context.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers) });
      return (replies[calls.length - 1] ?? replies.at(-1))!();
    },
  );
  return { calls, count: () => fetchMock.mock.callCount() };
};

const json =
  (status: number, body: unknown, headers: Record<string, string> = {}) =>
  () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
    });

const withSections = (
  response: FinancialsReady,
  sections: Partial<FinancialsReady['sections']>,
): FinancialsReady => ({ ...response, sections: { ...response.sections, ...sections } });

const asRecord = (value: unknown): Json => {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Json;
};

const readData = (result: unknown) => {
  const answer = asRecord(result);
  assert.equal(answer.status, 'ready', JSON.stringify(answer).slice(0, 400));
  assert.equal(answer.source, 'sec');
  return asRecord(answer.data);
};

interface RowData {
  id: string;
  values: (number | null)[];
}

const statementRows = (data: Json): RowData[] => data.rows as RowData[];
const statisticsRows = (data: Json): RowData[] =>
  (data.groups as { rows: RowData[] }[]).flatMap((group) => group.rows);

/** The newest `count` period columns plus the trailing one, as the tool slices them. */
const keepNewest = <Value,>(values: readonly Value[], periodCount: number, count: number) => [
  ...values.slice(0, periodCount).slice(-count),
  ...values.slice(periodCount),
];

const OFFERED_SECTIONS = ['overview', 'statements', 'statistics', 'dividends'];

/** `omittedRows` as the tool lists the screen's TradingView rows. */
const asOmitted = (ids: readonly string[]) =>
  ids.map((id) => ({ id, reason: 'tradingview-source' }));

const STATISTICS_TRADINGVIEW_IDS = {
  current: ['free-float', 'number-of-employees', 'number-of-shareholders'],
  forward: [
    'price-to-sales-forward',
    'price-to-earnings-forward',
    'price-to-book-forward',
    'enterprise-value-to-ebitda-forward',
    'enterprise-value-to-ebit-forward',
    'enterprise-value-to-revenue-forward',
  ],
  // A multi-class issuer's weighted-share rows rest on TradingView's per-class figures.
  perClass: [
    'price-to-earnings',
    'price-to-sales',
    'price-to-cash-flow',
    'enterprise-value',
    'enterprise-value-to-ebitda',
    'revenue-per-share',
    'operating-cash-flow-per-share',
    'free-cash-flow-per-share',
    'ebit-per-share',
    'ebitda-per-share',
    'total-debt-per-share',
    'cash-per-share',
    'capex-per-share',
  ],
};

// ---------------------------------------------------------------------------------------------
// Listing and scope
// ---------------------------------------------------------------------------------------------

test('get_financials is listed only on stdio with both variables and a URL the token may go to', async () => {
  const isListed = (scope = {}) =>
    listMcpTools(scope).some((tool) => tool.name === 'get_financials');
  await withEnv(
    { PROCHARTING_API_URL: undefined, PROCHARTING_ACCESS_TOKEN: undefined },
    async () => {
      assert.equal(isListed(), false);
    },
  );
  await withEnv({ PROCHARTING_API_URL: ORIGIN, PROCHARTING_ACCESS_TOKEN: undefined }, async () => {
    assert.equal(isListed(), false);
  });
  await withEnv({ PROCHARTING_API_URL: undefined, PROCHARTING_ACCESS_TOKEN: TOKEN }, async () => {
    assert.equal(isListed(), false);
  });
  await withEnv(configured, async () => {
    assert.equal(isListed(), true);
    assert.equal(isListed(HOSTED_SCOPE), false);
  });
  await withEnv({ ...configured, PROCHARTING_API_URL: 'http://app.test' }, async () => {
    assert.equal(isListed(), false, 'plain HTTP to a non-loopback host would always refuse');
  });
  await withEnv({ ...configured, PROCHARTING_API_URL: 'http://127.0.0.1:3000/' }, async () => {
    assert.equal(isListed(), true);
  });
});

test('the hosted scope refuses get_financials before any request, even fully configured', async (context) => {
  await withEnv(configured, async () => {
    const route = mockRoute(context, json(200, loadReadyFixture('aapl')));
    await assert.rejects(
      callMcpTool('get_financials', { symbol: 'AAPL' }, HOSTED_SCOPE),
      /get_financials is not available over this server/,
    );
    assert.equal(route.count(), 0);
  });
});

test('an unconfigured stdio server explains which variables are missing', async (context) => {
  await withEnv(
    { PROCHARTING_API_URL: undefined, PROCHARTING_ACCESS_TOKEN: undefined },
    async () => {
      const route = mockRoute(context, json(200, loadReadyFixture('aapl')));
      for (const section of ['statements', 'holdings']) {
        await assert.rejects(
          getFinancials({ symbol: 'AAPL', section }),
          /PROCHARTING_API_URL[^]*PROCHARTING_ACCESS_TOKEN/,
          section,
        );
      }
      await assert.rejects(
        callMcpTool('get_financials', { symbol: 'AAPL' }),
        /PROCHARTING_API_URL[^]*PROCHARTING_ACCESS_TOKEN/,
      );
      assert.equal(route.count(), 0);
    },
  );
});

test('invalid arguments answer without a request', async (context) => {
  await withEnv(configured, async () => {
    const route = mockRoute(context, json(200, loadReadyFixture('aapl')));
    for (const [args, error] of [
      [{}, /symbol must be a US stock ticker/],
      [{ symbol: 'BINANCE:BTCUSDT' }, /symbol must be a US stock ticker/],
      [{ symbol: 'AAPL', section: 'ratios' }, /section must be one of/],
      [{ symbol: 'AAPL', statement: 'balance' }, /statement must be one of/],
      [{ symbol: 'AAPL', period: 'ttm' }, /period must be one of/],
      [{ symbol: 'AAPL', periods: 0 }, /periods must be an integer from 1 to 20/],
      [{ symbol: 'AAPL', periods: 2.5 }, /periods must be an integer/],
    ] as const) {
      await assert.rejects(callMcpTool('get_financials', args), error, JSON.stringify(args));
    }
    assert.equal(route.count(), 0);
  });
});

test('the TradingView sections answer source-not-offered, with the kind the route gives', async (context) => {
  await withEnv(configured, async () => {
    const TRADINGVIEW_SECTIONS = ['earnings', 'segments', 'holdings'];
    const route = mockRoute(context, json(200, loadReadyFixture('aapl')));
    for (const section of TRADINGVIEW_SECTIONS) {
      const result = asRecord(await callMcpTool('get_financials', { symbol: 'aapl', section }));
      assert.equal(result.status, 'unavailable');
      assert.equal(result.reason, 'source-not-offered', section);
      assert.equal(result.symbol, 'AAPL');
      assert.equal(result.source, 'tradingview', section);
      assert.equal(result.viewKind, 'company', section);
      assert.deepEqual(result.availableSections, OFFERED_SECTIONS);
      assert.match(String(result.message), new RegExp(`^The ${section} section shows `));
      assert.match(String(result.message), /TradingView licenses its data for display only/);
      assert.doesNotMatch(String(result.message), /not offered yet/);
      assert.ok(!('data' in result));
    }
    // The route is asked only for the kind.
    assert.equal(route.count(), TRADINGVIEW_SECTIONS.length);

    // A symbol the route has no financials for answers the route's reason, as the served sections.
    mockRoute(context, json(200, { status: 'unavailable', symbol: 'ZZZZ', reason: 'not-listed' }));
    const unlisted = asRecord(
      await callMcpTool('get_financials', { symbol: 'ZZZZ', section: 'holdings' }),
    );
    assert.deepEqual(
      {
        reason: unlisted.reason,
        source: unlisted.source,
        viewKind: unlisted.viewKind,
        availableSections: unlisted.availableSections,
        message: unlisted.message,
      },
      {
        reason: 'not-listed',
        source: null,
        viewKind: null,
        availableSections: [],
        message: 'ZZZZ is not a listed US stock in the symbol directory.',
      },
    );

    // Without an answer the section is still not offered: no wait, no error, no kind.
    mockRoute(
      context,
      json(202, { status: 'pending', symbol: 'AAPL', sections: {}, retryAfterMs: 5_000 }),
      json(503, { error: 'Financials are temporarily unavailable.' }, { 'retry-after': '45' }),
      json(401, { error: 'Your session expired. Log in again to see financials.' }),
    );
    for (const label of ['202', '503', '401']) {
      const result = asRecord(
        await callMcpTool('get_financials', { symbol: 'AAPL', section: 'holdings' }),
      );
      assert.equal(result.status, 'unavailable', label);
      assert.equal(result.reason, 'source-not-offered', label);
      assert.equal(result.source, 'tradingview', label);
      assert.equal(result.viewKind, null, label);
      assert.deepEqual(result.availableSections, OFFERED_SECTIONS, label);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 200: the SEC rule and equality with the screen
// ---------------------------------------------------------------------------------------------

test('200: statements equal the Statements tab, newest periods, with the request the route expects', async (context) => {
  await withEnv(configured, async () => {
    const aapl = loadReadyFixture('aapl');
    const route = mockRoute(context, json(200, aapl));
    const data = readData(await callMcpTool('get_financials', { symbol: 'STOCK:aapl' }));

    assert.equal(route.calls.length, 1);
    const [call] = route.calls;
    assert.equal(call.url, `${ORIGIN}/api/financials?symbol=STOCK%3AAAPL`);
    assert.equal(call.headers.get('authorization'), `Bearer ${TOKEN}`);
    assert.equal(call.headers.get('if-none-match'), null);

    const model = buildStatementTableModel({
      response: aapl,
      statement: 'income',
      period: 'annual',
      isDepositaryReceipt: false,
      template: 'banking',
    });
    const periodCount = model.columns.filter((column) => column.kind === 'period').length;
    assert.equal(data.statement, 'income');
    assert.equal(data.period, 'annual');
    assert.deepEqual(
      (data.columns as { id: string }[]).map((column) => column.id),
      keepNewest(model.columns, periodCount, 5).map((column) => column.id),
    );
    assert.equal((data.columns as unknown[]).length, 6, 'five years and TTM');
    const rows = statementRows(data);
    assert.equal(rows.length, model.rows.length);
    for (const row of rows) {
      const screen = model.rows.find((candidate) => candidate.id === row.id);
      assert.ok(screen, row.id);
      assert.deepEqual(
        row.values,
        keepNewest(screen.cells, periodCount, 5).map((cell) => cell.value),
        row.id,
      );
    }
    assert.deepEqual(data.omittedRows, [], 'a single-class filer has no TradingView rows');
    const revenue = asRecord(rows.find((row) => row.id === 'total-revenue'));
    assert.ok(Array.isArray(revenue.yoy));
    const lastColumn = asRecord((data.columns as unknown[]).at(-2));
    assert.match(String(lastColumn.periodEnd), /^\d{4}-\d{2}-\d{2}$/);
    assert.match(String(lastColumn.filingUrl), /^https:\/\/www\.sec\.gov\//);
  });
});

test('200: the balance sheet, quarters and periods select the table and columns', async (context) => {
  await withEnv(configured, async () => {
    const aapl = loadReadyFixture('aapl');
    mockRoute(context, json(200, aapl));
    const data = readData(
      await callMcpTool('get_financials', {
        symbol: 'AAPL',
        statement: 'balance-sheet',
        period: 'quarterly',
        periods: 3,
      }),
    );
    const model = buildStatementTableModel({
      response: aapl,
      statement: 'balance',
      period: 'quarterly',
      isDepositaryReceipt: false,
      template: 'banking',
    });
    assert.equal(data.statement, 'balance-sheet');
    assert.equal(data.period, 'quarterly');
    assert.deepEqual(
      (data.columns as { id: string }[]).map((column) => column.id),
      model.columns.slice(-3).map((column) => column.id),
      'three quarters and no TTM on the balance sheet',
    );
  });
});

test('200: BRK.B statements leave out the per-class EPS rows TradingView supplies', async (context) => {
  await withEnv(configured, async () => {
    const brk = loadReadyFixture('brk-b');
    mockRoute(context, json(200, brk));
    const result = await callMcpTool('get_financials', { symbol: 'BRK-B' });
    const data = readData(result);
    const ids = statementRows(data).map((row) => row.id);
    assert.ok(!ids.includes('earnings-per-share-basic'));
    assert.ok(!ids.includes('earnings-per-share-diluted'));
    assert.ok(ids.includes('total-revenue'));
    assert.ok(ids.includes('net-income'));
    const model = buildStatementTableModel({
      response: brk,
      statement: 'income',
      period: 'annual',
      isDepositaryReceipt: false,
      template: 'banking',
    });
    assert.deepEqual(
      ids,
      model.rows.filter((row) => row.badgeSource === null).map((row) => row.id),
    );
    // The left-out rows by id, never their values.
    assert.deepEqual(
      data.omittedRows,
      asOmitted(model.rows.filter((row) => row.badgeSource !== null).map((row) => row.id)),
    );
    assert.deepEqual(
      (data.omittedRows as { id: string }[]).map((row) => row.id),
      ['earnings-per-share-basic', 'earnings-per-share-diluted'],
    );
    assert.equal(asRecord(result).symbol, 'BRK.B');
  });
});

test('200: a statements answer has no row without a value, as the screen drops them', async (context) => {
  await withEnv(configured, async () => {
    for (const file of ['aapl', 'jpm', 'ko']) {
      const response = loadReadyFixture(file);
      mockRoute(context, json(200, response));
      for (const statement of ['income', 'balance-sheet', 'cash-flow'] as const) {
        const data = readData(
          await callMcpTool('get_financials', {
            symbol: response.symbol,
            statement,
            periods: FINANCIALS_MAX_PERIODS,
          }),
        );
        const periodCount = (data.columns as { id: string }[]).filter(
          (column) => column.id !== 'ttm',
        ).length;
        assert.ok(periodCount <= FINANCIALS_MAX_PERIODS, `${file} ${statement}: every year shown`);
        for (const row of statementRows(data)) {
          assert.ok(
            row.values.slice(0, periodCount).some((value) => value !== null),
            `${file} ${statement}: ${row.id}`,
          );
        }
      }
    }
  });
});

test('200: BRK.B statistics keep only SEC and lake rows, equal to the Statistics tab', async (context) => {
  await withEnv(configured, async () => {
    const brk = loadReadyFixture('brk-b');
    mockRoute(context, json(200, brk));
    const data = readData(
      await getFinancials({ symbol: 'BRK.B', section: 'statistics' }, FIXTURE_NOW_MS),
    );
    const rows = statisticsRows(data);
    const ids = new Set(rows.map((row) => row.id));
    for (const id of [
      ...STATISTICS_TRADINGVIEW_IDS.current,
      ...STATISTICS_TRADINGVIEW_IDS.forward,
      ...STATISTICS_TRADINGVIEW_IDS.perClass,
    ]) {
      assert.ok(!ids.has(id), `${id} is TradingView's`);
    }
    for (const id of ['return-on-assets', 'gross-margin', 'current-ratio', 'debt-to-equity']) {
      assert.ok(ids.has(id), id);
    }

    const model = buildStatisticsTabModel({
      response: brk,
      period: 'annual',
      isPolling: false,
      isDepositaryReceipt: false,
      nowMs: FIXTURE_NOW_MS,
    });
    assert.equal(model.kind, 'ready');
    const screenRows = model.table.groups.flatMap((group) => group.rows);
    const periodCount = model.table.columns.filter((column) => column.kind === 'period').length;
    assert.equal(rows.length, screenRows.filter((row) => row.badge === null).length);
    for (const row of rows) {
      const screen = screenRows.find((candidate) => candidate.id === row.id);
      assert.ok(screen && screen.badge === null, row.id);
      assert.deepEqual(
        row.values,
        keepNewest(screen.cells, periodCount, 5).map((cell) => cell.value),
        row.id,
      );
    }
    assert.deepEqual(data.price, {
      close: model.table.price?.close,
      date: model.table.price?.date,
    });
    const omitted = screenRows.filter((row) => row.badge !== null).map((row) => row.id);
    assert.deepEqual(data.omittedRows, asOmitted(omitted));
    assert.deepEqual(
      [...omitted].sort(),
      [
        ...STATISTICS_TRADINGVIEW_IDS.current,
        ...STATISTICS_TRADINGVIEW_IDS.forward,
        ...STATISTICS_TRADINGVIEW_IDS.perClass,
      ].sort(),
    );
  });
});

test('200: AAPL statistics leave out the TradingView Current values and forward rows', async (context) => {
  await withEnv(configured, async () => {
    mockRoute(context, json(200, loadReadyFixture('aapl')));
    const data = readData(
      await getFinancials({ symbol: 'AAPL', section: 'statistics' }, FIXTURE_NOW_MS),
    );
    const ids = new Set(statisticsRows(data).map((row) => row.id));
    for (const id of [
      ...STATISTICS_TRADINGVIEW_IDS.current,
      ...STATISTICS_TRADINGVIEW_IDS.forward,
    ]) {
      assert.ok(!ids.has(id), `${id} is TradingView's`);
    }
    // A single-class SEC filer's own share basis: computed here, not relayed.
    for (const id of ['total-common-shares-outstanding', 'price-to-earnings', 'enterprise-value']) {
      assert.ok(ids.has(id), id);
    }
    const columns = data.columns as { id: string; periodEnd: string | null }[];
    assert.equal(columns.at(-1)?.id, 'current');
    assert.equal(columns.at(-1)?.periodEnd, null);
  });
});

test('200: AAOI statistics list the TradingView rows the screen shows, by id only', async (context) => {
  await withEnv(configured, async () => {
    const aaoi = loadReadyFixture('aaoi');
    mockRoute(context, json(200, aaoi));
    const result = await getFinancials({ symbol: 'AAOI', section: 'statistics' }, FIXTURE_NOW_MS);
    const data = readData(result);
    const model = buildStatisticsTabModel({
      response: aaoi,
      period: 'annual',
      isPolling: false,
      isDepositaryReceipt: false,
      nowMs: FIXTURE_NOW_MS,
    });
    assert.equal(model.kind, 'ready');
    const omitted = model.table.groups
      .flatMap((group) => group.rows)
      .filter((row) => row.badge !== null)
      .map((row) => row.id);
    assert.deepEqual(data.omittedRows, asOmitted(omitted));
    // The quote document is ready in the fixture, so the six forward rows are on screen.
    assert.deepEqual(
      [...omitted].sort(),
      [...STATISTICS_TRADINGVIEW_IDS.current, ...STATISTICS_TRADINGVIEW_IDS.forward].sort(),
    );
    const ids = new Set(statisticsRows(data).map((row) => row.id));
    for (const id of omitted) assert.ok(!ids.has(id), id);
    // No value of a left-out row: TradingView's free float.
    const freeFloat = aaoi.tradingview?.scalars.float_shares_outstanding;
    assert.equal(typeof freeFloat, 'number');
    assert.ok(!JSON.stringify(result).includes(String(Math.trunc(freeFloat as number))));
  });
});

test("200: JPM's statements and statistics list the screen's TradingView rows, by id only", async (context) => {
  await withEnv(configured, async () => {
    const jpm = loadReadyFixture('jpm');
    for (const period of ['annual', 'quarterly'] as const) {
      for (const [statement, kind] of [
        ['income', 'income'],
        ['balance-sheet', 'balance'],
        ['cash-flow', 'cash-flow'],
      ] as const) {
        mockRoute(context, json(200, jpm));
        const data = readData(
          await callMcpTool('get_financials', { symbol: 'JPM', statement, period }),
        );
        // The screen draws a `banking` report_type with the banking template.
        const model = buildStatementTableModel({
          response: jpm,
          statement: kind,
          period,
          isDepositaryReceipt: false,
          template: 'banking',
        });
        const omitted = model.rows.filter((row) => row.badgeSource !== null).map((row) => row.id);
        assert.deepEqual(data.omittedRows, asOmitted(omitted), `${period} ${statement}`);
        // A single-class bank: the screen badges no statement row.
        assert.deepEqual(omitted, [], `${period} ${statement}`);
      }
      mockRoute(context, json(200, jpm));
      const data = readData(
        await getFinancials({ symbol: 'JPM', section: 'statistics', period }, FIXTURE_NOW_MS),
      );
      const model = buildStatisticsTabModel({
        response: jpm,
        period,
        isPolling: false,
        isDepositaryReceipt: false,
        nowMs: FIXTURE_NOW_MS,
      });
      assert.equal(model.kind, 'ready');
      const omitted = model.table.groups
        .flatMap((group) => group.rows)
        .filter((row) => row.badge !== null)
        .map((row) => row.id);
      assert.deepEqual(data.omittedRows, asOmitted(omitted), `${period} statistics`);
      // The quote document is ready in the fixture, so the six forward rows are on screen in both
      // modes; the three TradingView Current rows only in Annual.
      assert.deepEqual(
        [...omitted].sort(),
        [
          ...(period === 'annual' ? STATISTICS_TRADINGVIEW_IDS.current : []),
          ...STATISTICS_TRADINGVIEW_IDS.forward,
        ].sort(),
        period,
      );
      const ids = new Set(statisticsRows(data).map((row) => row.id));
      for (const id of omitted) assert.ok(!ids.has(id), id);
    }
  });
});

test('200: TSM, a depositary receipt with TradingView statements, relays nothing', async (context) => {
  await withEnv(configured, async () => {
    const tsm = loadReadyFixture('tsm');
    const route = mockRoute(context, json(200, tsm));
    const revenue = tsm.tradingview?.annual['total-revenue']?.at(-1);
    assert.equal(typeof revenue, 'number');
    for (const section of FINANCIALS_SECTIONS) {
      const result = asRecord(await callMcpTool('get_financials', { symbol: 'TSM', section }));
      assert.equal(result.status, 'unavailable', section);
      assert.equal(result.reason, 'source-not-offered', section);
      assert.equal(result.source, 'tradingview', section);
      assert.equal(result.viewKind, 'company', section);
      // No SEC statements: no section is served from SEC, whichever was asked.
      assert.deepEqual(result.availableSections, [], section);
      assert.ok(!('data' in result), section);
      assert.ok(!JSON.stringify(result).includes(String(Math.trunc(revenue as number))), section);
    }
    // Earnings, segments and holdings ask the route for the kind too.
    assert.equal(route.count(), FINANCIALS_SECTIONS.length);
  });
});

/**
 * TradingView fields the screen shows, each holding a value found nowhere else:
 * - G3a: the quote document's annual release time, layout (`report_type`), capital structure and
 *   history, and the scan document's five new scalars;
 * - the Statistics Current rows and the Ownership card: free float, employees and shareholders;
 * - Key facts: market cap, the latest dividend (indicated yield), basic and diluted EPS (TTM),
 *   and the profile's founding year, CEO, website and About;
 * - the forward rows: the quote's forward ratios, annual and quarterly, and the NTM estimates
 *   that re-price their Current.
 * TradingView's terms license display only, so `get_financials` must never relay any of them.
 */
const TRADINGVIEW_SENTINELS = {
  releasedAt: 1_234_567_890_123,
  template: 'sentinel-template',
  mode: 'sentinel-mode',
  capital: 987_654_321.125,
  history: 876_543_219.5,
  scalar: 765_432_198.25,
  scalarTime: 1_234_567_890_124,
  freeFloat: 654_321_987.5,
  employees: 543_219_876,
  shareholders: 432_198_765,
  basicEps: 321.9876543,
  dilutedEps: 219.8765432,
  ceo: 'Sentinel Chief Executive',
  website: 'https://sentinel-site.example/',
  about: 'Sentinel company description.',
  forwardRatio: 98.76543219,
  ntmAmount: 21_987_654_321.75,
  ntmPerShare: 8.765123456,
  marketCap: 109_876_543_210.5,
  dividendAmount: 0.4321987,
  founded: 1777,
} as const;

/** The texts an answer would carry if any sentinel leaked (numbers as JSON prints them). */
const TRADINGVIEW_SENTINEL_TEXTS = [
  String(TRADINGVIEW_SENTINELS.releasedAt),
  TRADINGVIEW_SENTINELS.template,
  TRADINGVIEW_SENTINELS.mode,
  '987654321',
  '876543219',
  '765432198',
  String(TRADINGVIEW_SENTINELS.scalarTime),
  '654321987',
  '543219876',
  '432198765',
  '321.987654',
  '219.876543',
  TRADINGVIEW_SENTINELS.ceo,
  'sentinel-site',
  TRADINGVIEW_SENTINELS.about,
  '98.765432',
  '21987654321',
  '8.765123',
  '10987654321',
  '0.432198',
];

const withTradingViewSentinels = (response: FinancialsReady): FinancialsReady => {
  const quote = structuredClone(response.quote!);
  quote.nextReport.annualExactReleasedAt = TRADINGVIEW_SENTINELS.releasedAt;
  // Names TradingView's enum has not, so no other field can hold them.
  quote.layout = {
    reportType: TRADINGVIEW_SENTINELS.template,
    viewMode: TRADINGVIEW_SENTINELS.mode,
  } as unknown as NonNullable<typeof quote.layout>;
  quote.capitalStructure = Object.fromEntries(
    TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS.map((field) => [
      field,
      TRADINGVIEW_SENTINELS.capital,
    ]),
  ) as NonNullable<typeof quote.capitalStructure>;
  const fill = (periods: readonly string[], value: number) => periods.map(() => value);
  const history = quote.history!;
  // Every name, not only the ones this company was sent: no fixture has the insurance series.
  for (const field of TRADINGVIEW_QUOTE_HISTORY_FIELDS) {
    history.annual[field] = fill(history.annualPeriods, TRADINGVIEW_SENTINELS.history);
    history.quarterly[field] = fill(history.quarterlyPeriods, TRADINGVIEW_SENTINELS.history);
  }
  quote.profile = {
    ...quote.profile!,
    ceo: TRADINGVIEW_SENTINELS.ceo,
    founded: TRADINGVIEW_SENTINELS.founded,
    website: TRADINGVIEW_SENTINELS.website,
    about: TRADINGVIEW_SENTINELS.about,
  };
  const { forward } = quote;
  for (const ratio of Object.keys(forward.annual) as (keyof typeof forward.annual)[]) {
    forward.annual[ratio] = fill(forward.annualPeriods, TRADINGVIEW_SENTINELS.forwardRatio);
  }
  for (const ratio of Object.keys(forward.quarterly) as (keyof typeof forward.quarterly)[]) {
    forward.quarterly[ratio] = fill(forward.quarterlyPeriods, TRADINGVIEW_SENTINELS.forwardRatio);
  }
  forward.ntm = {
    revenue: TRADINGVIEW_SENTINELS.ntmAmount,
    eps: TRADINGVIEW_SENTINELS.ntmPerShare,
    ebitda: TRADINGVIEW_SENTINELS.ntmAmount,
    ebit: TRADINGVIEW_SENTINELS.ntmAmount,
    'book-value-per-share': TRADINGVIEW_SENTINELS.ntmPerShare,
  };
  const tradingview = structuredClone(response.tradingview!);
  const { scalars } = tradingview;
  for (const column of ['ebitda_ttm', 'free_cash_flow_ttm', 'capital_expenditures_ttm', 'net_revenue_ttm']) {
    scalars[column] = TRADINGVIEW_SENTINELS.scalar;
  }
  scalars.dividend_payment_date_upcoming = TRADINGVIEW_SENTINELS.scalarTime;
  scalars.float_shares_outstanding = TRADINGVIEW_SENTINELS.freeFloat;
  scalars.number_of_employees = TRADINGVIEW_SENTINELS.employees;
  scalars.number_of_shareholders = TRADINGVIEW_SENTINELS.shareholders;
  scalars.earnings_per_share_basic_ttm = TRADINGVIEW_SENTINELS.basicEps;
  scalars.earnings_per_share_diluted_ttm = TRADINGVIEW_SENTINELS.dilutedEps;
  scalars.market_cap_basic = TRADINGVIEW_SENTINELS.marketCap;
  // Four payments a year at the planted amount, so the screen infers a frequency and a yield.
  scalars.dividend_amount_recent = TRADINGVIEW_SENTINELS.dividendAmount;
  scalars.dividends_yield = ((4 * TRADINGVIEW_SENTINELS.dividendAmount) / scalars.close!) * 100;
  return { ...response, quote, tradingview };
};

/**
 * The control that keeps the leak check honest: the screen reads every planted field. A planted
 * value that made a document invalid would drop it from the screen and from the check alike.
 */
const assertScreenShowsSentinels = (
  planted: FinancialsReady,
  clean: FinancialsReady,
  label: string,
): void => {
  const statistics = buildStatisticsTabModel({
    response: planted,
    period: 'annual',
    isPolling: false,
    isDepositaryReceipt: false,
    nowMs: FIXTURE_NOW_MS,
  });
  assert.equal(statistics.kind, 'ready', label);
  const cellsOf = (id: string) =>
    statistics.table.groups
      .flatMap((group) => group.rows)
      .find((row) => row.id === id)
      ?.cells.map((cell) => cell.value) ?? [];
  for (const [id, value] of [
    ['free-float', TRADINGVIEW_SENTINELS.freeFloat],
    ['number-of-employees', TRADINGVIEW_SENTINELS.employees],
    ['number-of-shareholders', TRADINGVIEW_SENTINELS.shareholders],
    ['price-to-sales-forward', TRADINGVIEW_SENTINELS.forwardRatio],
  ] as const) {
    assert.ok(cellsOf(id).includes(value), `${label}: the screen shows ${id}`);
  }
  // Current re-prices at the close over the NTM estimate.
  const close = statistics.table.price?.close;
  assert.equal(typeof close, 'number', label);
  assert.equal(
    cellsOf('price-to-earnings-forward').at(-1),
    close! / TRADINGVIEW_SENTINELS.ntmPerShare,
    `${label}: the screen re-prices P/E forward on the NTM EPS`,
  );

  const overviewOf = (response: FinancialsReady) =>
    buildOverviewModel({
      response,
      isPolling: false,
      displaySymbol: response.symbol,
      nowMs: FIXTURE_NOW_MS,
    });
  const overview = overviewOf(planted);
  assert.equal(overview.profile.status, 'ready', label);
  if (overview.profile.status === 'ready') {
    const { founded, ceo, website, about } = overview.profile.model;
    assert.equal(founded, String(TRADINGVIEW_SENTINELS.founded), label);
    assert.equal(ceo, TRADINGVIEW_SENTINELS.ceo, label);
    assert.equal(website?.host, 'sentinel-site.example', label);
    assert.equal(about, TRADINGVIEW_SENTINELS.about, label);
  }
  const cleanKeyFacts = overviewOf(clean).keyFacts;
  assert.equal(overview.keyFacts.status, 'ready', label);
  assert.equal(cleanKeyFacts.status, 'ready', label);
  if (overview.keyFacts.status === 'ready' && cleanKeyFacts.status === 'ready') {
    const facts = new Map(overview.keyFacts.model.facts.map((fact) => [fact.id, fact.text]));
    assert.equal(facts.get('basic-eps-ttm'), '321.99', label);
    assert.match(facts.get('employees') ?? '', /^543\.2\d?\s?M$/, label);
    // Every Key fact moves with the planted fields: market cap, indicated yield and P/E (TTM)
    // are figures computed from them, which no text search would find.
    for (const fact of cleanKeyFacts.model.facts) {
      assert.notEqual(facts.get(fact.id), fact.text, `${label}: the screen's ${fact.id}`);
      assert.notEqual(facts.get(fact.id), '—', `${label}: the screen's ${fact.id}`);
    }
  }
};

test('no TradingView field the screen shows reaches get_financials, in any section or period', async (context) => {
  await withEnv(configured, async () => {
    for (const file of ['aaoi', 'aapl', 'ko', 'jpm', 'brk-b', 'mnst']) {
      const clean = loadReadyFixture(file);
      const response = withTradingViewSentinels(clean);
      assertScreenShowsSentinels(response, clean, file);
      const { capitalStructure, history } = response.quote!;
      assert.deepEqual(
        Object.keys(capitalStructure!).sort(),
        [...TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS].sort(),
      );
      for (const series of [history!.annual, history!.quarterly]) {
        assert.deepEqual(Object.keys(series).sort(), [...TRADINGVIEW_QUOTE_HISTORY_FIELDS].sort());
      }
      assert.ok(history!.annualPeriods.length > 0 && history!.quarterlyPeriods.length > 0);
      mockRoute(context, json(200, response));
      const requests = [
        ...['income', 'balance-sheet', 'cash-flow'].flatMap((statement) =>
          ['annual', 'quarterly'].map((period) => ({ section: 'statements', statement, period })),
        ),
        { section: 'statistics', period: 'annual' },
        { section: 'statistics', period: 'quarterly' },
        { section: 'overview', period: 'annual' },
        { section: 'overview', period: 'quarterly' },
        { section: 'dividends', periods: FINANCIALS_MAX_PERIODS },
      ];
      for (const request of requests) {
        mockRoute(context, json(200, clean));
        const cleanResult = await getFinancials(
          { symbol: response.symbol, ...request },
          FIXTURE_NOW_MS,
        );
        mockRoute(context, json(200, response));
        const result = await getFinancials(
          { symbol: response.symbol, ...request },
          FIXTURE_NOW_MS,
        );
        const label = `${file} ${JSON.stringify(request)}`;
        // The SEC answer is served, so the check reads a real table. Only AAPL and KO have an SEC
        // dividend table: JPM tags none, and AAOI, BRK.B and MNST pay none.
        const hasTable = request.section !== 'dividends' || file === 'aapl' || file === 'ko';
        assert.equal(asRecord(result).status, hasTable ? 'ready' : 'unavailable', label);
        const text = JSON.stringify(result);
        for (const sentinel of TRADINGVIEW_SENTINEL_TEXTS) {
          assert.ok(!text.includes(sentinel), `${label}: ${sentinel}`);
        }
        // A split factor ("2-for-1") is TradingView's share count over SEC's: never sent.
        assert.ok(!text.includes('-for-'), `${label}: a split factor`);
        // Nothing computed from them either: the answer is the one without the planted values.
        assert.deepEqual(result, cleanResult, label);
        // The quote stayed valid, so the screen's forward rows are still listed, by id only.
        if (request.section === 'statistics') {
          const omitted = (asRecord(asRecord(result).data).omittedRows as { id: string }[]).map(
            ({ id }) => id,
          );
          for (const id of STATISTICS_TRADINGVIEW_IDS.forward) {
            assert.ok(omitted.includes(id), label);
          }
        }
      }
    }
    // A fund's issuer listing and logo ids: the fund answers source-not-offered before reading any.
    const spy = loadReadyFixture('spy');
    const fund = structuredClone(spy.fund!);
    fund.info.issuerStockSymbol = 'NYSE:SENTINEL';
    fund.info.issuerLogoId = 'sentinel-logo';
    fund.holdings.logoIds = fund.holdings.rows.map(() => 'sentinel-logo');
    mockRoute(context, json(200, { ...spy, fund }));
    for (const section of FINANCIALS_SECTIONS) {
      const text = JSON.stringify(await callMcpTool('get_financials', { symbol: 'SPY', section }));
      assert.ok(text.includes('source-not-offered'), section);
      assert.ok(!text.includes('SENTINEL') && !text.includes('sentinel-logo'), section);
    }
  });
});

test("200: JPM's statements are its SEC banking rows, whatever TradingView's report_type says", async (context) => {
  await withEnv(configured, async () => {
    const jpm = loadReadyFixture('jpm');
    const withReportType = (reportType: string | null): FinancialsReady => {
      const quote = structuredClone(jpm.quote!);
      quote.layout = { ...quote.layout!, reportType } as typeof quote.layout;
      return { ...jpm, quote };
    };
    const responses: [string, FinancialsReady][] = [
      ['banking', jpm],
      ...['industrial', 'other', null].map((reportType): [string, FinancialsReady] => [
        String(reportType),
        withReportType(reportType),
      ]),
      ['quote pending', { ...jpm, sections: { ...jpm.sections, quote: 'pending' } }],
    ];
    for (const statement of ['income', 'balance-sheet', 'cash-flow'] as const) {
      const answers: unknown[] = [];
      for (const [label, response] of responses) {
        mockRoute(context, json(200, response));
        const data = readData(await callMcpTool('get_financials', { symbol: 'JPM', statement }));
        answers.push(data.rows);
        assert.ok(
          statementRows(data).every((row) => row.id.startsWith('bank-')),
          `${statement}, ${label}`,
        );
      }
      for (const answer of answers.slice(1)) assert.deepEqual(answer, answers[0], statement);
    }
    mockRoute(context, json(200, jpm));
    const income = readData(await callMcpTool('get_financials', { symbol: 'JPM' }));
    const rows = statementRows(income);
    assert.deepEqual(
      rows.slice(0, 2).map((row) => asRecord(row).label),
      ['Net revenue', 'Net interest income'],
    );
    // FY2024 and FY2025: TradingView 92.58 B and 95.44 B.
    assert.deepEqual(
      rows.find((row) => row.id === 'bank-net-interest-income')?.values.slice(0, 2),
      [92_583_000_000, 95_443_000_000],
    );
    assert.deepEqual(
      rows.filter((row) => 'yoy' in row).map((row) => row.id),
      ['bank-net-revenue', 'bank-net-income'],
    );
    // SEC-derived, as TradingView shows them: the participating securities' −344 M and −268 M
    // out of Net income (58.13 B and 56.78 B).
    assert.deepEqual(
      rows.find((row) => row.id === 'bank-after-tax-other-income')?.values.slice(0, 2),
      [-344_000_000, -268_000_000],
    );
    assert.deepEqual(
      rows.find((row) => row.id === 'bank-net-income')?.values.slice(0, 2),
      [58_127_000_000, 56_780_000_000],
    );
    mockRoute(context, json(200, jpm));
    const cashFlow = statementRows(
      readData(await callMcpTool('get_financials', { symbol: 'JPM', statement: 'cash-flow' })),
    );
    assert.deepEqual(
      cashFlow.find((row) => row.id === 'bank-debt-issuance-retirement')?.values.slice(0, 2),
      [102_580_000_000, 166_996_000_000],
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 200: the Overview's SEC cards and the Dividends FY table
// ---------------------------------------------------------------------------------------------

interface CardAnswer {
  id: string;
  title: string;
  status: 'ready' | 'unavailable';
  kind?: 'chart' | 'waterfall' | 'position';
  period?: string;
  reason?: string;
  message?: string;
  columns?: { id: string; label: string; periodEnd: string | null }[];
  column?: { id: string; label: string; periodEnd: string | null };
  series?: { id: string; label: string; valueKind: string; values: (number | null)[] }[];
  steps?: { id: string; label: string; kind: string; value: number | null }[];
  categories?: { id: string; label: string }[];
}

const OVERVIEW_CARD_IDS = [
  'valuation-ratios',
  'performance',
  'revenue-conversion',
  'dividend-history',
  'debt-coverage',
  'financial-position',
];

const readCards = (data: Json): CardAnswer[] => data.cards as CardAnswer[];

/** A screen chart series as the tool sends it: no colour, mark or axis. */
const toSeries = (
  series: readonly {
    id: string;
    legendLabel: string;
    valueKind: string;
    values: (number | null)[];
  }[],
) =>
  series.map(({ id, legendLabel, valueKind, values }) => ({
    id,
    label: legendLabel,
    valueKind,
    values,
  }));

/** The screen's split line as the answer says it: the factor is TradingView's share count. */
const withoutSplitFactor = (line: string) => line.replace(/a \d+-for-\d+ split/, 'a stock split');

/**
 * One answered card against the screen's card from the Overview tab's own model: the same state,
 * line (a split line without its factor), columns and values, in the mode the card's toggle shows.
 */
const assertCardMatchesScreen = (answer: CardAnswer, screen: unknown, label: string) => {
  const card = screen as
    | { status: 'unavailable'; reason: string; message: string }
    | { status: 'ready'; model: Record<string, unknown> };
  if (card.status === 'unavailable') {
    assert.deepEqual(
      { status: answer.status, reason: answer.reason, message: answer.message },
      { status: 'unavailable', reason: card.reason, message: withoutSplitFactor(card.message) },
      label,
    );
    return;
  }
  assert.equal(card.status, 'ready', label);
  assert.equal(answer.status, 'ready', label);
  // Dividend history has one annual model; the period cards one per mode.
  const model = (
    answer.id === 'dividend-history' ? card.model : card.model[answer.period!]
  ) as Record<string, never>;
  assert.ok(model, `${label}: the screen has the answered mode`);
  if (answer.kind === 'chart') {
    assert.deepEqual(
      answer.columns!.map(({ id, label: text }) => ({ id, label: text })),
      model.columns,
      label,
    );
    assert.deepEqual(answer.series, toSeries(model.series), label);
  } else if (answer.kind === 'waterfall') {
    assert.equal(answer.column!.label, model.periodLabel, label);
    assert.deepEqual(
      answer.steps,
      (model.steps as { id: string; label: string; kind: string; value: number | null }[]).map(
        ({ id, label: text, kind, value }) => ({ id, label: text, kind, value }),
      ),
      label,
    );
  } else {
    const chart = model.chart as Record<string, never>;
    assert.equal(answer.column!.label, model.periodLabel, label);
    assert.deepEqual(answer.categories, chart.columns, label);
    assert.deepEqual(answer.series, toSeries(chart.series), label);
  }
};

test('200: overview answers the SEC cards equal to the Overview tab, and no TradingView card', async (context) => {
  await withEnv(configured, async () => {
    for (const file of ['aaoi', 'aapl', 'ko', 'jpm', 'brk-b', 'mnst']) {
      const response = loadReadyFixture(file);
      const screen = buildOverviewModel({
        response,
        isPolling: false,
        isDepositaryReceipt: false,
        displaySymbol: response.symbol,
        nowMs: FIXTURE_NOW_MS,
      });
      // TradingView's payer decision gates the screen's Dividend history; the answer's comes from
      // SEC's dividend rows (`no-dividends` where the screen shows its "No dividends" card).
      const screenDividends = screen.dividends.status === 'ready' ? screen.dividends.model : null;
      const screenHistory = screenDividends?.kind === 'payer' ? screenDividends.history : null;
      const screenCards: Record<string, unknown> = {
        'valuation-ratios': screen.valuationRatios,
        performance: screen.performance,
        'revenue-conversion': screen.revenueConversion,
        'dividend-history': screenHistory,
        'debt-coverage': screen.debtCoverage,
        'financial-position': screen.financialPosition,
      };
      for (const period of ['annual', 'quarterly'] as const) {
        mockRoute(context, json(200, response));
        const result = await getFinancials(
          { symbol: response.symbol, section: 'overview', period },
          FIXTURE_NOW_MS,
        );
        const data = readData(result);
        const cards = readCards(data);
        assert.equal(data.period, period, file);
        assert.deepEqual(
          cards.map((card) => card.id),
          OVERVIEW_CARD_IDS,
          `${file}: the six SEC cards in screen order, no TradingView card`,
        );
        for (const card of cards) {
          const screenCard = screenCards[card.id];
          if (screenCard === null) continue;
          assertCardMatchesScreen(card, screenCard, `${file} ${period} ${card.id}`);
        }
        const history = cards.find((card) => card.id === 'dividend-history');
        assert.equal(history?.period ?? 'annual', 'annual');
        assert.equal(
          history?.reason === 'no-dividends',
          screenDividends?.kind === 'non-payer',
          `${file}: the payer decision`,
        );
        const text = JSON.stringify(result);
        for (const key of ['keyFacts', 'ownership', 'capitalStructure', 'valuationSummary']) {
          assert.ok(!text.includes(key), `${file}: ${key}`);
        }
        assert.equal(asRecord(result).asOf !== null, true, file);
      }
    }
  });
});

test('200: overview card states for an industrial filer, a bank and a multi-class issuer', async (context) => {
  await withEnv(configured, async () => {
    const statesOf = async (file: string) => {
      const response = loadReadyFixture(file);
      mockRoute(context, json(200, response));
      const data = readData(
        await getFinancials({ symbol: response.symbol, section: 'overview' }, FIXTURE_NOW_MS),
      );
      return Object.fromEntries(
        readCards(data).map((card) => [card.id, card.status === 'ready' ? card.kind : card.reason]),
      );
    };
    assert.deepEqual(await statesOf('aapl'), {
      'valuation-ratios': 'chart',
      performance: 'chart',
      'revenue-conversion': 'waterfall',
      'dividend-history': 'chart',
      'debt-coverage': 'chart',
      'financial-position': 'position',
    });
    // A non-payer: no dividend paid or declared in SEC's rows (the screen's "No dividends" card).
    assert.equal((await statesOf('aaoi'))['dividend-history'], 'no-dividends');
    assert.equal((await statesOf('mnst'))['dividend-history'], 'no-dividends');
    // JPM pays (cash flow) but tags no dividends per share, as its screen card says.
    // JPM's SEC rows have no cost lines, current/non-current split, debt or free cash flow.
    assert.deepEqual(await statesOf('jpm'), {
      'valuation-ratios': 'chart',
      performance: 'chart',
      'revenue-conversion': 'not-reported',
      'dividend-history': 'not-reported',
      'debt-coverage': 'not-reported',
      'financial-position': 'not-reported',
    });
    const brk = await statesOf('brk-b');
    assert.equal(brk['valuation-ratios'], 'per-class');
    // A non-payer before a per-class line, as the screen's payer decision comes first.
    assert.equal(brk['dividend-history'], 'no-dividends');
    assert.equal(brk.performance, 'chart');

    mockRoute(context, json(200, loadReadyFixture('aapl')));
    const aapl = readCards(
      readData(await getFinancials({ symbol: 'AAPL', section: 'overview' }, FIXTURE_NOW_MS)),
    );
    const performance = aapl.find((card) => card.id === 'performance')!;
    assert.deepEqual(performance.columns?.at(-1), {
      id: 'FY2025',
      label: '2025',
      periodEnd: '2025-09-27',
    });
    // FY2025 from the 10-K: revenue 416.16 B, net income 112.01 B.
    assert.deepEqual(
      performance.series?.slice(0, 2).map((series) => series.values.at(-1)),
      [416_161_000_000, 112_010_000_000],
    );
    assert.equal(performance.series?.[2]?.valueKind, 'percent');
  });
});

test('200: dividends answers the FY table of the Dividends tab, newest fiscal years', async (context) => {
  await withEnv(configured, async () => {
    // NVDA's years end in late January: the tab labels them in TradingView's numbering.
    for (const file of ['aapl', 'ko', 'nvda']) {
      const response = loadReadyFixture(file);
      const tab = buildDividendsTabModel({
        response,
        isPolling: false,
        isDepositaryReceipt: false,
        displaySymbol: response.symbol,
        nowMs: FIXTURE_NOW_MS,
      });
      assert.equal(tab.kind, 'payer', file);
      assert.ok(tab.kind === 'payer' && tab.history.status === 'ready', file);
      const { columns: tabColumns, series, table } = tab.history;
      for (const [args, count] of [
        [{}, 5],
        [{ periods: 3 }, 3],
        [{ periods: FINANCIALS_MAX_PERIODS, period: 'quarterly' }, tabColumns.length],
      ] as const) {
        mockRoute(context, json(200, response));
        const data = readData(
          await getFinancials(
            { symbol: response.symbol, section: 'dividends', ...args },
            FIXTURE_NOW_MS,
          ),
        );
        const label = `${file} ${JSON.stringify(args)}`;
        assert.equal(data.period, 'annual', label);
        const columns = data.columns as { id: string; label: string; periodEnd: string }[];
        assert.deepEqual(
          columns.map(({ id, label: text }) => ({ id, label: text })),
          tabColumns.slice(-count),
          label,
        );
        assert.ok(
          columns.every((column) => /^\d{4}-\d{2}-\d{2}$/.test(column.periodEnd)),
          label,
        );
        const rows = data.rows as { id: string; label: string; values: (number | null)[] }[];
        assert.deepEqual(
          rows.map(({ id, label: text }) => ({ id, label: text })),
          DIVIDEND_METRIC_ROWS.map(({ id, label: text }) => ({ id, label: text })),
          label,
        );
        // The charted rows equal the tab's series; every row prints as the tab's table cell.
        for (const [index, row] of rows.entries()) {
          if (index < series.length) {
            assert.deepEqual(row.values, series[index]!.values.slice(-count), `${label} ${row.id}`);
          }
          assert.deepEqual(
            row.values.map((value) => (value === null ? '—' : value.toFixed(2))),
            table.rows[index]!.cells.slice(-count).map((cell) => cell.text),
            `${label} ${row.id}`,
          );
        }
      }
    }
    // KO's payout ratio (FY) is TradingView's, measured live on 2026-11-07: 74.62, 80.23, 74.52,
    // 78.83, 67.13 for 2021-2025.
    mockRoute(context, json(200, loadReadyFixture('ko')));
    const ko = readData(
      await getFinancials({ symbol: 'KO', section: 'dividends' }, FIXTURE_NOW_MS),
    );
    const payout = (ko.rows as { id: string; values: number[] }[]).find(
      (row) => row.id === 'payout-ratio',
    );
    assert.deepEqual(
      payout?.values.map((value) => Number(value.toFixed(2))),
      [74.62, 80.23, 74.52, 78.83, 67.13],
    );
    // The label is the screen's and the id SEC's: NVDA's FY2026 reads "2025".
    mockRoute(context, json(200, loadReadyFixture('nvda')));
    const nvda = readData(
      await getFinancials({ symbol: 'NVDA', section: 'dividends' }, FIXTURE_NOW_MS),
    );
    assert.deepEqual(
      (nvda.columns as { id: string; label: string }[]).at(-1),
      { id: 'FY2026', label: '2025', periodEnd: '2026-01-25' },
    );
  });
});

test('200: dividends: a non-payer answers no-dividends over its SEC years, an untagged payer the screen line', async (context) => {
  await withEnv(configured, async () => {
    const dividendsOf = async (response: FinancialsReady) => {
      mockRoute(context, json(200, response));
      return asRecord(
        await getFinancials({ symbol: response.symbol, section: 'dividends' }, FIXTURE_NOW_MS),
      );
    };
    const tabOf = (response: FinancialsReady) =>
      buildDividendsTabModel({
        response,
        isPolling: false,
        isDepositaryReceipt: false,
        displaySymbol: response.symbol,
        nowMs: FIXTURE_NOW_MS,
      });
    // The screen prints TradingView's sentence over its ~20 years ("AAOI paid no dividends in
    // fiscal years 2013 to 2025 and has not announced one."); the answer names SEC's years only.
    for (const [file, years] of [
      ['aaoi', '2014 to 2025'],
      ['brk-b', '2024 to 2025'],
      ['mnst', '2019 to 2025'],
    ] as const) {
      const response = loadReadyFixture(file);
      assert.equal(tabOf(response).kind, 'non-payer', file);
      const result = await dividendsOf(response);
      assert.equal(result.status, 'unavailable', file);
      assert.equal(result.reason, 'no-dividends', file);
      assert.equal(result.source, null, file);
      assert.equal(result.viewKind, 'company', file);
      assert.equal(
        result.message,
        `${response.symbol}'s SEC statements show no dividends paid or declared in fiscal years ` +
          `${years}.`,
      );
      assert.deepEqual(result.availableSections, OFFERED_SECTIONS, file);
    }

    // JPM pays and tags no dividends per share: the screen's Dividends tab prints this line too.
    const jpm = loadReadyFixture('jpm');
    const tab = tabOf(jpm);
    assert.ok(tab.kind === 'payer' && tab.history.status === 'unavailable');
    assert.equal(
      tab.history.message,
      "Dividends per share aren't tagged in this company's SEC statements.",
    );
    const result = await dividendsOf(jpm);
    assert.equal(result.reason, 'no-data');
    assert.equal(result.message, `JPM: ${tab.history.message}`);
  });
});

test("200: a non-payer is told from SEC's dividend rows, as TradingView's history tells it on screen", async (context) => {
  await withEnv(configured, async () => {
    const nonPayers: string[] = [];
    // Every fixture with both SEC statements and TradingView's document.
    for (const file of [
      'aaoi',
      'aaoi-revision-1',
      'aaoi-quote-revision-1',
      'aapl',
      'brk-b',
      'googl',
      'jpm',
      'ko',
      'mnst',
      'nvda',
    ]) {
      const response = loadReadyFixture(file);
      const isNonPayer = isDividendNonPayer(response.tradingview!);
      mockRoute(context, json(200, response));
      const dividends = asRecord(
        await getFinancials({ symbol: response.symbol, section: 'dividends' }, FIXTURE_NOW_MS),
      );
      mockRoute(context, json(200, response));
      const card = readCards(
        readData(
          await getFinancials({ symbol: response.symbol, section: 'overview' }, FIXTURE_NOW_MS),
        ),
      ).find((candidate) => candidate.id === 'dividend-history')!;
      assert.equal(dividends.reason === 'no-dividends', isNonPayer, file);
      assert.equal(card.reason === 'no-dividends', isNonPayer, file);
      if (isNonPayer) {
        nonPayers.push(file);
        assert.deepEqual(
          { status: card.status, title: card.title, message: card.message },
          { status: 'unavailable', title: 'Dividend history', message: dividends.message },
          file,
        );
      }
    }
    // GOOGL and JPM tag no dividends per share; their cash flow shows them paying.
    assert.deepEqual(nonPayers, [
      'aaoi',
      'aaoi-revision-1',
      'aaoi-quote-revision-1',
      'brk-b',
      'mnst',
    ]);
  });
});

/**
 * Whether `answer` sends only what `without` sends: every value the same, or null where a guard
 * withheld it. A card or section withheld whole (`split-window`) and the guards' `notes` are their
 * own output, pinned in the split-window and SEC-lag tests.
 */
const assertOnlyWithholds = (answer: unknown, without: unknown, path: string): void => {
  if (answer === null) return;
  if (Array.isArray(answer)) {
    assert.ok(Array.isArray(without) && without.length === answer.length, path);
    answer.forEach((item, index) => assertOnlyWithholds(item, without[index], `${path}[${index}]`));
    return;
  }
  if (typeof answer !== 'object') {
    assert.equal(answer, without, path);
    return;
  }
  const record = answer as Json;
  if (record.reason === 'split-window') return;
  const keys = Object.keys(record).filter((key) => key !== 'notes');
  const withoutRecord = asRecord(without);
  assert.deepEqual(
    keys,
    Object.keys(withoutRecord).filter((key) => key !== 'notes'),
    path,
  );
  for (const key of keys) assertOnlyWithholds(record[key], withoutRecord[key], `${path}.${key}`);
};

test('200: TradingView only withholds: without its documents every value sent is the same', async (context) => {
  await withEnv(configured, async () => {
    // MNST is in its split window and KO's SEC quarter lags TradingView's: their guards read the
    // scan document. BRK.B and GOOGL are multi-class: their per-class basis is TradingView's.
    const guarded = new Set(['ko', 'mnst']);
    for (const file of ['aaoi', 'aapl', 'ko', 'jpm', 'brk-b', 'mnst', 'googl', 'nvda']) {
      const response = loadReadyFixture(file);
      const withoutScan: FinancialsReady = {
        ...withSections(response, { tradingview: 'unavailable' }),
        tradingview: null,
      };
      const withoutQuote: FinancialsReady = {
        ...withSections(response, { quote: 'unavailable' }),
        quote: null,
      };
      const answerTo = async (body: FinancialsReady, request: Json): Promise<Json> => {
        mockRoute(context, json(200, body));
        const result = asRecord(
          await getFinancials({ symbol: response.symbol, ...request }, FIXTURE_NOW_MS),
        );
        const { status, reason, message } = result;
        return result.status === 'ready' ? asRecord(result.data) : { status, reason, message };
      };
      for (const request of [
        { section: 'overview', period: 'annual' },
        { section: 'overview', period: 'quarterly' },
        { section: 'statistics', period: 'annual', periods: FINANCIALS_MAX_PERIODS },
        { section: 'statistics', period: 'quarterly', periods: FINANCIALS_MAX_PERIODS },
        { section: 'dividends', periods: FINANCIALS_MAX_PERIODS },
      ]) {
        const label = `${file} ${JSON.stringify(request)}`;
        const answer = await answerTo(response, request);
        const without = await answerTo(withoutScan, request);
        // The per-class basis, the forward rows' terms, free float, employees and shareholders
        // reach only rows and cards left out; the year shift only joins them.
        assertOnlyWithholds(answer, without, label);
        if (!guarded.has(file)) assert.deepEqual(answer, without, label);
        // The quote decides only whether the screen shows the forward rows: ids in omittedRows.
        const { omittedRows: _omitted, ...values } = answer;
        const { omittedRows: _alsoOmitted, ...valuesWithoutQuote } = await answerTo(
          withoutQuote,
          request,
        );
        assert.deepEqual(valuesWithoutQuote, values, label);
      }
    }
  });
});

test("200: MNST in its split window answers the screen's blanks, and its line without the factor", async (context) => {
  await withEnv(configured, async () => {
    const mnst = loadReadyFixture('mnst');
    const answerTo = async (request: Json) => {
      mockRoute(context, json(200, mnst));
      return asRecord(await getFinancials({ symbol: 'MNST', ...request }, FIXTURE_NOW_MS));
    };
    const results: Json[] = [];
    for (const period of ['annual', 'quarterly'] as const) {
      // The screen: TradingView's count over SEC's cover count is 2-for-1.
      const screen = buildStatisticsTabModel({
        response: mnst,
        period,
        isPolling: false,
        isDepositaryReceipt: false,
        nowMs: FIXTURE_NOW_MS,
      });
      assert.ok(screen.kind === 'ready');
      assert.deepEqual(screen.table.guardNotes, [
        "SEC filings through Q2 '26 predate a 2-for-1 split. Share-based figures show — until " +
          'the next filing.',
      ]);
      const result = await answerTo({
        section: 'statistics',
        period,
        periods: FINANCIALS_MAX_PERIODS,
      });
      results.push(result);
      const data = readData(result);
      assert.deepEqual(data.notes, [
        "SEC filings through Q2 '26 predate a stock split. Share-based figures are withheld " +
          'until the next filing.',
      ]);
      // Every cell is the screen's, the split window's blanks included.
      const screenRows = screen.table.groups
        .flatMap((group) => group.rows)
        .filter((row) => row.badge === null);
      const periodCount = screen.table.columns.filter((column) => column.kind === 'period').length;
      assert.deepEqual(
        statisticsRows(data).map(({ id, values }) => ({ id, values })),
        screenRows.map((row) => ({
          id: row.id,
          values: keepNewest(row.cells, periodCount, FINANCIALS_MAX_PERIODS).map(
            (cell) => cell.value,
          ),
        })),
        period,
      );
      if (period === 'annual') {
        const blank = statisticsRows(data).filter((row) =>
          row.values.every((value) => value === null),
        );
        assert.equal(blank.length, 19);
        for (const id of ['price-to-sales', 'price-to-earnings', 'book-value-per-share']) {
          assert.ok(
            blank.some((row) => row.id === id),
            id,
          );
        }
      }
    }

    // Valuation ratios says so, as on screen; MNST pays no dividend, so Dividend history and the
    // dividends section say that first, as the screen's "No dividends" card and tab do.
    const overview = await answerTo({ section: 'overview' });
    results.push(overview);
    const cards = readCards(readData(overview));
    assert.deepEqual(
      cards.find((card) => card.id === 'valuation-ratios'),
      {
        id: 'valuation-ratios',
        title: 'Valuation ratios',
        status: 'unavailable',
        reason: 'split-window',
        message:
          "SEC filings through Q2 '26 predate a stock split. Ratios return with the next filing.",
      },
    );
    assert.equal(cards.find((card) => card.id === 'dividend-history')?.reason, 'no-dividends');
    const dividends = await answerTo({ section: 'dividends' });
    results.push(dividends);
    assert.equal(dividends.reason, 'no-dividends');

    const shares = mnst.tradingview?.scalars.total_shares_outstanding_fundamental;
    assert.equal(typeof shares, 'number');
    for (const result of results) {
      const text = JSON.stringify(result);
      assert.ok(!text.includes('-for-'), text.slice(0, 200));
      assert.ok(!text.includes(String(shares)));
    }
  });
});

test("200: KO's statistics carry the screen's SEC-lag note", async (context) => {
  await withEnv(configured, async () => {
    const koResponse = loadReadyFixture('ko');
    const koScreen = buildStatisticsTabModel({
      response: koResponse,
      period: 'annual',
      isPolling: false,
      isDepositaryReceipt: false,
      nowMs: FIXTURE_NOW_MS,
    });
    assert.ok(koScreen.kind === 'ready');
    mockRoute(context, json(200, koResponse));
    const ko = readData(
      await getFinancials({ symbol: 'KO', section: 'statistics' }, FIXTURE_NOW_MS),
    );
    // TradingView's quarter (2026-06-30) is 88 days past SEC's: the note names SEC's, no value of
    // TradingView's.
    assert.deepEqual(ko.notes, ["Current uses Q1 '26, the latest quarter in SEC filings."]);
    assert.deepEqual(ko.notes, koScreen.table.guardNotes);
    // The period Current is computed from, from SEC: the one the note names.
    assert.deepEqual(ko.currentPeriod, { id: '2026-Q1', label: "Q1 '26", periodEnd: '2026-04-03' });

    // A filer whose guards do not fire has no notes.
    mockRoute(context, json(200, loadReadyFixture('aapl')));
    const aapl = readData(
      await getFinancials({ symbol: 'AAPL', section: 'statistics' }, FIXTURE_NOW_MS),
    );
    assert.deepEqual(aapl.notes, []);

    // The label is the one the note would name (`readLatestSecPeriod`), in TradingView's
    // numbering, and the id SEC's: NVDA's 2027-Q2 reads "Q2 '26".
    mockRoute(context, json(200, loadReadyFixture('nvda')));
    const nvda = readData(
      await getFinancials({ symbol: 'NVDA', section: 'statistics' }, FIXTURE_NOW_MS),
    );
    assert.deepEqual(nvda.currentPeriod, {
      id: '2027-Q2',
      label: "Q2 '26",
      periodEnd: '2026-07-26',
    });
  });
});

/**
 * A payer as if it split 2-for-1 after its latest 10-Q: TradingView's count is twice SEC's latest
 * cover count, and TradingView has no EPS for that quarter, so the window stays open
 * (`detectSplitWindow`).
 */
const inSplitWindow = (response: FinancialsReady): FinancialsReady => {
  const split = structuredClone(response);
  const { statements, tradingview } = split;
  assert.ok(statements && tradingview);
  const latestCover = statements.sharesOutstanding.reduce((latest, entry) =>
    entry.end > latest.end ? entry : latest,
  );
  tradingview.scalars.total_shares_outstanding_fundamental = latestCover.value * 2;
  tradingview.quarterly['eps-diluted'] = tradingview.quarterly['eps-diluted']?.map(() => null);
  return split;
};

test('200: a payer in a split window: Dividend history and the dividends table withheld as on screen', async (context) => {
  await withEnv(configured, async () => {
    const aapl = inSplitWindow(loadReadyFixture('aapl'));
    // The screen prints the split line in place of the Dividends tab's history and on both cards.
    const tab = buildDividendsTabModel({
      response: aapl,
      isPolling: false,
      isDepositaryReceipt: false,
      displaySymbol: 'AAPL',
      nowMs: FIXTURE_NOW_MS,
    });
    assert.ok(tab.kind === 'payer' && tab.history.status === 'unavailable');
    assert.equal(
      tab.history.message,
      "SEC filings through Q3 '26 predate a 2-for-1 split. Dividend history returns with the " +
        'next filing.',
    );
    const screen = buildOverviewModel({
      response: aapl,
      isPolling: false,
      isDepositaryReceipt: false,
      displaySymbol: 'AAPL',
      nowMs: FIXTURE_NOW_MS,
    });
    assert.ok(screen.dividends.status === 'ready' && screen.dividends.model.kind === 'payer');
    const answerTo = async (request: Json) => {
      mockRoute(context, json(200, aapl));
      return asRecord(await getFinancials({ symbol: 'AAPL', ...request }, FIXTURE_NOW_MS));
    };

    const dividends = await answerTo({ section: 'dividends' });
    assert.deepEqual(
      { status: dividends.status, reason: dividends.reason, message: dividends.message },
      {
        status: 'unavailable',
        reason: 'split-window',
        message:
          "AAPL: SEC filings through Q3 '26 predate a stock split. Dividend history returns with " +
          'the next filing.',
      },
    );
    assert.equal(dividends.message, `AAPL: ${withoutSplitFactor(tab.history.message)}`);

    const overview = await answerTo({ section: 'overview' });
    const cards = readCards(readData(overview));
    assertCardMatchesScreen(
      cards.find((card) => card.id === 'valuation-ratios')!,
      screen.valuationRatios,
      'valuation-ratios',
    );
    assertCardMatchesScreen(
      cards.find((card) => card.id === 'dividend-history')!,
      screen.dividends.model.history,
      'dividend-history',
    );
    assert.deepEqual(
      cards.map((card) => (card.status === 'ready' ? card.kind : card.reason)),
      ['split-window', 'chart', 'waterfall', 'split-window', 'chart', 'position'],
    );

    const statistics = await answerTo({ section: 'statistics' });
    assert.deepEqual(readData(statistics).notes, [
      "SEC filings through Q3 '26 predate a stock split. Share-based figures are withheld until " +
        'the next filing.',
    ]);
    for (const result of [dividends, overview, statistics]) {
      assert.ok(!JSON.stringify(result).includes('-for-'));
    }
  });
});

test('200: a successor filer with SEC quarters only gets SEC statistics but no statements', async (context) => {
  await withEnv(configured, async () => {
    // A holding company outside the predecessor map: TradingView carries the statements, SEC has
    // its first quarters. (XOM was this case until its predecessor's history joined it.)
    const filer: FinancialsReady = { ...loadReadyFixture('aapl'), statementSource: 'tradingview' };
    mockRoute(context, json(200, filer));
    const statements = asRecord(await callMcpTool('get_financials', { symbol: 'AAPL' }));
    assert.equal(statements.reason, 'source-not-offered');
    assert.deepEqual(statements.availableSections, ['overview', 'statistics', 'dividends']);
    for (const section of ['overview', 'statistics', 'dividends']) {
      const answer = asRecord(await callMcpTool('get_financials', { symbol: 'AAPL', section }));
      assert.equal(answer.status, 'ready', section);
      assert.equal(answer.source, 'sec', section);
    }
  });
});

test('200: a filer with no fiscal year yet answers its quarters', async (context) => {
  await withEnv(configured, async () => {
    const aapl = loadReadyFixture('aapl');
    const statements = aapl.statements!;
    const quartersOnly: FinancialsReady = {
      ...aapl,
      statements: {
        ...statements,
        periods: { ...statements.periods, annual: [] },
        statements: {
          income: statements.statements.income.map((row) => ({ ...row, annual: [] })),
          balance: statements.statements.balance.map((row) => ({ ...row, annual: [] })),
          'cash-flow': statements.statements['cash-flow'].map((row) => ({ ...row, annual: [] })),
        },
      },
    };
    mockRoute(context, json(200, quartersOnly));
    const data = readData(
      await callMcpTool('get_financials', { symbol: 'AAPL', period: 'annual' }),
    );
    assert.equal(data.period, 'quarterly');
    assert.deepEqual(data.availablePeriods, ['quarterly']);
    assert.equal((data.columns as unknown[]).length, 9, 'eight quarters and TTM');
  });
});

test('200: a fund answers source-not-offered, and the route unavailable reasons pass through', async (context) => {
  await withEnv(configured, async () => {
    for (const file of ['spy', 'vxx']) {
      const response = loadReadyFixture(file);
      mockRoute(context, json(200, response));
      // Every section, holdings included: the fund's Profile is TradingView data.
      for (const section of FINANCIALS_SECTIONS) {
        const fund = asRecord(
          await callMcpTool('get_financials', { symbol: response.symbol, section }),
        );
        const label = `${file} ${section}`;
        assert.equal(fund.status, 'unavailable', label);
        assert.equal(fund.reason, 'source-not-offered', label);
        assert.equal(fund.source, 'tradingview', label);
        assert.equal(fund.viewKind, 'fund', label);
        assert.deepEqual(fund.availableSections, [], label);
        assert.match(String(fund.message), /Profile \(overview, holdings\) is TradingView data/);
        assert.doesNotMatch(String(fund.message), /not offered yet/);
        assert.ok(!('data' in fund), label);
      }
    }
    mockRoute(context, json(200, { status: 'unavailable', symbol: 'ZZZZ', reason: 'not-listed' }));
    const missing = asRecord(await callMcpTool('get_financials', { symbol: 'ZZZZ' }));
    assert.equal(missing.status, 'unavailable');
    assert.equal(missing.reason, 'not-listed');
    assert.equal(missing.source, null);
  });
});

// ---------------------------------------------------------------------------------------------
// Pending, stale and 304
// ---------------------------------------------------------------------------------------------

test('202: pending is a normal result with the longer of Retry-After and retryAfterMs', async (context) => {
  await withEnv(configured, async () => {
    const sections = { statements: 'pending', tradingview: 'pending' };
    mockRoute(
      context,
      json(
        202,
        { status: 'pending', symbol: 'AAOI', sections, retryAfterMs: 7_300 },
        {
          'retry-after': '3',
        },
      ),
    );
    const result = asRecord(await callMcpTool('get_financials', { symbol: 'AAOI' }));
    assert.equal(result.status, 'pending');
    assert.equal(result.source, null);
    assert.equal(result.retryAfterSeconds, 8);
    assert.deepEqual(result.sections, sections);
    assert.match(String(result.nextStep), /Call get_financials again[^]*in 8 seconds/);
  });
});

test('200: a section still being fetched answers pending; TradingView alone does not hold statistics', async (context) => {
  await withEnv(configured, async () => {
    const aapl = loadReadyFixture('aapl');
    mockRoute(
      context,
      json(200, withSections(aapl, { statements: 'pending' })),
      json(200, withSections(aapl, { prices: 'pending' })),
      json(200, withSections(aapl, { tradingview: 'pending' })),
    );
    const statements = asRecord(await callMcpTool('get_financials', { symbol: 'AAPL' }));
    assert.equal(statements.status, 'pending');
    assert.equal(statements.retryAfterSeconds, 5);
    const pricesPending = asRecord(
      await callMcpTool('get_financials', { symbol: 'AAPL', section: 'statistics' }),
    );
    assert.equal(pricesPending.status, 'pending');
    const tradingViewPending = asRecord(
      await getFinancials({ symbol: 'AAPL', section: 'statistics' }, FIXTURE_NOW_MS),
    );
    assert.equal(tradingViewPending.status, 'ready');
  });
});

test('200: the Overview and Dividends answers wait for statements and prices, not TradingView', async (context) => {
  await withEnv(configured, async () => {
    const aapl = loadReadyFixture('aapl');
    for (const section of ['overview', 'dividends']) {
      for (const [sections, status] of [
        [{ statements: 'pending' }, 'pending'],
        [{ prices: 'pending' }, 'pending'],
        [{ tradingview: 'pending', quote: 'pending' }, 'ready'],
      ] as const) {
        mockRoute(context, json(200, withSections(aapl, sections)));
        const result = asRecord(await getFinancials({ symbol: 'AAPL', section }, FIXTURE_NOW_MS));
        assert.equal(result.status, status, `${section} ${JSON.stringify(sections)}`);
      }
    }
  });
});

test('200: without SEC statements, overview, statistics and dividends wait for the source to be chosen', async (context) => {
  await withEnv(configured, async () => {
    const tsm = loadReadyFixture('tsm');
    // TSM before TradingView answers: no SEC statements and no source chosen yet.
    const choosing: FinancialsReady = {
      ...withSections(tsm, { tradingview: 'pending' }),
      statementSource: null,
      tradingview: null,
    };
    const noSource: FinancialsReady = {
      ...withSections(tsm, { tradingview: 'unavailable' }),
      statementSource: null,
      tradingview: null,
    };
    for (const section of ['overview', 'statistics', 'dividends']) {
      for (const [response, status, reason] of [
        [choosing, 'pending', undefined],
        [tsm, 'unavailable', 'source-not-offered'],
        [noSource, 'unavailable', 'no-data'],
      ] as const) {
        mockRoute(context, json(200, response));
        const result = asRecord(await getFinancials({ symbol: 'TSM', section }, FIXTURE_NOW_MS));
        assert.equal(result.status, status, `${section} ${response.sections.tradingview}`);
        assert.equal(result.reason, reason, `${section} ${response.sections.tradingview}`);
      }
    }
  });
});

test('stale: the stored copy is served as ready, marked stale, and never waits', async (context) => {
  await withEnv(configured, async () => {
    const aapl = loadReadyFixture('aapl');
    mockRoute(
      context,
      json(200, aapl, { 'x-financials-stale': '1' }),
      json(200, withSections(aapl, { prices: 'pending' }), { 'x-financials-stale': '1' }),
      json(
        200,
        {
          ...withSections(aapl, { statements: 'pending' }),
          statementSource: null,
          statements: null,
        },
        {
          'x-financials-stale': '1',
        },
      ),
    );
    const statements = asRecord(await callMcpTool('get_financials', { symbol: 'AAPL' }));
    assert.equal(statements.status, 'ready');
    assert.equal(statements.stale, true);
    const statistics = asRecord(
      await callMcpTool('get_financials', { symbol: 'AAPL', section: 'statistics' }),
    );
    assert.equal(statistics.status, 'ready');
    assert.equal(statistics.stale, true);
    await assert.rejects(
      callMcpTool('get_financials', { symbol: 'AAPL' }),
      /financials service is unavailable and no statements are stored for AAPL yet\. Retry in 30 seconds/,
    );
  });
});

test('304: the ETag of the last 200 is sent back and the kept body answers', async (context) => {
  await withEnv(configured, async () => {
    const etag = '"sha256-knc"';
    const route = mockRoute(
      context,
      json(200, loadReadyFixture('ko'), { etag }),
      () => new Response(null, { status: 304, headers: { etag } }),
    );
    const first = readData(await callMcpTool('get_financials', { symbol: 'KO' }));
    const second = readData(await callMcpTool('get_financials', { symbol: 'KO' }));
    assert.equal(route.calls[1].headers.get('if-none-match'), etag);
    assert.deepEqual(second, first);
  });
});

test('304 without a kept body is an error, not an empty answer', async (context) => {
  await withEnv(configured, async () => {
    mockRoute(context, () => new Response(null, { status: 304 }));
    await assert.rejects(
      callMcpTool('get_financials', { symbol: 'MNST' }),
      /answered 304 to a request without an ETag/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

test('401, 429, 502 and 503 are errors that carry their recovery step', async (context) => {
  await withEnv(configured, async () => {
    mockRoute(
      context,
      json(401, { error: 'Your session expired. Log in again to see financials.' }),
      json(
        429,
        { error: 'Too many symbols are still loading. Wait a minute and try again.' },
        {
          'retry-after': '60',
        },
      ),
      json(503, { error: 'Financials are temporarily unavailable.' }, { 'retry-after': '45' }),
      json(502, { error: 'The financials service returned an unexpected payload.' }),
    );
    await assert.rejects(
      callMcpTool('get_financials', { symbol: 'AAPL' }),
      /refused PROCHARTING_ACCESS_TOKEN[^]*update PROCHARTING_ACCESS_TOKEN/,
    );
    await assert.rejects(
      callMcpTool('get_financials', { symbol: 'AAPL' }),
      /^Error: Too many symbols are still loading\. Wait a minute and try again\. Retry in 60 seconds\.$/,
    );
    await assert.rejects(
      callMcpTool('get_financials', { symbol: 'AAPL' }),
      /Financials are temporarily unavailable\. Retry in 45 seconds\./,
    );
    await assert.rejects(
      callMcpTool('get_financials', { symbol: 'AAPL' }),
      /unexpected payload\. Retry in 30 seconds\./,
    );
  });
});

test('the token is never sent to a plain-HTTP host that is not loopback', async (context) => {
  await withEnv({ ...configured, PROCHARTING_API_URL: 'http://app.test' }, async () => {
    const route = mockRoute(context, json(200, loadReadyFixture('aapl')));
    for (const section of ['statements', 'holdings']) {
      await assert.rejects(
        getFinancials({ symbol: 'AAPL', section }),
        /Refusing to send PROCHARTING_ACCESS_TOKEN over non-loopback HTTP/,
        section,
      );
    }
    assert.equal(route.count(), 0);
  });
});

// ---------------------------------------------------------------------------------------------
// Protocol
// ---------------------------------------------------------------------------------------------

for (const scope of [{}, HOSTED_SCOPE]) {
  const surface = scope === HOSTED_SCOPE ? 'anonymous HTTP' : 'stdio';

  test(`${surface} protocol: get_financials listing, call and compact JSON`, async (context) => {
    await withEnv(configured, async () => {
      const route = mockRoute(context, json(200, loadReadyFixture('aapl')));
      const client = new Client({ name: 'financials-protocol-test', version: '1.0.0' });
      const server = createProChartingMcpServer(scope);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      context.after(async () => {
        await client.close();
        await server.close();
      });
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const { tools } = await client.listTools();
      const tool = tools.find((candidate) => candidate.name === 'get_financials');
      const result = await client.callTool({
        name: 'get_financials',
        arguments: { symbol: 'AAPL' },
      });
      assert.ok(Array.isArray(result.content));
      const [content] = result.content as { type: string; text: string }[];

      if (surface === 'stdio') {
        assert.ok(tool);
        assert.equal(tool.annotations?.readOnlyHint, true);
        assert.deepEqual(tool.inputSchema.required, ['symbol']);
        assert.notEqual(result.isError, true, content.text);
        assert.ok(!content.text.includes('\n'), 'compact JSON');
        assert.equal(JSON.parse(content.text).status, 'ready');
        assert.equal(route.count(), 1);
      } else {
        assert.equal(tool, undefined);
        assert.equal(result.isError, true);
        assert.match(content.text, /not available over this server/);
        assert.equal(route.count(), 0);
      }
    });
  });
}

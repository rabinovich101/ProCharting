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
      await assert.rejects(
        callMcpTool('get_financials', { symbol: 'AAPL' }),
        /PROCHARTING_API_URL[^]*PROCHARTING_ACCESS_TOKEN/,
      );
      assert.equal(route.count(), 0);
    },
  );
});

test('invalid arguments and the TradingView sections answer without a request', async (context) => {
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
    for (const section of ['earnings', 'segments', 'holdings']) {
      const result = asRecord(await callMcpTool('get_financials', { symbol: 'aapl', section }));
      assert.equal(result.status, 'unavailable');
      assert.equal(result.reason, 'source-not-offered', section);
      assert.equal(result.symbol, 'AAPL');
      assert.equal(result.source, 'tradingview', section);
      assert.deepEqual(result.availableSections, OFFERED_SECTIONS);
      assert.match(String(result.message), /TradingView licenses its data for display only/);
      assert.doesNotMatch(String(result.message), /not offered yet/);
      assert.ok(!('data' in result));
    }
    assert.equal(route.count(), 0);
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
      assert.deepEqual(
        result.availableSections,
        OFFERED_SECTIONS.includes(section) ? [] : OFFERED_SECTIONS,
        section,
      );
      assert.ok(!('data' in result), section);
      assert.ok(!JSON.stringify(result).includes(String(Math.trunc(revenue as number))), section);
    }
    // Earnings, segments and holdings answer before any request.
    assert.equal(route.count(), OFFERED_SECTIONS.length);
  });
});

/**
 * Every TradingView field G3a added, each holding a value found nowhere else: the quote
 * document's annual release time, layout, capital structure and history, and the scan document's
 * five new scalars. TradingView's terms license display only, so `get_financials` must never
 * relay any of them.
 */
const G3A_SENTINELS = {
  releasedAt: 1_234_567_890_123,
  template: 'sentinel-template',
  mode: 'sentinel-mode',
  capital: 987_654_321.125,
  history: 876_543_219.5,
  scalar: 765_432_198.25,
  scalarTime: 1_234_567_890_124,
} as const;

const withG3aSentinels = (response: FinancialsReady): FinancialsReady => {
  const quote = structuredClone(response.quote!);
  quote.nextReport.annualExactReleasedAt = G3A_SENTINELS.releasedAt;
  // Names TradingView's enum has not, so no other field can hold them.
  quote.layout = {
    reportType: G3A_SENTINELS.template,
    viewMode: G3A_SENTINELS.mode,
  } as unknown as NonNullable<typeof quote.layout>;
  quote.capitalStructure = Object.fromEntries(
    TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS.map((field) => [field, G3A_SENTINELS.capital]),
  ) as NonNullable<typeof quote.capitalStructure>;
  const fill = (periods: readonly string[]) => periods.map(() => G3A_SENTINELS.history);
  const history = quote.history!;
  // Every name, not only the ones this company was sent: no fixture has the insurance series.
  for (const field of TRADINGVIEW_QUOTE_HISTORY_FIELDS) {
    history.annual[field] = fill(history.annualPeriods);
    history.quarterly[field] = fill(history.quarterlyPeriods);
  }
  const tradingview = structuredClone(response.tradingview!);
  for (const column of ['ebitda_ttm', 'free_cash_flow_ttm', 'capital_expenditures_ttm', 'net_revenue_ttm']) {
    tradingview.scalars[column] = G3A_SENTINELS.scalar;
  }
  tradingview.scalars.dividend_payment_date_upcoming = G3A_SENTINELS.scalarTime;
  return { ...response, quote, tradingview };
};

test('the G3a TradingView fields never reach get_financials, in any section or period', async (context) => {
  await withEnv(configured, async () => {
    const sentinelTexts = [
      String(G3A_SENTINELS.releasedAt),
      G3A_SENTINELS.template,
      G3A_SENTINELS.mode,
      '987654321',
      '876543219',
      '765432198',
      String(G3A_SENTINELS.scalarTime),
    ];
    for (const file of ['aapl', 'jpm', 'brk-b']) {
      const response = withG3aSentinels(loadReadyFixture(file));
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
        const result = await getFinancials(
          { symbol: response.symbol, ...request },
          FIXTURE_NOW_MS,
        );
        const label = `${file} ${JSON.stringify(request)}`;
        // The SEC answer is served, so the check reads a real table. JPM and BRK.B have no SEC
        // dividend table (untagged; per class), so theirs is the screen's line.
        const hasTable = request.section !== 'dividends' || file === 'aapl';
        assert.equal(asRecord(result).status, hasTable ? 'ready' : 'unavailable', label);
        const text = JSON.stringify(result);
        for (const sentinel of sentinelTexts) assert.ok(!text.includes(sentinel), `${label}: ${sentinel}`);
      }
    }
    // A fund's issuer listing and logo ids: the fund answers source-not-offered before reading any.
    const spy = loadReadyFixture('spy');
    const fund = structuredClone(spy.fund!);
    fund.info.issuerStockSymbol = 'NYSE:SENTINEL';
    fund.info.issuerLogoId = 'sentinel-logo';
    fund.holdings.logoIds = fund.holdings.rows.map(() => 'sentinel-logo');
    mockRoute(context, json(200, { ...spy, fund }));
    for (const section of OFFERED_SECTIONS) {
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

/**
 * One answered card against the screen's card from the Overview tab's own model: the same state,
 * line, columns and values, in the mode the card's toggle shows.
 */
const assertCardMatchesScreen = (answer: CardAnswer, screen: unknown, label: string) => {
  const card = screen as
    | { status: 'unavailable'; reason: string; message: string }
    | { status: 'ready'; model: Record<string, unknown> };
  if (card.status === 'unavailable') {
    assert.deepEqual(
      { status: answer.status, reason: answer.reason, message: answer.message },
      { status: 'unavailable', reason: card.reason, message: card.message },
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
    for (const file of ['aaoi', 'aapl', 'ko', 'jpm', 'brk-b']) {
      const response = loadReadyFixture(file);
      const screen = buildOverviewModel({
        response,
        isPolling: false,
        isDepositaryReceipt: false,
        displaySymbol: response.symbol,
        nowMs: FIXTURE_NOW_MS,
      });
      // TradingView's payer decision gates the screen's Dividend history, never the answer's.
      const screenHistory =
        screen.dividends.status === 'ready' && screen.dividends.model.kind === 'payer'
          ? screen.dividends.model.history
          : null;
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
        assert.equal(
          cards.find((card) => card.id === 'dividend-history')?.period ?? 'annual',
          'annual',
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
    // A non-payer: SEC tags no dividends per share (the screen prints TradingView's sentence).
    assert.equal((await statesOf('aaoi'))['dividend-history'], 'not-reported');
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
    assert.equal(brk['dividend-history'], 'per-class');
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
    for (const file of ['aapl', 'ko']) {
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
  });
});

test('200: dividends without an SEC table answers the screen line', async (context) => {
  await withEnv(configured, async () => {
    for (const [file, message] of [
      ['aaoi', "Dividends per share aren't tagged in this company's SEC statements."],
      [
        'brk-b',
        'SEC statements report dividends per share for the company, not for this share class.',
      ],
    ] as const) {
      const response = loadReadyFixture(file);
      mockRoute(context, json(200, response));
      const result = asRecord(
        await getFinancials({ symbol: response.symbol, section: 'dividends' }, FIXTURE_NOW_MS),
      );
      assert.equal(result.status, 'unavailable', file);
      assert.equal(result.reason, 'no-data', file);
      assert.equal(result.source, null, file);
      assert.equal(result.message, `${response.symbol}: ${message}`);
      assert.deepEqual(result.availableSections, OFFERED_SECTIONS, file);
    }
  });
});

test('200: overview, statistics and dividends read no TradingView figure: the same answer without its documents', async (context) => {
  await withEnv(configured, async () => {
    // MNST is in its split window and KO's SEC quarter lags TradingView's: the screen's guards
    // read both from TradingView's scan document, so the answer must not.
    for (const file of ['aaoi', 'aapl', 'ko', 'jpm', 'brk-b', 'mnst']) {
      const response = loadReadyFixture(file);
      const withoutScan: FinancialsReady = {
        ...withSections(response, { tradingview: 'unavailable' }),
        tradingview: null,
      };
      const withoutTradingView: FinancialsReady = {
        ...withSections(withoutScan, { quote: 'unavailable' }),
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
        { section: 'statistics', period: 'annual' },
        { section: 'statistics', period: 'quarterly' },
        { section: 'dividends', periods: FINANCIALS_MAX_PERIODS },
      ]) {
        const label = `${file} ${JSON.stringify(request)}`;
        const answer = await answerTo(response, request);
        assert.deepEqual(await answerTo(withoutScan, request), answer, label);
        // The quote decides only whether the screen shows the forward rows: ids in omittedRows.
        const { omittedRows: _omitted, ...values } = answer;
        const { omittedRows: _alsoOmitted, ...valuesWithout } = await answerTo(
          withoutTradingView,
          request,
        );
        assert.deepEqual(valuesWithout, values, label);
      }
    }
  });
});

test('200: MNST in its split window and KO behind TradingView answer SEC and lake figures with no TradingView note', async (context) => {
  await withEnv(configured, async () => {
    const mnst = loadReadyFixture('mnst');
    // The screen still guards MNST: TradingView's count over SEC's cover count is 2-for-1.
    const screen = buildStatisticsTabModel({
      response: mnst,
      period: 'annual',
      isPolling: false,
      isDepositaryReceipt: false,
      nowMs: FIXTURE_NOW_MS,
    });
    assert.equal(screen.kind, 'ready');
    assert.match(screen.table.guardNotes.join(' '), /predate a 2-for-1 split/);
    const blankOnScreen = screen.table.groups
      .flatMap((group) => group.rows)
      .filter((row) => row.badge === null && row.cells.every((cell) => cell.value === null))
      .map((row) => row.id);
    assert.equal(blankOnScreen.length, 19);

    mockRoute(context, json(200, mnst));
    const statistics = await getFinancials(
      { symbol: 'MNST', section: 'statistics' },
      FIXTURE_NOW_MS,
    );
    const data = readData(statistics);
    assert.ok(!('notes' in data));
    const rows = statisticsRows(data);
    for (const id of blankOnScreen) {
      const row = rows.find((candidate) => candidate.id === id);
      assert.ok(
        row?.values.some((value) => value !== null),
        id,
      );
    }
    mockRoute(context, json(200, mnst));
    const overview = await getFinancials({ symbol: 'MNST', section: 'overview' }, FIXTURE_NOW_MS);
    const valuation = readCards(readData(overview)).find((card) => card.id === 'valuation-ratios');
    assert.equal(valuation?.status, 'ready');
    assert.equal(valuation?.kind, 'chart');
    const shares = mnst.tradingview?.scalars.total_shares_outstanding_fundamental;
    assert.equal(typeof shares, 'number');
    for (const result of [statistics, overview]) {
      const text = JSON.stringify(result);
      assert.doesNotMatch(text, /split|2-for-1/);
      assert.ok(!text.includes(String(shares)));
    }

    mockRoute(context, json(200, loadReadyFixture('ko')));
    const ko = readData(
      await getFinancials({ symbol: 'KO', section: 'statistics' }, FIXTURE_NOW_MS),
    );
    assert.ok(!('notes' in ko));
    assert.doesNotMatch(JSON.stringify(ko), /latest quarter in SEC filings/);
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
      for (const section of OFFERED_SECTIONS) {
        const fund = asRecord(
          await callMcpTool('get_financials', { symbol: response.symbol, section }),
        );
        const label = `${file} ${section}`;
        assert.equal(fund.status, 'unavailable', label);
        assert.equal(fund.reason, 'source-not-offered', label);
        assert.equal(fund.source, 'tradingview', label);
        assert.equal(fund.viewKind, 'fund', label);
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
    await assert.rejects(
      getFinancials({ symbol: 'AAPL' }),
      /Refusing to send PROCHARTING_ACCESS_TOKEN over non-loopback HTTP/,
    );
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

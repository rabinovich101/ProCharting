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
const { getFinancials } = await import('../lib/mcp/financials.ts');
const { createProChartingMcpServer } = await import('../lib/mcp/server.ts');
const { buildStatementTableModel } = await import(
  '../features/financials/lib/statement-view-model.ts'
);
const { buildStatisticsTabModel } = await import(
  '../features/financials/lib/statistics-view-model.ts'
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

test('invalid arguments and sections not offered yet answer without a request', async (context) => {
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
    for (const section of ['overview', 'earnings', 'dividends', 'segments', 'holdings']) {
      const result = asRecord(await callMcpTool('get_financials', { symbol: 'aapl', section }));
      assert.equal(result.status, 'unavailable');
      assert.equal(result.reason, 'section-not-offered');
      assert.equal(result.symbol, 'AAPL');
      assert.equal(result.source, null);
      assert.deepEqual(result.availableSections, ['statements', 'statistics']);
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
    assert.equal(asRecord(result).symbol, 'BRK.B');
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

test('200: TSM, a depositary receipt with TradingView statements, relays nothing', async (context) => {
  await withEnv(configured, async () => {
    const tsm = loadReadyFixture('tsm');
    mockRoute(context, json(200, tsm));
    const revenue = tsm.tradingview?.annual['total-revenue']?.at(-1);
    assert.equal(typeof revenue, 'number');
    for (const section of ['statements', 'statistics']) {
      const result = asRecord(await callMcpTool('get_financials', { symbol: 'TSM', section }));
      assert.equal(result.status, 'unavailable', section);
      assert.equal(result.reason, 'source-not-offered', section);
      assert.equal(result.source, 'tradingview', section);
      assert.deepEqual(result.availableSections, [], section);
      assert.ok(!('data' in result), section);
      assert.ok(!JSON.stringify(result).includes(String(Math.trunc(revenue as number))), section);
    }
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
      ];
      for (const request of requests) {
        const result = await getFinancials(
          { symbol: response.symbol, ...request },
          FIXTURE_NOW_MS,
        );
        const label = `${file} ${JSON.stringify(request)}`;
        // The SEC answer is served, so the check reads a real table.
        assert.equal(asRecord(result).status, 'ready', label);
        const text = JSON.stringify(result);
        for (const sentinel of sentinelTexts) assert.ok(!text.includes(sentinel), `${label}: ${sentinel}`);
      }
    }
    // A fund's issuer listing and logo ids: the fund answers not-applicable before reading any.
    const spy = loadReadyFixture('spy');
    const fund = structuredClone(spy.fund!);
    fund.info.issuerStockSymbol = 'NYSE:SENTINEL';
    fund.info.issuerLogoId = 'sentinel-logo';
    fund.holdings.logoIds = fund.holdings.rows.map(() => 'sentinel-logo');
    mockRoute(context, json(200, { ...spy, fund }));
    const text = JSON.stringify(await callMcpTool('get_financials', { symbol: 'SPY' }));
    assert.ok(text.includes('not-applicable'));
    assert.ok(!text.includes('SENTINEL') && !text.includes('sentinel-logo'));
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

test('200: a successor filer with SEC quarters only gets SEC statistics but no statements', async (context) => {
  await withEnv(configured, async () => {
    // A holding company outside the predecessor map: TradingView carries the statements, SEC has
    // its first quarters. (XOM was this case until its predecessor's history joined it.)
    const filer: FinancialsReady = { ...loadReadyFixture('aapl'), statementSource: 'tradingview' };
    mockRoute(context, json(200, filer));
    const statements = asRecord(await callMcpTool('get_financials', { symbol: 'AAPL' }));
    assert.equal(statements.reason, 'source-not-offered');
    assert.deepEqual(statements.availableSections, ['statistics']);
    const statistics = asRecord(
      await callMcpTool('get_financials', { symbol: 'AAPL', section: 'statistics' }),
    );
    assert.equal(statistics.status, 'ready');
    assert.equal(statistics.source, 'sec');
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

test('200: a fund answers not-applicable, and the route unavailable reasons pass through', async (context) => {
  await withEnv(configured, async () => {
    mockRoute(
      context,
      json(200, loadReadyFixture('spy')),
      json(200, { status: 'unavailable', symbol: 'ZZZZ', reason: 'not-listed' }),
    );
    const fund = asRecord(await callMcpTool('get_financials', { symbol: 'SPY' }));
    assert.equal(fund.status, 'unavailable');
    assert.equal(fund.reason, 'not-applicable');
    assert.equal(fund.viewKind, 'fund');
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

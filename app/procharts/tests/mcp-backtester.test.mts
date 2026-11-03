import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

/**
 * `lib/mcp/tools.ts` and its dependencies use the app's `@/` alias and Next's
 * `server-only` marker, neither of which plain node understands. The stdio
 * bundler solves this with the same two rewrites
 * (`packages/mcp/build.mjs`), so the test resolves them the same way.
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
    // Bundler-style extensionless relative imports, which node does not resolve.
    // Scoped to our own TypeScript sources: dependencies have their own
    // extensionless conventions and must keep node's resolution.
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

const { MCP_TOOL_DEFINITIONS, callMcpTool, listMcpTools } = await import('../lib/mcp/tools.ts');

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const SOURCE = 'strategy "test"\nenter long when close > 0';
const UTC_DAY_MS = 24 * 60 * 60 * 1000;

interface ServiceCall {
  method: string;
  path: string;
  body: unknown;
  authorization: string | null;
}

interface Stub {
  calls: ServiceCall[];
  close: () => Promise<void>;
  origin: string;
}

type Reply = { status?: number; headers?: Record<string, string>; body: unknown };

const runResource = (overrides: Record<string, unknown> = {}) => ({
  id: RUN_ID,
  scope: 'selected',
  status: 'completed',
  strategyHash: 'a'.repeat(64),
  engineVersion: 'proscript-v1',
  timeframe: '1d',
  requestedBars: 500,
  startTime: null,
  endTime: null,
  asOf: Date.UTC(2026, 0, 1),
  universeVersion: 'us-test-version',
  progress: { total: 3, completed: 3, succeeded: 3, failed: 0 },
  summary: null,
  cancellationRequested: false,
  error: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  startedAt: '2026-01-01T00:00:01.000Z',
  completedAt: '2026-01-01T00:00:09.000Z',
  ...overrides,
});

/** Answers whatever `reply` returns for the request, and records every call. */
const startStub = async (reply: (call: ServiceCall) => Reply): Promise<Stub> => {
  const calls: ServiceCall[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const call: ServiceCall = {
        method: request.method ?? 'GET',
        path: request.url ?? '',
        body: raw ? (JSON.parse(raw) as unknown) : undefined,
        authorization: request.headers.authorization ?? null,
      };
      calls.push(call);
      const answer = reply(call);
      response.writeHead(answer.status ?? 200, {
        'content-type': 'application/json',
        ...(answer.headers ?? {}),
      });
      response.end(JSON.stringify(answer.body));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    calls,
    origin: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
};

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

/** Clears every base so an unconfigured deployment can be exercised. */
const unconfigured = { MARKET_DATA_URL: undefined, PROCHARTING_API_URL: undefined };
const runsOn = { PROCHARTING_MCP_ENABLE_RUNS: '1' };
/** Keeps a token in the caller's shell from listing get_financials. */
const noAccountToken = { PROCHARTING_ACCESS_TOKEN: undefined };

test('every tool definition is a well-formed, uniquely named JSON Schema', () => {
  const names = MCP_TOOL_DEFINITIONS.map((tool) => tool.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(names, [
    'get_scanner_capabilities',
    'scan_market',
    'backtest_proscript',
    'validate_proscript',
    'screen_us_stocks',
    'scan_us_stocks_proscript',
    'start_us_backtest',
    'get_us_backtest',
    'list_us_backtest_results',
    'list_us_backtest_trades',
    'cancel_us_backtest',
    'get_us_backtest_guide',
    'get_financials',
  ]);

  for (const tool of MCP_TOOL_DEFINITIONS) {
    assert.ok(tool.description.length > 40, tool.name);
    const schema = tool.inputSchema as {
      type: string;
      properties?: Record<string, { description?: string; enum?: unknown[] }>;
      required?: string[];
    };
    assert.equal(schema.type, 'object', tool.name);
    const properties = schema.properties ?? {};
    for (const required of schema.required ?? []) {
      // A `required` name with no property is silently unusable: the model is
      // told to send something the handler never reads.
      assert.ok(properties[required], `${tool.name}.${required}`);
    }
    for (const [name, property] of Object.entries(properties)) {
      assert.ok(property.description, `${tool.name}.${name}`);
      if (property.enum) assert.ok(property.enum.length > 0, `${tool.name}.${name}`);
    }
  }

  const durableStart = MCP_TOOL_DEFINITIONS.find((tool) => tool.name === 'start_us_backtest');
  const durableStartProperties = durableStart?.inputSchema.properties ?? {};
  assert.ok(!('strategyLanguage' in durableStartProperties));
  assert.ok(!('language' in durableStartProperties));

  const singleBacktest = MCP_TOOL_DEFINITIONS.find((tool) => tool.name === 'backtest_proscript');
  const singleBacktestProperties = singleBacktest?.inputSchema.properties as
    | Record<string, { description?: string }>
    | undefined;
  assert.match(
    singleBacktestProperties?.bars?.description ?? '',
    /50-5000[^]*up to 1500[^]*1000 on Binance spot and Bybit/,
  );
  assert.match(singleBacktestProperties?.endDate?.description ?? '', /history already persisted/);

  const marketScan = MCP_TOOL_DEFINITIONS.find((tool) => tool.name === 'scan_market');
  const marketScanProperties = marketScan?.inputSchema.properties as
    | Record<
        string,
        {
          description?: string;
          anyOf?: Array<{ type?: string; enum?: unknown[]; pattern?: string }>;
        }
      >
    | undefined;
  const marketScanSort = marketScanProperties?.sort;
  assert.ok(marketScanSort?.anyOf?.[0]?.enum?.includes('enterpriseValue'));
  assert.ok(marketScanSort?.anyOf?.[0]?.enum?.includes('change|1W'));
  assert.ok(marketScanSort?.anyOf?.[0]?.enum?.includes('gap|1W'));
  assert.ok(!marketScanSort?.anyOf?.[0]?.enum?.includes('gap|1D'));
  assert.ok(marketScanSort?.anyOf?.[0]?.enum?.includes('STA'));
  assert.ok(marketScanSort?.anyOf?.[0]?.enum?.includes('STA|60'));
  assert.ok(!marketScanSort?.anyOf?.[0]?.enum?.includes('change|1D'));
  assert.ok(!marketScanSort?.anyOf?.[0]?.enum?.includes('STA|1D'));
  assert.ok(!marketScanSort?.anyOf?.[0]?.enum?.includes('STA|4H'));
  assert.equal(
    marketScanSort?.anyOf?.[1]?.pattern,
    '^level(?:Strength)?:[A-Za-z][A-Za-z0-9]*(?::[A-Za-z0-9.,@|_-]+)+$',
  );
  assert.equal(marketScanSort?.anyOf?.[1]?.type, 'string');
  assert.match(marketScanSort?.description ?? '', /Computed sorts require their matching filter/);
});

test('scan_market rejects invalid or stale computed sorts instead of changing the order', async () => {
  for (const sort of [
    'notAField',
    'change|1D',
    'STA|1D',
    'STA|4H',
    'change|1W',
    'gap|1W',
    'level:srResistanceDistance:15:15:1D',
  ]) {
    await assert.rejects(callMcpTool('scan_market', { sort }), /Invalid scanner sort/);
  }
});

test('durable tools are advertised only where they can run', async () => {
  await withEnv({ ...unconfigured, PROCHARTING_MCP_ENABLE_RUNS: undefined }, async () => {
    const names = listMcpTools().map((tool) => tool.name);
    assert.deepEqual(names, [
      'get_scanner_capabilities',
      'scan_market',
      'backtest_proscript',
      'validate_proscript',
      'screen_us_stocks',
      'get_us_backtest_guide',
    ]);
  });

  await withEnv(
    { MARKET_DATA_URL: 'http://service.test', PROCHARTING_MCP_ENABLE_RUNS: undefined },
    async () => {
      const names = listMcpTools().map((tool) => tool.name);
      assert.ok(names.includes('list_us_backtest_results'));
      // Reading a run is safe; enqueueing one is the first write on a public
      // endpoint and stays opt-in.
      assert.ok(!names.includes('start_us_backtest'));
      await assert.rejects(
        callMcpTool('start_us_backtest', { scope: 'selected', source: SOURCE, timeframe: '1d' }),
        /PROCHARTING_MCP_ENABLE_RUNS=1/,
      );
    },
  );

  await withEnv({ MARKET_DATA_URL: 'http://service.test', ...runsOn, ...noAccountToken }, () => {
    assert.equal(listMcpTools().length, 12);
    return Promise.resolve();
  });
});

test('the anonymous HTTP scope never serves the durable-backtester tools', async () => {
  // Worst case for the app route: a configured host with runs enabled. Even
  // then /api/mcp must not expose a surface that reads, starts or cancels runs,
  // because it authenticates nobody and a run id carries no owner.
  // The account token is set too: get_financials must stay off it as well.
  const worstCase = {
    MARKET_DATA_URL: 'http://service.test',
    PROCHARTING_API_URL: 'https://app.test',
    PROCHARTING_ACCESS_TOKEN: 'test-access-token',
    ...runsOn,
  };
  await withEnv(worstCase, async () => {
    const scope = { durableBacktester: false, accountTools: false };
    const names = listMcpTools(scope).map((tool) => tool.name);
    assert.deepEqual(names, [
      'get_scanner_capabilities',
      'scan_market',
      'backtest_proscript',
      'validate_proscript',
      'screen_us_stocks',
      'scan_us_stocks_proscript',
      'get_us_backtest_guide',
    ]);

    for (const name of [
      'start_us_backtest',
      'cancel_us_backtest',
      'get_us_backtest',
      'list_us_backtest_results',
      'list_us_backtest_trades',
      'get_financials',
    ]) {
      await assert.rejects(
        callMcpTool(
          name,
          { runId: RUN_ID, scope: 'selected', source: SOURCE, timeframe: '1d', symbol: 'AAPL' },
          scope,
        ),
        /not available over this server/,
        `${name} must be refused on the anonymous HTTP scope`,
      );
    }

    // The stdio scope is unchanged — it is the caller's own machine.
    assert.equal(listMcpTools().length, 13);
  });
});

test('an unconfigured deployment names both environment variables', async () => {
  await withEnv({ ...unconfigured, ...runsOn }, async () => {
    await assert.rejects(callMcpTool('get_us_backtest', { runId: RUN_ID }), (error: Error) => {
      assert.match(error.message, /PROCHARTING_API_URL/);
      assert.match(error.message, /MARKET_DATA_URL/);
      // The stdio transport promises strategy code stays local; a durable run
      // cannot honour that, so the error says so rather than surprising anyone.
      assert.match(error.message, /sends the strategy source/);
      return true;
    });
  });
});

test('the service and the app proxy get different URL shapes', async () => {
  const stub = await startStub(() => ({ body: runResource() }));
  try {
    await withEnv({ MARKET_DATA_URL: stub.origin, PROCHARTING_API_URL: undefined, ...runsOn }, () =>
      callMcpTool('get_us_backtest', { runId: RUN_ID }),
    );
    assert.equal(stub.calls.at(-1)!.path, `/backtests/${RUN_ID}`);

    await withEnv(
      {
        MARKET_DATA_URL: undefined,
        PROCHARTING_API_URL: stub.origin,
        PROCHARTING_ACCESS_TOKEN: 'test-access-token',
        ...runsOn,
      },
      () => callMcpTool('get_us_backtest', { runId: RUN_ID }),
    );
    // The app proxy carries an extra `runs` segment the service does not have.
    assert.equal(stub.calls.at(-1)!.path, `/api/backtester/runs/${RUN_ID}`);
    assert.equal(stub.calls.at(-1)!.authorization, 'Bearer test-access-token');

    await withEnv(
      { MARKET_DATA_URL: stub.origin, PROCHARTING_API_URL: 'http://ignored.test', ...runsOn },
      () => callMcpTool('get_us_backtest', { runId: RUN_ID }),
    );
    assert.equal(stub.calls.at(-1)!.path, `/backtests/${RUN_ID}`);
  } finally {
    await stub.close();
  }
});

test('app access tokens require HTTPS or a loopback HTTP URL', async () => {
  const previousFetch = globalThis.fetch;
  const calls: Array<{ authorization: string | null; url: string }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      authorization: new Headers(init?.headers).get('authorization'),
      url: String(input),
    });
    return new Response(JSON.stringify(runResource()), {
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    await withEnv(
      {
        MARKET_DATA_URL: undefined,
        PROCHARTING_API_URL: 'http://example.test',
        PROCHARTING_ACCESS_TOKEN: 'test-access-token',
        ...runsOn,
      },
      async () => {
        await assert.rejects(
          callMcpTool('get_us_backtest', { runId: RUN_ID }),
          /Refusing to send PROCHARTING_ACCESS_TOKEN[^]*HTTPS/,
        );
      },
    );
    assert.equal(calls.length, 0);

    await withEnv(
      {
        MARKET_DATA_URL: undefined,
        PROCHARTING_API_URL: 'https://example.test',
        PROCHARTING_ACCESS_TOKEN: 'test-access-token',
        ...runsOn,
      },
      () => callMcpTool('get_us_backtest', { runId: RUN_ID }),
    );
    assert.deepEqual(calls.at(-1), {
      authorization: 'Bearer test-access-token',
      url: `https://example.test/api/backtester/runs/${RUN_ID}`,
    });

    await withEnv(
      {
        MARKET_DATA_URL: 'http://market-data.internal',
        PROCHARTING_API_URL: 'https://ignored.test',
        PROCHARTING_ACCESS_TOKEN: 'test-access-token',
        ...runsOn,
      },
      () => callMcpTool('get_us_backtest', { runId: RUN_ID }),
    );
    assert.deepEqual(calls.at(-1), {
      authorization: null,
      url: `http://market-data.internal/backtests/${RUN_ID}`,
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('a run id is rejected before any request leaves', async () => {
  await withEnv({ MARKET_DATA_URL: 'http://unreachable.invalid', ...runsOn }, async () => {
    for (const runId of ['', 'latest', RUN_ID.slice(0, -1)]) {
      await assert.rejects(callMcpTool('get_us_backtest', { runId }), /runId must be the UUID/);
    }
  });
});

test('dates become the exact UTC midnights the service demands', async () => {
  const stub = await startStub(() => ({ status: 202, body: runResource() }));
  try {
    await withEnv({ MARKET_DATA_URL: stub.origin, ...runsOn }, async () => {
      await callMcpTool('start_us_backtest', {
        scope: 'selected',
        symbols: ['AAPL'],
        source: SOURCE,
        timeframe: '1d',
        startDate: '2020-01-02',
        endDate: '2024-12-31',
      });
      const body = stub.calls.at(-1)!.body as { startTime: number; endTime: number };
      assert.equal(body.startTime, Date.UTC(2020, 0, 2));
      // The Through date is inclusive, so the exclusive bound is the next day.
      assert.equal(body.endTime, Date.UTC(2025, 0, 1));
      assert.equal(body.startTime % UTC_DAY_MS, 0);
      assert.equal(body.endTime % UTC_DAY_MS, 0);

      const before = stub.calls.length;
      await assert.rejects(
        callMcpTool('start_us_backtest', {
          scope: 'selected',
          symbols: ['AAPL'],
          source: SOURCE,
          timeframe: '1d',
          startDate: '2020-01-02',
          endDate: '2024-12-31T12:00:00Z',
        }),
        /bare UTC date/,
      );
      await assert.rejects(
        callMcpTool('start_us_backtest', {
          scope: 'selected',
          symbols: ['AAPL'],
          source: SOURCE,
          timeframe: '1d',
          startDate: '2020-01-02',
        }),
        /must be given together/,
      );
      // Neither reached the network — a guaranteed 400 is not worth a round trip.
      assert.equal(stub.calls.length, before);
    });
  } finally {
    await stub.close();
  }
});

test('the tool supplies requestId and universeVersion, never the model', async () => {
  const stub = await startStub((call) =>
    call.path.startsWith('/backtests/universe')
      ? { body: { version: 'us-live-version', symbols: [] } }
      : { status: 202, body: runResource({ scope: 'full', universeVersion: 'us-live-version' }) },
  );
  try {
    await withEnv(
      { MARKET_DATA_URL: stub.origin, ...runsOn, PROCHARTING_MCP_ENABLE_FULL_SCOPE: '1' },
      async () => {
        const started = (await callMcpTool('start_us_backtest', {
          scope: 'full',
          source: SOURCE,
          timeframe: '1d',
        })) as { runId: string };

        // The version must be read immediately before the create, not guessed.
        assert.match(stub.calls[0]!.path, /^\/backtests\/universe/);
        const body = stub.calls[1]!.body as {
          requestId: string;
          strategyLanguage: string;
          universeVersion: string;
        };
        assert.equal(body.universeVersion, 'us-live-version');
        assert.equal(body.strategyLanguage, 'proscript');
        assert.match(body.requestId, /^[0-9a-f-]{36}$/);
        // The runId *is* the idempotency key, so a retry is reachable.
        assert.equal(started.runId, RUN_ID);

        await callMcpTool('start_us_backtest', {
          scope: 'full',
          source: SOURCE,
          timeframe: '1d',
          runId: '22222222-2222-4222-8222-222222222222',
        });
        assert.equal(
          (stub.calls.at(-1)!.body as { requestId: string }).requestId,
          '22222222-2222-4222-8222-222222222222',
        );
      },
    );
  } finally {
    await stub.close();
  }
});

test('expensive full-universe runs need their own flag and a daily bar', async () => {
  await withEnv(
    {
      MARKET_DATA_URL: 'http://unreachable.invalid',
      ...runsOn,
      PROCHARTING_MCP_ENABLE_FULL_SCOPE: undefined,
    },
    async () => {
      await assert.rejects(
        callMcpTool('start_us_backtest', { scope: 'full', source: SOURCE, timeframe: '1d' }),
        /PROCHARTING_MCP_ENABLE_FULL_SCOPE=1/,
      );
    },
  );

  await withEnv(
    {
      MARKET_DATA_URL: 'http://unreachable.invalid',
      ...runsOn,
      PROCHARTING_MCP_ENABLE_FULL_SCOPE: '1',
    },
    async () => {
      await assert.rejects(
        callMcpTool('start_us_backtest', { scope: 'full', source: SOURCE, timeframe: '5m' }),
        /full-universe run below 1d/,
      );
    },
  );
});

test('waiting is bounded and never attempted for a full-universe run', async () => {
  let polls = 0;
  const stub = await startStub((call) => {
    if (call.path.startsWith('/backtests/universe')) {
      return { body: { version: 'us-test-version', symbols: [] } };
    }
    if (call.method === 'POST') return { status: 202, body: runResource({ status: 'queued' }) };
    polls += 1;
    return { body: runResource({ status: 'completed' }) };
  });
  try {
    await withEnv(
      { MARKET_DATA_URL: stub.origin, ...runsOn, PROCHARTING_MCP_ENABLE_FULL_SCOPE: '1' },
      async () => {
        const waited = (await callMcpTool('start_us_backtest', {
          scope: 'selected',
          symbols: ['AAPL'],
          source: SOURCE,
          timeframe: '1d',
          waitSeconds: 20,
        })) as { status: string; done: boolean; pollAfterSeconds: number | null };
        // One poll is enough once the run is terminal — the budget is a ceiling,
        // not a sleep.
        assert.equal(polls, 1);
        assert.equal(waited.status, 'completed');
        assert.equal(waited.done, true);
        assert.equal(waited.pollAfterSeconds, null);

        polls = 0;
        const full = (await callMcpTool('start_us_backtest', {
          scope: 'full',
          source: SOURCE,
          timeframe: '1d',
          waitSeconds: 25,
        })) as { status: string; pollAfterSeconds: number | null };
        assert.equal(polls, 0);
        assert.equal(full.status, 'queued');
        assert.equal(full.pollAfterSeconds, 60);
      },
    );
  } finally {
    await stub.close();
  }
});

test('symbol lists are bounded and normalized before the network', async () => {
  await withEnv({ MARKET_DATA_URL: 'http://unreachable.invalid', ...runsOn }, async () => {
    for (const symbols of [undefined, [], Array.from({ length: 501 }, (_, i) => `S${i}`)]) {
      await assert.rejects(
        callMcpTool('start_us_backtest', {
          scope: 'selected',
          symbols,
          source: SOURCE,
          timeframe: '1d',
        }),
        /1 to 500 unique US tickers/,
      );
    }
    await assert.rejects(
      callMcpTool('start_us_backtest', { scope: 'selected', symbols: ['AAPL'], timeframe: '1d' }),
      /source is required/,
    );
    await assert.rejects(
      callMcpTool('start_us_backtest', {
        scope: 'selected',
        symbols: ['AAPL'],
        source: SOURCE,
        timeframe: '3d',
      }),
      /timeframe must be one of/,
    );
  });
});

test('duplicate and lower-case symbols collapse to the service vocabulary', async () => {
  const stub = await startStub(() => ({ status: 202, body: runResource() }));
  try {
    await withEnv({ MARKET_DATA_URL: stub.origin, ...runsOn }, () =>
      callMcpTool('start_us_backtest', {
        scope: 'selected',
        symbols: [' aapl ', 'AAPL', 'msft'],
        source: SOURCE,
        timeframe: '1d',
        bars: 999_999,
      }),
    );
    const body = stub.calls.at(-1)!.body as { symbols: string[]; requestedBars: number };
    assert.deepEqual(body.symbols, ['AAPL', 'MSFT']);
    assert.equal(body.requestedBars, 100_000);
  } finally {
    await stub.close();
  }
});

test('result pages are ranked by default and trimmed to scalars', async () => {
  const metrics = {
    metricsSchemaVersion: 1,
    initialCapital: 10_000,
    finalEquity: 12_140,
    netProfit: 2_140.123_456,
    netProfitPercent: 21.400_000_000_000_002,
    maxDrawdown: -900,
    maxDrawdownPercent: -9.5,
    totalCommission: 42,
    totalTrades: 18,
    winningTrades: 11,
    losingTrades: 7,
    winRatePercent: 61.111,
    grossProfit: 4_000,
    grossLoss: 1_860,
    profitFactor: 2.15,
    profitFactorState: 'finite',
    buyAndHoldReturn: 1_802,
    buyAndHoldReturnPercent: 18.02,
    exposurePercent: 43.9,
    tradeStatistics: { long: {}, short: {}, rMultipleSum: 3 },
  };
  const stub = await startStub(() => ({
    body: {
      runId: RUN_ID,
      total: 3,
      query: '',
      statusFilter: null,
      sort: 'netReturnPercent',
      direction: 'desc',
      offset: 0,
      limit: 25,
      nextOffset: null,
      results: [
        {
          ordinal: 0,
          symbol: 'NVDA',
          status: 'success',
          barsUsed: 500,
          historyStart: 1,
          historyEnd: 2,
          metrics,
          error: null,
        },
        {
          ordinal: 1,
          symbol: 'PERF',
          status: 'success',
          barsUsed: 500,
          historyStart: 1,
          historyEnd: 2,
          metrics: { ...metrics, profitFactor: null, profitFactorState: 'infinite' },
          error: null,
        },
        {
          ordinal: 2,
          symbol: 'THIN',
          status: 'error',
          barsUsed: 0,
          historyStart: null,
          historyEnd: null,
          metrics: null,
          error: 'Cached history covers 12 of 500 bars.',
        },
      ],
    },
  }));
  try {
    await withEnv({ MARKET_DATA_URL: stub.origin, ...runsOn }, async () => {
      const page = (await callMcpTool('list_us_backtest_results', { runId: RUN_ID })) as {
        results: Record<string, unknown>[];
      };
      // "Which symbols did this work on" is the dominant question, so the tool
      // ranks by default even though the service's own default is run order.
      assert.match(stub.calls.at(-1)!.path, /sort=netReturnPercent/);
      assert.match(stub.calls.at(-1)!.path, /direction=desc/);

      const [best, perfect, thin] = page.results;
      assert.deepEqual(Object.keys(best!), [
        'symbol',
        'status',
        'bars',
        'netReturnPercent',
        'netProfit',
        'buyHoldReturnPercent',
        'excessReturnPercent',
        'maxDrawdownPercent',
        'trades',
        'winRatePercent',
        'profitFactor',
        'exposurePercent',
      ]);
      assert.equal(best!.netReturnPercent, 21.4);
      assert.equal(best!.excessReturnPercent, 3.38);
      // A bare null would read as "zero"; the state says which kind of null.
      assert.equal(perfect!.profitFactor, undefined);
      assert.equal(perfect!.profitFactorState, 'infinite');
      assert.equal(thin!.error, 'Cached history covers 12 of 500 bars.');
      assert.equal(thin!.netReturnPercent, undefined);

      const verbose = (await callMcpTool('list_us_backtest_results', {
        runId: RUN_ID,
        verbose: true,
        limit: 250,
      })) as { results: Record<string, unknown>[] };
      assert.deepEqual(verbose.results[0]!.metrics, metrics);
      // Full metrics are ~15x a trimmed row, so the page shrinks with them.
      assert.match(stub.calls.at(-1)!.path, /limit=10/);

      await assert.rejects(
        callMcpTool('list_us_backtest_results', { runId: RUN_ID, sort: 'sharpe' }),
        /sort must be one of/,
      );
    });
  } finally {
    await stub.close();
  }
});

test('a backtester that cannot rank says so instead of implying an order', async () => {
  // A deployment older than the result-sort change ignores the parameter and
  // answers in target order. Echoing the requested sort would have the model
  // read the first row as the best symbol.
  const stub = await startStub(() => ({
    body: {
      runId: RUN_ID,
      total: 2,
      query: '',
      statusFilter: null,
      offset: 0,
      limit: 25,
      nextOffset: null,
      results: [],
    },
  }));
  try {
    await withEnv({ MARKET_DATA_URL: stub.origin, ...runsOn }, async () => {
      const page = (await callMcpTool('list_us_backtest_results', { runId: RUN_ID })) as {
        sort: string | null;
        direction: string | null;
        warning?: string;
      };
      assert.equal(page.sort, null);
      assert.equal(page.direction, null);
      assert.match(page.warning ?? '', /does not support ranking results by netReturnPercent/);
    });
  } finally {
    await stub.close();
  }
});

test('trade pages are trimmed and carry readable timestamps', async () => {
  const trade = {
    symbol: 'NVDA',
    tradeOrdinal: 3,
    side: 'long',
    entryTime: Date.UTC(2023, 2, 14),
    exitTime: Date.UTC(2023, 3, 2),
    entryIndex: 40,
    exitIndex: 53,
    entryPrice: 24.11,
    exitPrice: 27.83,
    quantity: 120,
    entryCommission: 1.2,
    exitCommission: 1.4,
    totalCommission: 2.6,
    grossPnl: 446.4,
    netPnl: 431.2,
    returnPercent: 15.4,
    holdingBars: 13,
    holdingMilliseconds: 1_641_600_000,
    initialRiskAmount: 200,
    rMultiple: 2.16,
    exitReason: 'stop',
    entryRuleLine: 7,
    exitRuleLine: 9,
  };
  const stub = await startStub(() => ({
    body: {
      runId: RUN_ID,
      total: 1,
      query: '',
      sort: null,
      direction: 'asc',
      offset: 0,
      limit: 50,
      nextOffset: null,
      trades: [trade],
    },
  }));
  try {
    await withEnv({ MARKET_DATA_URL: stub.origin, ...runsOn }, async () => {
      const page = (await callMcpTool('list_us_backtest_trades', {
        runId: RUN_ID,
        sort: 'netPnl',
        direction: 'desc',
        limit: 9_999,
      })) as { trades: Record<string, unknown>[] };
      assert.match(stub.calls.at(-1)!.path, /sort=netPnl&direction=desc/);
      assert.match(stub.calls.at(-1)!.path, /limit=250/);

      const row = page.trades[0]!;
      assert.equal(row.entryTime, '2023-03-14T00:00:00.000Z');
      assert.equal(row.exitTime, '2023-04-02T00:00:00.000Z');
      assert.equal(row.netPnl, 431.2);
      assert.equal(row.totalCommission, 2.6);
      assert.equal(row.rMultiple, undefined);
      assert.equal(row.holdingMilliseconds, undefined);

      const verbose = (await callMcpTool('list_us_backtest_trades', {
        runId: RUN_ID,
        verbose: true,
      })) as { trades: Record<string, unknown>[] };
      assert.deepEqual(verbose.trades[0], trade);
    });
  } finally {
    await stub.close();
  }
});

test('each service failure carries its own recovery instruction', async () => {
  const replies: Reply[] = [
    {
      status: 429,
      headers: { 'retry-after': '30' },
      body: { error: 'The selected-symbol backtest queue is full.' },
    },
    { status: 409, body: { error: 'Another full-universe backtest is already active.' } },
    { status: 503, body: { error: 'The advanced backtesting service is not configured.' } },
    { status: 404, body: { error: 'not found' } },
  ];
  let index = 0;
  const stub = await startStub(() => replies[index++]!);
  try {
    await withEnv({ MARKET_DATA_URL: stub.origin, ...runsOn }, async () => {
      const start = () =>
        callMcpTool('start_us_backtest', {
          scope: 'selected',
          symbols: ['AAPL'],
          source: SOURCE,
          timeframe: '1d',
        });
      // 429 is the selected-run advisory lock; 409 is the single active
      // full-universe run. Two queues, two different recoveries.
      await assert.rejects(start(), /queue is full[^]*Retry in 30 seconds/);
      await assert.rejects(start(), /full-universe run may already be active/);
      await assert.rejects(start(), /not configured/);
      await assert.rejects(callMcpTool('get_us_backtest', { runId: RUN_ID }), /kept for 30 days/);
    });
  } finally {
    await stub.close();
  }
});

test('a run with failed symbols explains itself as coverage, not performance', async () => {
  const stub = await startStub(() => ({
    body: runResource({
      status: 'partial',
      progress: { total: 42, completed: 42, succeeded: 38, failed: 4 },
      summary: {
        requested: 42,
        succeeded: 38,
        failed: 4,
        profitable: 21,
        capitalWeightedReturnPercent: 12.400_000_000_1,
        netProfit: 51_234.5,
        totalTrades: 812,
        winRatePercent: 47.3,
        profitFactor: 1.34,
        profitFactorState: 'finite',
        longPerformance: { netProfit: 1 },
        shortPerformance: { netProfit: 2 },
      },
    }),
  }));
  try {
    await withEnv({ MARKET_DATA_URL: stub.origin, ...runsOn }, async () => {
      const run = (await callMcpTool('get_us_backtest', { runId: RUN_ID })) as {
        note?: string;
        summary: Record<string, unknown>;
      };
      assert.match(run.note ?? '', /90% of the requested bars/);
      assert.match(run.note ?? '', /status "error"/);
      assert.equal(run.summary.capitalWeightedReturnPercent, 12.4);
      assert.equal(run.summary.longPerformance, undefined);

      const verbose = (await callMcpTool('get_us_backtest', { runId: RUN_ID, verbose: true })) as {
        summary: Record<string, unknown>;
      };
      assert.deepEqual(verbose.summary.longPerformance, { netProfit: 1 });
    });
  } finally {
    await stub.close();
  }
});

test('the public ProScript stock scan stays synchronous, read-only and credential-free', async () => {
  const stub = await startStub((call) => {
    assert.equal(call.method, 'POST');
    assert.equal(call.path, '/screens/proscript');
    return {
      body: {
        title: 'SPREAD 50/150 v6',
        signal: 'enterLong',
        timeframe: '1d',
        requestedBars: 300,
        asOf: Date.UTC(2026, 7, 6),
        universeSize: 2,
        coverage: { withHistory: 2, atAsOf: 2, evaluated: 2, insufficientBars: 0, failed: 0 },
        matched: 1,
        offset: 0,
        limit: 25,
        nextOffset: null,
        sortBy: 'POLE',
        direction: 'desc',
        series: ['FAST', 'SLOW', 'RET25', 'POLE'],
        rows: [
          {
            symbol: 'AAPL',
            time: Date.UTC(2026, 7, 6),
            matchingRuleLines: [12],
            values: { close: 221.123456, FAST: 210.123456, SLOW: 190, POLE: 0.345678 },
          },
        ],
      },
    };
  });
  try {
    await withEnv({ MARKET_DATA_URL: stub.origin }, async () => {
      const result = (await callMcpTool('scan_us_stocks_proscript', {
        source: `strategy "SPREAD 50/150 v6"
FAST = sma(close, 50)
SLOW = sma(close, 150)
RET25 = close / close[25] - 1
POLE = highest(RET25, 15)
enter long when FAST >= SLOW and POLE >= 0.30`,
        symbols: ['aapl', 'msft'],
        signal: 'enterLong',
        sortBy: 'POLE',
        direction: 'desc',
      })) as Record<string, unknown>;

      assert.deepEqual(stub.calls[0]!.body, {
        source: `strategy "SPREAD 50/150 v6"
FAST = sma(close, 50)
SLOW = sma(close, 150)
RET25 = close / close[25] - 1
POLE = highest(RET25, 15)
enter long when FAST >= SLOW and POLE >= 0.30`,
        signal: 'enterLong',
        timeframe: '1d',
        requestedBars: 300,
        symbols: ['AAPL', 'MSFT'],
        sortBy: 'POLE',
        direction: 'desc',
        offset: 0,
        limit: 25,
      });
      assert.equal(result.asOf, '2026-08-06T00:00:00.000Z');
      assert.equal(result.matched, 1);
      const rows = result.rows as Array<{ symbol: string; values: Record<string, number> }>;
      assert.equal(rows[0]!.symbol, 'AAPL');
      assert.equal(rows[0]!.values.close, 221.1235);
      assert.equal(rows[0]!.values.POLE, 0.3457);
      assert.doesNotMatch(
        JSON.stringify(result),
        /MARKET_DATA_URL|DATABASE_URL|SSH_HOST|databaseUrl|127\.0\.0\.1/,
      );
    });
  } finally {
    await stub.close();
  }
});

test('the screener refuses an empty condition and names its indices', async () => {
  await withEnv({ MARKET_DATA_URL: 'http://unreachable.invalid' }, async () => {
    await assert.rejects(callMcpTool('screen_us_stocks', {}), /Provide an index or a market cap/);
    await assert.rejects(callMcpTool('screen_us_stocks', { index: 'ftse100' }), /sp500/);
    await assert.rejects(
      callMcpTool('screen_us_stocks', { marketCapOperator: 'above', marketCapValue: '10B' }),
      /Unknown market cap condition/,
    );
    await assert.rejects(
      callMcpTool('screen_us_stocks', { marketCapOperator: 'gt', marketCapValue: 'huge' }),
      /is not a number/,
    );
    await assert.rejects(
      callMcpTool('screen_us_stocks', { marketCapOperator: 'between', marketCapValue: '10B' }),
      /both a From and a To/,
    );
  });
});

test('the guide is one source of truth with the page', async () => {
  const { BACKTESTER_GUIDE_SECTIONS } = await import('../lib/backtesterGuide.ts');
  const guide = (await callMcpTool('get_us_backtest_guide', {})) as Record<string, unknown>;
  for (const section of BACKTESTER_GUIDE_SECTIONS) {
    assert.equal(guide[section.id], section.body);
  }
  assert.ok(Array.isArray(guide.workflow));
  assert.equal((guide.limits as { maxSelectedSymbols: number }).maxSelectedSymbols, 500);
  assert.match(String(guide.example), /^strategy /m);

  const one = (await callMcpTool('get_us_backtest_guide', { section: 'limits' })) as Record<
    string,
    unknown
  >;
  assert.deepEqual(Object.keys(one), ['limits']);
});

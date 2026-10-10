import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import type {
  FinancialsPending,
  FinancialsReady,
  FinancialsUnavailable,
  SecStatementsDocument,
  TradingViewHistoryDocument,
} from '../types/financials.ts';

// `redis` is imported at module scope by the cache and the admission store. Every handler here
// gets an in-memory admission store and a Map-backed cache, so the real client is never built.
const REDIS_STUB = `data:text/javascript,${encodeURIComponent(
  "export const createClient = () => { throw new Error('Redis is not used by these tests.'); };",
)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') return { shortCircuit: true, url: 'data:text/javascript,' };
    if (specifier === 'redis') return { shortCircuit: true, url: REDIS_STUB };
    if (specifier.startsWith('@/')) {
      return {
        shortCircuit: true,
        url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
      };
    }
    return nextResolve(specifier, context);
  },
});

const SCANNER_URL = 'http://scanner.test';
const SUPABASE_URL = 'http://supabase.test';
const START = Date.parse('2026-10-09T14:00:00Z');
const MINUTE = 60_000;

const originalEnv = {
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
  SCANNER_URL: process.env.SCANNER_URL,
  REDIS_URL: process.env.REDIS_URL,
  KUBERNETES_SERVICE_HOST: process.env.KUBERNETES_SERVICE_HOST,
};
process.env.SUPABASE_URL = SUPABASE_URL;
process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable-test-key';
delete process.env.SCANNER_URL;
delete process.env.REDIS_URL;
delete process.env.KUBERNETES_SERVICE_HOST;

// GoTrue: one account per test, so the per-account limits never leak between tests.
const userIdByToken = new Map<string, string>();
let accountCount = 0;
const signIn = (): string => {
  accountCount += 1;
  const token = `session-${accountCount}`;
  userIdByToken.set(token, `00000000-0000-4000-8000-${String(accountCount).padStart(12, '0')}`);
  return token;
};

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const request = new Request(input, init);
  if (!request.url.startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
    throw new Error(`Unexpected network call to ${request.url}`);
  }
  const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  if (token === 'gotrue-down') {
    return Response.json({ message: 'upstream connect error' }, { status: 503 });
  }
  const userId = userIdByToken.get(token);
  return userId
    ? Response.json({ id: userId, aud: 'authenticated', role: 'authenticated' })
    : Response.json({ code: 401, error_code: 'bad_jwt', msg: 'invalid JWT' }, { status: 401 });
}) as typeof fetch;

after(() => {
  globalThis.fetch = originalFetch;
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const { FINANCIALS_SCHEMA_VERSION } = await import(
  '../../../packages/scanner-core/src/financials/document.ts'
);
const { createFinancialsHandler } = await import('../lib/financials-service.ts');
const { createDistributedAdmission } = await import('../lib/distributed-admission.ts');
const { createRedisJsonCache } = await import('../lib/redis-cache.ts');
type FinancialsFetch = import('../lib/financials-service.ts').FinancialsFetch;

// ---------------------------------------------------------------------------------------------
// Fixtures: AAOI's FY2025 10-K (accession 0001437749-26-005875, filed 2026-02-26) and the same
// years from TradingView's `total_revenue_fy_h` / `net_income_fy_h`, checked on 2026-10-09.
// ---------------------------------------------------------------------------------------------

const AAOI_STATEMENTS: SecStatementsDocument = {
  schemaVersion: 1,
  source: 'sec-statements',
  cik: '0001158114',
  entityName: 'APPLIED OPTOELECTRONICS, INC.',
  currency: 'USD',
  periods: {
    annual: [
      {
        id: 'FY2025',
        fiscalYear: 2025,
        fiscalPeriod: 'FY',
        start: '2025-01-01',
        end: '2025-12-31',
        form: '10-K',
        accession: '0001437749-26-005875',
        filed: '2026-02-26',
      },
    ],
    quarterly: [],
  },
  statements: {
    income: [
      {
        id: 'total-revenue',
        label: 'Total revenue',
        parentId: null,
        unit: 'currency',
        annual: [455_715_000],
        quarterly: [],
        quarterlyDerivation: [],
        trailing: null,
        concepts: ['us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax'],
      },
      {
        id: 'net-income',
        label: 'Net income',
        parentId: null,
        unit: 'currency',
        annual: [-38_228_000],
        quarterly: [],
        quarterlyDerivation: [],
        trailing: null,
        concepts: ['us-gaap:NetIncomeLoss'],
      },
    ],
    balance: [],
    'cash-flow': [],
  },
  sharesOutstanding: [],
};

const AAOI_TRADINGVIEW: TradingViewHistoryDocument = {
  schemaVersion: 1,
  source: 'tradingview',
  ticker: 'NASDAQ:AAOI',
  currency: 'USD',
  annualPeriods: [2023, 2024, 2025],
  quarterlyPeriods: [],
  annual: {
    'total-revenue': [217_646_000, 249_365_000, 455_715_000],
    'net-income': [-56_048_000, -186_733_000, -38_228_000],
  },
  quarterly: {},
  earnings: [],
  revenues: [],
  scalars: {},
  earningsReleaseDate: null,
  earningsReleaseNextDate: null,
};

const readyAnswer = (
  symbol: string,
  overrides: Partial<FinancialsReady> = {},
): FinancialsReady => ({
  status: 'ready',
  symbol,
  ticker: `NASDAQ:${symbol}`,
  viewKind: 'company',
  cik: '0001158114',
  multiClassIssuer: false,
  statementSource: 'sec',
  sections: { statements: 'ready', tradingview: 'ready' },
  refreshing: false,
  statements: AAOI_STATEMENTS,
  tradingview: AAOI_TRADINGVIEW,
  ...overrides,
});

const pendingAnswer = (symbol: string): FinancialsPending => ({
  status: 'pending',
  symbol,
  sections: { statements: 'pending', tradingview: 'pending' },
  retryAfterMs: 2_000,
});

/** The scanner splices stored documents into its text, so the spacing is not `JSON.stringify`'s. */
const scannerText = (value: unknown) => JSON.stringify(value, null, 1);

const scannerJson = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(scannerText(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

// ---------------------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------------------

type ScannerReply = (symbol: string, signal: AbortSignal) => Response | Promise<Response>;

const createScanner = (reply: ScannerReply) => {
  const calls: string[] = [];
  const fetch: FinancialsFetch = async (url, init) => {
    assert.equal(`${url.origin}${url.pathname}`, `${SCANNER_URL}/financials`);
    const symbol = url.searchParams.get('symbol') ?? '';
    calls.push(symbol);
    return reply(symbol, init.signal as AbortSignal);
  };
  return { calls, fetch };
};

/** A Redis double behind the real `createRedisJsonCache`, so entries go through JSON as in prod. */
const createSharedCache = () => {
  const store = new Map<string, string>();
  const cache = createRedisJsonCache(async () => ({
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    },
  }));
  return { cache, store };
};

const createHarness = (
  reply: ScannerReply,
  shared: ReturnType<typeof createSharedCache> = createSharedCache(),
  clock = { now: START },
) => {
  const scanner = createScanner(reply);
  const admission = createDistributedAdmission({
    getRedisUrl: () => '',
    isKubernetesRuntime: () => false,
    now: () => clock.now,
  });
  const handler = createFinancialsHandler({
    admission,
    cache: shared.cache,
    fetch: scanner.fetch,
    now: () => clock.now,
    scannerUrl: SCANNER_URL,
    timeoutMs: 50,
  });
  return { clock, handler, scanner, shared };
};

const requestFinancials = (
  handler: (request: Request) => Promise<Response>,
  symbol: string | null,
  token: string | null,
  headers: Record<string, string> = {},
) => {
  const url = new URL('http://localhost/api/financials');
  if (symbol !== null) url.searchParams.set('symbol', symbol);
  return handler(
    new Request(url, {
      headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...headers },
    }),
  );
};

const assertNoStore = (response: Response) =>
  assert.equal(response.headers.get('cache-control'), 'private, no-store');

const readError = async (response: Response) =>
  ((await response.json()) as { error: { code: string; message: string } }).error;

/**
 * Settles only when the handler's 50 ms timeout aborts the request. `AbortSignal.timeout` does
 * not hold the event loop open (a server's listening socket does), so this timer stands in.
 */
const hangUntilAborted: ScannerReply = (_symbol, signal) =>
  new Promise<Response>((_resolve, reject) => {
    const keepAlive = setTimeout(() => {}, 10_000);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(keepAlive);
        reject(signal.reason);
      },
      { once: true },
    );
  });

// ---------------------------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------------------------

test('a request without a bearer token is refused before anything else runs', async () => {
  const { handler, scanner } = createHarness(() => scannerJson(readyAnswer('AAOI')));
  const response = await requestFinancials(handler, 'STOCK:AAOI', null);

  assert.equal(response.status, 401);
  assertNoStore(response);
  assert.deepEqual(await readError(response), {
    code: 'UNAUTHENTICATED',
    message: 'Log in to see financials.',
  });
  assert.deepEqual(scanner.calls, []);
});

test('a token GoTrue rejects gets 401, an unreachable GoTrue gets 503', async () => {
  const { handler, scanner } = createHarness(() => scannerJson(readyAnswer('AAOI')));

  const rejected = await requestFinancials(handler, 'STOCK:AAOI', 'forged-token');
  assert.equal(rejected.status, 401);
  assertNoStore(rejected);
  assert.equal(
    (await readError(rejected)).message,
    'Your session expired. Log in again to see financials.',
  );

  const down = await requestFinancials(handler, 'STOCK:AAOI', 'gotrue-down');
  assert.equal(down.status, 503);
  assert.equal(down.headers.get('retry-after'), '30');
  assertNoStore(down);

  assert.deepEqual(scanner.calls, []);
});

test('a deployment without Supabase settings answers 503, not 401', async () => {
  const { handler } = createHarness(() => scannerJson(readyAnswer('AAOI')));
  const token = signIn();
  delete process.env.SUPABASE_URL;
  try {
    const response = await requestFinancials(handler, 'STOCK:AAOI', token);
    assert.equal(response.status, 503);
    assertNoStore(response);
  } finally {
    process.env.SUPABASE_URL = SUPABASE_URL;
  }
});

// ---------------------------------------------------------------------------------------------
// Symbols
// ---------------------------------------------------------------------------------------------

test('only the stocks venue reaches the scanner', async () => {
  const { handler, scanner } = createHarness(() => scannerJson(readyAnswer('AAOI')));
  const token = signIn();

  // `getSymbolVenue` reads a bare key as Binance spot, so `AAPL` without `STOCK:` is not a stock.
  for (const chartKey of [
    'BTCUSDT',
    'INDEX:^GSPC',
    'FOREX:EURUSD',
    'AAPL',
    'BINANCE:BTCUSDT/ETHUSDT',
  ]) {
    const response = await requestFinancials(handler, chartKey, token);
    assert.equal(response.status, 200, chartKey);
    assertNoStore(response);
    const body = (await response.json()) as FinancialsUnavailable;
    assert.deepEqual(body, {
      status: 'unavailable',
      symbol: chartKey,
      reason: 'unsupported-instrument',
    });
  }
  assert.deepEqual(scanner.calls, []);
});

test('a stock key that cannot be a directory symbol is not listed', async () => {
  const { handler, scanner } = createHarness(() => scannerJson(readyAnswer('AAOI')));
  const response = await requestFinancials(handler, 'STOCK:RELIANCE.NS', signIn());

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: 'unavailable',
    symbol: 'STOCK:RELIANCE.NS',
    reason: 'not-listed',
  });
  assert.deepEqual(scanner.calls, []);
});

test('a missing or oversized symbol is a 400', async () => {
  const { handler } = createHarness(() => scannerJson(readyAnswer('AAOI')));
  const token = signIn();

  for (const symbol of [null, '  ', `STOCK:${'A'.repeat(60)}`]) {
    const response = await requestFinancials(handler, symbol, token);
    assert.equal(response.status, 400);
    assertNoStore(response);
  }
});

// ---------------------------------------------------------------------------------------------
// Pass-through, caching and ETags
// ---------------------------------------------------------------------------------------------

test('a ready answer is passed through byte for byte and served from cache for 10 minutes', async () => {
  const { clock, handler, scanner, shared } = createHarness((symbol) =>
    scannerJson(
      readyAnswer(symbol, { ticker: 'NYSE:BRK.B', cik: '0001067983', multiClassIssuer: true }),
    ),
  );
  const token = signIn();

  const first = await requestFinancials(handler, 'STOCK:BRK-B', token);
  assert.equal(first.status, 200);
  assertNoStore(first);
  assert.equal(first.headers.get('x-financials-stale'), null);
  const etag = first.headers.get('etag');
  assert.match(etag ?? '', /^"[A-Za-z0-9_-]{43}"$/);
  const text = await first.text();
  assert.equal(
    text,
    scannerText(
      readyAnswer('BRK.B', { ticker: 'NYSE:BRK.B', cik: '0001067983', multiClassIssuer: true }),
    ),
  );
  // The chart's dash class share is asked for in the directory's dot form.
  assert.deepEqual(scanner.calls, ['BRK.B']);
  assert.deepEqual(
    [...shared.store.keys()],
    [`procharting:v1:financials:v${FINANCIALS_SCHEMA_VERSION}:BRK.B`],
  );

  clock.now += 9 * MINUTE;
  const cached = await requestFinancials(handler, 'STOCK:BRK-B', token);
  assert.equal(cached.status, 200);
  assert.equal(cached.headers.get('etag'), etag);
  assert.equal(await cached.text(), text);
  assert.deepEqual(scanner.calls, ['BRK.B']);

  clock.now += 2 * MINUTE;
  const refreshed = await requestFinancials(handler, 'STOCK:BRK-B', token);
  assert.equal(refreshed.status, 200);
  assert.deepEqual(scanner.calls, ['BRK.B', 'BRK.B']);
});

test('a copy cached under an older document schema version is never served', async () => {
  // A cached body skips the contract check a scanner answer gets, so the version is in the key.
  const shared = createSharedCache();
  await shared.cache.set(
    `financials:v${FINANCIALS_SCHEMA_VERSION - 1}:AAOI`,
    { body: '{"status":"ready"}', etag: '"old"', fetchedAt: START - MINUTE, settled: true },
    7 * 24 * 60 * MINUTE,
  );
  const { handler, scanner } = createHarness((symbol) => scannerJson(readyAnswer(symbol)), shared);
  const response = await requestFinancials(handler, 'STOCK:AAOI', signIn());

  assert.equal(response.status, 200);
  assert.notEqual(response.headers.get('etag'), '"old"');
  assert.equal(await response.text(), scannerText(readyAnswer('AAOI')));
  assert.deepEqual(scanner.calls, ['AAOI']);
});

test('If-None-Match with the current ETag answers 304 without a body', async () => {
  const { handler } = createHarness((symbol) => scannerJson(readyAnswer(symbol)));
  const token = signIn();

  const first = await requestFinancials(handler, 'STOCK:AAOI', token);
  const etag = first.headers.get('etag') ?? '';
  await first.arrayBuffer();

  for (const ifNoneMatch of [etag, `W/${etag}`, `"stale-tag", ${etag}`, '*']) {
    const revalidated = await requestFinancials(handler, 'STOCK:AAOI', token, {
      'if-none-match': ifNoneMatch,
    });
    assert.equal(revalidated.status, 304, ifNoneMatch);
    assert.equal(revalidated.headers.get('etag'), etag);
    assertNoStore(revalidated);
    assert.equal(await revalidated.text(), '');
  }

  const changed = await requestFinancials(handler, 'STOCK:AAOI', token, {
    'if-none-match': '"an-older-version"',
  });
  assert.equal(changed.status, 200);
  assert.equal(((await changed.json()) as FinancialsReady).symbol, 'AAOI');
});

test('a 202 is passed through with Retry-After and never cached', async () => {
  const { handler, scanner, shared } = createHarness((symbol) =>
    scannerJson(pendingAnswer(symbol), 202, { 'retry-after': '2' }),
  );
  const token = signIn();

  for (let poll = 1; poll <= 3; poll += 1) {
    const response = await requestFinancials(handler, 'STOCK:AAOI', token);
    assert.equal(response.status, 202);
    assert.equal(response.headers.get('retry-after'), '2');
    assert.equal(response.headers.get('etag'), null);
    assertNoStore(response);
    assert.deepEqual(await response.json(), pendingAnswer('AAOI'));
  }
  assert.deepEqual(scanner.calls, ['AAOI', 'AAOI', 'AAOI']);
  assert.equal(shared.store.size, 0);
});

test('a ready answer with a pending section is never served as fresh', async () => {
  let tradingviewDone = false;
  const { handler, scanner } = createHarness((symbol) =>
    scannerJson(
      tradingviewDone
        ? readyAnswer(symbol)
        : readyAnswer(symbol, {
            sections: { statements: 'ready', tradingview: 'pending' },
            tradingview: null,
          }),
    ),
  );
  const token = signIn();

  const partial = (await (
    await requestFinancials(handler, 'STOCK:AAOI', token)
  ).json()) as FinancialsReady;
  assert.equal(partial.sections.tradingview, 'pending');

  tradingviewDone = true;
  const complete = (await (
    await requestFinancials(handler, 'STOCK:AAOI', token)
  ).json()) as FinancialsReady;
  assert.deepEqual(complete.tradingview, AAOI_TRADINGVIEW);
  assert.deepEqual(scanner.calls, ['AAOI', 'AAOI']);

  // Now settled: the third request is a cache hit.
  await (await requestFinancials(handler, 'STOCK:AAOI', token)).arrayBuffer();
  assert.deepEqual(scanner.calls, ['AAOI', 'AAOI']);
});

/** AAOI's Q2 2026 period end and the latest settled session, as the scanner reads them. */
const AAOI_PRICES = {
  symbol: 'AAOI',
  closes: [{ asOf: '2026-06-30', date: '2026-06-30', close: 148.16 }],
  latest: { date: '2026-10-08', close: 105.9 },
};

test('the prices section is optional, and passed through byte for byte when present', async () => {
  const { handler, scanner } = createHarness((symbol) =>
    scannerJson(
      readyAnswer(symbol, {
        sections: { statements: 'ready', tradingview: 'ready', prices: 'ready' },
        prices: AAOI_PRICES,
      }),
    ),
  );
  const token = signIn();
  const response = await requestFinancials(handler, 'STOCK:AAOI', token);
  assert.equal(response.status, 200);
  assert.equal(
    await response.text(),
    scannerText(
      readyAnswer('AAOI', {
        sections: { statements: 'ready', tradingview: 'ready', prices: 'ready' },
        prices: AAOI_PRICES,
      }),
    ),
  );
  // Settled: the second request is a cache hit.
  await (await requestFinancials(handler, 'STOCK:AAOI', token)).arrayBuffer();
  assert.deepEqual(scanner.calls, ['AAOI']);
});

test('a prices section outside the four states breaks the contract: 502', async () => {
  for (const prices of ['loading', null, 1]) {
    const { handler, shared } = createHarness((symbol) =>
      scannerJson(
        readyAnswer(symbol, {
          sections: { statements: 'ready', tradingview: 'ready', prices } as never,
        }),
      ),
    );
    const response = await requestFinancials(handler, 'STOCK:AAOI', signIn());
    assert.equal(response.status, 502, String(prices));
    assert.equal(shared.store.size, 0);
  }
});

test('prices pending is not settled: the next request reaches the scanner', async () => {
  // The prices read ran out of its time budget; served fresh for 10 minutes, the Statistics tab
  // would show its price rows empty until the copy expired.
  let pricesDone = false;
  const { handler, scanner } = createHarness((symbol) =>
    scannerJson(
      readyAnswer(symbol, {
        sections: {
          statements: 'ready',
          tradingview: 'ready',
          prices: pricesDone ? 'ready' : 'pending',
        },
        prices: pricesDone ? AAOI_PRICES : null,
      }),
    ),
  );
  const token = signIn();
  const partial = (await (
    await requestFinancials(handler, 'STOCK:AAOI', token)
  ).json()) as FinancialsReady;
  assert.equal(partial.sections.prices, 'pending');

  pricesDone = true;
  const complete = (await (
    await requestFinancials(handler, 'STOCK:AAOI', token)
  ).json()) as FinancialsReady;
  assert.deepEqual(complete.prices, AAOI_PRICES);
  assert.deepEqual(scanner.calls, ['AAOI', 'AAOI']);
});

test('prices failed, unavailable or absent is settled and cached', async () => {
  for (const prices of ['failed', 'unavailable', undefined] as const) {
    const { handler, scanner } = createHarness((symbol) =>
      scannerJson(
        readyAnswer(symbol, {
          sections: { statements: 'ready', tradingview: 'ready', prices },
          ...(prices === undefined ? {} : { prices: null }),
        }),
      ),
    );
    const token = signIn();
    for (let request = 0; request < 2; request += 1) {
      const response = await requestFinancials(handler, 'STOCK:AAOI', token);
      assert.equal(response.status, 200, String(prices));
      await response.arrayBuffer();
    }
    assert.deepEqual(scanner.calls, ['AAOI'], String(prices));
  }
});

test('a settled "no data" answer is cached like a ready one', async () => {
  const noData: FinancialsUnavailable = { status: 'unavailable', symbol: 'SPY', reason: 'no-data' };
  const { handler, scanner } = createHarness(() => scannerJson(noData));
  const token = signIn();

  for (let request = 0; request < 2; request += 1) {
    const response = await requestFinancials(handler, 'STOCK:SPY', token);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), noData);
  }
  assert.deepEqual(scanner.calls, ['SPY']);
});

// ---------------------------------------------------------------------------------------------
// Scanner failures
// ---------------------------------------------------------------------------------------------

test('a scanner timeout serves the stale Redis copy another instance stored', async () => {
  const shared = createSharedCache();
  const clock = { now: START };
  const writer = createHarness((symbol) => scannerJson(readyAnswer(symbol)), shared, clock);
  const token = signIn();
  const original = await requestFinancials(writer.handler, 'STOCK:AAOI', token);
  const originalText = await original.text();

  // A second instance: empty in-process cache, same Redis, the copy now 2 days old.
  clock.now += 2 * 24 * 60 * MINUTE;
  const reader = createHarness(hangUntilAborted, shared, clock);
  const response = await requestFinancials(reader.handler, 'STOCK:AAOI', token);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-financials-stale'), '1');
  assert.equal(response.headers.get('etag'), original.headers.get('etag'));
  assertNoStore(response);
  assert.equal(await response.text(), originalText);
  assert.deepEqual(reader.scanner.calls, ['AAOI']);
});

test('a scanner failure without any copy is a 502', async () => {
  const token = signIn();
  for (const reply of [
    hangUntilAborted,
    () => new Response('upstream exploded', { status: 500 }),
    () => {
      throw new TypeError('fetch failed');
    },
    // Breaks the contract: a ready answer for another symbol.
    () => scannerJson(readyAnswer('AAPL')),
    // Breaks the contract: `statementSource: 'sec'` without the SEC document.
    (symbol: string) => scannerJson(readyAnswer(symbol, { statements: null })),
    // Breaks the contract: a 200 carrying a pending body.
    (symbol: string) => scannerJson(pendingAnswer(symbol)),
  ] satisfies ScannerReply[]) {
    const { handler, shared } = createHarness(reply);
    const response = await requestFinancials(handler, 'STOCK:AAOI', token);
    assert.equal(response.status, 502);
    assertNoStore(response);
    assert.equal((await readError(response)).code, 'UNAVAILABLE');
    assert.equal(shared.store.size, 0);
  }
});

test("the scanner's own 503 (worker down) keeps its Retry-After", async () => {
  const { handler } = createHarness(() =>
    scannerJson({ error: 'The financials worker is not running.' }, 503, { 'retry-after': '30' }),
  );
  const response = await requestFinancials(handler, 'STOCK:AAOI', signIn());

  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), '30');
  assertNoStore(response);
});

test('a copy older than 7 days is not served', async () => {
  const shared = createSharedCache();
  const clock = { now: START };
  const writer = createHarness((symbol) => scannerJson(readyAnswer(symbol)), shared, clock);
  const token = signIn();
  await (await requestFinancials(writer.handler, 'STOCK:AAOI', token)).arrayBuffer();

  clock.now += 7 * 24 * 60 * MINUTE;
  const reader = createHarness(hangUntilAborted, shared, clock);
  const response = await requestFinancials(reader.handler, 'STOCK:AAOI', token);
  assert.equal(response.status, 502);
});

// ---------------------------------------------------------------------------------------------
// Per-account limits
// ---------------------------------------------------------------------------------------------

test('an account gets 120 requests a minute, cached answers included', async () => {
  const { clock, handler } = createHarness((symbol) => scannerJson(readyAnswer(symbol)));
  const token = signIn();
  const otherToken = signIn();

  for (let request = 1; request <= 120; request += 1) {
    const response = await requestFinancials(handler, 'STOCK:AAOI', token);
    assert.equal(response.status, 200, `request ${request}`);
    await response.arrayBuffer();
  }
  const limited = await requestFinancials(handler, 'STOCK:AAOI', token);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assertNoStore(limited);
  assert.equal((await readError(limited)).code, 'RATE_LIMITED');

  // Per account, not global.
  assert.equal((await requestFinancials(handler, 'STOCK:AAOI', otherToken)).status, 200);

  clock.now += MINUTE;
  assert.equal((await requestFinancials(handler, 'STOCK:AAOI', token)).status, 200);
});

test('an account may have 30 symbols pending; the 31st is refused before the scanner queues it', async () => {
  const stored = new Set(['AAPL']);
  const { clock, handler, scanner } = createHarness((symbol) =>
    stored.has(symbol) ? scannerJson(readyAnswer(symbol)) : scannerJson(pendingAnswer(symbol), 202),
  );
  const token = signIn();
  const pendingSymbols = Array.from(
    { length: 30 },
    (_, index) => `P${String(index).padStart(2, '0')}`,
  );

  for (const symbol of pendingSymbols) {
    assert.equal((await requestFinancials(handler, `STOCK:${symbol}`, token)).status, 202, symbol);
  }
  // Polling a symbol that is already counted takes no new slot.
  assert.equal((await requestFinancials(handler, 'STOCK:P00', token)).status, 202);

  const refused = await requestFinancials(handler, 'STOCK:NEW31', token);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('retry-after'), '60');
  assertNoStore(refused);
  assert.equal(scanner.calls.includes('NEW31'), false);

  // Another account has its own 30.
  assert.equal((await requestFinancials(handler, 'STOCK:NEW31', signIn())).status, 202);

  // The slots free up 10 minutes after they were taken.
  clock.now += 10 * MINUTE;
  assert.equal((await requestFinancials(handler, 'STOCK:NEW31', token)).status, 202);
});

test('a symbol the scanner answers right away does not use a pending slot', async () => {
  const { handler } = createHarness((symbol) =>
    symbol.startsWith('R')
      ? scannerJson(readyAnswer(symbol))
      : scannerJson(pendingAnswer(symbol), 202),
  );
  const token = signIn();

  // 40 distinct symbols the scanner already has, then a full set of 30 pending ones.
  for (let index = 0; index < 40; index += 1) {
    assert.equal((await requestFinancials(handler, `STOCK:R${index}`, token)).status, 200);
  }
  for (let index = 0; index < 30; index += 1) {
    assert.equal((await requestFinancials(handler, `STOCK:P${index}`, token)).status, 202);
  }
});

test('an admission store that cannot answer refuses with 503', async () => {
  const scanner = createScanner((symbol) => scannerJson(readyAnswer(symbol)));
  const handler = createFinancialsHandler({
    admission: { acquire: async () => ({ status: 'unavailable' }) },
    cache: createSharedCache().cache,
    fetch: scanner.fetch,
    scannerUrl: SCANNER_URL,
  });
  const response = await requestFinancials(handler, 'STOCK:AAOI', signIn());

  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), '30');
  assertNoStore(response);
  assert.deepEqual(scanner.calls, []);
});

// ---------------------------------------------------------------------------------------------
// The route module
// ---------------------------------------------------------------------------------------------

test('the route exports a Node, always-dynamic GET', async () => {
  const route = await import('../app/api/financials/route.ts');
  assert.equal(route.runtime, 'nodejs');
  assert.equal(route.dynamic, 'force-dynamic');
  assert.deepEqual(Object.keys(route).sort(), ['GET', 'dynamic', 'runtime']);

  const response = await route.GET(
    new Request('http://localhost/api/financials?symbol=STOCK:AAOI'),
  );
  assert.equal(response.status, 401);
  assertNoStore(response);

  // No SCANNER_URL in this process: the default handler fails closed after auth.
  const unconfigured = await route.GET(
    new Request('http://localhost/api/financials?symbol=STOCK:AAOI', {
      headers: { authorization: `Bearer ${signIn()}` },
    }),
  );
  assert.equal(unconfigured.status, 503);
  assertNoStore(unconfigured);
});

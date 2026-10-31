import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  findSecListing,
  isContactUserAgent,
  isMultiClassIssuer,
  listShareClassCandidates,
  parseRetryAfterMs,
  parseSecTickerMap,
  readSecFilerSummary,
  SecEdgarClient,
  SecRequestError,
  SecRequestGate,
  SecUnavailableError,
  type SecTickerMap,
} from '../src/sec-edgar.ts';

const fixtureDirectory = new URL('./fixtures/financials/', import.meta.url);
const readFixture = async (name: string): Promise<unknown> =>
  JSON.parse(await readFile(new URL(name, fixtureDirectory), 'utf8'));

const TEST_USER_AGENT = 'ProCharting tests tests@example.com';
const MINUTE_MS = 60_000;

/**
 * A clock that only moves when the client sleeps or the test moves it. Sleeps run one at a time
 * here, so advancing by each sleep's length is exact.
 */
const createFakeClock = (startMs = 1_000_000) => {
  let nowMs = startMs;
  const sleeps: number[] = [];
  return {
    now: () => nowMs,
    advance: (ms: number) => {
      nowMs += ms;
    },
    sleeps,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      nowMs += ms;
    },
  };
};

interface RecordedRequest {
  url: string;
  at: number;
  userAgent: string | null;
}

const createStubFetch = (
  clock: { now: () => number },
  respond: (url: string, call: number) => Response | Promise<Response>,
) => {
  const requests: RecordedRequest[] = [];
  const stubFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    requests.push({ url, at: clock.now(), userAgent: headers.get('user-agent') });
    return respond(url, requests.length);
  }) as typeof fetch;
  return { stubFetch, requests };
};

const createClient = (
  clock: ReturnType<typeof createFakeClock>,
  respond: (url: string, call: number) => Response | Promise<Response>,
  overrides: { userAgent?: string | undefined; timeoutMs?: number } = {},
) => {
  const { stubFetch, requests } = createStubFetch(clock, respond);
  const warnings: string[] = [];
  const client = new SecEdgarClient({
    userAgent: 'userAgent' in overrides ? overrides.userAgent : TEST_USER_AGENT,
    spacingMs: 400,
    timeoutMs: overrides.timeoutMs ?? 20_000,
    fetch: stubFetch,
    now: clock.now,
    sleep: clock.sleep,
    warn: (message) => warnings.push(message),
  });
  return { client, requests, warnings };
};

const AAPL_CIK = '0000320193';

test('a User-Agent qualifies only when it names a contact', () => {
  assert.equal(isContactUserAgent(undefined), false);
  assert.equal(isContactUserAgent(''), false);
  assert.equal(isContactUserAgent('   '), false);
  // The app's corporate-events default is exactly what SEC asks clients not to send.
  assert.equal(isContactUserAgent('ProCharting/1.0'), false);
  assert.equal(isContactUserAgent('ProCharting ops@example.com'), true);
  assert.equal(isContactUserAgent('ProCharting https://procharting.example'), true);
});

test('without a contact User-Agent the client warns once and never calls SEC', async () => {
  const clock = createFakeClock();
  const { client, requests, warnings } = createClient(clock, () => Response.json({}), {
    userAgent: 'ProCharting/1.0',
  });
  assert.equal(client.enabled, false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /SEC_EDGAR_USER_AGENT/);

  for (const request of [
    () => client.fetchFilerSummary(AAPL_CIK),
    () => client.fetchCompanyFacts(AAPL_CIK),
    () => client.getTickerMap(),
  ]) {
    await assert.rejects(request(), (error: unknown) => {
      assert.ok(error instanceof SecUnavailableError);
      assert.equal(error.reason, 'disabled');
      assert.equal(error.retryAt, null);
      return true;
    });
  }
  assert.equal(requests.length, 0);
  assert.equal(client.requestsSent, 0);
  assert.equal(warnings.length, 1, 'the warning is logged once, not per request');
});

test('the gate hands concurrent callers distinct slots, spacingMs apart', async () => {
  const sleeps: number[] = [];
  const gate = new SecRequestGate({
    spacingMs: 400,
    now: () => 5_000,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  await Promise.all([gate.waitForSlot(), gate.waitForSlot(), gate.waitForSlot()]);
  assert.deepEqual(sleeps, [400, 800], 'the first caller goes at once');
});

test('requests through the client start at least 400 ms apart, and not later than needed', async () => {
  const clock = createFakeClock(0);
  const { client, requests } = createClient(clock, () => new Response(null, { status: 404 }));
  await client.fetchCompanyFacts(AAPL_CIK);
  clock.advance(100);
  await client.fetchCompanyFacts(AAPL_CIK);
  await client.fetchCompanyFacts(AAPL_CIK);
  clock.advance(5_000);
  await client.fetchCompanyFacts(AAPL_CIK);
  assert.deepEqual(
    requests.map((request) => request.at),
    [0, 400, 800, 5_800],
  );
  assert.deepEqual(clock.sleeps, [300, 400]);
  assert.equal(client.requestsSent, 4);
});

test('requests carry the User-Agent and the ten-digit CIK URLs', async () => {
  const clock = createFakeClock();
  const { client, requests } = createClient(clock, () => new Response(null, { status: 404 }));
  assert.equal(await client.fetchFilerSummary(AAPL_CIK), null, 'SEC has no such filer');
  assert.equal(await client.fetchCompanyFacts(AAPL_CIK), null, 'the filer has no XBRL data');
  assert.deepEqual(
    requests.map((request) => [request.url, request.userAgent]),
    [
      ['https://data.sec.gov/submissions/CIK0000320193.json', TEST_USER_AGENT],
      ['https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json', TEST_USER_AGENT],
    ],
  );
  await assert.rejects(client.fetchCompanyFacts('320193'), /ten-digit CIK/);
});

test('a 403 pauses every SEC request for 15 minutes and logs once', async () => {
  const clock = createFakeClock();
  const { client, requests, warnings } = createClient(clock, (url, call) =>
    call === 1
      ? new Response('Request Rate Threshold Exceeded', { status: 403 })
      : Response.json({}),
  );
  const openedAt = clock.now();
  await assert.rejects(client.fetchCompanyFacts(AAPL_CIK), (error: unknown) => {
    assert.ok(error instanceof SecUnavailableError);
    assert.equal(error.reason, 'forbidden');
    assert.equal(error.retryAt, openedAt + 15 * MINUTE_MS);
    return true;
  });
  assert.equal(warnings.length, 1);

  clock.advance(15 * MINUTE_MS - 1);
  await assert.rejects(client.fetchFilerSummary(AAPL_CIK), SecUnavailableError);
  await assert.rejects(client.getTickerMap(), SecUnavailableError);
  assert.equal(requests.length, 1, 'nothing reaches SEC while the circuit is open');
  assert.equal(warnings.length, 1, 'refused requests do not log again');

  clock.advance(1);
  assert.deepEqual(await client.fetchCompanyFacts(AAPL_CIK), {});
  assert.equal(requests.length, 2);
});

test('a 429 honours Retry-After in seconds', async () => {
  const clock = createFakeClock();
  const { client, requests } = createClient(clock, (url, call) =>
    call === 1
      ? new Response(null, { status: 429, headers: { 'retry-after': '30' } })
      : Response.json({ ok: true }),
  );
  const openedAt = clock.now();
  await assert.rejects(client.fetchCompanyFacts(AAPL_CIK), (error: unknown) => {
    assert.ok(error instanceof SecUnavailableError);
    assert.equal(error.reason, 'rate-limited');
    assert.equal(error.retryAt, openedAt + 30_000);
    return true;
  });
  clock.advance(29_999);
  await assert.rejects(client.fetchCompanyFacts(AAPL_CIK), SecUnavailableError);
  clock.advance(1);
  assert.deepEqual(await client.fetchCompanyFacts(AAPL_CIK), { ok: true });
  assert.equal(requests.length, 2);
});

test('a 503 without Retry-After pauses for 2 minutes; an HTTP-date Retry-After is honoured', async () => {
  const clock = createFakeClock(Date.parse('2026-10-09T12:00:00Z'));
  const { client } = createClient(clock, (url, call) => {
    if (call === 1) return new Response(null, { status: 503 });
    if (call === 2) {
      return new Response(null, {
        status: 503,
        headers: { 'retry-after': 'Fri, 09 Oct 2026 12:10:00 GMT' },
      });
    }
    return Response.json({});
  });
  await assert.rejects(client.fetchCompanyFacts(AAPL_CIK), (error: unknown) => {
    assert.ok(error instanceof SecUnavailableError);
    assert.equal(error.retryAt, Date.parse('2026-10-09T12:02:00Z'));
    return true;
  });
  clock.advance(2 * MINUTE_MS);
  await assert.rejects(client.fetchCompanyFacts(AAPL_CIK), (error: unknown) => {
    assert.ok(error instanceof SecUnavailableError);
    assert.equal(error.retryAt, Date.parse('2026-10-09T12:10:00Z'));
    return true;
  });
});

test('Retry-After parsing', () => {
  const now = Date.parse('2026-10-09T12:00:00Z');
  assert.equal(parseRetryAfterMs('120', now), 120_000);
  assert.equal(parseRetryAfterMs(' 0 ', now), 0);
  assert.equal(parseRetryAfterMs('Fri, 09 Oct 2026 12:01:00 GMT', now), 60_000);
  assert.equal(parseRetryAfterMs('Fri, 09 Oct 2026 11:00:00 GMT', now), 0, 'a past date');
  assert.equal(parseRetryAfterMs(null, now), null);
  assert.equal(parseRetryAfterMs('soon', now), null);
});

test('a 5xx fails its own request and pauses the ones after it for 5 minutes', async () => {
  const clock = createFakeClock();
  const { client, requests, warnings } = createClient(clock, (url, call) =>
    call === 1 ? new Response('bad gateway', { status: 502 }) : Response.json({ ok: true }),
  );
  const openedAt = clock.now();
  // The request that hit the error fails as a request: its symbol is charged for it.
  await assert.rejects(client.fetchFilerSummary(AAPL_CIK), (error: unknown) => {
    assert.ok(error instanceof SecRequestError);
    assert.equal(error.status, 502);
    return true;
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /SEC answered HTTP 502; pausing SEC requests for 300 s/);
  // The ones after it are refused uncounted until the pause ends.
  await assert.rejects(client.fetchCompanyFacts(AAPL_CIK), (error: unknown) => {
    assert.ok(error instanceof SecUnavailableError);
    assert.equal(error.reason, 'server-error');
    assert.equal(error.retryAt, openedAt + 5 * MINUTE_MS);
    return true;
  });
  assert.equal(requests.length, 1);
  clock.advance(5 * MINUTE_MS);
  assert.deepEqual(await client.fetchCompanyFacts(AAPL_CIK), { ok: true });
  assert.equal(warnings.length, 1, 'refused requests do not log again');
});

test('other HTTP errors fail the request without opening the circuit', async () => {
  const clock = createFakeClock();
  const { client, requests } = createClient(clock, (url, call) =>
    call === 1 ? new Response('oops', { status: 400 }) : new Response('not json', { status: 200 }),
  );
  await assert.rejects(client.fetchCompanyFacts(AAPL_CIK), (error: unknown) => {
    assert.ok(error instanceof SecRequestError);
    assert.equal(error.status, 400);
    return true;
  });
  await assert.rejects(client.fetchCompanyFacts(AAPL_CIK), (error: unknown) => {
    assert.ok(error instanceof SecRequestError);
    assert.match(error.message, /not JSON/);
    return true;
  });
  assert.equal(requests.length, 2, 'the second request was not held back');
});

const waitForAbort = (url: string, init: RequestInit | undefined): Promise<Response> =>
  new Promise((resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  });

test('a request that outlives the timeout fails as a timeout', async () => {
  const clock = createFakeClock();
  const client = new SecEdgarClient({
    userAgent: TEST_USER_AGENT,
    spacingMs: 400,
    timeoutMs: 25,
    fetch: ((input: string | URL | Request, init?: RequestInit) =>
      waitForAbort(String(input), init)) as typeof fetch,
    now: clock.now,
    sleep: clock.sleep,
    warn: () => {},
  });
  await assert.rejects(client.fetchCompanyFacts(AAPL_CIK), (error: unknown) => {
    assert.ok(error instanceof SecRequestError);
    assert.equal(error.status, null);
    assert.match(error.message, /timed out after 25 ms/);
    return true;
  });
  // An unresponsive SEC is not the filer's fault: the requests after it wait 5 minutes.
  await assert.rejects(client.fetchFilerSummary(AAPL_CIK), (error: unknown) => {
    assert.ok(error instanceof SecUnavailableError);
    assert.equal(error.reason, 'server-error');
    return true;
  });
});

test("a caller's abort rejects with the caller's reason", async () => {
  const clock = createFakeClock();
  const controller = new AbortController();
  const client = new SecEdgarClient({
    userAgent: TEST_USER_AGENT,
    spacingMs: 400,
    timeoutMs: 20_000,
    fetch: ((input: string | URL | Request, init?: RequestInit) => {
      queueMicrotask(() => controller.abort(new Error('worker stopping')));
      return waitForAbort(String(input), init);
    }) as typeof fetch,
    now: clock.now,
    sleep: clock.sleep,
  });
  await assert.rejects(client.fetchCompanyFacts(AAPL_CIK, controller.signal), /worker stopping/);
});

// ---------------------------------------------------------------------------------------------
// Ticker map and share classes
// ---------------------------------------------------------------------------------------------

/**
 * TradingView's type and typespecs for the tickers the fixture's filers list on an exchange, read
 * from its scanner on 2026-10-09: what `symbol_directory` holds for them. SOJC, SOJF and TBB are not
 * listed there at all.
 */
const DIRECTORY_TYPES = new Map<string, [string, string[]]>([
  ['BRK.A', ['stock', ['common']]],
  ['BRK.B', ['stock', ['common']]],
  ['GOOG', ['stock', ['common']]],
  ['GOOGL', ['stock', ['common']]],
  ['GOOGM', ['stock', ['preferred']]],
  ['GOOGN', ['stock', ['preferred']]],
  ['AAPL', ['stock', ['common']]],
  ['BAC', ['stock', ['common']]],
  ['JPM', ['stock', ['common']]],
  ['AMJB', ['fund', ['etf']]],
  ['VYLD', ['fund', ['etf']]],
  ['T', ['stock', ['common']]],
  ['SO', ['stock', ['common']]],
  ['SOJD', ['stock', ['preferred']]],
  ['SOJE', ['stock', ['preferred']]],
  ['SOMN', ['structured', ['']]],
  ['ASML', ['dr', ['']]],
  ['TSM', ['dr', ['']]],
  ['FCNCA', ['stock', ['common']]],
]);

/** The rule `selectCommonStockSymbols` applies to `symbol_directory`. */
const isDirectoryCommonStock = (symbol: string): boolean => {
  const listing = DIRECTORY_TYPES.get(symbol);
  if (!listing) return false;
  const [type, typespecs] = listing;
  return (type === 'stock' || type === 'dr') && !typespecs.includes('preferred');
};

const loadTickerMap = async (): Promise<SecTickerMap> =>
  parseSecTickerMap(await readFixture('sec-company-tickers-exchange.json'));

const detectMultiClass = (tickerMap: SecTickerMap, cik: string): boolean =>
  isMultiClassIssuer(listShareClassCandidates(tickerMap, cik), isDirectoryCommonStock);

test('the ticker map resolves directory symbols to CIKs and skips unusable rows', async () => {
  const tickerMap = await loadTickerMap();
  assert.deepEqual(findSecListing(tickerMap, 'BRK.B'), {
    cik: '0001067983',
    name: 'BERKSHIRE HATHAWAY INC',
    ticker: 'BRK-B',
    exchange: 'NYSE',
  });
  assert.equal(findSecListing(tickerMap, 'BRK.A')?.cik, '0001067983');
  assert.equal(findSecListing(tickerMap, 'GOOG')?.cik, '0001652044');
  assert.equal(findSecListing(tickerMap, 'AAOI')?.cik, '0001158114');
  assert.equal(findSecListing(tickerMap, 'TSM')?.cik, '0001046179');
  assert.equal(findSecListing(tickerMap, 'ASMLF')?.exchange, 'OTC');
  assert.equal(findSecListing(tickerMap, 'NVDA'), null, 'not in the trimmed fixture');
  // EBR Systems is listed twice: as `EBRCZ` on OTC and as `NONE.` with no exchange, which is
  // not a ticker anyone can chart.
  assert.deepEqual(
    tickerMap.byCik.get('0001347123')?.map((listing) => listing.ticker),
    ['EBRCZ'],
  );
  assert.equal(tickerMap.byTicker.has('NONE.'), false);
  assert.equal(tickerMap.byCik.get('0000070858')?.length, 17, 'BAC and its 16 preferreds');
  assert.throws(() => parseSecTickerMap({ data: [] }), /unexpected shape/);
  assert.throws(() =>
    parseSecTickerMap({ fields: ['cik', 'name', 'ticker', 'exchange'], data: [] }),
  );
});

test('share-class candidates drop what the ticker itself rules out', async () => {
  const tickerMap = await loadTickerMap();
  assert.deepEqual(listShareClassCandidates(tickerMap, '0001067983'), ['BRK.B', 'BRK.A']);
  // GOOGM and GOOGN carry Nasdaq's preferred codes (M, N).
  assert.deepEqual(listShareClassCandidates(tickerMap, '0001652044'), ['GOOGL', 'GOOG']);
  // Every BAC-P*, BML-P* and MER-PK is a preferred; BACRP trades OTC.
  assert.deepEqual(listShareClassCandidates(tickerMap, '0000070858'), ['BAC']);
  // The ticker alone cannot rule these out: JPM's ETNs, AT&T's note, Southern's junior notes.
  assert.deepEqual(listShareClassCandidates(tickerMap, '0000019617'), ['JPM', 'AMJB', 'VYLD']);
  assert.deepEqual(listShareClassCandidates(tickerMap, '0000732717'), ['T', 'TBB']);
  assert.deepEqual(listShareClassCandidates(tickerMap, '0000092122'), [
    'SO',
    'SOJC',
    'SOJD',
    'SOJE',
    'SOJF',
    'SOMN',
  ]);
  // The OTC ordinary share and the OTC class B are not exchange listings.
  assert.deepEqual(listShareClassCandidates(tickerMap, '0000937966'), ['ASML']);
  assert.deepEqual(listShareClassCandidates(tickerMap, '0000798941'), ['FCNCA']);
  assert.deepEqual(listShareClassCandidates(tickerMap, '0009999999'), []);
});

test('multi-class issuers: BRK and GOOGL yes; AAPL, BAC, JPM, T, SO and ADRs no', async () => {
  const tickerMap = await loadTickerMap();
  assert.equal(detectMultiClass(tickerMap, '0001067983'), true, 'BRK.A and BRK.B');
  assert.equal(detectMultiClass(tickerMap, '0001652044'), true, 'GOOGL and GOOG');
  assert.equal(detectMultiClass(tickerMap, '0000320193'), false, 'AAPL');
  assert.equal(detectMultiClass(tickerMap, '0000070858'), false, 'BAC and preferreds');
  assert.equal(detectMultiClass(tickerMap, '0000019617'), false, 'JPM and its ETNs');
  assert.equal(detectMultiClass(tickerMap, '0000732717'), false, 'T and a note');
  assert.equal(detectMultiClass(tickerMap, '0000092122'), false, 'SO and junior notes');
  assert.equal(detectMultiClass(tickerMap, '0000937966'), false, 'ASML and its OTC ordinary');
  assert.equal(detectMultiClass(tickerMap, '0001046179'), false, 'TSM');
});

test('the ticker map is fetched once a day and a failed refresh keeps the previous map', async () => {
  const clock = createFakeClock();
  const payload = await readFixture('sec-company-tickers-exchange.json');
  let failing = false;
  const { client, requests } = createClient(clock, (url) => {
    assert.equal(url, 'https://www.sec.gov/files/company_tickers_exchange.json');
    return failing ? new Response('down', { status: 502 }) : Response.json(payload);
  });

  const first = await client.getTickerMap();
  assert.equal(findSecListing(first, 'AAPL')?.cik, '0000320193');
  clock.advance(24 * 60 * MINUTE_MS - 1);
  assert.equal(await client.getTickerMap(), first);
  assert.equal(requests.length, 1, 'a fresh map is not fetched again');

  clock.advance(1);
  failing = true;
  assert.equal(await client.getTickerMap(), first, 'the stale map keeps serving');
  assert.equal(requests.length, 2);
  clock.advance(60 * MINUTE_MS - 1);
  await client.getTickerMap();
  assert.equal(requests.length, 2, 'the retry waits an hour');
  clock.advance(1);
  failing = false;
  const refreshed = await client.getTickerMap();
  assert.notEqual(refreshed, first);
  assert.equal(requests.length, 3);
});

test('a first ticker map fetch that fails is an error', async () => {
  const clock = createFakeClock();
  const { client } = createClient(clock, () => new Response('down', { status: 502 }));
  await assert.rejects(client.getTickerMap(), SecRequestError);
});

// ---------------------------------------------------------------------------------------------
// Submissions
// ---------------------------------------------------------------------------------------------

test("the latest periodic filing is AAPL's 10-Q for the quarter ended 2026-06-27", async () => {
  const submissions = await readFixture('sec-submissions-aapl.json');
  // Newest first, the list opens with Form 4s, 144s and an 8-K/A before the 10-Q.
  assert.deepEqual(readSecFilerSummary(AAPL_CIK, submissions), {
    cik: AAPL_CIK,
    entityName: 'Apple Inc.',
    latestPeriodicFiling: {
      accession: '0000320193-26-000020',
      form: '10-Q',
      filed: '2026-07-31',
      reportDate: '2026-06-27',
    },
    // The fixture keeps no `primaryDocument` or `isInlineXBRL` column.
    quarterlyReports: [],
  });
});

test('a 20-F filer has no periodic filing, and its 20-F does not count as one', async () => {
  const submissions = await readFixture('sec-submissions-tsm.json');
  const summary = readSecFilerSummary('0001046179', submissions);
  assert.equal(summary.entityName, 'TAIWAN SEMICONDUCTOR MANUFACTURING CO LTD');
  assert.equal(summary.latestPeriodicFiling, null);
});

test('the latest filing is chosen by filing date, and malformed rows are skipped', () => {
  const summary = readSecFilerSummary('0000000001', {
    name: 'Example',
    filings: {
      recent: {
        accessionNumber: ['a-3', 'a-2', 'a-1', 'a-0'],
        filingDate: ['2026-05-01', '2026-08-01', 'not a date', '2026-08-01'],
        reportDate: ['2026-03-31', '', '2026-06-30', '2026-06-30'],
        form: ['10-Q', '10-K/A', '10-Q', '10-Q'],
      },
    },
  });
  assert.deepEqual(summary.latestPeriodicFiling, {
    accession: 'a-2',
    form: '10-K/A',
    filed: '2026-08-01',
    reportDate: null,
  });
  assert.throws(() => readSecFilerSummary('0000000001', { filings: {} }), /filings.recent/);
});

test("a 10-Q's instance URL is its primary document's `_htm.xml` beside it", async () => {
  const clock = createFakeClock();
  const report = readSecFilerSummary('0001045810', await readFixture('sec-submissions-nvda.json'))
    .quarterlyReports[0];
  const { client, requests } = createClient(clock, (url) =>
    url.endsWith('nvda-20260726_htm.xml')
      ? new Response('<xbrl/>', { headers: { 'content-type': 'application/xml' } })
      : new Response(null, { status: 404 }),
  );
  assert.equal(await client.fetchQuarterlyReportInstance('0001045810', report), '<xbrl/>');
  assert.equal(
    await client.fetchQuarterlyReportInstance('0001045810', {
      ...report,
      primaryDocument: 'x.htm',
    }),
    null,
  );
  assert.deepEqual(
    requests.map((request) => [request.url, request.userAgent]),
    [
      [
        'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000075/nvda-20260726_htm.xml',
        TEST_USER_AGENT,
      ],
      [
        'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000075/x_htm.xml',
        TEST_USER_AGENT,
      ],
    ],
  );
  // Through the same gate and count as every SEC request.
  assert.equal(client.requestsSent, 2);
  assert.deepEqual(clock.sleeps, [400]);
});

test('fetchFilerSummary reads the submissions through the client', async () => {
  const clock = createFakeClock();
  const submissions = await readFixture('sec-submissions-aapl.json');
  const { client } = createClient(clock, () => Response.json(submissions));
  const summary = await client.fetchFilerSummary(AAPL_CIK);
  assert.equal(summary?.latestPeriodicFiling?.accession, '0000320193-26-000020');
});

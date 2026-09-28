import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';
import type { StockEventsSharedCache } from '../app/api/stocks/stock-events.ts';

const NEXT_SERVER_STUB = `data:text/javascript,${encodeURIComponent(
  'export const NextResponse = { json: (body, init) => Response.json(body, init) };',
)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') {
      return { shortCircuit: true, url: 'data:text/javascript,' };
    }
    if (specifier === 'next/server') {
      return { shortCircuit: true, url: NEXT_SERVER_STUB };
    }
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

const originalFetch = globalThis.fetch;
const originalRedisUrl = process.env.REDIS_URL;
const originalTrustedHeader = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
const originalSecUserAgent = process.env.SEC_EDGAR_USER_AGENT;
// No Redis and no trusted client address: admission admits and the shared cache is a no-op.
delete process.env.REDIS_URL;
delete process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER;
delete process.env.SEC_EDGAR_USER_AGENT;

after(() => {
  globalThis.fetch = originalFetch;
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  restore('REDIS_URL', originalRedisUrl);
  restore('BACKTESTER_TRUSTED_CLIENT_IP_HEADER', originalTrustedHeader);
  restore('SEC_EDGAR_USER_AGENT', originalSecUserAgent);
});

const {
  createStockEventsLoader,
  findSecCik,
  formatExchangeDate,
  parseSecEarningsDates,
  parseYahooCorporateEvents,
  readSecArchivePageNames,
  resolveStockEventsTarget,
} = await import('../app/api/stocks/stock-events.ts');
const { GET } = await import('../app/api/stocks/events/route.ts');

const readFixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

// The upstream responses were recorded on 2026-09-26 between 12:40 and 13:30 UTC.
const RECORDED_AT = Date.parse('2026-09-26T13:30:00Z');
const NEW_YORK = 'America/New_York';
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const TRADINGVIEW_NVDA_EARNINGS = [
  '2025-08-27',
  '2025-11-19',
  '2026-02-25',
  '2026-05-20',
  '2026-08-26',
];

const yahooNvda = readFixture('stock-events-yahoo-nvda.json');
const yahooBrkB = readFixture('stock-events-yahoo-brk-b.json');
const yahooKo = readFixture('stock-events-yahoo-ko.json');
const yahooNotFound = readFixture('stock-events-yahoo-not-found.json');
const secSearchNvda = readFixture('stock-events-sec-search-nvda.json');
const secSearchBrkB = readFixture('stock-events-sec-search-brk-b.json');
const secSearchBaba = readFixture('stock-events-sec-search-baba.json');
const secSubmissionsNvda = readFixture('stock-events-sec-submissions-nvda.json');
const secSubmissionsNvdaArchive = readFixture('stock-events-sec-submissions-nvda-001.json');
const secSubmissionsBrkB = readFixture('stock-events-sec-submissions-brk-b.json');
const secSubmissionsBaba = readFixture('stock-events-sec-submissions-baba.json');
const secSubmissionsPep = readFixture('stock-events-sec-submissions-pep.json');

const recentFilings = (submissions: unknown) =>
  (submissions as { filings: { recent: unknown } }).filings.recent;

// ---------------------------------------------------------------------------------------------
// Upstream stand-in
// ---------------------------------------------------------------------------------------------

type UpstreamReply = unknown | ((url: URL) => Response);

interface UpstreamStub {
  fetch: typeof fetch;
  requests: { url: URL; headers: Headers }[];
  countRequests: (pattern: RegExp) => number;
}

/**
 * Answers by `host + pathname (+ ?keysTyped)`. A missing route is a 500, so a test that forgets
 * a route fails loudly instead of reading an empty list.
 */
const createUpstream = (routes: Record<string, UpstreamReply>): UpstreamStub => {
  const requests: { url: URL; headers: Headers }[] = [];
  const stubFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push({ url, headers: new Headers(init?.headers) });
    const keysTyped = url.searchParams.get('keysTyped');
    const routeKey = `${url.host}${url.pathname}${keysTyped === null ? '' : `?${keysTyped}`}`;
    const reply = routes[routeKey];
    if (reply === undefined) return new Response('no route', { status: 500 });
    if (typeof reply === 'function') return (reply as (url: URL) => Response)(url);
    return Response.json(reply);
  }) as typeof fetch;
  return {
    fetch: stubFetch,
    requests,
    countRequests: (pattern) => requests.filter(({ url }) => pattern.test(url.href)).length,
  };
};

const failWith = (status: number) => () => new Response('upstream down', { status });
const notFound = () => Response.json(yahooNotFound, { status: 404 });

const yahooRoute = (ticker: string) => `query2.finance.yahoo.com/v8/finance/chart/${ticker}`;
const secSearchRoute = (ticker: string) => `efts.sec.gov/LATEST/search-index?${ticker}`;
const secSubmissionsRoute = (file: string) => `data.sec.gov/submissions/${file}`;

const nvdaRoutes = (): Record<string, UpstreamReply> => ({
  [yahooRoute('NVDA')]: yahooNvda,
  [secSearchRoute('NVDA')]: secSearchNvda,
  [secSubmissionsRoute('CIK0001045810.json')]: secSubmissionsNvda,
  [secSubmissionsRoute('CIK0001045810-submissions-001.json')]: secSubmissionsNvdaArchive,
});

const createMemorySharedCache = () => {
  const entries = new Map<string, unknown>();
  const cache: StockEventsSharedCache = {
    get: async <Value,>(key: string) => (entries.get(key) as Value | undefined) ?? null,
    set: async (key: string, value: unknown) => {
      entries.set(key, structuredClone(value));
    },
  };
  return { cache, entries };
};

const createClock = (start = RECORDED_AT) => {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
};

const createTestLoader = (upstream: UpstreamStub, { startAt = RECORDED_AT } = {}) => {
  const clock = createClock(startAt);
  const shared = createMemorySharedCache();
  const loader = createStockEventsLoader({
    fetch: upstream.fetch,
    now: clock.now,
    sharedCache: shared.cache,
    secRequestSpacingMs: 0,
  });
  return { loader, clock, shared };
};

const stockTarget = (symbol: string) => {
  const target = resolveStockEventsTarget(symbol);
  assert.ok(target && target.ticker !== null, `${symbol} should resolve to a stock`);
  return target;
};

// ---------------------------------------------------------------------------------------------
// Exchange dates
// ---------------------------------------------------------------------------------------------

test('formatExchangeDate reads the New York calendar around midnight and both DST changes', () => {
  const cases: [string, string][] = [
    // Yahoo's NVDA dividend of 2026-09-10 is stamped 13:30Z, the 09:30 EDT open.
    [new Date(1_789_047_000 * 1000).toISOString(), '2026-09-10'],
    // Instants that fall on the previous New York day in UTC terms.
    ['2025-07-09T01:18:13Z', '2025-07-08'],
    ['2019-11-04T22:54:21Z', '2019-11-04'],
    // Spring forward, 2026-03-08: midnight is 05:00Z before the change and 04:00Z after it.
    ['2026-03-08T04:59:59Z', '2026-03-07'],
    ['2026-03-08T05:00:00Z', '2026-03-08'],
    ['2026-03-09T03:59:59Z', '2026-03-08'],
    ['2026-03-09T04:00:00Z', '2026-03-09'],
    // Fall back, 2026-11-01: midnight is 04:00Z before the change and 05:00Z after it.
    ['2026-11-01T03:59:59Z', '2026-10-31'],
    ['2026-11-01T04:00:00Z', '2026-11-01'],
    ['2026-11-02T04:59:59Z', '2026-11-01'],
    ['2026-11-02T05:00:00Z', '2026-11-02'],
  ];
  for (const [instant, expected] of cases) {
    assert.equal(formatExchangeDate(Date.parse(instant), NEW_YORK), expected, instant);
  }

  assert.equal(formatExchangeDate(Date.parse('2026-03-08T04:59:59Z'), 'Etc/UTC'), '2026-03-08');
  // Before 1970: Yahoo stamps Coca-Cola's first dividend -246274200 seconds.
  assert.equal(formatExchangeDate(-246_274_200 * 1000, NEW_YORK), '1962-03-13');
  assert.equal(formatExchangeDate(Number.NaN, NEW_YORK), null);
  assert.equal(formatExchangeDate(Number.POSITIVE_INFINITY, NEW_YORK), null);
  // Outside the Date range, where Intl would throw.
  assert.equal(formatExchangeDate(1e16, NEW_YORK), null);
});

// ---------------------------------------------------------------------------------------------
// Yahoo dividends and splits
// ---------------------------------------------------------------------------------------------

test('parseYahooCorporateEvents reads NVDA dividends and splits from each value date', () => {
  const events = parseYahooCorporateEvents(yahooNvda, { timeZone: NEW_YORK, now: RECORDED_AT });

  assert.equal(events.dividends.length, 56);
  assert.deepEqual(events.dividends.slice(0, 2), ['2012-11-20', '2013-02-26']);
  // 2025-09-11 is the first Dividends reset bar in the TradingView oracle fixture.
  assert.deepEqual(events.dividends.slice(-6), [
    '2025-06-11',
    '2025-09-11',
    '2025-12-04',
    '2026-03-11',
    '2026-06-04',
    '2026-09-10',
  ]);
  assert.deepEqual(events.splits, [
    '2000-06-27',
    '2001-09-12',
    '2006-04-07',
    '2007-09-11',
    '2021-07-20',
    '2024-06-10',
  ]);
});

test('parseYahooCorporateEvents reads the full Coca-Cola history, before 1970 included', () => {
  const events = parseYahooCorporateEvents(yahooKo, { timeZone: NEW_YORK, now: RECORDED_AT });

  // `range=max&interval=3mo` returned 137 dividends, jumping from 2003-11-26 to 2026-09-15.
  assert.equal(events.dividends.length, 259);
  assert.deepEqual(events.dividends.slice(0, 2), ['1962-03-13', '1962-06-11']);
  assert.equal(events.dividends.filter((date) => date < '1970-01-01').length, 32);
  assert.deepEqual(events.dividends.slice(-4), [
    '2025-12-01',
    '2026-03-13',
    '2026-06-15',
    '2026-09-15',
  ]);
  assert.equal(events.dividends.filter((date) => date.startsWith('2004')).length, 4);
  assert.deepEqual(events.splits, [
    '1965-02-19',
    '1968-06-03',
    '1977-06-01',
    '1986-07-01',
    '1990-05-14',
    '1992-05-12',
    '1996-05-13',
    '2012-08-13',
  ]);
  // The 2001-09-12 ex-date had no session; Yahoo keys it by the 2001-09-10 bar.
  assert.equal(events.dividends.includes('2001-09-12'), true);
  assert.equal(events.dividends.includes('2001-09-10'), false);
});

test('parseYahooCorporateEvents skips events after today on the exchange clock', () => {
  // NVDA's last dividend is stamped 13:30Z on 2026-09-10, the 09:30 EDT open.
  const lastEveningBefore = parseYahooCorporateEvents(yahooNvda, {
    timeZone: NEW_YORK,
    now: Date.parse('2026-09-10T03:59:59Z'),
  });
  assert.equal(lastEveningBefore.dividends.at(-1), '2026-06-04');
  assert.equal(lastEveningBefore.dividends.length, 55);

  // At 09:00 EDT on the ex-date the event is today's, so today's bar resets.
  const beforeTheOpen = parseYahooCorporateEvents(yahooNvda, {
    timeZone: NEW_YORK,
    now: Date.parse('2026-09-10T13:00:00Z'),
  });
  assert.equal(beforeTheOpen.dividends.at(-1), '2026-09-10');
  assert.equal(beforeTheOpen.dividends.length, 56);
});

test('parseYahooCorporateEvents treats a missing events block or event map as no events', () => {
  assert.deepEqual(parseYahooCorporateEvents(yahooBrkB, { timeZone: NEW_YORK, now: RECORDED_AT }), {
    dividends: [],
    splits: ['2010-01-21'],
  });
  assert.deepEqual(
    parseYahooCorporateEvents(
      { chart: { result: [{ meta: { symbol: 'X' } }], error: null } },
      { timeZone: NEW_YORK, now: RECORDED_AT },
    ),
    { dividends: [], splits: [] },
  );
});

test('parseYahooCorporateEvents skips malformed entries and de-duplicates', () => {
  const payload = {
    chart: {
      result: [
        {
          events: {
            dividends: {
              a: null,
              b: 'not an event',
              c: { amount: 1 },
              d: { date: '1789047000' },
              e: { date: Number.NaN },
              f: { date: Number.POSITIVE_INFINITY },
              g: { date: 1e13 },
              h: { date: 1_789_047_000 },
              i: { date: 1_789_047_000 + 3600 },
              j: { date: 1_353_421_800 },
              k: { date: -246_274_200 },
            },
            splits: ['not', 'a', 'map'],
          },
        },
      ],
    },
  };
  assert.deepEqual(parseYahooCorporateEvents(payload, { timeZone: NEW_YORK, now: RECORDED_AT }), {
    dividends: ['1962-03-13', '2012-11-20', '2026-09-10'],
    splits: [],
  });
});

test('parseYahooCorporateEvents throws when there is no chart result', () => {
  for (const payload of [yahooNotFound, null, {}, { chart: { result: [] } }, { chart: 'x' }]) {
    assert.throws(() =>
      parseYahooCorporateEvents(payload, { timeZone: NEW_YORK, now: RECORDED_AT }),
    );
  }
});

// ---------------------------------------------------------------------------------------------
// SEC earnings
// ---------------------------------------------------------------------------------------------

test('findSecCik matches the exact ticker in the comma-separated list', () => {
  assert.equal(findSecCik(secSearchNvda, 'NVDA'), '0001045810');
  assert.equal(findSecCik(secSearchBrkB, 'BRK-B'), '0001067983');
  assert.equal(findSecCik(secSearchBrkB, 'BRK.B'), '0001067983');
  // Bruker's list is "BRKR, BRKRP": neither a prefix nor a later entry may match loosely.
  assert.equal(findSecCik(secSearchBrkB, 'BRKRP'), '0001109354');
  assert.equal(findSecCik(secSearchBrkB, 'BRK'), null);
  assert.equal(findSecCik(secSearchBaba, 'BABA'), '0001577552');
  assert.equal(findSecCik(secSearchBaba, 'BBAAY'), '0001577552');
});

test('findSecCik skips malformed hits and throws on a non-search payload', () => {
  const payload = {
    hits: {
      hits: [
        null,
        { _id: '123', _source: { tickers: null } },
        { _id: 'CIK123', _source: { tickers: 'XYZ' } },
        { _id: 42, _source: { tickers: 'XYZ' } },
        { _id: '98765', _source: { tickers: ' abc , XYZ ' } },
      ],
    },
  };
  assert.equal(findSecCik(payload, 'XYZ'), '0000098765');
  assert.equal(findSecCik({ hits: { hits: [] } }, 'XYZ'), null);
  assert.throws(() => findSecCik({ error: 'busy' }, 'XYZ'));
});

test('parseSecEarningsDates keeps 8-K Item 2.02 filings and dates them by release', () => {
  const recent = parseSecEarningsDates(recentFilings(secSubmissionsNvda), {
    timeZone: NEW_YORK,
    now: RECORDED_AT,
  });
  assert.equal(recent.length, 25);
  assert.deepEqual(recent.slice(-5), TRADINGVIEW_NVDA_EARNINGS);
  assert.equal(recent[0], '2020-11-18');

  const archive = parseSecEarningsDates(secSubmissionsNvdaArchive, {
    timeZone: NEW_YORK,
    now: RECORDED_AT,
  });
  assert.equal(archive.length, 69);
  assert.deepEqual(archive.slice(0, 2), ['2004-10-25', '2004-11-04']);
  assert.equal(archive.at(-1), '2020-08-19');
  // Released Thursday 2010-11-11 after the close, 8-K accepted Friday 06:11.
  assert.equal(archive.includes('2010-11-11'), true);
  assert.equal(archive.includes('2010-11-12'), false);
});

test('parseSecEarningsDates dates results-only 8-Ks by their report date', () => {
  const berkshire = parseSecEarningsDates(recentFilings(secSubmissionsBrkB), {
    timeZone: NEW_YORK,
    now: RECORDED_AT,
  });
  // Berkshire releases on Saturdays; the VWAP resets on the next session. The Q2 2026 8-K was
  // accepted Tuesday 2026-08-11, the Q3 2019 one Monday 2019-11-04 at 17:54 (filed 2019-11-05).
  for (const saturday of ['2026-08-08', '2026-02-28', '2025-11-01', '2019-11-02']) {
    assert.equal(berkshire.includes(saturday), true, saturday);
  }
  for (const uploadDay of ['2026-08-11', '2026-03-02', '2025-11-03', '2019-11-04', '2019-11-05']) {
    assert.equal(berkshire.includes(uploadDay), false, uploadDay);
  }
  // The Q1 8-K also reports the annual meeting (items 5.02, 5.03, 5.07), so its report date could
  // belong to another event and the filing date is used.
  assert.equal(berkshire.includes('2026-05-07'), true);

  const pepsico = parseSecEarningsDates(recentFilings(secSubmissionsPep), {
    timeZone: NEW_YORK,
    now: RECORDED_AT,
  });
  // PepsiCo releases before the open and files the evening before, after 17:30 ET:
  // Q2 2026 was accepted Wednesday 2026-07-08 at 17:55 for Thursday's release.
  assert.deepEqual(pepsico.slice(-3), ['2026-02-03', '2026-04-16', '2026-07-09']);
  assert.equal(pepsico.includes('2026-07-08'), false);
  // Q3 2025 also reports an officer change dated 2025-10-03; the filing date is the release day.
  assert.equal(pepsico.includes('2025-10-09'), true);
  assert.equal(pepsico.includes('2025-10-03'), false);
  assert.equal(pepsico.includes('2025-10-08'), false);
});

test('parseSecEarningsDates returns nothing for a 6-K filer', () => {
  assert.deepEqual(
    parseSecEarningsDates(recentFilings(secSubmissionsBaba), {
      timeZone: NEW_YORK,
      now: RECORDED_AT,
    }),
    [],
  );
});

test('parseSecEarningsDates skips malformed and non-earnings rows', () => {
  // [form, items, reportDate, filingDate]
  const rows: [string, string | null, string | null, string | null][] = [
    ['8-K', '2.02,9.01', '2026-08-26', '2026-08-26'],
    ['8-K', '5.07', '2026-08-20', '2026-08-20'],
    ['8-K/A', '2.02', '2026-08-21', '2026-08-21'],
    ['10-Q', '2.02', '2026-08-22', '2026-08-22'],
    ['8-K', '12.02', '2026-08-23', '2026-08-23'],
    ['8-K', null, '2026-08-24', '2026-08-24'],
    // Results only, filed the next day: the report date.
    ['8-K', '2.02', '2026-05-20', '2026-05-21'],
    // Results only with an impossible report date: the filing date.
    ['8-K', ' 9.01 , 2.02 ', '2026-02-31', '2026-02-25'],
    // Another event in the same 8-K: the filing date.
    ['8-K', '2.02,5.02,9.01', '2025-11-17', '2025-11-19'],
    // Today on the exchange clock (2026-09-26) is kept; tomorrow is not.
    ['8-K', '2.02', '2026-09-26', '2026-09-26'],
    ['8-K', '2.02', '2026-09-27', '2026-09-27'],
    // A report date after the filing date cannot be right: the filing date.
    ['8-K', '2.02', '2025-08-30', '2025-08-27'],
    ['8-K', '2.02', null, null],
  ];
  const filings = {
    form: rows.map((row) => row[0]),
    items: rows.map((row) => row[1]),
    reportDate: rows.map((row) => row[2]),
    filingDate: rows.map((row) => row[3]),
  };
  assert.deepEqual(parseSecEarningsDates(filings, { timeZone: NEW_YORK, now: RECORDED_AT }), [
    '2025-08-27',
    '2025-11-19',
    '2026-02-25',
    '2026-05-20',
    '2026-08-26',
    '2026-09-26',
  ]);
  // A column cut short leaves the rows past its end without that value; nothing shifts.
  assert.deepEqual(
    parseSecEarningsDates(
      { form: ['8-K', '8-K'], items: ['2.02'], filingDate: ['2026-01-02', '2026-01-03'] },
      { timeZone: NEW_YORK, now: RECORDED_AT },
    ),
    ['2026-01-02'],
  );
  assert.throws(() =>
    parseSecEarningsDates({ items: [] }, { timeZone: NEW_YORK, now: RECORDED_AT }),
  );
  assert.throws(() => parseSecEarningsDates(undefined, { timeZone: NEW_YORK, now: RECORDED_AT }));
});

test('readSecArchivePageNames keeps well-formed pages that reach Item 2.02, newest first', () => {
  assert.deepEqual(readSecArchivePageNames(secSubmissionsNvda), [
    'CIK0001045810-submissions-001.json',
  ]);
  assert.deepEqual(readSecArchivePageNames(secSubmissionsBaba), []);

  const page = (index: number, filingTo: unknown) => ({
    name: `CIK0000019617-submissions-${String(index).padStart(3, '0')}.json`,
    filingTo,
  });
  const submissions = {
    filings: {
      files: [
        page(1, '2025-09-24'),
        { name: '../../etc/passwd', filingTo: '2025-09-01' },
        null,
        page(2, undefined),
        page(3, '2004-08-22'),
        page(4, '2010-01-01'),
        page(5, '2009-01-01'),
        page(6, '2008-01-01'),
        page(7, '2007-01-01'),
      ],
    },
  };
  assert.deepEqual(
    readSecArchivePageNames(submissions),
    [1, 2, 4, 5, 6].map((index) => page(index, '').name),
  );
});

// ---------------------------------------------------------------------------------------------
// Symbols
// ---------------------------------------------------------------------------------------------

test('resolveStockEventsTarget accepts chart keys and bare Yahoo tickers', () => {
  assert.deepEqual(resolveStockEventsTarget('STOCK:NVDA'), {
    symbol: 'STOCK:NVDA',
    timeZone: NEW_YORK,
    ticker: 'NVDA',
  });
  assert.deepEqual(resolveStockEventsTarget(' stock:brk-b '), {
    symbol: 'STOCK:BRK-B',
    timeZone: NEW_YORK,
    ticker: 'BRK-B',
  });
  // Bare tickers follow /api/stocks: a Yahoo symbol, never Binance spot.
  assert.deepEqual(resolveStockEventsTarget('NVDA'), {
    symbol: 'NVDA',
    timeZone: NEW_YORK,
    ticker: 'NVDA',
  });

  const withoutEvents: [string, string][] = [
    ['INDEX:^GSPC', NEW_YORK],
    ['FOREX:EURUSD=X', NEW_YORK],
    ['COMMODITY:GC=F', NEW_YORK],
    ['BOND:ZN=F', NEW_YORK],
    ['^GSPC', NEW_YORK],
    ['GC=F', NEW_YORK],
    ['BYBIT:BTCUSDT', 'Etc/UTC'],
    ['BINANCE_COINM:BTCUSD_PERP', 'Etc/UTC'],
    ['BTCUSDT/ETHUSDT', 'Etc/UTC'],
  ];
  for (const [symbol, timeZone] of withoutEvents) {
    const target = resolveStockEventsTarget(symbol);
    assert.equal(target?.ticker, null, symbol);
    assert.equal(target?.timeZone, timeZone, symbol);
  }

  for (const symbol of [
    '',
    '   ',
    'STOCK:',
    'STOCK:NV DA',
    'STOCK:<b>',
    'BYBIT:',
    'A'.repeat(101),
  ]) {
    assert.equal(resolveStockEventsTarget(symbol), null, JSON.stringify(symbol));
  }
});

// ---------------------------------------------------------------------------------------------
// Loader: caching, de-duplication and partial failure
// ---------------------------------------------------------------------------------------------

test('loader returns every list for NVDA, including the SEC archive page', async () => {
  const upstream = createUpstream(nvdaRoutes());
  const { loader } = createTestLoader(upstream);

  const result = await loader.load(stockTarget('STOCK:NVDA'));
  assert.ok(result);
  const { events } = result;
  assert.equal(events.symbol, 'STOCK:NVDA');
  assert.equal(events.timeZone, NEW_YORK);
  assert.equal(events.unavailable, undefined);
  assert.equal(events.earnings.length, 94);
  assert.equal(events.earnings[0], '2004-10-25');
  assert.deepEqual(events.earnings.slice(-5), TRADINGVIEW_NVDA_EARNINGS);
  assert.equal(events.dividends.length, 56);
  assert.equal(events.splits.length, 6);
  assert.deepEqual([...events.earnings].sort(), events.earnings);
  assert.equal(result.freshForMs, HOUR_MS);

  for (const { url, headers } of upstream.requests) {
    if (url.host.endsWith('sec.gov')) assert.equal(headers.get('user-agent'), 'ProCharting/1.0');
  }
});

test('loader asks Yahoo for daily bars over the whole history, never range=max', async () => {
  const upstream = createUpstream(nvdaRoutes());
  await createTestLoader(upstream).loader.load(stockTarget('STOCK:NVDA'));

  const yahooRequests = upstream.requests.filter(
    ({ url }) => url.host === 'query2.finance.yahoo.com',
  );
  assert.equal(yahooRequests.length, 1);
  const { searchParams } = yahooRequests[0].url;
  // `range=max` answers with coarse bars and part of the events (Coca-Cola: 137 of 259).
  assert.equal(searchParams.has('range'), false);
  assert.equal(searchParams.get('interval'), '1d');
  assert.equal(searchParams.get('period1'), String(Date.UTC(1900, 0, 1) / 1000));
  assert.equal(searchParams.get('period2'), String(Math.ceil(RECORDED_AT / 1000)));
  assert.equal(searchParams.get('events'), 'div,splits');
  assert.equal(searchParams.get('includeAdjustedClose'), 'false');
});

test('loader shares one upstream call between concurrent requests and caches the result', async () => {
  const upstream = createUpstream(nvdaRoutes());
  const { loader, clock } = createTestLoader(upstream);
  const target = stockTarget('STOCK:NVDA');

  const [first, second, third] = await Promise.all([
    loader.load(target),
    loader.load(target),
    loader.load(stockTarget('NVDA')),
  ]);
  assert.deepEqual(first, second);
  assert.deepEqual(third?.events.earnings, first?.events.earnings);
  assert.equal(upstream.countRequests(/finance\.yahoo\.com/), 1);
  assert.equal(upstream.countRequests(/search-index/), 1);
  assert.equal(upstream.countRequests(/CIK0001045810\.json/), 1);

  clock.advance(59 * MINUTE_MS);
  const cached = await loader.load(target);
  assert.equal(upstream.requests.length, 4);
  assert.equal(cached?.freshForMs, MINUTE_MS);

  clock.advance(2 * MINUTE_MS);
  const refreshed = await loader.load(target);
  assert.equal(upstream.requests.length, 8);
  assert.equal(refreshed?.freshForMs, HOUR_MS);
});

test('loader picks up an event published upstream within an hour of caching the list', async () => {
  // NVDA's Q2 FY27 8-K appears upstream after the list was first read.
  const beforeRelease = structuredClone(secSubmissionsNvda) as {
    filings: { recent: Record<string, unknown[]> };
  };
  const { recent } = beforeRelease.filings;
  const releaseRows = recent.form
    .map((form, row) => ({ form, row }))
    .filter(
      ({ form, row }) =>
        form === '8-K' &&
        recent.reportDate[row] === '2026-08-26' &&
        String(recent.items[row]).includes('2.02'),
    )
    .map(({ row }) => row);
  assert.equal(releaseRows.length, 1);
  for (const column of Object.values(recent)) column.splice(releaseRows[0], 1);

  let isReleased = false;
  const upstream = createUpstream({
    ...nvdaRoutes(),
    [secSubmissionsRoute('CIK0001045810.json')]: () =>
      Response.json(isReleased ? secSubmissionsNvda : beforeRelease),
  });
  // 16:00 EDT on the release day; the 8-K was accepted at 16:21 EDT.
  const { loader, clock } = createTestLoader(upstream, {
    startAt: Date.parse('2026-08-26T20:00:00Z'),
  });
  const target = stockTarget('STOCK:NVDA');

  const beforeFiling = await loader.load(target);
  assert.equal(beforeFiling?.events.earnings.at(-1), '2026-05-20');

  isReleased = true;
  clock.advance(30 * MINUTE_MS);
  const stillCached = await loader.load(target);
  assert.equal(stillCached?.events.earnings.at(-1), '2026-05-20');

  clock.advance(31 * MINUTE_MS);
  const afterFiling = await loader.load(target);
  assert.equal(afterFiling?.events.earnings.at(-1), '2026-08-26');
});

test('loader reads a fresh entry another instance wrote to the shared cache', async () => {
  const upstream = createUpstream(nvdaRoutes());
  const shared = createMemorySharedCache();
  const options = {
    fetch: upstream.fetch,
    now: () => RECORDED_AT,
    sharedCache: shared.cache,
    secRequestSpacingMs: 0,
  };
  await createStockEventsLoader(options).load(stockTarget('STOCK:NVDA'));
  assert.equal(upstream.requests.length, 4);

  const result = await createStockEventsLoader(options).load(stockTarget('STOCK:NVDA'));
  assert.equal(upstream.requests.length, 4);
  assert.deepEqual(result?.events.earnings.slice(-5), TRADINGVIEW_NVDA_EARNINGS);
});

test('loader reports the lists it could not read and keeps the others', async () => {
  const yahooDown = createUpstream({ ...nvdaRoutes(), [yahooRoute('NVDA')]: failWith(503) });
  const withoutYahoo = await createTestLoader(yahooDown).loader.load(stockTarget('STOCK:NVDA'));
  assert.deepEqual(withoutYahoo?.events.unavailable, ['dividends', 'splits']);
  assert.deepEqual(withoutYahoo?.events.dividends, []);
  assert.deepEqual(withoutYahoo?.events.earnings.slice(-5), TRADINGVIEW_NVDA_EARNINGS);
  assert.equal(withoutYahoo?.freshForMs, 0);

  const secDown = createUpstream({ ...nvdaRoutes(), [secSearchRoute('NVDA')]: failWith(403) });
  const withoutSec = await createTestLoader(secDown).loader.load(stockTarget('STOCK:NVDA'));
  assert.deepEqual(withoutSec?.events.unavailable, ['earnings']);
  assert.deepEqual(withoutSec?.events.earnings, []);
  assert.equal(withoutSec?.events.dividends.length, 56);
  assert.equal(withoutSec?.freshForMs, 0);

  const malformedSec = createUpstream({
    ...nvdaRoutes(),
    [secSearchRoute('NVDA')]: { busy: true },
  });
  const withMalformedSec = await createTestLoader(malformedSec).loader.load(
    stockTarget('STOCK:NVDA'),
  );
  assert.deepEqual(withMalformedSec?.events.unavailable, ['earnings']);

  const allDown = createUpstream({});
  assert.equal(await createTestLoader(allDown).loader.load(stockTarget('STOCK:NVDA')), null);
});

test('loader serves the expired lists when the upstream fails, and backs off', async () => {
  let isUpstreamDown = false;
  const routes = nvdaRoutes();
  const upstream = createUpstream(
    Object.fromEntries(
      Object.entries(routes).map(([key, reply]) => [
        key,
        () => (isUpstreamDown ? new Response('down', { status: 502 }) : Response.json(reply)),
      ]),
    ),
  );
  const { loader, clock } = createTestLoader(upstream);
  const target = stockTarget('STOCK:NVDA');
  const fresh = await loader.load(target);
  assert.equal(fresh?.freshForMs, HOUR_MS);

  isUpstreamDown = true;
  clock.advance(HOUR_MS + MINUTE_MS);
  const stale = await loader.load(target);
  assert.deepEqual(stale?.events, fresh?.events);
  // A stale answer is not fresh for any time, so the route does not let a shared cache keep it.
  assert.equal(stale?.freshForMs, 0);
  const requestsAfterFailure = upstream.requests.length;

  // Inside the one-minute backoff the failing upstream is not asked again.
  clock.advance(30 * 1000);
  assert.deepEqual((await loader.load(target))?.events, fresh?.events);
  assert.equal(upstream.requests.length, requestsAfterFailure);

  isUpstreamDown = false;
  clock.advance(31 * 1000);
  await loader.load(target);
  assert.ok(upstream.requests.length > requestsAfterFailure);
});

test('loader keeps recent earnings when an archive page fails, and retries soon', async () => {
  const upstream = createUpstream({
    ...nvdaRoutes(),
    [secSubmissionsRoute('CIK0001045810-submissions-001.json')]: failWith(500),
  });
  const { loader, clock } = createTestLoader(upstream);
  const target = stockTarget('STOCK:NVDA');

  const result = await loader.load(target);
  assert.equal(result?.events.unavailable, undefined);
  assert.equal(result?.events.earnings.length, 25);
  assert.deepEqual(result?.events.earnings.slice(-5), TRADINGVIEW_NVDA_EARNINGS);
  assert.equal(result?.freshForMs, 5 * MINUTE_MS);

  clock.advance(6 * MINUTE_MS);
  await loader.load(target);
  assert.equal(upstream.countRequests(/search-index/), 2);
  // Yahoo's list was complete, so it is still fresh.
  assert.equal(upstream.countRequests(/finance\.yahoo\.com/), 1);
});

test('loader returns empty earnings for a 6-K filer and for a symbol the SEC does not list', async () => {
  const upstream = createUpstream({
    [yahooRoute('BABA')]: {
      chart: { result: [{ events: { dividends: { k: { date: 1_781_184_600 } } } }] },
    },
    [secSearchRoute('BABA')]: secSearchBaba,
    [secSubmissionsRoute('CIK0001577552.json')]: secSubmissionsBaba,
    [yahooRoute('ZZZZ')]: { chart: { result: [{}] } },
    [secSearchRoute('ZZZZ')]: { hits: { hits: [] } },
  });
  const { loader } = createTestLoader(upstream);

  const alibaba = await loader.load(stockTarget('STOCK:BABA'));
  assert.deepEqual(alibaba?.events.earnings, []);
  assert.deepEqual(alibaba?.events.dividends, ['2026-06-11']);
  assert.equal(alibaba?.events.unavailable, undefined);

  const unlisted = await loader.load(stockTarget('STOCK:ZZZZ'));
  assert.deepEqual(unlisted?.events, {
    symbol: 'STOCK:ZZZZ',
    timeZone: NEW_YORK,
    earnings: [],
    dividends: [],
    splits: [],
  });
  assert.equal(upstream.countRequests(/data\.sec\.gov/), 1);
});

test('loader retries a dotted class share with the hyphen spelling on a Yahoo 404', async () => {
  const upstream = createUpstream({
    [yahooRoute('BRK.B')]: notFound,
    [yahooRoute('BRK-B')]: yahooBrkB,
    [secSearchRoute('BRK-B')]: secSearchBrkB,
    [secSubmissionsRoute('CIK0001067983.json')]: secSubmissionsBrkB,
    [secSubmissionsRoute('CIK0001067983-submissions-001.json')]: { form: [] },
  });
  const result = await createTestLoader(upstream).loader.load(stockTarget('STOCK:BRK.B'));
  assert.equal(result?.events.unavailable, undefined);
  assert.deepEqual(result?.events.splits, ['2010-01-21']);
  assert.equal(result?.events.earnings.includes('2026-08-08'), true);
  assert.deepEqual(
    upstream.requests
      .filter(({ url }) => url.host === 'query2.finance.yahoo.com')
      .map(({ url }) => url.pathname),
    ['/v8/finance/chart/BRK.B', '/v8/finance/chart/BRK-B'],
  );

  // A 404 on a symbol with no other spelling is a failure, not an empty list.
  const missing = createUpstream({
    [yahooRoute('ZZZZ')]: notFound,
    [secSearchRoute('ZZZZ')]: { hits: { hits: [] } },
  });
  const missingEvents = await createTestLoader(missing).loader.load(stockTarget('STOCK:ZZZZ'));
  assert.deepEqual(missingEvents?.events.unavailable, ['dividends', 'splits']);
});

test('loader retries a dotted unit with the -UN spelling on a Yahoo 404', async () => {
  // Recorded 2026-09-28: Yahoo answers AAC.U and AAC-U with 404 Not Found, AAC-UN with daily
  // bars and no events.
  const upstream = createUpstream({
    [yahooRoute('AAC.U')]: notFound,
    [yahooRoute('AAC-UN')]: { chart: { result: [{}] } },
    [secSearchRoute('AAC-U')]: { hits: { hits: [] } },
  });
  const result = await createTestLoader(upstream).loader.load(stockTarget('STOCK:AAC.U'));
  assert.equal(result?.events.unavailable, undefined);
  assert.deepEqual(result?.events.dividends, []);
  assert.deepEqual(result?.events.splits, []);
  assert.deepEqual(
    upstream.requests
      .filter(({ url }) => url.host === 'query2.finance.yahoo.com')
      .map(({ url }) => url.pathname),
    ['/v8/finance/chart/AAC.U', '/v8/finance/chart/AAC-UN'],
  );
});

test('loader spaces SEC requests', async () => {
  const upstream = createUpstream(nvdaRoutes());
  const loader = createStockEventsLoader({
    fetch: upstream.fetch,
    now: () => RECORDED_AT,
    sharedCache: createMemorySharedCache().cache,
    secRequestSpacingMs: 40,
  });
  const startedAt = performance.now();
  await loader.load(stockTarget('STOCK:NVDA'));
  // Three SEC requests: the first is immediate, the next two wait one spacing each.
  assert.ok(performance.now() - startedAt >= 75);
});

// ---------------------------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------------------------

const callRoute = (symbol: string | null) =>
  GET(
    new Request(
      `http://localhost/api/stocks/events${symbol === null ? '' : `?symbol=${encodeURIComponent(symbol)}`}`,
    ),
  );

const installGlobalUpstream = (routes: Record<string, UpstreamReply>) => {
  const upstream = createUpstream(routes);
  globalThis.fetch = upstream.fetch;
  return upstream;
};

test('route answers 400 in the shared error format for symbols no venue accepts', async () => {
  const upstream = installGlobalUpstream({});
  for (const symbol of [null, '', 'STOCK:', 'STOCK:NV DA', 'BYBIT:BTC/']) {
    const response = await callRoute(symbol);
    assert.equal(response.status, 400, String(symbol));
    const body = (await response.json()) as { error: { code: string; message: string } };
    assert.equal(body.error.code, 'INVALID_INPUT');
    assert.equal(typeof body.error.message, 'string');
  }
  assert.equal(upstream.requests.length, 0);
});

test('route answers empty lists in the venue clock for venues without events, offline', async () => {
  const upstream = installGlobalUpstream({});
  const cases: [string, string][] = [
    ['BYBIT:BTCUSDT', 'Etc/UTC'],
    ['INDEX:^GSPC', NEW_YORK],
    ['FOREX:EURUSD=X', NEW_YORK],
    ['COMMODITY:GC=F', NEW_YORK],
    ['BOND:ZN=F', NEW_YORK],
    ['^GSPC', NEW_YORK],
  ];
  for (const [symbol, timeZone] of cases) {
    const response = await callRoute(symbol);
    assert.equal(response.status, 200, symbol);
    assert.equal(response.headers.get('cache-control'), 's-maxage=3600, stale-while-revalidate=60');
    assert.deepEqual(await response.json(), {
      symbol,
      timeZone,
      earnings: [],
      dividends: [],
      splits: [],
    });
  }
  assert.equal(upstream.requests.length, 0);
});

test('route answers 200 with every list for a stock', async () => {
  const upstream = installGlobalUpstream({
    [yahooRoute('AAPL')]: yahooBrkB,
    [secSearchRoute('AAPL')]: secSearchNvda,
    [secSubmissionsRoute('CIK0001045810.json')]: secSubmissionsNvda,
    [secSubmissionsRoute('CIK0001045810-submissions-001.json')]: secSubmissionsNvdaArchive,
  });
  // The recorded NVDA search does not list AAPL, so AAPL is "not an SEC filer" here.
  const response = await callRoute('STOCK:AAPL');
  assert.equal(response.status, 200);
  // A shared cache may keep the answer for as long as the loader counts it fresh: one hour, less
  // the milliseconds the request took on the real clock.
  const cacheControl = response.headers.get('cache-control') ?? '';
  const freshSeconds = Number(
    /^s-maxage=(\d+), stale-while-revalidate=60$/.exec(cacheControl)?.[1],
  );
  assert.ok(freshSeconds >= 3590 && freshSeconds <= 3600, cacheControl);
  assert.deepEqual(await response.json(), {
    symbol: 'STOCK:AAPL',
    timeZone: NEW_YORK,
    earnings: [],
    dividends: [],
    splits: ['2010-01-21'],
  });
  assert.equal(upstream.countRequests(/data\.sec\.gov/), 0);
});

test('route answers 200 with unavailable for a partial failure and 502 when nothing is known', async () => {
  installGlobalUpstream({
    [yahooRoute('NVDA')]: failWith(500),
    [secSearchRoute('NVDA')]: secSearchNvda,
    [secSubmissionsRoute('CIK0001045810.json')]: secSubmissionsNvda,
    [secSubmissionsRoute('CIK0001045810-submissions-001.json')]: secSubmissionsNvdaArchive,
  });
  const partial = await callRoute('STOCK:NVDA');
  assert.equal(partial.status, 200);
  assert.equal(partial.headers.get('cache-control'), 'no-store');
  const body = (await partial.json()) as { earnings: string[]; unavailable: string[] };
  assert.deepEqual(body.unavailable, ['dividends', 'splits']);
  assert.deepEqual(body.earnings.slice(-5), TRADINGVIEW_NVDA_EARNINGS);

  installGlobalUpstream({});
  const failed = await callRoute('STOCK:MSFT');
  assert.equal(failed.status, 502);
  const failure = (await failed.json()) as { error: { code: string } };
  assert.equal(failure.error.code, 'UNAVAILABLE');
});

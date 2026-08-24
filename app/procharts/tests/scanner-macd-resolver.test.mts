import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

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

const originalMarketDataUrl = process.env.MARKET_DATA_URL;
process.env.MARKET_DATA_URL = 'http://market-data.test/';

const { DEFAULT_SCANNER_FILTERS, filterScannerRows } = await import('../lib/scanner.ts');
const { resolveScannerLocalSeries } = await import('../lib/scannerBars.ts');
const { fetchLakeMacdDivergenceScreenResult } = await import('../lib/market-data.ts');
const { MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION, MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS } =
  await import('../../../packages/proscript/src/macd-four-bar-divergence.ts');

const NOW = Date.UTC(2026, 7, 21, 18);
const currentTwoHourAsOf = Date.UTC(2026, 7, 21, 16);
const currentDailyAsOf = Date.UTC(2026, 7, 20, 13, 30);
const staleDailyAsOf = Date.UTC(2026, 7, 6, 13, 30);
const originalNow = Date.now;
const originalFetch = globalThis.fetch;

type ScreenTimeframe = '1' | '5' | '15' | '30' | '60' | '120' | '240' | '1D' | '1W' | '1M';
type ScreenValue = -1 | 0 | 1;

const screenResult = ({
  timeframe,
  asOf,
  diagnosticAsOf = asOf,
  total,
  values,
  withHistory = total,
  insufficientBars = 0,
  stale = 0,
  eligible = values.length,
  atAsOf = values.length,
}: {
  timeframe: ScreenTimeframe;
  asOf: number | null;
  diagnosticAsOf?: number | null;
  total: number;
  values: Array<[string, ScreenValue]>;
  withHistory?: number;
  insufficientBars?: number;
  stale?: number;
  eligible?: number;
  atAsOf?: number;
}) => ({
  schemaVersion: 1 as const,
  algorithmVersion: MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION,
  scanComplete: true as const,
  timeframe,
  historyBars: MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS,
  settledEndTime: NOW,
  candleRevision: 7,
  asOf,
  diagnosticAsOf,
  universe: { version: 'us-stocks-test-v1', hash: 'test-universe-hash', total },
  coverage: {
    withHistory,
    insufficientBars,
    stale,
    eligible,
    atAsOf,
    evaluated: values.length,
    failed: 0 as const,
  },
  values,
});

const rows = [
  {
    id: 'STOCK:CURR',
    symbol: 'CURR',
    name: 'Current Corp.',
    assetGroup: 'stocks' as const,
    venue: 'NASDAQ',
    market: 'america',
    currency: 'USD',
    price: 100,
    change: 1,
    changePercent: 1,
    high: 101,
    low: 99,
    volume: 1_000_000,
    quoteVolume: 100_000_000,
  },
  {
    id: 'STOCK:STALE',
    symbol: 'STALE',
    name: 'Stale Corp.',
    assetGroup: 'stocks' as const,
    venue: 'NYSE',
    market: 'america',
    currency: 'USD',
    price: 50,
    change: -1,
    changePercent: -1,
    high: 51,
    low: 49,
    volume: 500_000,
    quoteVolume: 50_000_000,
  },
];

const query = {
  ...DEFAULT_SCANNER_FILTERS,
  fieldFilters: [
    {
      field: 'macdFourBarDivergence' as const,
      operator: 'is' as const,
      value: 'buy',
      timeframe: '120' as const,
    },
  ],
  offset: 0,
  limit: 50,
};

Date.now = () => NOW;
try {
  try {
    let requestedUrl = '';
    let requestedInit: RequestInit | undefined;
    globalThis.fetch = async (input, init) => {
      requestedUrl = String(input);
      requestedInit = init;
      return new Response(
        JSON.stringify(
          screenResult({
            timeframe: '1D',
            asOf: currentDailyAsOf,
            total: 2,
            values: [
              ['CURR', 1],
              ['STALE', 0],
            ],
          }),
        ),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const valid = await fetchLakeMacdDivergenceScreenResult({
      timeframe: '1D',
      endTime: NOW,
      timeoutMs: 5_000,
    });
    assert(valid, 'a valid compact MACD screen response crosses the HTTP boundary');
    assert.equal(requestedUrl, 'http://market-data.test/screens/macd-divergence');
    assert.equal(requestedInit?.method, 'POST');
    assert.equal(new Headers(requestedInit?.headers).get('content-type'), 'application/json');
    assert.equal(requestedInit?.cache, 'no-store');
    assert(requestedInit?.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(String(requestedInit?.body)), {
      timeframe: '1D',
      endTime: NOW,
    });
    assert.deepEqual(valid.values, [
      ['CURR', 1],
      ['STALE', 0],
    ]);

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ schemaVersion: 1 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    assert.equal(
      await fetchLakeMacdDivergenceScreenResult({ timeframe: '1D', endTime: NOW }),
      null,
      'a schema-invalid 2xx response fails closed',
    );

    globalThis.fetch = async () => new Response('not JSON', { status: 200 });
    assert.equal(
      await fetchLakeMacdDivergenceScreenResult({ timeframe: '1D', endTime: NOW }),
      null,
      'a non-JSON 2xx response fails closed',
    );

    globalThis.fetch = async () => new Response('unavailable', { status: 503 });
    assert.equal(
      await fetchLakeMacdDivergenceScreenResult({ timeframe: '1D', endTime: NOW }),
      null,
      'a non-2xx response fails closed',
    );

    const callerAbort = new AbortController();
    let combinedSignal: AbortSignal | null = null;
    globalThis.fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        combinedSignal = init?.signal ?? null;
        assert(combinedSignal, 'the lake request binds an abort signal');
        combinedSignal.addEventListener('abort', () => reject(combinedSignal?.reason), {
          once: true,
        });
      });
    const abortedRequest = fetchLakeMacdDivergenceScreenResult({
      timeframe: '1D',
      endTime: NOW,
      signal: callerAbort.signal,
    });
    callerAbort.abort();
    await assert.rejects(
      abortedRequest,
      (error: unknown) => error instanceof DOMException && error.name === 'AbortError',
      'a caller abort propagates as AbortError instead of becoming null',
    );
    assert.equal(combinedSignal?.aborted, true);
  } finally {
    globalThis.fetch = originalFetch;
  }

  let fetches = 0;
  const fetchMacdScreen = async (request: { timeframe: ScreenTimeframe; endTime?: number }) => {
    fetches += 1;
    assert.equal(request.timeframe, '120');
    assert.equal(request.endTime, NOW);
    return screenResult({
      timeframe: '120',
      asOf: currentTwoHourAsOf,
      total: 2,
      values: [['CURR', 1]],
      stale: 1,
    });
  };

  const partial = await resolveScannerLocalSeries(rows, query, { fetchMacdScreen });
  assert.equal(fetches, 1, 'one compact screen replaces every per-symbol candle batch');
  assert.deepEqual(
    partial.rows.map((row) => row.symbol),
    ['CURR'],
    'a stale symbol missing from the compact values is excluded rather than made neutral',
  );
  assert.equal(partial.rows[0]!.technicals?.['M4D|120'], 1);
  assert.equal(partial.warnings.length, 1);
  assert.match(
    partial.warnings[0]!,
    /1 of 2 stocks; missing, stale, or short histories were excluded/,
  );

  await assert.rejects(
    resolveScannerLocalSeries(rows, query, { complete: true, fetchMacdScreen }),
    /Canonical MACD candles are temporarily unavailable for 1 scanner symbols/,
    'strict complete scans still fail closed when a requested symbol was not evaluated',
  );
  assert.equal(fetches, 2, 'cross-request result reuse belongs to the market-data service cache');

  const cohortRows = Array.from({ length: 201 }, (_unused, index) => {
    const symbol = `S${String(index).padStart(3, '0')}`;
    return {
      ...rows[0]!,
      id: `STOCK:${symbol}`,
      symbol,
      name: `Cohort ${index}`,
      quoteVolume: 1_000_000 - index,
    };
  });
  const cohortQuery = {
    ...DEFAULT_SCANNER_FILTERS,
    fieldFilters: [
      {
        field: 'macdFourBarDivergence' as const,
        operator: 'is' as const,
        value: 'buy',
        timeframe: '1D' as const,
      },
    ],
    offset: 0,
    limit: 50,
  };
  let cohortFetches = 0;
  const cohortValues = cohortRows.map(
    (row, index) => [row.symbol, index === 200 ? 1 : 0] as [string, ScreenValue],
  );
  const fullUniverse = await resolveScannerLocalSeries(cohortRows, cohortQuery, {
    fetchMacdScreen: async (request: { timeframe: ScreenTimeframe; endTime?: number }) => {
      cohortFetches += 1;
      assert.equal(request.timeframe, '1D');
      assert.equal(request.endTime, NOW);
      return screenResult({
        timeframe: '1D',
        asOf: currentDailyAsOf,
        total: cohortRows.length,
        values: cohortValues,
      });
    },
  });
  assert.equal(cohortFetches, 1);
  assert.equal(
    fullUniverse.rows.length,
    201,
    'the first screen covers symbols beyond the old 200 cap',
  );
  assert.deepEqual(
    filterScannerRows(fullUniverse.rows, cohortQuery).map((row) => row.symbol),
    ['S200'],
    'a signal beyond the former Next candle-cache boundary is visible immediately',
  );
  assert.deepEqual(fullUniverse.warnings, []);

  const pluralityRows = cohortRows.map((row, index) => {
    const symbol = `P${String(index).padStart(3, '0')}`;
    return { ...row, id: `STOCK:${symbol}`, symbol, name: `Plurality ${index}` };
  });
  let pluralityFetches = 0;
  const freshMinority = await resolveScannerLocalSeries(pluralityRows, cohortQuery, {
    fetchMacdScreen: async () => {
      pluralityFetches += 1;
      return screenResult({
        timeframe: '1D',
        asOf: currentDailyAsOf,
        diagnosticAsOf: staleDailyAsOf,
        total: pluralityRows.length,
        values: [['P200', 1]],
        stale: 200,
      });
    },
  });
  assert.equal(pluralityFetches, 1);
  assert.deepEqual(
    freshMinority.rows.map((row) => row.symbol),
    ['P200'],
  );
  assert.match(freshMinority.warnings[0]!, /2026-08-20T13:30:00.000Z/);
  assert.match(freshMinority.warnings[0]!, /1 of 201 stocks/);

  const multiTimeframeQuery = {
    ...query,
    fieldFilters: [
      query.fieldFilters[0]!,
      {
        field: 'macdFourBarDivergence' as const,
        operator: 'is' as const,
        value: 'sell',
        timeframe: '1D' as const,
      },
    ],
  };
  const requestedTimeframes: string[] = [];
  let releaseFirstTimeframe!: () => void;
  const firstTimeframeBlocked = new Promise<void>((resolve) => {
    releaseFirstTimeframe = resolve;
  });
  const multiTimeframePromise = resolveScannerLocalSeries(rows, multiTimeframeQuery, {
    fetchMacdScreen: async ({ timeframe }: { timeframe: ScreenTimeframe }) => {
      requestedTimeframes.push(timeframe);
      if (timeframe === '120') await firstTimeframeBlocked;
      return screenResult({
        timeframe,
        asOf: timeframe === '120' ? currentTwoHourAsOf : currentDailyAsOf,
        total: 2,
        values:
          timeframe === '120'
            ? [
                ['CURR', 1],
                ['STALE', 0],
              ]
            : [
                ['CURR', -1],
                ['STALE', -1],
              ],
      });
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(
    requestedTimeframes,
    ['120'],
    'a later timeframe does not spend its timeout waiting behind the service cold-scan gate',
  );
  releaseFirstTimeframe();
  const multiTimeframe = await multiTimeframePromise;
  assert.deepEqual(requestedTimeframes, ['120', '1D']);
  assert.deepEqual(
    filterScannerRows(multiTimeframe.rows, multiTimeframeQuery).map((row) => row.symbol),
    ['CURR'],
    'multiple compact screens attach independent values and retain scanner AND semantics',
  );

  const atomicRequests: string[] = [];
  await assert.rejects(
    resolveScannerLocalSeries(rows, multiTimeframeQuery, {
      fetchMacdScreen: async ({ timeframe }: { timeframe: ScreenTimeframe }) => {
        atomicRequests.push(timeframe);
        return timeframe === '120'
          ? screenResult({
              timeframe,
              asOf: currentTwoHourAsOf,
              total: 2,
              values: [
                ['CURR', 1],
                ['STALE', 0],
              ],
            })
          : null;
      },
    }),
    /Canonical MACD screening is temporarily unavailable/,
    'one failed timeframe rejects the whole local-resolution result',
  );
  assert.deepEqual(atomicRequests, ['120', '1D']);

  let zeroCandidateFetches = 0;
  const noCandidates = await resolveScannerLocalSeries(
    rows,
    { ...query, minPrice: '1000' },
    {
      fetchMacdScreen: async () => {
        zeroCandidateFetches += 1;
        return null;
      },
    },
  );
  assert.deepEqual(noCandidates, { rows: [], warnings: [] });
  assert.equal(zeroCandidateFetches, 0, 'a known-empty candidate set skips the full-universe scan');

  await assert.rejects(
    resolveScannerLocalSeries(rows, query, { fetchMacdScreen: async () => null }),
    'an unavailable compact screen fails atomically instead of returning partial rows',
  );
} finally {
  Date.now = originalNow;
  globalThis.fetch = originalFetch;
  if (originalMarketDataUrl === undefined) delete process.env.MARKET_DATA_URL;
  else process.env.MARKET_DATA_URL = originalMarketDataUrl;
}

console.log('scanner compact MACD resolver tests passed');

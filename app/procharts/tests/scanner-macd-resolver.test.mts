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

const { DEFAULT_SCANNER_FILTERS } = await import('../lib/scanner.ts');
const { resolveScannerLocalSeries } = await import('../lib/scannerBars.ts');

const NOW = Date.UTC(2026, 7, 21, 18);
const originalNow = Date.now;

const hourlyTuple = (time: number, index: number) =>
  [time, 100 + index, 102 + index, 99 + index, 101 + index, 1_000 + index] as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];

const regularHourlyTimes = (includeCurrentSession: boolean): number[] => {
  const times: number[] = [];
  for (let daysBack = 20; daysBack >= 0; daysBack -= 1) {
    const date = new Date(Date.UTC(2026, 7, 21 - daysBack));
    const weekday = date.getUTCDay();
    if (weekday === 0 || weekday === 6 || (!includeCurrentSession && daysBack === 0)) continue;
    const sourceBars = daysBack === 0 ? 4 : 7;
    for (let index = 0; index < sourceBars; index += 1) {
      times.push(
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 13 + index, 30),
      );
    }
  }
  return times;
};

const currentTimes = regularHourlyTimes(true);
const staleTimes = regularHourlyTimes(false);
const sourceAsOf = currentTimes.at(-1)!;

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

let fetches = 0;
const fetchMacdBatch = async (request: {
  venue: 'stocks' | 'indices';
  symbols: string[];
  interval: string;
  limit: number;
  endTime?: number;
}) => {
  fetches += 1;
  assert.equal(request.venue, 'stocks');
  assert.deepEqual(request.symbols, ['CURR', 'STALE']);
  assert.equal(request.interval, '1h', '2h scanner candles derive from canonical 1h rows');
  assert.equal(request.limit, 500, '2h requests double the source history before aggregation');
  assert.equal(request.endTime, NOW);
  return {
    venue: 'stocks' as const,
    interval: '1h',
    asOf: sourceAsOf,
    coverage: 1,
    requested: 2,
    series: [
      {
        symbol: 'CURR',
        latestTime: sourceAsOf,
        candles: currentTimes.map(hourlyTuple),
      },
      {
        symbol: 'STALE',
        latestTime: staleTimes.at(-1)!,
        candles: staleTimes.map(hourlyTuple),
      },
    ],
  };
};

Date.now = () => NOW;
try {
  const partial = await resolveScannerLocalSeries(rows, query, { fetchMacdBatch });
  assert.equal(fetches, 1);
  assert.deepEqual(
    partial.rows.map((row) => row.symbol),
    ['CURR'],
    'a stale symbol is excluded instead of being treated as a neutral signal',
  );
  assert.equal(typeof partial.rows[0]!.technicals?.['M4D|120'], 'number');
  assert.equal(partial.warnings.length, 1);
  assert.match(partial.warnings[0]!, /1 of 2 stocks; missing or stale histories were excluded/);

  await assert.rejects(
    resolveScannerLocalSeries(rows, query, { complete: true, fetchMacdBatch }),
    /Canonical MACD candles are temporarily unavailable for 1 scanner symbols/,
    'complete scans fail closed when any requested history is stale',
  );
  assert.equal(fetches, 1, 'the strict retry reuses the bounded fresh cache entry');

  const currentDailyAsOf = Date.UTC(2026, 7, 20, 13, 30);
  const staleDailyAsOf = Date.UTC(2026, 7, 6, 13, 30);
  const dailyTimesThrough = (end: number): number[] => {
    const times: number[] = [];
    for (let time = end; times.length < 60; time -= 24 * 60 * 60 * 1_000) {
      const weekday = new Date(time).getUTCDay();
      if (weekday !== 0 && weekday !== 6) times.push(time);
    }
    return times.reverse();
  };
  const dailyTuple = (time: number, index: number) =>
    [time, 200 + index, 202 + index, 199 + index, 201 + index, 2_000 + index] as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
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
  const fetchCohortBatch = async (request: {
    venue: 'stocks' | 'indices';
    symbols: string[];
    interval: string;
    limit: number;
    endTime?: number;
  }) => {
    cohortFetches += 1;
    assert.equal(request.interval, '1d');
    assert.equal(request.limit, 250);
    assert.equal(request.endTime, NOW);
    const asOf = request.symbols.length === 200 ? currentDailyAsOf : staleDailyAsOf;
    const times = dailyTimesThrough(asOf);
    return {
      venue: 'stocks' as const,
      interval: '1d',
      asOf,
      coverage: request.symbols.length,
      requested: request.symbols.length,
      series: request.symbols.map((symbol) => ({
        symbol,
        latestTime: asOf,
        candles: times.map(dailyTuple),
      })),
    };
  };

  const firstCohortPass = await resolveScannerLocalSeries(cohortRows, cohortQuery, {
    fetchMacdBatch: fetchCohortBatch,
  });
  assert.equal(cohortFetches, 1, 'an interactive pass keeps the 200-symbol request bound');
  assert.equal(firstCohortPass.rows.length, 200);

  const crossBatch = await resolveScannerLocalSeries(cohortRows, cohortQuery, {
    fetchMacdBatch: fetchCohortBatch,
  });
  assert.equal(cohortFetches, 2, 'the next pass resolves the final cached cohort');
  assert.equal(
    crossBatch.rows.length,
    200,
    'one stale chunk cannot pull the current 200-symbol cohort back to its old candle',
  );
  assert.equal(crossBatch.warnings.length, 1);
  assert.match(crossBatch.warnings[0]!, /2026-08-20T13:30:00.000Z/);
  assert.match(crossBatch.warnings[0]!, /200 of 201 stocks/);

  await assert.rejects(
    resolveScannerLocalSeries(cohortRows, cohortQuery, {
      complete: true,
      fetchMacdBatch: fetchCohortBatch,
    }),
    /Canonical MACD candles are temporarily unavailable for 1 scanner symbols/,
    'a complete scan still fails closed for the stale one-symbol cohort',
  );
  assert.equal(cohortFetches, 2, 'the complete retry reuses both bounded cache cohorts');

  const pluralityRows = cohortRows.map((row, index) => {
    const symbol = `P${String(index).padStart(3, '0')}`;
    return { ...row, id: `STOCK:${symbol}`, symbol, name: `Plurality ${index}` };
  });
  let pluralityFetches = 0;
  const fetchStalePluralityBatch = async (request: {
    venue: 'stocks' | 'indices';
    symbols: string[];
    interval: string;
    limit: number;
    endTime?: number;
  }) => {
    pluralityFetches += 1;
    const asOf = request.symbols.length === 200 ? staleDailyAsOf : currentDailyAsOf;
    const times = dailyTimesThrough(asOf);
    return {
      venue: 'stocks' as const,
      interval: '1d',
      asOf,
      coverage: request.symbols.length,
      requested: request.symbols.length,
      series: request.symbols.map((symbol) => ({
        symbol,
        latestTime: asOf,
        candles: times.map(dailyTuple),
      })),
    };
  };

  const staleOnlyPass = await resolveScannerLocalSeries(pluralityRows, cohortQuery, {
    fetchMacdBatch: fetchStalePluralityBatch,
  });
  assert.equal(staleOnlyPass.rows.length, 0);
  assert.match(staleOnlyPass.warnings[0]!, /2026-08-06T13:30:00.000Z/);

  const freshMinorityPass = await resolveScannerLocalSeries(pluralityRows, cohortQuery, {
    fetchMacdBatch: fetchStalePluralityBatch,
  });
  assert.equal(pluralityFetches, 2);
  assert.equal(
    freshMinorityPass.rows.length,
    1,
    'a stale plurality is excluded before it can suppress a smaller current cohort',
  );
  assert.match(freshMinorityPass.warnings[0]!, /2026-08-20T13:30:00.000Z/);
  assert.match(freshMinorityPass.warnings[0]!, /1 of 201 stocks/);
} finally {
  Date.now = originalNow;
}

console.log('scanner MACD lake resolver tests passed');

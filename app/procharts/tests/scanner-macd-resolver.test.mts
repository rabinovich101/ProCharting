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
} finally {
  Date.now = originalNow;
}

console.log('scanner MACD lake resolver tests passed');

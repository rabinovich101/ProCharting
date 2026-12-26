import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { validateCandle } from '../src/types.ts';
import {
  canonicalizePeriodCandles,
  fetchStockCandlesWithProvider,
  parseYahooCandles,
} from '../src/upstream/stocks.ts';

/**
 * Yahoo's `1wk` and `1d` answers of Saturday 2026-12-26. The week's last session was Thursday 12-24. The
 * week row holds that day already and the quote row carries it again.
 */

interface Payload {
  chart: {
    result: {
      meta: {
        regularMarketTime: number;
        currentTradingPeriod: { regular: { start: number; end: number } };
      };
      timestamp: number[];
      indicators: {
        quote: Record<'open' | 'high' | 'low' | 'close' | 'volume', (number | null)[]>[];
      };
    }[];
  };
}
type Answers = Record<'1wk' | '1d', Payload>;

const captured = JSON.parse(
  readFileSync(
    new URL('./fixtures/yahoo-1wk-closed-week-2026-12-26.json', import.meta.url),
    'utf8',
  ),
) as { capturedAt: string; symbols: Record<string, Answers> };

const NOW = Date.parse(captured.capturedAt);
const WEEK = Date.parse('2026-12-21T05:00:00Z');
const WEEK_ROW = 1;
const QUOTE_ROW = 2;
const answersOf = (symbol: string): Answers => structuredClone(captured.symbols[symbol]);
const rowsOf = (payload: Payload) => payload.chart.result[0].indicators.quote[0];
const metaOf = (payload: Payload) => payload.chart.result[0].meta;

const fetchWeek = async (symbol: string, answers: Partial<Answers>, now = NOW) => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const requests: string[] = [];
  Date.now = () => now;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const interval = new URL(String(input)).searchParams.get('interval') as keyof Answers;
    requests.push(interval);
    const answer = answers[interval];
    return answer
      ? new Response(JSON.stringify(answer), { status: 200 })
      : new Response('{}', { status: 503 });
  }) as typeof fetch;
  try {
    const result = await fetchStockCandlesWithProvider(symbol, '1w', WEEK, now, 10, 8_000);
    assert.equal(result.candles.length, 1);
    assert.equal(result.degraded, false);
    return { week: result.candles[0], requests };
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
};

/** The plain merge of the two rows: what the week is without a proof. */
const mergedWeek = (symbol: string, answers: Answers) => ({
  ...canonicalizePeriodCandles(
    parseYahooCandles(answers['1wk'], symbol, '1w'),
    '1w',
    [],
    'America/New_York',
  ).at(-1)!,
  sourceProvider: 'yahoo',
});

const assertUntouched = async (symbol: string, answers: Answers, now?: number) => {
  const { week, requests } = await fetchWeek(symbol, answers, now);
  assert.deepEqual(week, mergedWeek(symbol, answers), symbol);
  return requests;
};

test("a closed week counts its last day once: Yahoo's own week volume", async () => {
  const volumes: Record<string, number> = { SPY: 154_793_600, AAPL: 108_991_400 };
  for (const symbol of ['SPY', 'AAPL', 'MSFT', 'KO', 'IWM', 'VST', 'CMI', 'F']) {
    const answers = answersOf(symbol);
    const weekVolume = rowsOf(answers['1wk']).volume[WEEK_ROW]!;
    if (volumes[symbol]) assert.equal(weekVolume, volumes[symbol]);
    const merged = mergedWeek(symbol, answers);
    assert.ok(merged.volume > weekVolume, 'the plain merge counts the day twice');
    const { week, requests } = await fetchWeek(symbol, answers);
    assert.deepEqual(week, { ...merged, volume: weekVolume }, `${symbol}: only the volume differs`);
    assert.deepEqual(requests, ['1wk', '1d']);
  }
});

test('a quote whose volume is not proven to be in the week stays', async () => {
  // RTON's quote of 5,000 shares beside a day of 9,880, BFCH's of 127,292,760 beside 190.
  // AITX's price is 0.0001 in every row. INFX has no session on the quote's day, 12-25.
  for (const symbol of ['RTON', 'BFCH', 'AITX', 'INFX']) {
    await assertUntouched(symbol, answersOf(symbol));
  }
});

test('a quote of 0.000001 keeps its price and its volume', async () => {
  for (const symbol of ['IPCIQ', 'GHGH', 'GSNC', 'NSPDF']) {
    const answers = answersOf(symbol);
    await assertUntouched(symbol, answers);
    assert.ok(mergedWeek(symbol, answers).low < 0.000002);
  }
});

test('an open session adds its live row and asks for nothing', async () => {
  const answers = answersOf('SPY');
  const { start, end } = metaOf(answers['1wk']).currentTradingPeriod.regular;
  assert.deepEqual(await assertUntouched('SPY', answers, start * 1000), ['1wk']);
  assert.deepEqual(await assertUntouched('SPY', answers, end * 1000 - 1), ['1wk']);
  const { week } = await fetchWeek('SPY', answers, end * 1000);
  assert.equal(week.volume, 154_793_600);
});

test('a week row that lacks the last day still gets it from the quote', async () => {
  const answers = answersOf('SPY');
  const days = rowsOf(answers['1d']).volume;
  rowsOf(answers['1wk']).volume[WEEK_ROW]! -= days.at(-1)!;
  await assertUntouched('SPY', answers);
  assert.equal(mergedWeek('SPY', answers).volume, 154_793_600 + 41);
});

test('a missing, empty or changed day proves nothing', async () => {
  const change = async (edit: (volumes: (number | null)[], answers: Answers) => void) => {
    const answers = answersOf('SPY');
    edit(rowsOf(answers['1d']).volume, answers);
    await assertUntouched('SPY', answers);
  };
  const last = rowsOf(answersOf('SPY')['1d']).volume.length - 1;
  // The last day as Yahoo's null placeholder, and one in the middle.
  for (const index of [last, last - 1]) {
    await change((_, answers) => {
      for (const column of Object.values(rowsOf(answers['1d']))) column[index] = null;
    });
  }
  await change((volumes) => (volumes[last - 1]! += 100));
  await change((volumes) => (volumes[last]! += 100));
  // Fewer than 50 shares round to a day of 0: the sum is the same with and without that day.
  await change((volumes, answers) => {
    rowsOf(answers['1wk']).volume[WEEK_ROW]! -= volumes[last]!;
    rowsOf(answers['1wk']).volume[QUOTE_ROW] = 40;
    volumes[last] = 0;
  });
});

test('without the daily answer the week is the plain merge, not a failure', async () => {
  const answers = answersOf('SPY');
  const { week } = await fetchWeek('SPY', { '1wk': answers['1wk'] });
  assert.deepEqual(week, mergedWeek('SPY', answers));
});

test('a proven volume leaves an impossible quote row in the merge', async () => {
  // A quote on the price from before a split, but for its close (NXTC): its range has to reach the merge.
  const answers = answersOf('SPY');
  const quote = rowsOf(answers['1wk']);
  for (const field of ['open', 'high', 'low'] as const) quote[field][QUOTE_ROW]! /= 3;
  const row = parseYahooCandles(answers['1wk'], 'SPY', '1w').at(-1)!;
  assert.notEqual(validateCandle(row), null);
  const { week } = await fetchWeek('SPY', answers);
  assert.deepEqual(week, { ...mergedWeek('SPY', answers), volume: 154_793_600 });
});

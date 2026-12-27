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

let askedSymbols = 0;
/** A name no earlier test asked for, so none of its verdicts are remembered here. */
const freshName = (): string => `T${(askedSymbols += 1)}`;

const fetchWeek = async (name: string, answers: Partial<Answers>, now = NOW) => {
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
      : new Response('{}', { status: 400 });
  }) as typeof fetch;
  try {
    const result = await fetchStockCandlesWithProvider(name, '1w', WEEK, now, 10, 8_000);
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
  const { week, requests } = await fetchWeek(freshName(), answers, now);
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
    const { week, requests } = await fetchWeek(freshName(), answers);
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
  const { week } = await fetchWeek(freshName(), answers, end * 1000);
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
  const { week } = await fetchWeek(freshName(), { '1wk': answers['1wk'] });
  assert.deepEqual(week, mergedWeek('SPY', answers));
});

test('a proven volume leaves an impossible quote row in the merge', async () => {
  // A quote on the price from before a split, but for its close (NXTC): its range has to reach the merge.
  const answers = answersOf('SPY');
  const quote = rowsOf(answers['1wk']);
  for (const field of ['open', 'high', 'low'] as const) quote[field][QUOTE_ROW]! /= 3;
  const row = parseYahooCandles(answers['1wk'], 'SPY', '1w').at(-1)!;
  assert.notEqual(validateCandle(row), null);
  const { week } = await fetchWeek(freshName(), answers);
  assert.deepEqual(week, { ...mergedWeek('SPY', answers), volume: 154_793_600 });
});

test('a proof outlives a failed daily request, and nothing else', async () => {
  const answers = answersOf('SPY');
  const onlyWeek = { '1wk': answers['1wk'] };
  const name = freshName();
  const doubled = mergedWeek('SPY', answers).volume;
  // A failure is not remembered: the next poll asks again and proves it.
  assert.equal((await fetchWeek(name, onlyWeek)).week.volume, doubled);
  assert.equal((await fetchWeek(name, answers)).week.volume, 154_793_600);
  const later = await fetchWeek(name, onlyWeek, NOW + 24 * 3_600_000);
  assert.equal(later.week.volume, 154_793_600);
  assert.deepEqual(later.requests, ['1wk']);
  // Another stock, week volume, quote volume or quote time is another question.
  assert.equal((await fetchWeek(freshName(), onlyWeek)).week.volume, doubled);
  const edits: ((changed: Payload) => void)[] = [
    (changed) => (rowsOf(changed).volume[WEEK_ROW]! += 100),
    (changed) => (rowsOf(changed).volume[QUOTE_ROW]! += 1),
    (changed) => {
      metaOf(changed).regularMarketTime += 1;
      changed.chart.result[0].timestamp[QUOTE_ROW] += 1;
    },
  ];
  for (const edit of edits) {
    const changed = answersOf('SPY');
    edit(changed['1wk']);
    const { week, requests } = await fetchWeek(name, { '1wk': changed['1wk'] });
    assert.deepEqual(requests, ['1wk', '1d']);
    assert.equal(week.volume, mergedWeek('SPY', changed).volume);
  }
});

test('a week without a proof is asked about again after ten minutes', async () => {
  const answers = answersOf('SPY');
  const days = rowsOf(answers['1d']).volume;
  const lastDay = days.at(-1)!;
  days[days.length - 1] = 0;
  const name = freshName();
  assert.deepEqual((await fetchWeek(name, answers)).requests, ['1wk', '1d']);
  days[days.length - 1] = lastDay;
  assert.deepEqual((await fetchWeek(name, answers, NOW + 599_000)).requests, ['1wk']);
  const { week, requests } = await fetchWeek(name, answers, NOW + 600_000);
  assert.deepEqual(requests, ['1wk', '1d']);
  assert.equal(week.volume, 154_793_600);
});

test('beside the SIP rebuild of the settled week, also when the proof hangs', async () => {
  const previousWeek = Date.parse('2026-12-14T05:00:00Z');
  const answers = answersOf('SPY');
  const { timestamp } = answers['1d'].chart.result[0];
  const daily = rowsOf(answers['1d']);
  const bars = timestamp.flatMap((time, index) => {
    const date = new Date(time * 1000).toISOString().slice(0, 10);
    if (date > '2026-12-18') return [];
    const [o, h, l, c] = (['open', 'high', 'low', 'close'] as const).map(
      (key) => daily[key][index],
    );
    return [{ date, bar: { t: `${date}T05:00:00Z`, o, h, l, c, v: daily.volume[index]! + 7 } }];
  });
  assert.equal(bars.length, 5);
  const original = { fetch: globalThis.fetch, now: Date.now };
  const keys = ['ALPACA_API_KEY', 'ALPACA_SECRET_KEY'] as const;
  const env = keys.map((key) => process.env[key]);
  for (const key of keys) process.env[key] = 'test';
  Date.now = () => NOW;
  // The deadline of the hanging request does not keep the process alive on its own.
  const alive = setInterval(() => undefined, 1_000);
  try {
    for (const [name, hangs] of [
      ['SPYA', false],
      ['SPYB', true],
    ] as const) {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
        if (url.hostname === 'api.alpaca.markets') {
          return reply(bars.map(({ date }) => ({ date, open: '09:30', close: '16:00' })));
        }
        if (url.hostname === 'data.alpaca.markets') {
          return reply({ bars: bars.map(({ bar }) => bar).reverse(), next_page_token: null });
        }
        const interval = url.searchParams.get('interval') as keyof Answers;
        const isProof = interval === '1d' && Number(url.searchParams.get('period2')) * 1000 >= NOW;
        if (hangs && isProof) {
          return new Promise((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)),
          );
        }
        return reply(answers[interval]);
      }) as typeof fetch;
      const result = await fetchStockCandlesWithProvider(name, '1w', previousWeek, NOW, 10, 8_000);
      assert.equal(result.degraded, false, name);
      const [settled, closed] = result.candles;
      assert.equal(settled.sourceProvider, 'alpaca_sip', name);
      assert.equal(
        settled.volume,
        bars.reduce((sum, { bar }) => sum + bar.v, 0),
      );
      assert.equal(closed.volume, hangs ? mergedWeek('SPY', answers).volume : 154_793_600);
    }
  } finally {
    clearInterval(alive);
    globalThis.fetch = original.fetch;
    Date.now = original.now;
    keys.forEach((key, index) => {
      if (env[index] === undefined) delete process.env[key];
      else process.env[key] = env[index];
    });
  }
});

/** Four days of 100 shares. The week row ends on Wednesday (300) or on Thursday (400). */
const equalDays = (weekVolume: number): Answers => {
  const answers = answersOf('SPY');
  rowsOf(answers['1d']).volume.fill(100);
  rowsOf(answers['1wk']).volume[WEEK_ROW] = weekVolume;
  rowsOf(answers['1wk']).volume[QUOTE_ROW] = 100;
  return answers;
};

/** The ways Yahoo's daily answer can lack the day at an index. */
const LOST_DAY: Record<string, (daily: Payload, index: number) => void> = {
  'a null row': (daily, index) => {
    for (const column of Object.values(rowsOf(daily))) column[index] = null;
  },
  'a null volume': (daily, index) => (rowsOf(daily).volume[index] = null),
  'a zero volume': (daily, index) => (rowsOf(daily).volume[index] = 0),
  'no row at all': (daily, index) => {
    daily.chart.result[0].timestamp.splice(index, 1);
    for (const column of Object.values(rowsOf(daily))) column.splice(index, 1);
  },
};
const MONDAY = 5;

test('a day that is missing cannot prove that the last one was counted', async () => {
  // Without any one of them the days are 300 shares too, as many as the week that ends on Wednesday.
  for (const [how, lose] of Object.entries(LOST_DAY)) {
    for (const index of [MONDAY, MONDAY + 1, MONDAY + 2, MONDAY + 3]) {
      const answers = equalDays(300);
      lose(answers['1d'], index);
      const { week } = await fetchWeek(freshName(), answers);
      assert.equal(week.volume, 400, `${how}, day ${index - MONDAY}`);
    }
  }
});

test('a twin of one day cannot stand in for a missing one', async () => {
  const answers = equalDays(400);
  const { timestamp } = answers['1d'].chart.result[0];
  timestamp[MONDAY + 2] = timestamp[MONDAY + 1] + 60;
  assert.equal((await fetchWeek(freshName(), answers)).week.volume, 500);
});

test('an equal-volume week is still told apart when every day is there', async () => {
  assert.equal((await fetchWeek(freshName(), equalDays(300))).week.volume, 400);
  assert.equal((await fetchWeek(freshName(), equalDays(400))).week.volume, 400);
});

test('a missing day is not remembered as a proof once the day arrives', async () => {
  for (const [how, lose] of Object.entries(LOST_DAY)) {
    for (const [weekVolume, unproven] of [
      [300, 400],
      [400, 500],
    ]) {
      const name = freshName();
      const incomplete = equalDays(weekVolume);
      lose(incomplete['1d'], MONDAY + 2);
      const complete = equalDays(weekVolume);
      const poll = async (answers: Answers, after: number) => {
        const { week, requests } = await fetchWeek(name, answers, NOW + after);
        return [week.volume, requests.length];
      };
      assert.deepEqual(await poll(incomplete, 0), [unproven, 2], how);
      assert.deepEqual(await poll(complete, 599_000), [unproven, 1], how);
      // The week that lacks Thursday keeps the live row, the one that holds it counts it once.
      assert.deepEqual(await poll(complete, 600_000), [400, 2], how);
      assert.deepEqual(await poll(incomplete, 1_200_000), [400, weekVolume === 400 ? 1 : 2], how);
    }
  }
});

test('a holiday before the last day looks like a missing one, so the week stays', async () => {
  const answers = answersOf('SPY');
  const mondayVolume = rowsOf(answers['1d']).volume[MONDAY]!;
  LOST_DAY['no row at all'](answers['1d'], MONDAY);
  rowsOf(answers['1wk']).volume[WEEK_ROW]! -= mondayVolume;
  await assertUntouched('SPY', answers);
});

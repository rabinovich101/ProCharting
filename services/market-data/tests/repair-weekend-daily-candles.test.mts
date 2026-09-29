import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  formatWeekendDailyVerdict,
  parseWeekendRepairArgs,
  planWeekendDailyRepair,
  type WeekendDailyRow,
} from '../src/repair-weekend-daily-candles.ts';

type YahooRow = [string, number | null, number | null, number | null, number | null, number | null];

/** A Yahoo `1d` payload in the shape it is served, rows given as ISO keys. */
const yahooDaily = (exchangeTimezoneName: string, rows: readonly YahooRow[]) => ({
  chart: {
    result: [
      {
        meta: { exchangeTimezoneName },
        timestamp: rows.map(([iso]) => Date.parse(iso) / 1000),
        indicators: {
          quote: [
            {
              open: rows.map((row) => row[1]),
              high: rows.map((row) => row[2]),
              low: rows.map((row) => row[3]),
              close: rows.map((row) => row[4]),
              volume: rows.map((row) => row[5]),
            },
          ],
        },
      },
    ],
    error: null,
  },
});

const storedRow = (
  venue: WeekendDailyRow['venue'],
  symbol: string,
  iso: string,
  [open, high, low, close, volume]: [number, number, number, number, number],
): WeekendDailyRow => ({
  venue,
  symbol,
  time: Date.parse(iso),
  open,
  high,
  low,
  close,
  volume,
  sourceProvider: 'yahoo',
});

// Yahoo's own GC=F rows around the stored Sunday, fetched 2026-09-29. It serves Monday 09-28 as
// a null placeholder, so the next valued row is Tuesday.
const GOLD_YAHOO: YahooRow[] = [
  ['2026-09-24T04:00:00Z', 4324.39990234375, 4338, 4278.2998046875, 4298, 164814],
  ['2026-09-25T04:00:00Z', 4309.5, 4351.60009765625, 4289.2001953125, 4321.2001953125, 164814],
  ['2026-09-28T04:00:00Z', null, null, null, null, null],
  ['2026-09-29T04:00:00Z', 4150.10009765625, 4180.89990234375, 4145.2001953125, 4174.60009765625, 42950],
];
const GOLD_SUNDAY = storedRow('commodities', 'GC=F', '2026-09-27T04:00:00Z', [
  4315, 4315.60009765625, 4246.2001953125, 4254, 22734,
]);

test('a stored Sunday Yahoo never published is planned for deletion with its proof', () => {
  const [verdict] = planWeekendDailyRepair(
    [GOLD_SUNDAY],
    yahooDaily('America/New_York', GOLD_YAHOO),
  );
  assert.deepEqual(verdict, {
    action: 'delete',
    row: GOLD_SUNDAY,
    yahooRow: 'absent',
    previousKey: Date.parse('2026-09-25T04:00:00Z'),
    nextKey: Date.parse('2026-09-29T04:00:00Z'),
  });
  assert.equal(
    formatWeekendDailyVerdict(verdict!),
    '[repair-weekend-daily] delete commodities:GC=F 2026-09-27T04:00:00.000Z ' +
      '(Sun, 09/27/2026, 00:00 New York) stored O=4315 H=4315.60009765625 L=4246.2001953125 ' +
      'C=4254 V=22734 source=yahoo; Yahoo: absent between valued rows ' +
      '2026-09-25T04:00:00.000Z and 2026-09-29T04:00:00.000Z',
  );
});

test("a Sunday Yahoo serves as a null placeholder is still one it never published", () => {
  // DX-Y.NYB's stored 09-20 row is the fold of that evening's minutes.
  const sunday = storedRow('forex', 'DX-Y.NYB', '2026-09-20T04:00:00Z', [
    100.251998901367, 100.279998779297, 100.203002929688, 100.261001586914, 0,
  ]);
  const [verdict] = planWeekendDailyRepair(
    [sunday],
    yahooDaily('America/New_York', [
      ['2026-09-18T04:00:00Z', 100.23999786376953, 100.55999755859375, 100.16999816894531, 100.22000122070312, 0],
      ['2026-09-20T04:00:00Z', null, null, null, null, null],
      ['2026-09-21T04:00:00Z', 100.25, 100.44999694824219, 100.18000030517578, 100.43000030517578, 0],
    ]),
  );
  assert.equal(verdict?.action, 'delete');
  assert.equal(verdict?.action === 'delete' && verdict.yahooRow, 'null placeholder');
});

test('every stored Sunday of a series is decided against one response', () => {
  // PA=F holds both Sundays.
  const verdicts = planWeekendDailyRepair(
    [
      storedRow('commodities', 'PA=F', '2026-09-20T04:00:00Z', [1316.5, 1320, 1315.5, 1320, 47]),
      storedRow('commodities', 'PA=F', '2026-09-27T04:00:00Z', [1275, 1275, 1236, 1236.5, 737]),
    ],
    yahooDaily('America/New_York', [
      ['2026-09-18T04:00:00Z', 1295.5, 1306.199951171875, 1291.5, 1306.199951171875, 2],
      ['2026-09-21T04:00:00Z', 1302.9000244140625, 1302.9000244140625, 1302.9000244140625, 1302.9000244140625, 0],
      ['2026-09-25T04:00:00Z', 1263.699951171875, 1263.699951171875, 1263.699951171875, 1263.699951171875, 0],
      ['2026-09-28T04:00:00Z', 1219, 1219.5, 1201.5, 1209.800048828125, 0],
    ]),
  );
  assert.deepEqual(
    verdicts.map((verdict) => verdict.action === 'delete' && [verdict.previousKey, verdict.nextKey].map((key) => new Date(key).toISOString())),
    [
      ['2026-09-18T04:00:00.000Z', '2026-09-21T04:00:00.000Z'],
      ['2026-09-25T04:00:00.000Z', '2026-09-28T04:00:00.000Z'],
    ],
  );
});

test('a weekend row is kept unless every condition is proven', () => {
  const keep = (payload: unknown, row: WeekendDailyRow = GOLD_SUNDAY) => {
    const [verdict] = planWeekendDailyRepair([row], payload);
    assert.equal(verdict?.action, 'keep');
    return verdict?.action === 'keep' ? verdict.reason : '';
  };

  assert.match(keep(yahooDaily('Europe/London', GOLD_YAHOO)), /Europe\/London time/);
  assert.match(
    keep(
      yahooDaily('America/New_York', [
        ...GOLD_YAHOO.slice(0, 2),
        ['2026-09-27T04:00:00Z', 4315, 4315.6, 4246.2, 4254, 22734],
        ...GOLD_YAHOO.slice(2),
      ]),
    ),
    /publishes a valued row/,
  );
  // The Sunday that is still running: Yahoo has nothing valued after it yet.
  assert.match(keep(yahooDaily('America/New_York', GOLD_YAHOO.slice(0, 3))), /unproven/);
  assert.match(keep({ chart: { result: null, error: { code: 'Not Found' } } }), /no daily rows/);
});

test('the cleanup is a dry run over the non-stock Yahoo venues unless told otherwise', () => {
  assert.deepEqual(parseWeekendRepairArgs([]), {
    apply: false,
    venues: ['indices', 'forex', 'commodities', 'bonds'],
  });
  assert.deepEqual(parseWeekendRepairArgs(['--venue=commodities', '--apply']), {
    apply: true,
    venues: ['commodities'],
  });
  assert.throws(() => parseWeekendRepairArgs(['--venue=crypto']), /--venue must be one of/);
  assert.throws(() => parseWeekendRepairArgs(['--apply', '--apply']), /Duplicate option/);
  assert.throws(() => parseWeekendRepairArgs(['--apply=yes']), /Unknown or malformed option/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  findTrustedDailyBasis,
  isSamePriceBasis,
  isSpinOffFactor,
  judgeSipSession,
  selectYahooOnlyDays,
} from '../src/upstream/sip-basis.ts';
import type { Candle } from '../src/types.ts';

/**
 * New York date, SIP open, SIP close, Yahoo close; null where Yahoo has no row. Yahoo's open is
 * SIP's on Yahoo's basis, unless the row gives another one.
 */
type SessionRow = [
  date: string,
  sipOpen: number,
  sipClose: number,
  yahooClose: number | null,
  yahooOpen?: number,
];

const at = (date: string): number => Date.parse(`${date}T14:30:00Z`);
const candle = (date: string, open: number, close: number, volume = 1_000): Candle => ({
  time: at(date),
  open,
  high: Math.max(open, close),
  low: Math.min(open, close),
  close,
  volume,
});
const NEVER = Number.MAX_SAFE_INTEGER;
const judge = (rows: readonly SessionRow[], laterYahoo: readonly Candle[] = []) => {
  const sip = rows.map(([date, open, close]) => candle(date, open, close));
  const yahoo = [
    ...rows.flatMap(([date, sipOpen, sipClose, close, open]) =>
      close === null ? [] : [candle(date, open ?? (sipOpen * close) / sipClose, close)],
    ),
    ...laterYahoo,
  ];
  const trusted = findTrustedDailyBasis(sip, yahoo);
  const yahooByTime = new Map(yahoo.map((row) => [row.time, row]));
  return {
    trusted,
    verdicts: Object.fromEntries(
      sip.map((row, index) => [
        rows[index][0],
        judgeSipSession(trusted, row, yahooByTime.get(row.time)),
      ]),
    ),
  };
};

// What Alpaca (`adjustment=split,spin-off`) and Yahoo served on 2026-12-22.
const FGL: SessionRow[] = [
  ['2026-11-23', 4.8, 4.401, 0.44],
  ['2026-11-24', 6.604, 6.3, 0.63],
  ['2026-11-25', 6.218, 6.999, 0.7],
  ['2026-11-27', 6.506, 6.799, 0.68],
  ['2026-11-30', 0.6762, 0.5401, 0.54],
  ['2026-12-01', 0.5374, 0.5481, 0.548],
  ['2026-12-02', 0.5294, 0.5255, 0.526],
];
const CAN: SessionRow[] = [
  ['2026-11-25', 2.998, 3.118, 0.125],
  ['2026-11-27', 3.25, 3.23, 0.129],
  ['2026-11-30', 3.205, 3.065, 0.123],
  ['2026-12-01', 3.023, 3.265, 0.131],
  ['2026-12-02', 3.17, 3.218, null],
  ['2026-12-03', 2.8, 2.89, null],
  ['2026-12-04', 2.55, 2.54, 2.54],
  ['2026-12-07', 2.3, 1.95, 1.95],
];
const FRGT: SessionRow[] = [
  ['2026-12-15', 1.08, 1.099, 0.293],
  ['2026-12-16', 1.065, 1.005, 0.268],
  ['2026-12-17', 1.007, 1.125, 0.3],
  ['2026-12-18', 0.7875, 0.9638, 0.257],
  ['2026-12-21', 0.9671, 0.9926, 0.265],
];

test('a split SIP applied and the market never saw: SIP is refused before it (FGL)', () => {
  // SIP falls from 6.799 to 0.6762 overnight where Yahoo and TradingView go from 0.68 to 0.676.
  const { trusted, verdicts } = judge(FGL);
  assert.deepEqual(trusted, { sipFrom: at('2026-11-30'), yahooFrom: 0 });
  assert.equal(verdicts['2026-11-27'], 'yahoo');
  assert.equal(verdicts['2026-11-23'], 'yahoo');
  assert.equal(verdicts['2026-11-30'], 'sip');
});

test('a real split Yahoo has not applied to its older rows: SIP stands (CAN)', () => {
  // Yahoo goes from 0.131 to 2.55 at the 1:25 split. The halt days only SIP has change nothing.
  const { trusted, verdicts } = judge(CAN);
  assert.deepEqual(trusted, { sipFrom: 0, yahooFrom: at('2026-12-04') });
  assert.ok(Object.values(verdicts).every((verdict) => verdict === 'sip'));
});

test('a spin-off adjustment without a price drop is refused, and a bonus issue SIP lacks (ENVX, ITUB)', () => {
  assert.deepEqual(
    judge([
      ['2026-11-10', 2.309, 2.279, 2.64],
      ['2026-11-11', 2.382, 2.184, 2.53],
      ['2026-11-12', 1.959, 1.558, 1.805],
      ['2026-11-13', 1.82, 1.6, 1.6],
      ['2026-11-16', 1.51, 1.42, 1.42],
    ]).trusted,
    { sipFrom: at('2026-11-13'), yahooFrom: 0 },
  );
  assert.deepEqual(
    judge([
      ['2025-03-14', 5.86, 5.99, 5.28685],
      ['2025-03-17', 6.05, 6.26, 5.52515],
      ['2025-03-18', 6.26, 6.28, 5.54281],
      ['2025-03-19', 5.74, 5.73, 5.56311],
      ['2025-03-20', 5.75, 5.66, 5.49515],
    ]).trusted,
    { sipFrom: at('2025-03-19'), yahooFrom: 0 },
  );
});

test('a spin-off only SIP applied proves nothing, whether it was real or not (SKYD, APTV)', () => {
  // SKYD: TradingView closes at 9.08 on 2026-10-13 and opens at 7.6. Alpaca's factor is the fall.
  const skyd: SessionRow[] = [
    ['2026-10-09', 7.131, 6.986, 9.16],
    ['2026-10-12', 6.963, 6.986, 9.16],
    ['2026-10-13', 6.978, 7.07, 9.27],
    ['2026-10-14', 7.6, 7.06, 7.06],
    ['2026-10-15', 7.06, 7.26, 7.26],
  ];
  // APTV: a real spin-off of 2026-04-01 Yahoo has no record of. TradingView agrees with Alpaca.
  const aptv: SessionRow[] = [
    ['2026-03-27', 59.24, 56.79, 67.04],
    ['2026-03-30', 57.57, 56.45, 66.64],
    ['2026-03-31', 57.37, 58.82, 69.44],
    ['2026-04-01', 60.16, 62.09, 62.09],
    ['2026-04-02', 60.8, 60.99, 60.99],
  ];
  for (const [rows, fall] of [
    [skyd, '2026-10-14'],
    [aptv, '2026-04-01'],
  ] as const) {
    const { trusted, verdicts } = judge(rows);
    assert.deepEqual(trusted, { sipFrom: at(fall), yahooFrom: at(fall) });
    assert.deepEqual(Object.values(verdicts), ['unproven', 'unproven', 'unproven', 'sip', 'sip']);
  }
  // Nor does a later 1:10 split that Yahoo has not applied yet prove it.
  const beforeSplit = [...skyd, ['2026-10-16', 7.14, 6.91, 6.91]] as const;
  const behind = judge([
    ...beforeSplit.map(
      ([date, open, close, yahoo]): SessionRow => [date, open, close, yahoo! / 10],
    ),
    ['2026-12-14', 6.95, 7, 7],
    ['2026-12-15', 7, 7.1, 7.1],
  ]);
  assert.deepEqual(behind.trusted, { sipFrom: at('2026-10-14'), yahooFrom: at('2026-12-14') });
  assert.equal(behind.verdicts['2026-10-13'], 'unproven');
  // Yahoo's history can begin a session or two before the fall, and Alpaca's goes on before it.
  for (const cut of [1, 2]) {
    const { trusted, verdicts } = judge(
      skyd.map(([date, open, close, yahoo], index): SessionRow => {
        return [date, open, close, index < cut ? null : yahoo];
      }),
    );
    assert.deepEqual(trusted, { sipFrom: at('2026-10-14'), yahooFrom: at('2026-10-14') });
    assert.equal(verdicts['2026-10-09'], 'unproven');
  }
  // The writer has the newer stored days as a witness, and says so.
  const candles = (closes: 'sip' | 'yahoo') =>
    aptv.map(([date, open, sipClose, yahooClose]) =>
      closes === 'sip'
        ? candle(date, open, sipClose)
        : candle(date, (open * yahooClose!) / sipClose, yahooClose!),
    );
  assert.equal(findTrustedDailyBasis(candles('sip'), candles('yahoo'), true).sipFrom, 0);
});

test("another company's prices are no spin-off: the smoother provider is right (SAFE)", () => {
  // Yahoo has the prices of the company SAFE merged with on 2023-03-31. They drift.
  const safe: SessionRow[] = [
    ['2023-03-17', 29.67, 29.95, 42.125, 43.188],
    ['2023-03-20', 30.19, 29.91, 45.438, 42.188],
    ['2023-03-21', 30.4, 29.6, 45.5, 46.063],
    ['2023-03-22', 29.44, 28.26, 42.813, 45.375],
    ['2023-03-23', 28.38, 28.36, 42.813, 42.75],
    ['2023-03-24', 28.08, 28.94, 45.438, 42.25],
    ['2023-03-27', 29.16, 29.04, 45.313, 46.188],
    ['2023-03-28', 28.91, 28.71, 45.125, 45.25],
    ['2023-03-29', 28.57, 29.58, 46.75, 46],
    ['2023-03-30', 29.85, 29.78, 47.688, 47.125],
    ['2023-03-31', 28.28, 29.37, 29.37, 28.28],
    ['2023-04-03', 29.25, 28.6, 28.6, 29.25],
  ];
  assert.deepEqual(judge(safe).trusted, { sipFrom: 0, yahooFrom: at('2023-03-31') });
});

test("Yahoo's rounded prices do not hide a spin-off only SIP applied (VIVS)", () => {
  // Whole cents, times 20 for later reverse splits: up to 3% off Alpaca's prices.
  const closes: [sip: number, yahoo: number][] = [
    [4.24, 4.2],
    [4.15, 4.2],
    [3.928, 4],
    [4.128, 4.2],
    [4.038, 4],
    [3.83, 3.8],
    [3.544, 3.6],
    [3.602, 3.6],
    [3.48, 3.4],
    [3.484, 3.4],
  ];
  const dates = [
    '09-30',
    '10-01',
    '10-02',
    '10-05',
    '10-06',
    '10-07',
    '10-08',
    '10-09',
    '10-12',
    '10-13',
  ];
  const after: SessionRow[] = [
    ['2026-10-14', 2.66, 2.6, 2.6],
    ['2026-10-15', 2.6, 2.6, 2.6],
  ];
  // One close among the ten can be a bad one.
  for (const badDay of [-1, 4]) {
    const before = closes.map(([sip, yahoo], index): SessionRow => {
      const lowered = sip * 0.7627;
      return [`2026-${dates[index]}`, lowered, lowered, index === badDay ? yahoo * 1.3 : yahoo];
    });
    assert.equal(judge([...before, ...after]).trusted.sipFrom, at('2026-10-14'));
  }
});

test('a spin-off only Yahoo applied, and a 2:1 split only SIP did, are judged by the prices (DSX)', () => {
  // DSX did not fall when Yahoo lowered its older prices for a spin-off.
  assert.deepEqual(
    judge([
      ['2021-11-24', 4.17, 4.31, 3.777],
      ['2021-11-26', 4.12, 4.21, 3.69],
      ['2021-11-29', 4.22, 4.45, 3.9],
      ['2021-11-30', 4.28, 4.2, 4.2],
      ['2021-12-01', 4.2, 3.92, 3.92],
    ]).trusted,
    { sipFrom: 0, yahooFrom: at('2021-11-30') },
  );
  assert.deepEqual(
    judge([
      ['2026-11-10', 50.1, 50.5, 101],
      ['2026-11-11', 50.6, 50.2, 100.4],
      ['2026-11-12', 50.3, 51, 102],
      ['2026-11-13', 51.2, 51.6, 51.6],
      ['2026-11-16', 51.5, 52, 52],
    ]).trusted,
    { sipFrom: 0, yahooFrom: at('2026-11-13') },
  );
});

test('each provider can be wrong on one stock: neither is trusted before both faults (COSM)', () => {
  const { trusted, verdicts } = judge([
    // SIP falls 20x on 2025-10-20, a day TradingView went from 20.7 to 20.8.
    ['2025-10-15', 448, 500, 1.25],
    ['2025-10-16', 488, 436, 1.09],
    ['2025-10-17', 424, 414, 1.035],
    ['2025-10-20', 21.2, 20.8, 1.04],
    ['2025-10-21', 20.8, 21, 1.05],
    ['2025-10-22', 21.4, 20.4, 1.02],
    ['2026-11-10', 5.14, 3.956, 0.198],
    ['2026-11-11', 4.18, 4.722, 0.236],
    ['2026-11-12', 4.44, 4.152, 0.208],
    // Yahoo rises 20x at the real 1:20 split.
    ['2026-11-16', 3.13, 2.49, 2.49],
    ['2026-11-17', 2.48, 2.85, 2.85],
  ]);
  assert.deepEqual(trusted, { sipFrom: at('2025-10-20'), yahooFrom: at('2026-11-16') });
  assert.equal(verdicts['2026-11-12'], 'sip');
  assert.equal(verdicts['2025-10-20'], 'sip');
  assert.equal(verdicts['2025-10-17'], 'unproven');
});

test('two providers that move about as far prove nothing (CBSH)', () => {
  // A 10% disagreement on a day the market moved 6% down or 4% up.
  const { trusted, verdicts } = judge([
    ['2024-11-27', 74.35, 73.88, 67.0113],
    ['2024-11-29', 74.4, 73.75, 66.8934],
    ['2024-12-02', 73.82, 73.15, 66.3492],
    ['2024-12-03', 69, 68.75, 65.4762],
    ['2024-12-04', 68.88, 69.11, 65.819],
  ]);
  assert.deepEqual(trusted, { sipFrom: at('2024-12-03'), yahooFrom: at('2024-12-03') });
  assert.equal(verdicts['2024-12-02'], 'unproven');
});

test("on the day of a split the session's open decides; before it opens nothing does (FRGT)", () => {
  // SIP applied the 1-for-3.75 split of 2026-12-22 before the open, Yahoo had not.
  const beforeOpen = judge(FRGT);
  assert.ok(Object.values(beforeOpen.verdicts).every((verdict) => verdict === 'unproven'));
  const afterOpen = judge(FRGT, [candle('2026-12-22', 0.97, 0.95)]);
  assert.deepEqual(afterOpen.trusted, { sipFrom: 0, yahooFrom: at('2026-12-22') });
  assert.ok(Object.values(afterOpen.verdicts).every((verdict) => verdict === 'sip'));
  // SIP's own last session shows nothing: Yahoo drops a day for some hours after midnight UTC, and
  // Alpaca restates a stock the evening before a split, that day included, whether it is real or not.
  const sip = FRGT.map(([date, open, close]) => candle(date, open, close));
  const yahoo = FRGT.map(([date, , , close]) => candle(date, close!, close!));
  const nothing = { sipFrom: NEVER, yahooFrom: NEVER };
  assert.deepEqual(findTrustedDailyBasis(sip, yahoo.slice(0, -1)), nothing);
  // Nor does Yahoo's running session once SIP has traded in between.
  assert.deepEqual(
    findTrustedDailyBasis(sip, [...yahoo.slice(0, -1), candle('2026-12-22', 0.97, 0.95)]),
    nothing,
  );
});

test("a provider's rows from after the other one stopped show nothing (IDWM)", () => {
  // Alpaca's rows end when the stock leaves the exchange, on the basis of the 1:100 split of
  // 2025-07-10. Yahoo goes on over the counter and never applied that split to its older rows, so
  // its next session follows its own last one smoothly.
  const rows: SessionRow[] = [
    ['2023-05-15', 42.24, 41.1, 0.41],
    ['2023-05-16', 41.1, 42.12, 0.42],
    ['2023-05-17', 40, 39.01, 0.39],
    ['2023-05-18', 39, 43, 0.43],
  ];
  const yahooOnly = [
    candle('2023-05-19', 0.5, 0.4),
    candle('2023-05-22', 0.36, 0.39),
    candle('2025-07-09', 0.74, 0.7),
    candle('2025-07-10', 60, 60),
  ];
  assert.deepEqual(judge(rows, yahooOnly).trusted, { sipFrom: NEVER, yahooFrom: NEVER });
  // A flat row without volume is no session: a stock that did not trade the day before its split.
  const untraded = candle('2023-05-19', 0.43, 0.43, 0);
  assert.deepEqual(judge(rows, [untraded]).trusted, { sipFrom: NEVER, yahooFrom: NEVER });
});

test('a provider that jumps inside a gap between two shared sessions is not the smoother one (AOMC)', () => {
  // The stock left Alpaca for 814 days, fell 90% and split 1:25 on 2026-10-29. Yahoo's older rows
  // lack the split: over the whole gap it moves less than SIP, whose rows are right.
  const rows: SessionRow[] = [
    ['2024-09-09', 103.5, 103, 4.12],
    ['2024-09-10', 102.37, 105.25, 4.21],
    ['2024-09-11', 105.5, 102, 4.08],
    ['2026-12-04', 10.34, 10.48, 10.48],
    ['2026-12-07', 11.03, 11.4, 11.4],
  ];
  const insideTheGap = [candle('2026-10-27', 0.504, 0.538), candle('2026-10-30', 12.35, 11.3)];
  assert.deepEqual(judge(rows, insideTheGap).trusted, {
    sipFrom: at('2026-12-04'),
    yahooFrom: at('2026-12-04'),
  });
  // Without the jump the gap proves Yahoo right, as for AIM after 74 days.
  assert.deepEqual(judge(rows).trusted, { sipFrom: at('2026-12-04'), yahooFrom: 0 });
});

test('an 11:10 stock dividend SIP lacks is refused on every session before it (SSBI)', () => {
  // Each close is within a rounding of 10% off: 17.2909 against 19.02, 16.9455 against 18.64.
  const { trusted, verdicts } = judge([
    ['2021-10-11', 19.6263, 19.02, 17.2909],
    ['2021-10-12', 18.69, 18.5, 16.8182],
    ['2021-10-13', 19.3, 18.9, 17.1818],
    ['2021-10-14', 18.78, 18.64, 16.9455],
    ['2021-10-15', 18.6139, 18.71, 17.0091],
    ['2021-10-27', 19.2, 19.1, 17.3636],
    ['2021-10-28', 17.7, 17.1575, 17.16],
    ['2021-10-29', 17.95, 17.45, 17.45],
  ]);
  assert.deepEqual(trusted, { sipFrom: at('2021-10-28'), yahooFrom: 0 });
  assert.equal(
    Object.values(verdicts).filter((verdict) => verdict === 'yahoo').length,
    6,
    'no session is left on the other basis',
  );
});

test('a session whose volume was rounded away by later splits still counts (CETX)', () => {
  // Alpaca divides volumes by every later reverse split and serves whole numbers. Had Yahoo not
  // applied the 1:35 split of 2023-01-25, its older rows would read 35 times lower.
  const sip = [
    { ...candle('2023-01-18', 12_899_250, 13_110_930, 0), high: 13_825_350, low: 12_581_796 },
    { ...candle('2023-01-19', 12_581_730, 12_006_225, 0), high: 12_899_250, low: 11_807_775 },
    { ...candle('2023-01-20', 12_800_025, 10_259_865, 0), high: 12_892_635, low: 9_935_730 },
    { ...candle('2023-01-25', 10_697_400, 10_111_500, 0), high: 11_793_600, low: 9_676_800 },
    { ...candle('2023-01-26', 10_773_000, 11_151_000, 0), high: 12_719_700, low: 10_111_500 },
  ];
  const yahoo = sip.map((row) => {
    const factor = row.time < at('2023-01-25') ? 1 / 35 : 1;
    const { open, high, low, close } = row;
    return {
      ...row,
      open: open * factor,
      high: high * factor,
      low: low * factor,
      close: close * factor,
    };
  });
  assert.deepEqual(findTrustedDailyBasis(sip, yahoo), {
    sipFrom: 0,
    yahooFrom: at('2023-01-25'),
  });
});

test('where the rows end, one or two sessions can clear SIP and never refuse it', () => {
  // A stock with a trade every two weeks: the window holds two sessions from before the split.
  const falseSplit: SessionRow[] = [
    ['2026-11-02', 51.2, 51.3, 5.13],
    ['2026-11-18', 51.4, 51.9, 5.19],
    ['2026-12-03', 5.2, 5.21, 5.21],
    ['2026-12-10', 5.18, 5.22, 5.22],
  ];
  assert.deepEqual(judge(falseSplit).trusted, {
    sipFrom: at('2026-12-03'),
    yahooFrom: at('2026-12-03'),
  });
  assert.equal(judge(falseSplit).verdicts['2026-11-18'], 'unproven');
  // Yahoo's close of a listing day is wrong, and SIP's goes on smoothly.
  const badFirstClose: SessionRow[] = [
    ['2026-12-01', 5.1, 5.13, 6.1, 5.1],
    ['2026-12-02', 5.12, 5.19, 5.19],
    ['2026-12-03', 5.2, 5.21, 5.21],
  ];
  assert.deepEqual(judge(badFirstClose).trusted, { sipFrom: 0, yahooFrom: at('2026-12-02') });
});

test('one bad close is not a changeover (IXHL 2024-10-01)', () => {
  const { trusted, verdicts } = judge([
    ['2024-09-26', 62.7, 61.2, 61.2],
    ['2024-09-27', 61.5, 60.6, 60.6],
    ['2024-09-30', 60, 59.7, 59.7],
    ['2024-10-01', 52.8, 50.4, 59.7],
    ['2024-10-02', 49.2, 48.6, 48.6],
    ['2024-10-03', 48.3, 48.9, 48.9],
  ]);
  assert.deepEqual(trusted, { sipFrom: 0, yahooFrom: 0 });
  assert.equal(verdicts['2024-10-01'], 'sip');
});

test('a bad close beside a changeover does not move it to a day the prices were smooth', () => {
  // Yahoo's close of 2026-11-27 is wrong. The days behind it still show SIP's 10x fall.
  const { trusted } = judge([
    ['2026-11-20', 5.553, 4.589, 0.459],
    ...FGL.map(
      (row): SessionRow => (row[0] === '2026-11-27' ? [row[0], row[1], row[2], 2.4, 0.651] : row),
    ),
  ]);
  assert.deepEqual(trusted, { sipFrom: at('2026-11-30'), yahooFrom: 0 });
});

test('sessions both providers agree on stay with SIP beyond a changeover', () => {
  const { verdicts } = judge([['2026-11-20', 0.5553, 0.4589, 0.459], ...FGL]);
  assert.equal(verdicts['2026-11-20'], 'sip');
  assert.equal(verdicts['2026-11-23'], 'yahoo');
});

test('without a traded session both providers hold, neither is proven', () => {
  // GPMT after it left the NYSE: SIP repeats 1.75 without a trade while Yahoo follows the market.
  const flat = ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21'];
  assert.deepEqual(
    findTrustedDailyBasis(
      flat.map((date) => candle(date, 1.75, 1.75, 0)),
      flat.map((date) => candle(date, 0.9, 0.9)),
    ),
    { sipFrom: NEVER, yahooFrom: NEVER },
  );
  // The repeated price is no changeover from the sessions before it, which both agree on.
  const traded = ['2026-11-30', '2026-12-01', '2026-12-02'];
  assert.deepEqual(
    findTrustedDailyBasis(
      [
        ...traded.map((date) => candle(date, 1.75, 1.75)),
        ...flat.map((date) => candle(date, 1.75, 1.75, 0)),
      ],
      [
        ...traded.map((date) => candle(date, 1.75, 1.75)),
        ...flat.map((date) => candle(date, 0.9, 0.9)),
      ],
    ),
    { sipFrom: 0, yahooFrom: 0 },
  );
  // Yahoo does not hold the stock, or answered nothing.
  assert.deepEqual(
    findTrustedDailyBasis(
      FGL.map(([date, open, close]) => candle(date, open, close)),
      [],
    ),
    { sipFrom: NEVER, yahooFrom: NEVER },
  );
});

test("a day only Yahoo has needs one both have, and Yahoo's prices running on up to it", () => {
  type Day = [date: string, sipClose: number | null, yahooClose: number, yahooOpen?: number];
  const select = (days: readonly Day[], yahooFrom = 0) =>
    selectYahooOnlyDays(
      days.flatMap(([date, close]) => (close === null ? [] : [candle(date, close, close)])),
      days.map(([date, , close, open]) => candle(date, open ?? close, close)),
      yahooFrom,
    ).map(({ time }) => new Date(time).toISOString().slice(0, 10));
  // FLD, which SIP has from 2024-08-02 on.
  const fld: Day[] = [
    ['2024-07-30', null, 274.125, 274.25],
    ['2024-07-31', null, 273.65, 274.25],
    ['2024-08-01', null, 274, 274.75],
    ['2024-08-02', 274.73, 274.725, 275],
  ];
  const older = ['2024-07-30', '2024-07-31', '2024-08-01'];
  assert.deepEqual(select(fld), older);
  assert.deepEqual(select(fld.slice(0, 3)), [], 'no day both have');
  // A split Yahoo invents on 2024-08-01, and a real one it stopped applying there.
  for (const factor of [25, 1 / 25]) {
    const stepped = fld.map(([date, sip, close, open = close]): Day => {
      const scale = date < '2024-08-01' ? factor : 1;
      return [date, sip, close * scale, open * scale];
    });
    assert.deepEqual(select(stepped), ['2024-08-01']);
  }
  // A stock that fell by nine tenths when it left its exchange: the days since then have nothing to step over.
  const left: Day[] = [
    ['2026-12-07', 2.35, 2.35],
    ['2026-12-14', null, 0.17, 0.2],
    ['2026-12-15', null, 0.12, 0.16],
  ];
  assert.deepEqual(select(left), ['2026-12-14', '2026-12-15']);
  // SIP lacks a stretch, and Yahoo invents a 1:10 on the day it comes back.
  const gap: Day[] = [
    ['2023-04-28', 12, 120],
    ['2023-05-01', null, 121],
    ['2023-10-16', null, 119],
    ['2023-10-17', 12, 12],
  ];
  assert.deepEqual(select(gap, at('2023-10-17')), []);
});

test('two closes share a basis within 9%', () => {
  assert.equal(isSamePriceBasis(2.649, 2.7), true, "CYAB: Yahoo's rounding after a 1:30 split");
  assert.equal(isSamePriceBasis(18.64, 16.9455), false, 'SSBI: an 11:10 stock dividend');
  assert.equal(isSamePriceBasis(2.564, 2.97), false, 'ENVX');
  assert.equal(isSamePriceBasis(4.589, 0.4589), false, 'FGL');
  assert.equal(isSamePriceBasis(0, 1), false);
});

test("a factor is a spin-off's between a rounding and a split", () => {
  const isSpinOff = (ratio: number) => isSpinOffFactor(Math.log(ratio));
  assert.equal(isSpinOff(0.7627), true, 'SKYD');
  assert.equal(isSpinOff(1 / 1.5), true, 'a 3:2 split looks the same');
  assert.equal(isSpinOff(0.925), false, 'within a rounding');
  assert.equal(isSpinOff(0.5), false, '2:1');
  assert.equal(isSpinOff(0.52), false, "2:1 with Yahoo's rounding of a penny stock");
  assert.equal(isSpinOff(1 / 0.7627), false, 'no spin-off raises older prices');
});

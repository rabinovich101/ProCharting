import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  findTrustedDailyBasis,
  isOnServedBasis,
  isSamePriceBasis,
  judgeSipSession,
} from '../src/upstream/sip-basis.ts';
import type { Candle } from '../src/types.ts';

/** New York date, SIP open, SIP close, Yahoo close; null where Yahoo has no row. */
type SessionRow = [date: string, sipOpen: number, sipClose: number, yahooClose: number | null];

const at = (date: string): number => Date.parse(`${date}T14:30:00Z`);
const candle = (date: string, open: number, close: number, volume = 1_000): Candle => ({
  time: at(date),
  open,
  high: Math.max(open, close),
  low: Math.min(open, close),
  close,
  volume,
});
const judge = (rows: readonly SessionRow[], laterYahoo: readonly Candle[] = []) => {
  const sip = rows.map(([date, open, close]) => candle(date, open, close));
  const yahoo = [
    ...rows.flatMap(([date, , , close]) => (close === null ? [] : [candle(date, close, close)])),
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
      ([date, open, close, yahoo]): SessionRow => [
        date,
        open,
        close,
        date === '2026-11-27' ? 2.4 : yahoo,
      ],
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
    { sipFrom: Number.MAX_SAFE_INTEGER, yahooFrom: Number.MAX_SAFE_INTEGER },
  );
  // Yahoo does not hold the stock, or answered nothing.
  assert.deepEqual(
    findTrustedDailyBasis(
      FGL.map(([date, open, close]) => candle(date, open, close)),
      [],
    ),
    { sipFrom: Number.MAX_SAFE_INTEGER, yahooFrom: Number.MAX_SAFE_INTEGER },
  );
});

test("a day's basis is its close; a week or month must open on it too", () => {
  const served = { time: 1, open: 1.07, high: 1.49, low: 0.33, close: 0.54, volume: 1 };
  // A single print makes the low of a thin stock's row, not another basis.
  assert.equal(isOnServedBasis('1d', { ...served, open: 1.6, low: 0.2 }, served), true);
  // FGL's November 2026: built from ten-times-too-high days up to the 27th, closing on the 30th.
  assert.equal(isOnServedBasis('1M', { ...served, open: 10.7, high: 14.9 }, served), false);
  assert.equal(isOnServedBasis('1M', { ...served, high: 1.9 }, served), true);
  assert.equal(isOnServedBasis('1d', { ...served, close: 5.4 }, served), false);
});

test('two closes share a basis within 10%', () => {
  assert.equal(isSamePriceBasis(2.649, 2.7), true, "CYAB: Yahoo's rounding after a 1:30 split");
  assert.equal(isSamePriceBasis(2.564, 2.97), false, 'ENVX');
  assert.equal(isSamePriceBasis(4.589, 0.4589), false, 'FGL');
  assert.equal(isSamePriceBasis(0, 1), false);
});

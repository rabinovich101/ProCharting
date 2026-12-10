import assert from 'node:assert/strict';
import { test } from 'node:test';

import { overlaySessionBar, type ScannerRow } from '../../../packages/scanner-core/src/index.ts';

const DAY = 86_400_000;
// Thursday 2026-10-15 and Friday 2026-10-16, 09:30 EDT: the keys the lake and TradingView use.
const THURSDAY = Date.UTC(2026, 9, 15, 13, 30);
const FRIDAY = Date.UTC(2026, 9, 16, 13, 30);

const close = (actual: number | undefined, expected: number) =>
  assert.ok(
    actual !== undefined && Math.abs(actual - expected) < 1e-9,
    `${actual} is not ${expected}`,
  );

const row = (overrides: Partial<ScannerRow> = {}): ScannerRow => ({
  id: 'STOCK:GPI',
  symbol: 'GPI',
  name: 'Group 1 Automotive',
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NYSE',
  currency: 'USD',
  price: 100,
  asOf: THURSDAY,
  change: 2,
  changePercent: 2.0408,
  high: 101,
  low: 97,
  volume: 1_000,
  quoteVolume: 100_000,
  open: 99,
  averageVolume10d: 900,
  relativeVolume10d: 1.1,
  volatility: 4.1,
  gapPercent: 1,
  changeFromOpen: 1,
  changeFromOpenPercent: 1.01,
  volumeChange: 200,
  volumeChangePercent: 25,
  performance1w: 5,
  performance1m: -20,
  rsi: 55,
  marketCap: 3e9,
  technicals: { relative_volume_10d_calc: 1.1, RSI: 55, 'High.52W': 150 },
  ...overrides,
});

const INPUTS = {
  previousVolume: 800,
  previousAverageVolume10d: 850,
  previousWeekClose: 95,
  previousMonthClose: 90,
};

const fridayBar = {
  time: FRIDAY,
  previousTime: THURSDAY,
  open: 101,
  high: 112,
  low: 100,
  close: 110,
  volume: 3_000,
};

test('a row on the bar’s previous session measures the bar from its own close and volume', () => {
  const held = row();
  const before = structuredClone(held);
  const overlaid = overlaySessionBar(held, INPUTS, fridayBar);

  assert.deepEqual(held, before, 'the held row is not changed');
  assert.equal(overlaid.price, 110);
  assert.equal(overlaid.asOf, FRIDAY);
  assert.deepEqual([overlaid.open, overlaid.high, overlaid.low, overlaid.volume], [101, 112, 100, 3_000]);
  assert.equal(overlaid.quoteVolume, 330_000);
  close(overlaid.change, 10);
  close(overlaid.changePercent, 10);
  close(overlaid.gapPercent, 1);
  close(overlaid.changeFromOpen, 9);
  close(overlaid.changeFromOpenPercent, (9 / 101) * 100);
  close(overlaid.volatility, 12);
  close(overlaid.volumeChange, 2_000);
  close(overlaid.volumeChangePercent, 200);
  // The 10 bars before Friday end at Thursday: the row's own 10-bar mean.
  close(overlaid.relativeVolume10d, 3_000 / 900);
  assert.equal(overlaid.technicals!.relative_volume_10d_calc, overlaid.relativeVolume10d);
  // Same week and month as Thursday: the row's stored references.
  close(overlaid.changePercent1w, (110 / 95 - 1) * 100);
  close(overlaid.changePercent1m, (110 / 90 - 1) * 100);
  // Rolling performance keeps its anchor: 100 / 1.05 and 100 / 0.8.
  close(overlaid.performance1w, (110 / (100 / 1.05) - 1) * 100);
  close(overlaid.performance1m, (110 / (100 / 0.8) - 1) * 100);
  // Indicators, averages, extremes and fundamentals stay as stored.
  assert.equal(overlaid.rsi, 55);
  assert.equal(overlaid.averageVolume10d, 900);
  assert.equal(overlaid.technicals!.RSI, 55);
  assert.equal(overlaid.technicals!['High.52W'], 150);
  assert.equal(overlaid.marketCap, 3e9);
});

test('a row built from an earlier version of the same bar keeps its previous close and volume', () => {
  // Friday's row at 105 (+5 on Thursday's 100), volume 2,000; the bar has since moved to 110.
  const held = row({ asOf: FRIDAY, price: 105, change: 5, volume: 2_000, performance1w: 10.25 });
  const overlaid = overlaySessionBar(held, { ...INPUTS, previousVolume: 1_000, previousAverageVolume10d: 900 }, fridayBar);
  close(overlaid.change, 10);
  close(overlaid.changePercent, 10);
  close(overlaid.gapPercent, 1);
  close(overlaid.volumeChange, 2_000);
  close(overlaid.volumeChangePercent, 200);
  close(overlaid.relativeVolume10d, 3_000 / 900);
  close(overlaid.changePercent1w, (110 / 95 - 1) * 100);
  // Exact here: the anchor of 105 at +10.25 % is the same one the bar measures from.
  close(overlaid.performance1w, (110 / (105 / 1.1025) - 1) * 100);
  assert.equal(overlaid.asOf, FRIDAY);
});

test('a bar in a new week and month measures Chg % 1W and 1M from the row’s close', () => {
  // Friday 2026-10-30 and Monday 2026-11-02, 09:30 New York (EDT, then EST).
  const lastFriday = Date.UTC(2026, 9, 30, 13, 30);
  const monday = Date.UTC(2026, 10, 2, 14, 30);
  const overlaid = overlaySessionBar(row({ asOf: lastFriday }), INPUTS, {
    ...fridayBar,
    time: monday,
    previousTime: lastFriday,
  });
  close(overlaid.changePercent1w, 10);
  close(overlaid.changePercent1m, 10);
});

test('a row on neither session, or with no date, comes back unchanged', () => {
  const stale = row({ asOf: THURSDAY - DAY });
  assert.equal(overlaySessionBar(stale, INPUTS, fridayBar), stale);
  const undated = row({ asOf: undefined });
  assert.equal(overlaySessionBar(undated, INPUTS, fridayBar), undated);
});

test('a row without its previous volume or 10-bar mean keeps its own', () => {
  const held = row({ asOf: FRIDAY, price: 105, change: 5 });
  const overlaid = overlaySessionBar(held, { previousWeekClose: 95 }, fridayBar);
  assert.equal(overlaid.relativeVolume10d, 1.1);
  assert.equal(overlaid.technicals!.relative_volume_10d_calc, 1.1);
  assert.equal(overlaid.volumeChange, 200);
  assert.equal(overlaid.changePercent1m, undefined, 'no reference, no value');
  close(overlaid.changePercent, 10);
});

test('a bar that opens a new year is its own YTD anchor', () => {
  // Thursday 2026-12-31 is the year's last session and Monday 2027-01-04 the next year's first.
  const lastSession = Date.UTC(2026, 11, 31, 14, 30);
  const firstSession = Date.UTC(2027, 0, 4, 14, 30);
  const overlaid = overlaySessionBar(row({ asOf: lastSession, performanceYtd: 40 }), INPUTS, {
    ...fridayBar,
    time: firstSession,
    previousTime: lastSession,
  });
  close(overlaid.performanceYtd, (9 / 101) * 100);
  // Inside one year the stored anchor stays: 100 / 1.4.
  const sameYear = overlaySessionBar(row({ performanceYtd: 40 }), INPUTS, fridayBar);
  close(sameYear.performanceYtd, (110 / (100 / 1.4) - 1) * 100);
});

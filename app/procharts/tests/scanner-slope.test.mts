// Slope maths for the scanner's SMA/EMA filters: the average now against the same average
// N bars back, both rebuilt from one series of daily closes.
//
// Separate from tests/scanner.test.mts because lib/scannerSlope.ts reaches into
// lib/indicators.ts — the same functions the chart draws its SMA and EMA with — and that
// module's extensionless imports are beyond Node's bare type stripping.
//
// Run: npx -y tsx tests/scanner-slope.test.mts

import assert from 'node:assert/strict';

import { requiredDailyBars, scannerSlopeValues } from '../lib/scannerSlope';

// A straight ramp: one point a day, sixty days.
const ramp = Array.from({ length: 60 }, (_, index) => 100 + index);

// SMA 10 today is the mean of 150…159, and ten bars back the mean of 140…149.
assert.deepEqual(scannerSlopeValues(ramp, { field: 'sma', length: '10', lookback: 10 }), {
  'SMA10@0': 154.5,
  'SMA10@10': 144.5,
});

// On a straight line an EMA settles exactly (length - 1) / 2 points behind it, so EMA 10
// lands on the same pair as SMA 10 — and Pine seeds the EMA with that very SMA.
assert.deepEqual(scannerSlopeValues(ramp, { field: 'ema', length: '10', lookback: 10 }), {
  'EMA10@0': 154.5,
  'EMA10@10': 144.5,
});

// A flat series has no slope at all, on either average.
const flat = Array.from({ length: 60 }, () => 50);
assert.deepEqual(scannerSlopeValues(flat, { field: 'ema', length: '10', lookback: 10 }), {
  'EMA10@0': 50,
  'EMA10@10': 50,
});
assert.deepEqual(scannerSlopeValues(flat, { field: 'sma', length: '10', lookback: 10 }), {
  'SMA10@0': 50,
  'SMA10@10': 50,
});

// Length plus lookback is the exact history a comparison needs. One bar short and the
// filter gets nothing rather than a value computed off a short window.
assert.deepEqual(
  scannerSlopeValues(ramp.slice(0, 19), { field: 'sma', length: '10', lookback: 10 }),
  {},
);
assert.deepEqual(scannerSlopeValues(ramp.slice(0, 20), { field: 'sma', length: '10', lookback: 10 }), {
  'SMA10@0': 114.5,
  'SMA10@10': 104.5,
});

// The bar store fetches for the longest request: an SMA needs its window plus the lookback,
// an EMA is seeded three lengths earlier because it has no finite window, and the whole
// thing stays under the store's ceiling.
assert.equal(requiredDailyBars([{ field: 'sma', length: '150', lookback: 10 }]), 165);
assert.equal(requiredDailyBars([{ field: 'ema', length: '150', lookback: 10 }]), 465);
assert.equal(requiredDailyBars([{ field: 'ema', length: '300', lookback: 400 }]), 1_300);
assert.equal(
  requiredDailyBars([
    { field: 'sma', length: '20', lookback: 5 },
    { field: 'sma', length: '150', lookback: 10 },
  ]),
  165,
);

console.log('Scanner slope maths passed');

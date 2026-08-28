import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCanonicalCandleFields } from '../features/chart/lib/candle-validation.ts';

const valid = {
  time: 1_700_000_000_000,
  open: '100',
  high: '110',
  low: '90',
  close: '105',
  volume: '12',
};

test('strict candle validation accepts numeric provider strings', () => {
  assert.deepEqual(parseCanonicalCandleFields(valid), {
    time: 1_700_000_000_000,
    open: 100,
    high: 110,
    low: 90,
    close: 105,
    volume: 12,
  });
});

test('strict candle validation rejects unsafe time, nonpositive prices, volume, and envelopes', () => {
  const invalid = [
    { ...valid, time: 0 },
    { ...valid, time: 1.5 },
    { ...valid, time: Number.MAX_SAFE_INTEGER + 1 },
    { ...valid, open: 0 },
    { ...valid, close: -1 },
    { ...valid, volume: -1 },
    { ...valid, high: 99 },
    { ...valid, low: 106 },
    { ...valid, takerBuyVolume: -1 },
  ];
  for (const fields of invalid) assert.equal(parseCanonicalCandleFields(fields), null);
});

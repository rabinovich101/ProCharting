import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateCandle, type Candle } from '../src/types.ts';

const validCandle: Candle = {
  time: 1_700_000_000_000,
  open: 100,
  high: 102,
  low: 99,
  close: 101,
  volume: 0,
};

test('candle validation accepts zero volume and enforces every storage invariant', () => {
  assert.equal(validateCandle(validCandle), null);

  const invalidCases: Array<{ candle: Candle; reason: RegExp }> = [
    { candle: { ...validCandle, time: 0 }, reason: /time must be a safe integer greater than 0/ },
    { candle: { ...validCandle, time: 1.5 }, reason: /time must be a safe integer/ },
    {
      candle: { ...validCandle, time: Number.MAX_SAFE_INTEGER + 1 },
      reason: /time must be a safe integer/,
    },
    { candle: { ...validCandle, open: Number.NaN }, reason: /open must be finite/ },
    { candle: { ...validCandle, high: Number.POSITIVE_INFINITY }, reason: /high must be finite/ },
    { candle: { ...validCandle, low: -1 }, reason: /low must be finite and greater than 0/ },
    { candle: { ...validCandle, close: 0 }, reason: /close must be finite and greater than 0/ },
    { candle: { ...validCandle, volume: -1 }, reason: /volume must be finite/ },
    { candle: { ...validCandle, volume: Number.NaN }, reason: /volume must be finite/ },
    { candle: { ...validCandle, high: 100 }, reason: /high must be greater than or equal/ },
    { candle: { ...validCandle, low: 100.5 }, reason: /low must be less than or equal/ },
  ];

  for (const { candle, reason } of invalidCases) {
    assert.match(validateCandle(candle) ?? '', reason);
  }
});

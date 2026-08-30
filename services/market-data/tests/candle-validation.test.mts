import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateCandle, venueAllowsNonPositivePrices, type Candle } from '../src/types.ts';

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

test('non-positive prices are venue-scoped: real for commodities and bonds, a defect elsewhere', () => {
  // WTI crude settled at -$37.63 on 2020-04-20. That bar has to persist, not quarantine.
  const negativeCrude: Candle = {
    time: 1_587_340_800_000,
    open: 11.66,
    high: 11.74,
    low: -40.32,
    close: -37.63,
    volume: 274_753,
  };

  assert.equal(validateCandle(negativeCrude, { allowNonPositivePrices: true }), null);
  assert.match(
    validateCandle(negativeCrude) ?? '',
    /must be finite and greater than 0/,
    'the strict rule must still hold when the option is not set',
  );

  // A zero-rate print, as short-dated Treasury yields produced in March 2020.
  const zeroYield: Candle = {
    time: 1_583_452_800_000,
    open: 0.1,
    high: 0.1,
    low: 0,
    close: 0,
    volume: 0,
  };
  assert.equal(validateCandle(zeroYield, { allowNonPositivePrices: true }), null);

  // Relaxing the sign rule must not relax anything else.
  assert.match(
    validateCandle(
      { ...negativeCrude, high: -50 },
      { allowNonPositivePrices: true },
    ) ?? '',
    /high must be greater than or equal to open and close/,
  );
  assert.match(
    validateCandle(
      { ...negativeCrude, volume: -1 },
      { allowNonPositivePrices: true },
    ) ?? '',
    /volume must be finite and greater than or equal to 0/,
  );
  assert.match(
    validateCandle(
      { ...negativeCrude, close: Number.NaN },
      { allowNonPositivePrices: true },
    ) ?? '',
    /close must be finite/,
  );
});

test('venueAllowsNonPositivePrices only opens up the classes that need it', () => {
  assert.equal(venueAllowsNonPositivePrices('commodities'), true);
  assert.equal(venueAllowsNonPositivePrices('bonds'), true);
  assert.equal(venueAllowsNonPositivePrices('stocks'), false);
  assert.equal(venueAllowsNonPositivePrices('indices'), false);
  assert.equal(venueAllowsNonPositivePrices('forex'), false);
});

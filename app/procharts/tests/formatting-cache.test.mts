import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatPrice,
  formatPriceScaleValue,
  getPriceDecimals,
} from '../features/chart/lib/price-format.ts';
import { getTimeZoneOffsetMinutes, getZonedParts } from '../features/chart/lib/timezones.ts';

test('cached price formatting preserves locale, precision, scale modes, and native validation', () => {
  for (const value of [0, -0, 1234.5678, -1234.5678, 0.00012345, 123456789.125]) {
    for (const decimals of [0, 2, 4, 8, 2.9]) {
      const expected = value.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });
      assert.equal(formatPrice(value, decimals), expected);
    }
    assert.equal(formatPriceScaleValue(value, 'percent', 100), `${formatPrice(value, 2)}%`);
    assert.equal(formatPriceScaleValue(value, 'indexed-to-100', 100), formatPrice(value, 2));
  }
  assert.equal(formatPrice(Number.NaN), '-');
  assert.equal(formatPrice(Infinity, -1), '-');
  assert.throws(() => formatPrice(1, -1), RangeError);
  assert.equal(getPriceDecimals('XRPUSDT', 1.0802), 4);
  assert.equal(getPriceDecimals('XRPUSDT', 1.08), 4);
  assert.equal(getPriceDecimals('NASDAQ:NVDA', 190.00999450683594), 2);
});

test('price formatters are reused for changing values and old precisions are evicted', () => {
  const original = Intl.NumberFormat;
  let constructions = 0;
  Intl.NumberFormat = new Proxy(original, {
    construct(target, args) {
      constructions++;
      return Reflect.construct(target, args);
    },
  });
  try {
    for (let value = 0; value < 100; value++) formatPrice(value, 17);
    assert.equal(constructions, 1);
    for (let precision = 0; precision < 64; precision++) formatPrice(1, precision);
    const before = constructions;
    formatPrice(1, 17);
    assert.equal(constructions, before + 1, 'old formatter must not be retained indefinitely');
  } finally {
    Intl.NumberFormat = original;
  }
});

test('zoned parts remain distinct across DST transitions, zones, and mutable callers', () => {
  const springBefore = Date.UTC(2026, 2, 8, 6, 59, 59);
  const springAfter = springBefore + 1000;
  assert.equal(getZonedParts(springBefore, 'America/New_York').hour, 1);
  assert.equal(getZonedParts(springAfter, 'America/New_York').hour, 3);
  assert.equal(getZonedParts(springAfter, 'Etc/UTC').hour, 7);
  assert.equal(getTimeZoneOffsetMinutes('America/New_York', Date.UTC(2026, 10, 1, 5, 30)), -240);
  assert.equal(getTimeZoneOffsetMinutes('America/New_York', Date.UTC(2026, 10, 1, 6, 30)), -300);
  const expected = getZonedParts(springBefore, 'America/New_York');
  const changed = getZonedParts(springBefore, 'America/New_York');
  changed.hour = 23;
  assert.deepEqual(getZonedParts(springBefore, 'America/New_York'), expected);
  assert.equal(getZonedParts(-0.5, 'Etc/UTC').hour, 0);
  assert.equal(getZonedParts(-1, 'Etc/UTC').hour, 23);
  assert.throws(() => getZonedParts(Number.NaN, 'Etc/UTC'), RangeError);
  assert.throws(() => getZonedParts(0, 'not-a-time-zone'), RangeError);
});

test('repeated axis instants reuse ICU work without retaining every historical instant', () => {
  const original = Intl.DateTimeFormat.prototype.formatToParts;
  let calls = 0;
  Intl.DateTimeFormat.prototype.formatToParts = function (date) {
    calls++;
    return original.call(this, date);
  };
  try {
    const start = Date.UTC(2041, 0, 1);
    for (let repeat = 0; repeat < 100; repeat++) getZonedParts(start, 'Etc/UTC');
    assert.equal(calls, 1);
    for (let second = 1; second <= 4096; second++) getZonedParts(start + second * 1000, 'Etc/UTC');
    const before = calls;
    assert.equal(getZonedParts(start, 'Etc/UTC').year, 2041);
    assert.equal(calls, before + 1, 'old instant must be evicted from the bounded cache');
  } finally {
    Intl.DateTimeFormat.prototype.formatToParts = original;
  }
});

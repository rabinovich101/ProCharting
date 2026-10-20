import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DECIMAL_TIES } from './fixtures/decimal-ties.mts';

// Hermes, the native app's engine, rounds a decimal tie to even in Intl and ignores
// `roundingMode`. V8 takes the option, so this file swaps in a half-even Intl before the formatter
// first loads: its module-level payout formatter is built on the swapped Intl too.
const { NumberFormat } = Intl;
const { toLocaleString } = Number.prototype;
const halfEven = (options?: Intl.NumberFormatOptions) =>
  ({ ...options, roundingMode: 'halfEven' }) as Intl.NumberFormatOptions;
Intl.NumberFormat = function (locales?: string | string[], options?: Intl.NumberFormatOptions) {
  return new NumberFormat(locales, halfEven(options));
} as typeof Intl.NumberFormat;
Number.prototype.toLocaleString = function (
  this: number,
  locales?: string | string[],
  options?: Intl.NumberFormatOptions,
) {
  return toLocaleString.call(this, locales, halfEven(options));
};

const format = await import('../lib/financial-number-format.ts');

test('Intl here rounds a decimal tie to even, as Hermes does', () => {
  assert.equal((1.125).toLocaleString('en-US', { maximumFractionDigits: 2 }), '1.12');
  assert.equal(
    new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(0.2465),
    '0.246',
  );
});

test('the formatter prints the digits V8 prints', () => {
  for (const [value, print, expected] of DECIMAL_TIES) {
    assert.equal(print(format), expected, `value ${value}`);
  }
});

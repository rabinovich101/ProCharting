import assert from 'node:assert/strict';
import { test } from 'node:test';

import { periodChangePercent } from '../../../packages/scanner-core/src/index.ts';

test('Chg % 1W / 1M is the price against the reference close, absent without both', () => {
  // AVGO on 2026-12-10: TradingView's close[1]|1W 317.18 and close[1]|1M 324.30 at 324.79.
  assert.equal(periodChangePercent(324.79, 317.18)!.toFixed(2), '2.40');
  assert.equal(periodChangePercent(324.79, 324.3)!.toFixed(2), '0.15');
  // Production's AVGO 1w row: close 316.37 against 317.18 is its stored change of -0.2554 %.
  assert.equal(periodChangePercent(316.37, 317.18)!.toFixed(4), '-0.2554');
  assert.equal(periodChangePercent(0, 317.18), undefined);
  assert.equal(periodChangePercent(324.79, undefined), undefined);
  assert.equal(periodChangePercent(324.79, 0), undefined);
});

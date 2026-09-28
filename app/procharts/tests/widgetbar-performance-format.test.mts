import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  formatWbPerformance,
  getWbPerformanceTint,
  WB_NO_VALUE,
} from '../features/chart/lib/widgetbar-format.ts';

// design/DESIGN.md § Symbol performance. Strings are TradingView's, measured in its details widget.
const MINUS = '−';

describe('formatWbPerformance', () => {
  test('prints two decimals, a percent sign and no plus', () => {
    assert.deepEqual(formatWbPerformance(11.83), { empty: false, text: '11.83%' });
    assert.deepEqual(formatWbPerformance(0.94), { empty: false, text: '0.94%' });
    assert.deepEqual(formatWbPerformance(270.27), { empty: false, text: '270.27%' });
  });

  test('uses U+2212 for a negative value, never a hyphen', () => {
    const { text } = formatWbPerformance(-4.78);
    assert.equal(text, `${MINUS}4.78%`);
    assert.equal(text.includes('-'), false);
  });

  test('groups thousands with a comma from 1,000', () => {
    assert.equal(formatWbPerformance(999.99).text, '999.99%');
    assert.equal(formatWbPerformance(1_000).text, '1,000.00%');
    assert.equal(formatWbPerformance(1_746.78).text, '1,746.78%');
    assert.equal(formatWbPerformance(-4_301.87).text, `${MINUS}4,301.87%`);
    assert.equal(formatWbPerformance(123_456.78).text, '123,456.78%');
  });

  test('rounds rather than truncates', () => {
    assert.equal(formatWbPerformance(9.996).text, '10.00%');
    assert.equal(formatWbPerformance(1.2345).text, '1.23%');
    assert.equal(formatWbPerformance(1.236).text, '1.24%');
    assert.equal(formatWbPerformance(-7.976).text, `${MINUS}7.98%`);
    assert.equal(formatWbPerformance(999.996).text, '1,000.00%');
  });

  test('prints an unsigned 0.00% for a non-zero value that rounds to zero', () => {
    assert.deepEqual(formatWbPerformance(-0.004), { empty: false, text: '0.00%' });
    assert.deepEqual(formatWbPerformance(0.004), { empty: false, text: '0.00%' });
    assert.equal(formatWbPerformance(-0.005).text, `${MINUS}0.01%`);
  });

  test('prints the U+2212 dash for a missing value, read out as "no data"', () => {
    for (const missing of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.deepEqual(formatWbPerformance(missing), {
        empty: true,
        text: MINUS,
        srText: 'no data',
      });
    }
    assert.notEqual(formatWbPerformance(null).text, WB_NO_VALUE);
  });

  test('prints the dash for an exact zero too, read out as 0.00%', () => {
    assert.deepEqual(formatWbPerformance(0), { empty: true, text: MINUS, srText: '0.00%' });
    assert.deepEqual(formatWbPerformance(-0), { empty: true, text: MINUS, srText: '0.00%' });
  });
});

describe('getWbPerformanceTint', () => {
  test('grades up values at 0, 5 and 10', () => {
    assert.deepEqual(getWbPerformanceTint(0.87), { tone: 'up', level: 'low' });
    assert.deepEqual(getWbPerformanceTint(4.999), { tone: 'up', level: 'low' });
    assert.deepEqual(getWbPerformanceTint(5), { tone: 'up', level: 'medium' });
    assert.deepEqual(getWbPerformanceTint(5.09), { tone: 'up', level: 'medium' });
    assert.deepEqual(getWbPerformanceTint(10), { tone: 'up', level: 'high' });
    assert.deepEqual(getWbPerformanceTint(1_746.78), { tone: 'up', level: 'high' });
  });

  test('grades down values at -5 and -10', () => {
    assert.deepEqual(getWbPerformanceTint(-0.01), { tone: 'down', level: 'low' });
    assert.deepEqual(getWbPerformanceTint(-4.78), { tone: 'down', level: 'low' });
    assert.deepEqual(getWbPerformanceTint(-5), { tone: 'down', level: 'medium' });
    assert.deepEqual(getWbPerformanceTint(-7.97), { tone: 'down', level: 'medium' });
    assert.deepEqual(getWbPerformanceTint(-10), { tone: 'down', level: 'high' });
    assert.deepEqual(getWbPerformanceTint(-32.66), { tone: 'down', level: 'high' });
  });

  test('reads the raw value, not the printed one', () => {
    // Prints 10.00% but stays medium; prints 0.00% but keeps the down fill.
    assert.deepEqual(getWbPerformanceTint(9.996), { tone: 'up', level: 'medium' });
    assert.deepEqual(getWbPerformanceTint(-0.004), { tone: 'down', level: 'low' });
  });

  test('gives an exact zero the up/low fill and a missing value none', () => {
    assert.deepEqual(getWbPerformanceTint(0), { tone: 'up', level: 'low' });
    assert.deepEqual(getWbPerformanceTint(-0), { tone: 'up', level: 'low' });
    assert.equal(getWbPerformanceTint(null), null);
    assert.equal(getWbPerformanceTint(undefined), null);
    assert.equal(getWbPerformanceTint(Number.NaN), null);
  });
});

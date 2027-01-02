import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPriceTick, nextPriceTick } from '../features/chart/lib/price-tick.ts';

const split = (tick: { text: string; changedFrom: number }) => [
  tick.text.slice(0, tick.changedFrom),
  tick.text.slice(tick.changedFrom),
];

test('the first paint has no direction and no changed digits', () => {
  const tick = createPriceTick(46931.4, '46,931.40');
  assert.equal(tick.direction, null);
  assert.deepEqual(split(tick), ['46,931.40', '']);
});

test('the tail starts at the first digit that differs', () => {
  const first = createPriceTick(46931.4, '46,931.40');
  const down = nextPriceTick(first, 46931.39, '46,931.39');
  assert.equal(down.direction, 'down');
  assert.deepEqual(split(down), ['46,931.', '39']);

  const up = nextPriceTick(down, 46943.96, '46,943.96');
  assert.equal(up.direction, 'up');
  assert.deepEqual(split(up), ['46,9', '43.96']);
  assert.ok(up.id > down.id);
});

test('a price that gains a digit colours everything from there', () => {
  const tick = nextPriceTick(createPriceTick(999.5, '999.50'), 1000, '1,000.00');
  assert.deepEqual(split(tick), ['', '1,000.00']);
});

test('an unchanged price returns the same object', () => {
  const tick = createPriceTick(1, '1.00');
  assert.equal(nextPriceTick(tick, 1, '1.00'), tick);
});

test('a move below the printed precision keeps the last visible change', () => {
  const up = nextPriceTick(createPriceTick(1, '1.00'), 1.1, '1.10');
  const hidden = nextPriceTick(up, 1.1001, '1.10');
  assert.equal(hidden.id, up.id);
  assert.equal(hidden.direction, 'up');
  assert.equal(hidden.changedFrom, up.changedFrom);
  assert.equal(hidden.value, 1.1001);
});

test('a price that arrives after a dash, or goes missing, is plain', () => {
  const arrived = nextPriceTick(createPriceTick(null, '—'), 5, '5.00');
  assert.equal(arrived.direction, null);
  const gone = nextPriceTick(nextPriceTick(arrived, 6, '6.00'), null, '—');
  assert.equal(gone.direction, null);
  assert.deepEqual(split(gone), ['—', '']);
});

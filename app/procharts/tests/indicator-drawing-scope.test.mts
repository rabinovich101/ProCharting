import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getDefaultIndicatorScope,
  getIndicatorScope,
  isDrawingInIndicatorScope,
  resolveIndicatorIds,
} from '../features/chart/lib/indicator-drawing-scope.ts';

const rsi = (id: string) => ({ id, definitionId: 'rsi' });
const ids = (indicators: Array<{ id: string }>) => indicators.map((indicator) => indicator.id);

test('saved indicator ids are kept', () => {
  assert.deepEqual(ids(resolveIndicatorIds([rsi('rsi-1'), rsi('rsi-2')], 'layout')), [
    'rsi-1',
    'rsi-2',
  ]);
});

test('an id that is missing or used twice is replaced by the same unique one on every load', () => {
  const saved = [
    rsi('rsi-1'),
    rsi('rsi-1'),
    { definitionId: 'rsi' } as ReturnType<typeof rsi>,
    // Already has the id that the second one would get.
    rsi('rsi-layout-1'),
  ];
  const first = ids(resolveIndicatorIds(saved, 'layout'));
  assert.deepEqual(first, ids(resolveIndicatorIds(saved, 'layout')));
  assert.equal(new Set(first).size, saved.length);
  // Neither of the two may inherit the drawings saved under the shared id.
  assert.equal(first.includes('rsi-1'), false);
  assert.equal(first[3], 'rsi-layout-1');
});

test('a scope separates layouts and accounts, and a copy keeps the one of its original', () => {
  const scope = getIndicatorScope({ id: 'layout-default' }, 'account-a');
  assert.equal(scope, getDefaultIndicatorScope('layout-default', 'account-a'));
  assert.notEqual(scope, getIndicatorScope({ id: 'layout-default' }, 'account-b'));
  assert.notEqual(scope, getIndicatorScope({ id: 'layout-other' }, 'account-a'));
  assert.equal(scope, getIndicatorScope({ id: 'copy', indicatorScope: scope }, 'account-a'));
});

test('an indicator-pane drawing without a scope belongs to no layout', () => {
  assert.equal(isDrawingInIndicatorScope({}, 'a'), true);
  assert.equal(isDrawingInIndicatorScope({ indicatorId: 'rsi-1', indicatorScope: 'a' }, 'a'), true);
  assert.equal(
    isDrawingInIndicatorScope({ indicatorId: 'rsi-1', indicatorScope: 'a' }, 'b'),
    false,
  );
  assert.equal(isDrawingInIndicatorScope({ indicatorId: 'rsi-1' }, 'a'), false);
  assert.equal(isDrawingInIndicatorScope({ indicatorId: 'rsi-1' }, null), false);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  doesLayoutOwnDrawing,
  getDefaultIndicatorScope,
  getIndicatorScope,
  hasDrawingPane,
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

test('a drawing keeps its pane only while its indicator is assigned to that pane', () => {
  const drawing = { paneIndex: 1, indicatorId: 'rsi-1' };
  assert.equal(hasDrawingPane([], { paneIndex: 1 }), true);
  assert.equal(hasDrawingPane([], drawing), false);
  assert.equal(hasDrawingPane([rsi('rsi-1')], drawing), true);
  assert.equal(hasDrawingPane([rsi('rsi-2')], drawing), false);
  assert.equal(hasDrawingPane([{ ...rsi('rsi-1'), paneIndex: 1 }], drawing), true);
  assert.equal(hasDrawingPane([{ ...rsi('rsi-1'), paneIndex: 0 }], drawing), false);
  assert.equal(hasDrawingPane([{ ...rsi('rsi-1'), excludedPaneIndexes: [0] }], drawing), true);
  assert.equal(hasDrawingPane([{ ...rsi('rsi-1'), excludedPaneIndexes: [1] }], drawing), false);
});

test('a layout owns a drawing under the ids it opens with, not the stored ones', () => {
  const original = { id: 'original', indicators: [rsi('same'), rsi('same')] };
  const scope = getIndicatorScope(original, 'account-a');
  const [, second] = resolveIndicatorIds(original.indicators, original.id);
  const drawing = { paneIndex: 0, indicatorId: second!.id, indicatorScope: scope };
  assert.equal(doesLayoutOwnDrawing(original, drawing, 'account-a'), true);
  assert.equal(doesLayoutOwnDrawing(original, drawing, 'account-b'), false);
  assert.equal(
    doesLayoutOwnDrawing(original, { ...drawing, indicatorId: 'same' }, 'account-a'),
    false,
  );
  const copy = { id: 'copy', indicatorScope: scope, indicators: [second!] };
  assert.equal(doesLayoutOwnDrawing(copy, drawing, 'account-a'), true);
  assert.equal(
    doesLayoutOwnDrawing(
      { ...copy, indicators: [{ ...second!, excludedPaneIndexes: [0] }] },
      drawing,
      'account-a',
    ),
    false,
  );
  assert.equal(
    doesLayoutOwnDrawing({ id: 'copy', indicators: [second!] }, drawing, 'account-a'),
    false,
  );
});

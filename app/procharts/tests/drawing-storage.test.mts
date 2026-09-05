import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeDrawingSnapshots } from '../features/chart/lib/drawing-storage.ts';

const line = { id: 'line', color: 'blue', updatedAt: 1 };
const arrow = { id: 'arrow', color: 'red', updatedAt: 1 };
const image = { id: 'image', imageSrc: 'data:image/png;base64,test' };

test('an unchanged older tab cannot restore a deleted drawing', () => {
  assert.deepEqual(mergeDrawingSnapshots([line, arrow], [line, arrow], [arrow]), [arrow]);
  assert.deepEqual(mergeDrawingSnapshots([line], [line], []), []);
});

test('adding an image in a stale tab preserves a saved deletion and unrelated additions', () => {
  assert.deepEqual(mergeDrawingSnapshots([line], [line, image], [arrow]), [image, arrow]);
});

test('a pending local deletion preserves another tabs additions and edits', () => {
  const changedArrow = { ...arrow, color: 'green' };
  assert.deepEqual(mergeDrawingSnapshots([line, arrow], [arrow], [line, changedArrow, image]), [
    changedArrow,
    image,
  ]);
});

test('deletion wins over a concurrent edit to the same drawing', () => {
  const changedLine = { ...line, color: 'green' };
  assert.deepEqual(mergeDrawingSnapshots([line], [changedLine], []), []);
  assert.deepEqual(mergeDrawingSnapshots([line], [], [changedLine]), []);
});

test('independent edits merge even when timestamps are equal', () => {
  const changedLine = { ...line, color: 'green' };
  const changedArrow = { ...arrow, color: 'purple' };
  assert.deepEqual(
    mergeDrawingSnapshots([line, arrow], [changedLine, arrow], [line, changedArrow]),
    [changedLine, changedArrow],
  );
});

test('local drawing order changes survive while unrelated remote order is retained', () => {
  assert.deepEqual(mergeDrawingSnapshots([line, arrow], [arrow, line], [line, arrow]), [
    arrow,
    line,
  ]);
  assert.deepEqual(mergeDrawingSnapshots([line, arrow], [line, arrow], [arrow, line]), [
    arrow,
    line,
  ]);
});

test('undo can intentionally restore a drawing after its deletion was saved', () => {
  assert.deepEqual(mergeDrawingSnapshots([], [line], [image]), [line, image]);
  assert.deepEqual(mergeDrawingSnapshots([line], [], [line]), []);
});

test('initial legacy migration retains drawings without requiring a stored collection', () => {
  assert.deepEqual(mergeDrawingSnapshots([], [line, arrow], []), [line, arrow]);
});

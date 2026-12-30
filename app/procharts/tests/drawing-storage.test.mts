import assert from 'node:assert/strict';
import test from 'node:test';

import {
  mergeDrawingSnapshots,
  parseDrawingDeletions,
  reconcileDrawingStorage,
} from '../features/chart/lib/drawing-storage.ts';

const line = { id: 'line', color: 'blue', updatedAt: 1 };
const arrow = { id: 'arrow', color: 'red', updatedAt: 1 };
const image = { id: 'image', imageSrc: 'data:image/png;base64,test' };

test('an unchanged older tab cannot restore a deleted drawing', () => {
  assert.deepEqual(mergeDrawingSnapshots([line, arrow], [line, arrow], [arrow]), [arrow]);
  assert.deepEqual(mergeDrawingSnapshots([line], [line], []), []);
});

test('adding or deleting a drawing keeps the order another tab saved for the others', () => {
  const [a, b, c, added] = ['a', 'b', 'c', 'added'].map((id) => ({ id }));
  const ids = (...lists: Parameters<typeof mergeDrawingSnapshots<{ id: string }>>) =>
    mergeDrawingSnapshots(...lists).map((drawing) => drawing.id);
  assert.deepEqual(ids([a!, b!], [a!, b!, added!], [b!, a!]), ['b', 'a', 'added']);
  assert.deepEqual(ids([a!, b!, c!], [a!, b!], [c!, b!, a!]), ['b', 'a']);
  // An undo puts a drawing back under the one it was under.
  assert.deepEqual(ids([a!, b!, c!], [a!, added!, b!, c!], [c!, b!, a!]), ['c', 'added', 'b', 'a']);
  // This tab's own reordering still wins, also together with an addition.
  assert.deepEqual(ids([a!, b!, c!], [c!, a!, b!], [b!, a!, c!]), ['c', 'a', 'b']);
  assert.deepEqual(ids([a!, b!], [b!, a!, added!], [a!, b!, c!]), ['b', 'a', 'added', 'c']);
  assert.deepEqual(ids([a!, b!], [a!, b!, added!], [a!, b!, c!]), ['a', 'b', 'added', 'c']);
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

test('deleted IDs survive a legacy overwrite after the deleting tab reloads', () => {
  const deletion = reconcileDrawingStorage([line], [], [line], new Set(), new Set());
  assert.deepEqual(deletion.drawings, []);
  assert.deepEqual([...deletion.deletedIds], [line.id]);
  const refreshed = reconcileDrawingStorage([], [], [line, arrow], deletion.deletedIds, new Set());
  assert.deepEqual(refreshed.drawings, [arrow]);
  assert.deepEqual([...refreshed.deletedIds], [line.id]);
});

test('observed legacy deletions stay deleted after the receiving tab reloads', () => {
  const observed = reconcileDrawingStorage([line], [line], [], new Set(), new Set());
  assert.deepEqual(observed.drawings, []);
  assert.deepEqual([...observed.deletedIds], [line.id]);
  const overwritten = reconcileDrawingStorage([], [], [line], observed.deletedIds, new Set());
  assert.deepEqual(overwritten.drawings, []);
});

test('stale local edits and apparent additions cannot clear saved deletion markers', () => {
  const editedLine = { ...line, color: 'green', updatedAt: 99 };
  for (const baseline of [[], [line]]) {
    const result = reconcileDrawingStorage(
      baseline,
      [editedLine, image],
      [line, arrow],
      new Set([line.id]),
      new Set(),
    );
    assert.deepEqual(result.drawings, [image, arrow]);
    assert.ok(result.deletedIds.has(line.id));
  }
});

test('explicit undo restores after either a complete or partially failed deletion save', () => {
  for (const baseline of [[], [line]]) {
    for (const stored of [[], [line]]) {
      const restored = reconcileDrawingStorage(
        baseline,
        [line],
        stored,
        new Set([line.id]),
        new Set([line.id]),
      );
      assert.deepEqual(restored.drawings, [line]);
      assert.deepEqual([...restored.deletedIds], []);
    }
  }
});

test('undo only clears its own marker and preserves other symbols deletions', () => {
  const restored = reconcileDrawingStorage(
    [],
    [line],
    [arrow, image],
    new Set([line.id, arrow.id]),
    new Set([line.id]),
  );
  assert.deepEqual(restored.drawings, [line, image]);
  assert.deepEqual([...restored.deletedIds], [arrow.id]);
});

test('canceling an undo whose array write failed records the deletion again', () => {
  const canceled = reconcileDrawingStorage([], [], [line], new Set(), new Set([line.id]));
  assert.deepEqual(canceled.drawings, []);
  assert.deepEqual([...canceled.deletedIds], [line.id]);
});

test('reconciliation does not mutate the saved journal and keeps absent deleted IDs', () => {
  const journal = new Set([arrow.id]);
  const result = reconcileDrawingStorage([line], [], [], journal, new Set());
  assert.deepEqual([...journal], [arrow.id]);
  assert.deepEqual([...result.deletedIds], [arrow.id, line.id]);
});

test('deletion journal accepts missing storage and deduplicates drawing IDs', () => {
  assert.deepEqual([...parseDrawingDeletions(null)], []);
  assert.deepEqual([...parseDrawingDeletions('["line","line","arrow"]')], ['line', 'arrow']);
});

test('malformed deletion journals cannot silently remove deletion protection', () => {
  for (const raw of ['null', '{}', 'true', '[1]', '["line",null]', '{']) {
    assert.throws(() => parseDrawingDeletions(raw));
  }
});

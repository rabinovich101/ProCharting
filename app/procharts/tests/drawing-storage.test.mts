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

const reconcileIds = (
  [baseline, local, stored]: string[][],
  { restored = [], deleted = [] }: { restored?: string[]; deleted?: string[] } = {},
  describe: (id: string) => object = () => ({}),
) => {
  const list = (ids: string[]) => ids.map((id) => ({ id, ...describe(id) }));
  return reconcileDrawingStorage(
    list(baseline!),
    list(local!),
    list(stored!),
    new Set(deleted),
    new Set(restored),
  ).drawings.map((drawing) => drawing.id);
};

test('adding or deleting a drawing keeps the order another tab saved for the others', () => {
  assert.deepEqual(
    reconcileIds([
      ['a', 'b'],
      ['a', 'b', 'new'],
      ['b', 'a'],
    ]),
    ['b', 'a', 'new'],
  );
  assert.deepEqual(
    reconcileIds([
      ['a', 'b', 'c'],
      ['a', 'b'],
      ['c', 'b', 'a'],
    ]),
    ['b', 'a'],
  );
  assert.deepEqual(
    reconcileIds([
      ['a', 'b'],
      ['a', 'b', 'x', 'y'],
      ['b', 'a', 'other'],
    ]),
    ['b', 'a', 'x', 'y', 'other'],
  );
});

test('a drawing put behind the others stays there, a clone stays on its source', () => {
  assert.deepEqual(
    reconcileIds([
      ['a', 'b'],
      ['x', 'a', 'b'],
      ['b', 'a'],
    ]),
    ['x', 'b', 'a'],
  );
  assert.deepEqual(
    reconcileIds([
      ['a', 'b'],
      ['a', 'x', 'b'],
      ['b', 'a'],
    ]),
    ['b', 'a', 'x'],
  );
  assert.deepEqual(
    reconcileIds([
      ['a', 'b'],
      ['x', 'y', 'a', 'b'],
      ['b', 'a'],
    ]),
    ['x', 'y', 'b', 'a'],
  );
});

test('only the drawing this tab moved leaves the saved order', () => {
  assert.deepEqual(
    reconcileIds([
      ['a', 'b'],
      ['b', 'a'],
      ['a', 'b'],
    ]),
    ['b', 'a'],
  );
  assert.deepEqual(
    reconcileIds([
      ['a', 'b', 'c'],
      ['c', 'a', 'b'],
      ['b', 'a', 'c'],
    ]),
    ['c', 'b', 'a'],
  );
  assert.deepEqual(
    reconcileIds([
      ['a', 'b', 'c'],
      ['b', 'c', 'a'],
      ['c', 'b', 'a'],
    ]),
    ['c', 'b', 'a'],
  );
  assert.deepEqual(
    reconcileIds([
      ['a', 'b'],
      ['b', 'a', 'new'],
      ['a', 'b', 'other'],
    ]),
    ['b', 'a', 'new', 'other'],
  );
});

test('undoing a deletion keeps the order this tab had given, undoing the move takes it back', () => {
  // a brought to the front, deleted, and the deletion undone before anything was saved.
  const saved = ['a', 'b'];
  assert.deepEqual(reconcileIds([saved, ['b', 'a'], saved], { restored: ['a'] }), ['b', 'a']);
  assert.deepEqual(reconcileIds([saved, ['a', 'b'], saved], { restored: ['a'] }), ['a', 'b']);
  // The same with the deletion saved in between.
  const marked = { restored: ['a'], deleted: ['a'] };
  assert.deepEqual(reconcileIds([['b'], ['b', 'a'], ['b']], marked), ['b', 'a']);
  assert.deepEqual(reconcileIds([['b'], ['a', 'b'], ['b']], marked), ['a', 'b']);
});

test('a change in one stack leaves the order of the others alone', () => {
  const stacks = {
    symbol: (id: string) => ({ paneIndex: 0, symbol: 'uv'.includes(id) ? 'ETHUSDT' : 'BTCUSDT' }),
    pane: (id: string) => ({ paneIndex: 'uv'.includes(id) ? 1 : 0, symbol: 'BTCUSDT' }),
    indicator: (id: string) => ({
      paneIndex: 0,
      symbol: 'BTCUSDT',
      indicatorId: 'uv'.includes(id) ? 'rsi-1' : 'rsi-2',
    }),
  };
  for (const describe of Object.values(stacks)) {
    const only = (ids: string[], stack: string) => ids.filter((id) => stack.includes(id)).join('');
    // a moved to the front here, u and v swapped in the other tab.
    const moved = reconcileIds(
      [
        ['a', 'b', 'u', 'v'],
        ['b', 'u', 'v', 'a'],
        ['a', 'b', 'v', 'u'],
      ],
      {},
      describe,
    );
    assert.deepEqual([only(moved, 'ab'), only(moved, 'uv')], ['ba', 'vu']);
    // Two of them moved: as many as stayed.
    const both = reconcileIds(
      [
        ['a', 'b', 'u', 'v'],
        ['u', 'v', 'a', 'b'],
        ['a', 'b', 'v', 'u'],
      ],
      {},
      describe,
    );
    assert.deepEqual([only(both, 'ab'), only(both, 'uv')], ['ab', 'vu']);
    // a cloned as x here, u sent to the back in the other tab.
    const cloned = reconcileIds(
      [
        ['v', 'a', 'u', 'b'],
        ['v', 'a', 'x', 'u', 'b'],
        ['u', 'v', 'a', 'b'],
      ],
      {},
      describe,
    );
    assert.deepEqual([only(cloned, 'axb'), only(cloned, 'uv')], ['axb', 'uv']);
  }
});

test('a drawing that shows on every symbol is ordered against all of them', () => {
  const describe = (id: string) => ({
    paneIndex: 0,
    symbol: id === 'eth' ? 'ETHUSDT' : 'BTCUSDT',
    syncGlobally: id === 'global',
  });
  assert.deepEqual(
    reconcileIds(
      [
        ['global', 'eth', 'btc'],
        ['eth', 'btc', 'global'],
        ['global', 'btc', 'eth'],
      ],
      {},
      describe,
    ),
    ['btc', 'eth', 'global'],
  );
});

test('symbols on a pane with a shared drawing are ordered around it, not against each other', () => {
  const describe = (id: string) => ({
    paneIndex: 0,
    symbol: id.startsWith('u') ? 'ETHUSDT' : 'BTCUSDT',
    syncGlobally: id.startsWith('g'),
  });
  // a, then b, brought to the front of BTC here; u sent to the back of ETH in the other tab.
  assert.deepEqual(
    reconcileIds(
      [
        ['a', 'g', 'u', 'b'],
        ['g', 'u', 'a', 'b'],
        ['u', 'a', 'g', 'b'],
      ],
      {},
      describe,
    ),
    ['u', 'g', 'a', 'b'],
  );
  // The shared ones keep one order on every symbol.
  const ordered = reconcileIds(
    [
      ['g1', 'a', 'u', 'g2'],
      ['a', 'u', 'g2', 'g1'],
      ['g1', 'u', 'a', 'g2'],
    ],
    {},
    describe,
  );
  assert.deepEqual(ordered, ['u', 'a', 'g2', 'g1']);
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

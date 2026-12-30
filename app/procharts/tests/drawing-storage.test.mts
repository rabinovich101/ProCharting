import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clearDrawingMetadata,
  createDrawingContentId,
  dropMissingImports,
  fillDrawingMetadata,
  hasLocalDrawingEdits,
  identifyStoredDrawings,
  markDeletedContent,
  mergeDrawingMetadata,
  mergeDrawingSnapshots,
  parseDrawingDeletions,
  parseDrawingMetadata,
  reconcileDrawingStorage,
  removeDuplicateDrawings,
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

test('a clone of a shared drawing goes above its source among everything it is seen with', () => {
  const describe = (id: string) => ({
    paneIndex: 0,
    symbol: id === 'u' ? 'ETHUSDT' : 'BTCUSDT',
    syncGlobally: 'ghx'.includes(id),
  });
  // x cloned from h here; g brought to the front in the other tab.
  const clone = (...lists: string[]) =>
    reconcileIds(
      lists.map((ids) => [...ids]),
      {},
      describe,
    ).join('');
  assert.equal(clone('ghb', 'ghxb', 'hbg'), 'hxbg');
  assert.equal(clone('guhb', 'guhxb', 'hubg'), 'hxubg');
});

test('any two tabs: what neither moved keeps its order, and one tab alone gets its own', () => {
  let seed = 1;
  const random = (limit: number) => {
    // mulberry32
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
  type Line = { id: string; paneIndex: number; symbol: string; syncGlobally: boolean };
  const areSeenTogether = (one: Line, other: Line) =>
    one.syncGlobally || other.syncGlobally || one.symbol === other.symbol;
  // What the chart offers on one symbol: to the front, to the back, clone, delete.
  const edit = (lines: Line[], tab: string) => {
    const edited = [...lines];
    const touched = new Set<string>();
    const clones = new Map<string, string>();
    const symbol = ['BTCUSDT', 'ETHUSDT'][random(2)];
    for (let step = random(3); step >= 0; step -= 1) {
      const shown = edited.filter((line) => line.syncGlobally || line.symbol === symbol);
      if (shown.length === 0) break;
      const line = shown[random(shown.length)]!;
      const index = edited.indexOf(line);
      const action = random(4);
      if (action === 2) {
        const clone = { ...line, id: `${tab}${edited.length}-${step}` };
        edited.splice(index + 1, 0, clone);
        clones.set(clone.id, line.id);
        touched.add(clone.id);
        continue;
      }
      edited.splice(index, 1);
      if (action === 0) edited.push(line);
      if (action === 1) edited.unshift(line);
      touched.add(line.id);
    }
    return { edited, touched, clones };
  };

  for (let run = 0; run < 5_000; run += 1) {
    const sharedCount = random(3);
    const base = Array.from({ length: 2 + random(5) }, (_unused, index) => ({
      id: `line${index}`,
      paneIndex: 0,
      symbol: ['BTCUSDT', 'ETHUSDT'][random(2)]!,
      syncGlobally: index < sharedCount,
    })).sort(() => random(3) - 1);
    const mine = edit(base, 'mine');
    const other = random(4) === 0 ? edit([], 'none') : edit(base, 'other');
    const stored = other.touched.size === 0 ? base : other.edited;
    const merged = reconcileDrawingStorage(
      base,
      mine.edited,
      stored,
      new Set(),
      new Set(),
    ).drawings;
    const place = (lines: Line[]) => new Map(lines.map((line, index) => [line.id, index]));
    const [mergedAt, mineAt, storedAt] = [merged, mine.edited, stored].map(place);
    // Half of the lines brought to the front leave the same list as the other half sent to the
    // back, so only a smaller number of moves says which lines have stayed.
    const kept = base.filter((line) => mineAt!.has(line.id));
    const hasOneReading = kept.filter((line) => mine.touched.has(line.id)).length * 2 < kept.length;
    const describeRun = () =>
      JSON.stringify([base, mine.edited, stored, merged].map((lines) => lines.map(({ id }) => id)));
    merged.forEach((lower, index) => {
      for (const upper of merged.slice(index + 1)) {
        if (!areSeenTogether(lower, upper)) continue;
        const isTouched = mine.touched.has(lower.id) || mine.touched.has(upper.id);
        const isSameIn = (at: Map<string, number>) =>
          !at.has(lower.id) || !at.has(upper.id) || at.get(lower.id)! < at.get(upper.id)!;
        if (hasOneReading && !isTouched) assert.ok(isSameIn(storedAt!), describeRun());
        if (stored === base) assert.ok(isSameIn(mineAt!), describeRun());
      }
    });
    for (const [cloneId, sourceId] of mine.clones) {
      if (!mergedAt!.has(cloneId) || !mergedAt!.has(sourceId)) continue;
      if (mine.edited[mineAt!.get(cloneId)! - 1]?.id !== sourceId) continue;
      assert.ok(mergedAt!.get(cloneId)! > mergedAt!.get(sourceId)!, describeRun());
    }
  }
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

test('only a change made in this tab counts as an edit', () => {
  const none = new Set<string>();
  assert.equal(hasLocalDrawingEdits([], [], none), false);
  assert.equal(hasLocalDrawingEdits([line, arrow], [line, arrow], none), false);
  assert.equal(hasLocalDrawingEdits([line, arrow], [{ ...line }, { ...arrow }], none), false);
  assert.equal(hasLocalDrawingEdits([], [line], none), true);
  assert.equal(hasLocalDrawingEdits([line, arrow], [arrow], none), true);
  assert.equal(hasLocalDrawingEdits([line, arrow], [arrow, line], none), true);
  assert.equal(hasLocalDrawingEdits([line], [{ ...line, color: 'green' }], none), true);
  // An undo whose write failed is retried, although the drawings look saved.
  assert.equal(hasLocalDrawingEdits([line], [line], new Set(['line'])), true);
});

const createIdentity = (deletedIds: string[] = []) => ({
  deletedIds: new Set(deletedIds),
  contentIds: new Map<string, string>(),
});
const dated = { kind: 'trend-line', createdAt: 123, anchors: [{ price: 1 }] };
const other = { ...dated, anchors: [{ price: 2 }] };
const identified = { ...dated, id: 'identified' };

test('a drawing without an id gets the one every version gives it, and keeps it when it moves', () => {
  const identity = createIdentity();
  assert.deepEqual(identifyStoredDrawings([dated, identified], identity), [
    'trend-line-123-0',
    'identified',
  ]);
  const copy = JSON.parse(JSON.stringify(dated));
  assert.deepEqual(identifyStoredDrawings([identified, copy], identity), [
    'identified',
    'trend-line-123-0',
  ]);
  // Stored twice, it is one drawing.
  assert.deepEqual(identifyStoredDrawings([dated, dated], createIdentity()), [
    'trend-line-123-0',
    'trend-line-123-0',
  ]);
});

test('an id made up for a drawing is never one that another drawing has', () => {
  const contentId = createDrawingContentId(dated);
  const owner = { ...other, id: 'trend-line-123-0' };
  assert.deepEqual(identifyStoredDrawings([dated, owner], createIdentity()), [
    contentId,
    'trend-line-123-0',
  ]);
  const { createdAt: _createdAt, ...undated } = dated;
  assert.deepEqual(identifyStoredDrawings([undated], createIdentity()), [
    createDrawingContentId(undated),
  ]);
});

test('a deleted drawing without an id is found again at any position', () => {
  const contentId = createDrawingContentId(dated);
  // An earlier version's marker names the position; from then on the content does.
  const identity = createIdentity(['trend-line-123-0']);
  assert.deepEqual(identifyStoredDrawings([dated, identified], identity), [
    contentId,
    'identified',
  ]);
  assert.equal(identity.deletedIds.has(contentId), true);
  assert.deepEqual(identifyStoredDrawings([identified, dated], identity), [
    'identified',
    contentId,
  ]);
  assert.equal(identity.deletedIds.has('identified'), false);
});

/** The same drawing as an app writes it that lists its fields the other way round. */
const reverseKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, entry]) => [key, reverseKeys(entry)]),
  );
};
const storedLine = { ...dated, anchors: [{ logicalIndex: 1, price: 1 }] };
const reversed = reverseKeys(storedLine) as typeof storedLine;

test('a new drawing without an id does not get the id of a known one further on', () => {
  const identity = createIdentity();
  identifyStoredDrawings([dated], identity);
  assert.deepEqual(identifyStoredDrawings([other, dated], identity), [
    createDrawingContentId(other),
    'trend-line-123-0',
  ]);
  // Nor is it taken for the known one once that is deleted.
  identity.deletedIds = markDeletedContent(
    new Set(['trend-line-123-0']),
    new Set(),
    identity.contentIds,
  );
  const [otherId, datedId] = identifyStoredDrawings([other, dated], identity);
  assert.equal(identity.deletedIds.has(otherId!), false);
  assert.equal(identity.deletedIds.has(datedId!), true);
});

test('a drawing found by an earlier marker does not hide a new one in its old position', () => {
  const identity = createIdentity(['trend-line-123-0']);
  identifyStoredDrawings([dated], identity);
  const [otherId, datedId] = identifyStoredDrawings([other, dated], identity);
  assert.equal(identity.deletedIds.has(otherId!), false);
  assert.equal(identity.deletedIds.has(datedId!), true);
});

test('the order of its fields does not make a drawing another one', () => {
  assert.notEqual(JSON.stringify(storedLine), JSON.stringify(reversed));
  const { createdAt: _createdAt, ...undated } = storedLine;
  for (const drawing of [storedLine, undated]) {
    const identity = createIdentity();
    const [id] = identifyStoredDrawings([drawing], identity);
    const rewritten = reverseKeys(drawing) as typeof drawing;
    assert.deepEqual(identifyStoredDrawings([other, rewritten], identity)[1], id);

    identity.deletedIds = markDeletedContent(new Set([id!]), new Set(), identity.contentIds);
    for (const list of [[rewritten], [other, rewritten], [other, drawing]]) {
      // Also for a tab that has only the saved markers to go by.
      for (const contentIds of [identity.contentIds, new Map<string, string>()]) {
        const deletedIds = new Set(identity.deletedIds);
        const ids = identifyStoredDrawings(list, { deletedIds, contentIds: new Map(contentIds) });
        assert.equal(deletedIds.has(ids.at(-1)!), true);
      }
    }
    const undone = new Set([...identity.deletedIds].filter((deletedId) => deletedId !== id));
    assert.deepEqual([...markDeletedContent(undone, new Set([id!]), identity.contentIds)], []);
  }
  // Stored twice, it is one drawing.
  assert.deepEqual(identifyStoredDrawings([storedLine, reversed], createIdentity()), [
    'trend-line-123-0',
    'trend-line-123-0',
  ]);
});

test('content ids saved before the order of the fields was ignored still count', () => {
  const contentId = createDrawingContentId(storedLine);
  const known = {
    deletedIds: new Set<string>(),
    contentIds: new Map([[contentId, 'trend-line-123-4']]),
  };
  assert.deepEqual(identifyStoredDrawings([storedLine], known), ['trend-line-123-4']);
  assert.deepEqual(identifyStoredDrawings([other, reversed], known)[1], 'trend-line-123-4');

  // Seen once as it was, a deleted one is known in any order.
  const deleted = createIdentity([contentId]);
  identifyStoredDrawings([other, storedLine], deleted);
  const [, id] = identifyStoredDrawings([other, reversed], deleted);
  assert.equal(deleted.deletedIds.has(id!), true);
});

/** Which of the drawings are left once the deleted ones are hidden. */
const readShown = <Drawing extends object>(
  drawings: Drawing[],
  identity: ReturnType<typeof createIdentity>,
) => {
  const ids = identifyStoredDrawings(drawings, identity);
  return drawings.filter((_drawing, index) => !identity.deletedIds.has(ids[index]!));
};

test('a deletion marker is not about a new drawing when it belongs to another one', () => {
  // The deleted one is in the list under its own id, or was once seen without one.
  const present = createIdentity(['trend-line-123-0']);
  assert.deepEqual(readShown([other, { ...dated, id: 'trend-line-123-0' }], present), [other]);
  const absent = createIdentity(['trend-line-123-0', createDrawingContentId(dated)]);
  absent.contentIds.set(createDrawingContentId(dated), 'trend-line-123-0');
  assert.deepEqual(readShown([other], absent), [other]);
  for (const { deletedIds } of [present, absent]) {
    assert.equal(deletedIds.has(createDrawingContentId(other)), false);
  }
});

test('copies of a drawing in different field orders are matched together', () => {
  // As the version before saved the deletion: the position and the fields as stored.
  const contentId = createDrawingContentId(storedLine);
  const createDeleted = () => {
    const identity = createIdentity(['trend-line-123-0', contentId]);
    identity.contentIds.set(contentId, 'trend-line-123-0');
    return identity;
  };
  for (const copies of [
    [storedLine, reversed],
    [reversed, storedLine],
  ]) {
    assert.deepEqual(readShown([identified, ...copies], createDeleted()), [identified]);
    // With the markers alone, and with only the marker for a position.
    assert.deepEqual(readShown([identified, ...copies], createIdentity([contentId])), [identified]);
    assert.deepEqual(readShown(copies, createIdentity(['trend-line-123-1'])), []);
  }

  // An earlier version that knew it by another id has deleted it.
  const elsewhere = createIdentity();
  identifyStoredDrawings([storedLine], elsewhere);
  elsewhere.deletedIds = new Set(['trend-line-123-7', contentId]);
  assert.deepEqual(readShown([storedLine], elsewhere), []);

  // Its marker says nothing about a field order it has not seen, but a new drawing stays.
  assert.deepEqual(readShown([other, reversed], createDeleted()), [other, reversed]);
});

test('copies that an earlier version showed as two drawings stay two', () => {
  const { anchors, createdAt, kind } = storedLine;
  const sorted = { anchors, createdAt, kind };
  // Two orders of which one is the sorted one, and two of which none is.
  for (const [first, second] of [
    [sorted, { kind, createdAt, anchors }],
    [{ kind, createdAt, anchors }, sorted],
    [
      { kind, createdAt, anchors },
      { createdAt, kind, anchors },
    ],
  ] as const) {
    const [firstId, secondId] = [first, second].map(createDrawingContentId) as [string, string];
    const createShown = (deletedIds: string[] = []) => {
      const identity = createIdentity(deletedIds);
      identity.contentIds.set(firstId, 'trend-line-123-0').set(secondId, 'trend-line-123-1');
      return identity;
    };
    assert.deepEqual(identifyStoredDrawings([second, first], createShown()), [
      'trend-line-123-1',
      'trend-line-123-0',
    ]);

    // The first is deleted. A list without the second in it must not take that along.
    for (const lists of [
      [[second]],
      [[first, second]],
      [[second, first]],
      [[first], [second]],
      [[first], [second, first], [second]],
    ]) {
      const identity = createShown(['trend-line-123-0', firstId]);
      for (const list of lists) {
        const ids = identifyStoredDrawings(list, identity);
        const shown = ids.filter((id) => !identity.deletedIds.has(id));
        assert.deepEqual(shown, list.includes(second) ? ['trend-line-123-1'] : []);
        // As after a reload: what is saved is all there is to go by.
        identity.deletedIds = markDeletedContent(
          identity.deletedIds,
          new Set(),
          identity.contentIds,
        );
        identity.contentIds = new Map(identity.contentIds);
      }
      assert.equal(identity.deletedIds.has(secondId), false);
    }

    // Both deleted, or both known as the deleted one: neither comes back.
    const both = createShown(['trend-line-123-0', firstId, 'trend-line-123-1', secondId]);
    assert.deepEqual(readShown([second, first], both), []);
    const same = createIdentity(['trend-line-123-0']);
    same.contentIds.set(firstId, 'trend-line-123-0').set(secondId, 'trend-line-123-0');
    assert.deepEqual(readShown([second, first], same), []);
  }
});

test('a copy whose id another drawing has taken is not taken for the deleted copy', () => {
  const { anchors, createdAt, kind } = storedLine;
  const live = { kind, createdAt, anchors };
  const third = { createdAt, anchors, kind };
  const owner = { ...live, id: 'trend-line-123-1', anchors: [{ logicalIndex: 1, price: 9 }] };
  // The deleted copy has the sorted order, and an order that is not.
  for (const deleted of [
    { anchors, createdAt, kind },
    { createdAt, kind, anchors },
  ]) {
    const [deletedId, liveId, thirdId] = [deleted, live, third].map(createDrawingContentId) as [
      string,
      string,
      string,
    ];
    const createDeleted = () => {
      const identity = createIdentity(['trend-line-123-0', deletedId]);
      identity.contentIds.set(deletedId, 'trend-line-123-0').set(liveId, 'trend-line-123-1');
      return identity;
    };
    for (const list of [
      [deleted, live, owner],
      [live, deleted, owner],
      [owner, deleted, live],
    ]) {
      const identity = createDeleted();
      const shown = list.filter((drawing) => drawing !== deleted);
      assert.deepEqual(readShown(list, identity), shown);
      assert.deepEqual(readShown(list, identity), shown, 'the same after a reload');
      assert.deepEqual(readShown([live], identity), [live]);
      assert.equal(identity.deletedIds.has(liveId), false);
      // Deleting the drawing that has the id now leaves the copy.
      identity.deletedIds = markDeletedContent(
        new Set([...identity.deletedIds, owner.id]),
        new Set(),
        identity.contentIds,
      );
      assert.deepEqual(readShown(list, identity), [live]);
    }

    // Two copies that have both lost their ids stay two.
    const two = createDeleted();
    two.contentIds.set(thirdId, 'trend-line-123-2');
    const owners = [owner, { ...owner, id: 'trend-line-123-2' }];
    const ids = identifyStoredDrawings([deleted, live, third, ...owners], two);
    assert.equal(new Set(ids).size, 5);
    assert.deepEqual(
      ids.map((id) => two.deletedIds.has(id)),
      [true, false, false, false, false],
    );
  }

  // The one that loses its id has the sorted order. It keeps the new id once the owner is gone.
  const sorted = { anchors, createdAt, kind };
  const pair = createIdentity();
  pair.contentIds
    .set(createDrawingContentId(sorted), 'trend-line-123-1')
    .set(createDrawingContentId(live), 'trend-line-123-2');
  const pairIds = [createDrawingContentId(sorted), 'trend-line-123-2'];
  assert.deepEqual(identifyStoredDrawings([sorted, live, owner], pair).slice(0, 2), pairIds);
  assert.deepEqual(identifyStoredDrawings([sorted, live], pair), pairIds);

  // Without a date the id is the content id, and a copy stored with it is the same drawing.
  const undated = { kind, anchors };
  const [deletedId, liveId] = [{ anchors, kind }, undated].map(createDrawingContentId) as [
    string,
    string,
  ];
  const identity = createIdentity([deletedId]);
  identity.contentIds.set(deletedId, deletedId).set(liveId, liveId);
  const list = [{ anchors, kind }, undated, { ...undated, id: liveId }];
  for (let read = 0; read < 2; read += 1) {
    assert.deepEqual(identifyStoredDrawings(list, identity).slice(1), [liveId, liveId]);
    assert.equal(identity.deletedIds.has(liveId), false);
  }
});

test('a drawing known in several field orders stays one when another drawing takes its id', () => {
  const { anchors, createdAt, kind } = storedLine;
  const first = { anchors, createdAt, kind };
  const second = { kind, createdAt, anchors };
  const third = { createdAt, anchors, kind };
  const owner = { ...second, id: 'trend-line-123-0', anchors: [{ logicalIndex: 1, price: 9 }] };
  for (const list of [
    [first, second, owner],
    [second, first, owner],
    [owner, third, second, first],
    // The other orders come back in a later list.
    [second, owner],
    [third, owner],
  ]) {
    const identity = createIdentity();
    for (const drawing of [second, first, third]) identifyStoredDrawings([drawing], identity);
    const [movedId] = identifyStoredDrawings(list, identity).filter((id) => id !== owner.id);
    for (const copies of [list, [first, second, third, owner], [third, first, owner]]) {
      assert.deepEqual(
        [...new Set(identifyStoredDrawings(copies, identity))].sort(),
        [movedId, owner.id].sort(),
      );
    }

    // Deleting it leaves no order of it that could bring it back, and leaves the owner.
    const deleteId = (id: string) => ({
      deletedIds: markDeletedContent(new Set([id]), new Set(), identity.contentIds),
      contentIds: new Map(identity.contentIds),
    });
    const all = [first, second, third, owner];
    assert.deepEqual(readShown(all, deleteId(movedId!)), [owner]);
    assert.deepEqual(readShown(all, deleteId(owner.id)), [first, second, third]);
  }
});

test('deleting a drawing marks its content, and an undo takes the mark away', () => {
  const contentIds = new Map([['content', 'trend-line-123-0']]);
  const deleted = markDeletedContent(new Set(['trend-line-123-0']), new Set(), contentIds);
  assert.deepEqual([...deleted], ['trend-line-123-0', 'content']);
  assert.deepEqual(
    [...markDeletedContent(new Set(['content']), new Set(['trend-line-123-0']), contentIds)],
    [],
  );
  assert.deepEqual([...markDeletedContent(new Set(['x']), new Set(), contentIds)], ['x']);
});

test('a drawing stored twice is read once, as a merge would keep it', () => {
  const newer = { ...line, color: 'green' };
  assert.deepEqual(removeDuplicateDrawings([line, arrow, newer]), [newer, arrow]);
  assert.deepEqual(
    removeDuplicateDrawings([line, arrow, newer]),
    mergeDrawingSnapshots([], [], [line, arrow, newer]),
  );
});

test('filling in metadata adds what is missing and changes nothing else', () => {
  const metadata = parseDrawingMetadata(
    JSON.stringify({
      a: {
        symbol: 'BTCUSDT',
        anchorTimes: [
          { logicalIndex: 5, time: 1 },
          { logicalIndex: 6, time: 2 },
        ],
      },
      b: null,
    }),
  );
  const lacking = {
    id: 'a',
    symbol: '',
    anchors: [{ logicalIndex: 5 }, { logicalIndex: 6, time: 9 }],
  };
  assert.deepEqual(fillDrawingMetadata([lacking], metadata), [
    {
      id: 'a',
      symbol: 'BTCUSDT',
      anchors: [
        { logicalIndex: 5, time: 1 },
        { logicalIndex: 6, time: 9 },
      ],
    },
  ]);
  const complete = [{ id: 'a', symbol: 'BTCUSDT', anchors: [{ logicalIndex: 5, time: 7 }] }];
  // Times read from BTC's bars say nothing about the same place on another chart.
  const onEth = [{ id: 'a', symbol: 'ETHUSDT', anchors: [{ logicalIndex: 5 }] }];
  assert.equal(fillDrawingMetadata(onEth, metadata), onEth);
  assert.equal(fillDrawingMetadata(complete, metadata), complete);
  for (const raw of [null, '{', '[]', 'null', '1']) assert.equal(parseDrawingMetadata(raw).size, 0);
});

test('a time worked out for an anchor is not used after the anchor has moved', () => {
  const saved = {
    symbol: 'BTCUSDT',
    anchorTimes: [
      { logicalIndex: 112, time: 112_000 },
      { logicalIndex: 180, time: 180_000 },
    ],
  };
  const moved = [
    { id: 'a', symbol: 'BTCUSDT', anchors: [{ logicalIndex: 132 }, { logicalIndex: 180 }] },
  ];
  const [filled] = fillDrawingMetadata(moved, new Map([['a', saved]]));
  assert.deepEqual(filled!.anchors, [{ logicalIndex: 132 }, { logicalIndex: 180, time: 180_000 }]);

  // Worked out again for the new place; the one that did not move and the symbol stay.
  const found = { symbol: 'BTCUSDT', anchorTimes: [{ logicalIndex: 132, time: 132_000 }, null] };
  const merged = mergeDrawingMetadata(saved, found);
  assert.deepEqual(merged, {
    symbol: 'BTCUSDT',
    anchorTimes: [
      { logicalIndex: 132, time: 132_000 },
      { logicalIndex: 180, time: 180_000 },
    ],
  });
  assert.deepEqual(mergeDrawingMetadata(undefined, found), found);
  assert.deepEqual(mergeDrawingMetadata(undefined, { ...found, contentIds: [] }), found);
  assert.deepEqual(
    mergeDrawingMetadata(saved, { anchorTimes: [{ logicalIndex: 112, time: 5 }, null] }),
    saved,
  );
});

test('metadata of another symbol is replaced as a whole, the content ids are kept', () => {
  const saved = {
    symbol: 'ETHUSDT',
    anchorTimes: [{ logicalIndex: 1, time: 10 }],
    contentIds: ['content'],
  };
  const found = { symbol: 'BTCUSDT', anchorTimes: [{ logicalIndex: 1, time: 20 }] };
  assert.deepEqual(mergeDrawingMetadata(saved, { ...found, hadSymbol: true }), {
    ...found,
    contentIds: ['content'],
  });
  // A drawing without a symbol gets the answer that was saved first.
  assert.deepEqual(mergeDrawingMetadata(saved, found), saved);
  assert.deepEqual(mergeDrawingMetadata(saved, { contentIds: ['content', 'later'] }), {
    ...saved,
    contentIds: ['content', 'later'],
  });
});

test('filled-in metadata can be taken back, but not what the drawing had or got since', () => {
  const found = { symbol: 'ETHUSDT', anchorTimes: [{ logicalIndex: 1, time: 10 }, null] };
  const drawing = {
    id: 'a',
    symbol: '',
    anchors: [{ logicalIndex: 1 }, { logicalIndex: 2, time: 5 }],
  };
  const filledIn = new Map([['a', found]]);
  const filled = fillDrawingMetadata([drawing], filledIn);
  assert.deepEqual(clearDrawingMetadata(filled, filledIn), [drawing]);
  const moved = [
    {
      ...filled[0]!,
      anchors: [
        { logicalIndex: 7, time: 70 },
        { logicalIndex: 2, time: 5 },
      ],
    },
  ];
  assert.deepEqual(clearDrawingMetadata(moved, filledIn)[0]!.anchors, moved[0]!.anchors);
  const named = [{ ...filled[0]!, anchors: drawing.anchors }];
  assert.equal(
    clearDrawingMetadata(named, new Map([['a', { ...found, hadSymbol: true }]]))[0]!.symbol,
    'ETHUSDT',
  );
});

test('unreadable metadata is left out field by field', () => {
  const metadata = parseDrawingMetadata(
    JSON.stringify({
      ids: { contentIds: 'old' },
      mixed: {
        symbol: 'BTCUSDT',
        anchorTimes: [{ logicalIndex: 1, time: '2' }, 7, null, { logicalIndex: 3, time: 4 }],
        contentIds: ['kept', 5, ''],
      },
      symbol: { symbol: 5, anchorTimes: {}, contentIds: ['kept'] },
      text: 'x',
    }),
  );
  assert.deepEqual(Object.fromEntries(metadata), {
    mixed: {
      symbol: 'BTCUSDT',
      anchorTimes: [null, null, null, { logicalIndex: 3, time: 4 }],
      contentIds: ['kept'],
    },
    symbol: { contentIds: ['kept'] },
  });
});

test('a list made by another tab replaces an import that was not saved', () => {
  const none = new Set<string>();
  const newer = { ...line, color: 'green', updatedAt: 2 };
  const resolve = (local: Array<typeof line>, stored: Array<typeof line>) => {
    const rest = dropMissingImports([line], local, stored);
    return {
      drawings: reconcileDrawingStorage(rest.baseline, rest.local, stored, none, none).drawings,
      hasEdits: hasLocalDrawingEdits(rest.baseline, rest.local, none),
    };
  };
  assert.deepEqual(resolve([line], [newer]), { drawings: [newer], hasEdits: false });
  assert.deepEqual(resolve([line], []), { drawings: [], hasEdits: false });
  // What the user has done since the import still counts.
  assert.deepEqual(resolve([line, arrow], []), { drawings: [arrow], hasEdits: true });
  assert.deepEqual(resolve([], [newer]), { drawings: [], hasEdits: true });
});

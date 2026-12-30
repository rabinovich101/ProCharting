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

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_CHART_HISTORY_MAX_DEPTH,
  createChartHistory,
  type AppliedChartHistoryStep,
  type ChartHistory,
  type ChartHistoryStep,
} from '../features/chart/state/chart-history.ts';

interface Snapshot {
  value: number;
  nested: {
    token: string;
  };
}

const snapshot = (value: number): Snapshot => ({
  value,
  nested: { token: `state-${value}` },
});

const cloneSnapshot = (value: Snapshot): Snapshot => ({
  value: value.value,
  nested: { ...value.nested },
});

const requireAppliedStep = <T,>(step: ChartHistoryStep<T>): AppliedChartHistoryStep<T> => {
  assert.equal(step.moved, true);
  if (!step.moved) throw new Error('Expected chart history traversal to move.');
  return step;
};

test('traverses multiple labeled undo and redo entries without mutating prior history', () => {
  const empty = createChartHistory({ clone: cloneSnapshot });
  const afterCreate = empty.record(snapshot(0), 'create trendline');
  const afterStyle = afterCreate.record(snapshot(1), 'change trendline color');

  assert.equal(empty.canUndo, false);
  assert.equal(afterCreate.undoLabel, 'create trendline');
  assert.equal(afterStyle.undoLabel, 'change trendline color');

  const firstUndo = requireAppliedStep(afterStyle.undo(snapshot(2)));
  assert.deepEqual(firstUndo.snapshot, snapshot(1));
  assert.equal(firstUndo.label, 'change trendline color');
  assert.equal(firstUndo.history.undoLabel, 'create trendline');
  assert.equal(firstUndo.history.redoLabel, 'change trendline color');

  const secondUndo = requireAppliedStep(firstUndo.history.undo(firstUndo.snapshot));
  assert.deepEqual(secondUndo.snapshot, snapshot(0));
  assert.equal(secondUndo.label, 'create trendline');
  assert.equal(secondUndo.history.canUndo, false);
  assert.equal(secondUndo.history.redoLabel, 'create trendline');

  const firstRedo = requireAppliedStep(secondUndo.history.redo(secondUndo.snapshot));
  assert.deepEqual(firstRedo.snapshot, snapshot(1));
  assert.equal(firstRedo.label, 'create trendline');
  assert.equal(firstRedo.history.undoLabel, 'create trendline');
  assert.equal(firstRedo.history.redoLabel, 'change trendline color');

  const secondRedo = requireAppliedStep(firstRedo.history.redo(firstRedo.snapshot));
  assert.deepEqual(secondRedo.snapshot, snapshot(2));
  assert.equal(secondRedo.label, 'change trendline color');
  assert.equal(secondRedo.history.canRedo, false);
});

test('a new record after undo clears the redo branch', () => {
  let history = createChartHistory({ clone: cloneSnapshot });
  history = history.record(snapshot(0), 'create line');
  history = history.record(snapshot(1), 'change line');

  const undo = requireAppliedStep(history.undo(snapshot(2)));
  assert.equal(undo.history.canRedo, true);

  history = undo.history.record(undo.snapshot, 'delete line');
  assert.equal(history.canRedo, false);
  assert.equal(history.redoLabel, null);
  assert.equal(history.undoLabel, 'delete line');
});

test('enforces configurable and default finite history limits', () => {
  let bounded = createChartHistory({ clone: cloneSnapshot, maxDepth: 2 });
  bounded = bounded.record(snapshot(0), 'action 0');
  bounded = bounded.record(snapshot(1), 'action 1');
  bounded = bounded.record(snapshot(2), 'action 2');

  assert.equal(bounded.undoDepth, 2);

  const newest = requireAppliedStep(bounded.undo(snapshot(3)));
  const oldestRetained = requireAppliedStep(newest.history.undo(newest.snapshot));
  const exhausted = oldestRetained.history.undo(oldestRetained.snapshot);

  assert.equal(newest.label, 'action 2');
  assert.equal(oldestRetained.label, 'action 1');
  assert.equal(exhausted.moved, false);

  let defaults = createChartHistory({ clone: cloneSnapshot });
  for (let index = 0; index <= DEFAULT_CHART_HISTORY_MAX_DEPTH; index += 1) {
    defaults = defaults.record(snapshot(index), `action ${index}`);
  }
  assert.equal(defaults.undoDepth, DEFAULT_CHART_HISTORY_MAX_DEPTH);

  for (const maxDepth of [0, -1, 1.5, Number.POSITIVE_INFINITY, Number.NaN]) {
    assert.throws(
      () => createChartHistory({ clone: cloneSnapshot, maxDepth }),
      /maxDepth must be a positive finite integer/,
    );
  }
});

test('clones snapshots when storing and returning them', () => {
  let cloneCount = 0;
  const clone = (value: Snapshot) => {
    cloneCount += 1;
    return cloneSnapshot(value);
  };
  const original = snapshot(0);
  const current = snapshot(1);
  const history = createChartHistory({ clone }).record(original, 'create ray');

  original.value = 90;
  original.nested.token = 'mutated original';

  const undo = requireAppliedStep(history.undo(current));
  assert.deepEqual(undo.snapshot, snapshot(0));
  assert.notStrictEqual(undo.snapshot, original);
  assert.notStrictEqual(undo.snapshot?.nested, original.nested);

  current.value = 91;
  current.nested.token = 'mutated current';

  const redo = requireAppliedStep(undo.history.redo(snapshot(0)));
  assert.deepEqual(redo.snapshot, snapshot(1));
  assert.notStrictEqual(redo.snapshot, current);
  assert.notStrictEqual(redo.snapshot?.nested, current.nested);
  assert.equal(cloneCount, 5);
});

test('empty traversal and clear are safe immutable no-ops', () => {
  const empty = createChartHistory({ clone: cloneSnapshot });
  const undo = empty.undo(snapshot(0));
  const redo = empty.redo(snapshot(0));

  assert.strictEqual(undo.history, empty);
  assert.equal(undo.moved, false);
  assert.equal(undo.label, null);
  assert.strictEqual(redo.history, empty);
  assert.equal(redo.moved, false);
  assert.equal(redo.label, null);
  assert.strictEqual(empty.clear(), empty);

  const populated: ChartHistory<Snapshot> = empty.record(snapshot(0), 'create note');
  const cleared = populated.clear();
  assert.equal(cleared.canUndo, false);
  assert.equal(cleared.canRedo, false);
  assert.equal(populated.canUndo, true);
});

test('supports nullable snapshots without confusing them with an empty traversal', () => {
  const history = createChartHistory<null>({ clone: (value) => value }).record(null, 'clear chart');
  const undo = history.undo(null);

  assert.equal(undo.moved, true);
  if (!undo.moved) throw new Error('Expected nullable snapshot traversal to move.');
  assert.strictEqual(undo.snapshot, null);
  assert.equal(undo.label, 'clear chart');
});

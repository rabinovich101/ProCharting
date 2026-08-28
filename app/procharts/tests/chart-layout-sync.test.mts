import assert from 'node:assert/strict';
import {
  clampChartLayoutName,
  fromChartLayoutRow,
  isChartLayoutSnapshot,
  mergeChartLayouts,
  readChartLayoutTombstones,
  selectChartLayoutsToPush,
  toChartLayoutRow,
  type ChartLayoutIdentity,
  type ChartLayoutSyncRow,
} from '../lib/chartLayoutSync.ts';
import {
  COLLAPSED_PANE_ROW_PX,
  MIN_INDICATOR_PANE_PERCENT,
  MIN_PRICE_PANE_PERCENT,
  PANE_ROW_GAP_PX,
  createSavedPaneStackState,
  createDefaultPaneStackSizes,
  getPaneStackGridTemplateRows,
  getPaneTimeScaleBottomOffset,
  normalizePaneStackSizes,
  orderPaneStackSizes,
  paneStackSizesFromPercents,
  restoreSavedPaneStackState,
} from '../lib/paneStackSizes.ts';

interface TestLayout extends ChartLayoutIdentity {
  selectedLayoutId: string;
  panes: Array<{ paneStackPercents?: number[] }>;
  indicators: unknown[];
}

const layout = (id: string, updatedAt: number, extra: Partial<TestLayout> = {}): TestLayout => ({
  id,
  name: `Layout ${id}`,
  createdAt: 1_000,
  updatedAt,
  selectedLayoutId: 'single',
  panes: [{}],
  indicators: [],
  ...extra,
});

const row = (overrides: Partial<ChartLayoutSyncRow> = {}): ChartLayoutSyncRow => ({
  client_id: 'layout-a',
  name: 'Layout layout-a',
  snapshot: layout('layout-a', 2_000),
  schema_version: 3,
  is_autosave: false,
  deleted_at: null,
  ...overrides,
});

// --- name clamping (the table rejects blank and >120 char names) ---------------------

assert.equal(clampChartLayoutName('  Scalping  '), 'Scalping');
assert.equal(clampChartLayoutName('   '), 'Untitled');
assert.equal(clampChartLayoutName(undefined), 'Untitled');
assert.equal(clampChartLayoutName('x'.repeat(500)).length, 120);

// --- snapshot validation --------------------------------------------------------------

assert.equal(isChartLayoutSnapshot(layout('layout-a', 1)), true);
assert.equal(isChartLayoutSnapshot(null), false);
assert.equal(isChartLayoutSnapshot('layout'), false);
assert.equal(isChartLayoutSnapshot({ ...layout('layout-a', 1), panes: undefined }), false);
assert.equal(isChartLayoutSnapshot({ ...layout('layout-a', 1), selectedLayoutId: 7 }), false);

// --- row mapping ----------------------------------------------------------------------

const upsert = toChartLayoutRow(layout('layout-a', 2_000), 'user-1', true);
assert.equal(upsert.user_id, 'user-1');
assert.equal(upsert.client_id, 'layout-a');
assert.equal(upsert.is_autosave, true);
assert.equal(upsert.deleted_at, null);
assert.equal(upsert.schema_version, 3);
assert.deepEqual(upsert.snapshot, layout('layout-a', 2_000));

// Round trip preserves the full snapshot, pane percentages included.
const withPercents = layout('layout-a', 2_000, { panes: [{ paneStackPercents: [70, 30] }] });
const roundTripped = fromChartLayoutRow<TestLayout>(row({ snapshot: withPercents }));
assert.ok(roundTripped);
assert.deepEqual(roundTripped.panes[0]?.paneStackPercents, [70, 30]);

// Tombstoned and malformed rows are dropped rather than thrown on.
assert.equal(fromChartLayoutRow(row({ deleted_at: '2026-01-01T00:00:00Z' })), null);
assert.equal(fromChartLayoutRow(row({ snapshot: { nope: true } })), null);
assert.equal(fromChartLayoutRow(row({ snapshot: null })), null);

// `client_id` wins over a drifted snapshot id, otherwise the row would resurrect itself
// under a second key on every push.
const drifted = fromChartLayoutRow<TestLayout>(
  row({ client_id: 'layout-real', snapshot: layout('layout-stale', 2_000) })
);
assert.equal(drifted?.id, 'layout-real');

// --- tombstone extraction -------------------------------------------------------------

const tombstones = readChartLayoutTombstones([
  row(),
  row({ client_id: 'layout-gone', deleted_at: '2026-01-01T00:00:00.000Z' }),
  row({ client_id: null, deleted_at: '2026-01-01T00:00:00.000Z' }),
  row({ client_id: 'layout-bad', deleted_at: 'not-a-date' }),
]);
assert.equal(tombstones.length, 1);
assert.equal(tombstones[0]?.clientId, 'layout-gone');
assert.equal(tombstones[0]?.deletedAt, Date.parse('2026-01-01T00:00:00.000Z'));

// --- merge: last write wins, both directions ------------------------------------------

const remoteWins = mergeChartLayouts({
  local: [layout('layout-a', 1_000)],
  remote: [layout('layout-a', 5_000)],
  limit: 12,
});
assert.equal(remoteWins.length, 1);
assert.equal(remoteWins[0]?.updatedAt, 5_000);

const localWins = mergeChartLayouts({
  local: [layout('layout-a', 9_000)],
  remote: [layout('layout-a', 5_000)],
  limit: 12,
});
assert.equal(localWins[0]?.updatedAt, 9_000);

// Disjoint sets union.
const unioned = mergeChartLayouts({
  local: [layout('layout-a', 1_000)],
  remote: [layout('layout-b', 2_000)],
  limit: 12,
});
assert.deepEqual(
  unioned.map((entry) => entry.id),
  ['layout-b', 'layout-a']
);

// A layout with no usable `updatedAt` falls back to `createdAt` instead of ranking as NaN.
const undatedMerge = mergeChartLayouts({
  local: [{ ...layout('layout-a', Number.NaN), createdAt: 8_000 }],
  remote: [layout('layout-a', 5_000)],
  limit: 12,
});
assert.equal(undatedMerge[0]?.createdAt, 8_000);

// --- merge: tombstones ----------------------------------------------------------------

const deleted = mergeChartLayouts({
  local: [layout('layout-a', 1_000), layout('layout-b', 1_000)],
  remote: [],
  tombstones: [{ clientId: 'layout-a', deletedAt: 4_000 }],
  limit: 12,
});
assert.deepEqual(
  deleted.map((entry) => entry.id),
  ['layout-b']
);

// A local copy edited after the delete landed survives it — this is what lets a machine
// that re-seeded the default layout keep it.
const recreated = mergeChartLayouts({
  local: [layout('layout-default', 9_000)],
  remote: [],
  tombstones: [{ clientId: 'layout-default', deletedAt: 4_000 }],
  limit: 12,
});
assert.deepEqual(
  recreated.map((entry) => entry.id),
  ['layout-default']
);

// --- merge: bounded and newest-first ---------------------------------------------------

const capped = mergeChartLayouts({
  local: Array.from({ length: 10 }, (_unused, index) => layout(`local-${index}`, 1_000 + index)),
  remote: Array.from({ length: 10 }, (_unused, index) => layout(`remote-${index}`, 2_000 + index)),
  limit: 12,
});
assert.equal(capped.length, 12);
assert.equal(capped[0]?.id, 'remote-9');
assert.ok(
  capped.every((entry, index) => index === 0 || entry.updatedAt <= (capped[index - 1]?.updatedAt ?? 0)),
  'merged layouts are ordered newest first'
);

// --- push selection --------------------------------------------------------------------

const pushed = new Map<string, number>([
  ['layout-a', 1_000],
  ['layout-b', 1_000],
]);
const toPush = selectChartLayoutsToPush([layout('layout-a', 1_000), layout('layout-b', 2_000), layout('layout-c', 1)], pushed);
assert.deepEqual(
  toPush.map((entry) => entry.id),
  ['layout-b', 'layout-c']
);
assert.equal(selectChartLayoutsToPush([layout('layout-a', 1_000)], pushed).length, 0);

// --- pane stack sizes: defaults ---------------------------------------------------------

assert.deepEqual(createDefaultPaneStackSizes([]), [{ id: 'price', percent: 100 }]);

const twoOscillators = createDefaultPaneStackSizes(['rsi-1', 'macd-1']);
assert.deepEqual(
  twoOscillators.map((size) => size.percent),
  [56, 22, 22]
);

// The oscillator share is capped so the price pane never drops below its minimum.
const manyOscillators = createDefaultPaneStackSizes(['a', 'b', 'c', 'd', 'e']);
assert.equal(manyOscillators[0]?.percent, MIN_PRICE_PANE_PERCENT);

// --- pane stack sizes: positional round trip -------------------------------------------

const sumOf = (sizes: Array<{ percent: number }>) =>
  Number(sizes.reduce((total, size) => total + size.percent, 0).toFixed(6));

// Saved on one machine, restored where the indicator instance ids are completely
// different: positional zipping still lands the user's sizes on the right rows.
const restored = paneStackSizesFromPercents([50, 30, 20], ['rsi-777-0', 'macd-777-1']);
assert.ok(restored);
assert.deepEqual(
  restored.map((size) => size.id),
  ['price', 'rsi-777-0', 'macd-777-1']
);
assert.deepEqual(
  restored.map((size) => size.percent),
  [50, 30, 20]
);
assert.equal(sumOf(restored), 100);

// Nothing saved -> caller keeps the defaults.
assert.equal(paneStackSizesFromPercents(undefined, ['rsi-1']), null);
assert.equal(paneStackSizesFromPercents([], ['rsi-1']), null);

// Fewer saved rows than the pane now has: the extra indicator takes its default and the
// stack is rescaled back to 100.
const grown = paneStackSizesFromPercents([60, 40], ['rsi-1', 'macd-1']);
assert.ok(grown);
assert.equal(grown.length, 3);
assert.equal(sumOf(grown), 100);
assert.ok((grown[0]?.percent ?? 0) > (grown[1]?.percent ?? 0));

// More saved rows than the pane now has: the surplus is ignored, not misapplied.
const shrunk = paneStackSizesFromPercents([50, 30, 20], ['rsi-1']);
assert.ok(shrunk);
assert.deepEqual(
  shrunk.map((size) => size.id),
  ['price', 'rsi-1']
);
assert.equal(sumOf(shrunk), 100);

// A corrupt tiny percentage cannot collapse a row. The floor is applied BEFORE the stack
// is rescaled to 100, so the final value can sit just under the minimum (1% here becomes
// 10/108 -> ~9.26%) — what matters is that it is lifted far above its raw 1/99 share.
const clamped = paneStackSizesFromPercents([98, 1], ['rsi-1']);
assert.ok(clamped);
assert.ok(
  (clamped[1]?.percent ?? 0) > MIN_INDICATOR_PANE_PERCENT * 0.9,
  'a collapsed row is lifted to roughly the minimum'
);
assert.equal(sumOf(clamped), 100);

// Non-finite entries are skipped rather than poisoning the total.
const poisoned = paneStackSizesFromPercents([Number.NaN, 30], ['rsi-1']);
assert.ok(poisoned);
assert.equal(sumOf(poisoned), 100);
assert.ok(Number.isFinite(poisoned[0]?.percent));

// An unchanged stack survives a normalize round trip untouched.
const stable = normalizePaneStackSizes(restored, ['rsi-777-0', 'macd-777-1']);
assert.deepEqual(stable, restored);

// --- Pane controls: positional persistence and bottom overlay geometry ------

const savedPaneChrome = createSavedPaneStackState(
  ['rsi-before-reload', 'macd-before-reload'],
  1,
  new Set(['rsi-before-reload']),
  'macd-before-reload'
);
assert.deepEqual(savedPaneChrome, {
  priceRowIndex: 1,
  collapsedIndicatorIndexes: [0],
  maximizedRow: 1,
});

// Restored instance ids are different, but the user's choices follow indicator order.
const restoredPaneChrome = restoreSavedPaneStackState(savedPaneChrome, [
  'rsi-after-reload',
  'macd-after-reload',
]);
assert.equal(restoredPaneChrome.priceRowIndex, 1);
assert.deepEqual(restoredPaneChrome.collapsedRowIds, new Set(['rsi-after-reload']));
assert.equal(restoredPaneChrome.maximizedRowId, 'macd-after-reload');

// Legacy and malformed snapshots fail soft. A maximized row wins over a contradictory
// collapsed flag, indexes are clamped/deduplicated, and unknown rows are ignored.
assert.deepEqual(restoreSavedPaneStackState(undefined, ['rsi-new']), {
  priceRowIndex: 0,
  collapsedRowIds: new Set(),
  maximizedRowId: null,
});
const sanitizedPaneChrome = restoreSavedPaneStackState(
  {
    priceRowIndex: 99,
    collapsedIndicatorIndexes: [0, 0, 1, -1, 1.5, 99, '1'],
    maximizedRow: 1,
  },
  ['rsi-new', 'macd-new']
);
assert.equal(sanitizedPaneChrome.priceRowIndex, 2);
assert.deepEqual(sanitizedPaneChrome.collapsedRowIds, new Set(['rsi-new']));
assert.equal(sanitizedPaneChrome.maximizedRowId, 'macd-new');

// The navigation hover layer clears the exact collapsed tail below the time-scale owner.
const paneOrder = ['price', 'rsi-new', 'macd-new'];
assert.equal(
  getPaneTimeScaleBottomOffset(paneOrder, 'price', new Set(['rsi-new', 'macd-new']), null),
  2 * (COLLAPSED_PANE_ROW_PX + PANE_ROW_GAP_PX)
);
assert.equal(
  getPaneTimeScaleBottomOffset(paneOrder, 'rsi-new', new Set(['macd-new']), null),
  COLLAPSED_PANE_ROW_PX + PANE_ROW_GAP_PX
);
assert.equal(getPaneTimeScaleBottomOffset(paneOrder, 'macd-new', new Set(), null), 0);
assert.equal(
  getPaneTimeScaleBottomOffset(paneOrder, 'price', new Set(['rsi-new', 'macd-new']), 'price'),
  0
);
assert.equal(getPaneTimeScaleBottomOffset(paneOrder, 'missing', new Set(), null), 0);
assert.equal(getPaneTimeScaleBottomOffset(paneOrder, 'price', new Set(['macd-new']), null), 0);

// --- Pane controls: display ordering, collapse, maximize ---------------------

// orderPaneStackSizes re-keys the stack into display order (price moved between the
// indicator rows) without touching the stored percentages.
const ordered = orderPaneStackSizes(restored, ['rsi-777-0', 'price', 'macd-777-1']);
assert.deepEqual(
  ordered.map((size) => size.id),
  ['rsi-777-0', 'price', 'macd-777-1']
);
assert.deepEqual(
  ordered.map((size) => size.percent),
  [restored[1]?.percent, restored[0]?.percent, restored[2]?.percent]
);
// A mismatched id list falls back to the input order.
assert.deepEqual(orderPaneStackSizes(restored, ['rsi-777-0']), restored);
assert.deepEqual(
  orderPaneStackSizes(restored, ['rsi-777-0', 'rsi-777-0', 'macd-777-1']),
  restored
);
assert.deepEqual(
  orderPaneStackSizes(restored, ['price', 'rsi-777-0', 'rsi-777-0', 'unknown']),
  restored
);

// The grid template follows display order and keeps the price row's larger minimum even
// when the price row is no longer first.
const reorderedTemplate = getPaneStackGridTemplateRows(ordered);
assert.equal(
  reorderedTemplate,
  'minmax(54px, 30.000fr) var(--chart-pane-gap-height) ' +
    'minmax(160px, 50.000fr) var(--chart-pane-gap-height) minmax(54px, 20.000fr)'
);
// Without options the output is byte-identical to the pre-controls helper.
assert.equal(
  getPaneStackGridTemplateRows(restored),
  'minmax(160px, 50.000fr) var(--chart-pane-gap-height) ' +
    'minmax(54px, 30.000fr) var(--chart-pane-gap-height) minmax(54px, 20.000fr)'
);
assert.equal(getPaneStackGridTemplateRows(restored, {}), getPaneStackGridTemplateRows(restored));

// A collapsed row becomes a fixed slim strip; its saved percent is untouched for restore.
const collapsedTemplate = getPaneStackGridTemplateRows(restored, {
  collapsedRowIds: new Set(['rsi-777-0']),
});
assert.equal(
  collapsedTemplate,
  'minmax(160px, 50.000fr) var(--chart-pane-gap-height) ' +
    `${COLLAPSED_PANE_ROW_PX}px var(--chart-pane-gap-height) minmax(54px, 20.000fr)`
);

// A maximized row takes the whole stack: other rows and the gaps collapse to zero.
const maximizedTemplate = getPaneStackGridTemplateRows(restored, { maximizedRowId: 'macd-777-1' });
assert.equal(maximizedTemplate, 'minmax(0, 0fr) 0px minmax(0, 0fr) 0px minmax(0, 1fr)');
const maximizedPriceTemplate = getPaneStackGridTemplateRows(restored, { maximizedRowId: 'price' });
assert.equal(maximizedPriceTemplate, 'minmax(0, 1fr) 0px minmax(0, 0fr) 0px minmax(0, 0fr)');
// An unknown maximize target is ignored rather than zeroing the whole stack.
assert.equal(
  getPaneStackGridTemplateRows(restored, { maximizedRowId: 'nope' }),
  getPaneStackGridTemplateRows(restored)
);

console.log('chart-layout-sync tests passed');

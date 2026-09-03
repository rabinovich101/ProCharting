import assert from 'node:assert/strict';
import {
  DEFAULT_WATCHLIST_COLUMN_WIDTHS,
  MAX_WATCHLIST_COLUMN_WIDTH,
  MIN_WATCHLIST_COLUMN_WIDTH,
  resizeWatchlistColumns,
  visibleWatchlistColumns,
  watchlistGridTemplate,
} from '../features/chart/lib/watchlist-columns.ts';
import type { WatchlistColumnSettings } from '../features/chart/types/watchlist.ts';

const OFF = { extended: false, extendedChangePercent: false } as const;
const ALL_BUT_VOLUME: WatchlistColumnSettings = {
  last: true,
  change: true,
  changePercent: true,
  ...OFF,
  volume: false,
};
const ALL: WatchlistColumnSettings = { last: true, change: true, changePercent: true, ...OFF, volume: true };
// The "Extended hours" switch writes both extended keys at once; nothing else does.
const EXTENDED: WatchlistColumnSettings = {
  last: true,
  change: false,
  changePercent: true,
  extended: true,
  extendedChangePercent: true,
  volume: false,
};

// ---- grid template ----------------------------------------------------------------

assert.deepEqual(visibleWatchlistColumns(ALL_BUT_VOLUME), ['last', 'change', 'changePercent']);
assert.deepEqual(visibleWatchlistColumns({ last: false, change: false, changePercent: true, ...OFF, volume: true }), [
  'changePercent',
  'volume',
]);
// The extended pair sits between Chg% and Volume, never at the end.
assert.deepEqual(visibleWatchlistColumns(EXTENDED), [
  'last',
  'changePercent',
  'extended',
  'extendedChangePercent',
]);

assert.equal(
  watchlistGridTemplate(ALL_BUT_VOLUME, DEFAULT_WATCHLIST_COLUMN_WIDTHS),
  '12px minmax(36px, 1fr) 73px 68px 60px'
);
assert.equal(
  watchlistGridTemplate(ALL, DEFAULT_WATCHLIST_COLUMN_WIDTHS),
  '12px minmax(36px, 1fr) 73px 68px 60px 58px'
);
// No numeric columns at all: Symbol still gets the elastic track, nothing trails it.
assert.equal(
  watchlistGridTemplate(
    { last: false, change: false, changePercent: false, ...OFF, volume: false },
    DEFAULT_WATCHLIST_COLUMN_WIDTHS
  ),
  '12px minmax(36px, 1fr)'
);
// Extended hours on: two more tracks, at the widths of the columns they mirror.
assert.equal(
  watchlistGridTemplate(EXTENDED, DEFAULT_WATCHLIST_COLUMN_WIDTHS),
  '12px minmax(36px, 1fr) 73px 60px 73px 60px'
);
assert.equal(
  watchlistGridTemplate({ ...ALL, extended: true, extendedChangePercent: true }, DEFAULT_WATCHLIST_COLUMN_WIDTHS),
  '12px minmax(36px, 1fr) 73px 68px 60px 73px 60px 58px'
);

// ---- the TradingView redistribution model -------------------------------------------
// Measured off the reference recording: a divider sets the width of the column to its
// LEFT, the last visible column absorbs the delta, and everything between them keeps its
// width — so the table's right edge never moves.

const widths = { ...DEFAULT_WATCHLIST_COLUMN_WIDTHS };
const total = (w: typeof widths) => w.last + w.change + w.changePercent;

{
  // Symbol|Last trades with the adjacent Last column. Last's right edge and every
  // following column stay fixed, so the divider closes the gap without moving Chg%.
  const next = resizeWatchlistColumns(widths, 'symbol', 'last', 20);
  assert.deepEqual(next, { last: 53, change: 68, changePercent: 60, extended: 73, extendedChangePercent: 60, volume: 58 });
}

{
  // Once Last reaches its readable floor the Symbol divider must stop with it.
  const next = resizeWatchlistColumns(widths, 'symbol', 'last', 500);
  assert.deepEqual(next, {
    last: MIN_WATCHLIST_COLUMN_WIDTH,
    change: 68,
    changePercent: 60,
    extended: 73,
    extendedChangePercent: 60,
    volume: 58,
  });
}

{
  // A rendered value may require more than the generic floor. Symbol stops at that
  // live content width so the price cannot overflow into the columns on its right.
  const next = resizeWatchlistColumns(widths, 'symbol', 'last', 500, 55);
  assert.deepEqual(next, { last: 55, change: 68, changePercent: 60, extended: 73, extendedChangePercent: 60, volume: 58 });
}

{
  // Dragging the Last|Chg divider left narrows Last only; Chg% takes the slack.
  const next = resizeWatchlistColumns(widths, 'last', 'changePercent', -20);
  assert.deepEqual(next, { last: 53, change: 68, changePercent: 80, extended: 73, extendedChangePercent: 60, volume: 58 });
  assert.equal(total(next), total(widths));
}

{
  // Dragging the Chg|Chg% divider is a straight trade between those two.
  const next = resizeWatchlistColumns(widths, 'change', 'changePercent', -8);
  assert.deepEqual(next, { last: 73, change: 60, changePercent: 68, extended: 73, extendedChangePercent: 60, volume: 58 });
  assert.equal(total(next), total(widths));
}

{
  // The Symbol divider has no stored width to move: growing Symbol is spending the
  // elastic column, and the two columns between them stay put.
  const next = resizeWatchlistColumns(widths, 'symbol', 'changePercent', 25);
  assert.deepEqual(next, { last: 73, change: 68, changePercent: 35, extended: 73, extendedChangePercent: 60, volume: 58 });
}

{
  // The elastic column owns no divider of its own — a drag on it is a no-op.
  assert.deepEqual(resizeWatchlistColumns(widths, 'changePercent', 'changePercent', -30), widths);
}

{
  // Extended hours on with Volume off: Ext% is the last visible column, so it is the
  // one that absorbs a drag — the elastic column is whichever column trails, not a
  // hardcoded Volume.
  assert.equal(visibleWatchlistColumns(EXTENDED).at(-1), 'extendedChangePercent');
  const next = resizeWatchlistColumns(widths, 'extended', 'extendedChangePercent', -10);
  assert.deepEqual(next, {
    last: 73,
    change: 68,
    changePercent: 60,
    extended: 63,
    extendedChangePercent: 70,
    volume: 58,
  });
}

{
  // Volume on: it becomes the elastic column and Chg% becomes draggable.
  const next = resizeWatchlistColumns(widths, 'changePercent', 'volume', 12);
  assert.deepEqual(next, { last: 73, change: 68, changePercent: 72, extended: 73, extendedChangePercent: 60, volume: 46 });
}

// ---- clamping -----------------------------------------------------------------------

{
  // Dragging right until the elastic column bottoms out: the grabbed column stops with
  // it, or the pointer would run away from the divider and the right edge would drift.
  const next = resizeWatchlistColumns(widths, 'last', 'changePercent', 500);
  assert.equal(next.changePercent, MIN_WATCHLIST_COLUMN_WIDTH);
  assert.equal(next.last, 73 + (60 - MIN_WATCHLIST_COLUMN_WIDTH));
  assert.equal(total(next), total(widths));
}

{
  // Dragging left instead runs the *grabbed* column into its own floor; the elastic one
  // keeps only what was actually taken.
  const next = resizeWatchlistColumns(widths, 'last', 'changePercent', -500);
  assert.equal(next.last, MIN_WATCHLIST_COLUMN_WIDTH);
  assert.equal(next.changePercent, 60 + (73 - MIN_WATCHLIST_COLUMN_WIDTH));
  assert.equal(total(next), total(widths));
}

{
  // Neither side may exceed the ceiling either.
  const next = resizeWatchlistColumns({ ...widths, changePercent: 190 }, 'last', 'changePercent', -40);
  assert.ok(next.changePercent <= MAX_WATCHLIST_COLUMN_WIDTH);
  assert.equal(next.changePercent, MAX_WATCHLIST_COLUMN_WIDTH);
  assert.equal(next.last, 63);
}

// Widths are always whole pixels — a fractional grid track blurs the column rules.
for (const value of Object.values(resizeWatchlistColumns(widths, 'last', 'changePercent', -0.5))) {
  assert.equal(Number.isInteger(value), true);
}

console.log('watchlist-columns tests passed');

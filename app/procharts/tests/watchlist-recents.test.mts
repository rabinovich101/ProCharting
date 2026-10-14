import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_RECENT_WATCHLISTS,
  addRecentWatchlistId,
  readRecentWatchlistIds,
  recordWatchlistActivation,
  removeRecentWatchlistId,
  resolveRecentWatchlists,
  sanitizeRecentWatchlistIds,
  writeRecentWatchlistIds,
} from '../features/chart/lib/watchlist-recents.ts';
import type { SavedWatchlist } from '../types/saved-watchlists.ts';

const list = (id: string, name = id): SavedWatchlist => ({
  id,
  name,
  shared: false,
  createdAt: 1,
  updatedAt: 1,
  sections: [],
});

const memoryStorage = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

test('the block shows five lists', () => {
  assert.equal(MAX_RECENT_WATCHLISTS, 5);
});

test('addRecentWatchlistId puts the list first and drops its older entry', () => {
  const ids = ['b', 'a', 'c'];

  assert.deepEqual(addRecentWatchlistId(ids, 'a'), ['a', 'b', 'c']);
  assert.deepEqual(ids, ['b', 'a', 'c'], 'the input is not mutated');
});

test('addRecentWatchlistId keeps only the newest five', () => {
  const full = ['e', 'd', 'c', 'b', 'a'];

  assert.deepEqual(addRecentWatchlistId(full, 'f'), ['f', 'e', 'd', 'c', 'b']);
});

test('removeRecentWatchlistId forgets a deleted list', () => {
  assert.deepEqual(removeRecentWatchlistId(['c', 'b', 'a'], 'b'), ['c', 'a']);
  assert.deepEqual(removeRecentWatchlistId(['c', 'a'], 'missing'), ['c', 'a']);
});

test('the first activation keeps the list the user came from', () => {
  assert.deepEqual(recordWatchlistActivation([], 'work', 'default'), ['work', 'default']);
  assert.deepEqual(recordWatchlistActivation([], 'work', null), ['work']);
  assert.deepEqual(recordWatchlistActivation([], 'work', 'work'), ['work']);
});

test('later activations only reorder what was recorded', () => {
  assert.deepEqual(recordWatchlistActivation(['work', 'default'], 'crypto', 'work'), [
    'crypto',
    'work',
    'default',
  ]);
  assert.deepEqual(recordWatchlistActivation(['crypto', 'work'], 'work', 'crypto'), [
    'work',
    'crypto',
  ]);
});

test('recorded lists that no longer exist neither hold a slot nor count as history', () => {
  const existing = new Set(['b', 'c', 'd', 'e', 'new']);

  // A was deleted on another device: the fifth recent (E) must survive the next activation.
  assert.deepEqual(
    recordWatchlistActivation(['a', 'b', 'c', 'd', 'e'], 'new', 'b', existing),
    ['new', 'b', 'c', 'd', 'e'],
  );
  // Every recorded id is gone: it is the first activation again, so the list the user left is kept.
  assert.deepEqual(recordWatchlistActivation(['gone'], 'new', 'b', existing), ['new', 'b']);
});

test('sanitizeRecentWatchlistIds survives whatever localStorage holds', () => {
  assert.deepEqual(sanitizeRecentWatchlistIds('not an array'), []);
  assert.deepEqual(sanitizeRecentWatchlistIds([null, 7, {}, '', 'a', 'a', 'b']), ['a', 'b']);
  assert.deepEqual(sanitizeRecentWatchlistIds(['a', 'b', 'c', 'd', 'e', 'f', 'g']), [
    'a',
    'b',
    'c',
    'd',
    'e',
  ]);
});

test('resolveRecentWatchlists follows renames and drops lists that no longer exist', () => {
  const lists = [list('a', 'Renamed'), list('b'), list('c')];

  assert.deepEqual(
    resolveRecentWatchlists(['c', 'gone', 'a'], lists).map((entry) => entry.name),
    ['c', 'Renamed'],
  );
});

test('resolveRecentWatchlists does not pad a short history to five', () => {
  const lists = Array.from({ length: 8 }, (_, index) => list(`list-${index}`));

  assert.equal(resolveRecentWatchlists([], lists).length, 0);
  assert.equal(resolveRecentWatchlists(['list-3'], lists).length, 1);
});

test('storage is per account and round-trips', () => {
  const storage = memoryStorage();

  writeRecentWatchlistIds(storage, 'user-1', ['b', 'a']);
  writeRecentWatchlistIds(storage, null, ['z']);

  assert.deepEqual(readRecentWatchlistIds(storage, 'user-1'), ['b', 'a']);
  assert.deepEqual(readRecentWatchlistIds(storage, 'user-2'), []);
  assert.deepEqual(readRecentWatchlistIds(storage, null), ['z']);
});

test('unreadable or unavailable storage reads as empty and never throws', () => {
  const storage = memoryStorage();
  writeRecentWatchlistIds(storage, 'user-1', ['a']);
  const [key] = [...storage.values.keys()];
  storage.values.set(key!, '{broken');

  assert.deepEqual(readRecentWatchlistIds(storage, 'user-1'), []);
  assert.deepEqual(readRecentWatchlistIds(null, 'user-1'), []);
  assert.doesNotThrow(() => writeRecentWatchlistIds(null, 'user-1', ['a']));
  assert.doesNotThrow(() =>
    writeRecentWatchlistIds(
      {
        getItem: () => null,
        setItem: () => {
          throw new Error('quota');
        },
      },
      'user-1',
      ['a'],
    ),
  );
});

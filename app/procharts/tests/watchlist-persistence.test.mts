import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import {
  parseSavedWatchlists,
  type SavedWatchlist,
  type SavedWatchlists,
} from '../types/saved-watchlists.ts';
import {
  readWatchlistCache,
  writeWatchlistCache,
  type WatchlistStorage,
} from '../features/chart/lib/watchlist-storage.ts';
import { WatchlistController } from '../features/chart/services/watchlist-controller.ts';
import type { WatchlistRepository } from '../features/chart/services/watchlist-repository.ts';
import { createWatchlistRepository } from '../features/chart/services/watchlist-repository.ts';

const list = (id: string, symbols = ['NASDAQ:AAPL']): SavedWatchlist => ({
  id,
  name: id,
  shared: false,
  createdAt: 1,
  updatedAt: 2,
  sections: [{ id: 'section', name: '', collapsed: false, symbols }],
});
const snapshot = (...ids: string[]): SavedWatchlists => ({
  lists: ids.map((id) => list(id)),
  activeId: ids[0] ?? null,
});
const storage = (legacy?: SavedWatchlists): WatchlistStorage => {
  const values = new Map<string, string>();
  if (legacy) {
    values.set('procharting:watchlist-lists:v1', JSON.stringify(legacy.lists));
    if (legacy.activeId) values.set('procharting:watchlist-active:v1', legacy.activeId);
  }
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const settle = async () => {
  await setImmediate();
  await setImmediate();
};
const setup = (initial: SavedWatchlists | null = snapshot('cloud'), cache = storage()) => {
  const rows = new Map<string, SavedWatchlists>();
  if (initial) rows.set('account-a', initial);
  const writes: Array<{ userId: string; snapshot: SavedWatchlists }> = [];
  const initialized: string[] = [];
  const repository: WatchlistRepository = {
    read: async (userId) => rows.get(userId) ?? null,
    initialize: async (userId, value) => {
      initialized.push(userId);
      if (!rows.has(userId)) rows.set(userId, value);
    },
    write: async (userId, value) => {
      writes.push({ userId, snapshot: value });
      rows.set(userId, value);
    },
  };
  let currentUser = 'account-a';
  const create = (userId = 'account-a') =>
    new WatchlistController({
      userId,
      repository,
      storage: cache,
      isCurrentUser: () => currentUser === userId,
      createDefault: () => list('default', ['BINANCE:BTCUSDT']),
    });
  return {
    rows,
    writes,
    initialized,
    repository,
    cache,
    create,
    switchUser: (id: string) => {
      currentUser = id;
    },
  };
};

test('shared parser preserves order, empty section names and symbols while rejecting malformed snapshots', () => {
  const value = snapshot('second', 'first');
  value.activeId = 'first';
  assert.deepEqual(parseSavedWatchlists(value), value);
  assert.deepEqual(parseSavedWatchlists({ lists: [], activeId: null }), {
    lists: [],
    activeId: null,
  });
  assert.equal(parseSavedWatchlists({ ...value, lists: [value.lists[0], value.lists[0]] }), null);
  assert.equal(
    parseSavedWatchlists({
      lists: [
        { ...list('bad'), sections: [{ id: 'x', name: '', collapsed: false, symbols: [7] }] },
      ],
      activeId: null,
    }),
    null,
  );
  assert.equal(
    parseSavedWatchlists({ ...value, lists: [{ ...list('bad'), updatedAt: NaN }] }),
    null,
  );
});

test('existing database data wins over all browser lists and another account cannot import the legacy lists', async () => {
  const environment = setup(snapshot('only-real-list'), storage(snapshot('old-a', 'old-b')));
  const controller = environment.create();
  controller.start();
  assert.deepEqual(controller.getSnapshot().lists, []);
  await settle();
  assert.deepEqual(controller.getSnapshot().lists, snapshot('only-real-list').lists);
  assert.deepEqual(environment.initialized, []);
  controller.stop();
  environment.switchUser('account-b');
  const next = environment.create('account-b');
  next.start();
  await settle();
  assert.equal(next.getSnapshot().lists.length, 1);
  assert.deepEqual(next.getSnapshot().lists[0].sections, []);
});

test('first browser migration preserves real list order and active selection without overwriting a racing cloud insert', async () => {
  const legacy = snapshot('one', 'two');
  legacy.activeId = 'two';
  const environment = setup(null, storage(legacy));
  const controller = environment.create();
  controller.start();
  await settle();
  assert.deepEqual(environment.rows.get('account-a'), legacy);
  assert.equal(controller.getSnapshot().activeId, 'two');

  const race = setup(null, storage(legacy));
  race.repository.initialize = async (userId) => {
    race.rows.set(userId, snapshot('other-browser'));
  };
  const racingController = race.create();
  racingController.start();
  await settle();
  assert.deepEqual(racingController.getSnapshot().lists, snapshot('other-browser').lists);
  assert.equal(race.writes.length, 0);
});

test('a failed initial read cannot write defaults or legacy data and retry restores the cloud row', async () => {
  const environment = setup(snapshot('cloud'), storage(snapshot('legacy')));
  const read = environment.repository.read;
  environment.repository.read = async () => {
    throw new Error('offline');
  };
  const controller = environment.create();
  controller.start();
  await settle();
  controller.replaceLists([list('should-not-save')]);
  assert.equal(controller.getSnapshot().ready, false);
  assert.match(controller.getSnapshot().status, /could not sync/);
  assert.equal(environment.writes.length, 0);
  assert.equal(environment.initialized.length, 0);
  environment.repository.read = read;
  controller.retry();
  await settle();
  assert.equal(controller.getSnapshot().lists[0].id, 'cloud');
});

test('a delayed previous-account read cannot publish or migrate after account switching', async () => {
  const environment = setup(null, storage(snapshot('legacy')));
  const pending = deferred<SavedWatchlists | null>();
  environment.repository.read = async () => pending.promise;
  const controller = environment.create();
  controller.start();
  await settle();
  environment.switchUser('account-b');
  controller.stop();
  pending.resolve(null);
  await settle();
  assert.deepEqual(controller.getSnapshot().lists, []);
  assert.equal(environment.initialized.length, 0);
  assert.equal(environment.writes.length, 0);
});

test('writes are serialized and the latest list and active selection survive a slow earlier save', async () => {
  const environment = setup();
  const controller = environment.create();
  controller.start();
  await settle();
  const firstSave = deferred<void>();
  const write = environment.repository.write;
  let calls = 0;
  environment.repository.write = async (userId, value) => {
    calls += 1;
    if (calls === 1) await firstSave.promise;
    await write(userId, value);
  };
  controller.replaceLists([list('first')]);
  await settle();
  controller.replaceLists([list('first'), list('second')]);
  controller.setActiveId('second');
  await settle();
  assert.equal(calls, 1);
  firstSave.resolve();
  await settle();
  assert.equal(environment.rows.get('account-a')?.activeId, 'second');
  assert.equal(environment.rows.get('account-a')?.lists.length, 2);
  assert.equal(readWatchlistCache(environment.cache, 'account-a')?.pending, false);
});

test('a refresh begun before an edit never replaces the newer edit', async () => {
  const environment = setup();
  const controller = environment.create();
  controller.start();
  await settle();
  const pendingRead = deferred<SavedWatchlists | null>();
  environment.repository.read = async () => pendingRead.promise;
  controller.retry();
  await settle();
  controller.replaceLists([list('new-edit')]);
  pendingRead.resolve(snapshot('stale-read'));
  await settle();
  assert.equal(controller.getSnapshot().lists[0].id, 'new-edit');
  assert.equal(environment.rows.get('account-a')?.lists[0].id, 'new-edit');
});

test('failed writes retain owner-scoped pending edits through reload and retry', async () => {
  const environment = setup();
  const controller = environment.create();
  controller.start();
  await settle();
  const write = environment.repository.write;
  environment.repository.write = async () => {
    throw new Error('offline');
  };
  controller.replaceLists([list('offline-edit')]);
  await settle();
  assert.match(controller.getSnapshot().status, /could not sync/);
  assert.equal(readWatchlistCache(environment.cache, 'account-a')?.pending, true);
  assert.equal(readWatchlistCache(environment.cache, 'account-b'), null);
  controller.stop();
  environment.repository.write = write;
  const restored = environment.create();
  restored.start();
  await settle();
  assert.equal(restored.getSnapshot().lists[0].id, 'offline-edit');
  assert.equal(environment.rows.get('account-a')?.lists[0].id, 'offline-edit');
  assert.equal(readWatchlistCache(environment.cache, 'account-a')?.pending, false);
});

test('foreground refresh adopts remote changes when there are no pending local edits', async () => {
  const environment = setup();
  const controller = environment.create();
  controller.start();
  await settle();
  environment.rows.set('account-a', snapshot('updated-on-website'));
  controller.retry();
  await settle();
  assert.equal(controller.getSnapshot().lists[0].id, 'updated-on-website');
  assert.equal(environment.writes.length, 0);
});

test('account cache and guest cache never cross ownership boundaries', () => {
  const cache = storage();
  writeWatchlistCache(cache, null, { snapshot: snapshot('guest'), pending: false });
  writeWatchlistCache(cache, 'a:b/c', { snapshot: snapshot('account'), pending: true });
  assert.equal(readWatchlistCache(cache, null)?.snapshot.lists[0].id, 'guest');
  assert.equal(readWatchlistCache(cache, 'a:b/c')?.snapshot.lists[0].id, 'account');
  assert.equal(readWatchlistCache(cache, 'account-b'), null);
});

test('database requests carry owner filters and bounded signals, and transient failures do not retry invisibly', async () => {
  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  let unavailable = false;
  const client = createClient('https://watchlists.invalid', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        requests.push({ url: String(input), init });
        if (unavailable) {
          return new Response(JSON.stringify({ message: 'unavailable' }), { status: 503 });
        }
        return new Response(
          init?.method === 'GET'
            ? JSON.stringify([{ lists: snapshot('real').lists, active_id: 'real' }])
            : null,
          { status: init?.method === 'GET' ? 200 : 201 },
        );
      },
    },
  });
  const repository = createWatchlistRepository(client);
  assert.deepEqual(await repository.read('account-a'), snapshot('real'));
  assert.equal(new URL(requests[0].url).searchParams.get('user_id'), 'eq.account-a');
  assert.ok(requests[0].init?.signal instanceof AbortSignal);
  await repository.initialize('account-a', snapshot('legacy'));
  assert.match(new Headers(requests[1].init?.headers).get('prefer') ?? '', /ignore-duplicates/);
  assert.equal(JSON.parse(String(requests[1].init?.body)).user_id, 'account-a');
  await repository.write('account-a', snapshot('updated'));
  assert.match(new Headers(requests[2].init?.headers).get('prefer') ?? '', /merge-duplicates/);
  assert.ok(requests[2].init?.signal instanceof AbortSignal);
  unavailable = true;
  await assert.rejects(repository.read('account-a'));
  assert.equal(requests.length, 4);
});

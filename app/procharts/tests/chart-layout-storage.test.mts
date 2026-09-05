import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getChartLayoutStorageKey,
  readChartLayoutStorage,
  readLegacyChartLayouts,
  writeChartLayoutStorage,
} from '../features/chart/lib/chart-layout-storage.ts';
import type { ChartLayoutIdentity } from '../lib/chartLayoutSync.ts';

interface TestLayout extends ChartLayoutIdentity {
  selectedLayoutId: string;
  panes: unknown[];
  indicators: unknown[];
}

const createLayout = (id: string): TestLayout => ({
  id,
  name: `Layout ${id}`,
  createdAt: 1_000,
  updatedAt: 2_000,
  selectedLayoutId: 'single',
  panes: [],
  indicators: [],
});

const createStorage = (entries: Iterable<[string, string]> = []) => {
  const values = new Map(entries);
  return {
    values,
    getItem: (key: string): string | null => values.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      values.set(key, value);
    },
  };
};

test('guest and account caches retain independent layouts and active selections', () => {
  const storage = createStorage();
  for (const userId of [null, 'account-a', 'account-b']) {
    const layout = createLayout(userId ?? 'guest');
    const snapshot = { layouts: [layout], activeId: layout.id };
    assert.equal(writeChartLayoutStorage(userId, snapshot, storage), true);
    assert.deepEqual(readChartLayoutStorage(userId, storage), snapshot);
  }

  assert.equal(storage.values.size, 3);
  assert.equal(readChartLayoutStorage('new-account', storage), null);
  assert.equal(readChartLayoutStorage('account-a', storage)?.activeId, 'account-a');
  assert.equal(readChartLayoutStorage(null, storage)?.activeId, 'guest');
  assert.equal(getChartLayoutStorageKey('a:b/c'), 'procharting.chartLayouts:user:a%3Ab%2Fc');
  assert.notEqual(getChartLayoutStorageKey('guest'), getChartLayoutStorageKey(null));
});

test('an empty cache or explicit null selection never activates the first layout', () => {
  const storage = createStorage();
  const layout = createLayout('layout-a');
  assert.equal(
    writeChartLayoutStorage('account-a', { layouts: [layout], activeId: null }, storage),
    true,
  );
  assert.deepEqual(readChartLayoutStorage('account-a', storage), {
    layouts: [layout],
    activeId: null,
  });

  assert.equal(
    writeChartLayoutStorage('account-a', { layouts: [], activeId: null }, storage),
    true,
  );
  assert.deepEqual(readChartLayoutStorage('account-a', storage), { layouts: [], activeId: null });
});

test('malformed snapshots are ignored and stale active identities are cleared', () => {
  const storage = createStorage();
  const key = getChartLayoutStorageKey('account-a');
  for (const invalid of ['{', 'null', '42', '[]', '{}', '{"layouts":{}}']) {
    storage.setItem(key, invalid);
    assert.equal(readChartLayoutStorage('account-a', storage), null, invalid);
  }

  const layout = createLayout('layout-a');
  storage.setItem(
    key,
    JSON.stringify({ layouts: [null, {}, layout, { ...layout, id: 42 }], activeId: 'missing' }),
  );
  assert.deepEqual(readChartLayoutStorage('account-a', storage), {
    layouts: [layout],
    activeId: null,
  });

  for (const activeId of [undefined, 42, {}, null]) {
    storage.setItem(key, JSON.stringify({ layouts: [layout], activeId }));
    assert.equal(readChartLayoutStorage('account-a', storage)?.activeId, null);
  }
});

test('unavailable and denied browser storage fail without throwing', () => {
  const denied = {
    getItem: (): never => {
      throw new Error('Storage access denied');
    },
    setItem: (): never => {
      throw new Error('Quota exceeded');
    },
  };
  const snapshot = { layouts: [createLayout('layout-a')], activeId: null };
  assert.equal(readChartLayoutStorage('account-a', denied), null);
  assert.equal(readLegacyChartLayouts(denied), null);
  assert.equal(writeChartLayoutStorage('account-a', snapshot, denied), false);
  assert.equal(readChartLayoutStorage('account-a'), null);
  assert.equal(readLegacyChartLayouts(), null);
  assert.equal(writeChartLayoutStorage('account-a', snapshot), false);
});

test('legacy data stays explicit and intact while guest migration cannot populate an account', () => {
  const layout = createLayout('legacy-layout');
  const legacyEntries: Array<[string, string]> = [
    ['procharting.chartLayouts', JSON.stringify([layout])],
    ['procharting.activeChartLayoutId', layout.id],
  ];
  const storage = createStorage(legacyEntries);
  assert.equal(readChartLayoutStorage('account-a', storage), null);
  assert.equal(readChartLayoutStorage(null, storage), null);

  const legacy = readLegacyChartLayouts<TestLayout>(storage);
  assert.deepEqual(legacy, { layouts: [layout], activeId: layout.id });
  assert.ok(legacy);
  assert.equal(writeChartLayoutStorage(null, legacy, storage), true);
  assert.deepEqual(readChartLayoutStorage(null, storage), legacy);
  assert.equal(readChartLayoutStorage('account-a', storage), null);
  for (const [key, value] of legacyEntries) assert.equal(storage.getItem(key), value);
});

test('legacy cache parsing rejects invalid collections without inventing a selection', () => {
  const storage = createStorage();
  for (const invalid of ['{', 'null', '{}', '42']) {
    storage.setItem('procharting.chartLayouts', invalid);
    assert.equal(readLegacyChartLayouts(storage), null);
  }

  const layout = createLayout('legacy-layout');
  storage.setItem('procharting.chartLayouts', JSON.stringify([{}, layout]));
  assert.deepEqual(readLegacyChartLayouts(storage), { layouts: [layout], activeId: null });
  storage.setItem('procharting.activeChartLayoutId', 'missing');
  assert.equal(readLegacyChartLayouts(storage)?.activeId, null);
});

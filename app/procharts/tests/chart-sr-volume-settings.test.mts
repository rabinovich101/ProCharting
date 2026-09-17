import assert from 'node:assert/strict';
import { test } from 'node:test';

import { VOLUME_SUPPORT_RESISTANCE_DEFAULTS } from '../../../packages/scanner-core/src/indicators.ts';
import { getChartLayoutStorageKey } from '../lib/chart-layout-storage.ts';
import { readChartVolumeZoneOptions } from '../lib/chart-sr-volume-settings.ts';

const USER_ID = 'user-42';

interface LayoutInput {
  id: string;
  activePaneIndex?: number;
  indicators: unknown[];
}

const layout = ({ id, activePaneIndex = 0, indicators }: LayoutInput) => ({
  id,
  name: `Layout ${id}`,
  createdAt: 1_000,
  updatedAt: 2_000,
  selectedLayoutId: 'single',
  activePaneIndex,
  panes: [],
  indicators,
});

const srVolume = (settings: Record<string, number>, extra: Record<string, unknown> = {}) => ({
  id: `indicator-${JSON.stringify(settings)}`,
  definitionId: 'sr-volume',
  visible: true,
  settings,
  ...extra,
});

const storageWith = (userId: string | null, value: unknown) => ({
  getItem: (key: string) =>
    key === getChartLayoutStorageKey(userId) ? JSON.stringify(value) : null,
});

test('reads the active layout study and resolves sparse settings against the definition', () => {
  const storage = storageWith(USER_ID, {
    activeId: 'b',
    layouts: [
      layout({ id: 'a', indicators: [srVolume({ period: 40, percent: 9 })] }),
      layout({
        id: 'b',
        indicators: [
          // Sparse on purpose: resetting a study writes `{}`, so the untouched settings must come
          // back as the definition's own, not as zeroes. `percent` and `multiplier` are both set
          // because they are the pair a slot mapping can transpose without anything else noticing.
          srVolume({ period: 20, percent: 3.31, multiplier: 45 }),
        ],
      }),
    ],
  });

  assert.deepEqual(readChartVolumeZoneOptions(USER_ID, storage), {
    ...VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
    pivotBars: 20,
    mergePercent: 3.31,
    fibWeightPercent: 45,
  });
});

test('an empty settings object reads back as the shipped defaults', () => {
  const storage = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [layout({ id: 'a', indicators: [srVolume({})] })],
  });

  assert.deepEqual(
    readChartVolumeZoneOptions(USER_ID, storage),
    VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  );
});

test('the active pane decides between several instances', () => {
  const storage = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [
      layout({
        id: 'a',
        activePaneIndex: 1,
        indicators: [
          srVolume({ period: 4 }, { paneIndex: 0 }),
          srVolume({ period: 11 }, { paneIndex: 1 }),
        ],
      }),
    ],
  });

  assert.equal(readChartVolumeZoneOptions(USER_ID, storage)?.pivotBars, 11);
});

test('an instance excluded from the active pane still beats the shipped defaults', () => {
  const storage = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [
      layout({
        id: 'a',
        activePaneIndex: 2,
        indicators: [srVolume({ period: 7 }, { excludedPaneIndexes: [2] })],
      }),
    ],
  });

  assert.equal(readChartVolumeZoneOptions(USER_ID, storage)?.pivotBars, 7);
});

test('a hidden study is still a configured one', () => {
  const storage = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [layout({ id: 'a', indicators: [srVolume({ period: 6 }, { visible: false })] })],
  });

  assert.equal(readChartVolumeZoneOptions(USER_ID, storage)?.pivotBars, 6);
});

test('nothing to read yields null rather than a guess', () => {
  const noStudy = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [layout({ id: 'a', indicators: [{ id: 'v', definitionId: 'volume', settings: {} }] })],
  });
  assert.equal(readChartVolumeZoneOptions(USER_ID, noStudy), null);

  const noActive = storageWith(USER_ID, {
    activeId: 'missing',
    layouts: [layout({ id: 'a', indicators: [srVolume({ period: 9 })] })],
  });
  assert.equal(readChartVolumeZoneOptions(USER_ID, noActive), null);

  // Another identity's cache is never inherited, and a signed-out reader has its own key.
  const otherIdentity = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [layout({ id: 'a', indicators: [srVolume({ period: 9 })] })],
  });
  assert.equal(readChartVolumeZoneOptions(null, otherIdentity), null);
  assert.equal(readChartVolumeZoneOptions('someone-else', otherIdentity), null);

  assert.equal(readChartVolumeZoneOptions(USER_ID, { getItem: () => 'not json' }), null);
  assert.equal(readChartVolumeZoneOptions(USER_ID, { getItem: () => null }), null);
});

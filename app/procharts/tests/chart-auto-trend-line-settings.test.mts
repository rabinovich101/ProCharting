import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  AUTOMATIC_TREND_LINE_SETTINGS_VERSION,
} from '../../../packages/scanner-core/src/indicators.ts';
import { readChartAutomaticTrendLineOptions } from '../lib/chart-auto-trend-line-settings.ts';
import { getChartLayoutStorageKey } from '../lib/chart-layout-storage.ts';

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

const autoTrendLines = (
  settings: Record<string, number>,
  extra: Record<string, unknown> = {},
) => ({
  id: `indicator-${JSON.stringify(settings)}`,
  definitionId: 'auto-trend-lines',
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
      layout({ id: 'a', indicators: [autoTrendLines({ period: 20, period2: 4_000 })] }),
      layout({
        id: 'b',
        indicators: [
          // Sparse on purpose: resetting a study writes `{}`, so the untouched settings must
          // come back as the definition's own, not as zeroes.
          autoTrendLines({
            period: 9,
            period2: 1_500,
            multiplier: 0.4,
            automaticTrendLineVersion: AUTOMATIC_TREND_LINE_SETTINGS_VERSION,
          }),
        ],
      }),
    ],
  });

  assert.deepEqual(readChartAutomaticTrendLineOptions(USER_ID, storage), {
    ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
    pivotBars: 9,
    lookbackBars: 1_500,
    atrTolerance: 0.4,
  });
});

test('an empty settings object reads back as the shipped defaults', () => {
  const storage = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [layout({ id: 'a', indicators: [autoTrendLines({})] })],
  });

  assert.deepEqual(
    readChartAutomaticTrendLineOptions(USER_ID, storage),
    AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  );
});

test('a stale snapshot is migrated before it is read', () => {
  // v1 held a 250-bar lookback and two lines per side; a snapshot still on v1 must come back
  // promoted, exactly as the chart promotes it on restore.
  const storage = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [
      layout({
        id: 'a',
        indicators: [autoTrendLines({ period: 5, period2: 250, period3: 3, period4: 2 })],
      }),
    ],
  });

  assert.deepEqual(
    readChartAutomaticTrendLineOptions(USER_ID, storage),
    AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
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
          autoTrendLines({ period: 4 }, { paneIndex: 0 }),
          autoTrendLines({ period: 11 }, { paneIndex: 1 }),
        ],
      }),
    ],
  });

  assert.equal(readChartAutomaticTrendLineOptions(USER_ID, storage)?.pivotBars, 11);
});

test('an instance excluded from the active pane still beats the shipped defaults', () => {
  const storage = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [
      layout({
        id: 'a',
        activePaneIndex: 2,
        indicators: [autoTrendLines({ period: 7 }, { excludedPaneIndexes: [2] })],
      }),
    ],
  });

  assert.equal(readChartAutomaticTrendLineOptions(USER_ID, storage)?.pivotBars, 7);
});

test('a hidden study is still a configured one', () => {
  const storage = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [layout({ id: 'a', indicators: [autoTrendLines({ period: 6 }, { visible: false })] })],
  });

  assert.equal(readChartAutomaticTrendLineOptions(USER_ID, storage)?.pivotBars, 6);
});

test('nothing to read yields null rather than a guess', () => {
  const noStudy = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [layout({ id: 'a', indicators: [{ id: 'v', definitionId: 'volume', settings: {} }] })],
  });
  assert.equal(readChartAutomaticTrendLineOptions(USER_ID, noStudy), null);

  const noActive = storageWith(USER_ID, {
    activeId: 'missing',
    layouts: [layout({ id: 'a', indicators: [autoTrendLines({ period: 9 })] })],
  });
  assert.equal(readChartAutomaticTrendLineOptions(USER_ID, noActive), null);

  // Another identity's cache is never inherited, and a signed-out reader has its own key.
  const otherIdentity = storageWith(USER_ID, {
    activeId: 'a',
    layouts: [layout({ id: 'a', indicators: [autoTrendLines({ period: 9 })] })],
  });
  assert.equal(readChartAutomaticTrendLineOptions(null, otherIdentity), null);
  assert.equal(readChartAutomaticTrendLineOptions('someone-else', otherIdentity), null);

  assert.equal(
    readChartAutomaticTrendLineOptions(USER_ID, { getItem: () => 'not json' }),
    null,
  );
  assert.equal(readChartAutomaticTrendLineOptions(USER_ID, { getItem: () => null }), null);
});

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  normalizeAutomaticTrendLineOptions,
} from '../../../packages/scanner-core/src/index.ts';
import {
  clearTrendlineSettingsCache,
  enqueueTrendlineSweep,
  loadTrendlineSettingSets,
  registerTrendlineSettingSets,
  trendlineSetKey,
} from '../src/trendline-settings.ts';

interface Recorded {
  sql: Array<[string, unknown[]]>;
  /** What the registry holds when the registration starts. */
  rows: Array<Record<string, unknown>>;
  /** What it holds once the upsert and the prune have run. Defaults to `rows`. */
  rowsAfter?: Array<Record<string, unknown>>;
  pruned: boolean;
}

/**
 * Registration reads the registry, writes to it, prunes, then reads it back, so the fake has to
 * answer the two reads differently -- the whole point of the first one is to see the state the
 * writes have not reached yet. The prune is the boundary.
 */
const fakeDb = (recorded: Recorded) =>
  ({
    query: async (text: string, params: unknown[] = []) => {
      recorded.sql.push([text, params]);
      if (text.includes('delete from public.scanner_trendline_settings')) {
        recorded.pruned = true;
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('select signature, options')) {
        const rows = recorded.pruned ? (recorded.rowsAfter ?? recorded.rows) : recorded.rows;
        return { rows, rowCount: rows.length };
      }
      if (text.includes('insert into public.scanner_trendline_settings')) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 3 };
    },
  }) as never;

const recorder = (): Recorded => ({ sql: [], rows: [], pruned: false });

const SETTINGS = { maxSets: 4, idleTtlMs: 7 * 24 * 3_600_000 };

beforeEach(() => {
  clearTrendlineSettingsCache();
});

test('the shipped defaults key on the interval alone, so saved scans keep their column names', () => {
  assert.equal(trendlineSetKey('1d', AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS), '1d');
  assert.equal(trendlineSetKey('1w'), '1w');
  assert.equal(
    trendlineSetKey('1d', { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, lookbackBars: 1_500 }),
    '1d@5:1500:3:3:0.35:0:0',
  );
});

test('a set the registry has never seen is reported so its caller can sweep the interval', async () => {
  const recorded = recorder();
  recorded.rows = [];
  recorded.rowsAfter = [
    {
      signature: '@5:1500:3:3:0.35:0:0',
      options: normalizeAutomaticTrendLineOptions({ lookbackBars: 1_500 }),
    },
  ];
  const { registered, active } = await registerTrendlineSettingSets(
    fakeDb(recorded),
    'stocks',
    '1d',
    [normalizeAutomaticTrendLineOptions({ lookbackBars: 1_500 })],
    SETTINGS,
  );
  assert.deepEqual(registered, ['@5:1500:3:3:0.35:0:0']);
  assert.deepEqual(active, ['@5:1500:3:3:0.35:0:0']);
  const insert = recorded.sql.find(([text]) =>
    text.includes('insert into public.scanner_trendline_settings'),
  );
  assert.ok(insert);
  assert.match(insert[0], /on conflict \(venue, interval, signature\) do update set/);
  assert.deepEqual(insert[1].slice(0, 3), ['stocks', '1d', '@5:1500:3:3:0.35:0:0']);
  assert.equal(
    JSON.parse(String(insert[1][3])).lookbackBars,
    1_500,
    'the worker must not have to parse a column key back into numbers',
  );
});

test('a row whose stored settings no longer parse is repaired and swept for, not merely touched', async () => {
  const recorded = recorder();
  // Present, so the insert conflicts -- but unreadable, so no value has ever been computed under
  // its keys. Treating the conflict as "already registered" would repair the row and never sweep,
  // and every scan naming it would report itself mid-calculation forever.
  recorded.rows = [{ signature: '', options: { pivotBars: 'broken' } }];
  recorded.rowsAfter = [{ signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } }];
  const { registered, active } = await registerTrendlineSettingSets(
    fakeDb(recorded),
    'stocks',
    '1d',
    [normalizeAutomaticTrendLineOptions({})],
    SETTINGS,
  );
  assert.deepEqual(registered, ['']);
  assert.deepEqual(active, ['']);
  const insert = recorded.sql.find(([text]) =>
    text.includes('insert into public.scanner_trendline_settings'),
  );
  assert.ok(insert);
  assert.match(
    insert[0],
    /options = excluded\.options/,
    'a drifted row stays unreadable until the idle prune unless the conflict rewrites it',
  );
});

test('a set already registered is only touched, so nothing sweeps the universe again', async () => {
  const recorded = recorder();
  recorded.rows = [{ signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } }];
  const { registered, active } = await registerTrendlineSettingSets(
    fakeDb(recorded),
    'stocks',
    '1d',
    [normalizeAutomaticTrendLineOptions({})],
    SETTINGS,
  );
  assert.deepEqual(registered, []);
  assert.deepEqual(active, ['']);
});

test('a set evicted by its own registration is never swept for, and never reported as served', async () => {
  const recorded = recorder();
  // The prune kept a different set: one query can name more geometries than the cap allows, and
  // sweeping for a set the registry did not keep would leave it pending forever.
  recorded.rows = [{ signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } }];
  const { registered, active } = await registerTrendlineSettingSets(
    fakeDb(recorded),
    'stocks',
    '1d',
    [normalizeAutomaticTrendLineOptions({ pivotBars: 9 })],
    { maxSets: 1, idleTtlMs: 60_000 },
  );
  assert.deepEqual(registered, []);
  assert.deepEqual(active, ['']);
});

test('every registration bounds the registry by both use and age', async () => {
  const recorded = recorder();
  await registerTrendlineSettingSets(
    fakeDb(recorded),
    'stocks',
    '1w',
    [normalizeAutomaticTrendLineOptions({})],
    { maxSets: 2, idleTtlMs: 60_000 },
  );
  const prune = recorded.sql.find(([text]) =>
    text.includes('delete from public.scanner_trendline_settings'),
  );
  assert.ok(prune, 'an unbounded registry multiplies the cost of every refresh');
  assert.deepEqual(prune[1], ['stocks', '1w', 60, 2]);
});

test('stored settings that no longer parse are dropped rather than computed as something else', async () => {
  const recorded = recorder();
  recorded.rows = [
    { signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } },
    { signature: '@bogus', options: { pivotBars: 5 } },
    { signature: '@5:1500:3:3:0.35:0:0', options: { pivotBars: 900 } },
  ];
  const sets = await loadTrendlineSettingSets(fakeDb(recorded), 'stocks', '1d');
  assert.deepEqual(
    sets.map((set) => set.signature),
    [''],
  );
});

test('a signature that disagrees with its own settings is refused', async () => {
  const recorded = recorder();
  recorded.rows = [
    { signature: '@5:1500:3:3:0.35:0:0', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } },
  ];
  assert.deepEqual(await loadTrendlineSettingSets(fakeDb(recorded), 'stocks', '1d'), []);
});

test('registry reads are cached, and a registration publishes immediately', async () => {
  const recorded = recorder();
  recorded.rows = [{ signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } }];
  const db = fakeDb(recorded);
  await loadTrendlineSettingSets(db, 'stocks', '1d');
  await loadTrendlineSettingSets(db, 'stocks', '1d');
  const reads = () => recorded.sql.filter(([text]) => text.includes('select signature, options'));
  assert.equal(reads().length, 1, 'the drain loop reads this thousands of times a minute');

  recorded.rowsAfter = [
    { signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } },
    {
      signature: '@7:750:3:3:0.35:0:0',
      options: normalizeAutomaticTrendLineOptions({ pivotBars: 7 }),
    },
  ];
  await registerTrendlineSettingSets(
    db,
    'stocks',
    '1d',
    [normalizeAutomaticTrendLineOptions({ pivotBars: 7 })],
    SETTINGS,
  );
  const readsAfterRegistering = reads().length;
  assert.deepEqual(
    (await loadTrendlineSettingSets(db, 'stocks', '1d')).map((set) => set.signature),
    ['', '@7:750:3:3:0.35:0:0'],
    'a new set must not wait out the cache before the worker computes it',
  );
  assert.equal(
    reads().length,
    readsAfterRegistering,
    'the registration already refreshed the cache; the drain loop must not pay for it again',
  );
});

test('the sweep re-queues one interval from the snapshot, without reordering waiting work', async () => {
  const recorded = recorder();
  const queued = await enqueueTrendlineSweep(fakeDb(recorded), 'stocks', '1d');
  assert.equal(queued, 3);
  const [[text, params]] = recorded.sql;
  assert.match(text, /insert into public\.scanner_refresh_queue/);
  assert.match(text, /from public\.scanner_metrics/);
  assert.match(text, /do nothing/);
  assert.deepEqual(params, ['stocks', '1d']);
});

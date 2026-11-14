import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  SCANNER_ALGO_VERSION,
  normalizeAutomaticTrendLineOptions,
} from '../../../packages/scanner-core/src/index.ts';
import {
  claimTrendlineSweep,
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
  /** Signatures the sweep claim hands back, i.e. the ones whose `swept_at` was null or stale. */
  claimable?: Array<{ signature: string }>;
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
      if (text.includes('update public.scanner_trendline_settings')) {
        return { rows: recorded.claimable ?? [], rowCount: (recorded.claimable ?? []).length };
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

test('a set a scan names is registered under the settings the worker will read back', async () => {
  const recorded = recorder();
  recorded.rows = [];
  recorded.rowsAfter = [
    {
      signature: '@5:1500:3:3:0.35:0:0',
      options: normalizeAutomaticTrendLineOptions({ lookbackBars: 1_500 }),
    },
  ];
  const { active } = await registerTrendlineSettingSets(
    fakeDb(recorded),
    'stocks',
    '1d',
    [normalizeAutomaticTrendLineOptions({ lookbackBars: 1_500 })],
    SETTINGS,
  );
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

test('a repaired row drops its sweep stamp, so the wrong geometry is not left under its keys', async () => {
  const recorded = recorder();
  // Present, so the insert conflicts -- but unreadable, so whatever the worker wrote under this
  // signature came from settings that are not the ones the signature names. Repairing `options`
  // without clearing `swept_at` would leave those values in place and never recompute them.
  recorded.rows = [{ signature: '', options: { pivotBars: 'broken' } }];
  recorded.rowsAfter = [{ signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } }];
  const { active } = await registerTrendlineSettingSets(
    fakeDb(recorded),
    'stocks',
    '1d',
    [normalizeAutomaticTrendLineOptions({})],
    SETTINGS,
  );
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
  assert.match(
    insert[0],
    /swept_at = case\s+when stored\.options is distinct from excluded\.options then null/,
    'repairing the settings without invalidating the sweep keeps the wrong values forever',
  );
});

test('a set evicted by its own registration is never reported as served', async () => {
  const recorded = recorder();
  // The prune kept a different set: one query can name more geometries than the cap allows, and
  // sweeping for a set the registry did not keep would leave it pending forever.
  recorded.rows = [{ signature: '', options: { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS } }];
  const { active } = await registerTrendlineSettingSets(
    fakeDb(recorded),
    'stocks',
    '1d',
    [normalizeAutomaticTrendLineOptions({ pivotBars: 9 })],
    { maxSets: 1, idleTtlMs: 60_000 },
  );
  assert.deepEqual(active, ['']);
});

test('the sweep claim is the statement that decides, so concurrent scans cannot both sweep', async () => {
  const recorded = recorder();
  recorded.claimable = [{ signature: '@9:750:3:3:0.35:0:0' }];
  const claimed = await claimTrendlineSweep(
    fakeDb(recorded),
    'stocks',
    '1d',
    ['', '@9:750:3:3:0.35:0:0'],
    300_000,
  );
  assert.deepEqual(claimed, ['@9:750:3:3:0.35:0:0'], 'only the unswept set is handed back');
  const [[text, params]] = recorded.sql;
  assert.match(text, /update public\.scanner_trendline_settings/);
  assert.match(
    text,
    /set swept_at = clock_timestamp\(\)/,
    'stamping in the deciding statement is what makes the claim exclusive',
  );
  assert.match(text, /swept_at is null/);
  assert.match(text, /returning signature/);
  assert.deepEqual(params, ['stocks', '1d', ['', '@9:750:3:3:0.35:0:0'], 300]);
});

test('a set whose sweep is still within the retry window is not swept again', async () => {
  const recorded = recorder();
  recorded.claimable = [];
  assert.deepEqual(
    await claimTrendlineSweep(fakeDb(recorded), 'stocks', '1d', [''], 300_000),
    [],
    'a sweep already draining must not be re-enqueued by every page of the same scan',
  );
});

test('claiming nothing touches the registry at all', async () => {
  const recorded = recorder();
  assert.deepEqual(await claimTrendlineSweep(fakeDb(recorded), 'stocks', '1d', [], 300_000), []);
  assert.deepEqual(recorded.sql, []);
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

test('the sweep re-queues one interval from the snapshot, and outlives a worker lease', async () => {
  const recorded = recorder();
  const queued = await enqueueTrendlineSweep(fakeDb(recorded), 'stocks', '1d', ['']);
  assert.equal(queued, 3);
  const [[text, params]] = recorded.sql;
  assert.match(text, /insert into public\.scanner_refresh_queue/);
  assert.match(text, /from public\.scanner_metrics/);
  // A held row's queue entry is deleted by the completion of the claim that holds it. Recording
  // this request as a move of `enqueued_at` is what `completeRefresh` matches on, so the series is
  // recomputed after the lease instead of silently never gaining the new set's values.
  assert.match(text, /do update set enqueued_at = clock_timestamp\(\)/);
  assert.match(text, /where queue\.locked_until > now\(\)/);
  assert.deepEqual(params, ['stocks', '1d', ['ATLOK'], SCANNER_ALGO_VERSION, '1d']);
});

test('a 2h sweep queues the 1h source series that writes the 2h rows', async () => {
  const recorded = recorder();
  await enqueueTrendlineSweep(fakeDb(recorded), 'stocks', '2h', ['@7:750:3:3:0.35:0:0']);
  const [[text, params]] = recorded.sql;
  // The queue never holds `2h`: its CHECK would refuse the row, on the scan's own request path.
  assert.match(text, /select metrics\.venue, metrics\.symbol, \$5::text from public\.scanner_metrics/);
  assert.match(text, /and source\.interval = \$5::text/);
  // The markers are still the derived row's own.
  assert.match(text, /where metrics\.venue = \$1 and metrics\.interval = \$2/);
  assert.deepEqual(params, [
    'stocks',
    '2h',
    ['ATLOK@7:750:3:3:0.35:0:0'],
    SCANNER_ALGO_VERSION,
    '1h',
  ]);
});

test('a sweep with no claimed settings writes nothing', async () => {
  const recorded = recorder();
  assert.equal(await enqueueTrendlineSweep(fakeDb(recorded), 'stocks', '1d', []), 0);
  assert.deepEqual(recorded.sql, []);
});

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import {
  normalizeVolumeZoneOptions,
  scannerVolumeZoneOptionsSuffix,
  scannerVolumeZoneReadyColumn,
  VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
} from '../../../packages/scanner-core/src/index.ts';
import {
  claimVolumeZoneSweep,
  clearVolumeZoneSettingsCache,
  enqueueVolumeZoneSweep,
  loadVolumeZoneSettingSets,
  registerVolumeZoneSettingSets,
  selectVolumeZoneSweepCoverage,
} from '../src/volume-zone-settings.ts';
import { config } from '../src/config.ts';
import { clearReadyMarkerTallies } from '../src/ready-marker-tally.ts';

interface Recorded {
  sql: Array<[string, unknown[]]>;
  /** What the registry holds when the registration starts. */
  rows: Array<Record<string, unknown>>;
  /** What it holds once the upsert and the prune have run. Defaults to `rows`. */
  rowsAfter?: Array<Record<string, unknown>>;
  /** Signatures the sweep claim hands back, i.e. the ones whose `swept_at` was null or stale. */
  claimable?: Array<{ signature: string }>;
  /** Per-ready-marker snapshot counts, as the coverage aggregate returns them. */
  coverage?: Array<Record<string, unknown>>;
  /** Per-symbol ready markers, as the ready-marker tally's read returns them. */
  present?: Array<Record<string, unknown>>;
  pruned: boolean;
}

/**
 * Registration reads the registry, writes to it, prunes, then reads it back, so the fake has to
 * answer the two reads differently -- the whole point of the first one is to see the state the
 * writes have not reached yet. The prune is the boundary.
 *
 * The coverage read selects `swept_at` alongside the same two columns and is answered from the
 * same rows on purpose: it is the same registry, and a row it reports on is a row a load would
 * have served.
 */
const fakeDb = (recorded: Recorded) =>
  ({
    query: async (text: string, params: unknown[] = []) => {
      recorded.sql.push([text, params]);
      if (text.includes('delete from public.scanner_volume_zone_settings')) {
        recorded.pruned = true;
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('unnest($2::text[]) as wanted(ready_column)')) {
        const rows = recorded.coverage ?? [];
        return { rows, rowCount: rows.length };
      }
      if (text.includes('jsonb_object_keys(metrics.values)')) {
        const rows = recorded.present ?? [];
        return { rows, rowCount: rows.length };
      }
      if (text.includes('select signature, options')) {
        const rows = recorded.pruned ? (recorded.rowsAfter ?? recorded.rows) : recorded.rows;
        return { rows, rowCount: rows.length };
      }
      if (text.includes('insert into public.scanner_volume_zone_settings')) {
        return { rows: [], rowCount: 1 };
      }
      if (text.includes('update public.scanner_volume_zone_settings')) {
        return { rows: recorded.claimable ?? [], rowCount: (recorded.claimable ?? []).length };
      }
      return { rows: [], rowCount: 3 };
    },
  }) as never;

const recorder = (): Recorded => ({ sql: [], rows: [], pruned: false });

const SETTINGS = { maxSets: 4, idleTtlMs: 7 * 24 * 3_600_000 };

/** The geometry a new filter seeds from when the trader has no `sr-volume` study of their own. */
const DIALLED = normalizeVolumeZoneOptions({ pivotBars: 20, minScore: 2, mergePercent: 3.31 });
const DIALLED_SIGNATURE = '@20:8:2:300:30:3.31';

/** A second geometry, for the cases that need two rows to disagree about which keys they name. */
const OTHER = normalizeVolumeZoneOptions({ pivotBars: 40 });
const OTHER_SIGNATURE = '@40:8:1:300:30:0.5';

const registryReads = (recorded: Recorded) =>
  recorded.sql.filter(([text]) => text.includes('select signature, options'));

beforeEach(() => {
  clearVolumeZoneSettingsCache();
});

test('the stored keys read in the dialog order, so a registry row names the keys it produces', () => {
  // Spelled out rather than derived: these strings are in the database and in every snapshot row
  // written for a dialled geometry, so a change to the suffix format has to fail here first.
  assert.equal(scannerVolumeZoneOptionsSuffix(DIALLED), DIALLED_SIGNATURE);
  assert.equal(scannerVolumeZoneOptionsSuffix(OTHER), OTHER_SIGNATURE);
  assert.equal(scannerVolumeZoneReadyColumn(DIALLED), `SRVZOK${DIALLED_SIGNATURE}`);
  // The shipped geometry names the bare keys and carries no marker, which is what lets this whole
  // feature ship without a snapshot version bump.
  assert.equal(scannerVolumeZoneOptionsSuffix(normalizeVolumeZoneOptions({})), '');
  assert.equal(scannerVolumeZoneReadyColumn(), null);
});

test('rows that do not derive their own signature are skipped, and the skip is said out loud', async (context) => {
  const warn = context.mock.method(console, 'warn', () => {});
  const recorded = recorder();
  recorded.rows = [
    // Readable, but it names the bare keys the worker writes for every row unconditionally. Served
    // from here it would have the sweep chase values that are already there, and a ready marker
    // that is never written.
    { signature: '', options: { ...VOLUME_SUPPORT_RESISTANCE_DEFAULTS } },
    { signature: DIALLED_SIGNATURE, options: { pivotBars: 'broken' } },
    // Parses, but derives another signature: computing it would write this geometry's values under
    // the other one's keys, which is worse than not computing it at all.
    { signature: DIALLED_SIGNATURE, options: OTHER },
    { signature: DIALLED_SIGNATURE, options: DIALLED },
  ];
  const sets = await loadVolumeZoneSettingSets(fakeDb(recorded), 'stocks');
  assert.deepEqual(
    sets.map((set) => set.signature),
    [DIALLED_SIGNATURE],
  );
  assert.deepEqual(
    sets[0].options,
    DIALLED,
    'the worker must not parse a column key back to numbers',
  );
  assert.equal(warn.mock.callCount(), 1);
  assert.match(
    String(warn.mock.calls[0].arguments[0]),
    /3 S\/R Vol zone settings row\(s\) for stocks do not match their stored signature/,
    'silence here reads downstream as "the snapshot has not caught up yet", forever',
  );
});

test('registry reads are cached for five seconds, and the cache can be dropped', async (context) => {
  let now = Date.now();
  context.mock.method(Date, 'now', () => now);
  const recorded = recorder();
  recorded.rows = [{ signature: DIALLED_SIGNATURE, options: DIALLED }];
  const db = fakeDb(recorded);

  await loadVolumeZoneSettingSets(db, 'stocks');
  await loadVolumeZoneSettingSets(db, 'stocks');
  assert.equal(
    registryReads(recorded).length,
    1,
    'the drain loop reads this thousands of times a minute',
  );

  now += 4_999;
  await loadVolumeZoneSettingSets(db, 'stocks');
  assert.equal(registryReads(recorded).length, 1);
  now += 1;
  await loadVolumeZoneSettingSets(db, 'stocks');
  assert.equal(
    registryReads(recorded).length,
    2,
    'a registration must not wait longer than this to take effect',
  );

  clearVolumeZoneSettingsCache();
  await loadVolumeZoneSettingSets(db, 'stocks');
  assert.equal(registryReads(recorded).length, 3);
  await loadVolumeZoneSettingSets(db, 'stocks', { bypassCache: true });
  assert.equal(registryReads(recorded).length, 4);
});

test('a geometry a scan names is registered under the settings the worker will read back', async () => {
  const recorded = recorder();
  recorded.rowsAfter = [{ signature: DIALLED_SIGNATURE, options: DIALLED }];
  const { active } = await registerVolumeZoneSettingSets(
    fakeDb(recorded),
    'stocks',
    [DIALLED],
    SETTINGS,
  );
  assert.deepEqual(active, [DIALLED_SIGNATURE]);
  const insert = recorded.sql.find(([text]) =>
    text.includes('insert into public.scanner_volume_zone_settings'),
  );
  assert.ok(insert);
  // Two columns, not three: a zone is merged from one daily history and has no timeframe of its
  // own, so venue and signature name the work completely.
  assert.match(insert[0], /on conflict \(venue, signature\) do update set/);
  assert.match(
    insert[0],
    /last_used_at = clock_timestamp\(\)/,
    'a geometry still being scanned with must not be evicted as idle',
  );
  assert.deepEqual(insert[1].slice(0, 2), ['stocks', DIALLED_SIGNATURE]);
  assert.equal(
    JSON.parse(String(insert[1][2])).pivotBars,
    20,
    'the worker must not have to parse a column key back into numbers',
  );
});

test('a repaired row drops its sweep stamp, so the wrong geometry is not left under its keys', async () => {
  const recorded = recorder();
  // Present, so the insert conflicts -- but unreadable, so whatever the worker wrote under this
  // signature came from settings that are not the ones the signature names. Repairing `options`
  // without clearing `swept_at` would leave those values in place and never recompute them.
  recorded.rows = [{ signature: DIALLED_SIGNATURE, options: { pivotBars: 'broken' } }];
  recorded.rowsAfter = [{ signature: DIALLED_SIGNATURE, options: DIALLED }];
  const { active } = await registerVolumeZoneSettingSets(
    fakeDb(recorded),
    'stocks',
    [DIALLED],
    SETTINGS,
  );
  assert.deepEqual(active, [DIALLED_SIGNATURE]);
  const insert = recorded.sql.find(([text]) =>
    text.includes('insert into public.scanner_volume_zone_settings'),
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

test('a filter on the shipped geometry registers nothing at all', async () => {
  const recorded = recorder();
  const { active } = await registerVolumeZoneSettingSets(
    fakeDb(recorded),
    'stocks',
    [normalizeVolumeZoneOptions({})],
    SETTINGS,
  );
  assert.deepEqual(active, []);
  assert.equal(
    recorded.sql.some(([text]) => text.includes('insert into public.scanner_volume_zone_settings')),
    false,
    'the shipped geometry costs no registry row, no sweep and no snapshot key -- hence no version bump',
  );
});

test('every registration bounds the registry by both use and age, in one statement', async () => {
  const recorded = recorder();
  await registerVolumeZoneSettingSets(fakeDb(recorded), 'stocks', [DIALLED], {
    maxSets: 2,
    idleTtlMs: 60_000,
  });
  const prunes = recorded.sql.filter(([text]) =>
    text.includes('delete from public.scanner_volume_zone_settings'),
  );
  assert.equal(
    prunes.length,
    1,
    'split in two, a geometry survives the cap by being pruned in between',
  );
  assert.match(prunes[0][0], /last_used_at < clock_timestamp\(\)/);
  assert.match(prunes[0][0], /signature not in \(/);
  assert.deepEqual(prunes[0][1], ['stocks', 60, 2]);
});

test('a geometry evicted by its own registration is never reported as served', async () => {
  const recorded = recorder();
  // The prune kept a different geometry: one query can name more of them than the cap allows, and
  // a zone filter has nowhere else to go -- there is no per-scan refine fallback that could answer
  // it from a shallower history without disagreeing with the chart.
  recorded.rows = [{ signature: OTHER_SIGNATURE, options: OTHER }];
  const { active } = await registerVolumeZoneSettingSets(fakeDb(recorded), 'stocks', [DIALLED], {
    maxSets: 1,
    idleTtlMs: 60_000,
  });
  assert.deepEqual(active, [OTHER_SIGNATURE]);
});

test('the sweep claim is the statement that decides, so concurrent scans cannot both sweep', async () => {
  const recorded = recorder();
  recorded.claimable = [{ signature: DIALLED_SIGNATURE }];
  const claimed = await claimVolumeZoneSweep(
    fakeDb(recorded),
    'stocks',
    [DIALLED_SIGNATURE, OTHER_SIGNATURE],
    300_000,
  );
  assert.deepEqual(claimed, [DIALLED_SIGNATURE], 'only the unswept geometry is handed back');
  const [[text, params]] = recorded.sql;
  assert.match(text, /update public\.scanner_volume_zone_settings/);
  assert.match(
    text,
    /set swept_at = clock_timestamp\(\)/,
    'stamping in the deciding statement is what makes the claim exclusive',
  );
  assert.match(text, /swept_at is null/);
  assert.match(text, /returning signature/);
  assert.deepEqual(params, ['stocks', [DIALLED_SIGNATURE, OTHER_SIGNATURE], 300]);
});

test('a geometry whose sweep is still within the retry window is not swept again', async () => {
  const recorded = recorder();
  recorded.claimable = [];
  assert.deepEqual(
    await claimVolumeZoneSweep(fakeDb(recorded), 'stocks', [DIALLED_SIGNATURE], 300_000),
    [],
    'a sweep already draining must not be re-enqueued by every page of the same scan',
  );
});

test('claiming nothing touches the registry at all', async () => {
  const recorded = recorder();
  assert.deepEqual(await claimVolumeZoneSweep(fakeDb(recorded), 'stocks', [], 300_000), []);
  assert.deepEqual(recorded.sql, []);
});

test('the sweep re-queues the daily snapshot only, and outlives a worker lease', async () => {
  const recorded = recorder();
  const queued = await enqueueVolumeZoneSweep(fakeDb(recorded), 'stocks');
  assert.equal(queued, 3);
  const [[text, params]] = recorded.sql;
  assert.match(text, /insert into public\.scanner_refresh_queue/);
  assert.match(text, /from public\.scanner_metrics/);
  // A zone's values live on the daily row alone, so re-queueing any other interval would be work
  // that writes nothing.
  assert.match(text, /interval = '1d'/);
  // A held row's queue entry is deleted by the completion of the claim that holds it. Recording
  // this request as a move of `enqueued_at` is what `completeRefresh` matches on, so the series is
  // recomputed after the lease instead of silently never gaining the geometry's values.
  assert.match(text, /do update set enqueued_at = clock_timestamp\(\)/);
  assert.match(text, /where queue\.locked_until > now\(\)/);
  assert.deepEqual(params, ['stocks']);
});

test('coverage counts the rows missing the marker the writer itself builds', async () => {
  const recorded = recorder();
  recorded.rows = [
    { signature: DIALLED_SIGNATURE, options: DIALLED, swept_at: '2026-09-17 08:00:00+00' },
  ];
  recorded.present = [
    { symbol: 'AAPL', ready: [`SRVZOK${DIALLED_SIGNATURE}`] },
    { symbol: 'MSFT', ready: [] },
  ];
  clearReadyMarkerTallies();
  const coverage = await selectVolumeZoneSweepCoverage(fakeDb(recorded), 'stocks');
  assert.deepEqual(coverage, [
    {
      signature: DIALLED_SIGNATURE,
      sweptAt: '2026-09-17 08:00:00+00',
      readable: true,
      symbols: 2,
      missing: 1,
    },
  ]);
  const read = recorded.sql.find(([text]) => text.includes('jsonb_object_keys(metrics.values)'));
  assert.ok(read);
  assert.deepEqual(
    read[1],
    ['stocks', '1d', [scannerVolumeZoneReadyColumn(DIALLED)]],
    'a checker that re-derives the marker rule can agree with a broken writer',
  );

  // With the snapshot's identity the count is kept, and an unchanged daily interval asks nothing.
  const snapshot = new Map([['1d', { symbols: 2, newestUpdate: '2026-09-17 08:00:00+00' }]]);
  await selectVolumeZoneSweepCoverage(fakeDb(recorded), 'stocks', snapshot);
  const statements = recorded.sql.length;
  assert.deepEqual(
    await selectVolumeZoneSweepCoverage(fakeDb(recorded), 'stocks', snapshot),
    coverage,
  );
  assert.equal(
    recorded.sql.filter(([text]) => text.includes('jsonb_object_keys')).length,
    2,
    'one full read without the identity, one with it, none for the unchanged repeat',
  );
  assert.equal(recorded.sql.length, statements + 1, 'only the registry was read again');
  clearReadyMarkerTallies();
});

test('coverage with the tally switched off runs the count statement', async (t) => {
  const enabled = config.readyMarkerTallyEnabled;
  t.after(() => {
    config.readyMarkerTallyEnabled = enabled;
  });
  config.readyMarkerTallyEnabled = false;
  const recorded = recorder();
  recorded.rows = [
    { signature: DIALLED_SIGNATURE, options: DIALLED, swept_at: '2026-09-17 08:00:00+00' },
  ];
  recorded.coverage = [{ ready_column: `SRVZOK${DIALLED_SIGNATURE}`, symbols: 2, missing: 1 }];
  const coverage = await selectVolumeZoneSweepCoverage(fakeDb(recorded), 'stocks');
  assert.deepEqual(coverage, [
    {
      signature: DIALLED_SIGNATURE,
      sweptAt: '2026-09-17 08:00:00+00',
      readable: true,
      symbols: 2,
      missing: 1,
    },
  ]);
  const counted = recorded.sql.find(([text]) => text.includes('unnest($2::text[])'));
  assert.ok(counted);
  assert.deepEqual(
    counted[1][1],
    [scannerVolumeZoneReadyColumn(DIALLED)],
    'a checker that re-derives the marker rule can agree with a broken writer',
  );
  assert.match(
    counted[0],
    /count\(\*\) filter \(where not \(metrics\.values \? wanted\.ready_column\)\)/,
    'missing is the number that separates "still draining" from "matches nobody, forever"',
  );
  assert.match(counted[0], /metrics\.interval = '1d'/);
});

test('a row that names no keys is reported unreadable rather than counted against keys it claims', async () => {
  const recorded = recorder();
  recorded.rows = [
    { signature: DIALLED_SIGNATURE, options: { pivotBars: 'broken' }, swept_at: null },
  ];
  const coverage = await selectVolumeZoneSweepCoverage(fakeDb(recorded), 'stocks');
  assert.deepEqual(coverage, [
    { signature: DIALLED_SIGNATURE, sweptAt: null, readable: false, symbols: 0, missing: 0 },
  ]);
  assert.equal(
    recorded.sql.some(([text]) => text.includes('unnest($2::text[])')),
    false,
    'counting a row against the keys it claims but does not name would invent a number',
  );
});

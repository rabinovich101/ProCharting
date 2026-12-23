import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BASIS_RULE_VERSION,
  buildStoredBasisIssue,
  decideStoredBasis,
  describeBasisRatios,
  readBasisSample,
  requestHistoryRebase,
  selectStoredBasisState,
  selectWatchedSamples,
  STORED_BASIS_DISPUTED,
  STORED_BASIS_MISMATCH,
  STORED_BASIS_UNREPAIRED,
  storedBasisIssueKey,
  type BasisSample,
  type StoredBasisState,
} from '../src/stored-basis.ts';
import type { AuditOutcome } from '../src/types.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 21, 21);
// BITI's 2025-11-03 session: the lake stored 19.52 before its 2026-11-19 1:2 reverse split, and
// SIP serves 39.04 since.
const BITI_SESSION = Date.UTC(2025, 10, 3, 14, 30);
const OTHER_SESSION = Date.UTC(2024, 5, 3, 13, 30);
const POLICY = { graceMs: 7 * DAY, repeatMs: 7 * DAY };

const outcome = (
  status: AuditOutcome['status'],
  details: Record<string, unknown> = {},
): AuditOutcome => ({
  status,
  checked: 0,
  missing: 0,
  changed: 0,
  remaining: 0,
  nextCursor: null,
  details,
});

const off = (time = BITI_SESSION, storedClose = 19.52, providerClose = 39.04): BasisSample => ({
  time,
  verdict: 'off',
  storedClose,
  providerClose,
});
const same = (time = BITI_SESSION): BasisSample => ({ time, verdict: 'same' });
// COSM's 2025-10-17 session: SIP and Yahoo are each 20x off, in opposite directions.
const disputed = (time = BITI_SESSION): BasisSample => ({
  time,
  verdict: 'disputed',
  storedClose: 20.7,
  providerClose: 414,
  yahooClose: 1.035,
});

const state = (overrides: Partial<StoredBasisState> = {}): StoredBasisState => ({
  status: 'open',
  kind: STORED_BASIS_MISMATCH,
  sessions: [BITI_SESSION],
  rebaseRequestedAt: NOW - DAY,
  restarts: 1,
  walkedTo: Number.MAX_SAFE_INTEGER,
  ...overrides,
});

const restart = (restarts: number) => ({
  action: 'rebase',
  kind: STORED_BASIS_MISMATCH,
  restarts,
});

test('an aimed audit reads as same, off, unserved or unknown', () => {
  assert.deepEqual(
    readBasisSample(
      BITI_SESSION,
      outcome('unresolved', {
        reason: 'off-stored-basis',
        offBasis: [{ time: BITI_SESSION, storedClose: 19.52, providerClose: 39.04 }],
      }),
    ),
    off(),
  );
  assert.deepEqual(readBasisSample(BITI_SESSION, outcome('healthy')), same());
  // A bad print clamped on the stored basis is still the stored basis.
  assert.deepEqual(readBasisSample(BITI_SESSION, outcome('repaired')), same());
  assert.deepEqual(
    readBasisSample(
      BITI_SESSION,
      outcome('unavailable', {
        reason: 'no-provider-candles',
        providerDegraded: false,
        incompleteCoverage: false,
      }),
    ),
    { time: BITI_SESSION, verdict: 'unserved' },
  );
  // SIP serves the session on a refused basis and Yahoo has no row: that is not "no longer served".
  assert.deepEqual(
    readBasisSample(
      BITI_SESSION,
      outcome('unavailable', {
        reason: 'no-provider-candles',
        providerDegraded: false,
        incompleteCoverage: false,
        sipBasis: { refused: 1, unproven: 0 },
      }),
    ),
    { time: BITI_SESSION, verdict: 'disputed' },
  );
  const { time, storedClose, providerClose, yahooClose } = disputed();
  assert.deepEqual(
    readBasisSample(
      BITI_SESSION,
      outcome('unresolved', {
        reason: 'off-stored-basis',
        offBasis: [{ time, storedClose, providerClose, disputed: true, yahooClose }],
      }),
    ),
    disputed(),
  );
  // An empty answer from a failing provider leg proves nothing about the session.
  assert.equal(
    readBasisSample(
      BITI_SESSION,
      outcome('unavailable', {
        reason: 'no-provider-candles',
        providerDegraded: true,
        incompleteCoverage: false,
      }),
    ).verdict,
    'unknown',
  );
  assert.equal(
    readBasisSample(BITI_SESSION, outcome('unavailable', { reason: 'provider-error' })).verdict,
    'unknown',
  );
  assert.equal(
    readBasisSample(BITI_SESSION, outcome('unresolved', { reason: 'concurrent-change' })).verdict,
    'unknown',
  );
  // SIP was rate-limited and Yahoo answered in its place: its close is not SIP's verdict.
  assert.equal(
    readBasisSample(
      BITI_SESSION,
      outcome('unresolved', {
        reason: 'off-stored-basis',
        providerDegraded: true,
        offBasis: [{ time: BITI_SESSION, storedClose: 19.52, providerClose: 20.1 }],
      }),
    ).verdict,
    'unknown',
  );
});

test('the first sighting restarts the walks; matching sessions need nothing', () => {
  assert.deepEqual(decideStoredBasis([off(), same(OTHER_SESSION)], null, NOW, POLICY), restart(1));
  assert.deepEqual(decideStoredBasis([same(), same(OTHER_SESSION)], null, NOW, POLICY), {
    action: 'none',
  });
  // A stored session the provider no longer serves is not, alone, a basis mismatch.
  assert.deepEqual(
    decideStoredBasis([{ time: BITI_SESSION, verdict: 'unserved' }], null, NOW, POLICY),
    { action: 'none' },
  );
});

test('an open issue closes only when every recorded session matches', () => {
  assert.deepEqual(decideStoredBasis([same()], state(), NOW, POLICY), { action: 'resolve' });
  // One of two recorded sessions answered; the other could not be read.
  assert.deepEqual(
    decideStoredBasis(
      [same(), { time: OTHER_SESSION, verdict: 'unknown' }],
      state({ sessions: [BITI_SESSION, OTHER_SESSION] }),
      NOW,
      POLICY,
    ),
    { action: 'none' },
  );
  assert.deepEqual(
    decideStoredBasis([same(OTHER_SESSION)], state({ sessions: [BITI_SESSION] }), NOW, POLICY),
    { action: 'none' },
  );
  // The lake stores none of the recorded sessions any more (the owner's reset): fresh ones decide.
  assert.deepEqual(decideStoredBasis([same()], state({ sessions: [] }), NOW, POLICY), {
    action: 'resolve',
  });
  assert.deepEqual(
    decideStoredBasis(
      [{ time: BITI_SESSION, verdict: 'unknown' }],
      state({ sessions: [] }),
      NOW,
      POLICY,
    ),
    { action: 'none' },
  );
});

test('a session the walk passed and left off gets a second restart, then is reported', () => {
  const mismatch = { action: 'report', kind: STORED_BASIS_MISMATCH };
  const unrepaired = { action: 'report', kind: STORED_BASIS_UNREPAIRED };
  // The restarted walk has taken no step, or has not come down to the session.
  assert.deepEqual(decideStoredBasis([off()], state(), NOW, POLICY), mismatch);
  assert.deepEqual(
    decideStoredBasis([off()], state({ walkedTo: BITI_SESSION + DAY }), NOW, POLICY),
    mismatch,
  );
  // It passed the session while nothing was proven, on the day of the split before the open.
  const passed = state({ walkedTo: BITI_SESSION - DAY });
  assert.deepEqual(decideStoredBasis([off()], passed, NOW, POLICY), restart(2));
  assert.deepEqual(decideStoredBasis([off()], { ...passed, restarts: 2 }, NOW, POLICY), unrepaired);
  // A walk stuck on one window never gets there.
  const stuck = state({ rebaseRequestedAt: NOW - 7 * DAY });
  assert.deepEqual(decideStoredBasis([off()], stuck, NOW, POLICY), restart(2));
  assert.deepEqual(decideStoredBasis([off()], { ...stuck, restarts: 2 }, NOW, POLICY), unrepaired);
  // It stays reported, also when the walk's next ordinary cycle has started at the top again.
  const reported = state({
    kind: STORED_BASIS_UNREPAIRED,
    restarts: 2,
    walkedTo: BITI_SESSION + DAY,
    rebaseRequestedAt: NOW - 2 * DAY,
  });
  assert.deepEqual(decideStoredBasis([off()], reported, NOW, POLICY), unrepaired);
  // Once a week it is walked again: a later split of the stock leaves days a walk can fix.
  assert.deepEqual(
    decideStoredBasis([off()], { ...reported, rebaseRequestedAt: NOW - 7 * DAY }, NOW, POLICY),
    { action: 'rebase', kind: STORED_BASIS_UNREPAIRED, restarts: 1 },
  );
  // The provider stopped serving the recorded session: the walk cannot fix that either.
  assert.deepEqual(
    decideStoredBasis([{ time: BITI_SESSION, verdict: 'unserved' }], reported, NOW, POLICY),
    unrepaired,
  );
  // One drawn afresh that no provider serves is no finding.
  assert.deepEqual(
    decideStoredBasis([{ time: OTHER_SESSION, verdict: 'unserved' }], reported, NOW, POLICY),
    { action: 'none' },
  );
});

test('a restart a worker deferred is asked again; a closed issue counts afresh after the repeat window', () => {
  assert.deepEqual(
    decideStoredBasis([off()], state({ rebaseRequestedAt: null }), NOW, POLICY),
    restart(1),
  );
  const closed = (rebaseRequestedAt: number, walkedTo: number): StoredBasisState =>
    state({ status: 'resolved', rebaseRequestedAt, walkedTo, restarts: 2 });
  // Another session is off two days after a restart that closed the issue. The walk passed it: the
  // rewrite left it off (a ticker that changed hands, repaired in one band only).
  assert.deepEqual(decideStoredBasis([off(OTHER_SESSION)], closed(NOW - 2 * DAY, 0), NOW, POLICY), {
    action: 'report',
    kind: STORED_BASIS_UNREPAIRED,
  });
  // The walk is still on newer windows (the recorded sessions matched first): it reaches this one
  // without another restart.
  assert.deepEqual(
    decideStoredBasis([off(OTHER_SESSION)], closed(NOW - 2 * DAY, BITI_SESSION), NOW, POLICY),
    { action: 'report', kind: STORED_BASIS_MISMATCH },
  );
  // A later split of the same stock.
  for (const walkedTo of [0, BITI_SESSION])
    assert.deepEqual(
      decideStoredBasis([off(OTHER_SESSION)], closed(NOW - 30 * DAY, walkedTo), NOW, POLICY),
      restart(1),
    );
});

test('a series no provider proves is only reported, and is walked once a session is wrong', () => {
  const report = { action: 'report', kind: STORED_BASIS_DISPUTED };
  assert.deepEqual(decideStoredBasis([disputed(), same(OTHER_SESSION)], null, NOW, POLICY), report);
  // Another session is off a proven price.
  assert.deepEqual(
    decideStoredBasis([disputed(), off(OTHER_SESSION)], null, NOW, POLICY),
    restart(1),
  );
  // After that walk only the disputed session is left. It is no failed rewrite, not even where the
  // series was reported as one.
  for (const kind of [STORED_BASIS_MISMATCH, STORED_BASIS_UNREPAIRED])
    assert.deepEqual(
      decideStoredBasis(
        [disputed(), same(OTHER_SESSION)],
        state({ kind, sessions: [BITI_SESSION, OTHER_SESSION], restarts: 2, walkedTo: 0 }),
        NOW,
        POLICY,
      ),
      report,
    );
  const open = state({ kind: STORED_BASIS_DISPUTED, restarts: 2, walkedTo: 0 });
  assert.deepEqual(decideStoredBasis([disputed()], open, NOW, POLICY), report);
  assert.deepEqual(decideStoredBasis([same()], open, NOW, POLICY), { action: 'resolve' });
  // A session no walk can fix does not restart a disputed series on every probe. After the repeat
  // window it is a new finding, a later split for one.
  assert.deepEqual(decideStoredBasis([off(OTHER_SESSION)], open, NOW, POLICY), {
    action: 'report',
    kind: STORED_BASIS_UNREPAIRED,
  });
  assert.deepEqual(
    decideStoredBasis(
      [disputed(), off(OTHER_SESSION)],
      { ...open, rebaseRequestedAt: NOW - 8 * DAY },
      NOW,
      POLICY,
    ),
    restart(1),
  );
});

test('the issue keeps its wrong sessions ahead of the disputed ones', () => {
  const sessionAt = (index: number) => BITI_SESSION + index * DAY;
  const recorded = state({ sessions: [sessionAt(0), sessionAt(1), sessionAt(2)] });
  assert.deepEqual(
    selectWatchedSamples(
      [
        disputed(sessionAt(0)),
        disputed(sessionAt(1)),
        { time: sessionAt(2), verdict: 'unserved' },
        off(sessionAt(3)),
        same(sessionAt(4)),
      ],
      recorded,
    ).map(({ time }) => time),
    [sessionAt(2), sessionAt(3), sessionAt(0)],
  );
  // A recorded session nobody answered for stays; a fresh one is not worth a record.
  const unread = (time: number): BasisSample => ({ time, verdict: 'unknown' });
  assert.deepEqual(selectWatchedSamples([unread(sessionAt(0)), unread(sessionAt(5))], recorded), [
    unread(sessionAt(0)),
  ]);
});

test('one price factor reads as constant, another instrument as varying', () => {
  assert.deepEqual(describeBasisRatios([off(), off(OTHER_SESSION, 37.35, 74.7)]), {
    ratios: [2, 2],
    factor: 'constant',
  });
  // SUPN on 2026-12-21: the previous company's closes against Indivior's.
  assert.deepEqual(
    describeBasisRatios([off(BITI_SESSION, 25.04, 6.65), off(OTHER_SESSION, 29.55, 15)]),
    { ratios: [0.265575, 0.507614], factor: 'varying' },
  );
  assert.deepEqual(describeBasisRatios([off()]), { ratios: [2], factor: 'unknown' });
});

test('the issue records the watched sessions and the restart', () => {
  const restart = { rebaseRequestedAt: NOW, restarts: 1 };
  assert.deepEqual(buildStoredBasisIssue('BITI', STORED_BASIS_MISMATCH, [off()], restart, 5), {
    key: 'stored-basis:stocks:BITI',
    kind: STORED_BASIS_MISMATCH,
    venue: 'stocks',
    symbol: 'BITI',
    interval: '1d',
    details: {
      sessions: [{ time: BITI_SESSION, verdict: 'off', storedClose: 19.52, providerClose: 39.04 }],
      ratios: [2],
      factor: 'unknown',
      rule: BASIS_RULE_VERSION,
      rebaseRequestedAt: '2026-12-21T21:00:00.000Z',
      restarts: 1,
      restartedWalks: 5,
    },
  });
});

test('the state comes from the issue row and the daily walk', async () => {
  const queries: unknown[][] = [];
  const db = (row: Record<string, unknown> | undefined) => ({
    query: async (_text: string, values: unknown[] = []) => {
      queries.push(values);
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    },
  });
  assert.equal(await selectStoredBasisState(db(undefined) as never, 'BITI'), null);
  assert.deepEqual(queries[0], [storedBasisIssueKey('BITI'), 'BITI']);

  const requestedAt = '2026-12-20T21:00:00.000Z';
  const issue = {
    status: 'open',
    kind: STORED_BASIS_MISMATCH,
    details: {
      sessions: [{ time: BITI_SESSION }, { time: OTHER_SESSION }],
      rule: BASIS_RULE_VERSION,
      rebaseRequestedAt: requestedAt,
      restarts: 1,
    },
    // The lake no longer stores the other recorded session. pg returns a bigint as text unless a
    // parser is set.
    sessions: [String(BITI_SESSION)],
  };
  const walk = (walk_cursor: number | null, walk_checked_at: unknown, walk_status = 'healthy') =>
    db({ ...issue, walk_cursor, walk_checked_at, walk_status }) as never;
  // Right after the restart the cursor is null and the last check predates it.
  assert.deepEqual(await selectStoredBasisState(walk(null, '2026-12-19T00:00:00.000Z'), 'BITI'), {
    status: 'open',
    kind: STORED_BASIS_MISMATCH,
    sessions: [BITI_SESSION],
    rebaseRequestedAt: Date.parse(requestedAt),
    restarts: 1,
    walkedTo: Number.MAX_SAFE_INTEGER,
  });
  const walkedTo = async (database: never): Promise<number> =>
    (await selectStoredBasisState(database, 'BITI'))!.walkedTo;
  // A cursor from before the restart is not this walk's.
  assert.equal(
    await walkedTo(walk(1_700_000_000_000, '2026-12-19T00:00:00.000Z')),
    Number.MAX_SAFE_INTEGER,
  );
  // Mid-walk.
  assert.equal(
    await walkedTo(walk(1_700_000_000_000, new Date(NOW), 'repaired')),
    1_700_000_000_000,
  );
  // The cycle ended after the restart, on a step that succeeded.
  assert.equal(await walkedTo(walk(null, new Date(NOW), 'healthy')), 0);
  assert.equal(await walkedTo(walk(null, new Date(NOW), 'repaired')), 0);
  // The provider failed the first window: the cursor is still null and nothing was rewritten.
  for (const status of ['unavailable', 'unresolved'])
    assert.equal(await walkedTo(walk(null, new Date(NOW), status)), Number.MAX_SAFE_INTEGER);
  // No daily history job at all.
  assert.equal(await walkedTo(walk(null, null, null as never)), Number.MAX_SAFE_INTEGER);
});

test('a restart under an older rule does not count, so the series it wrote is walked again', async () => {
  // FGL: restarted 2026-12-22 05:59Z on SIP's word, and closed once the lake held SIP's false price.
  const issue = {
    status: 'resolved',
    kind: STORED_BASIS_MISMATCH,
    details: {
      sessions: [{ time: BITI_SESSION, verdict: 'off', storedClose: 0.4589, providerClose: 4.589 }],
      rebaseRequestedAt: '2026-12-22T05:59:42.811Z',
    },
    sessions: [BITI_SESSION],
    walk_cursor: 1_514_803_667_527,
    walk_checked_at: '2026-12-22T06:09:16.727Z',
    walk_status: 'healthy',
  };
  const read = (row: Record<string, unknown>) =>
    selectStoredBasisState({ query: async () => ({ rows: [row], rowCount: 1 }) } as never, 'FGL');
  const at = Date.parse('2026-12-22T12:00:00Z');
  const older = await read(issue);
  assert.equal(older!.rebaseRequestedAt, null);
  // The sessions it recorded are asked again: an open issue must not close on two that are right.
  assert.deepEqual(older!.sessions, [BITI_SESSION]);
  const open = await read({ ...issue, status: 'open' });
  const others = [BITI_SESSION + DAY, BITI_SESSION + 2 * DAY];
  const right = others.map((time): BasisSample => ({ time, verdict: 'same' }));
  assert.deepEqual(decideStoredBasis([off(), ...right], open, at, POLICY), restart(1));
  assert.deepEqual(decideStoredBasis([...right, same()], open, at, POLICY), { action: 'resolve' });
  assert.deepEqual(decideStoredBasis([off()], older, at, POLICY), restart(1));
  // The same for one still open, or reported as unrepaired.
  for (const kind of [STORED_BASIS_MISMATCH, STORED_BASIS_UNREPAIRED])
    assert.deepEqual(
      decideStoredBasis([off()], await read({ ...issue, status: 'open', kind }), at, POLICY),
      restart(1),
    );
  // Under today's rule both count.
  const current = await read({
    ...issue,
    details: { ...issue.details, rule: BASIS_RULE_VERSION, restarts: 2 },
  });
  assert.deepEqual(current!.sessions, [BITI_SESSION]);
  assert.deepEqual(decideStoredBasis([off()], current, at, POLICY), {
    action: 'report',
    kind: STORED_BASIS_UNREPAIRED,
  });
});

test("a rebase restarts every history walk of the symbol and returns the database's time for the daily one", async () => {
  const statements: { text: string; values: unknown[] }[] = [];
  const db = (rows: { venue: string; interval: string; requested_at: string }[]) => ({
    query: async (text: string, values: unknown[] = []) => {
      statements.push({ text, values });
      return { rows, rowCount: rows.length };
    },
  });
  // pg returns a bigint as text unless a parser is set.
  const requested_at = String(NOW);
  assert.deepEqual(
    await requestHistoryRebase(
      db([
        { venue: 'stocks', interval: '1d', requested_at },
        { venue: 'stocks', interval: '1w', requested_at },
        { venue: 'stocks_extended', interval: '5m', requested_at },
      ]) as never,
      'BITI',
    ),
    { restarted: 3, requestedAt: NOW },
  );
  const { text, values } = statements[0]!;
  assert.deepEqual(values, ['BITI', 2 * DAY]);
  assert.match(text, /job\.mode = 'history'/);
  assert.match(text, /job\.venue in \('stocks', 'stocks_extended'\)/);
  // Only a walk no worker holds, and priority only for the three short walks.
  assert.match(text, /job\.locked_until is null or job\.locked_until <= now\(\)/);
  assert.match(text, /when job\.interval in \('1d', '1w', '1M'\)/);
  // The weekly and monthly walks follow the days the daily one rewrites.
  assert.match(text, /when job\.interval in \('1w', '1M'\) then interval '1 hour'/);
  // A worker held the daily walk; an extended-hours 1d job is not the daily walk.
  assert.deepEqual(
    await requestHistoryRebase(
      db([
        { venue: 'stocks', interval: '1w', requested_at },
        { venue: 'stocks_extended', interval: '1d', requested_at },
      ]) as never,
      'BITI',
    ),
    { restarted: 2, requestedAt: null },
  );
});

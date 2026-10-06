import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

import type pg from 'pg';

import {
  BREADTH_UNIVERSES,
  addBreadthSessionCounts,
  breadthStoredAlgorithm,
  isBreadthUniverseId,
  selectBreadthSessionCounts,
  type BreadthPeriodSession,
  type BreadthUniverseId,
} from './breadth.ts';
import { logHeldClientErrors, type Db, type DbQueryExecutor } from './db.ts';

/**
 * The market-breadth worker keeps `market_breadth_sessions` equal to the breadth kernel over each
 * stored universe's list and the current daily candles.
 *
 * One worker at a time holds the `breadth` lease. Each tick it:
 * 1. takes the stocks/1d change marks the candle trigger leaves in `market_series_revisions` and
 *    routes each one to the universes whose built or pending list holds the symbol;
 * 2. runs a tail pass on each built universe with a routed change. The kernel from the earliest
 *    change, but no further back than the tail horizon, replaces that time range;
 * 3. runs at most one full build: a first build, a kernel change, a settled list change or, in the
 *    night window, a night-only list change, a change older than the horizon or a weekly refresh.
 *
 * Every write transaction renews the lease first and keeps the lease row locked until it commits,
 * so a worker that has lost the lease cannot write.
 */

/** A full build reads every stored row. -(2^63) itself does not survive a JS number. */
export const BREADTH_FULL_BUILD_FROM = Number.MIN_SAFE_INTEGER;
/** How long a universe waits after a failed tail pass or build. */
export const BREADTH_FAILURE_BACKOFF_MS = 5 * 60_000;
/**
 * The lease must outlast one chunk read (60 s statement timeout) plus its pacing pause, which is
 * as long as the read, or a slow build could never renew in time.
 */
const MIN_LEASE_MS = 150_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const LEASE_NAME = 'breadth';
const BREADTH_UNIVERSE_IDS = Object.keys(BREADTH_UNIVERSES) as BreadthUniverseId[];

/** A `market_breadth_universes` row as the worker schedules from it. Times are epoch ms. */
export interface StoredBreadthUniverse {
  universe: BreadthUniverseId;
  symbols: string[];
  symbolsHash: string;
  memberCount: number;
  pendingSymbols: string[] | null;
  pendingHash: string | null;
  pendingSince: number | null;
  algorithm: string | null;
  rebuiltAt: number | null;
  changedFrom: number | null;
  claimedFrom: number | null;
  tailWrittenAt: number | null;
  historyChanges: number;
  historyChangesBuilt: number;
}

/** The earliest candle time changed in one stocks/1d series since the worker last took it. */
export interface BreadthMark {
  symbol: string;
  changedFrom: number;
}

/** A tail pass's claim: the change to apply and the built list it applies to. */
export interface BreadthTailClaim {
  claimedFrom: number;
  symbols: string[];
  symbolsHash: string;
}

export interface BreadthSessionsWrite {
  universe: BreadthUniverseId;
  /** Stored sessions at or after this time are replaced by `sessions`. */
  fromTime: number;
  sessions: BreadthPeriodSession[];
}

export interface BreadthBuildWrite extends BreadthSessionsWrite {
  /** The list the sessions were built from; it becomes the universe's built list. */
  symbols: string[];
  symbolsHash: string;
  algorithm: string;
  startedAt: number;
  /** `history_changes` as read before the build's first candle read. */
  historyChangesRead: number;
}

export interface BreadthTailWrite extends BreadthSessionsWrite {
  /** The built list the pass read; the write is dropped when a build has replaced it since. */
  symbolsHash: string;
  /** The claimed change is older than the horizon, so older sessions wait for a night build. */
  historyChange: boolean;
  writtenAt: number;
}

export class BreadthLeaseLostError extends Error {
  constructor() {
    super('The breadth worker lease expired or is held by another worker.');
    this.name = 'BreadthLeaseLostError';
  }
}

export interface BreadthWorkerDependencies {
  /** Takes the lease, or extends it for its owner; false while another worker holds it. */
  acquireLease(owner: string, leaseMs: number): Promise<boolean>;
  /** Extends a lease the owner still holds; false once it has lost it. */
  renewLease(owner: string, leaseMs: number): Promise<boolean>;
  /** The stored rows of the allowlisted universes. */
  loadUniverses(): Promise<StoredBreadthUniverse[]>;
  /**
   * In one fenced transaction: takes every mark no candle writer holds, moves the earliest time
   * `route` gives each universe into its `changed_from`, and clears the taken marks.
   *
   * @returns What was routed.
   * @throws BreadthLeaseLostError when the lease is lost; nothing is taken.
   */
  takeMarks(
    owner: string,
    leaseMs: number,
    route: (marks: readonly BreadthMark[]) => Map<BreadthUniverseId, number>,
  ): Promise<Map<BreadthUniverseId, number>>;
  /**
   * Moves a built universe's `changed_from` into `claimed_from`.
   *
   * @returns null when the universe has no change to apply.
   */
  claimTail(
    owner: string,
    leaseMs: number,
    universe: BreadthUniverseId,
  ): Promise<BreadthTailClaim | null>;
  /** The kernel's counts for one chunk of members, read under the chunk's memory and time limits. */
  readSessionCounts(
    symbols: readonly string[],
    fromTime: number,
    minPriorRows: number,
  ): Promise<BreadthPeriodSession[]>;
  /** @returns false when a build has replaced the list the pass read; nothing is written then. */
  commitTail(owner: string, leaseMs: number, write: BreadthTailWrite): Promise<boolean>;
  /** @returns false when the universe row was deleted during the build. */
  commitBuild(owner: string, leaseMs: number, write: BreadthBuildWrite): Promise<boolean>;
  now(): number;
  /** Rejects when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface BreadthWorkerOptions {
  workerId?: string;
  pollMs?: number;
  /** The least time between two tail passes of one universe. */
  tailIntervalMs?: number;
  /** A tail pass reaches back at most this far; older changes wait for a night build. */
  tailHorizonMs?: number;
  leaseMs?: number;
  buildChunkMembers?: number;
  tailChunkMembers?: number;
  /** How long a pushed list must stay unchanged before a build adopts it. */
  membershipSettleMs?: number;
  nightStartHourUtc?: number;
  nightEndHourUtc?: number;
  /** A night build refreshes a universe whose last build is at least this old. */
  maxBuildAgeMs?: number;
  dependencies?: Partial<BreadthWorkerDependencies>;
}

/** Why a universe is due a full build, in priority order. */
const BUILD_PRIORITY = { first: 0, algorithm: 1, membership: 2, night: 3 } as const;
type BreadthBuildReason = keyof typeof BUILD_PRIORITY;

/**
 * Runs `work` in one transaction on its own pool client, the way db.ts runs its multi-statement
 * writes. A client whose rollback fails is discarded rather than returned to the pool.
 */
export const runBreadthTransaction = async <T>(
  db: Pick<Db, 'connect'>,
  work: (client: pg.PoolClient) => Promise<T>,
  beginStatement = 'begin',
): Promise<T> => {
  const client = await db.connect();
  const stopLoggingClientErrors = logHeldClientErrors(client);
  let discardClient = false;
  try {
    await client.query(beginStatement);
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      discardClient = true;
    }
    throw error;
  } finally {
    stopLoggingClientErrors();
    client.release(discardClient);
  }
};

/**
 * Limits for one kernel read inside a transaction: enough sort memory that a chunk of members
 * with history back to the 1970s does not spill to disk, and a bound on a stuck read.
 */
export const applyBreadthReadLimits = async (client: DbQueryExecutor): Promise<void> => {
  await client.query(`set local work_mem = '64MB'; set local statement_timeout = '60s'`);
};

const acquireBreadthLease = async (
  db: DbQueryExecutor,
  owner: string,
  leaseMs: number,
): Promise<boolean> => {
  const result = await db.query(
    `insert into public.market_breadth_leases as lease (name, owner, locked_until)
     values ($1, $2, now() + $3::double precision * interval '1 millisecond')
     on conflict (name) do update
       set owner = excluded.owner, locked_until = excluded.locked_until
     where lease.owner = excluded.owner or lease.locked_until <= now()
     returning 1`,
    [LEASE_NAME, owner, leaseMs],
  );
  return (result.rowCount ?? 0) > 0;
};

const renewBreadthLease = async (
  db: DbQueryExecutor,
  owner: string,
  leaseMs: number,
): Promise<boolean> => {
  const result = await db.query(
    `update public.market_breadth_leases
        set locked_until = now() + $3::double precision * interval '1 millisecond'
      where name = $1 and owner = $2 and locked_until > now()
      returning 1`,
    [LEASE_NAME, owner, leaseMs],
  );
  return (result.rowCount ?? 0) > 0;
};

/**
 * A write transaction that first renews the lease. The renewal keeps the lease row locked until
 * commit, so no other worker can take the lease while this transaction writes.
 */
const runFencedTransaction = <T>(
  db: Db,
  owner: string,
  leaseMs: number,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> =>
  runBreadthTransaction(db, async (client) => {
    if (!(await renewBreadthLease(client, owner, leaseMs))) throw new BreadthLeaseLostError();
    return work(client);
  });

const toEpochMs = (value: Date | null): number | null => value?.getTime() ?? null;
const toNullableNumber = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

/** The stored rows of `universes`. int8 columns are converted here, whatever the type parser. */
export const loadBreadthUniverses = async (
  db: DbQueryExecutor,
  universes: readonly BreadthUniverseId[],
): Promise<StoredBreadthUniverse[]> => {
  const result = await db.query(
    `select universe, symbols, symbols_hash, member_count, pending_symbols, pending_hash,
            pending_since, algorithm, rebuilt_at, changed_from, claimed_from, tail_written_at,
            history_changes, history_changes_built
       from public.market_breadth_universes
      where universe = any($1::text[])
      order by universe`,
    [universes],
  );
  return (
    result.rows as Array<{
      universe: string;
      symbols: string[];
      symbols_hash: string;
      member_count: number;
      pending_symbols: string[] | null;
      pending_hash: string | null;
      pending_since: Date | null;
      algorithm: string | null;
      rebuilt_at: Date | null;
      changed_from: number | string | null;
      claimed_from: number | string | null;
      tail_written_at: Date | null;
      history_changes: number | string;
      history_changes_built: number | string;
    }>
  ).flatMap((row) =>
    isBreadthUniverseId(row.universe)
      ? [
          {
            universe: row.universe,
            symbols: row.symbols,
            symbolsHash: row.symbols_hash,
            memberCount: row.member_count,
            pendingSymbols: row.pending_symbols,
            pendingHash: row.pending_hash,
            pendingSince: toEpochMs(row.pending_since),
            algorithm: row.algorithm,
            rebuiltAt: toEpochMs(row.rebuilt_at),
            changedFrom: toNullableNumber(row.changed_from),
            claimedFrom: toNullableNumber(row.claimed_from),
            tailWrittenAt: toEpochMs(row.tail_written_at),
            historyChanges: Number(row.history_changes),
            historyChangesBuilt: Number(row.history_changes_built),
          },
        ]
      : [],
  );
};

/**
 * The earliest marked time per universe, over the marks whose symbol is in the universe's built
 * or pending list. A pending list is included so a change made while a build adopts it is still
 * applied to the new list afterwards.
 */
export const routeBreadthMarks = (
  marks: readonly BreadthMark[],
  universes: readonly Pick<StoredBreadthUniverse, 'universe' | 'symbols' | 'pendingSymbols'>[],
): Map<BreadthUniverseId, number> => {
  const routed = new Map<BreadthUniverseId, number>();
  for (const universe of universes) {
    const members = new Set([...universe.symbols, ...(universe.pendingSymbols ?? [])]);
    for (const mark of marks) {
      if (!members.has(mark.symbol)) continue;
      routed.set(
        universe.universe,
        Math.min(routed.get(universe.universe) ?? mark.changedFrom, mark.changedFrom),
      );
    }
  }
  return routed;
};

/**
 * Takes the marks with `skip locked`, so the worker never waits on a candle writer and cannot
 * deadlock one: a series being written is taken on a later tick, after its writer commits. Marks
 * for symbols in no universe are cleared too.
 */
const takeBreadthMarks = async (
  client: DbQueryExecutor,
  route: (marks: readonly BreadthMark[]) => Map<BreadthUniverseId, number>,
): Promise<Map<BreadthUniverseId, number>> => {
  const taken = await client.query(
    `select symbol, changed_from
       from public.market_series_revisions
      where venue = 'stocks' and interval = '1d' and changed_from is not null
        for update skip locked`,
  );
  const marks = (taken.rows as Array<{ symbol: string; changed_from: number | string }>).map(
    (row) => ({ symbol: row.symbol, changedFrom: Number(row.changed_from) }),
  );
  if (marks.length === 0) return new Map();
  const routed = route(marks);
  if (routed.size > 0) {
    await client.query(
      `update public.market_breadth_universes as universe
          set changed_from = least(universe.changed_from, routed.from_time)
         from unnest($1::text[], $2::int8[]) as routed(universe, from_time)
        where universe.universe = routed.universe`,
      [[...routed.keys()], [...routed.values()]],
    );
  }
  await client.query(
    `update public.market_series_revisions
        set changed_from = null
      where venue = 'stocks' and interval = '1d' and symbol = any($1::text[])`,
    [marks.map((mark) => mark.symbol)],
  );
  return routed;
};

const claimBreadthTail = async (
  client: DbQueryExecutor,
  universe: BreadthUniverseId,
): Promise<BreadthTailClaim | null> => {
  const result = await client.query(
    `update public.market_breadth_universes
        set claimed_from = least(claimed_from, changed_from), changed_from = null
      where universe = $1 and rebuilt_at is not null
        and (changed_from is not null or claimed_from is not null)
      returning claimed_from, symbols, symbols_hash`,
    [universe],
  );
  const row = result.rows[0] as
    | { claimed_from: number | string; symbols: string[]; symbols_hash: string }
    | undefined;
  return row
    ? { claimedFrom: Number(row.claimed_from), symbols: row.symbols, symbolsHash: row.symbols_hash }
    : null;
};

/**
 * Replaces a universe's stored sessions at or after `fromTime` with `sessions`: keys missing
 * from the new result are deleted, and unchanged rows are not rewritten.
 */
const replaceBreadthSessions = async (
  client: DbQueryExecutor,
  write: BreadthSessionsWrite,
): Promise<void> => {
  const { sessions } = write;
  await client.query(
    `with fresh as (
       select *
         from unnest($3::int2[], $4::int8[], $5::int4[], $6::int4[], $7::int4[], $8::int4[],
                     $9::int4[])
           as fresh(period, time, counted, above_open, above_high, above_low, above_close)
     ), removed as (
       delete from public.market_breadth_sessions as stored
        where stored.universe = $1 and stored.time >= $2::bigint
          and not exists (
            select 1 from fresh where fresh.period = stored.period and fresh.time = stored.time
          )
     )
     insert into public.market_breadth_sessions as stored
       (universe, period, time, counted, above_open, above_high, above_low, above_close)
     select $1, fresh.period, fresh.time, fresh.counted, fresh.above_open, fresh.above_high,
            fresh.above_low, fresh.above_close
       from fresh
     on conflict (universe, period, time) do update
       set counted = excluded.counted, above_open = excluded.above_open,
           above_high = excluded.above_high, above_low = excluded.above_low,
           above_close = excluded.above_close
     where (stored.counted, stored.above_open, stored.above_high, stored.above_low,
            stored.above_close)
           is distinct from (excluded.counted, excluded.above_open, excluded.above_high,
                             excluded.above_low, excluded.above_close)`,
    [
      write.universe,
      write.fromTime,
      sessions.map((session) => session.period),
      sessions.map((session) => session.time),
      sessions.map((session) => session.counted),
      sessions.map((session) => session.aboveOpen),
      sessions.map((session) => session.aboveHigh),
      sessions.map((session) => session.aboveLow),
      sessions.map((session) => session.aboveClose),
    ],
  );
};

/**
 * Writes a tail pass and releases its claim. Marks routed while the pass ran stay in
 * `changed_from` for the next pass.
 */
const writeBreadthTail = async (
  client: DbQueryExecutor,
  write: BreadthTailWrite,
): Promise<boolean> => {
  const updated = await client.query(
    `update public.market_breadth_universes
        set claimed_from = null, tail_written_at = $3,
            history_changes = history_changes + $4::int
      where universe = $1 and symbols_hash = $2
      returning 1`,
    [write.universe, write.symbolsHash, new Date(write.writtenAt), write.historyChange ? 1 : 0],
  );
  if ((updated.rowCount ?? 0) === 0) return false;
  await replaceBreadthSessions(client, write);
  return true;
};

/**
 * Writes a full build and adopts its list in the same transaction, so readers never see counts
 * from one list with the member count of another. A pending list pushed during the build stays
 * pending. `changed_from` and `claimed_from` are left alone: a change routed during the build is
 * applied to the new list by the next tail pass.
 */
const writeBreadthBuild = async (
  client: DbQueryExecutor,
  write: BreadthBuildWrite,
): Promise<boolean> => {
  const updated = await client.query(
    `update public.market_breadth_universes
        set symbols = $2, symbols_hash = $3, member_count = $4,
            pending_symbols = case when pending_hash = $3 then null else pending_symbols end,
            pending_count = case when pending_hash = $3 then null else pending_count end,
            pending_since = case when pending_hash = $3 then null else pending_since end,
            pending_hash = case when pending_hash = $3 then null else pending_hash end,
            algorithm = $5, rebuilt_at = $6,
            history_changes_built = greatest(history_changes_built, $7::bigint)
      where universe = $1
      returning 1`,
    [
      write.universe,
      write.symbols,
      write.symbolsHash,
      write.symbols.length,
      write.algorithm,
      new Date(write.startedAt),
      write.historyChangesRead,
    ],
  );
  if ((updated.rowCount ?? 0) === 0) return false;
  await replaceBreadthSessions(client, write);
  return true;
};

/**
 * When the night window that holds `now` opened, or null outside it. Hours are UTC and the end
 * hour is exclusive; a window may wrap past midnight (22 to 6), and equal hours never open.
 */
export const breadthNightWindowStart = (
  now: number,
  startHourUtc: number,
  endHourUtc: number,
): number | null => {
  const hour = new Date(now).getUTCHours();
  const hoursSinceStart = (hour - startHourUtc + 24) % 24;
  if (hoursSinceStart >= (endHourUtc - startHourUtc + 24) % 24) return null;
  return Math.floor(now / HOUR_MS) * HOUR_MS - hoursSinceStart * HOUR_MS;
};

export class BreadthWorker {
  private readonly dependencies: BreadthWorkerDependencies;
  private readonly workerId: string;
  private readonly pollMs: number;
  private readonly tailIntervalMs: number;
  private readonly tailHorizonMs: number;
  private readonly leaseMs: number;
  private readonly buildChunkMembers: number;
  private readonly tailChunkMembers: number;
  private readonly membershipSettleMs: number;
  private readonly nightStartHourUtc: number;
  private readonly nightEndHourUtc: number;
  private readonly maxBuildAgeMs: number;
  /** Universes whose last pass or build failed, and when they may run again. */
  private readonly backedOffUntil = new Map<BreadthUniverseId, number>();
  private controller: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(db: Db, options: BreadthWorkerOptions = {}) {
    this.workerId = options.workerId ?? `${hostname()}:${process.pid}:${randomUUID()}`;
    this.pollMs = Math.max(1_000, options.pollMs ?? 30_000);
    this.tailIntervalMs = Math.max(0, options.tailIntervalMs ?? 5 * 60_000);
    this.tailHorizonMs = Math.max(DAY_MS, options.tailHorizonMs ?? 45 * DAY_MS);
    this.leaseMs = Math.max(MIN_LEASE_MS, options.leaseMs ?? 3 * 60_000);
    // One chunk over the 60 s statement timeout discards the whole build. At 25 members a
    // Russell 2000 build lost 45 minutes to a single slow chunk; 10 leaves headroom.
    this.buildChunkMembers = Math.max(1, options.buildChunkMembers ?? 10);
    this.tailChunkMembers = Math.max(1, options.tailChunkMembers ?? 250);
    this.membershipSettleMs = Math.max(0, options.membershipSettleMs ?? 15 * 60_000);
    this.nightStartHourUtc = options.nightStartHourUtc ?? 2;
    this.nightEndHourUtc = options.nightEndHourUtc ?? 12;
    for (const hour of [this.nightStartHourUtc, this.nightEndHourUtc]) {
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
        throw new RangeError('The night window hours must be integers from 0 to 23.');
      }
    }
    this.maxBuildAgeMs = Math.max(DAY_MS, options.maxBuildAgeMs ?? 7 * DAY_MS);
    const defaults: BreadthWorkerDependencies = {
      acquireLease: (owner, leaseMs) => acquireBreadthLease(db, owner, leaseMs),
      renewLease: (owner, leaseMs) => renewBreadthLease(db, owner, leaseMs),
      loadUniverses: () => loadBreadthUniverses(db, BREADTH_UNIVERSE_IDS),
      takeMarks: (owner, leaseMs, route) =>
        runFencedTransaction(db, owner, leaseMs, (client) => takeBreadthMarks(client, route)),
      claimTail: (owner, leaseMs, universe) =>
        runFencedTransaction(db, owner, leaseMs, (client) => claimBreadthTail(client, universe)),
      readSessionCounts: (symbols, fromTime, minPriorRows) =>
        runBreadthTransaction(db, async (client) => {
          await applyBreadthReadLimits(client);
          return selectBreadthSessionCounts(client, symbols, fromTime, minPriorRows);
        }),
      commitTail: (owner, leaseMs, write) =>
        runFencedTransaction(db, owner, leaseMs, (client) => writeBreadthTail(client, write)),
      commitBuild: (owner, leaseMs, write) =>
        runFencedTransaction(db, owner, leaseMs, (client) => writeBreadthBuild(client, write)),
      now: () => Date.now(),
      sleep: (ms, signal) => delay(ms, undefined, { signal }),
    };
    this.dependencies = { ...defaults, ...options.dependencies };
  }

  start(): void {
    if (this.loopPromise) return;
    this.controller = new AbortController();
    this.loopPromise = this.loop(this.controller.signal).finally(() => {
      this.controller = null;
      this.loopPromise = null;
    });
  }

  async stop(): Promise<void> {
    this.controller?.abort();
    await this.loopPromise;
  }

  /**
   * One tick: take the marks, run the due tail passes smallest universe first, then at most one
   * full build. `signal` stops the tick between chunks without writing.
   */
  async runOnce(signal: AbortSignal = new AbortController().signal): Promise<void> {
    const { dependencies } = this;
    if (!(await dependencies.acquireLease(this.workerId, this.leaseMs))) return;
    try {
      const universes = await dependencies.loadUniverses();
      const routed = await dependencies.takeMarks(this.workerId, this.leaseMs, (marks) =>
        routeBreadthMarks(marks, universes),
      );
      for (const universe of universes) {
        const changedFrom = routed.get(universe.universe);
        if (changedFrom === undefined) continue;
        universe.changedFrom = Math.min(universe.changedFrom ?? changedFrom, changedFrom);
      }

      const now = dependencies.now();
      const tailPasses = universes
        .filter(
          (universe) =>
            universe.rebuiltAt !== null &&
            (universe.changedFrom !== null || universe.claimedFrom !== null) &&
            (universe.tailWrittenAt === null ||
              now - universe.tailWrittenAt >= this.tailIntervalMs) &&
            !this.isBackedOff(universe.universe, now),
        )
        .sort((left, right) => left.memberCount - right.memberCount);
      for (const universe of tailPasses) {
        signal.throwIfAborted();
        await this.runTailPass(universe, signal);
      }

      signal.throwIfAborted();
      const build = this.selectBuild(universes, dependencies.now());
      if (build) await this.runBuild(build.universe, build.reason, signal);
    } catch (error) {
      if (!(error instanceof BreadthLeaseLostError)) throw error;
      console.warn('[market-data] breadth worker lost its lease; the tick was abandoned.');
    }
  }

  private async loop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.runOnce(signal);
      } catch (error) {
        if (signal.aborted) return;
        console.error('[market-data] breadth worker iteration failed:', error);
      }
      await this.dependencies.sleep(this.pollMs, signal).catch(() => {});
    }
  }

  private isBackedOff(universe: BreadthUniverseId, now: number): boolean {
    return (this.backedOffUntil.get(universe) ?? 0) > now;
  }

  /**
   * The due build with the highest priority, smallest universe first within a priority. Night
   * work runs at most once per universe per night: not for a universe rebuilt since the window
   * opened.
   */
  private selectBuild(
    universes: readonly StoredBreadthUniverse[],
    now: number,
  ): { universe: StoredBreadthUniverse; reason: BreadthBuildReason } | null {
    const nightStart = breadthNightWindowStart(now, this.nightStartHourUtc, this.nightEndHourUtc);
    let selected: { universe: StoredBreadthUniverse; reason: BreadthBuildReason } | null = null;
    for (const universe of universes) {
      if (this.isBackedOff(universe.universe, now)) continue;
      const reason = this.findBuildReason(universe, now, nightStart);
      if (reason === null) continue;
      if (
        !selected ||
        BUILD_PRIORITY[reason] < BUILD_PRIORITY[selected.reason] ||
        (reason === selected.reason && universe.memberCount < selected.universe.memberCount)
      ) {
        selected = { universe, reason };
      }
    }
    return selected;
  }

  private findBuildReason(
    universe: StoredBreadthUniverse,
    now: number,
    nightStart: number | null,
  ): BreadthBuildReason | null {
    if (universe.rebuiltAt === null) return 'first';
    if (universe.algorithm !== breadthStoredAlgorithm(universe.universe)) return 'algorithm';
    const { rebuildWindow } = BREADTH_UNIVERSES[universe.universe];
    const pendingSettled = this.isPendingSettled(universe, now);
    if (pendingSettled && rebuildWindow === 'any') return 'membership';
    if (nightStart === null || universe.rebuiltAt >= nightStart) return null;
    if (
      pendingSettled ||
      universe.historyChanges > universe.historyChangesBuilt ||
      now - universe.rebuiltAt >= this.maxBuildAgeMs
    ) {
      return 'night';
    }
    return null;
  }

  private isPendingSettled(universe: StoredBreadthUniverse, now: number): boolean {
    return universe.pendingSince !== null && now - universe.pendingSince >= this.membershipSettleMs;
  }

  /**
   * The list a build reads and commits. A first build takes the newest list. Any other build
   * adopts the pending list only when that list could schedule a build of its own: settled and,
   * for a night universe, in the night window. An unsettled list may come from an app pod with a
   * stale cache, and adopting it would force a second rebuild once the current list settles.
   */
  private selectBuildList(
    universe: StoredBreadthUniverse,
    reason: BreadthBuildReason,
    now: number,
  ): { symbols: string[]; symbolsHash: string } {
    const built = { symbols: universe.symbols, symbolsHash: universe.symbolsHash };
    const { pendingSymbols, pendingHash } = universe;
    if (pendingSymbols === null || pendingHash === null) return built;
    const pending = { symbols: pendingSymbols, symbolsHash: pendingHash };
    if (reason === 'first') return pending;
    if (!this.isPendingSettled(universe, now)) return built;
    const adoptsAtThisHour =
      BREADTH_UNIVERSES[universe.universe].rebuildWindow === 'any' ||
      breadthNightWindowStart(now, this.nightStartHourUtc, this.nightEndHourUtc) !== null;
    return adoptsAtThisHour ? pending : built;
  }

  /**
   * Sums the kernel over `symbols` chunk by chunk. Between chunks it renews the lease and, when
   * `paced`, rests as long as the chunk took, so a build uses the database at most half the time.
   */
  private async sumSessionCounts(
    symbols: readonly string[],
    fromTime: number,
    minPriorRows: number,
    chunkMembers: number,
    paced: boolean,
    signal: AbortSignal,
  ): Promise<BreadthPeriodSession[]> {
    const { dependencies } = this;
    const totals = new Map<string, BreadthPeriodSession>();
    for (let start = 0; start < symbols.length; start += chunkMembers) {
      const chunkStartedAt = dependencies.now();
      addBreadthSessionCounts(
        totals,
        await dependencies.readSessionCounts(
          symbols.slice(start, start + chunkMembers),
          fromTime,
          minPriorRows,
        ),
      );
      if (start + chunkMembers >= symbols.length) break;
      if (!(await dependencies.renewLease(this.workerId, this.leaseMs))) {
        throw new BreadthLeaseLostError();
      }
      signal.throwIfAborted();
      if (paced) await dependencies.sleep(Math.max(0, dependencies.now() - chunkStartedAt), signal);
    }
    return [...totals.values()];
  }

  /**
   * Recomputes a built universe from its earliest routed change. A change older than the tail
   * horizon is applied from the horizon on and counted in `history_changes`, which schedules a
   * night build for the rest.
   */
  private async runTailPass(universe: StoredBreadthUniverse, signal: AbortSignal): Promise<void> {
    const { dependencies } = this;
    const startedAt = dependencies.now();
    let fromTime: number | null = null;
    let members = universe.memberCount;
    try {
      const claim = await dependencies.claimTail(this.workerId, this.leaseMs, universe.universe);
      universe.changedFrom = null;
      if (!claim) return;
      universe.claimedFrom = claim.claimedFrom;
      members = claim.symbols.length;
      const horizon = dependencies.now() - this.tailHorizonMs;
      const historyChange = claim.claimedFrom < horizon;
      fromTime = Math.max(claim.claimedFrom, horizon);
      const sessions = await this.sumSessionCounts(
        claim.symbols,
        fromTime,
        BREADTH_UNIVERSES[universe.universe].minPriorRows,
        this.tailChunkMembers,
        false,
        signal,
      );
      signal.throwIfAborted();
      const writtenAt = dependencies.now();
      const committed = await dependencies.commitTail(this.workerId, this.leaseMs, {
        universe: universe.universe,
        fromTime,
        sessions,
        symbolsHash: claim.symbolsHash,
        historyChange,
        writtenAt,
      });
      if (!committed) return;
      universe.claimedFrom = null;
      universe.tailWrittenAt = writtenAt;
      if (historyChange) universe.historyChanges += 1;
    } catch (error) {
      this.recordPassFailure(error, signal, {
        universe: universe.universe,
        mode: 'tail pass',
        fromTime,
        members,
        startedAt,
      });
    }
  }

  /**
   * Rebuilds every stored session of a universe from its built list, or from the pending one when
   * the build adopts it. Nothing is written until the last chunk is read, so a failed or stopped
   * build leaves the last good rows serving. A pending list the build does not adopt stays
   * pending.
   */
  private async runBuild(
    universe: StoredBreadthUniverse,
    reason: BreadthBuildReason,
    signal: AbortSignal,
  ): Promise<void> {
    const { dependencies } = this;
    const startedAt = dependencies.now();
    const { symbols, symbolsHash } = this.selectBuildList(universe, reason, startedAt);
    try {
      const sessions = await this.sumSessionCounts(
        symbols,
        BREADTH_FULL_BUILD_FROM,
        BREADTH_UNIVERSES[universe.universe].minPriorRows,
        this.buildChunkMembers,
        true,
        signal,
      );
      signal.throwIfAborted();
      const committed = await dependencies.commitBuild(this.workerId, this.leaseMs, {
        universe: universe.universe,
        fromTime: BREADTH_FULL_BUILD_FROM,
        sessions,
        symbols,
        symbolsHash,
        algorithm: breadthStoredAlgorithm(universe.universe),
        startedAt,
        historyChangesRead: universe.historyChanges,
      });
      if (!committed) return;
      const seconds = ((dependencies.now() - startedAt) / 1_000).toFixed(1);
      console.log(
        `[market-data] breadth ${universe.universe}: ${reason} build of ${symbols.length} ` +
          `members wrote ${sessions.length} period sessions in ${seconds} s.`,
      );
    } catch (error) {
      this.recordPassFailure(error, signal, {
        universe: universe.universe,
        mode: `${reason} build`,
        fromTime: BREADTH_FULL_BUILD_FROM,
        members: symbols.length,
        startedAt,
      });
    }
  }

  /**
   * Backs a failed universe off and logs the failure. A stop or a lost lease is not the
   * universe's failure, so it ends the tick instead.
   */
  private recordPassFailure(
    error: unknown,
    signal: AbortSignal,
    pass: {
      universe: BreadthUniverseId;
      mode: string;
      fromTime: number | null;
      members: number;
      startedAt: number;
    },
  ): void {
    if (error instanceof BreadthLeaseLostError || signal.aborted) throw error;
    const now = this.dependencies.now();
    this.backedOffUntil.set(pass.universe, now + BREADTH_FAILURE_BACKOFF_MS);
    const from =
      pass.fromTime === null
        ? 'none'
        : pass.fromTime === BREADTH_FULL_BUILD_FROM
          ? 'all'
          : new Date(pass.fromTime).toISOString();
    console.error(
      `[market-data] breadth ${pass.mode} failed: universe=${pass.universe} from=${from} ` +
        `members=${pass.members} duration=${now - pass.startedAt}ms`,
      error,
    );
  }
}

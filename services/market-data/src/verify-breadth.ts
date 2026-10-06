/**
 * Recompute stored market breadth with the kernel and diff it against `market_breadth_sessions`.
 *
 * For each built universe it reads, in one repeatable-read snapshot, the stored sessions from the
 * `--sessions`-th newest one on, the built list and the changes the worker has not applied yet,
 * then reruns the kernel over the same list and range. Because the candles, the marks and the
 * stored rows come from one snapshot, a difference is either a worker bug or a change still on its
 * way. A difference at or after an unapplied change (the universe's `changed_from` or
 * `claimed_from`, or a member's untaken mark) is reported as pending, not as a mismatch. So is
 * every difference while a night rebuild or a kernel rebuild is due, since those record no time.
 *
 * Usage: npm --prefix services/market-data run verify-breadth -- [--universe=<id|all>] [--sessions=N]
 * Exits 1 on any mismatch.
 */
import { fileURLToPath } from 'node:url';

import {
  BREADTH_UNIVERSES,
  addBreadthSessionCounts,
  breadthStoredAlgorithm,
  isBreadthUniverseId,
  selectBreadthSessionCounts,
  type BreadthPeriod,
  type BreadthPeriodSession,
  type BreadthUniverseId,
} from './breadth.ts';
import {
  BREADTH_FULL_BUILD_FROM,
  applyBreadthReadLimits,
  loadBreadthUniverses,
  runBreadthTransaction,
  type StoredBreadthUniverse,
} from './breadth-worker.ts';
import { config } from './config.ts';
import { createDb, logIdleClientErrors, type Db, type DbQueryExecutor } from './db.ts';

const DEFAULT_SESSIONS = 300;
/** The worker's build chunk: bounded sort memory however far back the range starts. */
const CHUNK_MEMBERS = 25;
/** Mismatches printed per universe; the count covers all of them. */
const MAX_PRINTED_MISMATCHES = 20;

export interface BreadthVerifyOptions {
  universes: BreadthUniverseId[];
  /** Stored sessions to recompute, counted back from the newest. */
  sessions: number;
}

export const parseVerifyBreadthArgs = (argv: readonly string[]): BreadthVerifyOptions => {
  const options = new Map<string, string>();
  for (const arg of argv) {
    const match = /^--(universe|sessions)=(.*)$/.exec(arg);
    if (!match) {
      throw new Error(
        `Unknown or malformed option: ${arg}. Expected --universe=<id|all> or --sessions=N.`,
      );
    }
    if (options.has(match[1])) throw new Error(`Duplicate option: --${match[1]}.`);
    options.set(match[1], match[2]);
  }

  const universe = options.get('universe') ?? 'all';
  if (universe !== 'all' && !isBreadthUniverseId(universe)) {
    throw new Error(
      `--universe must be "all" or one of ${Object.keys(BREADTH_UNIVERSES).join(', ')}.`,
    );
  }
  const sessions = Number(options.get('sessions') ?? DEFAULT_SESSIONS);
  if (!Number.isSafeInteger(sessions) || sessions < 1) {
    throw new Error('--sessions must be an integer >= 1.');
  }
  return {
    universes:
      universe === 'all' ? (Object.keys(BREADTH_UNIVERSES) as BreadthUniverseId[]) : [universe],
    sessions,
  };
};

export interface BreadthSessionDifference {
  period: BreadthPeriod;
  time: number;
  stored: BreadthPeriodSession | null;
  expected: BreadthPeriodSession | null;
}

export interface BreadthSessionComparison {
  /** Period sessions present in the stored rows, the recomputed rows, or both. */
  compared: number;
  mismatches: BreadthSessionDifference[];
  /** Differences at or after `pendingFrom`, which the worker has yet to apply. */
  pending: BreadthSessionDifference[];
}

const sessionKey = (session: BreadthPeriodSession): string => `${session.period}:${session.time}`;

const sameCounts = (left: BreadthPeriodSession, right: BreadthPeriodSession): boolean =>
  left.counted === right.counted &&
  left.aboveOpen === right.aboveOpen &&
  left.aboveHigh === right.aboveHigh &&
  left.aboveLow === right.aboveLow &&
  left.aboveClose === right.aboveClose;

/** Differences come out by period, then time. */
export const compareBreadthSessions = (
  stored: readonly BreadthPeriodSession[],
  expected: readonly BreadthPeriodSession[],
  pendingFrom: number | null,
): BreadthSessionComparison => {
  const storedByKey = new Map(stored.map((session) => [sessionKey(session), session]));
  const expectedByKey = new Map(expected.map((session) => [sessionKey(session), session]));
  const differences: BreadthSessionDifference[] = [];
  const everyKey = new Map([...storedByKey, ...expectedByKey]);
  for (const [key, { period, time }] of everyKey) {
    const storedSession = storedByKey.get(key) ?? null;
    const expectedSession = expectedByKey.get(key) ?? null;
    if (storedSession && expectedSession && sameCounts(storedSession, expectedSession)) continue;
    differences.push({ period, time, stored: storedSession, expected: expectedSession });
  }
  differences.sort((left, right) => left.period - right.period || left.time - right.time);
  const isPending = (difference: BreadthSessionDifference): boolean =>
    pendingFrom !== null && difference.time >= pendingFrom;
  return {
    compared: everyKey.size,
    mismatches: differences.filter((difference) => !isPending(difference)),
    pending: differences.filter(isPending),
  };
};

export interface BreadthUniverseVerification {
  universe: BreadthUniverseId;
  memberCount: number;
  fromTime: number;
  /** The earliest time the worker has yet to apply, or null when it is caught up. */
  pendingFrom: number | null;
  comparison: BreadthSessionComparison;
}

/**
 * The earliest time stored rows may still lag the candles. A due night or kernel rebuild records
 * no time, so it holds every stored row pending.
 */
const findPendingFrom = async (
  client: DbQueryExecutor,
  universe: StoredBreadthUniverse,
): Promise<number | null> => {
  if (
    universe.historyChanges > universe.historyChangesBuilt ||
    universe.algorithm !== breadthStoredAlgorithm(universe.universe)
  ) {
    return BREADTH_FULL_BUILD_FROM;
  }
  const marks = await client.query(
    `select min(changed_from) as changed_from
       from public.market_series_revisions
      where venue = 'stocks' and interval = '1d' and changed_from is not null
        and symbol = any($1::text[])`,
    [universe.symbols],
  );
  const untaken = (marks.rows[0] as { changed_from: number | string | null }).changed_from;
  const times = [universe.changedFrom, universe.claimedFrom, untaken]
    .filter((time) => time !== null)
    .map(Number);
  return times.length === 0 ? null : Math.min(...times);
};

const selectStoredSessions = async (
  client: DbQueryExecutor,
  universe: BreadthUniverseId,
  fromTime: number,
): Promise<BreadthPeriodSession[]> => {
  const result = await client.query(
    `select period, time, counted, above_open, above_high, above_low, above_close
       from public.market_breadth_sessions
      where universe = $1 and time >= $2::bigint`,
    [universe, fromTime],
  );
  return (
    result.rows as Array<{
      period: number;
      time: number | string;
      counted: number;
      above_open: number;
      above_high: number;
      above_low: number;
      above_close: number;
    }>
  ).map((row) => ({
    period: row.period as BreadthPeriod,
    time: Number(row.time),
    counted: row.counted,
    aboveOpen: row.above_open,
    aboveHigh: row.above_high,
    aboveLow: row.above_low,
    aboveClose: row.above_close,
  }));
};

/** @returns null when the universe is not registered or has never been built. */
export const verifyBreadthUniverse = (
  db: Db,
  universe: BreadthUniverseId,
  sessions: number,
): Promise<BreadthUniverseVerification | null> =>
  runBreadthTransaction(
    db,
    async (client) => {
      await applyBreadthReadLimits(client);
      const [row] = await loadBreadthUniverses(client, [universe]);
      if (!row || row.rebuiltAt === null) return null;
      const newest = await client.query(
        `select distinct time
           from public.market_breadth_sessions
          where universe = $1
          order by time desc
         offset $2
          limit 1`,
        [universe, sessions - 1],
      );
      const oldest = newest.rows[0] as { time: number | string } | undefined;
      // A universe with fewer stored sessions is compared in full.
      const fromTime = oldest ? Number(oldest.time) : BREADTH_FULL_BUILD_FROM;
      const stored = await selectStoredSessions(client, universe, fromTime);
      const pendingFrom = await findPendingFrom(client, row);

      const totals = new Map<string, BreadthPeriodSession>();
      for (let start = 0; start < row.symbols.length; start += CHUNK_MEMBERS) {
        addBreadthSessionCounts(
          totals,
          await selectBreadthSessionCounts(
            client,
            row.symbols.slice(start, start + CHUNK_MEMBERS),
            fromTime,
            BREADTH_UNIVERSES[universe].minPriorRows,
          ),
        );
      }
      return {
        universe,
        memberCount: row.memberCount,
        fromTime,
        pendingFrom,
        comparison: compareBreadthSessions(stored, [...totals.values()], pendingFrom),
      };
    },
    'begin isolation level repeatable read read only',
  );

const formatTime = (time: number): string =>
  time === BREADTH_FULL_BUILD_FROM ? 'the first session' : new Date(time).toISOString();

const formatCounts = (session: BreadthPeriodSession | null): string =>
  session
    ? `${session.counted} counted, above open/high/low/close ` +
      `${session.aboveOpen}/${session.aboveHigh}/${session.aboveLow}/${session.aboveClose}`
    : 'absent';

export const formatBreadthVerification = (
  universe: BreadthUniverseId,
  verification: BreadthUniverseVerification | null,
): string[] => {
  if (!verification) return [`[verify-breadth] ${universe}: not built.`];
  const { comparison } = verification;
  const lines = [
    `[verify-breadth] ${universe}: ${verification.memberCount} members, ` +
      `${comparison.compared} period sessions from ${formatTime(verification.fromTime)} compared; ` +
      `${comparison.mismatches.length} mismatched, ${comparison.pending.length} pending` +
      (verification.pendingFrom === null
        ? '.'
        : ` (the worker has changes to apply from ${formatTime(verification.pendingFrom)}).`),
  ];
  for (const mismatch of comparison.mismatches.slice(0, MAX_PRINTED_MISMATCHES)) {
    lines.push(
      `[verify-breadth] ${universe} period ${mismatch.period} at ` +
        `${new Date(mismatch.time).toISOString()}: stored ${formatCounts(mismatch.stored)}; ` +
        `recomputed ${formatCounts(mismatch.expected)}.`,
    );
  }
  return lines;
};

const main = async (): Promise<void> => {
  const options = parseVerifyBreadthArgs(process.argv.slice(2));
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');

  const db = createDb(config.databaseUrl, 1);
  logIdleClientErrors(db);
  try {
    let mismatched = 0;
    for (const universe of options.universes) {
      const verification = await verifyBreadthUniverse(db, universe, options.sessions);
      for (const line of formatBreadthVerification(universe, verification)) console.log(line);
      mismatched += verification?.comparison.mismatches.length ?? 0;
    }
    if (mismatched > 0) process.exitCode = 1;
  } finally {
    await db.end();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error('[verify-breadth]', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

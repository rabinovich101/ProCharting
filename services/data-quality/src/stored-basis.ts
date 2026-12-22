import type { Db } from '../../market-data/src/db.ts';
import type { AuditOutcome, QualityIssue } from './types.ts';

/**
 * Stored-basis probe: whether a stock's stored daily history is still what the providers serve.
 *
 * A split, a spin-off adjustment or a ticker passing to another company restates the provider's
 * whole history. The live tail and the tail audit rewrite the last eight days, and the rest keeps
 * the old prices until a history walk reaches it. On 2026-12-21 the stored averages of 675 of
 * 25,521 stock series disagreed with Yahoo's series (SNDK 8x before its 2026-11-20 split, SUPN on
 * another company's bars), and each chart history page had added one new-basis bar among the old.
 *
 * The check is on state, not on events: a chart read rebases the tail before any audit sees it,
 * so nothing in a tail window shows the restatement. Instead a pass over every stock asks for a few
 * stored sessions older than the tail and compares closes (the aimed audit with `storedBasisOnly`,
 * which writes nothing when they differ). The price asked for is the one both providers agree on,
 * or the provider's whose prices show no false jump (market-data's upstream/sip-basis.ts).
 *
 * A mismatch restarts the symbol's history walks, so the ordinary audit rewrites the series. Where
 * neither provider's price is proven, nothing is rewritten and the series is reported as disputed.
 * A series still off after a walk stays an open issue for the owner: a walk cannot replace a stored
 * SIP row the new holder only has from Yahoo, nor delete a row no provider serves
 * (docs/architecture/market-data-lake.md, "Reused tickers").
 */

const DAY_MS = 86_400_000;

/** The live tail restates eight days; a probe looks only at sessions older than this. */
export const BASIS_PROBE_SETTLED_MS = 10 * DAY_MS;

/** How long a restarted daily, weekly or monthly walk keeps the history lane's priority. */
export const REBASE_PRIORITY_MS = 2 * DAY_MS;

/** Off sessions kept on the issue, and probed again until they match. */
const RECORDED_SESSION_LIMIT = 3;

/**
 * The rule the proven price comes from, kept on the issue. Raise it when the rule changes: a restart
 * under an older one may have written another price, and does not count against the next. Until
 * 2026-12-22 (no version) SIP's price was taken alone.
 */
export const BASIS_RULE_VERSION = 2;

/** Detected, and the history walks were restarted. */
export const STORED_BASIS_MISMATCH = 'stored_basis_mismatch';
/** Still off after a restart: the walk cannot converge the series. */
export const STORED_BASIS_UNREPAIRED = 'stored_basis_unrepaired';
/** The providers disagree and neither price is proven: the stored prices were left alone. */
export const STORED_BASIS_DISPUTED = 'stored_basis_disputed';

export type StoredBasisKind =
  | typeof STORED_BASIS_MISMATCH
  | typeof STORED_BASIS_UNREPAIRED
  | typeof STORED_BASIS_DISPUTED;

export const storedBasisIssueKey = (symbol: string): string => `stored-basis:stocks:${symbol}`;

export type BasisVerdict = 'same' | 'off' | 'disputed' | 'unserved' | 'unknown';

export interface BasisSample {
  /** The stored session's key, its 09:30 New York open. */
  time: number;
  verdict: BasisVerdict;
  storedClose?: number;
  providerClose?: number;
  /** Yahoo's close of a disputed session, whose `providerClose` is SIP's. */
  yahooClose?: number;
}

/**
 * Reads one aimed `storedBasisOnly` audit as a sample. `unserved` is a complete provider answer
 * with no candle for a session the lake stores; a failed or partial answer says nothing.
 */
export const readBasisSample = (time: number, outcome: AuditOutcome): BasisSample => {
  const { reason } = outcome.details;
  if (reason === 'off-stored-basis') {
    // A provider leg failed and another answered in its place (Yahoo for a rate-limited SIP): its
    // close can differ from the stored one for that reason alone.
    if (outcome.details.providerDegraded === true) return { time, verdict: 'unknown' };
    const evidence = (
      outcome.details.offBasis as
        | {
            time: number;
            storedClose: number;
            providerClose: number;
            unproven?: boolean;
            yahooClose?: number;
          }[]
        | undefined
    )?.find((row) => row.time === time);
    return {
      time,
      verdict: evidence?.unproven ? 'disputed' : 'off',
      ...(evidence
        ? { storedClose: evidence.storedClose, providerClose: evidence.providerClose }
        : {}),
      ...(evidence?.yahooClose === undefined ? {} : { yahooClose: evidence.yahooClose }),
    };
  }
  if (outcome.status === 'healthy' || outcome.status === 'repaired') {
    return { time, verdict: 'same' };
  }
  if (
    reason === 'no-provider-candles' &&
    outcome.details.providerDegraded === false &&
    outcome.details.incompleteCoverage === false
  ) {
    // With a basis verdict, SIP does serve the session, on a refused basis, and Yahoo does not.
    return { time, verdict: outcome.details.sipBasis === undefined ? 'unserved' : 'disputed' };
  }
  return { time, verdict: 'unknown' };
};

/** The series' issue row, open or resolved, and how far its restarted daily walk got. */
export interface StoredBasisState {
  status: 'open' | 'resolved';
  kind: string;
  /** The off sessions recorded on the issue. */
  sessions: number[];
  /**
   * When the walks were last restarted for this series under today's rule; null when never, or when
   * it was deferred.
   */
  rebaseRequestedAt: number | null;
  /** The daily history walk finished a cycle after that restart. */
  walkCycleCompleted: boolean;
}

export interface StoredBasisPolicy {
  /** A restarted walk that never finishes its cycle is given up on after this long. */
  graceMs: number;
  /** A series flagged again sooner than this after a restart is not restarted again. */
  repeatMs: number;
}

export type StoredBasisDecision =
  | { action: 'none' }
  | { action: 'resolve' }
  | { action: 'rebase' }
  | { action: 'report'; kind: StoredBasisKind };

/**
 * What to do with one probe's samples.
 *
 * At most one restart per series per `repeatMs`: the first sighting restarts the walks. While an
 * issue is open the probe asks its recorded sessions again. It closes when all of them match. A
 * session the provider still serves differently, or no longer serves, keeps it open: the restart
 * is still running (`stored_basis_mismatch`), or the walk finished its cycle or `graceMs` passed
 * (`stored_basis_unrepaired`), and then the series is never restarted again while the issue is
 * open. A closed issue can reopen on other sessions: the recorded ones matched while the walk
 * had older windows left, or a rewrite fixed one band of a ticker that changed hands. A provider
 * answer that cannot be read changes nothing.
 *
 * A probe that finds only disputed sessions restarts nothing, and an unrepaired series stays
 * reported as such. Once a provider's price is proven, a disputed series is walked, however recent
 * its last restart.
 */
export const decideStoredBasis = (
  samples: readonly BasisSample[],
  state: StoredBasisState | null,
  now: number,
  policy: StoredBasisPolicy,
): StoredBasisDecision => {
  const isOff = samples.some((sample) => sample.verdict === 'off');
  const requestedAt = state?.rebaseRequestedAt ?? null;
  if (!isOff && samples.some((sample) => sample.verdict === 'disputed')) {
    const isUnrepaired =
      state?.status === 'open' && state.kind === STORED_BASIS_UNREPAIRED && requestedAt !== null;
    return {
      action: 'report',
      kind: isUnrepaired ? STORED_BASIS_UNREPAIRED : STORED_BASIS_DISPUTED,
    };
  }
  if (state?.status !== 'open') {
    if (!isOff) return { action: 'none' };
    if (requestedAt === null || now - requestedAt >= policy.repeatMs) return { action: 'rebase' };
    // Off again soon after a restart that had closed the issue. A walk that finished its cycle
    // left these sessions off; one still under way reaches them without a second restart.
    return {
      action: 'report',
      kind: state?.walkCycleCompleted ? STORED_BASIS_UNREPAIRED : STORED_BASIS_MISMATCH,
    };
  }
  const verdictOf = (time: number): BasisVerdict =>
    samples.find((sample) => sample.time === time)?.verdict ?? 'unknown';
  const recorded = state.sessions.map(verdictOf);
  if (!isOff && recorded.length > 0 && recorded.every((verdict) => verdict === 'same')) {
    return { action: 'resolve' };
  }
  if (!isOff && !recorded.includes('unserved')) return { action: 'none' };
  if (requestedAt === null || state.kind === STORED_BASIS_DISPUTED) return { action: 'rebase' };
  if (state.kind === STORED_BASIS_UNREPAIRED) {
    return { action: 'report', kind: STORED_BASIS_UNREPAIRED };
  }
  return {
    action: 'report',
    kind:
      state.walkCycleCompleted || now - requestedAt >= policy.graceMs
        ? STORED_BASIS_UNREPAIRED
        : STORED_BASIS_MISMATCH,
  };
};

/** `constant` is one price factor (a split); `varying` is another instrument's prices. */
export const describeBasisRatios = (
  samples: readonly BasisSample[],
): { ratios: number[]; factor: 'constant' | 'varying' | 'unknown' } => {
  const ratios = samples.flatMap((sample) =>
    (sample.verdict === 'off' || sample.verdict === 'disputed') &&
    sample.storedClose &&
    sample.providerClose
      ? [Number((sample.providerClose / sample.storedClose).toPrecision(6))]
      : [],
  );
  if (ratios.length < 2) return { ratios, factor: 'unknown' };
  return {
    ratios,
    factor: Math.max(...ratios) / Math.min(...ratios) <= 1.02 ? 'constant' : 'varying',
  };
};

/**
 * The issue for a series. `watched` are the sessions the next probes ask again: the off and disputed
 * ones of a first sighting, every session not yet matching on a later one.
 */
export const buildStoredBasisIssue = (
  symbol: string,
  kind: StoredBasisKind,
  watched: readonly BasisSample[],
  rebaseRequestedAt: number | null,
  restartedWalks: number | null,
): QualityIssue => ({
  key: storedBasisIssueKey(symbol),
  kind,
  venue: 'stocks',
  symbol,
  interval: '1d',
  details: {
    sessions: watched
      .slice(0, RECORDED_SESSION_LIMIT)
      .map(({ time, verdict, storedClose, providerClose, yahooClose }) => ({
        time,
        verdict,
        storedClose: storedClose ?? null,
        providerClose: providerClose ?? null,
        ...(yahooClose === undefined ? {} : { yahooClose }),
      })),
    ...describeBasisRatios(watched),
    rule: BASIS_RULE_VERSION,
    rebaseRequestedAt:
      rebaseRequestedAt === null ? null : new Date(rebaseRequestedAt).toISOString(),
    ...(restartedWalks === null ? {} : { restartedWalks }),
  },
});

/** The issue row of a series, whatever its status, with its daily history walk's position. */
export const selectStoredBasisState = async (
  db: Pick<Db, 'query'>,
  symbol: string,
): Promise<StoredBasisState | null> => {
  const result = await db.query<{
    status: 'open' | 'resolved';
    kind: string;
    details: Record<string, unknown> | null;
    walk_cursor: number | null;
    walk_checked_at: Date | string | null;
    walk_status: string | null;
  }>(
    `select issue.status, issue.kind, issue.details, job.cursor as walk_cursor,
            job.checked_at as walk_checked_at, job.status as walk_status
       from public.data_quality_issues as issue
       left join public.data_quality_jobs as job
         on job.venue = 'stocks' and job.symbol = $2 and job.interval = '1d' and job.mode = 'history'
      where issue.issue_key = $1`,
    [storedBasisIssueKey(symbol), symbol],
  );
  const row = result.rows[0];
  if (!row) return null;
  const details = row.details ?? {};
  const requested =
    details.rule === BASIS_RULE_VERSION && typeof details.rebaseRequestedAt === 'string'
      ? Date.parse(details.rebaseRequestedAt)
      : NaN;
  const rebaseRequestedAt = Number.isFinite(requested) ? requested : null;
  const checkedAt = row.walk_checked_at === null ? NaN : new Date(row.walk_checked_at).getTime();
  const sessions = Array.isArray(details.sessions)
    ? details.sessions.flatMap((session: unknown) => {
        const time = (session as { time?: unknown } | null)?.time;
        return typeof time === 'number' && Number.isSafeInteger(time) && time > 0 ? [time] : [];
      })
    : [];
  return {
    status: row.status,
    kind: row.kind,
    sessions,
    rebaseRequestedAt,
    // A restart leaves the cursor null until the first step, and a first window the provider
    // failed keeps it null. A finished cycle sets it back to null on a step that succeeded.
    walkCycleCompleted:
      rebaseRequestedAt !== null &&
      row.walk_cursor === null &&
      (row.walk_status === 'healthy' || row.walk_status === 'repaired') &&
      Number.isFinite(checkedAt) &&
      checkedAt > rebaseRequestedAt,
  };
};

/**
 * Restarts the history walks of every stored interval of a stock, regular and extended hours, so
 * the audit rewrites the series from the provider's current history. Daily, weekly and monthly
 * walks get the history lane's priority; an intraday walk has hundreds of windows and keeps the
 * ordinary queue. A job a worker holds is left alone.
 *
 * `requestedAt` is the database's clock, the one the walk's `checked_at` is written on. It is null
 * when the daily walk was not among the restarted jobs: the caller asks again on its next probe.
 */
export const requestHistoryRebase = async (
  db: Pick<Db, 'query'>,
  symbol: string,
  priorityMs = REBASE_PRIORITY_MS,
): Promise<{ restarted: number; requestedAt: number | null }> => {
  const result = await db.query<{ venue: string; interval: string; requested_at: number | string }>(
    `update public.data_quality_jobs as job
        set cursor = null,
            attempts = 0,
            next_check_at = now(),
            priority_until = case
              when job.interval in ('1d', '1w', '1M')
                then now() + $2::double precision * interval '1 millisecond'
              else job.priority_until
            end
      where job.venue in ('stocks', 'stocks_extended') and job.symbol = $1 and job.mode = 'history'
        and (job.locked_until is null or job.locked_until <= now())
      returning job.venue, job.interval,
                floor(extract(epoch from now()) * 1000)::bigint as requested_at`,
    [symbol, priorityMs],
  );
  const daily = result.rows.find((row) => row.venue === 'stocks' && row.interval === '1d');
  return { restarted: result.rows.length, requestedAt: daily ? Number(daily.requested_at) : null };
};

/** Stocks a chart asked the lake for in the last two minutes, in regular or extended hours. */
export const selectChartedStocks = async (db: Pick<Db, 'query'>): Promise<string[]> => {
  const result = await db.query<{ symbol: string }>(
    `select distinct symbol from public.market_fetch_windows
      where claim_bucket_start > floor(extract(epoch from now() - interval '2 minutes') * 1000)::bigint
        and venue in ('stocks', 'stocks_extended')
      order by symbol`,
  );
  return result.rows.map((row) => row.symbol);
};

/** The stock after `afterSymbol` among all audited daily stock series; null past the last one. */
export const selectNextStock = async (
  db: Pick<Db, 'query'>,
  afterSymbol: string | null,
): Promise<string | null> => {
  const result = await db.query<{ symbol: string }>(
    `select symbol from public.data_quality_jobs
      where venue = 'stocks' and symbol > $1 and interval = '1d' and mode = 'tail'
      order by symbol limit 1`,
    [afterSymbol ?? ''],
  );
  return result.rows[0]?.symbol ?? null;
};

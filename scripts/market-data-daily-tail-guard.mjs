// Session guard for `.github/workflows/market-data-daily-tail.yml`: decides whether this run of
// "Maintain Daily Market Data" refreshes, and up to when.
//
// The run starts three ways: the VM 104 timer dispatches it at 21:30 UTC on weekdays
// (infra/github-runner/procharts-ci-daily-tail-dispatch.timer), GitHub's own schedule starts it
// hours late, and `Retry Daily Market Data` re-runs a failed first attempt.
//
// - While the New York session is open, a refresh fetching up to now would store today's forming
//   bar for every stock. The run refreshes the settled sessions only: its fetch window ends 1 ms
//   before today's 09:30 New York open (`--to`, through backfill-us-market.sh's TO). The bound is
//   1 ms early because the fetch keeps keys up to and including its end, and today's daily key is
//   the open itself.
// - A refresh after another run already refreshed since the latest 21:30 UTC tick repeats 2.5 h of
//   work, so it is skipped. Only the refresh job's own success counts, read from its name: a full
//   refresh ("Refresh 1D candles") satisfies any later run; a settled-only one ("Refresh settled
//   1D candles") satisfies only a later settled-only run, because it did not fetch today's
//   session. A run the guard skipped concludes `success` with its refresh job skipped, so it
//   never counts.
//
// A skip leaves the refresh job skipped and the run `success`, so nothing re-runs it. Any doubt
// refreshes: an unreadable run list costs a duplicate refresh, a wrong skip costs a session.

const NEW_YORK = 'America/New_York';
// 09:30 to 16:15 New York: the regular session plus the 15 minutes before SIP settles its bar.
const SESSION_OPEN_MINUTE = 9 * 60 + 30;
const SESSION_SETTLED_MINUTE = 16 * 60 + 15;
const DAY_MS = 24 * 60 * 60 * 1000;
const WORKFLOW_FILE = 'market-data-daily-tail.yml';
export const FULL_REFRESH_JOB = 'Refresh 1D candles';
export const SETTLED_REFRESH_JOB = 'Refresh settled 1D candles';

const newYorkParts = (time) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: NEW_YORK,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(time))
      .map((part) => [part.type, part.value]),
  );

/** The latest weekday 21:30 UTC tick (the workflow's cron) at or before `now`. */
export function latestTickAtOrBefore(now) {
  const date = new Date(now);
  let tick = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 21, 30);
  if (tick > now) tick -= DAY_MS;
  // Sunday is 0 and Saturday 6 in UTC, the cron's own calendar (`1-5`).
  while ([0, 6].includes(new Date(tick).getUTCDay())) tick -= DAY_MS;
  return tick;
}

/** Whether New York's regular session (to settlement) is open; holidays count as open days. */
export function isNewYorkSessionOpen(now) {
  const parts = newYorkParts(now);
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return false;
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  return minute >= SESSION_OPEN_MINUTE && minute < SESSION_SETTLED_MINUTE;
}

/** 1 ms before 09:30 New York on `now`'s New York date, as an ISO UTC time. */
export function settledBound(now) {
  const { year, month, day } = newYorkParts(now);
  // 09:30 New York is 13:30 UTC in EDT and 14:30 UTC in EST.
  const open = [13, 14]
    .map((hour) => Date.UTC(Number(year), Number(month) - 1, Number(day), hour, 30))
    .find((time) => {
      const parts = newYorkParts(time);
      return parts.hour === '09' && parts.minute === '30';
    });
  return new Date(open - 1).toISOString();
}

/**
 * @param {object} input
 * @param {number} input.now
 * @param {string} input.event the run's `github.event_name`
 * @param {boolean} input.force the dispatch input `force`
 * @param {Array<{id: number|string, event: string, refresh: 'full'|'settled'|null}>|null} input.runs
 *   the other completed runs of this workflow on main created since the latest tick, each with
 *   the kind of refresh that succeeded in it; null when they could not be read
 * @returns {{run: boolean, to: string, reason: string, warning?: string}}
 */
export function decideDailyTailRun({ now, event, force, runs }) {
  if (force) {
    return { run: true, to: '', reason: 'The force input is set; refreshing up to now.' };
  }
  const settledOnly = isNewYorkSessionOpen(now);
  const to = settledOnly ? settledBound(now) : '';
  const refreshing = settledOnly
    ? `The New York session is open (09:30-16:15), so this refreshes the settled sessions only, up to ${to}.`
    : 'Refreshing up to now.';
  if (runs === null) {
    return {
      run: true,
      to,
      reason: refreshing,
      warning:
        'The guard could not read earlier runs of this workflow, so it cannot tell whether this session was already refreshed. Refreshing anyway.',
    };
  }
  const tick = new Date(latestTickAtOrBefore(now)).toISOString();
  const covering = runs.find(
    (run) => run.refresh === 'full' || (settledOnly && run.refresh === 'settled'),
  );
  if (covering) {
    return {
      run: false,
      to: '',
      reason: `Run ${covering.id} (${covering.event}) already refreshed${covering.refresh === 'settled' ? ' the settled sessions' : ''} since ${tick}.`,
    };
  }
  if (event === 'schedule' && !runs.some((run) => run.event === 'workflow_dispatch')) {
    return {
      run: true,
      to,
      reason: refreshing,
      warning: `No workflow_dispatch run since ${tick}: the VM 104 dispatch (procharts-ci-daily-tail-dispatch.timer) did not arrive, and GitHub's late schedule started this run.`,
    };
  }
  return { run: true, to, reason: refreshing };
}

const readJson = async (url, token, fetcher) => {
  const response = await fetcher(url, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status}.`);
  return response.json();
};

/**
 * This workflow's other completed runs on main created since `tick`, each with the refresh that
 * succeeded in it, or null when GitHub cannot be read.
 */
export async function readRunsSince(tick, environment = process.env, fetcher = fetch) {
  const {
    GITHUB_API_URL: api,
    GITHUB_REPOSITORY: repository,
    GITHUB_TOKEN: token,
    GITHUB_RUN_ID: runId,
  } = environment;
  if (!api || !repository || !token) return null;
  const url = new URL(`${api}/repos/${repository}/actions/workflows/${WORKFLOW_FILE}/runs`);
  url.searchParams.set('branch', 'main');
  url.searchParams.set('created', `>=${new Date(tick).toISOString()}`);
  url.searchParams.set('status', 'completed');
  url.searchParams.set('per_page', '100');
  try {
    const body = await readJson(url, token, fetcher);
    if (!Array.isArray(body?.workflow_runs)) return null;
    // A re-run keeps its run id, so this run never counts as an earlier one.
    const runs = body.workflow_runs.filter(
      (run) => String(run.id) !== String(runId ?? '') && Date.parse(run.created_at) >= tick,
    );
    return await Promise.all(
      runs.map(async (run) => {
        const jobs = await readJson(
          new URL(
            `${api}/repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=20`,
          ),
          token,
          fetcher,
        );
        if (!Array.isArray(jobs?.jobs)) throw new Error('Malformed jobs list.');
        const succeeded = new Set(
          jobs.jobs.filter((job) => job.conclusion === 'success').map((job) => job.name),
        );
        return {
          id: run.id,
          event: run.event,
          refresh: succeeded.has(FULL_REFRESH_JOB)
            ? 'full'
            : succeeded.has(SETTLED_REFRESH_JOB)
              ? 'settled'
              : null,
        };
      }),
    );
  } catch {
    return null;
  }
}

export async function runGuard(
  environment = process.env,
  { now = Date.now(), fetcher = fetch, log = console.log } = {},
) {
  const force = environment.FORCE === 'true';
  const runs = force ? [] : await readRunsSince(latestTickAtOrBefore(now), environment, fetcher);
  const decision = decideDailyTailRun({
    now,
    event: environment.GITHUB_EVENT_NAME ?? '',
    force,
    runs,
  });
  if (decision.warning) log(`::warning::${decision.warning}`);
  log(decision.run ? decision.reason : `Skipping the refresh. ${decision.reason}`);
  return decision;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { appendFileSync } = await import('node:fs');
  const decision = await runGuard();
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `run=${decision.run ? 'true' : 'false'}\nto=${decision.to}\n`,
    );
}

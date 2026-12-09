// Session guard for `.github/workflows/market-data-daily-tail.yml`: decides whether this run of
// "Maintain Daily Market Data" refreshes anything.
//
// The run starts three ways: the VM 104 timer dispatches it at 21:30 UTC on weekdays
// (infra/github-runner/procharts-ci-daily-tail-dispatch.timer), GitHub's own schedule starts it
// hours late, and `Retry Daily Market Data` re-runs a failed first attempt. A refresh while the
// New York session is open stores today's forming bar for every stock, and a refresh after the
// night's run already succeeded repeats 2.5 h of work. Both are skipped. A skip is not a failure:
// the refresh job is skipped and the run concludes `success`, so nothing re-runs it.
//
// Any doubt runs the refresh: an unreadable run list costs a duplicate refresh, a wrong skip costs
// a session of data.

const NEW_YORK = 'America/New_York';
// 09:30 to 16:15 New York: the regular session plus the 15 minutes before SIP settles its bar.
const SESSION_OPEN_MINUTE = 9 * 60 + 30;
const SESSION_SETTLED_MINUTE = 16 * 60 + 15;
const DAY_MS = 24 * 60 * 60 * 1000;
const WORKFLOW_FILE = 'market-data-daily-tail.yml';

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
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: NEW_YORK,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(now))
      .map((part) => [part.type, part.value]),
  );
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return false;
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  return minute >= SESSION_OPEN_MINUTE && minute < SESSION_SETTLED_MINUTE;
}

/**
 * @param {object} input
 * @param {number} input.now
 * @param {string} input.event the run's `github.event_name`
 * @param {boolean} input.force the dispatch input `force`
 * @param {string} input.runId this run's id; a re-run keeps it, so it never counts as earlier
 * @param {Array<{id: number|string, event: string, conclusion: string|null, created_at: string}>|null} input.runs
 *   this workflow's runs on main created since the latest tick, or null when they could not be read
 * @returns {{run: boolean, reason: string, warning?: string}}
 */
export function decideDailyTailRun({ now, event, force, runId, runs }) {
  if (force) return { run: true, reason: 'The force input is set; the guard is bypassed.' };
  if (isNewYorkSessionOpen(now)) {
    return {
      run: false,
      reason:
        'The New York session is open (09:30-16:15). A refresh now would store forming daily bars; the next 21:30 UTC dispatch refreshes the session once it has settled. Dispatch with force=true to run anyway.',
    };
  }
  if (runs === null) {
    return {
      run: true,
      reason: 'Refreshing.',
      warning:
        'The guard could not read earlier runs of this workflow, so it cannot tell whether the night already succeeded. Refreshing anyway.',
    };
  }
  const tick = latestTickAtOrBefore(now);
  const earlier = runs.filter(
    (run) => String(run.id) !== String(runId) && Date.parse(run.created_at) >= tick,
  );
  const succeeded = earlier.find((run) => run.conclusion === 'success');
  if (succeeded) {
    return {
      run: false,
      reason: `Run ${succeeded.id} (${succeeded.event}) already refreshed since ${new Date(tick).toISOString()}.`,
    };
  }
  if (event === 'schedule' && !earlier.some((run) => run.event === 'workflow_dispatch')) {
    return {
      run: true,
      reason: 'Refreshing.',
      warning: `No workflow_dispatch run since ${new Date(tick).toISOString()}: the VM 104 dispatch (procharts-ci-daily-tail-dispatch.timer) did not arrive, and GitHub's late schedule started this run.`,
    };
  }
  return { run: true, reason: 'Refreshing.' };
}

/** This workflow's runs on main created since `tick`, or null when GitHub cannot be read. */
export async function readRunsSince(tick, environment = process.env, fetcher = fetch) {
  const { GITHUB_API_URL: api, GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token } = environment;
  if (!api || !repository || !token) return null;
  const url = new URL(`${api}/repos/${repository}/actions/workflows/${WORKFLOW_FILE}/runs`);
  url.searchParams.set('branch', 'main');
  url.searchParams.set('created', `>=${new Date(tick).toISOString()}`);
  url.searchParams.set('per_page', '100');
  try {
    const response = await fetcher(url, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return Array.isArray(body?.workflow_runs) ? body.workflow_runs : null;
  } catch {
    return null;
  }
}

export async function runGuard(
  environment = process.env,
  { now = Date.now(), fetcher = fetch, log = console.log } = {},
) {
  const force = environment.FORCE === 'true';
  const runs =
    force || isNewYorkSessionOpen(now)
      ? []
      : await readRunsSince(latestTickAtOrBefore(now), environment, fetcher);
  const decision = decideDailyTailRun({
    now,
    event: environment.GITHUB_EVENT_NAME ?? '',
    force,
    runId: environment.GITHUB_RUN_ID ?? '',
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
    appendFileSync(process.env.GITHUB_OUTPUT, `run=${decision.run ? 'true' : 'false'}\n`);
}

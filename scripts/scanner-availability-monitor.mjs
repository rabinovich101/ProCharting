#!/usr/bin/env node
import { appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const INCIDENT_MARKER = '<!-- procharts-scanner-availability:v1 -->';
const INCIDENT_TITLE = '[Scanner] Public stock scan unavailable or slow';
const DEFAULT_SCANNER_URL =
  'https://tradingvoo.com/api/scanner?assets=stocks&limit=20';
export const DISPATCH_INCIDENT_MARKER = '<!-- procharts-scanner-dispatch:v1 -->';
const DISPATCH_INCIDENT_TITLE =
  '[Scanner] Five-minute checks stopped: VM 104 dispatch is not running';
// procharts-ci-scanner-dispatch.timer dispatches every five minutes; four missed ticks is dead.
const DISPATCH_MAX_AGE_MS = 20 * 60_000;
const GITHUB_READ_RETRY_DELAY_MS = 5_000;

// VM 102 reboots at 08:00 Asia/Jerusalem from root's crontab (deploy-and-infra.md, "VM 102 daily
// reboot"). A check that fails before 08:12 local is that reboot: it opens no incident and passes
// the run. On 2026-12-21 the 08:03 run failed and scans answered again by about 08:08. The window
// is on the VM's local clock, computed with `Intl`, so it moves with daylight saving time.
const PLANNED_REBOOT_TIME_ZONE = 'Asia/Jerusalem';
const PLANNED_REBOOT_START_MS = 8 * 60 * 60_000;
const PLANNED_REBOOT_END_MS = (8 * 60 + 12) * 60_000;
const PLANNED_REBOOT_WINDOW = '08:00-08:12 Asia/Jerusalem';

const rebootClockFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: PLANNED_REBOOT_TIME_ZONE,
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** True from 08:00 (inclusive) to 08:12 (exclusive) Asia/Jerusalem. Its offsets are whole hours. */
export function isInPlannedRebootWindow(nowMs) {
  const parts = rebootClockFormatter.formatToParts(nowMs);
  const readPart = (type) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const seconds = (readPart('hour') * 60 + readPart('minute')) * 60 + readPart('second');
  const timeOfDayMs = seconds * 1_000 + (((nowMs % 1_000) + 1_000) % 1_000);
  return timeOfDayMs >= PLANNED_REBOOT_START_MS && timeOfDayMs < PLANNED_REBOOT_END_MS;
}

/** Probe the user-facing route, including body parsing, under the app's own deadline. */
export async function probeScanner({
  url = DEFAULT_SCANNER_URL,
  timeoutMs = 20_000,
  budgetMs = 12_000,
  fetchImpl = fetch,
  nowMs = Date.now,
} = {}) {
  const startedAt = nowMs();
  const signal = AbortSignal.timeout(timeoutMs);
  let status = null;
  let reason;
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      signal,
    });
    status = response.status;
    if (status !== 200) {
      await response.body?.cancel();
      reason = 'http_error';
    } else {
      const payload = await response.json();
      const validRows =
        Array.isArray(payload?.rows) &&
        payload.rows.length > 0 &&
        payload.rows.length <= 20 &&
        Number.isSafeInteger(payload.total) &&
        payload.total >= payload.rows.length &&
        payload.rows.every(
          (row) =>
            row?.assetGroup === 'stocks' &&
            row.venue === 'stocks' &&
            typeof row?.symbol === 'string' &&
            row.symbol.trim().length > 0 &&
            typeof row.price === 'number' &&
            Number.isFinite(row.price),
        );
      reason = validRows ? 'healthy' : 'invalid_rows';
    }
  } catch (error) {
    reason = signal.aborted
      ? 'timeout'
      : error instanceof SyntaxError
        ? 'invalid_json'
        : 'network_error';
  }
  const elapsedMs = Math.max(0, nowMs() - startedAt);
  if (reason === 'healthy' && elapsedMs > budgetMs) reason = 'slow';
  return { healthy: reason === 'healthy', reason, status, elapsedMs };
}

/** An outage needs three failed probes; an open incident needs two consecutive healthy probes. */
export async function checkScannerAvailability({
  needsRecovery = false,
  probe = probeScanner,
  wait = delay,
  retryDelayMs = 10_000,
} = {}) {
  const attempts = [];
  let healthyCount = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await wait(retryDelayMs);
    const result = await probe();
    attempts.push(result);
    healthyCount = result.healthy ? healthyCount + 1 : 0;
    if (healthyCount >= (needsRecovery ? 2 : 1)) return { healthy: true, attempts };
  }
  return { healthy: false, attempts };
}

export function createGitHubClient({ repository, token, fetchImpl = fetch, wait = delay }) {
  const send = (method, path, body) =>
    fetchImpl(`https://api.github.com/repos/${repository}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'ProCharting-scanner-monitor',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
  return async (method, path, body) => {
    let response = await send(method, path, body);
    // A read is retried once after a 5xx (GitHub answered one 503 on 2026-12-18). A write is
    // never repeated: its first attempt may have been applied.
    if (method === 'GET' && response.status >= 500) {
      await response.body?.cancel();
      await wait(GITHUB_READ_RETRY_DELAY_MS);
      response = await send(method, path, body);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GitHub ${method} ${path.split('?')[0]} failed: HTTP ${response.status}`);
    }
    return response.json();
  };
}

/** REST listing avoids the search index delay after an uncertain create response. */
export async function findScannerIncident(github, marker = INCIDENT_MARKER) {
  for (let page = 1; page <= 100; page += 1) {
    const issues = await github(
      'GET',
      `/issues?state=all&sort=created&direction=desc&per_page=100&page=${page}`,
    );
    if (!Array.isArray(issues)) throw new Error('GitHub returned an invalid issue list.');
    const incident = issues.find(
      (issue) =>
        !issue.pull_request &&
        Number.isSafeInteger(issue.number) &&
        typeof issue.body === 'string' &&
        issue.body.includes(marker),
    );
    if (incident) return incident;
    if (issues.length < 100) return null;
  }
  throw new Error(
    'Scanner incident lookup exceeded its page limit; refusing to create a duplicate.',
  );
}

function incidentBody({ attempts, checkedAt, runUrl, url }) {
  return [
    INCIDENT_MARKER,
    'The public stock scanner failed three consecutive checks.',
    '',
    `Checked: ${checkedAt}.`,
    `Endpoint: ${url}`,
    'A healthy response needs HTTP 200, 1-20 valid stock rows, and a response within 12 seconds.',
    '',
    ...attempts.map(
      (attempt, index) =>
        `- Attempt ${index + 1}: ${attempt.reason}; HTTP ${attempt.status ?? 'none'}; ${attempt.elapsedMs} ms.`,
    ),
    '',
    ...(runUrl ? [`[Monitor run](${runUrl})`, ''] : []),
    'This incident closes after two consecutive healthy scans. A recurrence reopens this issue.',
  ].join('\n');
}

/** One issue per marker: opened or reopened while failing, closed with a note once healthy. */
async function syncIncident({
  github,
  incident,
  healthy,
  title,
  openBody,
  recoveryNote,
  marker,
  assignee,
}) {
  if (healthy) {
    if (incident?.state !== 'open') return { action: 'none', number: incident?.number ?? null };
    await github('PATCH', `/issues/${incident.number}`, {
      state: 'closed',
      state_reason: 'completed',
      body: `${incident.body}\n\n${recoveryNote}`,
    });
    return { action: 'closed', number: incident.number };
  }
  if (incident?.state === 'open') return { action: 'unchanged', number: incident.number };
  const body = {
    title,
    body: openBody,
    state: 'open',
    ...(assignee ? { assignees: [assignee] } : {}),
  };
  if (incident) {
    await github('PATCH', `/issues/${incident.number}`, body);
    return { action: 'reopened', number: incident.number };
  }
  try {
    const created = await github('POST', '/issues', body);
    if (!Number.isSafeInteger(created?.number))
      throw new Error('GitHub returned an invalid issue.');
    return { action: 'created', number: created.number };
  } catch (error) {
    // Never retry a POST whose response may have been lost. The next run also lists all states.
    const recovered = await findScannerIncident(github, marker);
    if (recovered?.state === 'open') return { action: 'recovered', number: recovered.number };
    throw error;
  }
}

export async function syncScannerIncident({
  github,
  incident,
  result,
  checkedAt,
  runUrl,
  url = DEFAULT_SCANNER_URL,
  assignee = '',
}) {
  return syncIncident({
    github,
    incident,
    healthy: result.healthy,
    title: INCIDENT_TITLE,
    openBody: result.healthy ? '' : incidentBody({ ...result, checkedAt, runUrl, url }),
    recoveryNote: `Recovery verified at ${checkedAt} with two consecutive healthy scans.${runUrl ? ` [Monitor run](${runUrl}).` : ''}`,
    marker: INCIDENT_MARKER,
    assignee,
  });
}

/** Created time of the newest dispatched run of this workflow on main, or null if none exists. */
export async function findLatestDispatch(github) {
  const page = await github(
    'GET',
    '/actions/workflows/scanner-availability.yml/runs?event=workflow_dispatch&branch=main&per_page=1',
  );
  if (!Array.isArray(page?.workflow_runs)) throw new Error('GitHub returned an invalid run list.');
  const createdAt = page.workflow_runs[0]?.created_at;
  if (createdAt === undefined) return null;
  if (!Number.isFinite(Date.parse(createdAt))) throw new Error('GitHub returned an invalid run.');
  return createdAt;
}

function dispatchIncidentBody({ latestDispatchAt, checkedAt, runUrl }) {
  return [
    DISPATCH_INCIDENT_MARKER,
    `No dispatched run of \`scanner-availability.yml\` on \`main\` in the 20 minutes before ${checkedAt}. Newest: ${latestDispatchAt ?? 'none'}.`,
    '',
    "`procharts-ci-scanner-dispatch.timer` on VM 104 should dispatch one every five minutes. Until it does, only GitHub's own schedule checks the scanner, a few times a day.",
    '',
    'On VM 104:',
    '- `systemctl status procharts-ci-scanner-dispatch.timer procharts-ci-scanner-dispatch.service`',
    '- `journalctl -u procharts-ci-scanner-dispatch.service -n 20`: HTTP 401 or 403 means the token expired or was revoked.',
    '',
    'Install and token rotation: `infra/github-runner/README.md`, "Workflow dispatch timers".',
    '',
    ...(runUrl ? [`[Monitor run](${runUrl})`, ''] : []),
    'This issue closes when a scheduled run finds a dispatched run from the last 20 minutes.',
  ].join('\n');
}

/** Run from scheduled runs only: a dispatched run proves its own dispatch. */
export async function syncDispatchIncident({ github, checkedAt, runUrl, assignee = '' }) {
  const latestDispatchAt = await findLatestDispatch(github);
  const healthy =
    latestDispatchAt !== null &&
    Date.parse(checkedAt) - Date.parse(latestDispatchAt) <= DISPATCH_MAX_AGE_MS;
  const update = await syncIncident({
    github,
    incident: await findScannerIncident(github, DISPATCH_INCIDENT_MARKER),
    healthy,
    title: DISPATCH_INCIDENT_TITLE,
    openBody: dispatchIncidentBody({ latestDispatchAt, checkedAt, runUrl }),
    recoveryNote: `Dispatch verified at ${checkedAt}: newest dispatched run ${latestDispatchAt}.${runUrl ? ` [Monitor run](${runUrl}).` : ''}`,
    marker: DISPATCH_INCIDENT_MARKER,
    assignee,
  });
  return { ...update, healthy, latestDispatchAt };
}

export async function runScannerMonitor({
  env = process.env,
  fetchImpl = fetch,
  wait = delay,
  nowMs = Date.now,
  log = console.log,
} = {}) {
  const repository = env.GITHUB_REPOSITORY ?? '';
  const token = env.GITHUB_TOKEN ?? '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !token) {
    throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN with issues:write are required.');
  }
  const url = new URL(env.SCANNER_MONITOR_URL || DEFAULT_SCANNER_URL);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('SCANNER_MONITOR_URL must be HTTPS without credentials.');
  }
  const assignee = env.SCANNER_MONITOR_ASSIGNEE?.trim() ?? '';
  if (assignee && !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(assignee)) {
    throw new Error('SCANNER_MONITOR_ASSIGNEE must be a GitHub username.');
  }
  const github = createGitHubClient({ repository, token, fetchImpl, wait });
  const incident = await findScannerIncident(github);
  const result = await checkScannerAvailability({
    needsRecovery: incident?.state === 'open',
    probe: () => probeScanner({ url: url.href, fetchImpl, nowMs }),
    wait,
  });
  const runUrl = /^\d+$/.test(env.GITHUB_RUN_ID ?? '')
    ? `https://github.com/${repository}/actions/runs/${env.GITHUB_RUN_ID}`
    : '';
  const checkedAtMs = nowMs();
  const checkedAt = new Date(checkedAtMs).toISOString();
  // Only the scanner incident: an open one keeps its close logic, and the dispatch check still runs.
  const plannedReboot = !result.healthy && isInPlannedRebootWindow(checkedAtMs);
  const update =
    plannedReboot && incident?.state !== 'open'
      ? { action: 'skipped', number: incident?.number ?? null }
      : await syncScannerIncident({
          github,
          incident,
          result,
          checkedAt,
          runUrl,
          url: url.href,
          assignee,
        });
  const summary = [
    `Scanner: ${result.healthy ? 'healthy' : 'unavailable, slow, or recovery not yet verified'}.`,
    ...result.attempts.map((attempt) => JSON.stringify(attempt)),
    `Incident: ${update.action}${update.number ? ` (#${update.number})` : ''}.`,
    ...(plannedReboot
      ? [
          `Planned reboot (${PLANNED_REBOOT_WINDOW}): this failure opens no incident and does not fail the run.`,
        ]
      : []),
  ].join('\n');
  log(summary);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  // After the scanner incident is settled, so a failure here never delays the scanner alert.
  if (env.GITHUB_EVENT_NAME !== 'schedule') return { ...result, plannedReboot, incident: update };
  const dispatch = await syncDispatchIncident({
    github,
    checkedAt: new Date(nowMs()).toISOString(),
    runUrl,
    assignee,
  });
  const dispatchSummary = `Dispatch: ${dispatch.healthy ? 'running' : 'stopped'}; newest ${dispatch.latestDispatchAt ?? 'none'}. Incident: ${dispatch.action}${dispatch.number ? ` (#${dispatch.number})` : ''}.`;
  log(dispatchSummary);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${dispatchSummary}\n`);
  return { ...result, plannedReboot, incident: update, dispatch };
}

/** A failing check fails the run, except inside the planned reboot window. */
export function shouldFailRun(result) {
  return !result.healthy && !result.plannedReboot;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const result = await runScannerMonitor();
    if (shouldFailRun(result)) process.exitCode = 1;
  } catch (error) {
    console.error(`Scanner monitor failed: ${error.message}`);
    process.exitCode = 1;
  }
}

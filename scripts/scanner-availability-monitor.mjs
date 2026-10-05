#!/usr/bin/env node
import { appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const INCIDENT_MARKER = '<!-- procharts-scanner-availability:v1 -->';
const INCIDENT_TITLE = '[Scanner] Public stock scan unavailable or slow';
const DEFAULT_SCANNER_URL =
  'https://procharts.thefiscalwire.com/api/scanner?assets=stocks&limit=20';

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

function createGitHubClient({ repository, token, fetchImpl = fetch }) {
  return async (method, path, body) => {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}${path}`, {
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
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GitHub ${method} ${path.split('?')[0]} failed: HTTP ${response.status}`);
    }
    return response.json();
  };
}

/** REST listing avoids the search index delay after an uncertain create response. */
export async function findScannerIncident(github) {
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
        issue.body.includes(INCIDENT_MARKER),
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

export async function syncScannerIncident({
  github,
  incident,
  result,
  checkedAt,
  runUrl,
  url = DEFAULT_SCANNER_URL,
  assignee = '',
}) {
  if (result.healthy) {
    if (incident?.state !== 'open') return { action: 'none', number: incident?.number ?? null };
    await github('PATCH', `/issues/${incident.number}`, {
      state: 'closed',
      state_reason: 'completed',
      body: `${incident.body}\n\nRecovery verified at ${checkedAt} with two consecutive healthy scans.${runUrl ? ` [Monitor run](${runUrl}).` : ''}`,
    });
    return { action: 'closed', number: incident.number };
  }
  if (incident?.state === 'open') return { action: 'unchanged', number: incident.number };
  const body = {
    title: INCIDENT_TITLE,
    body: incidentBody({ ...result, checkedAt, runUrl, url }),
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
    const recovered = await findScannerIncident(github);
    if (recovered?.state === 'open') return { action: 'recovered', number: recovered.number };
    throw error;
  }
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
  const github = createGitHubClient({ repository, token, fetchImpl });
  const incident = await findScannerIncident(github);
  const result = await checkScannerAvailability({
    needsRecovery: incident?.state === 'open',
    probe: () => probeScanner({ url: url.href, fetchImpl, nowMs }),
    wait,
  });
  const runUrl = /^\d+$/.test(env.GITHUB_RUN_ID ?? '')
    ? `https://github.com/${repository}/actions/runs/${env.GITHUB_RUN_ID}`
    : '';
  const update = await syncScannerIncident({
    github,
    incident,
    result,
    checkedAt: new Date(nowMs()).toISOString(),
    runUrl,
    url: url.href,
    assignee,
  });
  const summary = [
    `Scanner: ${result.healthy ? 'healthy' : 'unavailable, slow, or recovery not yet verified'}.`,
    ...result.attempts.map((attempt) => JSON.stringify(attempt)),
    `Incident: ${update.action}${update.number ? ` (#${update.number})` : ''}.`,
  ].join('\n');
  log(summary);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  return { ...result, incident: update };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const result = await runScannerMonitor();
    if (!result.healthy) process.exitCode = 1;
  } catch (error) {
    console.error(`Scanner monitor failed: ${error.message}`);
    process.exitCode = 1;
  }
}

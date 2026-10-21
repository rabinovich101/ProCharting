// Cloudflare Worker: every minute it probes the public sites from Cloudflare's edge and keeps one
// GitHub incident issue in step with a sustained outage. It runs on neither the Proxmox host nor
// VM 102/104, so a host-wide failure (the 2026-10-21 NVMe hang) still reaches the owner. Setup,
// deploy and the alert drill are in README.md next to this file.

const USER_AGENT = 'ProCharting-outage-monitor';
const STATE_KEY = 'state';
const PROBE_TIMEOUT_MS = 10_000;
const GITHUB_TIMEOUT_MS = 10_000;
const GITHUB_API = 'https://api.github.com';
const DEFAULT_TITLE = '[Outage] Public site unreachable';
// GitHub statuses for an issue that is gone from this repository: transferred, hidden, deleted.
const ISSUE_GONE_STATUSES = new Set([301, 404, 410]);
// Longer than this without a check (a failed deploy, a Cloudflare gap), the clocks restart: the
// state no longer says what happened in between.
const MAX_CHECK_GAP_MS = 3 * 60_000;

/**
 * One GET against a public URL. Only HTTP 200 counts as up: Cloudflare answers a dead tunnel
 * with 530 (error 1033), a stopped app with 502, and `/api/ready` a missing dependency with 503.
 * Redirects are not followed, so a redirect to an error page cannot pass.
 */
export async function probeSite(url, { fetchImpl = fetch, nowMs = Date.now } = {}) {
  const startedAt = nowMs();
  try {
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, 'Cache-Control': 'no-cache' },
      redirect: 'manual',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    await response.body?.cancel();
    const up = response.status === 200;
    return {
      up,
      status: response.status,
      reason: up ? 'ok' : 'http_error',
      elapsedMs: nowMs() - startedAt,
    };
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? 'timeout' : 'network_error';
    return { up: false, status: null, reason, elapsedMs: nowMs() - startedAt };
  }
}

/**
 * Pure state step. Per site, `since` is the last up/down change and `downSince` the start of
 * the current down episode. A pass shorter than `recoveryMs` does not end the episode, so a
 * site that fails 9 minutes in every 10 still reaches `outageMs`.
 *
 * `open` fires for every down episode the incident has not reported yet, also while an
 * incident is open: a second site going down, an issue closed by hand, or a close whose
 * response was lost all get a fresh notification. `close` needs every site up for `recoveryMs`.
 * After a gap of over `MAX_CHECK_GAP_MS` every site starts afresh, so a gap can neither open
 * nor close the incident on its first check back.
 * @returns the next per-site state, whether it changed, and `open`, `close` or `none`.
 */
export function evaluateSites({ previous, results, nowMs, outageMs, recoveryMs }) {
  const resumed =
    Number.isFinite(previous.checkedAt) && nowMs - previous.checkedAt > MAX_CHECK_GAP_MS;
  const knownSites = resumed ? {} : (previous.sites ?? {});
  const sites = {};
  let sitesChanged = Object.keys(previous.sites ?? {}).some((url) => !(url in results));
  for (const [url, result] of Object.entries(results)) {
    const known = knownSites[url];
    let site;
    if (!known) {
      site = { up: result.up, since: nowMs, downSince: result.up ? null : nowMs };
    } else {
      const downSince = known.downSince ?? (known.up ? null : known.since);
      site =
        known.up === result.up
          ? { ...known, downSince }
          : {
              up: result.up,
              since: nowMs,
              downSince: result.up ? downSince : (downSince ?? nowMs),
            };
    }
    if (site.up && site.downSince !== null && nowMs - site.since >= recoveryMs) {
      site = { ...site, downSince: null };
    }
    if (!known || known.up !== site.up || (known.downSince ?? null) !== site.downSince) {
      sitesChanged = true;
    }
    sites[url] = site;
  }
  const reported = previous.incident?.reported ?? {};
  const unreported = Object.entries(sites).some(
    ([url, site]) =>
      !site.up && nowMs - site.downSince >= outageMs && reported[url] !== site.downSince,
  );
  const recovered = Object.values(sites).every(
    (site) => site.up && nowMs - site.since >= recoveryMs,
  );
  const incidentOpen = previous.incident?.open === true;
  const action = unreported ? 'open' : incidentOpen && recovered ? 'close' : 'none';
  return { sites, sitesChanged, action };
}

/** Reads and validates the Worker's vars. Throws on a misconfiguration, never guesses. */
export function readConfig(env) {
  const siteUrls = String(env.SITE_URLS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (siteUrls.length === 0) throw new Error('SITE_URLS must list at least one URL.');
  for (const value of siteUrls) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error(`SITE_URLS entry ${value} must be HTTPS without credentials.`);
    }
  }
  const outageMinutes = Number(env.OUTAGE_MINUTES);
  const recoveryMinutes = Number(env.RECOVERY_MINUTES);
  if (!Number.isInteger(outageMinutes) || outageMinutes < 1) {
    throw new Error('OUTAGE_MINUTES must be a positive integer.');
  }
  if (!Number.isInteger(recoveryMinutes) || recoveryMinutes < 1) {
    throw new Error('RECOVERY_MINUTES must be a positive integer.');
  }
  const repository = String(env.GITHUB_REPOSITORY ?? '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new Error('GITHUB_REPOSITORY must be owner/name.');
  }
  const assignee = String(env.INCIDENT_ASSIGNEE ?? '');
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(assignee)) {
    throw new Error('INCIDENT_ASSIGNEE must be a GitHub username.');
  }
  const incidentKey = String(env.INCIDENT_KEY ?? '');
  if (!/^[a-z0-9-]{1,40}$/.test(incidentKey)) {
    throw new Error('INCIDENT_KEY must be lowercase letters, digits and dashes.');
  }
  return {
    siteUrls,
    outageMs: outageMinutes * 60_000,
    outageMinutes,
    recoveryMs: recoveryMinutes * 60_000,
    recoveryMinutes,
    repository,
    assignee,
    incidentKey,
    marker: `<!-- procharts-${incidentKey}:v1 -->`,
    title: String(env.INCIDENT_TITLE || DEFAULT_TITLE),
    appClientId: String(env.GITHUB_APP_CLIENT_ID ?? ''),
    appPrivateKey: String(env.GITHUB_APP_PRIVATE_KEY ?? ''),
  };
}

/**
 * Format check of the GitHub App credentials. It cannot catch a revoked key or an uninstalled
 * App; it only stops a deploy without them from logging ok every minute until an outage.
 * @returns the problem, or null.
 */
export function findCredentialProblem({ appClientId, appPrivateKey }) {
  if (!appClientId) return 'GITHUB_APP_CLIENT_ID is not set.';
  if (appPrivateKey.includes('BEGIN RSA PRIVATE KEY')) {
    return 'GITHUB_APP_PRIVATE_KEY is PKCS#1; store the PKCS#8 form (README.md).';
  }
  if (!appPrivateKey.includes('BEGIN PRIVATE KEY')) return 'GITHUB_APP_PRIVATE_KEY is not set.';
  return null;
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Signs the 9-minute RS256 app JWT GitHub requires before it issues an installation token.
 * @throws when the client ID or the PKCS#8 key is missing (findCredentialProblem).
 */
export async function createAppJwt({ clientId, privateKeyPem, nowMs = Date.now }) {
  const problem = findCredentialProblem({ appClientId: clientId, appPrivateKey: privateKeyPem });
  if (problem) throw new Error(problem);
  const base64 = privateKeyPem
    .replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const der = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    'pkcs8',
    der,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  // GitHub rejects a JWT issued in the future or valid for over 10 minutes; back-date for skew.
  const issuedAt = Math.floor(nowMs() / 1000) - 60;
  const encodeJson = (value) => base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
  const unsigned = `${encodeJson({ alg: 'RS256', typ: 'JWT' })}.${encodeJson({
    iat: issuedAt,
    exp: issuedAt + 540,
    iss: clientId,
  })}`;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned),
  );
  return `${unsigned}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/** GitHub's own reason for a failure: `message` plus any `errors[]` (resource, field, code). */
async function describeGitHubFailure(response) {
  const text = await response.text();
  try {
    const payload = JSON.parse(text);
    const details = Array.isArray(payload?.errors)
      ? payload.errors.map((item) =>
          [item?.resource, item?.field, item?.code, item?.message].filter(Boolean).join(' '),
        )
      : [];
    return [payload?.message, ...details].filter(Boolean).join('; ').slice(0, 300);
  } catch {
    return text.slice(0, 200);
  }
}

async function requestGitHub({ fetchImpl, method, path, token, body }) {
  const response = await fetchImpl(`${GITHUB_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': USER_AGENT,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!response.ok) {
    const reason = await describeGitHubFailure(response);
    const error = new Error(
      `GitHub ${method} ${path.split('?')[0]} failed: HTTP ${response.status}${reason ? ` (${reason})` : ''}`,
    );
    error.status = response.status;
    throw error;
  }
  return response.json();
}

/**
 * Authenticates as the GitHub App's installation, narrowed to Issues on one repository. The
 * issue author is then `<app>[bot]`, so assigning or mentioning the owner notifies them under
 * their normal settings. By default GitHub sends no email about a person's own activity, so a
 * token of the owner's account would reach the owner only with "Your own updates" turned on.
 */
export async function createGitHubClient({ config, fetchImpl = fetch, nowMs = Date.now }) {
  const jwt = await createAppJwt({
    clientId: config.appClientId,
    privateKeyPem: config.appPrivateKey,
    nowMs,
  });
  const [installation, app] = await Promise.all([
    requestGitHub({
      fetchImpl,
      method: 'GET',
      path: `/repos/${config.repository}/installation`,
      token: jwt,
    }),
    requestGitHub({ fetchImpl, method: 'GET', path: '/app', token: jwt }),
  ]);
  if (!Number.isSafeInteger(installation?.id) || typeof app?.slug !== 'string') {
    throw new Error('GitHub returned an invalid installation or app.');
  }
  const access = await requestGitHub({
    fetchImpl,
    method: 'POST',
    path: `/app/installations/${installation.id}/access_tokens`,
    token: jwt,
    body: { repositories: [config.repository.split('/')[1]], permissions: { issues: 'write' } },
  });
  if (typeof access?.token !== 'string') throw new Error('GitHub returned no installation token.');
  return {
    botLogin: `${app.slug}[bot]`,
    repo: (method, path, body) =>
      requestGitHub({
        fetchImpl,
        method,
        path: `/repos/${config.repository}${path}`,
        token: access.token,
        body,
      }),
  };
}

/**
 * Lists only the app's own issues, newest first, so the lookup stays one small page. A deleted
 * or transferred issue is not listed, so the next outage opens a new one instead of failing.
 */
export async function findIncident(github, marker) {
  const issues = await github.repo(
    'GET',
    `/issues?creator=${encodeURIComponent(github.botLogin)}&state=all&sort=created&direction=desc&per_page=30`,
  );
  if (!Array.isArray(issues)) throw new Error('GitHub returned an invalid issue list.');
  return (
    issues.find(
      (issue) =>
        !issue.pull_request &&
        Number.isSafeInteger(issue.number) &&
        typeof issue.body === 'string' &&
        issue.body.includes(marker),
    ) ?? null
  );
}

const toIso = (timeMs) => new Date(timeMs).toISOString();

function describeSite(url, site, result) {
  const status = result.status === null ? 'no response' : `HTTP ${result.status}`;
  const state = site.up
    ? `passing since ${toIso(site.since)}`
    : `failing since ${toIso(site.downSince)}`;
  return `- ${url}: ${state} (last check: ${status}, ${result.reason}).`;
}

export function incidentBody({ config, sites, results, checkedAt }) {
  return [
    config.marker,
    `A public site has failed for at least ${config.outageMinutes} minutes with no ${config.recoveryMinutes}-minute recovery, probed once a minute from Cloudflare's edge.`,
    '',
    `Checked: ${checkedAt}.`,
    '',
    ...config.siteUrls.map((url) => describeSite(url, sites[url], results[url])),
    '',
    'HTTP 530 (Cloudflare error 1033) on every site means no tunnel is connected, so check the Proxmox host first: `ssh proxmox \'qm list; lsblk\'`. See `docs/architecture/deploy-and-infra.md`, "Outage monitoring".',
    '',
    `This issue closes after every site has passed for ${config.recoveryMinutes} minutes. A recurrence reopens it.`,
  ].join('\n');
}

async function openIncident({ github, config, sites, results, checkedAt }) {
  const update = {
    title: config.title,
    body: incidentBody({ config, sites, results, checkedAt }),
    state: 'open',
    assignees: [config.assignee],
  };
  const issue = await findIncident(github, config.marker);
  if (issue) {
    await github.repo('PATCH', `/issues/${issue.number}`, update);
    // Reopening an issue, or re-sending the state of one that is already open, is not reliably
    // an email; a mention notifies the owner as a participant in either case. A retry after a
    // failed comment can mention twice, which is preferable to no email.
    const failing = config.siteUrls
      .filter((url) => !sites[url].up)
      .map((url) => describeSite(url, sites[url], results[url]));
    await github.repo('POST', `/issues/${issue.number}/comments`, {
      body: [`@${config.assignee} outage at ${checkedAt}:`, '', ...failing].join('\n'),
    });
    return issue.number;
  }
  try {
    const created = await github.repo('POST', '/issues', update);
    if (!Number.isSafeInteger(created?.number)) {
      throw new Error('GitHub returned an invalid issue.');
    }
    return created.number;
  } catch (error) {
    // Never retry a POST whose response may have been lost; look for what it created instead.
    const recovered = await findIncident(github, config.marker);
    if (recovered?.state === 'open') return recovered.number;
    throw error;
  }
}

/** @returns false when the issue is gone or already closed, true when this call closed it. */
async function closeIncident({ github, number, recoveredSince, checkedAt }) {
  let issue;
  try {
    issue = await github.repo('GET', `/issues/${number}`);
  } catch (error) {
    if (ISSUE_GONE_STATUSES.has(error.status)) return false;
    throw error;
  }
  if (issue.state === 'closed') return false;
  await github.repo('PATCH', `/issues/${number}`, {
    state: 'closed',
    state_reason: 'completed',
    body: `${issue.body ?? ''}\n\nRecovered: every site passed from ${recoveredSince} to ${checkedAt}.`,
  });
  return true;
}

/**
 * One monitor step: probe, persist the per-site state, then open or close the incident. Site
 * state is saved before any GitHub call, so a GitHub failure delays the issue by a minute
 * instead of restarting the outage clock. Missing App credentials fail every step, not only
 * the first outage's.
 */
export async function runOutageCheck({ storage, env, fetchImpl = fetch, nowMs = Date.now }) {
  const config = readConfig(env);
  const previous = (await storage.get(STATE_KEY)) ?? { sites: {}, incident: null };
  const probed = await Promise.all(
    config.siteUrls.map(async (url) => [url, await probeSite(url, { fetchImpl, nowMs })]),
  );
  const results = Object.fromEntries(probed);
  const checkedAtMs = nowMs();
  const checkedAt = toIso(checkedAtMs);
  const evaluation = evaluateSites({
    previous,
    results,
    nowMs: checkedAtMs,
    outageMs: config.outageMs,
    recoveryMs: config.recoveryMs,
  });
  // Saved every minute: `checkedAt` is how the next check notices a gap.
  let state = { ...previous, sites: evaluation.sites, checkedAt: checkedAtMs };
  await storage.put(STATE_KEY, state);
  const summary = {
    checkedAt,
    action: evaluation.action,
    results,
    incident: state.incident ?? null,
  };
  const credentialProblem = findCredentialProblem(config);
  if (evaluation.action === 'none') {
    return credentialProblem
      ? { ok: false, ...summary, error: credentialProblem }
      : { ok: true, ...summary };
  }

  try {
    const github = await createGitHubClient({ config, fetchImpl, nowMs });
    let incident;
    if (evaluation.action === 'open') {
      const number = await openIncident({
        github,
        config,
        sites: evaluation.sites,
        results,
        checkedAt,
      });
      const reported = Object.fromEntries(
        Object.entries(evaluation.sites)
          .filter(([, site]) => site.downSince !== null)
          .map(([url, site]) => [url, site.downSince]),
      );
      incident = { key: config.incidentKey, number, open: true, reported };
    } else {
      await closeIncident({
        github,
        number: previous.incident.number,
        recoveredSince: toIso(
          Math.max(...Object.values(evaluation.sites).map((site) => site.since)),
        ),
        checkedAt,
      });
      incident = { ...previous.incident, open: false, reported: {} };
    }
    state = { ...state, incident };
    await storage.put(STATE_KEY, state);
    return { ok: true, ...summary, incident };
  } catch (error) {
    return { ok: false, ...summary, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Holds the monitor state. A Durable Object rather than Workers KV: KV reads can lag a write by
 * a minute or more across locations, which would keep restarting the outage clock. Only this
 * Worker's scheduled handler can reach it; a Durable Object has no public URL.
 */
export class OutageMonitor {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.running = false;
  }

  async fetch() {
    // Outbound fetches let a second cron event in mid-check; one check at a time is enough.
    if (this.running) return Response.json({ ok: true, skipped: 'a check is already running' });
    this.running = true;
    try {
      const summary = await runOutageCheck({ storage: this.state.storage, env: this.env });
      return Response.json(summary, { status: summary.ok ? 200 : 502 });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return Response.json({ ok: false, error: message }, { status: 500 });
    } finally {
      this.running = false;
    }
  }
}

export default {
  async scheduled(controller, env) {
    const stub = env.OUTAGE_MONITOR.get(env.OUTAGE_MONITOR.idFromName('public-sites'));
    const response = await stub.fetch('https://outage-monitor.internal/check', { method: 'POST' });
    const summary = await response.text();
    console.log(summary);
    // A thrown error marks the cron invocation failed in Workers Logs and the dashboard.
    if (!response.ok) throw new Error(`Outage check failed: ${summary}`);
  },
};

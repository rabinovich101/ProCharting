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
 * Pure state step. Each site keeps `since`, the time of its last up/down change, so an outage is
 * a site that has been down for `outageMs` and a recovery is every site up for `recoveryMs`.
 * The waits absorb VM 102's daily 08:00 reboot (about 2.5 minutes down) and single slow probes.
 * @returns the next per-site state, whether it changed, and `open`, `close` or `none`.
 */
export function evaluateSites({ previous, results, nowMs, outageMs, recoveryMs }) {
  const sites = {};
  let sitesChanged = Object.keys(previous.sites ?? {}).some((url) => !(url in results));
  for (const [url, result] of Object.entries(results)) {
    const known = previous.sites?.[url];
    if (known && known.up === result.up) {
      sites[url] = known;
    } else {
      sites[url] = { up: result.up, since: nowMs };
      sitesChanged = true;
    }
  }
  const entries = Object.values(sites);
  const outage = entries.some((site) => !site.up && nowMs - site.since >= outageMs);
  const recovered = entries.every((site) => site.up && nowMs - site.since >= recoveryMs);
  const incidentOpen = previous.incident?.open === true;
  const action = outage && !incidentOpen ? 'open' : incidentOpen && recovered ? 'close' : 'none';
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

function base64UrlEncode(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Signs the 9-minute RS256 app JWT GitHub requires before it issues an installation token.
 * @throws when the key is the PKCS#1 file GitHub downloads; README.md converts it to PKCS#8.
 */
export async function createAppJwt({ clientId, privateKeyPem, nowMs = Date.now }) {
  if (!clientId) throw new Error('GITHUB_APP_CLIENT_ID is not set.');
  if (privateKeyPem.includes('BEGIN RSA PRIVATE KEY')) {
    throw new Error('GITHUB_APP_PRIVATE_KEY is PKCS#1; store the PKCS#8 form (README.md).');
  }
  if (!privateKeyPem.includes('BEGIN PRIVATE KEY')) {
    throw new Error('GITHUB_APP_PRIVATE_KEY is not set.');
  }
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
    await response.body?.cancel();
    throw new Error(`GitHub ${method} ${path.split('?')[0]} failed: HTTP ${response.status}`);
  }
  return response.json();
}

/**
 * Authenticates as the GitHub App's installation, narrowed to Issues on one repository. The
 * issue author is then `<app>[bot]`, so assigning the owner notifies them; a token of the owner's
 * own account would not, because GitHub never notifies people about their own activity.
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

/** Lists only the app's own issues, newest first, so the lookup stays one small page. */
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

function describeSite(url, site, result) {
  const status = result.status === null ? 'no response' : `HTTP ${result.status}`;
  const state = site.up ? 'passing' : 'failing';
  return `- ${url}: ${state} since ${new Date(site.since).toISOString()} (last check: ${status}, ${result.reason}).`;
}

export function incidentBody({ config, sites, results, checkedAt }) {
  return [
    config.marker,
    `A public site failed every check for at least ${config.outageMinutes} minutes, probed once a minute from Cloudflare's edge.`,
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

async function openIncident({ github, config, stored, body }) {
  const update = { title: config.title, body, state: 'open', assignees: [config.assignee] };
  let issue = null;
  if (stored?.key === config.incidentKey && Number.isSafeInteger(stored.number)) {
    issue = await github.repo('GET', `/issues/${stored.number}`);
  }
  issue ??= await findIncident(github, config.marker);
  if (issue) {
    await github.repo('PATCH', `/issues/${issue.number}`, update);
    return { key: config.incidentKey, number: issue.number, open: true };
  }
  try {
    const created = await github.repo('POST', '/issues', update);
    if (!Number.isSafeInteger(created?.number))
      throw new Error('GitHub returned an invalid issue.');
    return { key: config.incidentKey, number: created.number, open: true };
  } catch (error) {
    // Never retry a POST whose response may have been lost; look for what it created instead.
    const recovered = await findIncident(github, config.marker);
    if (recovered?.state === 'open') {
      return { key: config.incidentKey, number: recovered.number, open: true };
    }
    throw error;
  }
}

async function closeIncident({ github, stored, recoveredSince, checkedAt }) {
  const issue = await github.repo('GET', `/issues/${stored.number}`);
  await github.repo('PATCH', `/issues/${stored.number}`, {
    state: 'closed',
    state_reason: 'completed',
    body: `${issue.body ?? ''}\n\nRecovered: every site passed from ${recoveredSince} to ${checkedAt}.`,
  });
  return { ...stored, open: false };
}

/**
 * One monitor step: probe, persist the per-site state, then open or close the incident. Site
 * state is saved before any GitHub call, so a GitHub failure delays the issue by a minute
 * instead of restarting the outage clock.
 */
export async function runOutageCheck({ storage, env, fetchImpl = fetch, nowMs = Date.now }) {
  const config = readConfig(env);
  const previous = (await storage.get(STATE_KEY)) ?? { sites: {}, incident: null };
  const probed = await Promise.all(
    config.siteUrls.map(async (url) => [url, await probeSite(url, { fetchImpl, nowMs })]),
  );
  const results = Object.fromEntries(probed);
  const checkedAtMs = nowMs();
  const checkedAt = new Date(checkedAtMs).toISOString();
  const evaluation = evaluateSites({
    previous,
    results,
    nowMs: checkedAtMs,
    outageMs: config.outageMs,
    recoveryMs: config.recoveryMs,
  });
  let state = { ...previous, sites: evaluation.sites };
  if (evaluation.sitesChanged) await storage.put(STATE_KEY, state);
  const summary = {
    checkedAt,
    action: evaluation.action,
    results,
    incident: state.incident ?? null,
  };
  if (evaluation.action === 'none') return { ok: true, ...summary };

  try {
    const github = await createGitHubClient({ config, fetchImpl, nowMs });
    const incident =
      evaluation.action === 'open'
        ? await openIncident({
            github,
            config,
            stored: previous.incident,
            body: incidentBody({ config, sites: evaluation.sites, results, checkedAt }),
          })
        : await closeIncident({
            github,
            stored: previous.incident,
            recoveredSince: new Date(
              Math.max(...Object.values(evaluation.sites).map((site) => site.since)),
            ).toISOString(),
            checkedAt,
          });
    state = { ...state, incident };
    await storage.put(STATE_KEY, state);
    return { ok: true, ...summary, incident };
  } catch (error) {
    return { ok: false, ...summary, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Holds the monitor state. A Durable Object rather than Workers KV: KV reads can lag a write by
 * up to a minute across locations, which would keep restarting the outage clock. Only this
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

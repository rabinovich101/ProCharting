#!/usr/bin/env node
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const INCIDENT_MARKER = '<!-- procharts-domain-registration:v1 -->';
/** Ends an episode: written only in the "Recovered" comment. */
export const EPISODE_RESET_MARKER = '<!-- procharts-domain-registration:reset -->';
const STAGE_MARKER_PATTERN = /<!-- procharts-domain-registration:stage=([a-z0-9_]+) -->/g;
const ISSUE_AUTHOR = 'github-actions[bot]';
const RUNBOOK_PATH = 'docs/runbooks/domain-expiry.md';
const DEFAULT_DOMAIN = 'thefiscalwire.com';
const DEFAULT_NAMESERVERS = 'ben.ns.cloudflare.com,itzel.ns.cloudflare.com';
const DAY_MS = 86_400_000;
export const RENEWAL_LEAD_DAYS = 30;

/** Expiry stages from least to most severe; each one is announced once per incident episode. */
const EXPIRY_STAGES = [
  { name: 'days_30', days: 30, label: '30 days or fewer until the registration expires' },
  { name: 'days_14', days: 14, label: '14 days or fewer until the registration expires' },
  { name: 'days_7', days: 7, label: '7 days or fewer until the registration expires' },
  { name: 'days_3', days: 3, label: '3 days or fewer until the registration expires' },
  { name: 'days_1', days: 1, label: '1 day or less until the registration expires' },
  { name: 'expired', days: 0, label: 'the registration has expired' },
];
const DELEGATION_STAGE = {
  name: 'delegation_changed',
  label: 'the registry nameservers differ from the expected Cloudflare pair',
};

function normalizeHostname(name) {
  return name.trim().toLowerCase().replace(/\.$/, '');
}

/**
 * Read the registry's own record. Any answer that lacks the expiration date or the nameservers
 * throws, so one unreadable response can neither open nor close the incident.
 */
export async function fetchRegistration({ domain, fetchImpl = fetch, timeoutMs = 15_000 }) {
  const url = `https://rdap.verisign.com/com/v1/domain/${domain}`;
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/rdap+json' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error(`RDAP ${url} answered HTTP ${response.status}.`);
  }
  const record = await response.json();
  const expiration = Array.isArray(record?.events)
    ? record.events.find((event) => event?.eventAction === 'expiration')
    : undefined;
  const expiresMs = Date.parse(expiration?.eventDate ?? '');
  if (!Number.isFinite(expiresMs)) {
    throw new Error(`RDAP ${url} has no readable expiration event.`);
  }
  const nameservers = Array.isArray(record?.nameservers)
    ? record.nameservers.map((nameserver) => nameserver?.ldhName)
    : [];
  if (nameservers.length === 0 || nameservers.some((name) => typeof name !== 'string' || !name)) {
    throw new Error(`RDAP ${url} has no readable nameservers.`);
  }
  return {
    expiresAt: new Date(expiresMs).toISOString(),
    nameservers: [...new Set(nameservers.map(normalizeHostname))].sort(),
  };
}

/** Healthy needs both an expiry more than 30 days away and the expected delegation. */
export function assessRegistration({ registration, expectedNameservers, nowMs }) {
  const msLeft = Date.parse(registration.expiresAt) - nowMs;
  const expected = [...new Set(expectedNameservers.map(normalizeHostname))].sort();
  const delegationChanged =
    registration.nameservers.length !== expected.length ||
    registration.nameservers.some((name, index) => name !== expected[index]);
  const expiryStage =
    EXPIRY_STAGES.findLast((stage) => msLeft <= stage.days * DAY_MS)?.name ?? null;
  return {
    healthy: !expiryStage && !delegationChanged,
    expiresAt: registration.expiresAt,
    daysLeft: Math.ceil(msLeft / DAY_MS) || 0,
    expiryStage,
    delegationChanged,
    nameservers: registration.nameservers,
    expectedNameservers: expected,
  };
}

/**
 * Stages already announced in the current episode. The reset marker in the "Recovered" comment
 * starts a new episode, so the same issue announces every stage again the next year.
 */
export function announcedStages(comments) {
  const announced = new Set();
  for (const comment of comments) {
    if (comment?.user?.login !== ISSUE_AUTHOR || typeof comment.body !== 'string') continue;
    if (comment.body.includes(EPISODE_RESET_MARKER)) announced.clear();
    for (const match of comment.body.matchAll(STAGE_MARKER_PATTERN)) announced.add(match[1]);
  }
  return announced;
}

function stageRank(name) {
  return EXPIRY_STAGES.findIndex((stage) => stage.name === name);
}

/**
 * Pure decision. Only an expiry stage more severe than every announced one is new, so a first
 * run that finds the domain already expired posts one comment, not six. A hand-closed issue stays
 * closed until a new stage is due, and a recovery seen only after a hand close still ends the
 * episode, with a "Recovered" comment on the closed issue.
 */
export function planDomainIncident({ incident, comments, assessment }) {
  const isOpen = incident?.state === 'open';
  const announced = incident ? announcedStages(comments) : new Set();
  if (assessment.healthy) {
    if (isOpen) return { action: 'close', newStages: [] };
    return { action: announced.size > 0 ? 'reset' : 'none', newStages: [] };
  }
  const newStages = [];
  const announcedRank = Math.max(-1, ...[...announced].map(stageRank));
  if (assessment.expiryStage && stageRank(assessment.expiryStage) > announcedRank) {
    newStages.push(assessment.expiryStage);
  }
  if (assessment.delegationChanged && !announced.has(DELEGATION_STAGE.name)) {
    newStages.push(DELEGATION_STAGE.name);
  }
  if (incident && !isOpen && newStages.length === 0) return { action: 'none', newStages };
  const action = !incident ? 'create' : isOpen ? 'update' : 'reopen';
  return { action, newStages };
}

function describeExpiry(assessment) {
  return assessment.daysLeft > 0
    ? `${assessment.daysLeft} day${assessment.daysLeft === 1 ? '' : 's'} left`
    : 'already expired';
}

function incidentFacts({ domain, assessment, checkedAt, runUrl }) {
  return [
    `- Registry expiration: ${assessment.expiresAt} (${describeExpiry(assessment)} at ${checkedAt}).`,
    `- Registry nameservers: ${assessment.nameservers.join(', ')}.`,
    `- Expected nameservers: ${assessment.expectedNameservers.join(', ')}.`,
    `- Source: https://rdap.verisign.com/com/v1/domain/${domain}`,
    ...(runUrl ? [`- [Monitor run](${runUrl})`] : []),
  ];
}

function incidentBody({ domain, assessment, checkedAt, runUrl, repository }) {
  return [
    INCIDENT_MARKER,
    `The registration of \`${domain}\` needs attention. When it expires or its nameservers`,
    'leave Cloudflare, every site on the domain fails its TLS handshake.',
    '',
    ...incidentFacts({ domain, assessment, checkedAt, runUrl }),
    '',
    `Runbook: https://github.com/${repository}/blob/main/${RUNBOOK_PATH}`,
    '',
    `Healthy means more than ${RENEWAL_LEAD_DAYS} days to expiry and the expected nameservers.`,
    'This issue closes on the first check that sees both, and reopens if either fails again.',
  ].join('\n');
}

function stageComment({ newStages, assignee, domain, assessment, checkedAt, runUrl }) {
  const labels = newStages.map(
    (name) => [...EXPIRY_STAGES, DELEGATION_STAGE].find((stage) => stage.name === name).label,
  );
  return [
    `${assignee ? `@${assignee} ` : ''}\`${domain}\`: ${labels.join('; ')}.`,
    '',
    ...incidentFacts({ domain, assessment, checkedAt, runUrl }),
    '',
    ...newStages.map((name) => `<!-- procharts-domain-registration:stage=${name} -->`),
  ].join('\n');
}

function createGitHubClient({ repository, token, fetchImpl = fetch }) {
  return async (method, path, body) => {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'ProCharting-domain-monitor',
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

async function listPages(github, path, limit) {
  const items = [];
  for (let page = 1; page <= limit; page += 1) {
    const batch = await github('GET', `${path}per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new Error(`GitHub returned an invalid list for ${path}.`);
    items.push(...batch);
    if (batch.length < 100) return items;
  }
  throw new Error(`GitHub listing ${path} exceeded ${limit} pages.`);
}

/** REST listing, not search, so an issue created moments ago is already visible. */
export async function findDomainIncident(github) {
  for (let page = 1; page <= 100; page += 1) {
    const issues = await github(
      'GET',
      `/issues?state=all&sort=created&direction=desc&per_page=100&page=${page}`,
    );
    if (!Array.isArray(issues)) throw new Error('GitHub returned an invalid issue list.');
    const incident = issues.find(
      (issue) =>
        !issue.pull_request &&
        issue.user?.login === ISSUE_AUTHOR &&
        Number.isSafeInteger(issue.number) &&
        typeof issue.body === 'string' &&
        issue.body.includes(INCIDENT_MARKER),
    );
    if (incident) return incident;
    if (issues.length < 100) return null;
  }
  throw new Error(
    'Domain incident lookup exceeded its page limit; refusing to create a duplicate.',
  );
}

async function openIncident({ github, incident, title, body, assignee }) {
  const issue = { title, body, state: 'open', ...(assignee ? { assignees: [assignee] } : {}) };
  if (incident) {
    await github('PATCH', `/issues/${incident.number}`, issue);
    return incident.number;
  }
  try {
    const created = await github('POST', '/issues', issue);
    if (!Number.isSafeInteger(created?.number))
      throw new Error('GitHub returned an invalid issue.');
    return created.number;
  } catch (error) {
    // Never retry a POST whose response may have been lost; find what it may have created.
    const recovered = await findDomainIncident(github);
    if (recovered?.state === 'open') return recovered.number;
    throw error;
  }
}

/** Apply a plan from planDomainIncident. Stage comments are written last, after the issue is open. */
export async function applyDomainIncident({
  github,
  incident,
  plan,
  assessment,
  domain,
  repository,
  checkedAt,
  runUrl,
  assignee,
}) {
  if (plan.action === 'none') return { action: 'none', number: incident?.number ?? null };
  if (plan.action === 'close' || plan.action === 'reset') {
    // Comment first: its marker resets the announced stages even if the close itself fails.
    await github('POST', `/issues/${incident.number}/comments`, {
      body: [
        `Recovered at ${checkedAt}: \`${domain}\` expires ${assessment.expiresAt} (${describeExpiry(assessment)}) and uses the expected nameservers.`,
        ...(runUrl ? ['', `[Monitor run](${runUrl})`] : []),
        '',
        EPISODE_RESET_MARKER,
      ].join('\n'),
    });
    // A hand-closed issue only gets the comment, so the next episode announces every stage.
    if (plan.action === 'reset') return { action: 'reset', number: incident.number };
    await github('PATCH', `/issues/${incident.number}`, {
      state: 'closed',
      state_reason: 'completed',
    });
    return { action: 'closed', number: incident.number };
  }
  const body = incidentBody({ domain, assessment, checkedAt, runUrl, repository });
  let number = incident?.number ?? null;
  let action = 'unchanged';
  if (plan.action === 'update') {
    // Rewrite the body when a stage is new or the registry facts it states have changed.
    const factsCurrent =
      incident.body.includes(`Registry expiration: ${assessment.expiresAt} `) &&
      incident.body.includes(`Registry nameservers: ${assessment.nameservers.join(', ')}.`);
    if (plan.newStages.length > 0 || !factsCurrent) {
      await github('PATCH', `/issues/${number}`, { body });
      action = 'updated';
    }
  } else {
    number = await openIncident({
      github,
      incident,
      title: `[Domain] ${domain} registration needs attention`,
      body,
      assignee,
    });
    action = plan.action === 'create' ? 'created' : 'reopened';
  }
  if (plan.newStages.length > 0) {
    await github('POST', `/issues/${number}/comments`, {
      body: stageComment({
        newStages: plan.newStages,
        assignee,
        domain,
        assessment,
        checkedAt,
        runUrl,
      }),
    });
  }
  return { action, number };
}

function readSettings(env) {
  const domain = normalizeHostname(env.DOMAIN_REGISTRATION_DOMAIN || DEFAULT_DOMAIN);
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+com$/.test(domain)) {
    throw new Error('DOMAIN_REGISTRATION_DOMAIN must be a .com name (Verisign RDAP serves .com).');
  }
  const expectedNameservers = (env.DOMAIN_REGISTRATION_NAMESERVERS || DEFAULT_NAMESERVERS)
    .split(',')
    .map(normalizeHostname)
    .filter(Boolean);
  if (expectedNameservers.length === 0) {
    throw new Error('DOMAIN_REGISTRATION_NAMESERVERS must list at least one nameserver.');
  }
  const assignee = env.DOMAIN_REGISTRATION_ASSIGNEE?.trim() ?? '';
  if (assignee && !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(assignee)) {
    throw new Error('DOMAIN_REGISTRATION_ASSIGNEE must be a GitHub username.');
  }
  return { domain, expectedNameservers, assignee, dryRun: env.DOMAIN_REGISTRATION_DRY_RUN === '1' };
}

/**
 * Read the registry, then reconcile one issue. In dry run (DOMAIN_REGISTRATION_DRY_RUN=1) it
 * prints the decision and writes nothing; without a GitHub token it plans as if no issue exists.
 */
export async function runDomainMonitor({
  env = process.env,
  fetchImpl = fetch,
  nowMs = Date.now,
  log = console.log,
} = {}) {
  const { domain, expectedNameservers, assignee, dryRun } = readSettings(env);
  const repository = env.GITHUB_REPOSITORY ?? '';
  const token = env.GITHUB_TOKEN ?? '';
  const hasGitHub = /^[\w.-]+\/[\w.-]+$/.test(repository) && Boolean(token);
  if (!dryRun && !hasGitHub) {
    throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN with issues:write are required.');
  }
  // The registry is read before any GitHub call, so a failed read cannot touch the issue.
  const registration = await fetchRegistration({ domain, fetchImpl });
  const checkedMs = nowMs();
  const checkedAt = new Date(checkedMs).toISOString();
  const assessment = assessRegistration({ registration, expectedNameservers, nowMs: checkedMs });
  const github = hasGitHub ? createGitHubClient({ repository, token, fetchImpl }) : null;
  const incident = github ? await findDomainIncident(github) : null;
  const comments = incident
    ? await listPages(github, `/issues/${incident.number}/comments?`, 10)
    : [];
  const plan = planDomainIncident({ incident, comments, assessment });
  const runUrl = /^\d+$/.test(env.GITHUB_RUN_ID ?? '')
    ? `https://github.com/${repository}/actions/runs/${env.GITHUB_RUN_ID}`
    : '';
  const update = dryRun
    ? { action: `dry run, would ${plan.action}`, number: incident?.number ?? null }
    : await applyDomainIncident({
        github,
        incident,
        plan,
        assessment,
        domain,
        repository,
        checkedAt,
        runUrl,
        assignee,
      });
  const summary = [
    `Domain ${domain}: ${assessment.healthy ? 'healthy' : 'needs attention'}.`,
    `Expiration: ${assessment.expiresAt} (${describeExpiry(assessment)}); stage: ${assessment.expiryStage ?? 'none'}.`,
    `Nameservers: ${assessment.nameservers.join(', ')}; expected: ${assessment.expectedNameservers.join(', ')}; delegation_changed: ${assessment.delegationChanged}.`,
    `New stages: ${plan.newStages.join(', ') || 'none'}.`,
    `Incident: ${update.action}${update.number ? ` (#${update.number})` : ''}${github ? '' : ' (no GitHub token: planned as if no issue exists)'}.`,
  ].join('\n');
  log(summary);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  return { assessment, plan, incident: update };
}

// A readable registry exits 0 even when unhealthy: the issue is the alert, and a red run means
// the check itself could not read the registry or write the issue.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    await runDomainMonitor();
  } catch (error) {
    console.error(`Domain registration monitor failed: ${error.message}`);
    process.exitCode = 1;
  }
}

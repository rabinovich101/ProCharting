import { createHash } from 'node:crypto';
import type { Db } from '../../market-data/src/db.ts';
import { errorCategory, logQualityEvent } from './logger.ts';

interface IncidentGroup {
  group_key: string;
  source: string;
  kind: string;
  venue: string | null;
  count: number;
  samples: string[];
}

interface SavedIncident {
  group_key: string;
  issue_number: number;
  fingerprint: string;
  status: 'open' | 'closed';
}

interface GitHubIssue {
  number: number;
  body?: string | null;
  pull_request?: unknown;
}

const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
const markerFor = (key: string): string => `procharts-data-quality:${digest(key)}`;

export const validateGitHubRepository = (repository: string): void => {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error('DATA_QUALITY_GITHUB_REPOSITORY must be owner/repository.');
  }
};

export const buildIncidentBody = (group: IncidentGroup): string =>
  [
    `<!-- ${markerFor(group.group_key)} -->`,
    'The data-quality service detected an unresolved problem.',
    '',
    `Source: ${group.source}. Type: ${group.kind}. Venue: ${group.venue ?? 'all'}.`,
    `Affected checks: ${group.count}.`,
    '',
    'Examples (symbol / timeframe):',
    ...group.samples.map((sample) => `- ${sample}`),
    '',
    'This issue closes after the service verifies recovery. docs/runbooks/data-quality.md says which types repair themselves.',
    'Detailed comparisons, attempts, and repairs are retained in data_quality_issues and data_quality_events.',
  ].join('\n');

const requestGitHub = async (
  token: string,
  path: string,
  method = 'GET',
  body?: Record<string, unknown>,
  send: typeof fetch = fetch,
): Promise<unknown> => {
  const response = await send(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ProCharting-data-quality',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5_000),
    redirect: 'error',
  });
  if (!response.ok) {
    await response.body?.cancel();
    const error = new Error('GitHub issue synchronization failed.');
    error.name = `GitHubHttp${response.status}`;
    throw error;
  }
  return response.json();
};

const isIssue = (value: unknown): value is GitHubIssue =>
  typeof value === 'object' &&
  value !== null &&
  'number' in value &&
  typeof value.number === 'number' &&
  Number.isSafeInteger(value.number) &&
  value.number > 0;

/** Search recovers an issue after a successful create whose response/database write was lost. */
const findIncidentNumber = async (
  repository: string,
  token: string,
  key: string,
  send: typeof fetch,
): Promise<number | null> => {
  const marker = markerFor(key);
  const query = new URLSearchParams({
    q: `repo:${repository} is:issue in:body "${marker}"`,
    per_page: '100',
  });
  const value = await requestGitHub(
    token,
    `/search/issues?${query.toString()}`,
    'GET',
    undefined,
    send,
  );
  if (
    typeof value !== 'object' ||
    value === null ||
    !('items' in value) ||
    !Array.isArray(value.items)
  ) {
    throw new Error('InvalidGitHubSearch');
  }
  const items: unknown[] = value.items;
  for (const item of items) {
    if (
      isIssue(item) &&
      !item.pull_request &&
      typeof item.body === 'string' &&
      item.body.includes(`<!-- ${marker} -->`)
    )
      return item.number;
  }
  return null;
};

const saveIncident = async (db: Db, repository: string, saved: SavedIncident): Promise<void> => {
  await db.query(
    `insert into public.data_quality_github_issues
    (repository,group_key,issue_number,fingerprint,status) values ($1,$2,$3,$4,$5)
    on conflict (repository,group_key) do update set issue_number = excluded.issue_number,
      fingerprint = excluded.fingerprint, status = excluded.status, synced_at = now()`,
    [repository, saved.group_key, saved.issue_number, saved.fingerprint, saved.status],
  );
};

const syncIncident = async (
  db: Db,
  repository: string,
  token: string,
  group: IncidentGroup,
  previous: SavedIncident | undefined,
  send: typeof fetch,
): Promise<void> => {
  const body = buildIncidentBody(group);
  const fingerprint = digest(body);
  if (previous?.status === 'open' && previous.fingerprint === fingerprint) return;
  const number =
    previous?.issue_number ?? (await findIncidentNumber(repository, token, group.group_key, send));
  const issue = await requestGitHub(
    token,
    `/repos/${repository}/issues${number ? `/${number}` : ''}`,
    number ? 'PATCH' : 'POST',
    {
      title: `[Data quality] ${group.kind} (${group.venue ?? group.source})`,
      body,
      state: 'open',
    },
    send,
  );
  if (!isIssue(issue)) throw new Error('InvalidGitHubIssue');
  await saveIncident(db, repository, {
    group_key: group.group_key,
    issue_number: issue.number,
    fingerprint,
    status: 'open',
  });
  logQualityEvent('info', 'github_issue_synced', {
    group: group.group_key,
    issueNumber: issue.number,
  });
};

export const syncGitHubIssues = async (
  db: Db,
  repository: string,
  token: string,
  send: typeof fetch = fetch,
): Promise<void> => {
  if (!token) return;
  validateGitHubRepository(repository);
  const client = await db.connect();
  let locked = false;
  try {
    const lock = await client.query<{ locked: boolean }>(
      'select pg_try_advisory_lock(188654,8095) as locked',
    );
    locked = lock.rows[0]?.locked ?? false;
    if (locked) await syncIncidentGroups(db, repository, token, send);
  } finally {
    try {
      if (locked) await client.query('select pg_advisory_unlock(188654,8095)');
    } finally {
      client.release();
    }
  }
};

const syncIncidentGroups = async (
  db: Db,
  repository: string,
  token: string,
  send: typeof fetch,
): Promise<void> => {
  try {
    const groups =
      await db.query<IncidentGroup>(`select source || ':' || kind || ':' || coalesce(venue,'all') as group_key,
      source, kind, venue, count(*)::int as count,
      (array_agg(coalesce(symbol,'market') || ' / ' || coalesce(interval,'all') order by issue_key))[1:20] as samples
      from public.data_quality_issues where status = 'open' group by source, kind, venue`);
    const saved = await db.query<SavedIncident>(
      `select group_key,issue_number,fingerprint,status
      from public.data_quality_github_issues where repository = $1`,
      [repository],
    );
    const previous = new Map(saved.rows.map((row) => [row.group_key, row]));
    // A bounded batch protects the GitHub secondary write limit during first deployment.
    const changed = groups.rows
      .filter((group) => {
        const old = previous.get(group.group_key);
        return old?.status !== 'open' || old.fingerprint !== digest(buildIncidentBody(group));
      })
      .slice(0, 3);
    for (const group of changed)
      await syncIncident(db, repository, token, group, previous.get(group.group_key), send);
    const active = new Set(groups.rows.map((group) => group.group_key));
    for (const old of saved.rows
      .filter((row) => row.status === 'open' && !active.has(row.group_key))
      .slice(0, 3)) {
      await requestGitHub(
        token,
        `/repos/${repository}/issues/${old.issue_number}`,
        'PATCH',
        { state: 'closed', state_reason: 'completed' },
        send,
      );
      await saveIncident(db, repository, { ...old, status: 'closed' });
      logQualityEvent('info', 'github_issue_recovered', {
        group: old.group_key,
        issueNumber: old.issue_number,
      });
    }
  } catch (error) {
    logQualityEvent('error', 'github_sync_failed', { errorCategory: errorCategory(error) });
  }
};

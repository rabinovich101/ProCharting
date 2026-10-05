import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { readHealthTokenMutation } from '../lib/health-token-management.ts';
import {
  createHealthTokenStore,
  HealthTokenStoreUnavailableError,
  isHealthTokenId,
  parseCreateHealthTokenInput,
} from '../lib/health-token-store.ts';

const NOW = Date.parse('2026-10-05T12:00:00.000Z');
const config = { supabaseUrl: 'https://db.test', serviceRoleKey: 'private-service-key' };

type StoredRow = Record<string, unknown> & { id: string; token_hash: string };

const createDatabaseFixture = () => {
  const records = new Map<string, StoredRow>();
  const calls: { url: URL; body: Record<string, unknown> | undefined }[] = [];
  const fetcher = (async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? (JSON.parse(String(init.body)) as StoredRow) : undefined;
    calls.push({ url, body });
    assert.equal(url.origin, config.supabaseUrl);
    assert.equal(url.pathname, '/rest/v1/health_api_tokens');
    assert.equal(new Headers(init?.headers).get('apikey'), config.serviceRoleKey);
    assert.equal(
      new Headers(init?.headers).get('authorization'),
      `Bearer ${config.serviceRoleKey}`,
    );
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.redirect, 'error');
    assert.ok(init?.signal);
    const select = (row: StoredRow) =>
      Object.fromEntries(
        (url.searchParams.get('select') ?? '').split(',').map((column) => [column, row[column]]),
      );
    if (init?.method === 'POST') {
      assert.ok(body);
      const row = { last_used_at: null, revoked_at: null, ...body };
      records.set(row.id, row);
      return Response.json([select(row)]);
    }
    let rows = [...records.values()].filter((row) => {
      for (const [key, filter] of url.searchParams) {
        if (filter.startsWith('eq.') && row[key] !== filter.slice(3)) return false;
        if (filter === 'is.null' && row[key] !== null) return false;
        if (
          filter.startsWith('gt.') &&
          Date.parse(String(row[key])) <= Date.parse(filter.slice(3))
        ) {
          return false;
        }
      }
      return true;
    });
    if (init?.method === 'PATCH') {
      for (const row of rows) Object.assign(row, body);
    } else {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? rows.length);
      rows = rows.slice(offset, offset + limit);
    }
    return Response.json(rows.map(select));
  }) as typeof fetch;
  return { calls, fetcher, records };
};

test('creation persists only a digest and metadata while listing never exposes credential material', async () => {
  const fixture = createDatabaseFixture();
  const store = createHealthTokenStore({
    resolveConfig: () => config,
    fetcher: fixture.fetcher,
    now: () => NOW,
  });
  const created = await store.create({ name: ' Codex production ', expiresInDays: 30 });
  assert.match(created.secret, /^pch_[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/u);
  assert.equal(created.token.name, 'Codex production');
  assert.equal(created.token.expiresAt, '2026-11-04T12:00:00.000Z');
  assert.equal(created.token.lastUsedAt, null);
  assert.equal(created.token.revokedAt, null);
  const stored = fixture.records.get(created.token.id);
  assert.ok(stored);
  assert.equal(stored.token_hash, createHash('sha256').update(created.secret).digest('hex'));
  assert.ok(!JSON.stringify(stored).includes(created.secret));
  const listed = await store.list();
  assert.deepEqual(listed, [created.token]);
  assert.ok(!JSON.stringify(listed).includes(stored.token_hash));
  assert.ok(!JSON.stringify(listed).includes(created.secret));
  const second = await store.create({ name: 'Other client', expiresInDays: 90 });
  assert.notEqual(second.secret, created.secret);
  assert.notEqual(second.token.id, created.token.id);
});

test('shared storage enforces expiry, exact bearer secret and immediate revocation across app instances', async () => {
  const fixture = createDatabaseFixture();
  let now = NOW;
  const options = { resolveConfig: () => config, fetcher: fixture.fetcher, now: () => now };
  const firstInstance = createHealthTokenStore(options);
  const secondInstance = createHealthTokenStore(options);
  const created = await firstInstance.create({ name: 'Agent', expiresInDays: 30 });
  now += 1_000;
  assert.equal(await secondInstance.authenticate(created.secret), created.token.id);
  assert.equal((await firstInstance.list())[0].lastUsedAt, '2026-10-05T12:00:01.000Z');
  const alteredSecret = created.secret.slice(0, -1) + (created.secret.endsWith('A') ? 'B' : 'A');
  assert.equal(await secondInstance.authenticate(alteredSecret), null);
  const revoked = await firstInstance.revoke(created.token.id);
  assert.equal(revoked?.revokedAt, '2026-10-05T12:00:01.000Z');
  assert.equal(await secondInstance.authenticate(created.secret), null);
  now += 1_000;
  assert.deepEqual(await firstInstance.revoke(created.token.id), revoked);

  const expiring = await firstInstance.create({ name: 'Expires', expiresInDays: 30 });
  now = Date.parse(expiring.token.expiresAt) - 1;
  assert.equal(await secondInstance.authenticate(expiring.secret), expiring.token.id);
  now += 1;
  assert.equal(await secondInstance.authenticate(expiring.secret), null);
  assert.ok(
    fixture.calls.every(
      ({ url, body }) => !`${url}${JSON.stringify(body)}`.includes(created.secret),
    ),
  );
});

test('malformed secrets, IDs and creation inputs are rejected before database access', async () => {
  let calls = 0;
  const store = createHealthTokenStore({
    resolveConfig: () => config,
    fetcher: (async () => {
      calls += 1;
      throw new Error('must not fetch');
    }) as typeof fetch,
  });
  for (const secret of ['', 'Bearer token', 'pch_bad.secret', 'x'.repeat(1_000)]) {
    assert.equal(await store.authenticate(secret), null);
  }
  assert.equal(await store.revoke('../token'), null);
  assert.equal(calls, 0);
  for (const input of [
    null,
    [],
    {},
    { name: '', expiresInDays: 30 },
    { name: 'x'.repeat(81), expiresInDays: 30 },
    { name: 'new\nline', expiresInDays: 30 },
    { name: 'Valid', expiresInDays: 0 },
    { name: 'Valid', expiresInDays: '30' },
    { name: 'Valid', expiresInDays: 366 },
  ]) {
    assert.equal(parseCreateHealthTokenInput(input), null);
  }
  assert.deepEqual(parseCreateHealthTokenInput({ name: ' Client ', expiresInDays: 365 }), {
    name: 'Client',
    expiresInDays: 365,
  });
  assert.equal(isHealthTokenId('10000000-0000-4000-8000-000000000000'), true);
  assert.equal(isHealthTokenId('10000000-0000-1000-8000-000000000000'), false);
});

test('storage failures fail closed without returning provider errors or credentials', async () => {
  const validSecret = 'pch_10000000-0000-4000-8000-000000000000.' + 'A'.repeat(43);
  for (const fetcher of [
    (async () => {
      throw new Error('private-service-key from db.test');
    }) as typeof fetch,
    (async () =>
      Response.json({ message: 'private database info' }, { status: 500 })) as typeof fetch,
    (async () => Response.json({ id: 'not-an-array' })) as typeof fetch,
  ]) {
    const store = createHealthTokenStore({ resolveConfig: () => config, fetcher });
    await assert.rejects(store.authenticate(validSecret), (error: unknown) => {
      assert.ok(error instanceof HealthTokenStoreUnavailableError);
      assert.equal(error.message, 'Token storage is unavailable.');
      assert.ok(!JSON.stringify(error).includes(config.serviceRoleKey));
      return true;
    });
  }
  const missing = createHealthTokenStore({ resolveConfig: () => null });
  await assert.rejects(missing.list(), HealthTokenStoreUnavailableError);
});

test('listing fetches subsequent pages so tokens older than the database row cap remain manageable', async () => {
  const fixture = createDatabaseFixture();
  const store = createHealthTokenStore({
    resolveConfig: () => config,
    fetcher: fixture.fetcher,
    now: () => NOW,
  });
  for (let index = 0; index < 101; index += 1) {
    await store.create({ name: `Client ${index}`, expiresInDays: 30 });
  }
  assert.equal((await store.list()).length, 101);
  assert.equal(fixture.calls.at(-1)?.url.searchParams.get('offset'), '100');
});

const mutationRequest = (body: string, headers: Record<string, string> = {}) =>
  new Request('https://procharts.test/admin/health/tokens/data', {
    method: 'POST',
    headers: { Origin: 'https://procharts.test', 'Content-Type': 'application/json', ...headers },
    body,
  });

test('mutations require same origin and JSON content independent of cookie authentication', async () => {
  assert.deepEqual(await readHealthTokenMutation(mutationRequest('{"name":"client"}')), {
    ok: true,
    body: { name: 'client' },
  });
  for (const headers of [
    { Origin: 'https://attacker.test' },
    { Origin: '' },
    { Origin: 'null' },
    { 'Sec-Fetch-Site': 'cross-site' },
  ]) {
    assert.deepEqual(await readHealthTokenMutation(mutationRequest('{}', headers)), {
      ok: false,
      status: 403,
      error: 'Same-origin request required.',
    });
  }
  assert.deepEqual(
    await readHealthTokenMutation(mutationRequest('{}', { 'Content-Type': 'text/plain' })),
    {
      ok: false,
      status: 415,
      error: 'JSON request required.',
    },
  );
  assert.deepEqual(await readHealthTokenMutation(mutationRequest('{')), {
    ok: false,
    status: 400,
    error: 'Invalid JSON request.',
  });
});

test('streamed bodies enforce the byte limit even when content length lies', async () => {
  for (const headers of [
    {},
    { 'Content-Length': '1' },
    { 'Content-Length': '100000000000000000000' },
  ]) {
    assert.deepEqual(
      await readHealthTokenMutation(
        mutationRequest(JSON.stringify({ name: 'é'.repeat(600) }), headers),
      ),
      {
        ok: false,
        status: 413,
        error: 'Request body is too large.',
      },
    );
  }
});

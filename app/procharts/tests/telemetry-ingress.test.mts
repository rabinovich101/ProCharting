import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const state = {
  events: [] as unknown[],
  authorized: false,
  forwarded: true,
  rejectBrowser: false,
  mobileAttempts: 0,
  boundMobile: false,
  authCalls: 0,
  authThrows: false,
  admissionOptions: [] as {
    group: string;
    limit: number;
    concurrencyPerIp: number;
    leaseTtlMs: number;
    whenAddressUnknown: string;
  }[],
  releases: 0,
};
Object.assign(globalThis, { __telemetryIngressTest: state });
const mocks: Record<string, string> = {
  '@/lib/anonymous-rate-limit': `export async function admitAnonymousRequest(request, options){ const state = globalThis.__telemetryIngressTest; state.admissionOptions.push(options); const denied = options.group === 'browser-telemetry' ? state.rejectBrowser : state.boundMobile && ++state.mobileAttempts > options.limit; return denied ? {status:'rejected', response:new Response(null,{status:429})} : {status:'admitted', release:async()=>{state.releases++}}; }`,
  '@/lib/backtester-auth': `export async function verifyBacktesterToken(){ const state = globalThis.__telemetryIngressTest; state.authCalls++; if(state.authThrows) throw new Error('auth transport failed'); return state.authorized ? {userId:'never-upload-this'} : {response:new Response(null,{status:401})}; }`,
  '@/lib/telemetry-forwarder': `export async function forwardTelemetryEvent(event,id){ globalThis.__telemetryIngressTest.events.push({event,id}); return globalThis.__telemetryIngressTest.forwarded; }`,
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (mocks[specifier])
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`,
      };
    if (specifier.startsWith('@/'))
      return {
        shortCircuit: true,
        url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
      };
    return nextResolve(specifier, context);
  },
});
const { POST } = await import('../app/api/telemetry/route.ts');

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request('https://app.test/api/telemetry', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('browser ingestion requires same origin and drops untrusted fields', async () => {
  process.env.PROCHARTS_PUBLIC_ORIGIN = 'https://app.test';
  const body = {
    source: 'web-client',
    event: 'runtime_error',
    category: 'TypeError',
    route: '/chart/private-id?token=secret',
    message: 'secret',
    userId: 'secret',
  };
  assert.equal((await POST(request(body))).status, 403);
  assert.equal((await POST(request(body, { origin: 'https://evil.test' }))).status, 403);
  assert.equal((await POST(request(body, { origin: 'https://app.test' }))).status, 204);
  assert.ok(!JSON.stringify(state.events).includes('secret'));
  assert.ok(!JSON.stringify(state.events).includes('private-id'));
});

test('mobile verifies bearer identity while workflow and MCP require the dedicated ingest credential', async () => {
  const body = { source: 'mobile', event: 'heartbeat' };
  assert.equal((await POST(request(body))).status, 401);
  assert.equal((await POST(request(body, { authorization: 'Bearer rejected' }))).status, 401);
  state.authorized = true;
  assert.equal((await POST(request(body, { authorization: 'Bearer valid' }))).status, 204);
  assert.ok(!JSON.stringify(state.events).includes('never-upload-this'));
  process.env.PROCHARTS_ADMIN_PASSWORD = 'fixture-admin-password';
  delete process.env.OBSERVABILITY_INGEST_TOKEN;
  const token = createHash('sha256')
    .update('procharts-telemetry:fixture-admin-password')
    .digest('hex');
  const ci = { source: 'ci', event: 'workflow_completed', outcome: 'failure' };
  assert.equal((await POST(request(ci, { origin: 'https://app.test' }))).status, 401);
  assert.equal((await POST(request(ci, { authorization: `Bearer ${token}` }))).status, 204);
  assert.equal(
    (
      await POST(
        request(
          { source: 'mcp-client', event: 'tool_failed' },
          { authorization: `Bearer ${token}` },
        ),
      )
    ).status,
    204,
  );
});

test('ingestion bounds streamed bodies, refuses unknown categories and surfaces forwarding failures', async () => {
  assert.equal(
    (await POST(request('x'.repeat(4_097), { origin: 'https://app.test' }))).status,
    400,
  );
  assert.equal(
    (await POST(request({ source: 'app', event: 'heartbeat' }, { origin: 'https://app.test' })))
      .status,
    400,
  );
  state.forwarded = false;
  assert.equal(
    (
      await POST(
        request({ source: 'web-client', event: 'heartbeat' }, { origin: 'https://app.test' }),
      )
    ).status,
    503,
  );
});

test('anonymous malformed/browser floods cannot exhaust authenticated source budgets', async () => {
  state.forwarded = true;
  state.rejectBrowser = true;
  for (let index = 0; index < 305; index += 1) {
    assert.equal((await POST(request('invalid-json'))).status, 400);
  }
  assert.equal(
    (
      await POST(
        request({ source: 'web-client', event: 'heartbeat' }, { origin: 'https://app.test' }),
      )
    ).status,
    429,
  );
  const token = createHash('sha256')
    .update('procharts-telemetry:fixture-admin-password')
    .digest('hex');
  assert.equal(
    (
      await POST(
        request(
          { source: 'ci', event: 'workflow_completed', outcome: 'success' },
          { authorization: `Bearer ${token}` },
        ),
      )
    ).status,
    204,
  );
  assert.equal(
    (
      await POST(
        request({ source: 'mcp-client', event: 'heartbeat' }, { authorization: `Bearer ${token}` }),
      )
    ).status,
    204,
  );
  assert.equal(
    (
      await POST(
        request({ source: 'mobile', event: 'heartbeat' }, { authorization: 'Bearer valid' }),
      )
    ).status,
    204,
  );
  state.rejectBrowser = false;
  assert.ok(state.releases > 0);
});

test('mobile authentication attempts are bounded before Supabase without consuming CI or MCP capacity', async () => {
  state.boundMobile = true;
  state.mobileAttempts = 0;
  state.authorized = false;
  const authCalls = state.authCalls;
  const releases = state.releases;
  const body = { source: 'mobile', event: 'heartbeat' };
  try {
    for (let index = 0; index < 30; index += 1) {
      assert.equal((await POST(request(body, { authorization: 'Bearer forged' }))).status, 401);
    }
    assert.equal((await POST(request(body, { authorization: 'Bearer forged' }))).status, 429);
    assert.equal(state.authCalls - authCalls, 30);
    assert.equal(state.releases - releases, 30);
    const options = state.admissionOptions.at(-1)!;
    assert.equal(options.group, 'mobile-telemetry-auth');
    assert.equal(options.concurrencyPerIp, 2);
    assert.equal(options.whenAddressUnknown, 'share-bucket');
    assert.ok(options.leaseTtlMs >= 7_000);
    const token = createHash('sha256')
      .update('procharts-telemetry:fixture-admin-password')
      .digest('hex');
    for (const source of ['ci', 'mcp-client']) {
      const event = source === 'ci' ? 'workflow_completed' : 'heartbeat';
      assert.equal(
        (
          await POST(
            request(
              { source, event, outcome: 'success' },
              {
                authorization: `Bearer ${token}`,
              },
            ),
          )
        ).status,
        204,
      );
    }
  } finally {
    state.boundMobile = false;
    state.authorized = true;
  }
});

test('mobile authentication exceptions release admission leases', async () => {
  const releases = state.releases;
  state.authThrows = true;
  try {
    await assert.rejects(
      POST(request({ source: 'mobile', event: 'heartbeat' }, { authorization: 'Bearer valid' })),
      /auth transport failed/,
    );
    assert.equal(state.releases, releases + 1);
  } finally {
    state.authThrows = false;
  }
});

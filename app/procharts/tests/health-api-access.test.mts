import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const state = {
  authentication: { status: 'authenticated', tokenId: 'test-token-id' },
  tokenAdmission: 'acquired',
  rejectAnonymous: false,
  authenticationCalls: 0,
  anonymousReleases: 0,
  tokenReleases: 0,
  admissions: [] as unknown[],
};
Object.assign(globalThis, { __healthApiAccessTest: state });
const modules: Record<string, string> = {
  '@/lib/health-token-auth': `export async function authenticateHealthToken() {
    const state = globalThis.__healthApiAccessTest;
    state.authenticationCalls++;
    return state.authentication;
  }`,
  '@/lib/anonymous-rate-limit': `export async function admitAnonymousRequest() {
    const state = globalThis.__healthApiAccessTest;
    return state.rejectAnonymous
      ? {status:'rejected', response:Response.json({error:'Rate limited'},{status:429})}
      : {status:'admitted', release:async()=>{state.anonymousReleases++;}};
  }`,
  '@/lib/distributed-admission': `export const distributedAdmission = {acquire:async(request)=>{
    const state = globalThis.__healthApiAccessTest;
    state.admissions.push(request);
    return state.tokenAdmission === 'acquired'
      ? {status:'acquired', release:async()=>{state.tokenReleases++;}}
      : {status:state.tokenAdmission};
  }};`,
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (modules[specifier])
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`,
      };
    if (specifier.startsWith('@/'))
      return {
        shortCircuit: true,
        url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
      };
    return nextResolve(specifier, context);
  },
});
const { authorizeHealthRead, protectHealthResponse } = await import(
  '../features/health/server/health-api-access.ts'
);

test('health read authorization fails closed and admits by token identity only after authentication', async () => {
  const request = new Request('http://localhost/api/observability');
  state.rejectAnonymous = true;
  const limited = await authorizeHealthRead(request);
  assert.equal(limited?.status, 429);
  assert.match(limited?.headers.get('Cache-Control') ?? '', /no-store/);
  assert.equal(state.authenticationCalls, 0);
  state.rejectAnonymous = false;
  state.authentication.status = 'unauthorized';
  const unauthorized = await authorizeHealthRead(request);
  assert.equal(unauthorized?.status, 401);
  assert.equal(unauthorized?.headers.get('WWW-Authenticate'), 'Bearer realm="health"');
  assert.equal(state.admissions.length, 0);
  state.authentication.status = 'unavailable';
  assert.equal((await authorizeHealthRead(request))?.status, 503);
  assert.equal(state.admissions.length, 0);
  state.authentication.status = 'authenticated';
  assert.equal(await authorizeHealthRead(request), null);
  assert.deepEqual(state.admissions[0], {
    group: 'health-token-read',
    leaseTtlMs: 60_000,
    concurrency: [],
    rates: [{ identity: 'test-token-id', scope: 'token', limit: 60, windowMs: 60_000 }],
  });
  assert.equal(state.tokenReleases, 1);
  state.tokenAdmission = 'denied';
  const tokenLimited = await authorizeHealthRead(request);
  assert.equal(tokenLimited?.status, 429);
  assert.equal(tokenLimited?.headers.get('Retry-After'), '60');
  state.tokenAdmission = 'unavailable';
  assert.equal((await authorizeHealthRead(request))?.status, 503);
  assert.equal(state.anonymousReleases, 5);
});

test('MCP transport error responses retain existing Vary and cannot be cached', () => {
  const response = protectHealthResponse(
    Response.json({ error: 'invalid' }, { status: 400, headers: { Vary: 'Accept' } }),
  );
  assert.equal(response.status, 400);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(response.headers.get('Vary'), 'Accept, Authorization');
});

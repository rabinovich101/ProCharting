import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GET } from '../app/auth/mobile-callback/route.ts';

const state = 'a1'.repeat(32);
const code = 'f7e68c89-50ad-4216-9048-2b53258e0555';
const request = (query: string): Request =>
  new Request(`https://charts.example.test/auth/mobile-callback?${query}`);

test('native callback relays only the PKCE code and state to the fixed app URL', () => {
  const response = GET(request(`state=${state}&code=${code}`));
  assert.equal(response.status, 302);
  const target = new URL(response.headers.get('location')!);
  assert.ok(response.headers.get('location')?.endsWith('#'));
  assert.equal(
    `${target.protocol}//${target.host}${target.pathname}`,
    'procharting://auth/callback',
  );
  assert.deepEqual(Object.fromEntries(target.searchParams), { state, code });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
});

test('provider denial returns to the app without forwarding descriptive provider data', () => {
  const response = GET(
    request(
      `state=${state}&error=access_denied&error_code=provider_error&error_description=Private+detail`,
    ),
  );
  assert.equal(response.status, 302);
  assert.ok(response.headers.get('location')?.endsWith('#'));
  const target = new URL(response.headers.get('location')!);
  assert.deepEqual(Object.fromEntries(target.searchParams), { state, error: 'access_denied' });
});

test('native callback rejects missing, ambiguous, injected and token-bearing results', async () => {
  const invalid = [
    `code=${code}`,
    `state=short&code=${code}`,
    `state=${state.toUpperCase()}&code=${code}`,
    `state=${state}`,
    `state=${state}&code=`,
    `state=${state}&code=${code}&code=another`,
    `state=${state}&state=${state}&code=${code}`,
    `state=${state}&code=${code}&error=access_denied`,
    `state=${state}&code=${code}&error_description=unexpected`,
    `state=${state}&code=${code}&redirect_to=https://attacker.example`,
    `state=${state}&access_token=private&refresh_token=private`,
    `state=${state}&code=${code}&access_token=private`,
    `state=${state}&code=%0d%0aLocation%3Aevil`,
    `state=${state}&error=%3Cscript%3E`,
    `state=${state}&error=access_denied&error_code=bad%0acode`,
    `state=${state}&code=${'a'.repeat(2049)}`,
  ];
  for (const query of invalid) {
    const response = GET(request(query));
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.text()).includes('private'), false);
  }
});

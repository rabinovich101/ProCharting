import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createUnsubscribeToken,
  isValidUnsubscribeToken,
  readUnsubscribeParams,
  unsubscribeChartAlert,
} from '../lib/chart-alert-unsubscribe.ts';

const SECRET = 'u'.repeat(32);
const ALERT_ID = '30000000-0000-4000-8000-000000000001';
// Pinned in services/alerts/tests/units.test.mts too: the service makes the token, the app checks it.
const TOKEN = 'CzF6pgy2K7fWLtiz_VYWo1e4UGXD6pxVhQg9vQzuL1I';
const CONFIG = { secret: SECRET, supabaseUrl: 'http://kong.test/', serviceRoleKey: 'service-key' };

test('the token is the one services/alerts puts in the email', () => {
  assert.equal(createUnsubscribeToken(SECRET, ALERT_ID), TOKEN);
  assert.equal(isValidUnsubscribeToken(SECRET, ALERT_ID, TOKEN), true);
  assert.equal(isValidUnsubscribeToken(SECRET, ALERT_ID, `${TOKEN}x`), false);
  assert.equal(isValidUnsubscribeToken(SECRET, '30000000-0000-4000-8000-000000000002', TOKEN), false);
});

test('a valid link calls the service-role function once and reports success', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response('true', { status: 200 });
  }) as typeof fetch;
  const result = await unsubscribeChartAlert({ alertId: ALERT_ID, token: TOKEN }, CONFIG, fetchImpl);
  assert.deepEqual(result, { status: 200, body: { ok: true, message: 'Emails for this alert are off.' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'http://kong.test/rest/v1/rpc/unsubscribe_chart_alert_email');
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer service-key');
  assert.equal(headers.apikey, 'service-key');
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { p_alert_id: ALERT_ID });
});

test('a bad link never reaches the database', async () => {
  const fetchImpl = (async () => {
    throw new Error('must not be called');
  }) as typeof fetch;
  assert.equal((await unsubscribeChartAlert({ alertId: ALERT_ID, token: 'nope' }, CONFIG, fetchImpl)).status, 403);
  assert.equal(
    (await unsubscribeChartAlert({ alertId: "1' or 1=1", token: TOKEN }, CONFIG, fetchImpl)).status,
    400,
  );
  assert.equal((await unsubscribeChartAlert({ alertId: null, token: null }, CONFIG, fetchImpl)).status, 400);
  assert.equal(
    (await unsubscribeChartAlert({ alertId: ALERT_ID, token: TOKEN }, { ...CONFIG, secret: 'short' }, fetchImpl)).status,
    503,
  );
  assert.equal(
    (await unsubscribeChartAlert({ alertId: ALERT_ID, token: TOKEN }, { ...CONFIG, serviceRoleKey: null }, fetchImpl))
      .status,
    503,
  );
});

test('a missing alert is 404; a database failure is 502', async () => {
  const answer = (status: number, body: string) =>
    (async () => new Response(body, { status })) as typeof fetch;
  assert.equal((await unsubscribeChartAlert({ alertId: ALERT_ID, token: TOKEN }, CONFIG, answer(200, 'false'))).status, 404);
  assert.equal((await unsubscribeChartAlert({ alertId: ALERT_ID, token: TOKEN }, CONFIG, answer(500, '{}'))).status, 502);
  const offline = (async () => {
    throw new TypeError('fetch failed');
  }) as typeof fetch;
  assert.equal((await unsubscribeChartAlert({ alertId: ALERT_ID, token: TOKEN }, CONFIG, offline)).status, 502);
});

test('the link is read from the query (one-click) or a form body', async () => {
  assert.deepEqual(
    await readUnsubscribeParams(
      new Request(`https://tradingvoo.com/api/alerts/unsubscribe?alert=${ALERT_ID}&token=${TOKEN}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click',
      }),
    ),
    { alertId: ALERT_ID, token: TOKEN },
  );
  assert.deepEqual(
    await readUnsubscribeParams(
      new Request('https://tradingvoo.com/api/alerts/unsubscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: `alert=${ALERT_ID}&token=${TOKEN}`,
      }),
    ),
    { alertId: ALERT_ID, token: TOKEN },
  );
});

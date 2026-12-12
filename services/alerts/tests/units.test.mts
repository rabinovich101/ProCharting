import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildChartUrl,
  buildUnsubscribeUrl,
  createUnsubscribeToken,
  escapeHtml,
  renderAlertEmail,
  sendAlertEmail,
} from '../src/email.ts';
import { parseAlertRow, readsOnlyPriceAndVolume, type AlertRow } from '../src/evaluate.ts';
import { retryDelayMinutes } from '../src/sender.ts';
import { buildCandleUrl, fetchLatestBar, parseLatestBar } from '../src/sources.ts';
import { resolveCandleRoute } from '../src/venues.ts';

const definition = (overrides: Record<string, unknown> = {}) => ({
  version: 1,
  symbol: 'STOCK:AAPL',
  exchange: 'NASDAQ',
  interval: '1d',
  currency: 'USD',
  conditions: [
    {
      kind: 'comparison',
      source: { id: 'price.close', label: 'Price', kind: 'price' },
      operator: 'crossing-up',
      comparator: { kind: 'value', value: 100 },
    },
  ],
  trigger: 'every-time',
  expiration: 'open-ended',
  expiresAt: null,
  schedule: { kind: 'always' },
  notifications: {
    browser: false,
    inApp: true,
    sound: { enabled: false, cadence: 'once' },
    webhookUrl: null,
    email: true,
    alternativeEmail: false,
  },
  name: 'AAPL above 100',
  message: '{{ticker}} closed at {{close}}',
  createdAt: Date.UTC(2026, 11, 1),
  ...overrides,
});

const row = (overrides: Partial<AlertRow> = {}): AlertRow => ({
  id: '00000000-0000-4000-8000-000000000001',
  client_id: 'alert:one',
  definition: definition(),
  time_zone: 'UTC',
  paused: false,
  client_updated_at: new Date(Date.UTC(2026, 11, 2)),
  trigger_count: '0',
  last_triggered_at: null,
  ...overrides,
});

test('venue routes match the chart: prefixes, crypto default, derived series', () => {
  assert.deepEqual(resolveCandleRoute('BTCUSDT'), { endpoint: '/api/binance', symbol: 'BTCUSDT', lake: false });
  assert.deepEqual(resolveCandleRoute('BYBIT:ETHUSDT'), { endpoint: '/api/bybit', symbol: 'ETHUSDT', lake: false });
  assert.deepEqual(resolveCandleRoute('BYBIT_FUTURES:BTCUSDT'), {
    endpoint: '/api/bybit?category=linear',
    symbol: 'BTCUSDT',
    lake: false,
  });
  assert.deepEqual(resolveCandleRoute('STOCK:AAPL'), { endpoint: '/api/stocks', symbol: 'AAPL', lake: true });
  assert.deepEqual(resolveCandleRoute('INDEX:^GSPC'), { endpoint: '/api/stocks', symbol: '^GSPC', lake: true });
  assert.deepEqual(resolveCandleRoute('FOREX:EURUSD=X'), { endpoint: '/api/stocks', symbol: 'EURUSD=X', lake: true });
  assert.equal(resolveCandleRoute('INDEX:S5FI'), null, 'market breadth is derived');
  assert.equal(resolveCandleRoute('BTCUSDT/ETHUSDT'), null, 'a ratio expression is derived');
  assert.equal(resolveCandleRoute('STOCK:'), null);
});

test('the candle URL is the one the chart requests, with the route query kept', () => {
  assert.equal(
    buildCandleUrl('https://app.test', { endpoint: '/api/bybit?category=linear', symbol: 'BTCUSDT', lake: false }, '1h'),
    'https://app.test/api/bybit?category=linear&symbol=BTCUSDT&interval=1h&limit=2',
  );
});

test('the newest bar is read from string or number tuples', () => {
  assert.deepEqual(
    parseLatestBar([
      ['1000', '1', '2', '0.5', '1.5', '10'],
      [2000, 1.5, 3, 1, 2.5, 20, 'extra'],
    ]),
    { time: 2000, open: 1.5, high: 3, low: 1, close: 2.5, volume: 20 },
  );
  assert.equal(parseLatestBar([]), null);
  assert.equal(parseLatestBar([[1000, 'x', 2, 1, 1, 1]]), null);
});

test('a lake series counts only when confirmed; crypto unless it opts out', async () => {
  const respond = (header: string | null) => async () =>
    new Response(JSON.stringify([[1000, 1, 2, 1, 1.5, 3]]), {
      headers: header === null ? {} : { 'x-candle-confirmed': header },
    });
  const stock = { endpoint: '/api/stocks', symbol: 'AAPL', lake: true };
  const crypto = { endpoint: '/api/binance', symbol: 'BTCUSDT', lake: false };
  assert.equal((await fetchLatestBar(respond('true'), 'http://a', stock, '1d', 1000)).ok, true);
  assert.deepEqual(await fetchLatestBar(respond(null), 'http://a', stock, '1d', 1000), {
    ok: false,
    reason: 'unconfirmed',
  });
  assert.equal((await fetchLatestBar(respond(null), 'http://a', crypto, '1d', 1000)).ok, true);
  assert.deepEqual(await fetchLatestBar(respond('false'), 'http://a', crypto, '1d', 1000), {
    ok: false,
    reason: 'unconfirmed',
  });
  assert.deepEqual(
    await fetchLatestBar(async () => new Response('', { status: 503 }), 'http://a', crypto, '1d', 1000),
    { ok: false, reason: 'failed' },
  );
});

test('an alert is watched whatever its notifications', () => {
  const toastOnly = definition({
    notifications: { ...definition().notifications, email: false, sound: { enabled: true, cadence: 'once' } },
  });
  const parsed = parseAlertRow(row({ definition: toastOnly }));
  assert.ok(parsed);
  assert.equal(parsed.alert.notifications.email, false);
  assert.equal(parsed.route.symbol, 'AAPL');
});

test('an alert that reads an indicator line is skipped whole', () => {
  const parsed = parseAlertRow(row());
  assert.ok(parsed);
  assert.equal(readsOnlyPriceAndVolume(parsed.alert), true);
  assert.equal(parsed.route.symbol, 'AAPL');

  const withIndicator = definition({
    conditions: [
      ...definition().conditions,
      {
        kind: 'comparison',
        source: { id: 'indicator:rsi:abc:0', label: 'RSI · RSI', kind: 'indicator', indicatorId: 'rsi-1', lineIndex: 0 },
        operator: 'greater-than',
        comparator: { kind: 'value', value: 70 },
      },
    ],
  });
  assert.equal(parseAlertRow(row({ definition: withIndicator })), null);

  const priceAgainstIndicator = definition({
    conditions: [
      {
        kind: 'comparison',
        source: { id: 'price.close', label: 'Price', kind: 'price' },
        operator: 'crossing',
        comparator: { kind: 'source', sourceId: 'indicator:sma:abc:0' },
      },
    ],
  });
  assert.equal(parseAlertRow(row({ definition: priceAgainstIndicator })), null);
  assert.equal(parseAlertRow(row({ definition: definition({ symbol: 'INDEX:S5FI' }) })), null);
  assert.equal(parseAlertRow(row({ definition: { symbol: 7 } })), null);
});

test('the unsubscribe token matches the value the app checks', () => {
  // The same literal is pinned in app/procharts/tests/chart-alert-unsubscribe.test.mts.
  assert.equal(
    createUnsubscribeToken('u'.repeat(32), '30000000-0000-4000-8000-000000000001'),
    'CzF6pgy2K7fWLtiz_VYWo1e4UGXD6pxVhQg9vQzuL1I',
  );
});

test('the unsubscribe token is stable, alert-bound and secret-bound', () => {
  const secret = 's'.repeat(32);
  const token = createUnsubscribeToken(secret, 'a1');
  assert.equal(token, createUnsubscribeToken(secret, 'a1'));
  assert.notEqual(token, createUnsubscribeToken(secret, 'a2'));
  assert.notEqual(token, createUnsubscribeToken('t'.repeat(32), 'a1'));
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(
    buildUnsubscribeUrl('https://tradingvoo.com', secret, 'a1'),
    `https://tradingvoo.com/api/alerts/unsubscribe?alert=a1&token=${token}`,
  );
});

test('an email escapes everything the user wrote and carries both links', () => {
  const email = renderAlertEmail(
    {
      eventId: 'e1',
      alertId: 'a1',
      triggeredAt: new Date(Date.UTC(2026, 11, 7, 14, 30, 5)),
      alertName: '<b>Breakout</b>',
      symbol: 'STOCK:AAPL',
      interval: '1d',
      conditionSummary: 'Price Crossing Up 100',
      message: `<script>alert(1)</script> & "quotes" ${'x'.repeat(3_000)}`,
    },
    {
      chartUrl: buildChartUrl('https://tradingvoo.com', 'STOCK:AAPL'),
      unsubscribeUrl: 'https://tradingvoo.com/api/alerts/unsubscribe?alert=a1&token=t',
    },
  );
  assert.equal(email.subject, 'Alert: <b>Breakout</b>');
  assert.equal(email.html.includes('<script>'), false);
  assert.equal(email.html.includes('<b>Breakout</b>'), false);
  assert.ok(email.html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;'));
  assert.ok(email.text.includes('Triggered: 2026-12-07 14:30:05 UTC'));
  assert.ok(email.text.includes('https://tradingvoo.com/?symbol=STOCK%3AAAPL'));
  assert.ok(email.html.includes('alert=a1&amp;token=t'));
  assert.ok(email.text.length < 2_600, 'the message is cut to 2,000 characters');
  assert.equal(escapeHtml(`'`), '&#39;');
});

test('a send maps Resend answers to sent, retry or rejected, with the idempotency key', async () => {
  const requests: RequestInit[] = [];
  const reply = (status: number, body: unknown) => async (_url: string, init?: RequestInit) => {
    requests.push(init!);
    return new Response(JSON.stringify(body), { status });
  };
  const request = {
    apiKey: 're_test',
    from: 'TradingVoo <alerts@tradingvoo.com>',
    to: 'user@example.com',
    email: { subject: 's', text: 't', html: '<p>h</p>' },
    unsubscribeUrl: 'https://tradingvoo.com/u',
    idempotencyKey: 'alert-event/e1',
    timeoutMs: 1000,
  };
  assert.deepEqual(await sendAlertEmail(reply(200, { id: 'msg_1' }), request), {
    kind: 'sent',
    providerId: 'msg_1',
  });
  const headers = requests[0]!.headers as Record<string, string>;
  assert.equal(headers['Idempotency-Key'], 'alert-event/e1');
  assert.equal(headers.Authorization, 'Bearer re_test');
  const body = JSON.parse(String(requests[0]!.body)) as { to: string[]; headers: Record<string, string> };
  assert.deepEqual(body.to, ['user@example.com']);
  assert.equal(body.headers['List-Unsubscribe'], '<https://tradingvoo.com/u>');
  assert.equal(body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');

  assert.equal((await sendAlertEmail(reply(409, { name: 'concurrent_idempotent_requests' }), request)).kind, 'retry');
  assert.equal((await sendAlertEmail(reply(429, {}), request)).kind, 'retry');
  assert.equal((await sendAlertEmail(reply(503, {}), request)).kind, 'retry');
  assert.deepEqual(await sendAlertEmail(reply(422, { name: 'validation_error' }), request), {
    kind: 'rejected',
    error: 'HTTP 422 validation_error',
  });
  assert.equal(
    (await sendAlertEmail(async () => { throw new TypeError('fetch failed'); }, request)).kind,
    'retry',
  );
});

test('retries back off and stay well inside the 24 hours an idempotency key lives', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map(retryDelayMinutes), [1, 2, 5, 10, 20, 30, 30]);
});

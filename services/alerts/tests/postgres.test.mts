import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { createDb, type Db } from '../../market-data/src/db.ts';
import { AlertEvaluator } from '../src/evaluate.ts';
import { runSenderCycle, type SenderOptions } from '../src/sender.ts';
import type { FetchLike } from '../src/sources.ts';

const databaseUrl = process.env.ALERTS_TEST_DATABASE_URL;
const MIGRATIONS = [
  '055_chart_alerts.sql',
  '059_chart_alert_unsubscribe_and_trigger_raise.sql',
].map((name) => new URL(`../../../infra/supabase/migrations/${name}`, import.meta.url));
const USER_ID = '10000000-0000-4000-8000-000000000001';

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
  createdAt: Date.now() - 60_000,
  ...overrides,
});

const prepare = async (db: Db): Promise<void> => {
  await db.query(`
    do $$
    begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
    end $$;
    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    create or replace function auth.uid() returns uuid language sql stable as $fn$
      select coalesce(
        nullif(current_setting('request.jwt.claim.sub', true), ''),
        (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
      )::uuid
    $fn$;
  `);
  for (const migration of MIGRATIONS) await db.query(readFileSync(migration, 'utf8'));
  await db.query(`truncate public.chart_alert_email_outbox, public.chart_alert_events,
                           public.chart_alerts, auth.users cascade`);
  await db.query(`insert into auth.users (id, email, email_confirmed_at)
                  values ($1, 'owner@example.com', now())`, [USER_ID]);
};

const insertAlert = async (
  db: Db,
  clientId: string,
  overrides: Record<string, unknown> = {},
  timeZone = 'UTC',
): Promise<string> => {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.chart_alerts (user_id, client_id, definition, time_zone, client_updated_at)
     values ($1, $2, $3, $4, now()) returning id`,
    [USER_ID, clientId, JSON.stringify(definition(overrides)), timeZone],
  );
  return rows[0]!.id;
};

/** Candle route mock: each call answers the next close in the script. */
const scriptedCandles = (closes: (number | 'unconfirmed')[]): { fetchImpl: FetchLike; urls: string[] } => {
  const urls: string[] = [];
  let index = 0;
  return {
    urls,
    fetchImpl: async (url) => {
      urls.push(url);
      const step = closes[Math.min(index, closes.length - 1)]!;
      index += 1;
      const close = step === 'unconfirmed' ? 105 : step;
      return new Response(JSON.stringify([[Date.UTC(2026, 11, 7), close, close, close, close, 1000]]), {
        headers: step === 'unconfirmed' ? {} : { 'x-candle-confirmed': 'true' },
      });
    },
  };
};

const senderOptions = (db: Db, fetchImpl: FetchLike, overrides: Partial<SenderOptions['config']> = {}): SenderOptions => ({
  db,
  fetchImpl,
  config: {
    resendApiKey: 're_test',
    fromEmail: 'TradingVoo <alerts@tradingvoo.com>',
    unsubscribeSecret: 'u'.repeat(32),
    publicOrigin: 'https://tradingvoo.com',
    hourlyCap: 30,
    dailyCap: 200,
    maxEmailAgeMs: 3_600_000,
    maxAttempts: 5,
    fetchTimeoutMs: 1_000,
    ...overrides,
  },
});

test('alerts service against PostgreSQL', { skip: !databaseUrl }, async (t) => {
  const db = createDb(databaseUrl!, 4);
  t.after(() => db.end());

  await t.test('a crossing is claimed once, by the server, and queues one email', async () => {
    await prepare(db);
    const alertId = await insertAlert(db, 'alert:cross');
    await insertAlert(db, 'alert:quiet', { notifications: { ...definition().notifications, email: false } });
    await insertAlert(db, 'alert:paused');
    await db.query(`update public.chart_alerts set paused = true where client_id = 'alert:paused'`);
    // An unconfirmed lake answer between two bars keeps the prior value, so the next fresh bar
    // still sees the crossing.
    const candles = scriptedCandles([99, 'unconfirmed', 101, 102]);
    const evaluator = new AlertEvaluator({
      db,
      fetchImpl: candles.fetchImpl,
      appUrl: 'https://app.test',
      maxSeriesPerCycle: 10,
      fetchTimeoutMs: 1_000,
    });

    const first = await evaluator.runCycle();
    assert.equal(first.alerts, 2, 'every live, unpaused alert is loaded, email on or off');
    assert.equal(first.series, 1, 'the two alerts read one series');
    assert.equal(first.claimed, 0, 'the first pass has no prior value and cannot cross');
    assert.equal((await evaluator.runCycle()).unconfirmed, 1);
    assert.equal((await evaluator.runCycle()).claimed, 2);
    assert.equal((await evaluator.runCycle()).claimed, 0, '101 to 102 does not cross 100');
    assert.equal(candles.urls[0], 'https://app.test/api/stocks?symbol=AAPL&interval=1d&limit=2');

    const { rows: events } = await db.query<{ client_id: string; source: string; message: string }>(
      `select alerts.client_id, events.source, events.message
         from public.chart_alert_events events
         join public.chart_alerts alerts on alerts.id = events.alert_id
        order by alerts.client_id`,
    );
    assert.deepEqual(events, [
      { client_id: 'alert:cross', source: 'server', message: 'AAPL closed at 101' },
      { client_id: 'alert:quiet', source: 'server', message: 'AAPL closed at 101' },
    ]);
    // The claim queues email only for the alert with email on.
    const { rows: outbox } = await db.query<{ alert_id: string; status: string }>(
      'select alert_id, status from public.chart_alert_email_outbox',
    );
    assert.deepEqual(outbox, [{ alert_id: alertId, status: 'pending' }]);
  });

  await t.test('an imported Once alert that already fired is raised before the service can fire it', async () => {
    await prepare(db);
    // Greater Than holds at every pass, so only the trigger state can keep it from firing.
    const once = (name: string) => ({
      trigger: 'once',
      name,
      notifications: { ...definition().notifications, email: false },
      conditions: [
        {
          kind: 'comparison',
          source: { id: 'price.close', label: 'Price', kind: 'price' },
          operator: 'greater-than',
          comparator: { kind: 'value', value: 100 },
        },
      ],
    });
    // The browser saves both; the account starts each unfired (055 resets trigger state).
    const importedId = await insertAlert(db, 'alert:imported', once('Fired in the browser'));
    await insertAlert(db, 'alert:fresh', once('Never fired'));
    const evaluator = new AlertEvaluator({
      db,
      fetchImpl: scriptedCandles([105]).fetchImpl,
      appUrl: 'https://app.test',
      maxSeriesPerCycle: 10,
      fetchTimeoutMs: 1_000,
    });

    // The service reads both versions before the browser's raise lands: it fires neither.
    const first = await evaluator.runCycle();
    assert.equal(first.alerts, 2);
    assert.equal(first.claimed, 0, 'the first pass of a version only records its values');

    // The browser raises the account's copy of the version it saved to its own trigger state.
    const client = await db.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_ID]);
      const { rows } = await client.query<{ raised: boolean }>(
        `select public.raise_chart_alert_trigger_state(id, client_updated_at, 1, now()) as raised
           from public.chart_alerts where id = $1`,
        [importedId],
      );
      assert.deepEqual(rows, [{ raised: true }]);
      await client.query('commit');
    } finally {
      client.release();
    }

    const second = await evaluator.runCycle();
    assert.equal(second.alerts, 1, 'the raised Once alert is no longer read');
    assert.equal(second.claimed, 1, 'the alert that never fired fires on the second pass');
    const { rows: events } = await db.query<{ client_id: string }>(
      `select alerts.client_id from public.chart_alert_events events
         join public.chart_alerts alerts on alerts.id = events.alert_id`,
    );
    assert.deepEqual(events, [{ client_id: 'alert:fresh' }]);
  });

  await t.test('a weekly schedule is read in the alert owner time zone', async () => {
    await prepare(db);
    // Monday 2026-12-07 07:30 UTC: 09:30 in Jerusalem, 02:30 in New York.
    const now = Date.UTC(2026, 11, 7, 7, 30);
    const schedule = { kind: 'weekly', days: [1], startMinute: 9 * 60, endMinute: 10 * 60 };
    await insertAlert(db, 'alert:jerusalem', { schedule }, 'Asia/Jerusalem');
    await insertAlert(db, 'alert:new-york', { schedule }, 'America/New_York');
    const evaluator = new AlertEvaluator({
      db,
      fetchImpl: scriptedCandles([99, 101]).fetchImpl,
      appUrl: 'https://app.test',
      maxSeriesPerCycle: 10,
      fetchTimeoutMs: 1_000,
      concurrency: 1,
      now: () => now,
    });
    await evaluator.runCycle();
    assert.equal((await evaluator.runCycle()).claimed, 1);
    const { rows } = await db.query<{ client_id: string }>(
      `select alerts.client_id from public.chart_alert_events events
         join public.chart_alerts alerts on alerts.id = events.alert_id`,
    );
    assert.deepEqual(rows, [{ client_id: 'alert:jerusalem' }]);
  });

  const queueEmail = async (): Promise<string> => {
    await prepare(db);
    const alertId = await insertAlert(db, 'alert:mail');
    const { rows } = await db.query<{ event_id: string }>(
      `select public.claim_chart_alert_trigger($1, 'AAPL above 100', 'Price Crossing Up 100', 'AAPL closed at 101') as event_id`,
      [alertId],
    );
    return rows[0]!.event_id;
  };

  await t.test('an email is sent once, rendered once, with the event as its idempotency key', async () => {
    const eventId = await queueEmail();
    const bodies: string[] = [];
    const keys: string[] = [];
    let status = 503;
    const resend: FetchLike = async (_url, init) => {
      bodies.push(String(init?.body));
      keys.push((init?.headers as Record<string, string>)['Idempotency-Key']!);
      return new Response(JSON.stringify(status === 200 ? { id: 'msg_1' } : { name: 'internal' }), { status });
    };

    const failed = await runSenderCycle(senderOptions(db, resend));
    assert.equal(failed.retried, 1);
    const { rows: afterFailure } = await db.query<{ attempts: number; due_later: boolean; subject: string }>(
      `select attempts, next_attempt_at > now() as due_later, subject
         from public.chart_alert_email_outbox where event_id = $1`,
      [eventId],
    );
    assert.deepEqual(afterFailure, [{ attempts: 1, due_later: true, subject: 'Alert: AAPL above 100' }]);

    status = 200;
    assert.equal((await runSenderCycle(senderOptions(db, resend))).sent, 0, 'not due yet');
    await db.query('update public.chart_alert_email_outbox set next_attempt_at = now()');
    assert.equal((await runSenderCycle(senderOptions(db, resend))).sent, 1);
    assert.equal((await runSenderCycle(senderOptions(db, resend))).sent, 0, 'sent once');

    assert.equal(bodies.length, 2);
    assert.equal(bodies[0], bodies[1], 'a retry sends the identical request');
    assert.deepEqual(keys, [`alert-event/${eventId}`, `alert-event/${eventId}`]);
    const body = JSON.parse(bodies[0]!) as { to: string[]; text: string };
    assert.deepEqual(body.to, ['owner@example.com']);
    assert.ok(body.text.includes('/api/alerts/unsubscribe?alert='));
    const { rows } = await db.query<{ status: string; provider_message_id: string }>(
      'select status, provider_message_id from public.chart_alert_email_outbox where event_id = $1',
      [eventId],
    );
    assert.deepEqual(rows, [{ status: 'sent', provider_message_id: 'msg_1' }]);
  });

  const neverCalled: FetchLike = async () => {
    throw new Error('Resend must not be called');
  };
  const outcome = async (eventId: string) =>
    (
      await db.query<{ status: string; skip_reason: string | null }>(
        'select status, skip_reason from public.chart_alert_email_outbox where event_id = $1',
        [eventId],
      )
    ).rows[0];

  await t.test('no email for an unconfirmed address, an unsubscribed alert, or past the cap', async () => {
    let eventId = await queueEmail();
    await db.query('update auth.users set email_confirmed_at = null');
    await runSenderCycle(senderOptions(db, neverCalled));
    assert.deepEqual(await outcome(eventId), { status: 'skipped', skip_reason: 'unconfirmed_recipient' });

    eventId = await queueEmail();
    await db.query('update public.chart_alerts set email_unsubscribed_at = now()');
    await runSenderCycle(senderOptions(db, neverCalled));
    assert.deepEqual(await outcome(eventId), { status: 'skipped', skip_reason: 'unsubscribed' });

    eventId = await queueEmail();
    await db.query(
      `insert into public.chart_alert_email_outbox (event_id, alert_id, user_id, triggered_at,
         alert_name, symbol, interval, condition_summary, message, status, sent_at)
       select gen_random_uuid(), alert_id, user_id, now(), 'x', 'x', 'x', 'x', 'x', 'sent', now()
         from public.chart_alert_email_outbox where event_id = $1`,
      [eventId],
    );
    await runSenderCycle(senderOptions(db, neverCalled, { hourlyCap: 1 }));
    assert.deepEqual(await outcome(eventId), { status: 'capped', skip_reason: 'rate_cap' });
  });

  await t.test('a pending email older than the maximum age is skipped, never sent late', async () => {
    const eventId = await queueEmail();
    await db.query(`update public.chart_alert_email_outbox set created_at = now() - interval '2 hours'`);
    const stats = await runSenderCycle(senderOptions(db, neverCalled));
    assert.equal(stats.expired, 1);
    assert.deepEqual(await outcome(eventId), { status: 'skipped', skip_reason: 'expired' });
  });

  await t.test('a rejected request fails at once; retries end as failed after the last attempt', async () => {
    let eventId = await queueEmail();
    await runSenderCycle(senderOptions(db, async () => new Response('{"name":"validation_error"}', { status: 422 })));
    assert.equal((await outcome(eventId))?.status, 'failed');

    eventId = await queueEmail();
    await db.query('update public.chart_alert_email_outbox set attempts = 4');
    await runSenderCycle(senderOptions(db, async () => new Response('{}', { status: 503 })));
    assert.equal((await outcome(eventId))?.status, 'failed');
  });
});

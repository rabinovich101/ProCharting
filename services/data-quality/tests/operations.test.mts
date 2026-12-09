import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import pg from 'pg';
import {
  claimAuditJobs,
  completeAuditJob,
  discoverAuditJobs,
  qualitySchemaReady,
  resolveQualityIssues,
  retireUnseededAuditJobs,
  saveQualityIssue,
  selectQualityStatus,
} from '../src/db.ts';
import { prioritizeActiveSeries } from '../src/db.ts';
import { syncGitHubIssues } from '../src/github-issues.ts';
import { sendQualityNotifications } from '../src/notifications.ts';
import { createQualityServer } from '../src/server.ts';
import type { AuditOutcome, WorkerState } from '../src/types.ts';
import { config } from '../src/config.ts';
import { QualityWorker } from '../src/worker.ts';

const databaseUrl = process.env.DATA_QUALITY_TEST_DATABASE_URL;
test(
  'real Postgres: migration, lease fencing, issue history, notifications and operations API',
  { skip: !databaseUrl },
  async () => {
    assert.match(
      new URL(databaseUrl!).pathname,
      /\/data_quality_test$/,
      'Integration tests require the disposable data_quality_test database.',
    );
    const db = new pg.Pool({ connectionString: databaseUrl });
    const outcome: AuditOutcome = {
      status: 'healthy',
      checked: 1,
      missing: 0,
      changed: 0,
      remaining: 0,
      nextCursor: null,
      details: {},
    };
    try {
      await db.query(`do $$ begin
        if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
        if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
        if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
        end $$`);
      await db.query(`create table if not exists market_candles (
        venue text, symbol text, interval text, time bigint,
        primary key (venue,symbol,interval,time));
        create table if not exists scanner_metrics (venue text,symbol text,interval text);
        create table if not exists market_ingestion_state (venue text,symbol text,interval text);
        create table if not exists symbol_directory (symbol text);
        create table if not exists scanner_fundamentals (symbol text);`);
      await db.query(
        `create table if not exists market_fetch_windows (venue text,symbol text,interval text,claim_bucket_start bigint)`,
      );
      const migration = await readFile(
        new URL('../../../infra/supabase/migrations/037_data_quality.sql', import.meta.url),
        'utf8',
      ).catch(() =>
        readFile(
          new URL('../../../../infra/supabase/migrations/037_data_quality.sql', import.meta.url),
          'utf8',
        ),
      );
      const leaseCursorMigration = await readFile(
        new URL('../../../infra/supabase/migrations/048_data_quality_lease_cursor.sql', import.meta.url),
        'utf8',
      ).catch(() =>
        readFile(
          new URL(
            '../../../../infra/supabase/migrations/048_data_quality_lease_cursor.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      );
      await db.query(
        `insert into market_candles values ('stocks','EXTERNAL','1d',1000) on conflict do nothing`,
      );
      const extendedHoursMigration = await readFile(
        new URL(
          '../../../infra/supabase/migrations/050_data_quality_extended_hours_venue.sql',
          import.meta.url,
        ),
        'utf8',
      ).catch(() =>
        readFile(
          new URL(
            '../../../../infra/supabase/migrations/050_data_quality_extended_hours_venue.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      );
      const historyStartMigration = await readFile(
        new URL(
          '../../../infra/supabase/migrations/053_market_ingestion_history_start.sql',
          import.meta.url,
        ),
        'utf8',
      ).catch(() =>
        readFile(
          new URL(
            '../../../../infra/supabase/migrations/053_market_ingestion_history_start.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      );
      await db.query(migration);
      await db.query(migration);
      await db.query(leaseCursorMigration);
      await db.query(leaseCursorMigration);
      await db.query(extendedHoursMigration);
      await db.query(extendedHoursMigration);
      // The worker writes the inception marker, so readiness requires its columns.
      await assert.rejects(qualitySchemaReady(db), /first_trade_time/);
      await db.query(historyStartMigration);
      await db.query(historyStartMigration);
      await qualitySchemaReady(db);
      assert.equal(
        (
          await db.query(
            `select count(*)::int n from market_series_revisions where symbol='EXTERNAL'`,
          )
        ).rows[0].n,
        1,
      );
      await db.query(`insert into market_candles values ('forex','EURUSD=X','1h',2000)`);
      await db.query(`update market_candles set time=3000 where symbol='EURUSD=X'`);
      // An extended-hours series is audited like any other intraday series it holds, and never
      // at 1d and up, which belong to the regular session.
      await db.query(`insert into market_candles values ('stocks_extended','AAPL','1h',4000)`);
      await db.query(`insert into market_candles values ('stocks_extended','AAPL','1d',4000)`);
      await db.query(
        `insert into market_ingestion_state values ('stocks_extended','AAPL','5m') on conflict do nothing`,
      );
      assert.equal(
        Number(
          (await db.query(`select revision from market_series_revisions where symbol='EURUSD=X'`))
            .rows[0].revision,
        ),
        2,
      );
      await discoverAuditJobs(db, ['1d', '1h'], ['1d']);
      assert.equal(await discoverAuditJobs(db, ['1d', '1h'], ['1d']), 0);
      assert.deepEqual(
        (
          await db.query(`select venue, symbol, mode from data_quality_jobs
            where interval='1h' order by venue, symbol, mode`)
        ).rows,
        [
          { venue: 'forex', symbol: 'EURUSD=X', mode: 'history' },
          { venue: 'forex', symbol: 'EURUSD=X', mode: 'tail' },
          { venue: 'stocks_extended', symbol: 'AAPL', mode: 'history' },
          { venue: 'stocks_extended', symbol: 'AAPL', mode: 'tail' },
        ],
        'intraday audits follow ingested series, never the whole catalogue',
      );
      assert.deepEqual(
        (
          await db.query(`select distinct interval from data_quality_jobs
            where venue='stocks_extended' order by interval`)
        ).rows,
        [{ interval: '1h' }],
        'an extended-hours series is audited at its stored intraday intervals only',
      );
      const [first, second] = await Promise.all([
        claimAuditJobs(db, 'tail', ['1d', '1h'], 1),
        claimAuditJobs(db, 'tail', ['1d', '1h'], 1),
      ]);
      assert.equal(first.length, 1);
      assert.equal(second.length, 1);
      assert.notDeepEqual(
        [first[0].symbol, first[0].interval],
        [second[0].symbol, second[0].interval],
      );
      assert.equal(
        await completeAuditJob(
          db,
          { ...first[0], token: '00000000-0000-0000-0000-000000000000' },
          outcome,
          1000,
        ),
        false,
      );
      assert.equal(await completeAuditJob(db, first[0], outcome, 1000), true);
      assert.equal(await completeAuditJob(db, first[0], outcome, 1000), false);
      await db.query(`insert into market_fetch_windows values ('stocks','EXTERNAL','1d',extract(epoch from now())*1000);
        update data_quality_jobs set locked_until=null,lease_token=null,next_check_at=now()+interval '1 hour',checked_at=now()-interval '1 minute'`);
      await prioritizeActiveSeries(db);
      const priority = await claimAuditJobs(db, 'tail', ['1d', '1h'], 1, true);
      assert.equal(priority[0]?.symbol, 'EXTERNAL');
      assert.equal(priority[0]?.interval, '1d');
      await saveQualityIssue(db, 'candles', {
        key: 'test:gap',
        kind: 'candle_gap',
        venue: 'stocks',
        symbol: 'AAPL',
        interval: '1d',
        details: { missing: 2 },
      });
      await saveQualityIssue(db, 'candles', {
        key: 'test:gap',
        kind: 'candle_gap',
        venue: 'stocks',
        symbol: 'AAPL',
        interval: '1d',
        details: { missing: 1 },
      });
      assert.equal(
        Number(
          (await db.query(`select occurrences from data_quality_issues where issue_key='test:gap'`))
            .rows[0].occurrences,
        ),
        2,
      );

      const requests: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
      const github: typeof fetch = async (url, init) => {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        requests.push({ url: String(url), method: init?.method ?? 'GET', body });
        return Response.json(
          String(url).includes('/search/issues') ? { items: [] } : { number: 42 },
        );
      };
      await syncGitHubIssues(db, 'example/repository', 'test-token', github);
      await syncGitHubIssues(db, 'example/repository', 'test-token', github);
      assert.equal(
        requests.filter((request) => request.method === 'POST').length,
        1,
        'one issue for the group',
      );
      assert.equal(requests.length, 2, 'unchanged checks do not rewrite GitHub issues');
      const webhook: typeof fetch = async () => Response.json({ ok: true });
      assert.equal(
        await sendQualityNotifications(db, 'https://monitor.invalid', 3600000, webhook),
        1,
      );
      assert.equal(
        await sendQualityNotifications(db, 'https://monitor.invalid', 3600000, webhook),
        0,
      );
      await resolveQualityIssues(db, ['test:gap']);
      await syncGitHubIssues(db, 'example/repository', 'test-token', github);
      assert.equal(requests.at(-1)?.body.state, 'closed');
      assert.equal(
        (await db.query(`select count(*)::int n from data_quality_events`)).rows[0].n,
        3,
      );

      // A restart after GitHub accepted a create but before persistence recovers the marker.
      await db.query(`delete from data_quality_github_issues`);
      await saveQualityIssue(db, 'candles', {
        key: 'test:gap',
        kind: 'candle_gap',
        venue: 'stocks',
        symbol: 'AAPL',
        interval: '1d',
        details: { missing: 1 },
      });
      const priorBody = requests.find((request) => request.method === 'POST')!.body.body;
      let createdAgain = false;
      await syncGitHubIssues(db, 'example/repository', 'test-token', async (url, init) => {
        if (init?.method === 'POST') createdAgain = true;
        return Response.json(
          String(url).includes('/search/issues')
            ? { items: [{ number: 42, body: priorBody }] }
            : { number: 42 },
        );
      });
      assert.equal(createdAgain, false);
      // An open-issue notification must not acknowledge a recovery that happened in flight.
      await db.query(`update data_quality_issues set notified_at=null where issue_key='test:gap'`);
      await sendQualityNotifications(db, 'https://monitor.invalid', 3600000, async () => {
        await resolveQualityIssues(db, ['test:gap']);
        return Response.json({ ok: true });
      });
      assert.equal(
        (await db.query(`select notified_at from data_quality_issues where issue_key='test:gap'`))
          .rows[0].notified_at,
        null,
      );
      assert.equal(
        await sendQualityNotifications(db, 'https://monitor.invalid', 3600000, webhook),
        1,
      );
      await saveQualityIssue(db, 'candles', {
        key: 'test:gap',
        kind: 'candle_gap',
        venue: 'stocks',
        symbol: 'AAPL',
        interval: '1d',
        details: { missing: 1 },
      });
      await verifyOperationsBrowser(db);
      assert.ok('jobs' in (await selectQualityStatus(db)));
      // The measured sweep age is what /status offers in place of reading DATA_QUALITY_RECHECK_MS
      // as a cadence, so a group still holding an unreached series must report no age at all.
      await db.query(`insert into public.data_quality_jobs
          (venue, symbol, interval, mode, checked_at, next_check_at)
        values ('stocks','SWEPT','1w','tail', now() - interval '3 hours', now()),
               ('stocks','SWEPT2','1w','tail', now() - interval '1 minute', now()),
               ('stocks','UNREACHED','1M','tail', null, now() - interval '2 days'),
               ('stocks','UNREACHED2','1M','tail', null, now() - interval '1 hour'),
               ('stocks','REACHED','1M','tail', now() - interval '5 hours', now()),
               ('stocks','REACHED2','1M','tail', now() - interval '30 minutes', now()),
               ('stocks','NEVER','12h','tail', null, now() - interval '20 minutes')`);
      const coverage = (await selectQualityStatus(db)).coverage as Array<Record<string, unknown>>;
      const swept = coverage.find((row) => row.interval === '1w');
      assert.equal(Number(swept?.unchecked), 0);
      assert.ok(
        Number(swept?.sweep_age_seconds) >= 10_000,
        'the sweep age follows the least recently checked series, not the most recent',
      );
      assert.equal(swept?.unchecked_wait_seconds, null, 'nothing in the group is waiting unchecked');
      assert.ok(Number(swept?.oldest_check_age_seconds) >= 10_000);
      assert.equal(swept?.oldest_check_age_seconds, swept?.sweep_age_seconds);
      const mixed = coverage.find((row) => row.interval === '1M');
      assert.equal(
        mixed?.sweep_age_seconds,
        null,
        'a group holding an unreached series has completed no sweep to report',
      );
      const oldestCheck = Number(mixed?.oldest_check_age_seconds);
      assert.ok(oldestCheck >= 18_000 && oldestCheck < 18_100, String(oldestCheck));
      const uncheckedWait = Number(mixed?.unchecked_wait_seconds);
      assert.ok(uncheckedWait >= 172_800 && uncheckedWait < 172_900, String(uncheckedWait));
      assert.ok(Number(mixed?.newest_check_age_seconds) < 1_900);
      const never = coverage.find((row) => row.interval === '12h');
      assert.equal(never?.oldest_check_age_seconds, null, 'no series in the group was ever checked');
      assert.equal(never?.sweep_age_seconds, null);
      assert.ok(Number(never?.unchecked_wait_seconds) >= 1_200);
      await db.query(`delete from public.data_quality_jobs
        where symbol in ('SWEPT','SWEPT2','UNREACHED','UNREACHED2','REACHED','REACHED2','NEVER')`);
      await verifyWorkerRecovery(db);
      await verifyDiscoveryRecovery(db);
      await verifyHistoryWalkPriority(db);
    } finally {
      await db.query(`drop table if exists data_quality_events,data_quality_issues,data_quality_jobs,
        data_quality_leases,data_quality_github_issues,market_series_revisions,
        market_candles,scanner_metrics,market_ingestion_state,symbol_directory,scanner_fundamentals,market_fetch_windows cascade`);
      await db.end();
    }
  },
);

async function verifyDiscoveryRecovery(db: pg.Pool): Promise<void> {
  await db.query(`insert into symbol_directory (symbol)
    select 'ZDISC' || lpad(n::text, 3, '0') from generate_series(1,205) n`);
  await db.query(`create function reject_discovery_test_batch() returns trigger language plpgsql as $$
    begin
      if new.symbol = 'ZDISC150' then raise exception 'injected discovery failure'; end if;
      return new;
    end $$;
    create trigger reject_discovery_test_batch before insert on data_quality_jobs
    for each row execute function reject_discovery_test_batch()`);
  try {
    await assert.rejects(
      discoverAuditJobs(db, ['1d', '1h'], ['1d']),
      /injected discovery failure/,
    );
    const { rows } = await db.query(`select count(*)::int n from data_quality_jobs
      where symbol like 'ZDISC%'`);
    assert.ok(
      rows[0].n > 0 && rows[0].n < 410,
      'earlier discovery batches survive a later failure',
    );
  } finally {
    await db.query(`drop trigger reject_discovery_test_batch on data_quality_jobs;
      drop function reject_discovery_test_batch()`);
  }
  await discoverAuditJobs(db, ['1d', '1h'], ['1d']);
  const intraday = async (): Promise<number> =>
    (
      await db.query(`select count(*)::int n from data_quality_jobs
        where symbol like 'ZDISC%' and interval='1h'`)
    ).rows[0].n;
  const { rows } = await db.query(`select count(*)::int n from data_quality_jobs
    where symbol like 'ZDISC%'`);
  assert.equal(rows[0].n, 410, 'retry fills every catalogue interval and mode without duplicates');
  assert.equal(await intraday(), 0, 'the catalogue never seeds ungated intraday ingestion');
  await db.query(
    `insert into market_series_revisions (venue,symbol,interval) values ('stocks','ZDISC001','1h')`,
  );
  await discoverAuditJobs(db, ['1d', '1h'], ['1d']);
  assert.equal(await intraday(), 2, 'an already ingested intraday series is audited');
  assert.equal(await discoverAuditJobs(db, ['1d', '1h'], ['1d']), 0);
  await discoverAuditJobs(db, ['1d', '1h'], ['1d', '1h']);
  assert.equal(
    (await db.query(`select count(*)::int n from data_quality_jobs where symbol like 'ZDISC%'`))
      .rows[0].n,
    820,
    'an acknowledged large backfill restores catalogue-wide intraday seeding',
  );
  assert.equal(
    await retireUnseededAuditJobs(db, ['1d']),
    410,
    'withdrawing the acknowledgement retires intraday jobs for series that do not exist',
  );
  assert.equal(await intraday(), 2, 'retirement keeps the ingested intraday series');
  assert.equal(await retireUnseededAuditJobs(db, ['1d']), 0);
  await assert.rejects(discoverAuditJobs(db, ['1d'], ['1d'], AbortSignal.abort()), {
    name: 'AbortError',
  });
}

/**
 * A new history walk starts prioritized, so its first steps do not wait a round of the universe,
 * and the priority ends at the step that finds a window empty below its stored history.
 */
async function verifyHistoryWalkPriority(db: pg.Pool): Promise<void> {
  const { rows: seeded } = await db.query(`select mode, count(*)::int total,
      count(*) filter (where priority_until between now() + interval '23 hours'
                                               and now() + interval '25 hours')::int prioritized,
      count(*) filter (where priority_until is null)::int ordinary
    from data_quality_jobs where symbol like 'ZDISC%' group by mode order by mode`);
  assert.deepEqual(
    seeded,
    [
      { mode: 'history', total: 206, prioritized: 205, ordinary: 1 },
      { mode: 'tail', total: 206, prioritized: 0, ordinary: 206 },
    ],
    'discovery prioritizes a new daily history walk for a day; intraday walks and tails stay ordinary',
  );
  // Only ZDISC002's walk is prioritized; every other history walk is due earlier.
  await db.query(`update data_quality_jobs set locked_until = null, lease_token = null,
      priority_until = null, next_check_at = now() - interval '1 hour'`);
  await db.query(`update data_quality_jobs set priority_until = now() + interval '1 day',
      next_check_at = now()
    where (venue, symbol, interval, mode) = ('stocks', 'ZDISC002', '1d', 'history')`);
  const step = async (outcome: Partial<AuditOutcome>): Promise<void> => {
    const [claimed] = await claimAuditJobs(db, 'history', ['1d'], 1, true);
    assert.equal(claimed?.symbol, 'ZDISC002', 'the prioritized walk is claimed first');
    assert.equal(
      await completeAuditJob(
        db,
        claimed,
        {
          status: 'healthy',
          checked: 0,
          missing: 0,
          changed: 0,
          remaining: 0,
          nextCursor: 1_000,
          details: {},
          ...outcome,
        },
        0,
      ),
      true,
    );
  };
  const priority = async (): Promise<boolean> =>
    (
      await db.query(`select priority_until is not null as prioritized from data_quality_jobs
        where (venue, symbol, interval, mode) = ('stocks', 'ZDISC002', '1d', 'history')`)
    ).rows[0].prioritized;
  // Step 1 repairs the newest window: the walk keeps its place at the head of the lane, and the
  // next claim carries the candle that window vouched for.
  await step({ status: 'repaired', nextCursor: 2_000, details: { markableFirstTime: 2_500 } });
  assert.equal(await priority(), true);
  const [next] = await claimAuditJobs(db, 'history', ['1d'], 1, true);
  assert.equal(next?.markableFirstTime, 2_500);
  await db.query(`update data_quality_jobs set locked_until = null, lease_token = null
    where (venue, symbol, interval, mode) = ('stocks', 'ZDISC002', '1d', 'history')`);
  // Step 2 finds the window below empty at the provider and in storage.
  await step({ nextCursor: 1_000, details: { reason: 'verified-empty-history' } });
  assert.equal(await priority(), false, 'the walk below its stored history yields the lane');
  assert.deepEqual(await claimAuditJobs(db, 'history', ['1d'], 1, true), []);
  assert.equal(
    (await claimAuditJobs(db, 'history', ['1d'], 1)).length,
    1,
    'the ordinary history queue still serves every other walk',
  );
}

async function verifyWorkerRecovery(db: pg.Pool): Promise<void> {
  await db.query(
    `update data_quality_jobs set next_check_at=now(),locked_until=null,lease_token=null`,
  );
  await saveQualityIssue(db, 'service', {
    key: 'service:candles',
    kind: 'worker_failed',
    details: {},
  });
  const state: WorkerState = {
    startedAt: Date.now(),
    lastProgressAt: Date.now(),
    lastScannerAuditAt: null,
    completed: 0,
    failed: 0,
    stopping: false,
  };
  const worker = new QualityWorker(
    db,
    {
      ...config,
      pollMs: 5,
      intervals: ['1d', '1h'],
      githubToken: '',
      alertWebhookUrl: '',
      quoteAuditEnabled: false,
    },
    state,
    {
      candles: async (_db, job) => ({
        status: 'unresolved',
        checked: 1,
        missing: 0,
        changed: 0,
        remaining: 0,
        nextCursor: job.cursor,
        details: { reason: 'concurrent-change' },
      }),
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
    },
  );
  worker.start();
  try {
    const deadline = Date.now() + 3000;
    while (state.completed === 0 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(state.completed > 0, 'worker must claim and finish real durable jobs');
  } finally {
    await worker.stop();
  }
  assert.equal(
    (await db.query(`select status from data_quality_issues where issue_key='service:candles'`))
      .rows[0].status,
    'resolved',
  );
  assert.equal(
    Number(
      (
        await db.query(
          `select count(*) n from data_quality_issues where source='candles' and issue_key<>'test:gap'`,
        )
      ).rows[0].n,
    ),
    0,
    'concurrent ingestion is retried without inventing a data-gap incident',
  );
}

async function verifyOperationsBrowser(db: pg.Pool): Promise<void> {
  const state: WorkerState = {
    startedAt: Date.now(),
    lastProgressAt: Date.now(),
    lastScannerAuditAt: null,
    completed: 2,
    failed: 0,
    stopping: false,
  };
  const server = createQualityServer(db, state, true, config);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    assert.equal((await fetch(`${base}/issues?status=unknown`)).status, 400);
    assert.match(await (await fetch(`${base}/metrics`)).text(), /data_quality_open_issues 1/);
    if (process.env.DATA_QUALITY_BROWSER_TEST !== '1') return;
    const require = createRequire(new URL('../../../app/procharts/package.json', import.meta.url));
    const { chromium } = require('@playwright/test');
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const devtools = await page.context().newCDPSession(page);
      const exceptions: unknown[] = [];
      const failures: unknown[] = [];
      await devtools.send('Runtime.enable');
      await devtools.send('Network.enable');
      devtools.on('Runtime.exceptionThrown', (event: unknown) => exceptions.push(event));
      devtools.on('Network.loadingFailed', (event: unknown) => failures.push(event));
      await page.goto(`${base}/status`);
      assert.match(await page.locator('body').innerText(), /"completed":2/);
      await page.goto(`${base}/issues`);
      assert.match(await page.locator('body').innerText(), /test:gap/);
      await resolveQualityIssues(db, ['test:gap']);
      await page.reload();
      assert.match(await page.locator('body').innerText(), /"issues":\[\]/);
      await page.goto(`${base}/issues?status=resolved`);
      assert.match(await page.locator('body').innerText(), /test:gap/);
      assert.deepEqual(exceptions, []);
      assert.deepEqual(failures, []);
      console.log(
        'Playwright + CDP: status, open issue, verified recovery, resolved history; 0 runtime exceptions, 0 failed requests.',
      );
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import pg from 'pg';
import { config } from '../src/config.ts';
import { syncGitHubIssues } from '../src/github-issues.ts';
import { auditStockQuotes } from '../src/quote-audit.ts';
import { isNotQuotedSymbolHeld } from '../src/quote-store.ts';
import { createQualityServer } from '../src/server.ts';
import type { WorkerState } from '../src/types.ts';

const databaseUrl = process.env.DATA_QUALITY_QUOTE_TEST_DATABASE_URL;
const quoteTime = Date.parse('2026-09-22T20:00:00Z');
const previousCloseTime = Date.parse('2026-09-21T13:30:00Z');
const olderCloseTime = Date.parse('2026-09-18T13:30:00Z');
const issueKey = 'quote:stocks:ALAB';

const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
};

const closeServer = async (server: Server): Promise<void> => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
};

test(
  'real snapshot HTTP and Postgres: quote mismatch, unavailable reference and verified recovery',
  { skip: !databaseUrl },
  async () => {
    assert.match(
      new URL(databaseUrl!).pathname,
      /\/data_quality_quote_test$/,
      'Quote integration tests require a separate disposable data_quality_quote_test database.',
    );
    const db = new pg.Pool({ connectionString: databaseUrl });
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.ALPACA_API_KEY;
    const originalSecret = process.env.ALPACA_SECRET_KEY;
    process.env.ALPACA_API_KEY = 'quote-test-key';
    process.env.ALPACA_SECRET_KEY = 'quote-test-secret';
    let snapshot = {
      symbol: 'ALAB',
      lastPrice: 363.46,
      priceChange: 60.21,
      priceChangePercent: 19.85,
      previousClose: 303.25,
      previousCloseTime: olderCloseTime,
      quoteTime,
      exchangeTimezoneName: 'America/New_York',
      instrumentType: 'EQUITY',
    };
    let referenceState: 'healthy' | 'failed' | 'missing-previous-close' = 'healthy';
    let pendingReference: { started: () => void; released: Promise<void> } | undefined;
    let releaseHeldReference: (() => void) | undefined;
    let heldAudit: Promise<unknown> | undefined;
    let snapshotRequests = 0;
    const providerRequests: string[] = [];
    const githubRequests: Array<{ method: string; body: Record<string, unknown> }> = [];
    const sendGitHub: typeof fetch = async (url, init) => {
      githubRequests.push({
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : {},
      });
      return Response.json(String(url).includes('/search/issues') ? { items: [] } : { number: 42 });
    };
    const snapshotServer = createServer((request, response) => {
      assert.equal(new URL(request.url!, 'http://localhost').pathname, '/api/stocks/snapshots');
      snapshotRequests += 1;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ tickers: [snapshot] }));
    });
    const state: WorkerState = {
      startedAt: Date.now(),
      lastProgressAt: Date.now(),
      lastScannerAuditAt: null,
      completed: 0,
      failed: 0,
      stopping: false,
    };
    const operationsServer = createQualityServer(db, state, true, config);
    let closeBrowser: (() => Promise<void>) | undefined;
    let ownsFixture = false;

    try {
      const existingTables = await db.query(
        "select count(*)::int count from pg_tables where schemaname='public'",
      );
      assert.equal(existingTables.rows[0].count, 0, 'Quote fixtures require an empty database.');
      ownsFixture = true;
      await db.query(`do $$ begin
        if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
        if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
        if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
        end $$`);
      await db.query(`create table market_candles (
          venue text, symbol text, interval text, time bigint,
          primary key (venue,symbol,interval,time));
        create table scanner_metrics (venue text,symbol text,interval text);
        create table market_fetch_windows (
          venue text,symbol text,interval text,claim_bucket_start bigint);`);
      await db.query(
        await readFile(
          new URL('../../../infra/supabase/migrations/037_data_quality.sql', import.meta.url),
          'utf8',
        ),
      );
      const snapshotBase = await listen(snapshotServer);
      const operationsBase = await listen(operationsServer);
      globalThis.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname === '127.0.0.1') return originalFetch(input, init);
        providerRequests.push(url.href);
        if (url.hostname === 'api.alpaca.markets' && url.pathname === '/v2/calendar') {
          return Response.json(
            ['2026-09-18', '2026-09-21', '2026-09-22'].map((date) => ({
              date,
              open: '09:30',
              close: '16:00',
            })),
          );
        }
        assert.equal(url.hostname, 'query2.finance.yahoo.com');
        assert.equal(url.pathname, '/v8/finance/chart/ALAB');
        const heldReference = pendingReference;
        if (heldReference) {
          pendingReference = undefined;
          heldReference.started();
          await heldReference.released;
        }
        if (referenceState === 'failed') {
          return Response.json({ error: 'unavailable' }, { status: 503 });
        }
        return Response.json({
          chart: {
            error: null,
            result: [
              {
                meta: {
                  symbol: 'ALAB',
                  instrumentType: 'EQUITY',
                  exchangeTimezoneName: 'America/New_York',
                },
                timestamp: [
                  olderCloseTime / 1000,
                  previousCloseTime / 1000,
                  Date.parse('2026-09-22T13:30:00Z') / 1000,
                ],
                indicators: {
                  quote: [
                    {
                      close: [
                        303.25,
                        referenceState === 'missing-previous-close' ? null : 340.74,
                        null,
                      ],
                    },
                  ],
                },
              },
            ],
          },
        });
      };
      const runQuoteAudit = async () => {
        const summary = await auditStockQuotes(db, {
          snapshotUrl: `${snapshotBase}/api/stocks/snapshots`,
          symbols: ['ALAB'],
          timeoutMs: 2000,
        });
        state.lastQuoteAuditAt = Date.now();
        state.quoteAudit = { symbols: ['ALAB'], ...summary };
        return summary;
      };
      const readIssues = async (status = 'open') => {
        const response = await fetch(`${operationsBase}/issues?status=${status}`);
        assert.equal(response.status, 200);
        return (await response.json()).issues as Array<{
          issue_key: string;
          source: string;
          kind: string;
          status: string;
          details: { status: string };
        }>;
      };

      assert.deepEqual(await runQuoteAudit(), {
        checked: 1,
        healthy: 0,
        mismatched: 1,
        unavailable: 0,
      });
      assert.equal(snapshotRequests, 1, 'the auditor must read the actual snapshot HTTP endpoint');
      assert.deepEqual(
        (await readIssues()).map(({ issue_key, source, kind, status }) => ({
          issue_key,
          source,
          kind,
          status,
        })),
        [{ issue_key: issueKey, source: 'service', kind: 'quote_consistency', status: 'open' }],
      );
      assert.equal((await readIssues())[0]?.details.status, 'mismatch');
      await syncGitHubIssues(db, 'example/repository', 'test-token', sendGitHub);
      assert.equal(githubRequests.filter(({ method }) => method === 'POST').length, 1);
      assert.equal(githubRequests.at(-1)?.body.state, 'open');
      const status = await (await fetch(`${operationsBase}/status`)).json();
      assert.deepEqual(status.worker.quoteAudit, state.quoteAudit);
      assert.equal(status.worker.lastQuoteAuditAt, state.lastQuoteAuditAt);
      assert.deepEqual(status.verification.quotes.latestBatch, state.quoteAudit);
      assert.equal(status.verification.quotes.sentinelBatch, null, 'no sentinel batch ran here');
      assert.equal(status.verification.quotes.sentinelCompletedAt, null);
      assert.deepEqual(status.verification.sweepWithinMs, {
        tail: config.tailSweepSloMs,
        history: config.historySweepSloMs,
      });

      let verifyBrowserRecovery: (() => Promise<void>) | undefined;
      if (process.env.DATA_QUALITY_BROWSER_TEST === '1') {
        const require = createRequire(
          new URL('../../../app/procharts/package.json', import.meta.url),
        );
        const { chromium } = require('@playwright/test');
        const browser = await chromium.launch();
        closeBrowser = () => browser.close();
        const page = await browser.newPage();
        const devtools = await page.context().newCDPSession(page);
        const exceptions: unknown[] = [];
        const requestFailures: unknown[] = [];
        const consoleErrors: unknown[] = [];
        const httpFailures: unknown[] = [];
        await devtools.send('Runtime.enable');
        await devtools.send('Network.enable');
        devtools.on('Runtime.exceptionThrown', (event: unknown) => exceptions.push(event));
        devtools.on('Network.loadingFailed', (event: unknown) => requestFailures.push(event));
        page.on('console', (message: { type(): string; text(): string }) => {
          if (message.type() === 'error') consoleErrors.push(message.text());
        });
        page.on('response', (response: { status(): number; url(): string }) => {
          if (response.status() >= 400) httpFailures.push(response.url());
        });
        await page.goto(`${operationsBase}/status`);
        assert.match(await page.locator('body').innerText(), /"mismatched":1/);
        await page.goto(`${operationsBase}/issues`);
        assert.match(await page.locator('body').innerText(), /quote:stocks:ALAB/);
        assert.match(await page.locator('body').innerText(), /quote_consistency/);
        assert.match(await page.locator('body').innerText(), /"status":"mismatch"/);
        verifyBrowserRecovery = async () => {
          await page.reload();
          assert.match(await page.locator('body').innerText(), /"issues":\[\]/);
          await page.goto(`${operationsBase}/issues?status=resolved`);
          assert.match(await page.locator('body').innerText(), /quote:stocks:ALAB/);
          assert.match(await page.locator('body').innerText(), /"status":"resolved"/);
          assert.deepEqual(exceptions, []);
          assert.deepEqual(requestFailures, []);
          assert.deepEqual(consoleErrors, []);
          assert.deepEqual(httpFailures, []);
          console.log(
            'Quote operations Playwright + CDP: mismatch visible, recovery survives reload, resolved history visible; 0 runtime exceptions, console errors, failed requests or HTTP errors.',
          );
        };
      }

      snapshot = {
        ...snapshot,
        priceChange: 22.72,
        priceChangePercent: 6.67,
        previousClose: 340.74,
        previousCloseTime,
      };
      referenceState = 'failed';
      assert.deepEqual(await runQuoteAudit(), {
        checked: 1,
        healthy: 0,
        mismatched: 0,
        unavailable: 1,
      });
      assert.equal((await readIssues())[0]?.issue_key, issueKey);
      assert.equal((await readIssues())[0]?.kind, 'quote_consistency');
      assert.equal((await readIssues())[0]?.details.status, 'unavailable');
      assert.deepEqual(
        await readIssues('resolved'),
        [],
        'provider failure cannot certify recovery',
      );
      await syncGitHubIssues(db, 'example/repository', 'test-token', sendGitHub);
      assert.equal(
        githubRequests.filter(({ body }) => body.state === 'closed').length,
        0,
        'provider outage must not close the remote mismatch incident',
      );
      assert.equal(githubRequests.filter(({ method }) => method === 'POST').length, 1);

      referenceState = 'missing-previous-close';
      assert.deepEqual(await runQuoteAudit(), {
        checked: 1,
        healthy: 0,
        mismatched: 0,
        unavailable: 1,
      });
      assert.equal((await readIssues())[0]?.kind, 'quote_consistency');
      assert.equal((await readIssues())[0]?.details.status, 'unavailable');
      assert.deepEqual(
        await readIssues('resolved'),
        [],
        'a missing exact previous-session candle cannot certify recovery using an older close',
      );
      await syncGitHubIssues(db, 'example/repository', 'test-token', sendGitHub);
      assert.equal(githubRequests.filter(({ body }) => body.state === 'closed').length, 0);

      referenceState = 'healthy';
      assert.deepEqual(await runQuoteAudit(), {
        checked: 1,
        healthy: 1,
        mismatched: 0,
        unavailable: 0,
      });
      assert.equal(snapshotRequests, 4);
      assert.deepEqual(await readIssues(), []);
      assert.equal((await readIssues('resolved'))[0]?.issue_key, issueKey);
      await syncGitHubIssues(db, 'example/repository', 'test-token', sendGitHub);
      assert.equal(githubRequests.at(-1)?.body.state, 'closed');
      assert.equal(githubRequests.filter(({ method }) => method === 'POST').length, 1);
      assert.deepEqual(
        (await db.query('select group_key,status from data_quality_github_issues')).rows,
        [{ group_key: 'service:quote_consistency:stocks', status: 'closed' }],
        'all quote states share one durable GitHub incident group',
      );
      const events = await db.query(
        'select event from data_quality_events where issue_key=$1 order by id',
        [issueKey],
      );
      assert.deepEqual(
        events.rows.map(({ event }) => event),
        ['open', 'open', 'open', 'resolved'],
      );
      assert.ok(providerRequests.some((url) => url.includes('/v2/calendar')));
      assert.ok(providerRequests.some((url) => url.includes('/v8/finance/chart/ALAB')));
      await verifyBrowserRecovery?.();

      let referenceStarted: () => void = () => undefined;
      const heldReferenceStarted = new Promise<void>((resolve) => {
        referenceStarted = resolve;
      });
      const heldReferenceReleased = new Promise<void>((resolve) => {
        releaseHeldReference = resolve;
      });
      pendingReference = { started: referenceStarted, released: heldReferenceReleased };
      heldAudit = runQuoteAudit();
      await heldReferenceStarted;
      const requestsBeforeOverlap = snapshotRequests;
      assert.deepEqual(await runQuoteAudit(), {
        checked: 0,
        healthy: 0,
        mismatched: 0,
        unavailable: 0,
      });
      assert.equal(
        snapshotRequests,
        requestsBeforeOverlap,
        'an active lease prevents duplicate fetches',
      );

      const expired = await db.query(
        "update data_quality_leases set locked_until=now()-interval '1 second' where name=$1 returning name",
        [issueKey],
      );
      assert.equal(expired.rowCount, 1, 'the held quote audit must own exactly one symbol lease');
      snapshot = {
        ...snapshot,
        priceChange: 60.21,
        priceChangePercent: 19.85,
        previousClose: 303.25,
        previousCloseTime: olderCloseTime,
      };
      assert.deepEqual(await runQuoteAudit(), {
        checked: 1,
        healthy: 0,
        mismatched: 1,
        unavailable: 0,
      });
      assert.equal((await readIssues())[0]?.details.status, 'mismatch');
      const eventsBeforeLateCompletion = await db.query(
        'select id,event from data_quality_events where issue_key=$1 order by id',
        [issueKey],
      );
      releaseHeldReference?.();
      assert.deepEqual(await heldAudit, {
        checked: 0,
        healthy: 0,
        mismatched: 0,
        unavailable: 0,
      });
      assert.equal((await readIssues())[0]?.details.status, 'mismatch');
      assert.deepEqual(
        await readIssues('resolved'),
        [],
        'late healthy evidence cannot resolve a newer mismatch',
      );
      assert.deepEqual(
        (
          await db.query(
            'select id,event from data_quality_events where issue_key=$1 order by id',
            [issueKey],
          )
        ).rows,
        eventsBeforeLateCompletion.rows,
        'a fenced completion must not append a recovery event',
      );
      assert.equal(snapshotRequests, 6);
      assert.equal(
        (
          await db.query(
            'select count(*)::int count from data_quality_leases where locked_until>now()',
          )
        ).rows[0].count,
        0,
        'finished quote batches release their owned leases',
      );
    } finally {
      releaseHeldReference?.();
      await heldAudit?.catch(() => undefined);
      globalThis.fetch = originalFetch;
      if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
      else process.env.ALPACA_API_KEY = originalKey;
      if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
      else process.env.ALPACA_SECRET_KEY = originalSecret;
      await closeBrowser?.();
      if (snapshotServer.listening) await closeServer(snapshotServer);
      if (operationsServer.listening) await closeServer(operationsServer);
      if (ownsFixture) await db.query('drop schema public cascade; create schema public;');
      await db.end();
    }
  },
);

test(
  'real snapshot HTTP and Postgres: a symbol without a quote is recorded once and held for the cooldown',
  { skip: !databaseUrl },
  async () => {
    assert.match(
      new URL(databaseUrl!).pathname,
      /\/data_quality_quote_test$/,
      'Quote integration tests require a separate disposable data_quality_quote_test database.',
    );
    const db = new pg.Pool({ connectionString: databaseUrl });
    let snapshotRequests = 0;
    // The app's answer when no requested symbol has a quote (snapshots/route.ts).
    const snapshotServer = createServer((request, response) => {
      assert.equal(new URL(request.url!, 'http://localhost').pathname, '/api/stocks/snapshots');
      snapshotRequests += 1;
      response.writeHead(404, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          error: { code: 'NOT_FOUND', message: 'No quote is available for the requested symbols.' },
          unavailable: [{ symbol: 'XSIMS', reason: 'no_quote_baseline' }],
        }),
      );
    });
    let ownsFixture = false;
    try {
      const existingTables = await db.query(
        "select count(*)::int count from pg_tables where schemaname='public'",
      );
      assert.equal(existingTables.rows[0].count, 0, 'Quote fixtures require an empty database.');
      ownsFixture = true;
      await db.query(`do $$ begin
        if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
        if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
        if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
        end $$`);
      await db.query(`create table market_candles (
          venue text, symbol text, interval text, time bigint,
          primary key (venue,symbol,interval,time));
        create table scanner_metrics (venue text,symbol text,interval text);
        create table market_fetch_windows (
          venue text,symbol text,interval text,claim_bucket_start bigint);`);
      await db.query(
        await readFile(
          new URL('../../../infra/supabase/migrations/037_data_quality.sql', import.meta.url),
          'utf8',
        ),
      );
      const snapshotUrl = `${await listen(snapshotServer)}/api/stocks/snapshots`;
      const audit = () =>
        auditStockQuotes(db, {
          snapshotUrl,
          symbols: ['XSIMS'],
          timeoutMs: 5_000,
          notQuotedCooldownMs: 3_600_000,
        });

      assert.deepEqual(await audit(), { checked: 1, healthy: 0, mismatched: 0, unavailable: 1 });
      const issue = await db.query(
        `select status, details->>'reason' reason from data_quality_issues
         where issue_key = 'quote:stocks:XSIMS'`,
      );
      assert.deepEqual(issue.rows, [{ status: 'open', reason: 'snapshot_not_quoted' }]);
      const leases = await db.query(
        `select name, extract(epoch from locked_until - clock_timestamp()) * 1000 remaining_ms
         from data_quality_leases order by name`,
      );
      const remainingMs = new Map(
        leases.rows.map((row: { name: string; remaining_ms: string }) => [
          row.name,
          Number(row.remaining_ms),
        ]),
      );
      assert.ok(
        (remainingMs.get('quote:stocks:XSIMS') ?? 1) <= 0,
        'the audit claim is released at once',
      );
      const holdMs = remainingMs.get('quote-hold:stocks:XSIMS') ?? 0;
      assert.ok(holdMs > 3_500_000 && holdMs <= 3_600_000, `held for the cooldown (${holdMs} ms)`);
      assert.equal(await isNotQuotedSymbolHeld(db, 'XSIMS'), true);
      assert.equal(await isNotQuotedSymbolHeld(db, 'OTHER'), false);
      assert.equal(snapshotRequests, 1);
    } finally {
      if (snapshotServer.listening) await closeServer(snapshotServer);
      if (ownsFixture) await db.query('drop schema public cascade; create schema public;');
      await db.end();
    }
  },
);

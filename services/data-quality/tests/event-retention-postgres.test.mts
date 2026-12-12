import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';
import type { Db } from '../../market-data/src/db.ts';
import { pruneQualityEvents } from '../src/db.ts';

/**
 * The hourly retention delete of data_quality_events, planned and run by real PostgreSQL over
 * migration 037's indexes. Statistics are taken while a quarter of the events are past retention;
 * the prune then deletes those and VACUUM runs without ANALYZE. The planner still expects tens of
 * thousands of expired events when none are left: production's state between two ANALYZE runs,
 * where the unordered statement planned a sequential scan with a limit and read the whole table on
 * every pass (todo.md, "Data-quality: the event retention delete walks the time index
 * (2026-12-12)"). Set DATA_QUALITY_RETENTION_TEST_DATABASE_URL to a disposable
 * event_retention_test database.
 */

// Its own disposable database: the migration it applies commits, so sharing one with another file
// that does the same races it.
const databaseUrl = process.env.DATA_QUALITY_RETENTION_TEST_DATABASE_URL;

/** `DATA_QUALITY_RETENTION_DAYS` default in config.ts. */
const RETENTION_DAYS = 30;
const EVENT_COUNT = 200_000;
/** Events 31 to 40 days old. The other 150,000 are 0 to 29 days old, so none sits at the cutoff. */
const EXPIRED_COUNT = 50_000;
/** The `limit` in pruneQualityEvents. */
const PRUNE_BATCH = 10_000;
/** Prime and coprime with EVENT_COUNT: scatters event times over the heap in a fixed order. */
const PERMUTATION_STEP = 104_729;
/** An index probe that finds nothing reads a few pages; the fixture's heap is over 1,000. */
const MAX_PRUNE_BUFFERS = 50;

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  Plans?: PlanNode[];
}

const migration = (name: string): Promise<string> =>
  readFile(new URL(`../../../infra/supabase/migrations/${name}`, import.meta.url), 'utf8');

/** Every node of an EXPLAIN (FORMAT JSON) tree, init plans and subplans included. */
const planNodes = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(planNodes)];

const describePlan = (nodes: readonly PlanNode[]): string =>
  nodes
    .map((node) =>
      [node['Node Type'], node['Index Name'] ?? node['Relation Name']].filter(Boolean).join(' '),
    )
    .join(' > ');

const dropFixture = (db: pg.Pool) =>
  db.query(`drop table if exists data_quality_events, data_quality_issues, data_quality_jobs,
    data_quality_leases, data_quality_github_issues, market_series_revisions, market_candles,
    market_fetch_windows, scanner_metrics cascade`);

test(
  'PostgreSQL: the event retention delete walks the time index while statistics overstate expired events',
  { skip: !databaseUrl },
  async () => {
    assert.match(
      new URL(databaseUrl!).pathname,
      /\/event_retention_test$/,
      'This test requires the disposable event_retention_test database.',
    );
    const db = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    try {
      await dropFixture(db);
      // Roles are cluster-wide, so a sibling test file may create them at the same moment.
      for (const role of ['anon', 'authenticated', 'service_role']) {
        await db.query(`do $$ begin create role ${role};
          exception when duplicate_object then null; end $$;`);
      }
      // Migration 037 attaches to these lake tables; only the columns it names are needed.
      await db.query(`
        create table market_candles (venue text, symbol text, interval text, time bigint,
          primary key (venue, symbol, interval, time));
        create table market_fetch_windows (venue text, symbol text, interval text,
          claim_bucket_start bigint);
        create table scanner_metrics (venue text, symbol text, interval text,
          primary key (venue, symbol, interval));`);
      await db.query(await migration('037_data_quality.sql'));
      // An automatic ANALYZE after the prunes would correct the estimate this test depends on.
      await db.query('alter table data_quality_events set (autovacuum_enabled = false)');
      await db.query(
        `insert into data_quality_events (issue_key, event, occurred_at)
         select 'fixture:' || (n % 1000), 'opened',
                case when slot < $2::int
                  then now() - interval '31 days'
                       - (slot::double precision / $2::int) * interval '9 days'
                  else now() - ((slot - $2::int)::double precision / ($1::int - $2::int))
                       * interval '29 days'
                end
           from generate_series(0, $1::int - 1) as n,
                lateral (select (n::bigint * $3::bigint) % $1::int as slot) as permuted`,
        [EVENT_COUNT, EXPIRED_COUNT, PERMUTATION_STEP],
      );
      await db.query('analyze data_quality_events');

      for (let pass = 0; pass < EXPIRED_COUNT / PRUNE_BATCH; pass += 1) {
        await pruneQualityEvents(db as unknown as Db, RETENTION_DAYS);
      }
      const kept = await db.query(
        `select count(*)::int as events,
                count(*) filter (
                  where occurred_at < now() - $1::double precision * interval '1 day'
                )::int as expired
           from data_quality_events`,
        [RETENTION_DAYS],
      );
      assert.deepEqual(kept.rows[0], { events: EVENT_COUNT - EXPIRED_COUNT, expired: 0 });

      // Removes the deleted rows and leaves pg_statistic as ANALYZE wrote it.
      await db.query('vacuum data_quality_events');
      const heap = await db.query<{ pages: number }>(
        "select relpages as pages from pg_class where oid = 'data_quality_events'::regclass",
      );
      assert.ok(heap.rows[0].pages > 1_000, `${heap.rows[0].pages} heap pages`);
      const estimate = await db.query(
        `explain (format json) select 1 from data_quality_events
          where occurred_at < now() - $1::double precision * interval '1 day'`,
        [RETENTION_DAYS],
      );
      const estimatedExpired = (estimate.rows[0]['QUERY PLAN'][0].Plan as { 'Plan Rows': number })[
        'Plan Rows'
      ];
      assert.ok(estimatedExpired > PRUNE_BATCH, `planner expects ${estimatedExpired} expired`);

      // The next pass, as the worker runs it, finds nothing to delete.
      const captured: { text: string; values: unknown[] }[] = [];
      const capturing = {
        query: (text: string, values: unknown[] = []) => {
          captured.push({ text, values });
          return db.query(text, values);
        },
      } as unknown as Db;
      await pruneQualityEvents(capturing, RETENTION_DAYS);
      assert.equal(captured.length, 1);
      const explained = await db.query(
        `explain (analyze, buffers, format json) ${captured[0].text}`,
        captured[0].values,
      );
      const root = explained.rows[0]['QUERY PLAN'][0].Plan as PlanNode;
      const plan = describePlan(planNodes(root));
      // The search for expired ids sits under the subquery's Limit. How the delete then reaches
      // those rows depends on table size: on production's table it probes the primary key.
      const limit = planNodes(root).find((node) => node['Node Type'] === 'Limit');
      assert.ok(limit, `no Limit in the plan: ${plan}`);
      const search = planNodes(limit);
      assert.ok(
        !search.some(
          (node) =>
            node['Node Type'] === 'Seq Scan' && node['Relation Name'] === 'data_quality_events',
        ),
        `the expired-event search scans data_quality_events: ${plan}`,
      );
      assert.ok(
        search.some((node) => node['Index Name'] === 'data_quality_events_time_idx'),
        `the expired-event search does not use data_quality_events_time_idx: ${plan}`,
      );
      const buffers = (root['Shared Hit Blocks'] ?? 0) + (root['Shared Read Blocks'] ?? 0);
      assert.ok(
        buffers <= MAX_PRUNE_BUFFERS,
        `${buffers} buffers to find nothing on ${heap.rows[0].pages} heap pages: ${plan}`,
      );
    } finally {
      await dropFixture(db);
      await db.end();
    }
  },
);

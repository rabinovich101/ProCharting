import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import pg from 'pg';

import { readBacktestHealth } from '../src/backtest-health.ts';
import { createBacktestRun, type CreateBacktestInput } from '../src/backtests.ts';
import { runBreadthTransaction } from '../src/breadth-worker.ts';
import { createDb, upsertCandlesDetailed, type Db } from '../src/db.ts';
import { applyDailyRepair } from '../src/repair-daily-candles.ts';
import { replaceEveningDailyRows } from '../src/repair-evening-daily-candles.ts';
import { restoreQuarantinedCandle } from '../src/repair-quarantined-candles.ts';
import { deleteWeekendDailyRows } from '../src/repair-weekend-daily-candles.ts';
import type { SourcedCandle } from '../src/types.ts';

// pg-pool removes its idle listener when it checks a client out. When PostgreSQL terminates the
// session mid-statement, pg rejects the statement and then emits "Connection terminated
// unexpectedly" on the client as the socket ends; with no statement running it emits the FATAL
// message first. An emit with no listener throws, and Node exits with `Emitted 'error' event on
// Client instance` (reproduced with pg_terminate_backend on 2026-10-06).

const DAY_MS = 86_400_000;
const WEEK_OPEN = Date.parse('2026-08-24T04:00:00Z');
const SESSION_TIME = Date.parse('2026-08-25T04:00:00Z');
const HOUR_TIME = Date.UTC(2026, 7, 7, 14);
const HELD_CLIENT_LOG = '[market-data] held database client failed:';

const bar = (time: number): SourcedCandle => ({
  time,
  open: 100,
  high: 102,
  low: 99,
  close: 101,
  volume: 1_000,
  sourceProvider: 'yahoo',
});

const terminatedByAdministrator = (): Error =>
  Object.assign(new Error('terminating connection due to administrator command'), {
    code: '57P01',
  });

const SELECTED_RUN: CreateBacktestInput = {
  scope: 'selected',
  symbols: ['AAPL'],
  universeVersion: 'test-version',
  strategySource: 'strategy "test"\nenter long when close > 0',
  timeframe: '1d',
  requestedBars: 100,
  asOf: 123_456,
};

/** Every market-data function that checks a client out with `db.connect()`. */
const CHECKOUTS: ReadonlyArray<{ name: string; run: (db: Db) => Promise<unknown> }> = [
  {
    name: 'upsertCandlesDetailed (1w)',
    run: (db) => upsertCandlesDetailed(db, 'stocks', 'APP', '1w', [bar(WEEK_OPEN)]),
  },
  {
    name: 'runBreadthTransaction',
    run: (db) => runBreadthTransaction(db, (client) => client.query('select pg_sleep(60)')),
  },
  {
    name: 'createBacktestRun (selected scope)',
    run: (db) => createBacktestRun(db, SELECTED_RUN, ['AAPL'], 1),
  },
  { name: 'readBacktestHealth', run: (db) => readBacktestHealth(db, undefined) },
  {
    name: 'restoreQuarantinedCandle',
    run: (db) =>
      restoreQuarantinedCandle(
        db,
        { venue: 'stocks', symbol: 'AAPL', interval: '1h', time: HOUR_TIME },
        bar(HOUR_TIME),
        'yahoo',
      ),
  },
  { name: 'applyDailyRepair', run: (db) => applyDailyRepair(db, { venue: 'stocks', symbol: 'APP' }) },
  {
    name: 'replaceEveningDailyRows',
    run: (db) => {
      const { sourceProvider: _sourceProvider, ...replacement } = bar(SESSION_TIME);
      return replaceEveningDailyRows(db, [
        {
          action: 'replace',
          row: { venue: 'stocks', symbol: 'APP', ...bar(SESSION_TIME) },
          replacement,
          contract: 'APP',
          yahooRow: 'absent',
          previousKey: SESSION_TIME - DAY_MS,
          nextSession: { ...replacement, time: SESSION_TIME + DAY_MS },
        },
      ]);
    },
  },
  {
    name: 'deleteWeekendDailyRows',
    run: (db) => deleteWeekendDailyRows(db, [{ venue: 'stocks', symbol: 'APP', ...bar(SESSION_TIME) }]),
  },
];

/** A checked-out client whose first statement after `begin` runs until the test fails it. */
const createTerminatedSession = () => {
  const client = new EventEmitter();
  const errorListenersAtRelease: number[] = [];
  let failStatement!: (error: Error) => void;
  let startStatement!: () => void;
  const statementStarted = new Promise<void>((resolve) => {
    startStatement = resolve;
  });
  Object.assign(client, {
    query: async (text: string) => {
      const statement = text.trim();
      if (/^begin\b/.test(statement)) return { rowCount: null, rows: [] };
      if (statement === 'rollback') {
        throw new Error('Client has encountered a connection error and is not queryable');
      }
      startStatement();
      return new Promise((_resolve, reject) => {
        failStatement = reject;
      });
    },
    release: () => {
      errorListenersAtRelease.push(client.listenerCount('error'));
    },
  });
  return {
    client,
    db: { connect: async () => client } as unknown as Db,
    statementStarted,
    failStatement: (error: Error) => failStatement(error),
    errorListenersAtRelease,
  };
};

for (const checkout of CHECKOUTS) {
  test(`${checkout.name} keeps an 'error' listener on its client until release`, async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const session = createTerminatedSession();
    const running = checkout.run(session.db);
    await session.statementStarted;

    assert.doesNotThrow(() => session.client.emit('error', terminatedByAdministrator()));
    assert.doesNotThrow(() =>
      session.client.emit('error', new Error('Connection terminated unexpectedly')),
    );
    session.failStatement(terminatedByAdministrator());

    await assert.rejects(running, /terminating connection due to administrator command/);
    assert.deepEqual(session.errorListenersAtRelease, [0], 'the listener is removed before release');
    assert.equal(session.client.listenerCount('error'), 0);
    assert.deepEqual(
      logged.mock.calls.map((call) => call.arguments),
      [
        [HELD_CLIENT_LOG, '57P01', 'terminating connection due to administrator command'],
        [HELD_CLIENT_LOG, 'Error', 'Connection terminated unexpectedly'],
      ],
    );
  });
}

// Any disposable PostgreSQL works: the test creates nothing and terminates only its own sessions.
const databaseUrl = process.env.BREADTH_TEST_DATABASE_URL;
const SESSION_NAME = 'market-data-held-client-test';

const REAL_CHECKOUTS: ReadonlyArray<{
  name: string;
  /** Held by the observer so the checkout's statement waits until it is terminated. */
  blocker?: { text: string; values: unknown[] };
  statement: string;
  run: (db: Db) => Promise<unknown>;
}> = [
  {
    name: '1w upsert waiting on its series lock',
    blocker: {
      text: 'select pg_advisory_lock(hashtextextended($1, 0))',
      values: [JSON.stringify(['stocks', 'APP', '1w'])],
    },
    statement: '%pg_advisory_xact_lock%',
    run: (db) => upsertCandlesDetailed(db, 'stocks', 'APP', '1w', [bar(WEEK_OPEN)]),
  },
  {
    name: 'selected backtest admission waiting on its lock',
    blocker: { text: 'select pg_advisory_lock(74125, 1)', values: [] },
    statement: '%pg_advisory_xact_lock(74125, 1)%',
    run: (db) => createBacktestRun(db, SELECTED_RUN, ['AAPL'], 1),
  },
  {
    name: 'breadth transaction in pg_sleep',
    statement: '%pg_sleep%',
    run: (db) => runBreadthTransaction(db, (client) => client.query('select pg_sleep(60)')),
  },
];

const terminateRunningStatement = async (observer: pg.Client, statement: string): Promise<void> => {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const result = await observer.query(
      `select count(*) filter (where pg_terminate_backend(pid))::int as total
         from pg_stat_activity
        where application_name = $1 and state = 'active' and query like $2`,
      [SESSION_NAME, statement],
    );
    if (result.rows[0].total === 1) return;
    await delay(20);
  }
  assert.fail(`no ${SESSION_NAME} session started ${statement}`);
};

test(
  'PostgreSQL terminating a held market-data session mid-statement leaves the process serving',
  { skip: !databaseUrl, timeout: 60_000 },
  async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    const sessionUrl = new URL(databaseUrl!);
    sessionUrl.searchParams.set('application_name', SESSION_NAME);
    // No pool listener: an emit that reached the pool would fail this test by exiting.
    const db = createDb(sessionUrl.toString(), 2);
    const observer = new pg.Client({ connectionString: databaseUrl });
    await observer.connect();
    try {
      for (const checkout of REAL_CHECKOUTS) {
        logged.mock.resetCalls();
        if (checkout.blocker) await observer.query(checkout.blocker.text, checkout.blocker.values);
        const running = checkout.run(db);
        await terminateRunningStatement(observer, checkout.statement);

        await assert.rejects(
          running,
          /terminating connection due to administrator command/,
          checkout.name,
        );
        assert.ok(
          logged.mock.calls.some((call) => call.arguments[0] === HELD_CLIENT_LOG),
          `${checkout.name}: pg emitted on the held client`,
        );
        assert.equal((await db.query('select 1 as value')).rows[0].value, 1, checkout.name);
        if (checkout.blocker) await observer.query('select pg_advisory_unlock_all()');
      }
    } finally {
      await db.end();
      await observer.end();
    }
  },
);

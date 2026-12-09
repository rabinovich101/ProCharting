import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import type { AuditJob, AuditOutcome, WorkerState } from '../src/types.ts';
import { QUOTE_NOT_QUOTED_COOLDOWN_MS, QualityWorker } from '../src/worker.ts';

const eventually = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'worker did not reach expected state');
    await delay(5);
  }
};

const healthyCandles: AuditOutcome = {
  status: 'healthy',
  checked: 3,
  missing: 0,
  changed: 0,
  remaining: 0,
  nextCursor: null,
  details: {},
};

const stockJob = (symbol: string, overrides: Partial<AuditJob> = {}): AuditJob => ({
  venue: 'stocks',
  symbol,
  interval: '1d',
  mode: 'tail',
  cursor: null,
  attempts: 0,
  token: symbol,
  ...overrides,
});

const fixture = (jobs: AuditJob[] = []) => {
  const state: WorkerState = {
    startedAt: Date.now(),
    lastProgressAt: Date.now(),
    lastScannerAuditAt: null,
    completed: 0,
    failed: 0,
    stopping: false,
  };
  const issues = new Map<string, string>();
  const resolutions: string[] = [];
  const saved: string[] = [];
  const leases: Array<{ name: string; duration: number }> = [];
  let pendingJobs = [...jobs];
  let quoteClaim = false;
  const heldSymbols = new Set<string>();
  let holdReadFails = false;
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('insert into public.data_quality_leases')) {
        const name = String(params[0]);
        leases.push({ name, duration: Number(params[1]) });
        if (name === 'quotes' && quoteClaim) {
          quoteClaim = false;
          return { rows: [{}], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('select exists') && String(params[0]).startsWith('quote-hold:stocks:')) {
        if (holdReadFails) {
          holdReadFails = false;
          throw new Error('canceling statement due to statement timeout');
        }
        const symbol = String(params[0]).slice('quote-hold:stocks:'.length);
        return { rows: [{ held: heldSymbols.has(symbol) }], rowCount: 1 };
      }
      if (sql.includes('with due as')) {
        const claimed = pendingJobs.filter((job) => job.mode === params[0]);
        pendingJobs = pendingJobs.filter((job) => job.mode !== params[0]);
        return { rows: claimed, rowCount: claimed.length };
      }
      if (sql.includes('update public.data_quality_jobs set cursor')) {
        saved.push(String(params[1]));
        return { rows: [{}], rowCount: 1 };
      }
      if (sql.includes('insert into public.data_quality_issues')) {
        issues.set(String(params[0]), 'open');
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('update public.data_quality_issues')) {
        for (const key of params[0] as string[]) {
          resolutions.push(key);
          if (issues.has(key)) issues.set(key, 'resolved');
        }
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  return {
    db,
    state,
    issues,
    resolutions,
    saved,
    leases,
    heldSymbols,
    allowQuoteClaim: () => {
      quoteClaim = true;
    },
    failNextHoldRead: () => {
      holdReadFails = true;
    },
    addJobs: (...jobs: AuditJob[]) => {
      pendingJobs.push(...jobs);
    },
  };
};

test('quote monitoring claims its configured lease and only successful work recovers its failure', async () => {
  const run = fixture();
  let attempts = 0;
  const cooldowns: (number | undefined)[] = [];
  const worker = new QualityWorker(
    run.db as never,
    {
      ...config,
      quoteAuditEnabled: true,
      quoteAuditMs: 300_000,
      quoteSymbols: ['ALAB'],
      pollMs: 5,
    },
    run.state,
    {
      candles: async () => healthyCandles,
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
      quotes: async (_db, options) => {
        attempts += 1;
        assert.equal(options.snapshotUrl, config.quoteSnapshotUrl);
        assert.deepEqual(options.symbols, ['ALAB']);
        assert.ok(options.signal);
        cooldowns.push(options.notQuotedCooldownMs);
        if (attempts === 1) throw new Error('provider unavailable');
        if (attempts === 2) return { checked: 0, healthy: 0, mismatched: 0, unavailable: 0 };
        return { checked: 1, healthy: 0, mismatched: 0, unavailable: 1 };
      },
    },
  );
  run.allowQuoteClaim();
  worker.start();
  try {
    const key = 'service:maintenance:quotes';
    await eventually(() => run.issues.get(key) === 'open');
    await eventually(() => run.leases.filter((lease) => lease.name === 'quotes').length >= 3);
    assert.equal(attempts, 1, 'a denied lease must not audit or recover');
    assert.equal(run.state.lastQuoteAuditAt, undefined);
    assert.equal(run.resolutions.includes(key), false);
    run.allowQuoteClaim();
    await eventually(() => attempts === 2);
    assert.equal(run.issues.get(key), 'open', 'skipped work cannot recover a worker issue');
    assert.equal(run.state.lastQuoteAuditAt, undefined);
    assert.equal(run.state.quoteAudit, undefined);
    assert.equal(run.state.sentinelQuoteAudit, undefined, 'a sentinel checking nothing writes nothing');
    assert.equal(run.state.lastSentinelQuoteAuditAt, undefined);
    run.allowQuoteClaim();
    await eventually(() => run.issues.get(key) === 'resolved');
    assert.equal(attempts, 3);
    assert.deepEqual(run.state.sentinelQuoteAudit, run.state.quoteAudit);
    assert.equal(run.state.lastSentinelQuoteAuditAt, run.state.lastQuoteAuditAt);
    assert.deepEqual(cooldowns, [undefined, undefined, undefined], 'sentinels are never held back');
    assert.deepEqual(run.state.quoteAudit, {
      symbols: ['ALAB'],
      checked: 1,
      healthy: 0,
      mismatched: 0,
      unavailable: 1,
    });
    assert.ok(run.state.lastQuoteAuditAt);
    assert.ok(
      run.leases
        .filter((lease) => lease.name === 'quotes')
        .every((lease) => lease.duration === 300_000),
    );
  } finally {
    await worker.stop();
  }
});

test('daily stock tail quotes run after candle persistence and quote failure leaves candle progress saved', async () => {
  const jobs = [
    stockJob('IBM'),
    stockJob('ALAB'),
    stockJob('7203.T'),
    stockJob('NVDA', { interval: '1w' }),
    stockJob('MSFT', { mode: 'history' }),
    stockJob('GSPC', { venue: 'indices' }),
  ];
  const run = fixture(jobs);
  const symbols: string[] = [];
  const cooldowns: (number | undefined)[] = [];
  const worker = new QualityWorker(
    run.db as never,
    { ...config, quoteAuditEnabled: true, quoteSymbols: ['ALAB'], pollMs: 5 },
    run.state,
    {
      candles: async () => healthyCandles,
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
      quotes: async (_db, options) => {
        symbols.push(...options.symbols);
        cooldowns.push(options.notQuotedCooldownMs);
        assert.ok(run.saved.includes('IBM'));
        assert.ok(run.resolutions.includes('stocks:IBM:1d:tail'));
        throw new Error('quote endpoint down');
      },
    },
  );
  worker.start();
  try {
    await eventually(
      () => run.state.completed === jobs.length && run.issues.has('service:quote-worker:IBM'),
    );
    assert.deepEqual(symbols, ['IBM']);
    assert.deepEqual(cooldowns, [QUOTE_NOT_QUOTED_COOLDOWN_MS]);
    assert.equal(run.saved.length, jobs.length);
    assert.equal(run.state.failed, 1);
    assert.equal(run.issues.get('service:quote-worker:IBM'), 'open');
    assert.equal(
      run.issues.has('quote:stocks:IBM'),
      false,
      'unexpected errors cannot overwrite fenced quote incidents',
    );
  } finally {
    await worker.stop();
  }
});

test('a quote worker error recovers only when its symbol is actually checked', async () => {
  const run = fixture([stockJob('IBM')]);
  let ibmAttempts = 0;
  const worker = new QualityWorker(
    run.db as never,
    { ...config, quoteAuditEnabled: true, quoteSymbols: ['ALAB'], pollMs: 5 },
    run.state,
    {
      candles: async () => healthyCandles,
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
      quotes: async (_db, options) => {
        if (options.symbols[0] === 'IBM') {
          ibmAttempts += 1;
          if (ibmAttempts === 1) throw new Error('unexpected quote failure');
          if (ibmAttempts === 2) return { checked: 0, healthy: 0, mismatched: 0, unavailable: 0 };
        }
        return { checked: 1, healthy: 1, mismatched: 0, unavailable: 0 };
      },
    },
  );
  worker.start();
  try {
    const key = 'service:quote-worker:IBM';
    await eventually(() => run.issues.get(key) === 'open');
    run.addJobs(stockJob('IBM'));
    await eventually(() => ibmAttempts === 2);
    assert.equal(run.issues.get(key), 'open');
    assert.equal(run.state.lastQuoteAuditAt, undefined);
    assert.equal(run.state.quoteAudit, undefined);
    run.addJobs(stockJob('MSFT'));
    await eventually(() => run.state.quoteAudit?.symbols[0] === 'MSFT');
    assert.equal(run.state.sentinelQuoteAudit, undefined, 'a per-job audit is not the sentinel');
    assert.equal(run.state.lastSentinelQuoteAuditAt, undefined);
    assert.equal(run.issues.get(key), 'open', 'another symbol cannot recover IBM');
    assert.equal(run.resolutions.includes(key), false);
    run.addJobs(stockJob('IBM'));
    await eventually(() => run.issues.get(key) === 'resolved');
    assert.equal(ibmAttempts, 3);
    assert.deepEqual(run.state.quoteAudit?.symbols, ['IBM']);
  } finally {
    await worker.stop();
  }
});

test('disabled quote monitoring neither claims the maintenance lease nor invokes per-series quotes', async () => {
  const run = fixture([stockJob('IBM')]);
  let quoteCalls = 0;
  const worker = new QualityWorker(
    run.db as never,
    { ...config, quoteAuditEnabled: false, pollMs: 5 },
    run.state,
    {
      candles: async () => healthyCandles,
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
      quotes: async () => {
        quoteCalls += 1;
        throw new Error('disabled monitor must not access the network');
      },
    },
  );
  run.allowQuoteClaim();
  worker.start();
  try {
    await eventually(() => run.state.completed === 1);
    assert.equal(quoteCalls, 0);
    assert.equal(
      run.leases.some((lease) => lease.name === 'quotes'),
      false,
    );
    assert.equal(run.state.lastQuoteAuditAt, undefined);
  } finally {
    await worker.stop();
  }
});

test('a held symbol is not asked again, and reading its hold recovers its worker failure', async () => {
  const run = fixture([stockJob('XSIMS')]);
  let quoteCalls = 0;
  const worker = new QualityWorker(
    run.db as never,
    { ...config, quoteAuditEnabled: true, quoteSymbols: ['ALAB'], pollMs: 5 },
    run.state,
    {
      candles: async () => healthyCandles,
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
      // As the real audit does: a held symbol's claim is refused, so nothing is checked.
      quotes: async (_db, options) => {
        quoteCalls += 1;
        const checked = run.heldSymbols.has(options.symbols[0] ?? '') ? 0 : 1;
        return { checked, healthy: 0, mismatched: 0, unavailable: checked };
      },
    },
  );
  run.heldSymbols.add('XSIMS');
  run.failNextHoldRead();
  worker.start();
  try {
    const key = 'service:quote-worker:XSIMS';
    await eventually(() => run.issues.get(key) === 'open');
    run.addJobs(stockJob('XSIMS'));
    await eventually(() => run.issues.get(key) === 'resolved');
    assert.equal(quoteCalls, 0, 'a held symbol is never asked again');
  } finally {
    await worker.stop();
  }
});

test('a series the live lane re-audits asks its quote again only after the recheck interval', async () => {
  const run = fixture([stockJob('IBM')]);
  let ibmAttempts = 0;
  const symbols: string[] = [];
  const worker = new QualityWorker(
    run.db as never,
    {
      ...config,
      quoteAuditEnabled: true,
      quoteSymbols: ['ALAB'],
      pollMs: 5,
      recheckMs: 15 * 60_000,
    },
    run.state,
    {
      candles: async () => healthyCandles,
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
      quotes: async (_db, options) => {
        symbols.push(...options.symbols);
        if (options.symbols[0] === 'IBM') {
          ibmAttempts += 1;
          if (ibmAttempts === 1) throw new Error('unexpected quote failure');
          if (ibmAttempts === 2) return { checked: 0, healthy: 0, mismatched: 0, unavailable: 0 };
        }
        return { checked: 1, healthy: 0, mismatched: 0, unavailable: 1 };
      },
    },
  );
  // Each re-claim below arrives milliseconds after the last, as the live lane's do.
  const reclaim = async (symbol: string, completed: number) => {
    run.addJobs(stockJob(symbol));
    await eventually(() => run.state.completed === completed);
  };
  worker.start();
  try {
    await eventually(() => run.issues.get('service:quote-worker:IBM') === 'open');
    // A failed audit and a refused one start no interval: both re-claims ask again.
    await reclaim('IBM', 2);
    await eventually(() => ibmAttempts === 2);
    await reclaim('IBM', 3);
    await eventually(() => ibmAttempts === 3);
    assert.equal(run.issues.get('service:quote-worker:IBM'), 'resolved');
    await reclaim('IBM', 4);
    // Turns run one at a time, so MSFT's quote proves IBM's fourth turn has finished.
    await reclaim('MSFT', 5);
    await eventually(() => symbols.includes('MSFT'));
    assert.equal(ibmAttempts, 3, 'a completed audit holds the quote for the recheck interval');
    assert.deepEqual(symbols, ['IBM', 'IBM', 'IBM', 'MSFT']);
  } finally {
    await worker.stop();
  }
});

test('a series audited again after the recheck interval asks its quote again', async () => {
  const run = fixture([stockJob('IBM')]);
  const symbols: string[] = [];
  const worker = new QualityWorker(
    run.db as never,
    { ...config, quoteAuditEnabled: true, quoteSymbols: ['ALAB'], pollMs: 5, recheckMs: 1 },
    run.state,
    {
      candles: async () => healthyCandles,
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
      quotes: async (_db, options) => {
        symbols.push(...options.symbols);
        return { checked: 1, healthy: 1, mismatched: 0, unavailable: 0 };
      },
    },
  );
  worker.start();
  try {
    await eventually(() => symbols.length === 1);
    await delay(5);
    run.addJobs(stockJob('IBM'));
    await eventually(() => symbols.length === 2);
    assert.deepEqual(symbols, ['IBM', 'IBM']);
  } finally {
    await worker.stop();
  }
});

test('a one-symbol audit after the sentinel run replaces the latest batch but not the sentinel batch', async () => {
  const run = fixture();
  const worker = new QualityWorker(
    run.db as never,
    { ...config, quoteAuditEnabled: true, quoteSymbols: ['ALAB', 'SPY'], pollMs: 5 },
    run.state,
    {
      candles: async () => healthyCandles,
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
      quotes: async (_db, options) =>
        options.symbols[0] === 'IBM'
          ? { checked: 1, healthy: 0, mismatched: 0, unavailable: 1 }
          : { checked: 2, healthy: 2, mismatched: 0, unavailable: 0 },
    },
  );
  run.allowQuoteClaim();
  worker.start();
  try {
    await eventually(() => run.state.sentinelQuoteAudit !== undefined);
    const sentinelBatch = {
      symbols: ['ALAB', 'SPY'],
      checked: 2,
      healthy: 2,
      mismatched: 0,
      unavailable: 0,
    };
    assert.deepEqual(run.state.sentinelQuoteAudit, sentinelBatch);
    const sentinelCompletedAt = run.state.lastSentinelQuoteAuditAt;
    assert.ok(sentinelCompletedAt);
    await delay(2);
    run.addJobs(stockJob('IBM'));
    await eventually(() => run.state.quoteAudit?.symbols[0] === 'IBM');
    assert.deepEqual(run.state.quoteAudit, {
      symbols: ['IBM'],
      checked: 1,
      healthy: 0,
      mismatched: 0,
      unavailable: 1,
    });
    assert.ok(Number(run.state.lastQuoteAuditAt) > sentinelCompletedAt);
    assert.deepEqual(run.state.sentinelQuoteAudit, sentinelBatch);
    assert.equal(run.state.lastSentinelQuoteAuditAt, sentinelCompletedAt);
  } finally {
    await worker.stop();
  }
});

test('worker_failed logs a redacted message cut to 200 characters and keeps it off the issue row', async () => {
  const run = fixture();
  const secret = 'Bearer abc.def.ghi';
  const worker = new QualityWorker(
    run.db as never,
    { ...config, quoteAuditEnabled: true, quoteSymbols: ['ALAB'], pollMs: 5 },
    run.state,
    {
      candles: async () => healthyCandles,
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
      quotes: async () => {
        throw new Error(`fetch postgresql://quality:hunter2@db/x failed: ${secret} ${'x'.repeat(400)}`);
      },
    },
  );
  const lines: Record<string, unknown>[] = [];
  const issueDetails: string[] = [];
  const query = run.db.query.bind(run.db);
  run.db.query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes('insert into public.data_quality_issues')) issueDetails.push(String(params[7]));
    return query(sql, params);
  };
  const write = process.stderr.write;
  process.stderr.write = ((chunk: string) => {
    for (const line of String(chunk).split('\n')) {
      if (line.includes('"event":"worker_failed"')) lines.push(JSON.parse(line));
    }
    return true;
  }) as typeof process.stderr.write;
  run.allowQuoteClaim();
  worker.start();
  try {
    await eventually(() => lines.length > 0 && issueDetails.length > 0);
  } finally {
    await worker.stop();
    process.stderr.write = write;
  }
  const message = String(lines[0]!.errorMessage);
  assert.equal(lines[0]!.worker, 'maintenance:quotes');
  assert.equal(lines[0]!.errorCategory, 'Error');
  assert.equal(message.length, 200);
  assert.ok(message.startsWith('fetch postgresql://[REDACTED]@db/x failed: [REDACTED] x'), message);
  assert.equal(message.includes('hunter2'), false);
  assert.equal(message.includes('abc.def.ghi'), false);
  assert.deepEqual(JSON.parse(issueDetails[0]!), {
    worker: 'maintenance:quotes',
    errorCategory: 'Error',
  });
});

import { SCANNER_ALGO_VERSION } from '../../../packages/scanner-core/src/index.ts';

import { config } from './config.ts';
import { createDb, deleteStaleVersionRows, enqueueStaleSeries } from './db.ts';
import { FundamentalsWorker } from './fundamentals-worker.ts';
import { isInterval } from './intervals.ts';
import { createServer } from './server.ts';
import { SnapshotWorker } from './snapshot-worker.ts';
import { SymbolDirectoryWorker } from './symbol-directory-worker.ts';

if (!config.databaseUrl) {
  console.error('[scanner] DATABASE_URL is required.');
  process.exit(1);
}

const unknownIntervals = config.snapshotIntervals.filter((interval) => !isInterval(interval));
if (unknownIntervals.length > 0) {
  console.error(`[scanner] SCANNER_SNAPSHOT_INTERVALS contains unknown intervals: ${unknownIntervals.join(', ')}.`);
  process.exit(1);
}

const db = createDb(config.databaseUrl, config.dbPoolMax);

const snapshotWorker = new SnapshotWorker(db, {
  intervals: config.snapshotIntervals,
  bars: config.snapshotBars,
  batchSize: config.snapshotBatchSize,
  concurrency: config.snapshotConcurrency,
  idlePollMs: config.snapshotIdlePollMs,
  leaseMs: config.snapshotLeaseMs,
});
const fundamentalsWorker = new FundamentalsWorker(db, {
  refreshMs: config.fundamentalsRefreshMs,
  timeoutMs: config.fundamentalsTimeoutMs,
});

const symbolDirectoryWorker = new SymbolDirectoryWorker(db, {
  refreshMs: config.symbolDirectoryRefreshMs,
  timeoutMs: config.symbolDirectoryTimeoutMs,
  minPruneRows: config.symbolDirectoryMinPruneRows,
});

const server = createServer(db, {
  maintainedIntervals: config.snapshotIntervals,
  fundamentalsStaleMs: config.fundamentalsStaleMs,
  maxLimit: config.scanMaxLimit,
  maxRows: config.scanMaxRows,
  maxInFlight: config.scanMaxInFlight,
  maxBodyBytes: config.scanMaxBodyBytes,
  refineConcurrency: config.refineConcurrency,
  refineMaxCandidates: config.refineMaxCandidates,
  symbolDirectoryMaxLimit: config.symbolDirectoryMaxLimit,
});

// A version bump invalidates every stored row, and only candle writes feed the refresh queue, so
// without this pass a symbol whose candles are quiet would never be recomputed and the scanner would
// stay dark. Failing here is not fatal: the queue may already hold the work, and refusing to start
// would turn a slow catch-up query into an outage.
if (config.snapshotWorkerEnabled) {
  void enqueueStaleSeries(db, config.snapshotIntervals, SCANNER_ALGO_VERSION)
    .then(async (queued) => {
      if (queued > 0) console.log(`[scanner] queued ${queued} series with no current snapshot row`);
      const removed = await deleteStaleVersionRows(db, SCANNER_ALGO_VERSION);
      if (removed > 0) console.log(`[scanner] removed ${removed} rows from a previous algorithm version`);
    })
    .catch((error) => console.error('[scanner] stale-series sweep failed:', error));
}

if (config.snapshotWorkerEnabled) snapshotWorker.start();
if (config.fundamentalsWorkerEnabled) fundamentalsWorker.start();
if (config.symbolDirectoryWorkerEnabled) symbolDirectoryWorker.start();

server.listen(config.port, () => {
  console.log(
    `[scanner] listening on :${config.port}; algo=${SCANNER_ALGO_VERSION}, intervals=${config.snapshotIntervals.join(',')}, snapshot worker=${config.snapshotWorkerEnabled ? 'on' : 'off'}, fundamentals worker=${config.fundamentalsWorkerEnabled ? 'on' : 'off'}, symbol directory worker=${config.symbolDirectoryWorkerEnabled ? 'on' : 'off'}`,
  );
});

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[scanner] shutting down');
  server.close();
  void Promise.all([snapshotWorker.stop(), fundamentalsWorker.stop(), symbolDirectoryWorker.stop()])
    .then(() => db.end())
    .then(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

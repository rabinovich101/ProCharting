import { SCANNER_ALGO_VERSION } from '../../../packages/scanner-core/src/index.ts';

import {
  closeHttpServer,
  runGracefulShutdown,
  shutdownTimeoutFromEnv,
} from '../../graceful-shutdown.ts';
import { config } from './config.ts';
import { enqueuePendingTwoHourRows, enqueueStaleSeries } from './db.ts';
import { createScannerDatabasePools } from './database-pools.ts';
import { createFinancialsWorker } from './financials-worker.ts';
import { FundamentalsWorker } from './fundamentals-worker.ts';
import { isInterval, scannerMaintainedIntervals } from './intervals.ts';
import { ScannerWorkerLeader, type AdvisoryLockClient } from './leader-lock.ts';
import { createServer } from './server.ts';
import { SessionBarWorker } from './session-bar-worker.ts';
import { SnapshotWorker } from './snapshot-worker.ts';
import { SymbolClassificationWorker } from './symbol-classification-worker.ts';
import { SymbolDirectoryWorker } from './symbol-directory-worker.ts';
import { activateScannerWorkers } from './worker-activation.ts';

if (!config.databaseUrl) {
  console.error('[scanner] DATABASE_URL is required.');
  process.exit(1);
}

const unknownIntervals = config.snapshotIntervals.filter((interval) => !isInterval(interval));
if (unknownIntervals.length > 0) {
  console.error(`[scanner] SCANNER_SNAPSHOT_INTERVALS contains unknown intervals: ${unknownIntervals.join(', ')}.`);
  process.exit(1);
}

const workersEnabled =
  config.snapshotWorkerEnabled ||
  config.fundamentalsWorkerEnabled ||
  config.sessionBarsWorkerEnabled ||
  config.symbolDirectoryWorkerEnabled ||
  config.symbolClassificationWorkerEnabled ||
  config.financialsWorkerEnabled;
const databases = createScannerDatabasePools(config.databaseUrl, config.dbPoolMax, workersEnabled);

const snapshotWorker = new SnapshotWorker(databases.background, {
  intervals: config.snapshotIntervals,
  bars: config.snapshotBars,
  batchSize: config.snapshotBatchSize,
  concurrency: config.snapshotConcurrency,
  cpuWorkers: config.snapshotCpuWorkers,
  idlePollMs: config.snapshotIdlePollMs,
  leaseMs: config.snapshotLeaseMs,
});
const fundamentalsWorker = new FundamentalsWorker(databases.background, {
  refreshMs: config.fundamentalsRefreshMs,
  timeoutMs: config.fundamentalsTimeoutMs,
  minPruneRows: config.fundamentalsMinPruneRows,
});
const sessionBarWorker = new SessionBarWorker(databases.background, {
  refreshMs: config.sessionBarsRefreshMs,
  timeoutMs: config.sessionBarsTimeoutMs,
  refreshPerCycle: config.sessionBarsRefreshPerCycle,
});

const symbolDirectoryWorker = new SymbolDirectoryWorker(databases.background, {
  refreshMs: config.symbolDirectoryRefreshMs,
  timeoutMs: config.symbolDirectoryTimeoutMs,
  minPruneRows: config.symbolDirectoryMinPruneRows,
});

const symbolClassificationWorker = new SymbolClassificationWorker(databases.background, {
  refreshMs: config.symbolClassificationRefreshMs,
  timeoutMs: config.symbolClassificationTimeoutMs,
});

// `null` unless SCANNER_FINANCIALS_WORKER_ENABLED=1.
const financialsWorker = createFinancialsWorker(databases.background, {
  enabled: config.financialsWorkerEnabled,
  secUserAgent: config.secEdgarUserAgent,
  secSpacingMs: config.financialsSecSpacingMs,
  secTimeoutMs: config.financialsSecTimeoutMs,
  tradingviewTimeoutMs: config.financialsTradingViewTimeoutMs,
  batchSize: config.financialsBatchSize,
  idlePollMs: config.financialsIdlePollMs,
  prewarmCount: config.financialsPrewarmCount,
  quoteEnabled: config.financialsQuoteEnabled,
  yahooEnabled: config.financialsYahooEnabled,
  fundEnabled: config.financialsFundEnabled,
});

let workerLeadershipReady = !workersEnabled;

const server = createServer(databases.api, {
  // The derived `2h` rows are maintained with their `1h` source; they are not a configured interval.
  maintainedIntervals: scannerMaintainedIntervals(config.snapshotIntervals),
  fundamentalsStaleMs: config.fundamentalsStaleMs,
  maxLimit: config.scanMaxLimit,
  maxRows: config.scanMaxRows,
  maxInFlight: config.scanMaxInFlight,
  maxBodyBytes: config.scanMaxBodyBytes,
  refineConcurrency: config.refineConcurrency,
  refineMaxCandidates: config.refineMaxCandidates,
  proscriptMaxSets: config.proscriptMaxSets,
  proscriptSettingsTtlMs: config.proscriptSettingsTtlMs,
  proscriptSweepRetryMs: config.proscriptSweepRetryMs,
  trendlineMaxSets: config.trendlineMaxSets,
  trendlineSettingsTtlMs: config.trendlineSettingsTtlMs,
  trendlineSweepRetryMs: config.trendlineSweepRetryMs,
  trendlineSnapshotMaxBars: config.trendlineSnapshotMaxBars,
  volumeZoneMaxSets: config.volumeZoneMaxSets,
  volumeZoneSettingsTtlMs: config.volumeZoneSettingsTtlMs,
  volumeZoneSweepRetryMs: config.volumeZoneSweepRetryMs,
  symbolDirectoryMaxLimit: config.symbolDirectoryMaxLimit,
  symbolClassificationMaxSymbols: config.symbolClassificationMaxSymbols,
  healthDb: databases.health,
  isReady: workersEnabled ? (): boolean => workerLeadershipReady : undefined,
});

const stopWorkers = async (): Promise<void> => {
  await Promise.all([
    snapshotWorker.stop(),
    fundamentalsWorker.stop(),
    sessionBarWorker.stop(),
    symbolDirectoryWorker.stop(),
    symbolClassificationWorker.stop(),
    financialsWorker?.stop(),
  ]);
};

const workerLeader = workersEnabled
  ? new ScannerWorkerLeader({
      connect: async (): Promise<AdvisoryLockClient> =>
        (await databases.background.connect()) as AdvisoryLockClient,
      heartbeatIntervalMs: config.leaderHeartbeatIntervalMs,
      heartbeatTimeoutMs: config.leaderHeartbeatTimeoutMs,
      // Order matters here, and `worker-activation.ts` owns it: readiness is published before the
      // stale-series sweep, which rebuilds older rows in place and grows with the candle lake.
      // The sweep stays under the worker lock so duplicate pods share one activation boundary.
      onLeadershipStart: async (signal, lockClient): Promise<void> =>
        activateScannerWorkers({
          aborted: () => signal.aborted,
          startWorkers: () => {
            if (config.snapshotWorkerEnabled) snapshotWorker.start();
            if (config.fundamentalsWorkerEnabled) fundamentalsWorker.start();
            if (config.sessionBarsWorkerEnabled) sessionBarWorker.start();
            if (config.symbolDirectoryWorkerEnabled) symbolDirectoryWorker.start();
            if (config.symbolClassificationWorkerEnabled) symbolClassificationWorker.start();
            financialsWorker?.start();
          },
          markReady: () => {
            workerLeadershipReady = true;
            console.log('[scanner] acquired worker leadership');
          },
          sweepStaleSeries: async () => {
            if (!config.snapshotWorkerEnabled) return 0;
            // The derived rows first: a read of the hourly snapshot rows, queued ahead of the lake
            // walk below, which takes far longer. On a closed market nothing else would queue them.
            const twoHourSources = scannerMaintainedIntervals(config.snapshotIntervals).includes('2h')
              ? await enqueuePendingTwoHourRows(lockClient, SCANNER_ALGO_VERSION)
              : 0;
            return (
              twoHourSources +
              (await enqueueStaleSeries(lockClient, config.snapshotIntervals, SCANNER_ALGO_VERSION))
            );
          },
          onSwept: (queued) => {
            if (queued > 0) {
              console.log(`[scanner] queued ${queued} series with no current snapshot row`);
            }
          },
          onSweepFailed: (error) => console.error('[scanner] stale-series sweep failed:', error),
        }),
      onLeadershipEnd: async (): Promise<void> => {
        workerLeadershipReady = false;
        await stopWorkers();
      },
    })
  : null;

let shuttingDown = false;
const shutdown = (cause?: unknown): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  const exitCode = cause === undefined ? 0 : 1;
  if (cause !== undefined) console.error('[scanner] worker leadership failed:', cause);
  console.log('[scanner] shutting down');
  void runGracefulShutdown({
    closeServer: () => closeHttpServer(server),
    stopWorkers: () => (workerLeader ? workerLeader.stop() : stopWorkers()),
    closeDatabase: () => databases.close(),
    timeoutMs: shutdownTimeoutFromEnv(process.env.SHUTDOWN_TIMEOUT_MS),
  }).then(
    () => process.exit(exitCode),
    (error) => {
      console.error('[scanner] graceful shutdown failed:', error);
      process.exit(1);
    },
  );
};

process.on('SIGTERM', () => shutdown());
process.on('SIGINT', () => shutdown());

server.listen(config.port, () => {
  console.log(
    `[scanner] listening on :${config.port}; algo=${SCANNER_ALGO_VERSION}, intervals=${config.snapshotIntervals.join(',')}, snapshot worker=${config.snapshotWorkerEnabled ? `on (${Math.min(config.snapshotCpuWorkers, config.snapshotConcurrency)} cpu)` : 'off'}, fundamentals worker=${config.fundamentalsWorkerEnabled ? 'on' : 'off'}, session bar worker=${config.sessionBarsWorkerEnabled ? `on (${config.sessionBarsRefreshPerCycle}/cycle)` : 'off'}, symbol directory worker=${config.symbolDirectoryWorkerEnabled ? 'on' : 'off'}, symbol classification worker=${config.symbolClassificationWorkerEnabled ? 'on' : 'off'}, financials worker=${financialsWorker ? 'on' : 'off'}`,
  );
});

if (workerLeader) {
  void workerLeader.start().catch((error) => {
    if (!shuttingDown) shutdown(error);
  });
}

import {
  closeHttpServer,
  runGracefulShutdown,
  shutdownTimeoutFromEnv,
} from '../../graceful-shutdown.ts';
import { config } from './config.ts';
import { BacktestWorker, createBacktestApi } from './backtests.ts';
import { BreadthWorker } from './breadth-worker.ts';
import { createDb, logIdleClientErrors } from './db.ts';
import { createServer } from './server.ts';
import { loadBacktestUniverse } from './universe.ts';
import { PythonRunnerClient } from './python-runner.ts';
import { createProScriptScreenApi } from './proscript-screen.ts';

if (!config.databaseUrl) {
  console.error('[market-data] DATABASE_URL is required.');
  process.exit(1);
}
if (config.pythonRunnerSocketPath && config.pythonRunnerUrl) {
  console.error(
    '[market-data] configure only one of PYTHON_RUNNER_SOCKET_PATH or PYTHON_RUNNER_URL.',
  );
  process.exit(1);
}

const db = createDb(config.databaseUrl, config.dbPoolMax);
logIdleClientErrors(db);
const universe = loadBacktestUniverse();
const pythonRunnerEndpoint = config.pythonRunnerSocketPath
  ? { socketPath: config.pythonRunnerSocketPath }
  : config.pythonRunnerUrl || null;
const pythonCompiler = pythonRunnerEndpoint
  ? new PythonRunnerClient(pythonRunnerEndpoint, { timeoutMs: config.pythonRunnerTimeoutMs })
  : undefined;
const backtests = createBacktestApi(db, universe, {
  maxActiveSelectedRuns: config.backtestMaxActiveSelectedRuns,
  pythonCompiler,
});
const proscriptScreens = createProScriptScreenApi(db, universe);
const worker = new BacktestWorker(db, {
  leaseMs: config.backtestLeaseMs,
  pollMs: config.backtestPollMs,
  retentionMs: config.backtestRetentionDays * 24 * 60 * 60 * 1_000,
  cleanupIntervalMs: config.backtestCleanupIntervalMs,
});
const breadthWorker = new BreadthWorker(db, {
  pollMs: config.breadthPollMs,
  tailIntervalMs: config.breadthTailIntervalMs,
  tailHorizonMs: config.breadthTailHorizonDays * 24 * 60 * 60 * 1_000,
  leaseMs: config.breadthLeaseMs,
  buildChunkMembers: config.breadthBuildChunkMembers,
  tailChunkMembers: config.breadthTailChunkMembers,
  membershipSettleMs: config.breadthMembershipSettleMs,
  nightStartHourUtc: config.breadthNightStartHourUtc,
  nightEndHourUtc: config.breadthNightEndHourUtc,
  maxBuildAgeMs: config.breadthMaxBuildAgeDays * 24 * 60 * 60 * 1_000,
});
const server = createServer(db, {
  backtests,
  indicators: pythonCompiler,
  proscriptScreens,
  backtestWorkerHealth: () => ({ enabled: config.backtestWorkerEnabled, ...worker.health() }),
});

if (config.backtestWorkerEnabled) worker.start();
if (config.breadthWorkerEnabled) breadthWorker.start();

server.listen(config.port, () => {
  console.log(
    `[market-data] listening on :${config.port}; backtest universe=${universe.version} (${universe.symbols.length}), worker=${config.backtestWorkerEnabled ? 'on' : 'off'}, breadth=${config.breadthWorkerEnabled ? 'on' : 'off'}, python=${pythonCompiler ? 'ast-only' : 'off'}`,
  );
});

let shuttingDown = false;
const shutdown = (): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[market-data] shutting down');
  void runGracefulShutdown({
    closeServer: () => closeHttpServer(server),
    stopWorkers: async () => {
      await Promise.all([worker.stop(), breadthWorker.stop()]);
    },
    closeDatabase: () => db.end(),
    timeoutMs: shutdownTimeoutFromEnv(process.env.SHUTDOWN_TIMEOUT_MS),
  }).then(
    () => process.exit(0),
    (error) => {
      console.error('[market-data] graceful shutdown failed:', error);
      process.exit(1);
    },
  );
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

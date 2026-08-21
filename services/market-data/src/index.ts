import { config } from './config.ts';
import { BacktestWorker, createBacktestApi } from './backtests.ts';
import { createDb } from './db.ts';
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
const server = createServer(db, { backtests, proscriptScreens });

if (config.backtestWorkerEnabled) worker.start();

server.listen(config.port, () => {
  console.log(
    `[market-data] listening on :${config.port}; backtest universe=${universe.version} (${universe.symbols.length}), worker=${config.backtestWorkerEnabled ? 'on' : 'off'}, python=${pythonCompiler ? 'ast-only' : 'off'}`,
  );
});

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[market-data] shutting down');
  server.close();
  void worker
    .stop()
    .then(() => db.end())
    .then(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

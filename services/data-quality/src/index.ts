import { createDb } from '../../market-data/src/db.ts';
import {
  closeHttpServer,
  runGracefulShutdown,
  shutdownTimeoutFromEnv,
} from '../../graceful-shutdown.ts';
import { config } from './config.ts';
import { qualitySchemaReady } from './db.ts';
import { errorCategory, logQualityEvent } from './logger.ts';
import { validateAlertWebhook } from './notifications.ts';
import { createQualityServer } from './server.ts';
import type { WorkerState } from './types.ts';
import { QualityWorker } from './worker.ts';

if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');
validateAlertWebhook(config.alertWebhookUrl);
const db = createDb(config.databaseUrl, config.concurrency + 4);
db.on('connect', (client) => {
  void client.query("set statement_timeout = '45s'").catch(() => undefined);
});
db.on('error', (error) =>
  logQualityEvent('error', 'database_connection_failed', { errorCategory: errorCategory(error) }),
);
try {
  await qualitySchemaReady(db);
} catch (error) {
  logQualityEvent('error', 'startup_failed', { errorCategory: errorCategory(error) });
  await db.end();
  process.exit(1);
}
const state: WorkerState = {
  startedAt: Date.now(),
  lastProgressAt: Date.now(),
  lastScannerAuditAt: null,
  lastQuoteAuditAt: null,
  lastSentinelQuoteAuditAt: null,
  sentinelQuoteAudit: null,
  completed: 0,
  failed: 0,
  stopping: false,
};
const worker = new QualityWorker(db, config, state);
const server = createQualityServer(db, state, config.enabled, config);
server.listen(config.port, () =>
  logQualityEvent('info', 'listening', {
    port: config.port,
    enabled: config.enabled,
    catalogue: config.catalogueIntervals,
  }),
);
if (config.enabled) worker.start();

const shutdown = (): void => {
  if (state.stopping) return;
  state.stopping = true;
  void runGracefulShutdown({
    closeServer: () => closeHttpServer(server),
    stopWorkers: () => worker.stop(),
    closeDatabase: () => db.end(),
    timeoutMs: shutdownTimeoutFromEnv(process.env.SHUTDOWN_TIMEOUT_MS),
  }).then(
    () => process.exit(0),
    (error: unknown) => {
      logQualityEvent('error', 'shutdown_failed', { errorCategory: errorCategory(error) });
      process.exit(1);
    },
  );
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

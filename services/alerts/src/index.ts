import { createDb } from '../../market-data/src/db.ts';
import {
  closeHttpServer,
  runGracefulShutdown,
  shutdownTimeoutFromEnv,
} from '../../graceful-shutdown.ts';
import { ScannerWorkerLeader, type AdvisoryLockClient } from '../../scanner/src/leader-lock.ts';
import { canSendEmail, readAlertsConfig } from './config.ts';
import { errorCategory, logAlertsEvent } from './logger.ts';
import { createAlertsServer } from './server.ts';
import { createWorkerState, runAlertsLoop } from './worker.ts';

/** 'PRCH', 'ALRT': its own lock, so the alerts leader never contends with the scanner's. */
const ALERTS_ADVISORY_LOCK_KEYS = [0x50524348, 0x414c5254] as const;

const config = readAlertsConfig();
if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');

const db = createDb(config.databaseUrl, 6);
db.on('connect', (client) => {
  void client.query("set statement_timeout = '30s'").catch(() => undefined);
});
db.on('error', (error) =>
  logAlertsEvent('error', 'database_connection_failed', { errorCategory: errorCategory(error) }),
);

const state = createWorkerState(config);
let stopping = false;
let loop: Promise<void> | null = null;
const leader = new ScannerWorkerLeader({
  lockKeys: ALERTS_ADVISORY_LOCK_KEYS,
  connect: async () => (await db.connect()) as unknown as AdvisoryLockClient,
  onLeadershipStart: (signal) => {
    logAlertsEvent('info', 'leadership_started');
    loop = runAlertsLoop(signal, { db, fetchImpl: fetch, config, state });
  },
  onLeadershipEnd: async () => {
    await loop;
    loop = null;
    logAlertsEvent('info', 'leadership_ended');
  },
});

const server = createAlertsServer(state, {
  enabled: config.enabled,
  pollMs: config.pollMs,
  stopping: () => stopping,
});
server.listen(config.port, () =>
  logAlertsEvent('info', 'listening', {
    port: config.port,
    enabled: config.enabled,
    sendingConfigured: canSendEmail(config),
    pollMs: config.pollMs,
  }),
);

const shutdown = (error?: unknown): void => {
  if (stopping) return;
  stopping = true;
  if (error) logAlertsEvent('error', 'leadership_lost', { errorCategory: errorCategory(error) });
  void runGracefulShutdown({
    closeServer: () => closeHttpServer(server),
    stopWorkers: () => leader.stop(),
    closeDatabase: () => db.end(),
    timeoutMs: shutdownTimeoutFromEnv(process.env.SHUTDOWN_TIMEOUT_MS),
  }).then(
    () => process.exit(error ? 1 : 0),
    (shutdownError: unknown) => {
      logAlertsEvent('error', 'shutdown_failed', { errorCategory: errorCategory(shutdownError) });
      process.exit(1);
    },
  );
};

if (config.enabled) {
  // A lost session ends leadership; exiting lets the container restart and queue for the lock.
  void leader.start().then(
    () => shutdown(stopping ? undefined : new Error('Leadership ended')),
    (error: unknown) => shutdown(error),
  );
}
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());

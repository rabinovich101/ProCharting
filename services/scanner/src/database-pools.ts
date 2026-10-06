import { createDb, type Db } from './db.ts';
import { limitPoolQueries } from './query-admission.ts';

export interface ScannerDatabasePools {
  api: Db;
  background: Db;
  /** `/health` alone, so readiness never waits behind a long request read on `api`. */
  health: Db;
  close(): Promise<void>;
}

const HEALTH_CONNECTIONS = 1;

/**
 * DB_POOL_MAX remains the combined limit, including the `/health` connection and the worker's
 * lifetime advisory-lock client.
 */
export const createScannerDatabasePools = (
  databaseUrl: string,
  totalConnections: number,
  workersEnabled: boolean,
): ScannerDatabasePools => {
  if (!Number.isSafeInteger(totalConnections) || totalConnections < 1) {
    throw new Error('DB_POOL_MAX must be a positive integer.');
  }
  if (workersEnabled && totalConnections < 4) {
    throw new Error(
      'DB_POOL_MAX must be at least 4 when scanner workers are enabled: one health connection, ' +
        'one API connection, one worker connection, and one advisory-lock connection.',
    );
  }
  if (totalConnections < 2) {
    throw new Error(
      'DB_POOL_MAX must be at least 2: one health connection and one API connection.',
    );
  }
  const sharedConnections = totalConnections - HEALTH_CONNECTIONS;
  const apiConnections = workersEnabled ? Math.min(2, sharedConnections - 2) : sharedConnections;
  const health = createDb(databaseUrl, HEALTH_CONNECTIONS);
  const api = createDb(databaseUrl, apiConnections);
  const background = workersEnabled
    ? createDb(databaseUrl, sharedConnections - apiConnections)
    : api;
  if (workersEnabled) {
    limitPoolQueries(background, sharedConnections - apiConnections - 1);
  }
  return {
    api,
    background,
    health,
    async close(): Promise<void> {
      await Promise.all(
        background === api
          ? [health.end(), api.end()]
          : [health.end(), api.end(), background.end()],
      );
    },
  };
};

import { createDb, type Db } from './db.ts';
import { limitPoolQueries } from './query-admission.ts';

export interface ScannerDatabasePools {
  api: Db;
  background: Db;
  close(): Promise<void>;
}

/** DB_POOL_MAX remains the combined limit, including the worker's lifetime advisory-lock client. */
export const createScannerDatabasePools = (
  databaseUrl: string,
  totalConnections: number,
  workersEnabled: boolean,
): ScannerDatabasePools => {
  if (!Number.isSafeInteger(totalConnections) || totalConnections < 1) {
    throw new Error('DB_POOL_MAX must be a positive integer.');
  }
  if (workersEnabled && totalConnections < 3) {
    throw new Error(
      'DB_POOL_MAX must be at least 3 when scanner workers are enabled: ' +
        'one API connection, one worker connection, and one advisory-lock connection.',
    );
  }
  const apiConnections = workersEnabled ? Math.min(2, totalConnections - 2) : totalConnections;
  const api = createDb(databaseUrl, apiConnections);
  const background = workersEnabled
    ? createDb(databaseUrl, totalConnections - apiConnections)
    : api;
  if (workersEnabled) {
    limitPoolQueries(background, totalConnections - apiConnections - 1);
  }
  return {
    api,
    background,
    async close(): Promise<void> {
      await Promise.all(background === api ? [api.end()] : [api.end(), background.end()]);
    },
  };
};

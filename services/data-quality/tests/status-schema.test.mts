import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { Db } from '../../market-data/src/db.ts';
import { createQualityServer } from '../src/server.ts';

test('operations status exposes the configured scanner cadence for freshness consumers', async () => {
  const now = Date.now();
  const server = createQualityServer(
    { query: async () => ({ rows: [] }) } as unknown as Db,
    {
      startedAt: now,
      lastProgressAt: now,
      lastScannerAuditAt: now,
      completed: 0,
      failed: 0,
      stopping: false,
    },
    true,
    {
      intervals: ['1d'],
      catalogueIntervals: ['1d'],
      unsuspectedDeferMs: 60000,
      unsuspectedFloorMs: 86400000,
      scannerAuditMs: 3600000,
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/status`,
    );
    assert.equal(response.status, 200);
    const status = await response.json();
    assert.equal(status.verification.scannerCadenceMs, 3600000);
    assert.ok(
      !Number.isNaN(Date.parse(status.readAt)),
      'readAt says when the database counts were read',
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

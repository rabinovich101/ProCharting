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
      lastQuoteAuditAt: now,
      quoteAudit: { symbols: ['IBM'], checked: 1, healthy: 0, mismatched: 0, unavailable: 1 },
      lastSentinelQuoteAuditAt: now - 1000,
      sentinelQuoteAudit: {
        symbols: ['ALAB', 'SPY'],
        checked: 2,
        healthy: 2,
        mismatched: 0,
        unavailable: 0,
      },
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
      tailSweepSloMs: 259200000,
      historySweepSloMs: 604800000,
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
    assert.equal(status.verification.guaranteedWithinMs, 86400000);
    assert.deepEqual(status.verification.sweepWithinMs, { tail: 259200000, history: 604800000 });
    assert.equal(status.verification.quotes.lastCompletedAt, now);
    assert.deepEqual(status.verification.quotes.latestBatch.symbols, ['IBM']);
    assert.equal(status.verification.quotes.sentinelCompletedAt, now - 1000);
    assert.deepEqual(status.verification.quotes.sentinelBatch, {
      symbols: ['ALAB', 'SPY'],
      checked: 2,
      healthy: 2,
      mismatched: 0,
      unavailable: 0,
    });
    assert.ok(
      !Number.isNaN(Date.parse(status.readAt)),
      'readAt says when the database counts were read',
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('operations status reports null sentinel fields before the first sentinel batch', async () => {
  const now = Date.now();
  const server = createQualityServer(
    { query: async () => ({ rows: [] }) } as unknown as Db,
    { startedAt: now, lastProgressAt: now, lastScannerAuditAt: null, completed: 0, failed: 0, stopping: false },
    true,
    {
      intervals: ['1d'],
      catalogueIntervals: ['1d'],
      unsuspectedDeferMs: 60000,
      unsuspectedFloorMs: 86400000,
      tailSweepSloMs: 259200000,
      historySweepSloMs: 604800000,
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const status = await (
      await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/status`)
    ).json();
    assert.equal(status.verification.quotes.lastCompletedAt, null);
    assert.equal(status.verification.quotes.latestBatch, null);
    assert.equal(status.verification.quotes.sentinelCompletedAt, null);
    assert.equal(status.verification.quotes.sentinelBatch, null);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

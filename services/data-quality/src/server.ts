import { createServer as createHttpServer, type Server, type ServerResponse } from 'node:http';
import type { Db } from '../../market-data/src/db.ts';
import type { QualityConfig } from './config.ts';
import { qualitySchemaReady, selectQualityIssues, selectQualityStatus } from './db.ts';
import { errorCategory, logQualityEvent } from './logger.ts';
import type { WorkerState } from './types.ts';

const json = (response: ServerResponse, status: number, value: unknown): void => {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
};

/** How long `/status` and `/metrics` reuse one read of their whole-table aggregates. */
export const QUALITY_STATUS_TTL_MS = 5 * 60_000;

/**
 * Reuses one successful read for `ttlMs`; callers that arrive while it is in flight share it. A
 * failed read is not kept.
 */
export const reuseFor = <T>(ttlMs: number, read: () => Promise<T>): (() => Promise<T>) => {
  let kept: { at: number; value: T } | undefined;
  let pending: Promise<T> | undefined;
  return () => {
    if (kept && Date.now() - kept.at < ttlMs) return Promise.resolve(kept.value);
    pending ??= read()
      .then((value) => {
        kept = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
};

/** Internal operations API: deployments must keep this port off the public ingress. */
export const createQualityServer = (
  db: Db,
  state: WorkerState,
  enabled: boolean,
  coverage: Pick<
    QualityConfig,
    | 'intervals'
    | 'catalogueIntervals'
    | 'unsuspectedDeferMs'
    | 'unsuspectedFloorMs'
    | 'tailSweepSloMs'
    | 'historySweepSloMs'
  > &
    Partial<
      Pick<
        QualityConfig,
        | 'quoteAuditEnabled'
        | 'quoteAuditMs'
        | 'quoteSymbols'
        | 'scannerAuditMs'
        | 'basisProbeEnabled'
        | 'basisProbeSpacingMs'
      >
    >,
  statusTtlMs = QUALITY_STATUS_TTL_MS,
): Server => {
  const readStatus = reuseFor(statusTtlMs, async () => ({
    readAt: new Date().toISOString(),
    ...(await selectQualityStatus(db)),
  }));
  const readOpenIssues = reuseFor(statusTtlMs, async () =>
    Number(
      (
        await db.query<{ count: string }>(
          `select count(*)::text as count from public.data_quality_issues where status = 'open'`,
        )
      ).rows[0]?.count ?? 0,
    ),
  );
  return createHttpServer((request, response) => {
    void (async (): Promise<void> => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed' });
      if (url.pathname === '/live')
        return json(response, state.stopping ? 503 : 200, { ok: !state.stopping });
      if (url.pathname === '/health') {
        await qualitySchemaReady(db);
        const progressing =
          !state.stopping && (!enabled || Date.now() - state.lastProgressAt < 120_000);
        return json(response, progressing ? 200 : 503, { ok: progressing, enabled, worker: state });
      }
      if (url.pathname === '/status') {
        // Seeding is bounded, so report which intervals the catalogue does not cover.
        return json(response, 200, {
          enabled,
          worker: state,
          seeding: {
            catalogue: coverage.catalogueIntervals,
            ingestedSeriesOnly: coverage.intervals.filter(
              (interval) => !coverage.catalogueIntervals.includes(interval),
            ),
          },
          // A series the census finds complete skips the provider for `deferMs`, but never past
          // `floorMs` since its last audit. The census sees missing bars, not wrong values, so
          // the floor is what keeps deferral a latency trade rather than a coverage loss.
          verification: {
            unsuspectedDeferMs: coverage.unsuspectedDeferMs,
            guaranteedWithinMs: coverage.unsuspectedFloorMs,
            // The owner-facing target per mode: the age `coverage` rows may reach before a sweep
            // is overdue. Provider capacity, not the floor above, sets how long a sweep takes.
            sweepWithinMs: { tail: coverage.tailSweepSloMs, history: coverage.historySweepSloMs },
            scannerCadenceMs: coverage.scannerAuditMs ?? null,
            quotes: {
              enabled: coverage.quoteAuditEnabled ?? null,
              sentinelCadenceMs: coverage.quoteAuditMs ?? null,
              sentinelSymbols: coverage.quoteSymbols ?? null,
              additionalCoverage: 'eligible_daily_stock_tail_jobs',
              instruments: ['EQUITY', 'ETF'],
              exchangeTimezone: 'America/New_York',
              unsupported: 'unavailable',
              lastCompletedAt: state.lastQuoteAuditAt ?? null,
              latestBatch: state.quoteAudit ?? null,
              // The sentinel batch alone; `latestBatch` may be a one-symbol per-job audit.
              sentinelCompletedAt: state.lastSentinelQuoteAuditAt ?? null,
              sentinelBatch: state.sentinelQuoteAudit ?? null,
            },
            // Whether each stock's stored daily history is still what the providers serve
            // (stored-basis.ts). The counts are since this process started; the open
            // `stored_basis_*` issues are in `issues`. `passSymbol` is where the pass is.
            storedBasis: {
              enabled: coverage.basisProbeEnabled ?? null,
              spacingMs: coverage.basisProbeSpacingMs ?? null,
              completed: state.storedBasisProbe?.completed ?? 0,
              mismatched: state.storedBasisProbe?.mismatched ?? 0,
              failed: state.storedBasisProbe?.failed ?? 0,
              lastCompletedAt: state.storedBasisProbe?.lastCompletedAt ?? null,
              passSymbol: state.storedBasisProbe?.passSymbol ?? null,
            },
          },
          ...(await readStatus()),
        });
      }
      if (url.pathname === '/issues') {
        const status = url.searchParams.get('status') ?? 'open';
        if (status !== 'open' && status !== 'resolved')
          return json(response, 400, { error: 'Invalid status' });
        return json(response, 200, { issues: await selectQualityIssues(db, status) });
      }
      if (url.pathname === '/metrics') {
        const openIssues = await readOpenIssues();
        response.writeHead(200, {
          'Content-Type': 'text/plain; version=0.0.4',
          'Cache-Control': 'no-store',
        });
        response.end(
          [
            '# TYPE data_quality_open_issues gauge',
            `data_quality_open_issues ${openIssues}`,
            '# TYPE data_quality_audits_total counter',
            `data_quality_audits_total ${state.completed}`,
            '# TYPE data_quality_failures_total counter',
            `data_quality_failures_total ${state.failed}`,
            '# TYPE data_quality_last_progress_seconds gauge',
            `data_quality_last_progress_seconds ${state.lastProgressAt / 1000}`,
            '',
          ].join('\n'),
        );
        return;
      }
      json(response, 404, { error: 'Not found' });
    })().catch((error: unknown) => {
      logQualityEvent('error', 'request_failed', { errorCategory: errorCategory(error) });
      json(response, 503, { error: 'Quality service unavailable' });
    });
  });
};

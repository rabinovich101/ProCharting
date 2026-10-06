import { timingSafeEqual } from 'node:crypto';
import { logHeldClientErrors, type Db } from './db.ts';

export interface BacktestWorkerHealth {
  enabled: boolean;
  running: boolean;
  lastProgressAt: number | null;
  pollMs?: number;
  leaseMs?: number;
}

/** This count-only endpoint is private and additionally requires the collector credential. */
export function acceptsOperationsToken(
  header: string | undefined,
  token: string | undefined,
): boolean {
  if (!token || token.length < 32 || !header?.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

/** A read-only transaction and statement deadline bound work independently of a disconnected caller. */
export async function readBacktestHealth(db: Db, worker: BacktestWorkerHealth | undefined) {
  const client = await db.connect();
  const stopLoggingClientErrors = logHeldClientErrors(client);
  try {
    await client.query('begin read only');
    await client.query("set local statement_timeout = '1500ms'");
    const result = await client.query<{
      queued: number;
      running: number;
      expired_leases: number;
      stalled_runs: number;
      oldest_queued_at: string | null;
    }>(`select
      count(*) filter (where status = 'queued')::int as queued,
      count(*) filter (where status = 'running')::int as running,
      count(*) filter (where status = 'running' and
        coalesce(lease_expires_at, '-infinity'::timestamptz) < now())::int as expired_leases,
      count(*) filter (where status = 'running' and
        updated_at < now() - interval '10 minutes')::int as stalled_runs,
      min(created_at) filter (where status = 'queued')::text as oldest_queued_at
      from public.strategy_backtest_runs where status in ('queued', 'running')`);
    await client.query('commit');
    const row = result.rows[0];
    if (!row) throw new Error('Backtest diagnostic count row is missing');
    return {
      queued: Number(row.queued),
      running: Number(row.running),
      expiredLeases: Number(row.expired_leases),
      stalledRuns: Number(row.stalled_runs),
      oldestQueuedAt: row.oldest_queued_at,
      worker: worker ?? { enabled: false, running: false, lastProgressAt: null },
    };
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    stopLoggingClientErrors();
    client.release();
  }
}

import type { Db } from '../../market-data/src/db.ts';
import type { QuoteAssessment, QuoteAuditLease } from './quote-audit-types.ts';

// GitHub groups by kind: unavailable evidence must keep the mismatch's incident open.
export const QUOTE_ISSUE_KIND = 'quote_consistency';

export const claimQuoteAudit = async (
  db: Db,
  symbol: string,
  durationMs: number,
): Promise<QuoteAuditLease | null> => {
  const name = `quote:stocks:${symbol}`;
  const result = await db.query<{ expires_at: string }>(
    `insert into public.data_quality_leases (name, locked_until)
     values ($1, clock_timestamp() + $2::double precision * interval '1 millisecond')
     on conflict (name) do update set locked_until = excluded.locked_until
     where public.data_quality_leases.locked_until <= clock_timestamp()
     returning locked_until::text expires_at`,
    [name, durationMs],
  );
  const expiresAt = result.rows[0]?.expires_at;
  return expiresAt ? { name, symbol, expiresAt } : null;
};

/** Ends an owned claim. `holdMs` keeps the lease closed that long, so no audit can claim it. */
export const releaseQuoteAudit = async (
  db: Db,
  lease: QuoteAuditLease,
  holdMs = 0,
): Promise<void> => {
  await db.query(
    `update public.data_quality_leases
     set locked_until = clock_timestamp() + $3::double precision * interval '1 millisecond'
     where name = $1 and locked_until = $2::timestamptz`,
    [lease.name, lease.expiresAt, holdMs],
  );
};

/** Lock and check ownership in the same statement that writes or resolves an incident. */
export const persistQuoteAssessment = async (
  db: Db,
  lease: QuoteAuditLease,
  assessment: QuoteAssessment,
): Promise<boolean> => {
  if (assessment.status === 'healthy') {
    const result = await db.query<{ accepted: boolean }>(
      `with lease as materialized (
         select name from public.data_quality_leases
         where name = $2 and locked_until = $3::timestamptz
           and locked_until > clock_timestamp() for update
       ), resolved as (
         update public.data_quality_issues set status = 'resolved', resolved_at = now(),
           notified_at = null, notification_token = null, notification_locked_until = null
         where issue_key = any($1::text[]) and status = 'open'
           and exists (select 1 from lease)
         returning issue_key, details
       ), events as (
         insert into public.data_quality_events (issue_key,event,details)
         select issue_key,'resolved',details from resolved
       ) select exists(select 1 from lease) accepted`,
      [[lease.name], lease.name, lease.expiresAt],
    );
    return result.rows[0]?.accepted === true;
  }
  const result = await db.query<{ accepted: boolean }>(
    `with lease as materialized (
       select name from public.data_quality_leases
       where name = $9 and locked_until = $10::timestamptz
         and locked_until > clock_timestamp() for update
     ), saved as (
       insert into public.data_quality_issues
         (issue_key,source,kind,venue,symbol,interval,status,details,resolved_at)
       select $1,$2,$3,$4,$5,$6,$7,$8::jsonb,null from lease
       on conflict (issue_key) do update set kind = excluded.kind, status = excluded.status,
         last_seen_at = now(), details = excluded.details, resolved_at = null,
         occurrences = public.data_quality_issues.occurrences + 1,
         notified_at = case when public.data_quality_issues.status <> excluded.status
           then null else public.data_quality_issues.notified_at end,
         notification_token = case when public.data_quality_issues.status <> excluded.status
           then null else public.data_quality_issues.notification_token end,
         notification_locked_until = case when public.data_quality_issues.status <> excluded.status
           then null else public.data_quality_issues.notification_locked_until end
       returning issue_key
     ), events as (
       insert into public.data_quality_events (issue_key,event,details)
       select issue_key,$7,$8::jsonb from saved
     ) select exists(select 1 from lease) accepted`,
    [
      lease.name,
      'service',
      QUOTE_ISSUE_KIND,
      'stocks',
      lease.symbol,
      '1d',
      'open',
      JSON.stringify({ ...assessment.details, status: assessment.status, observedAt: Date.now() }),
      lease.name,
      lease.expiresAt,
    ],
  );
  return result.rows[0]?.accepted === true;
};

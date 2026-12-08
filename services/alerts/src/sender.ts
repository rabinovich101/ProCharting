import type { Db } from '../../market-data/src/db.ts';
import type { AlertsConfig } from './config.ts';
import {
  buildChartUrl,
  buildUnsubscribeUrl,
  renderAlertEmail,
  sendAlertEmail,
  type RenderedAlertEmail,
} from './email.ts';
import type { FetchLike } from './sources.ts';

/** Minutes to wait before attempt n+1 after a retryable failure. */
const RETRY_DELAY_MINUTES = [1, 2, 5, 10, 20, 30];
/** A claimed row is hidden from other passes this long; a crash mid-send frees it after that. */
const LEASE_MINUTES = 5;
const BATCH_SIZE = 20;

interface OutboxRow {
  readonly event_id: string;
  readonly alert_id: string;
  readonly user_id: string;
  readonly triggered_at: Date;
  readonly alert_name: string;
  readonly symbol: string;
  readonly interval: string;
  readonly condition_summary: string;
  readonly message: string;
  readonly attempts: number;
  readonly subject: string | null;
  readonly text_body: string | null;
  readonly html_body: string | null;
}

export interface SenderStats {
  readonly expired: number;
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
  readonly capped: number;
  readonly skipped: number;
}

export interface SenderOptions {
  readonly db: Db;
  readonly fetchImpl: FetchLike;
  readonly config: Pick<
    AlertsConfig,
    | 'resendApiKey'
    | 'fromEmail'
    | 'unsubscribeSecret'
    | 'publicOrigin'
    | 'hourlyCap'
    | 'dailyCap'
    | 'maxEmailAgeMs'
    | 'maxAttempts'
    | 'fetchTimeoutMs'
  >;
}

export const retryDelayMinutes = (attempts: number): number =>
  RETRY_DELAY_MINUTES[Math.min(Math.max(attempts, 1), RETRY_DELAY_MINUTES.length) - 1]!;

/**
 * Marks pending emails older than the maximum age as skipped. Runs whether or not sending is
 * configured, so the first pass after keys are added cannot send a backlog of old triggers.
 */
export const expireStaleEmails = async (db: Db, maxEmailAgeMs: number): Promise<number> => {
  const result = await db.query(
    `update public.chart_alert_email_outbox
        set status = 'skipped', skip_reason = 'expired', updated_at = now()
      where status = 'pending' and created_at < now() - ($1::bigint * interval '1 millisecond')`,
    [maxEmailAgeMs],
  );
  return result.rowCount ?? 0;
};

const finish = async (
  db: Db,
  eventId: string,
  status: 'skipped' | 'capped' | 'failed',
  reason: string,
): Promise<void> => {
  await db.query(
    `update public.chart_alert_email_outbox
        set status = $2, skip_reason = $3, updated_at = now()
      where event_id = $1`,
    [eventId, status, reason],
  );
};

/**
 * One pass over due emails. Each row is leased by moving its next attempt into the future, then
 * handled outside any transaction, so a slow provider never holds a database lock.
 */
export const runSenderCycle = async ({ db, fetchImpl, config }: SenderOptions): Promise<SenderStats> => {
  const expired = await expireStaleEmails(db, config.maxEmailAgeMs);
  const { rows } = await db.query<OutboxRow>(
    `update public.chart_alert_email_outbox as outbox
        set next_attempt_at = now() + ($1::int * interval '1 minute'), updated_at = now()
      where outbox.event_id in (
              select event_id from public.chart_alert_email_outbox
               where status = 'pending' and next_attempt_at <= now()
               order by next_attempt_at
               limit $2
               for update skip locked)
      returning outbox.event_id, outbox.alert_id, outbox.user_id, outbox.triggered_at,
                outbox.alert_name, outbox.symbol, outbox.interval, outbox.condition_summary,
                outbox.message, outbox.attempts, outbox.subject, outbox.text_body,
                outbox.html_body`,
    [LEASE_MINUTES, BATCH_SIZE],
  );

  let sent = 0;
  let retried = 0;
  let failed = 0;
  let capped = 0;
  let skipped = 0;
  for (const row of rows) {
    const { rows: context } = await db.query<{
      email: string | null;
      email_confirmed_at: Date | null;
      email_unsubscribed_at: Date | null;
      sent_last_hour: string;
      sent_last_day: string;
    }>(
      `select users.email, users.email_confirmed_at, alerts.email_unsubscribed_at,
              (select count(*) from public.chart_alert_email_outbox
                where user_id = $2 and status = 'sent' and sent_at > now() - interval '1 hour')
                as sent_last_hour,
              (select count(*) from public.chart_alert_email_outbox
                where user_id = $2 and status = 'sent' and sent_at > now() - interval '1 day')
                as sent_last_day
         from auth.users as users
         left join public.chart_alerts as alerts on alerts.id = $1
        where users.id = $2`,
      [row.alert_id, row.user_id],
    );
    const recipient = context[0];
    if (!recipient?.email || !recipient.email_confirmed_at) {
      await finish(db, row.event_id, 'skipped', 'unconfirmed_recipient');
      skipped += 1;
      continue;
    }
    if (recipient.email_unsubscribed_at) {
      await finish(db, row.event_id, 'skipped', 'unsubscribed');
      skipped += 1;
      continue;
    }
    if (
      Number(recipient.sent_last_hour) >= config.hourlyCap ||
      Number(recipient.sent_last_day) >= config.dailyCap
    ) {
      await finish(db, row.event_id, 'capped', 'rate_cap');
      capped += 1;
      continue;
    }

    const unsubscribeUrl = buildUnsubscribeUrl(
      config.publicOrigin,
      config.unsubscribeSecret,
      row.alert_id,
    );
    // Rendered once and stored: Resend replays an idempotency key only for an identical request.
    let email: RenderedAlertEmail;
    if (row.subject !== null && row.text_body !== null && row.html_body !== null) {
      email = { subject: row.subject, text: row.text_body, html: row.html_body };
    } else {
      email = renderAlertEmail(
        {
          eventId: row.event_id,
          alertId: row.alert_id,
          triggeredAt: row.triggered_at,
          alertName: row.alert_name,
          symbol: row.symbol,
          interval: row.interval,
          conditionSummary: row.condition_summary,
          message: row.message,
        },
        { chartUrl: buildChartUrl(config.publicOrigin, row.symbol), unsubscribeUrl },
      );
      await db.query(
        `update public.chart_alert_email_outbox
            set subject = $2, text_body = $3, html_body = $4, updated_at = now()
          where event_id = $1`,
        [row.event_id, email.subject, email.text, email.html],
      );
    }

    const outcome = await sendAlertEmail(fetchImpl, {
      apiKey: config.resendApiKey,
      from: config.fromEmail,
      to: recipient.email,
      email,
      unsubscribeUrl,
      idempotencyKey: `alert-event/${row.event_id}`,
      timeoutMs: config.fetchTimeoutMs,
    });
    const attempts = row.attempts + 1;
    if (outcome.kind === 'sent') {
      await db.query(
        `update public.chart_alert_email_outbox
            set status = 'sent', attempts = $2, provider_message_id = $3, sent_at = now(),
                last_error = null, updated_at = now()
          where event_id = $1`,
        [row.event_id, attempts, outcome.providerId],
      );
      sent += 1;
    } else if (outcome.kind === 'retry' && attempts < config.maxAttempts) {
      await db.query(
        `update public.chart_alert_email_outbox
            set attempts = $2, last_error = $3,
                next_attempt_at = now() + ($4::int * interval '1 minute'), updated_at = now()
          where event_id = $1`,
        [row.event_id, attempts, outcome.error, retryDelayMinutes(attempts)],
      );
      retried += 1;
    } else {
      await db.query(
        `update public.chart_alert_email_outbox
            set status = 'failed', attempts = $2, last_error = $3, updated_at = now()
          where event_id = $1`,
        [row.event_id, attempts, outcome.error],
      );
      failed += 1;
    }
  }
  return { expired, sent, retried, failed, capped, skipped };
};

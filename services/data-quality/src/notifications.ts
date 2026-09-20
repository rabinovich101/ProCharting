import { randomUUID } from 'node:crypto';
import type { Db } from '../../market-data/src/db.ts';
import { errorCategory, logQualityEvent } from './logger.ts';

interface Notification {
  issue_key: string;
  kind: string;
  source: string;
  status: string;
  venue: string | null;
  symbol: string | null;
  interval: string | null;
  occurrences: string;
  details: Record<string, unknown>;
}

/** The deployment supplies a private monitoring destination; it is never accepted from HTTP input. */
export const validateAlertWebhook = (value: string): void => {
  if (!value) return;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('DATA_QUALITY_ALERT_WEBHOOK_URL must be a valid HTTP(S) URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('DATA_QUALITY_ALERT_WEBHOOK_URL must be an HTTP(S) URL without user info.');
  }
};

export const sendQualityNotifications = async (
  db: Db,
  webhookUrl: string,
  repeatMs: number,
  send: typeof fetch = fetch,
): Promise<number> => {
  if (!webhookUrl) return 0;
  const token = randomUUID();
  const claimed = await db.query<Notification>(
    `with due as (
       select issue_key from public.data_quality_issues
       where (notification_locked_until is null or notification_locked_until <= now())
         and (notified_at is null or (status = 'open' and
           notified_at < now() - $1::double precision * interval '1 millisecond'))
       order by last_seen_at limit 20 for update skip locked
     ) update public.data_quality_issues issue set notification_token = $2,
       notification_locked_until = now() + interval '1 minute'
       from due where issue.issue_key = due.issue_key returning issue.*`,
    [repeatMs, token],
  );
  if (claimed.rows.length === 0) return 0;
  try {
    const response = await send(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service: 'data-quality',
        notificationId: token,
        issues: claimed.rows.map(notificationPayload),
      }),
      signal: AbortSignal.timeout(5_000),
      redirect: 'error',
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error('AlertDeliveryFailed');
    await db.query(
      `update public.data_quality_issues set notified_at = now(),
      notification_token = null, notification_locked_until = null
      where notification_token = $1`,
      [token],
    );
    return claimed.rows.length;
  } catch (error) {
    logQualityEvent('error', 'notification_failed', {
      errorCategory: errorCategory(error),
      count: claimed.rows.length,
    });
    return 0;
  }
};

const notificationPayload = (issue: Notification): Notification => ({
  issue_key: issue.issue_key,
  kind: issue.kind,
  source: issue.source,
  status: issue.status,
  venue: issue.venue,
  symbol: issue.symbol,
  interval: issue.interval,
  occurrences: issue.occurrences,
  details: issue.details,
});

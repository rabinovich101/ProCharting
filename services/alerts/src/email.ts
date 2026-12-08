import { createHmac } from 'node:crypto';

import type { FetchLike } from './sources.ts';

export const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
const EMAIL_MESSAGE_LIMIT = 2_000;

/** What an outbox row carries to render an email (migration 055). */
export interface AlertEmailInput {
  readonly eventId: string;
  readonly alertId: string;
  readonly triggeredAt: Date;
  readonly alertName: string;
  readonly symbol: string;
  readonly interval: string;
  readonly conditionSummary: string;
  readonly message: string;
}

export interface RenderedAlertEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/**
 * The token in an unsubscribe link: an HMAC of the alert id, so the link works without a
 * sign-in and cannot be forged for another alert. The app's unsubscribe route checks it with the
 * same secret.
 */
export const createUnsubscribeToken = (secret: string, alertId: string): string =>
  createHmac('sha256', secret).update(`chart-alert-unsubscribe:${alertId}`).digest('base64url');

export const buildUnsubscribeUrl = (origin: string, secret: string, alertId: string): string => {
  const query = new URLSearchParams({ alert: alertId, token: createUnsubscribeToken(secret, alertId) });
  return `${origin}/api/alerts/unsubscribe?${query.toString()}`;
};

export const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const truncate = (value: string, limit: number): string =>
  value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;

/** Subject and bodies of one alert email. Everything the user wrote is escaped in the HTML. */
export const renderAlertEmail = (
  input: AlertEmailInput,
  links: { readonly chartUrl: string; readonly unsubscribeUrl: string },
): RenderedAlertEmail => {
  const name = input.alertName.trim() || 'Chart alert';
  const message = truncate(input.message.trim(), EMAIL_MESSAGE_LIMIT);
  const when = `${input.triggeredAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
  const lines = [
    `${name}`,
    '',
    `${input.symbol}, ${input.interval}`,
    `Condition: ${input.conditionSummary}`,
    `Triggered: ${when}`,
    ...(message ? ['', message] : []),
    '',
    `Open the chart: ${links.chartUrl}`,
    '',
    `Stop emails for this alert: ${links.unsubscribeUrl}`,
  ];
  const html = [
    '<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#131722">',
    `<p style="font-size:16px;font-weight:bold;margin:0 0 12px">${escapeHtml(name)}</p>`,
    `<p style="margin:0 0 4px">${escapeHtml(input.symbol)}, ${escapeHtml(input.interval)}</p>`,
    `<p style="margin:0 0 4px">Condition: ${escapeHtml(input.conditionSummary)}</p>`,
    `<p style="margin:0 0 12px">Triggered: ${escapeHtml(when)}</p>`,
    message ? `<p style="margin:0 0 12px;white-space:pre-wrap">${escapeHtml(message)}</p>` : '',
    `<p style="margin:0 0 16px"><a href="${escapeHtml(links.chartUrl)}">Open the chart</a></p>`,
    `<p style="margin:0;font-size:12px;color:#787b86"><a href="${escapeHtml(links.unsubscribeUrl)}" style="color:#787b86">Stop emails for this alert</a></p>`,
    '</body></html>',
  ].join('');
  return { subject: truncate(`Alert: ${name}`, 200), text: lines.join('\n'), html };
};

export const buildChartUrl = (origin: string, symbol: string): string =>
  `${origin}/?${new URLSearchParams({ symbol }).toString()}`;

/** How one send ended, as the outbox records it. */
export type SendOutcome =
  | { readonly kind: 'sent'; readonly providerId: string | null }
  /** Try again later: a network failure, rate limit, server error or a concurrent duplicate. */
  | { readonly kind: 'retry'; readonly error: string }
  /** Resend refused the request itself; sending it again cannot succeed. */
  | { readonly kind: 'rejected'; readonly error: string };

export const sendAlertEmail = async (
  fetchImpl: FetchLike,
  request: {
    readonly apiKey: string;
    readonly from: string;
    readonly to: string;
    readonly email: RenderedAlertEmail;
    readonly unsubscribeUrl: string;
    readonly idempotencyKey: string;
    readonly timeoutMs: number;
  },
): Promise<SendOutcome> => {
  let response: Response;
  try {
    response = await fetchImpl(RESEND_EMAILS_URL, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(request.timeoutMs),
      headers: {
        Authorization: `Bearer ${request.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': request.idempotencyKey,
      },
      body: JSON.stringify({
        from: request.from,
        to: [request.to],
        subject: request.email.subject,
        text: request.email.text,
        html: request.email.html,
        headers: {
          'List-Unsubscribe': `<${request.unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      }),
    });
  } catch (error) {
    return { kind: 'retry', error: error instanceof Error ? error.name : 'NetworkError' };
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (response.ok) {
    const id = typeof body === 'object' && body !== null ? (body as { id?: unknown }).id : null;
    return { kind: 'sent', providerId: typeof id === 'string' ? id.slice(0, 200) : null };
  }
  const name =
    typeof body === 'object' && body !== null && typeof (body as { name?: unknown }).name === 'string'
      ? (body as { name: string }).name.slice(0, 100)
      : '';
  const error = `HTTP ${response.status}${name ? ` ${name}` : ''}`;
  // 409: the same key is still in flight, or was used with a different body. 429 and 5xx: wait.
  if (response.status === 409 || response.status === 429 || response.status >= 500) {
    return { kind: 'retry', error };
  }
  return { kind: 'rejected', error };
};

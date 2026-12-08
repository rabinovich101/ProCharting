// The one-click unsubscribe behind every alert email (`/api/alerts/unsubscribe`).
//
// The link carries the alert id and an HMAC of it, made by services/alerts with the same
// ALERTS_UNSUBSCRIBE_SECRET (services/alerts/src/email.ts, createUnsubscribeToken). No sign-in:
// the token is the authority, and it covers one alert only.
//
// No `server-only` and no `@/` imports, so the unit tests load it under plain Node with an
// injected fetch.

import { createHmac, timingSafeEqual } from 'node:crypto';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MIN_UNSUBSCRIBE_SECRET_LENGTH = 32;

export const createUnsubscribeToken = (secret: string, alertId: string): string =>
  createHmac('sha256', secret).update(`chart-alert-unsubscribe:${alertId}`).digest('base64url');

export const isValidUnsubscribeToken = (secret: string, alertId: string, token: string): boolean => {
  const expected = Buffer.from(createUnsubscribeToken(secret, alertId));
  const given = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
};

export interface UnsubscribeConfig {
  readonly secret: string | null;
  readonly supabaseUrl: string | null;
  readonly serviceRoleKey: string | null;
}

export interface UnsubscribeResult {
  readonly status: 200 | 400 | 403 | 404 | 502 | 503;
  readonly body: { readonly ok: boolean; readonly message: string };
}

const result = (status: UnsubscribeResult['status'], ok: boolean, message: string): UnsubscribeResult => ({
  status,
  body: { ok, message },
});

/**
 * Switches email off for one alert. Answers 400 for a malformed link, 403 for a token that does
 * not match, 404 for an alert that no longer exists, 503 when the app is not configured for it,
 * 502 when the database call fails.
 */
export const unsubscribeChartAlert = async (
  request: { readonly alertId: string | null; readonly token: string | null },
  config: UnsubscribeConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<UnsubscribeResult> => {
  const { secret, supabaseUrl, serviceRoleKey } = config;
  if (!secret || secret.length < MIN_UNSUBSCRIBE_SECRET_LENGTH || !supabaseUrl || !serviceRoleKey) {
    return result(503, false, 'Unsubscribing is not available right now. Please try again later.');
  }
  const alertId = request.alertId?.trim() ?? '';
  const token = request.token?.trim() ?? '';
  if (!UUID_PATTERN.test(alertId) || token.length === 0 || token.length > 100) {
    return result(400, false, 'This unsubscribe link is incomplete.');
  }
  if (!isValidUnsubscribeToken(secret, alertId, token)) {
    return result(403, false, 'This unsubscribe link is not valid.');
  }

  let response: Response;
  try {
    response = await fetchImpl(
      `${supabaseUrl.replace(/\/+$/, '')}/rest/v1/rpc/unsubscribe_chart_alert_email`,
      {
        method: 'POST',
        cache: 'no-store',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_alert_id: alertId }),
        signal: AbortSignal.timeout(5_000),
      },
    );
  } catch {
    return result(502, false, 'Emails could not be stopped right now. Please try again.');
  }
  if (!response.ok) {
    await response.body?.cancel();
    return result(502, false, 'Emails could not be stopped right now. Please try again.');
  }
  const found: unknown = await response.json().catch(() => null);
  return found === true
    ? result(200, true, 'Emails for this alert are off.')
    : result(404, false, 'This alert no longer exists.');
};

/** Reads `alert` and `token` from the query, or from a form body (the page's own POST). */
export const readUnsubscribeParams = async (
  request: Request,
): Promise<{ alertId: string | null; token: string | null }> => {
  const url = new URL(request.url);
  let alertId = url.searchParams.get('alert');
  let token = url.searchParams.get('token');
  if ((!alertId || !token) && request.headers.get('content-type')?.includes('application/x-www-form-urlencoded')) {
    const form = new URLSearchParams(await request.text());
    alertId ??= form.get('alert');
    token ??= form.get('token');
  }
  return { alertId, token };
};

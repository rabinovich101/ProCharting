const integer = (name: string, fallback: number, maximum: number): number => {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}.`);
  }
  return parsed;
};

const httpUrl = (name: string, fallback: string): string => {
  const raw = process.env[name]?.trim() || fallback;
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${name} must be an HTTP(S) URL without credentials.`);
  }
  return url.toString().replace(/\/+$/, '');
};

export interface AlertsConfig {
  readonly port: number;
  readonly databaseUrl: string;
  readonly enabled: boolean;
  /** Where the service reads candles: the app's own candle routes. */
  readonly appUrl: string;
  /** The public origin used in links inside emails. */
  readonly publicOrigin: string;
  readonly pollMs: number;
  readonly maxSeriesPerCycle: number;
  readonly fetchTimeoutMs: number;
  readonly resendApiKey: string;
  readonly fromEmail: string;
  readonly unsubscribeSecret: string;
  readonly hourlyCap: number;
  readonly dailyCap: number;
  /** A pending email older than this is skipped, never sent late. */
  readonly maxEmailAgeMs: number;
  readonly maxAttempts: number;
}

export const readAlertsConfig = (): AlertsConfig => ({
  port: integer('PORT', 8096, 65535),
  databaseUrl: process.env.DATABASE_URL ?? '',
  enabled: process.env.ALERTS_ENABLED !== '0',
  appUrl: httpUrl('ALERTS_APP_URL', 'https://tradingvoo.com'),
  publicOrigin: httpUrl('PROCHARTS_PUBLIC_ORIGIN', 'https://tradingvoo.com'),
  pollMs: integer('ALERTS_POLL_MS', 15_000, 3_600_000),
  maxSeriesPerCycle: integer('ALERTS_MAX_SERIES', 200, 5_000),
  fetchTimeoutMs: integer('ALERTS_FETCH_TIMEOUT_MS', 10_000, 60_000),
  resendApiKey: process.env.ALERTS_RESEND_API_KEY?.trim() ?? '',
  fromEmail: process.env.ALERTS_FROM_EMAIL?.trim() || 'TradingVoo <alerts@tradingvoo.com>',
  unsubscribeSecret: process.env.ALERTS_UNSUBSCRIBE_SECRET?.trim() ?? '',
  hourlyCap: integer('ALERTS_EMAILS_PER_HOUR', 30, 10_000),
  dailyCap: integer('ALERTS_EMAILS_PER_DAY', 200, 100_000),
  maxEmailAgeMs: integer('ALERTS_EMAIL_MAX_AGE_MS', 3_600_000, 86_400_000),
  maxAttempts: integer('ALERTS_EMAIL_MAX_ATTEMPTS', 5, 20),
});

/** Sending needs all three; without them the service evaluates but leaves emails pending. */
export const canSendEmail = (config: AlertsConfig): boolean =>
  config.resendApiKey.length > 0 &&
  config.unsubscribeSecret.length >= 32 &&
  config.fromEmail.length > 0;

export const RECOVERY_CALLBACK_GLOBAL = '__PROCHARTS_RECOVERY_CALLBACK__';

export const AUTH_CALLBACK_KEYS = [
  'access_token',
  'refresh_token',
  'provider_token',
  'provider_refresh_token',
  'expires_in',
  'expires_at',
  'token_type',
  'code',
  'token_hash',
  'type',
  'error',
  'error_code',
  'error_description',
] as const;

export interface RecoveryCallbackPayload {
  accessToken: string;
  error: string;
  refreshToken: string;
  type: string;
}

export const isRecoveryCallbackPayload = (value: unknown): value is RecoveryCallbackPayload => {
  if (!value || typeof value !== 'object') return false;
  const payload = value as Record<string, unknown>;
  return (
    typeof payload.accessToken === 'string' &&
    typeof payload.error === 'string' &&
    typeof payload.refreshToken === 'string' &&
    typeof payload.type === 'string'
  );
};

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildOAuthReturnUrl, stripOAuthError } from '../features/auth/lib/oauth-redirect.ts';

const ORIGIN = 'https://procharts.thefiscalwire.com';
// What GoTrue redirected to on 2026-10-02 after a code exchange failed.
const FAILURE = 'error=server_error&error_code=unexpected_failure&error_description=Unable+to+exchange+external+code%3A+4%2F0Ab';
const FAILED_REDIRECT = `${ORIGIN}/?${FAILURE}&symbol=STOCK:HON#${FAILURE}&sb=`;

test('the return URL drops an earlier failure and keeps the page params', () => {
  assert.equal(buildOAuthReturnUrl(FAILED_REDIRECT), `${ORIGIN}/?symbol=STOCK%3AHON`);
});

test('the return URL without a failure is the page as it was', () => {
  assert.equal(buildOAuthReturnUrl(`${ORIGIN}/?symbol=STOCK:HON`), `${ORIGIN}/?symbol=STOCK:HON`);
  assert.equal(buildOAuthReturnUrl(`${ORIGIN}/scanner`), `${ORIGIN}/scanner`);
  assert.equal(buildOAuthReturnUrl(`${ORIGIN}/scanner#section`), `${ORIGIN}/scanner`);
});

test('the return URL has no trailing ? when only the failure was in the query', () => {
  assert.equal(buildOAuthReturnUrl(`${ORIGIN}/scanner?${FAILURE}`), `${ORIGIN}/scanner`);
});

test('each error key is removed on its own', () => {
  for (const key of ['error', 'error_code', 'error_description']) {
    assert.equal(buildOAuthReturnUrl(`${ORIGIN}/?${key}=x&symbol=BTCUSDT`), `${ORIGIN}/?symbol=BTCUSDT`);
  }
});

test('stripOAuthError clears the query keys and the error fragment', () => {
  assert.equal(stripOAuthError(FAILED_REDIRECT), `${ORIGIN}/?symbol=STOCK%3AHON`);
});

test('stripOAuthError clears an error that is only in the fragment', () => {
  assert.equal(
    stripOAuthError(`${ORIGIN}/auth/confirm-email#error=access_denied&error_code=otp_expired`),
    `${ORIGIN}/auth/confirm-email`,
  );
});

test('stripOAuthError leaves a URL without an OAuth error alone', () => {
  assert.equal(stripOAuthError(`${ORIGIN}/?symbol=STOCK:HON`), null);
  assert.equal(stripOAuthError(`${ORIGIN}/?symbol=BTCUSDT#access_token=a&refresh_token=b`), null);
  assert.equal(stripOAuthError(`${ORIGIN}/docs#error-handling`), null);
});

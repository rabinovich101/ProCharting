import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PASSWORD_GENERATOR_LENGTH,
  PASSWORD_MAX_LENGTH,
  formatPasswordSecurityMessage,
  generateSecurePassword,
  getPasswordSecurityReport,
  getSafeAuthErrorMessage,
  isRecoveryIdentityMiss,
} from '../features/auth/lib/passwordSecurity.ts';

test('password policy rejects weak, contextual, patterned, and oversized credentials', () => {
  const weak = getPasswordSecurityReport('testing-password', {
    displayName: 'Chart Tester',
    email: 'chart-tester@example.com',
  });
  assert.equal(weak.isValid, false);
  assert.equal(weak.state, 'building');
  assert.match(formatPasswordSecurityMessage(weak), /^Secure password missing:/);
  assert.equal(weak.requirements.find((requirement) => requirement.id === 'variety')?.isMet, false);

  const contextual = getPasswordSecurityReport('Chart-Tester-2026-Desk!', {
    displayName: 'Chart Tester',
    email: 'chart-tester@example.com',
  });
  assert.equal(
    contextual.requirements.find((requirement) => requirement.id === 'personal')?.isMet,
    false,
  );

  const patterned = getPasswordSecurityReport('Abcdef-56789-Desk!');
  assert.equal(
    patterned.requirements.find((requirement) => requirement.id === 'patterns')?.isMet,
    false,
  );

  const oversized = getPasswordSecurityReport(`Ab9!${'v'.repeat(PASSWORD_MAX_LENGTH)}`);
  assert.equal(
    oversized.requirements.find((requirement) => requirement.id === 'maximum')?.isMet,
    false,
  );

  const unicodeOversizedPassword = `Ab9!${'🔒'.repeat(18)}`;
  const unicodeOversized = getPasswordSecurityReport(unicodeOversizedPassword);
  assert.ok(unicodeOversizedPassword.length <= PASSWORD_MAX_LENGTH);
  assert.equal(
    unicodeOversized.requirements.find((requirement) => requirement.id === 'maximum')?.isMet,
    false,
  );

  const repeatedUnicode = getPasswordSecurityReport(`Ab9!${'🔒'.repeat(10)}`);
  assert.equal(
    repeatedUnicode.requirements.find((requirement) => requirement.id === 'length')?.isMet,
    false,
  );
  assert.equal(
    repeatedUnicode.requirements.find((requirement) => requirement.id === 'patterns')?.isMet,
    false,
  );
});

test('password policy accepts a long passphrase and starts empty at zero readiness', () => {
  const empty = getPasswordSecurityReport('');
  assert.equal(empty.state, 'empty');
  assert.equal(empty.metCount, 0);

  const passphrase = getPasswordSecurityReport('violet orbit candle meadow atlas');
  assert.equal(passphrase.isValid, true);
  assert.equal(passphrase.state, 'ready');
});

test('password generator always returns policy-compliant Web Crypto output', () => {
  const generated = new Set<string>();

  for (let index = 0; index < 32; index += 1) {
    const password = generateSecurePassword();
    generated.add(password);
    assert.equal(password.length, PASSWORD_GENERATOR_LENGTH);
    assert.equal(getPasswordSecurityReport(password).isValid, true);
    assert.match(password, /[a-z]/);
    assert.match(password, /[A-Z]/);
    assert.match(password, /[0-9]/);
    assert.match(password, /[^A-Za-z0-9]/);
  }

  assert.ok(generated.size > 1);
});

test('auth errors are actionable without exposing recovery account existence', () => {
  assert.equal(
    getSafeAuthErrorMessage(
      { code: 'invalid_credentials', message: 'Invalid login credentials', status: 400 },
      'login',
    ),
    'Email or password is incorrect.',
  );
  assert.equal(
    getSafeAuthErrorMessage(
      { message: 'Invalid login credentials', name: 'AuthApiError' },
      'login',
    ),
    'Email or password is incorrect.',
  );
  assert.equal(
    getSafeAuthErrorMessage(
      { message: 'Failed to fetch', name: 'AuthRetryableFetchError', status: 0 },
      'login',
    ),
    'Secure sign-in is temporarily unavailable. Check your connection and try again.',
  );
  assert.equal(
    getSafeAuthErrorMessage(
      { message: 'Authentication service unavailable', status: 503 },
      'login',
    ),
    'Secure sign-in is temporarily unavailable. Check your connection and try again.',
  );
  assert.equal(
    getSafeAuthErrorMessage({ message: 'User already registered', status: 422 }, 'signup'),
    'We could not create the account. Review your details and try again.',
  );
  assert.equal(
    getSafeAuthErrorMessage({ code: 'email_not_confirmed', status: 400 }, 'login'),
    'Email or password is incorrect.',
  );
  assert.equal(
    getSafeAuthErrorMessage({ message: 'User not found', status: 404 }, 'forgot-password'),
    'We could not send a reset link. Check your connection and try again.',
  );
  assert.equal(isRecoveryIdentityMiss({ code: 'user_not_found', status: 404 }), true);
  assert.equal(isRecoveryIdentityMiss({ message: 'Email address not found', status: 404 }), true);
  assert.equal(isRecoveryIdentityMiss({ message: 'Service unavailable', status: 503 }), false);
  assert.equal(
    getSafeAuthErrorMessage({ message: 'rate limit exceeded', status: 429 }, 'forgot-password'),
    'Too many reset requests. Wait a few minutes and try again.',
  );
  assert.equal(
    getSafeAuthErrorMessage({ code: 'weak_password', status: 422 }, 'signup'),
    'Choose a stronger, unique password that has not appeared in a known data breach.',
  );
  assert.equal(
    getSafeAuthErrorMessage({ code: 'password_hibp', status: 422 }, 'reset-password'),
    'Choose a stronger, unique password that has not appeared in a known data breach.',
  );
});

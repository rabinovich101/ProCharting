import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthApiError } from '@supabase/supabase-js';

import { getMobileLoginErrorMessage } from '../features/auth/lib/auth-feedback.ts';

test('unconfirmed native login directs the user to confirm email instead of rejecting their password', () => {
  for (const error of [
    new AuthApiError('Email not confirmed', 400, 'email_not_confirmed'),
    new AuthApiError('Email not confirmed', 400),
  ]) {
    assert.equal(
      getMobileLoginErrorMessage(error),
      'Confirm your email using the link we sent, then log in here.',
    );
  }
  assert.equal(
    getMobileLoginErrorMessage(
      new AuthApiError('Invalid login credentials', 400, 'invalid_credentials'),
    ),
    'Email or password is incorrect.',
  );
});

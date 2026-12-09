import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ERROR_MESSAGE_MAX_LENGTH, errorCode, errorMessage } from '../src/logger.ts';

test('database diagnostics retain SQLSTATE without arbitrary error content', () => {
  assert.equal(errorCode(Object.assign(new Error('private query'), { code: '57014' })), '57014');
  assert.equal(errorCode({ code: '40P01' }), '40P01');
  for (const error of [
    null,
    'private query',
    new Error('private query'),
    { code: 'secret-token' },
    { code: 57014 },
  ]) {
    assert.equal(errorCode(error), undefined);
  }
});

test('error messages are redacted before they are cut to the log bound', () => {
  assert.equal(ERROR_MESSAGE_MAX_LENGTH, 200);
  assert.equal(
    errorMessage(new Error('connect https://user:pass@lake.internal/v1?token=abc failed')),
    'connect https://[REDACTED]@lake.internal/v1?[REDACTED] failed',
  );
  const long = errorMessage(new Error(`${'y'.repeat(190)} password=hunter2 ${'z'.repeat(300)}`));
  assert.equal(long?.length, 200);
  assert.equal(long?.includes('hunter2'), false);
  for (const error of [null, 'plain string', { message: 'not an Error' }, new Error('')]) {
    assert.equal(errorMessage(error), undefined);
  }
});

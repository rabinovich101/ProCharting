import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorCode } from '../src/logger.ts';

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

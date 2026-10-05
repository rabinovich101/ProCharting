import assert from 'node:assert/strict';
import { test } from 'node:test';

import { redactLogValue, redactText } from '../src/redaction.mjs';

test('health access tokens are redacted even without a credential key or Bearer label', () => {
  const token = `pch_a29b8c1a-3a64-4b1e-a1b8-1e43f0dfd143.${'A'.repeat(43)}`;
  assert.equal(redactText(`value ${token} failed`), 'value [REDACTED] failed');
  assert.equal(redactText(`prefix${token}suffix`), 'prefix[REDACTED]suffix');
  assert.deepEqual(redactLogValue({ message: `unexpected ${token}`, nested: [token] }), {
    message: 'unexpected [REDACTED]',
    nested: ['[REDACTED]'],
  });
  assert.equal(redactText('pch_a29b8c1a'), 'pch_a29b8c1a');
});

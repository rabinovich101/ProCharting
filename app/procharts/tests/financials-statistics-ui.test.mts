import assert from 'node:assert/strict';
import { test } from 'node:test';

import { STATISTICS_ROW_SPECS } from '../features/financials/lib/statistics/statistics-engine.ts';
import { STATISTICS_DEFINITIONS } from '../features/financials/lib/statistics-definitions.ts';

test('every Statistics row has a definition, and nothing else does', () => {
  assert.deepEqual(
    Object.keys(STATISTICS_DEFINITIONS).sort(),
    STATISTICS_ROW_SPECS.map((spec) => spec.id).sort(),
  );
});

test("a definition's title is the row label without its unit", () => {
  for (const spec of STATISTICS_ROW_SPECS) {
    assert.equal(STATISTICS_DEFINITIONS[spec.id].title, spec.label.replace(/ %$/, ''), spec.id);
  }
});

test('a definition is one or two sentences that name no source', () => {
  for (const [id, { text }] of Object.entries(STATISTICS_DEFINITIONS)) {
    const sentences = text.split(/(?<=\.) (?=[A-Z])/);
    assert.ok(sentences.length >= 1 && sentences.length <= 2, `${id}: ${sentences.length}`);
    assert.ok(text.endsWith('.'), id);
    assert.doesNotMatch(text, /TradingView|SEC\b/, id);
  }
});

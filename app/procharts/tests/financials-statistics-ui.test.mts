import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';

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

/**
 * Just enough of an element for the sheet's Escape check: its own and its ancestors' classes, so
 * `closest` answers a class selector list, and a document whose <body> it may be.
 */
class FakeElement {
  constructor(
    readonly classes: readonly string[],
    readonly ownerDocument: { body: unknown },
  ) {}

  closest(selectors: string) {
    const isMatch = selectors
      .split(',')
      .some((selector) => this.classes.includes(selector.trim().replace(/^\./, '')));
    return isMatch ? this : null;
  }
}

// The helpers live beside their component, whose module builds JSX when it loads (the icon map).
// tsx compiles JSX to `React.createElement`, so React is global before the import; `Element` is
// the fake above, since Node has no DOM.
Object.assign(globalThis, { React, Element: FakeElement });
const { isCoveredBySheet, isSheetEscape } = await import(
  '../features/financials/components/statistics-definition-sheet.tsx'
);

test('the sheet answers an Escape from the view, its header or <body>, never one already taken', () => {
  const ownerDocument: { body: unknown } = { body: null };
  ownerDocument.body = new FakeElement([], ownerDocument);
  const inView = new FakeElement(['fin-define', 'fin-view'], ownerDocument);
  const inHeader = new FakeElement(['fin-back', 'fin-header'], ownerDocument);
  const alertsSearch = new FakeElement(['wb-container'], ownerDocument);
  const escape = (target: unknown, defaultPrevented = false) =>
    isSheetEscape({ target, defaultPrevented } as unknown as KeyboardEvent);

  assert.equal(escape(inView), true);
  assert.equal(escape(inHeader), true);
  // Focus nowhere: a click on the table's text, then Esc.
  assert.equal(escape(ownerDocument.body), true);
  // The widget bar's Alerts search closes itself on Esc without stopping it.
  assert.equal(escape(alertsSearch), false);
  // The symbol search panel prevents the default and closes itself.
  assert.equal(escape(inView, true), false);
  assert.equal(escape(null), false);
});

test('the sheet covers a control exactly when it covers its width', () => {
  // Right half of a 1566px view.
  const rightHalf = { left: 783, right: 1566 };
  assert.equal(isCoveredBySheet({ left: 1434, right: 1520 }, rightHalf), true, 'Quarterly');
  assert.equal(isCoveredBySheet({ left: 1497, right: 1531 }, rightHalf), true, 'Later periods');
  assert.equal(isCoveredBySheet({ left: 340, right: 362 }, rightHalf), false, 'a define button');
  assert.equal(isCoveredBySheet({ left: 770, right: 800 }, rightHalf), false, 'half covered');
  // Full width at ≤950: every control in the view, sub-pixel rounding included.
  const fullWidth = { left: 0, right: 899 };
  assert.equal(isCoveredBySheet({ left: 340, right: 362 }, fullWidth), true, 'a define button');
  assert.equal(isCoveredBySheet({ left: 0, right: 899.4 }, fullWidth), true, 'a full-width control');
  assert.equal(isCoveredBySheet({ left: 900, right: 940 }, fullWidth), false, 'beside the view');
});

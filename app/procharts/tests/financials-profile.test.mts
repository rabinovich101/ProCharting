import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { buildCompanyProfileCard } from '../features/financials/lib/overview/overview-profile.ts';
import { buildOverviewModel } from '../features/financials/lib/overview-view-model.ts';
import type {
  CompanyProfileModel,
  OverviewCard,
  OverviewModel,
} from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

// The components build JSX through `React.createElement` (tsx), so React is global before they load.
Object.assign(globalThis, { React });
const { KeyFacts } = await import('../features/financials/components/overview/key-facts.tsx');
const { CompanyAbout } = await import(
  '../features/financials/components/overview/company-about.tsx'
);

const buildModel = (response: FinancialsReady, isPolling = false): OverviewModel =>
  buildOverviewModel({
    response,
    isPolling,
    isDepositaryReceipt: false,
    displaySymbol: response.symbol,
    nowMs: FIXTURE_NOW_MS,
  });

/** AAOI's answer with its quote section pending (the quote document not fetched yet). */
const loadQuotePending = (): FinancialsReady => {
  const fixture = loadReadyFixture('aaoi');
  return {
    ...fixture,
    refreshing: true,
    sections: { ...fixture.sections, quote: 'pending' },
    quote: null,
  };
};

/** The AAOI quote document as a Phase 4 worker stored it (revision 1), refreshing or not. */
const loadRevisionOne = (refreshing: boolean): FinancialsReady => ({
  ...loadReadyFixture('aaoi-quote-revision-1'),
  refreshing,
});

const ABOUT_STAND_IN_LENGTH = 427;

test('AAOI: Founded as the year, the CEO as sent, the Website host and its stored URL', () => {
  const { profile, keyFacts } = buildModel(loadReadyFixture('aaoi'));
  assert.equal(keyFacts.status, 'ready');
  assert.equal(profile.status, 'ready');
  if (profile.status !== 'ready') return;
  const { about, ...facts } = profile.model;
  assert.deepEqual(facts, {
    founded: '1997',
    ceo: 'Chih Hsiang Lin',
    website: { host: 'ao-inc.com', href: 'http://www.ao-inc.com/' },
  });
  // The fixtures carry a placeholder of the description's length, never TradingView's text.
  assert.equal(about?.length, ABOUT_STAND_IN_LENGTH);
  assert.ok(about?.startsWith('Applied Optoelectronics, Inc. names the company in this specimen'));
});

test('every committed revision-2 fixture reads a ready profile', () => {
  const expected: Record<string, Omit<CompanyProfileModel, 'about'>> = {
    jpm: {
      founded: '1799',
      ceo: 'James Dimon',
      website: { host: 'jpmorganchase.com', href: 'http://www.jpmorganchase.com/' },
    },
    nvda: {
      founded: '1993',
      ceo: 'Jen Hsun Huang',
      website: { host: 'nvidia.com', href: 'http://www.nvidia.com/' },
    },
    googl: {
      founded: '2015',
      ceo: 'Sundar Pichai',
      website: { host: 'abc.xyz', href: 'http://www.abc.xyz/' },
    },
  };
  for (const [name, facts] of Object.entries(expected)) {
    const { profile } = buildModel(loadReadyFixture(name));
    assert.equal(profile.status, 'ready', name);
    if (profile.status !== 'ready') continue;
    const { about, ...rest } = profile.model;
    assert.deepEqual(rest, facts, name);
    assert.ok(about !== null && about.length > 0, name);
  }
});

test('a field the document does not send is null; the Website prints its host only', () => {
  const card = buildCompanyProfileCard({
    status: 'ready',
    block: {
      status: 'none',
      ceo: null,
      founded: null,
      website: 'http://www.blackrock.com/corporate',
      about: null,
    },
  });
  assert.deepEqual(card, {
    status: 'ready',
    model: {
      founded: null,
      ceo: null,
      website: { host: 'blackrock.com', href: 'http://www.blackrock.com/corporate' },
      about: null,
    },
  });
  const noWebsite = buildCompanyProfileCard({
    status: 'ready',
    block: { status: 'ok', ceo: 'A B', founded: 1, website: null, about: 'Text.' },
  });
  assert.equal(noWebsite.status === 'ready' && noWebsite.model.website, null);
});

test('states: loading while the quote is fetched or refreshed, then its two lines', () => {
  // The quote document pending while the hook polls; Key facts itself does not wait for it.
  const pending = buildModel(loadQuotePending(), true);
  assert.deepEqual(pending.profile, { status: 'loading' });
  assert.equal(pending.keyFacts.status, 'ready');
  assert.deepEqual(buildModel(loadQuotePending(), false).profile, {
    status: 'unavailable',
    reason: 'source-unavailable',
    message: 'Not available right now',
  });
  // A revision-1 document: loading while it is refreshed and the hook polls, else not stored yet.
  assert.deepEqual(buildModel(loadRevisionOne(true), true).profile, { status: 'loading' });
  for (const [refreshing, isPolling] of [
    [true, false],
    [false, true],
    [false, false],
  ] as const) {
    assert.deepEqual(buildModel(loadRevisionOne(refreshing), isPolling).profile, {
      status: 'unavailable',
      reason: 'source-unavailable',
      message: 'Not available yet',
    });
  }
  // No quote document.
  const unavailable = loadReadyFixture('aaoi');
  unavailable.sections = { ...unavailable.sections, quote: 'unavailable' };
  unavailable.quote = null;
  assert.deepEqual(buildModel(unavailable).profile, {
    status: 'unavailable',
    reason: 'source-unavailable',
    message: 'Not available right now',
  });
});

/** The Key facts markup for AAOI's facts with the given profile card. */
const renderKeyFacts = (profile: OverviewCard<CompanyProfileModel>): string => {
  const { keyFacts } = buildModel(loadReadyFixture('aaoi'));
  assert.equal(keyFacts.status, 'ready');
  if (keyFacts.status !== 'ready') return '';
  return renderToStaticMarkup(
    React.createElement(KeyFacts, { model: keyFacts.model, profile, onTabSelect: () => {} }),
  );
};

/** Each fact's value cell, as markup, in grid order. */
const readValueCells = (markup: string): string[] =>
  [...markup.matchAll(/<div class="fin-fact-value( is-text)?">(.*?)<\/div><\/div>/g)].map(
    ([, , cell]) => cell.replaceAll(' ', ' '),
  );

test('Key facts markup: the profile slots, the Website link and About', () => {
  const ready = renderKeyFacts(buildModel(loadReadyFixture('aaoi')).profile);
  assert.deepEqual(readValueCells(ready), [
    '8.99 B<span class="fin-unit">USD</span>',
    '—',
    '—',
    '−0.78<span class="fin-unit">USD</span>',
    '1997',
    '4.69 K',
    'Chih Hsiang Lin',
    '<a class="fin-ext-link" href="http://www.ao-inc.com/" target="_blank" rel="noopener noreferrer">ao-inc.com<svg viewBox="0 0 18 18" aria-hidden="true" focusable="false" class="fin-ext"><path fill="none" stroke="currentColor" d="M10.5 3.5h4v4M14.5 3.5 8.5 9.5M12.5 10.5v4h-9v-9h4"></path></svg></a>',
  ]);
  // CEO and Website wrap in their column.
  assert.equal([...ready.matchAll(/class="fin-fact-value is-text"/g)].length, 2);
  // About: the text and its Show more button, which names the text it controls.
  const about = ready.match(
    /<div class="fin-about"><div class="fin-fact-label">About<\/div><p id="([^"]+)" class="fin-about-text" tabindex="-1">([^<]+)<\/p><button type="button" class="fin-more" aria-expanded="false" aria-controls="([^"]+)">Show more<\/button><\/div>/,
  );
  assert.ok(about, ready);
  assert.equal(about[3], about[1]);
  assert.equal(about[2].replaceAll('&#x27;', "'").length, ABOUT_STAND_IN_LENGTH);
});

test('Key facts markup: a null field prints —, About without text prints — and no control', () => {
  const markup = renderKeyFacts({
    status: 'ready',
    model: { founded: null, ceo: null, website: null, about: null },
  });
  assert.deepEqual(readValueCells(markup).slice(4), ['—', '4.69 K', '—', '—']);
  assert.ok(
    markup.endsWith(
      '<div class="fin-about"><div class="fin-fact-label">About</div><p class="fin-about-text">—</p></div>',
    ),
    markup,
  );
  assert.ok(!markup.includes('fin-more'));
});

test('a stored website with no host to print blanks the Website slot alone', () => {
  const response = loadReadyFixture('aaoi');
  response.quote!.profile!.website = 'http://www./';
  const { profile } = buildModel(response);
  assert.equal(profile.status, 'ready');
  if (profile.status !== 'ready') return;
  const { about, ...facts } = profile.model;
  assert.deepEqual(facts, { founded: '1997', ceo: 'Chih Hsiang Lin', website: null });
  assert.equal(about?.length, ABOUT_STAND_IN_LENGTH);
  assert.deepEqual(readValueCells(renderKeyFacts(profile)).slice(4), [
    '1997',
    '4.69 K',
    'Chih Hsiang Lin',
    '—',
  ]);
});

test('Key facts markup: loading keeps the labels and draws skeletons; the other facts render', () => {
  const markup = renderKeyFacts({ status: 'loading' });
  const valueSkeleton =
    '<span aria-hidden="true" class="skeleton" style="width:120px;height:20px"></span>';
  assert.deepEqual(readValueCells(markup), [
    '8.99 B<span class="fin-unit">USD</span>',
    '—',
    '—',
    '−0.78<span class="fin-unit">USD</span>',
    valueSkeleton,
    '4.69 K',
    valueSkeleton,
    valueSkeleton,
  ]);
  // About's three lines are 664 / 640 / 420 of its 664 at a 1374–1853 area, in proportion at the
  // others (its width follows the area).
  assert.ok(
    markup.endsWith(
      '<div class="fin-about is-loading"><div class="fin-fact-label">About</div>' +
        '<span aria-hidden="true" class="skeleton" style="width:100%;height:16px"></span>' +
        '<span aria-hidden="true" class="skeleton" style="width:96.39%;height:16px"></span>' +
        '<span aria-hidden="true" class="skeleton" style="width:63.25%;height:16px"></span></div>',
    ),
    markup,
  );
});

test('Key facts markup: the unavailable lines in each slot and under About', () => {
  for (const message of ['Not available yet', 'Not available right now']) {
    const markup = renderKeyFacts({ status: 'unavailable', reason: 'source-unavailable', message });
    const line = `<span class="fin-unavailable">${message}</span>`;
    assert.deepEqual(readValueCells(markup).slice(4), [line, '4.69 K', line, line]);
    assert.ok(
      markup.endsWith(
        `<div class="fin-about"><div class="fin-fact-label">About</div><p class="fin-unavailable">${message}</p></div>`,
      ),
      markup,
    );
  }
});

test('About opens collapsed with Show more; the control is the only button', () => {
  const markup = renderToStaticMarkup(React.createElement(CompanyAbout, { text: 'Short text.' }));
  assert.match(
    markup,
    /^<div class="fin-about"><div class="fin-fact-label">About<\/div><p id="[^"]+" class="fin-about-text" tabindex="-1">Short text\.<\/p><button type="button" class="fin-more" aria-expanded="false" aria-controls="[^"]+">Show more<\/button><\/div>$/,
  );
});

/**
 * Readers for the committed Financials fixtures, shared by the ratio-tab unit tests.
 */
import { readFileSync } from 'node:fs';

import type { FinancialsPrices, FinancialsReady } from '../../../types/financials.ts';

/** `aaoi` → `aaoi-ready.json`. A fresh copy per call, so a test may edit it. */
export const loadReadyFixture = (name: string): FinancialsReady =>
  JSON.parse(
    readFileSync(new URL(`./${name}-ready.json`, import.meta.url), 'utf8'),
  ) as FinancialsReady;

/**
 * What a Phase 4 scanner adds to a ready body: `sections.<key>` and the top-level `<key>`. Copied
 * as `PHASE_4_RESPONSE_KEYS` in `tests/e2e/support/financials.ts`: Playwright loads that module as
 * CommonJS (`__dirname`), and this one is an ES module (`import.meta.url`).
 */
export const PHASE_4_RESPONSE_KEYS = ['quote', 'yahooDividends'] as const;

/** A ready body as a scanner older than Phase 4 sends it, or as cached before its deploy. */
export const stripPhase4Fields = (fixture: FinancialsReady): FinancialsReady => {
  const sections = { ...fixture.sections };
  const stripped: FinancialsReady = { ...fixture, sections };
  for (const key of PHASE_4_RESPONSE_KEYS) {
    delete sections[key];
    delete stripped[key];
  }
  return stripped;
};

/** `loadReadyFixture(name)` without its Phase 4 keys. */
export const loadPrePhase4Fixture = (name: string): FinancialsReady =>
  stripPhase4Fields(loadReadyFixture(name));

/** `prices/<name>.json`: every period-end close of the symbol's fiscal calendar. */
export const loadPricesFixture = (name: string): FinancialsPrices =>
  JSON.parse(
    readFileSync(new URL(`./prices/${name}.json`, import.meta.url), 'utf8'),
  ) as FinancialsPrices;

/** 2026-10-10 12:00 UTC: the day after the fixtures' latest closes (2026-10-08 and 2026-10-09). */
export const FIXTURE_NOW_MS = Date.UTC(2026, 9, 10, 12);

/** Every committed company fixture, for the properties that must hold on all of them. */
export const COMPANY_FIXTURE_NAMES = [
  'aaoi',
  'aaoi-revision-1',
  'aaoi-quote-revision-1',
  'aapl',
  'nvda',
  'ko',
  'jpm',
  'mnst',
  'googl',
  'brk-b',
  'tsm',
] as const;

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
  'aapl',
  'nvda',
  'ko',
  'jpm',
  'mnst',
  'googl',
  'brk-b',
  'tsm',
] as const;

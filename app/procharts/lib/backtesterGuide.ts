/**
 * The durable backtester's semantics, in one place.
 *
 * The `/backtester` page renders these as its "Language guide" tab and the
 * `get_us_backtest_guide` MCP tool serializes them, so the copy an LLM reads and
 * the copy a person reads cannot drift apart within a release. Kept free of
 * `server-only` and of any React import so both sides can use it.
 */

import {
  BACKTESTER_FULL_MIN_COVERAGE_PERCENT,
  BACKTESTER_MAX_ACTIVE_SELECTED_RUNS,
  BACKTESTER_MAX_BARS,
  BACKTESTER_MAX_PAGE_SIZE,
  BACKTESTER_MAX_SOURCE_BYTES,
  BACKTESTER_MAX_SYMBOLS,
  BACKTESTER_RETENTION_DAYS,
  BACKTESTER_TIMEFRAMES,
} from './mcp/backtesterVocabulary';

export type BacktesterGuideId = 'selected' | 'full' | 'execution';

export interface BacktesterGuideSection {
  id: BacktesterGuideId;
  heading: string;
  body: string;
}

export const BACKTESTER_GUIDE_INTRO =
  'Advanced runs freeze one ProScript source, universe version, cutoff, timeframe, and bar ' +
  'limit so every symbol is evaluated on the same request definition.';

export const BACKTESTER_GUIDE_SECTIONS: readonly BacktesterGuideSection[] = [
  {
    id: 'selected',
    heading: 'Selected',
    body:
      'Search the current US-listed universe and choose a focused symbol set. Selected runs may ' +
      'use any supported timeframe.',
  },
  {
    id: 'full',
    heading: 'All US-listed',
    body:
      'Full-universe runs use the exact displayed universe version and any supported timeframe. ' +
      'The listing set is present-day and does not reconstruct historical membership.',
  },
  {
    id: 'execution',
    heading: 'Execution',
    body:
      'Jobs execute every completed provider bar already in the market-data cache and never fetch ' +
      'during a run. Signals are evaluated at bar close and fill at the next bar open. ' +
      'ProScript initial_capital is one total USD portfolio budget, divided equally across ' +
      'every requested symbol before position_size is applied. Failed or unprocessed symbol ' +
      'allocations remain idle cash, so the Net Profit percentage uses the full configured ' +
      'budget. ' +
      `Full-universe latest-data runs require ${BACKTESTER_FULL_MIN_COVERAGE_PERCENT}% of Bars. ` +
      'For a dated run, a scheduled US-session estimate sets only the minimum total cached-row ' +
      'count; it does not filter sessions, normalize providers, or prove regular-session ' +
      'completeness. Provider/session composition can differ by symbol, especially intraday. ' +
      'Insufficient symbols stay visible as failed rows and are excluded from symbol and trade ' +
      'ratios.',
  },
];

export const BACKTESTER_GUIDE_LIMITS = {
  maxSelectedSymbols: BACKTESTER_MAX_SYMBOLS,
  maxBars: BACKTESTER_MAX_BARS,
  maxSourceBytes: BACKTESTER_MAX_SOURCE_BYTES,
  timeframes: [...BACKTESTER_TIMEFRAMES],
  concurrentFullRuns: 1,
  concurrentSelectedRuns: BACKTESTER_MAX_ACTIVE_SELECTED_RUNS,
  maxPageSize: BACKTESTER_MAX_PAGE_SIZE,
  retentionDays: BACKTESTER_RETENTION_DAYS,
} as const;

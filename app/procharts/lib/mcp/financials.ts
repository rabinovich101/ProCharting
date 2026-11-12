/**
 * `get_financials`: one US stock's Overview SEC cards, statements, statistics or Dividends FY
 * table as the Financials view shows them, read from the app's `GET /api/financials` as the
 * signed-in account in `PROCHARTING_ACCESS_TOKEN`.
 *
 * Not `@/lib/financials-service`: that is the route's server side (`server-only`, the Redis cache,
 * `SCANNER_URL` read at module load). This is plain `fetch` under the host rules of
 * `./backtester.ts`, so `packages/mcp/build.mjs` bundles it unchanged, and the answers come from
 * the builders the Overview, Statements, Statistics and Dividends tabs use, so every value equals
 * the screen.
 *
 * Nothing from TradingView is relayed (docs/architecture/financials.md, MCP; TradingView licenses
 * its data for display only): a section answers with data only when its source is SEC, every row
 * the screen shows from TradingView is left out and listed by id in `omittedRows`, and the
 * TradingView sections (earnings, segments, a fund's Profile) answer `source-not-offered`.
 * TradingView's documents are read for two things only: which rows are left out, and the screen's
 * split-window and SEC-lag guards (`statistics-guards.ts`), which withhold SEC figures. After a
 * split and before the next filing, the figures that use a share count are null, where the screen
 * shows —, and the line that says so names no split factor: the screen's factor is TradingView's
 * share count over SEC's. The screen's payer decision is TradingView's; here a non-payer is told
 * from SEC's dividend rows (`describeSecNonPayer`).
 */
import { resolveDividendHistory } from '@/features/financials/lib/dividends/dividend-history';
import { DIVIDEND_METRIC_ROWS } from '@/features/financials/lib/dividends-view-model';
import {
  classifyFinancialsAnswer,
  parseRetryAfterMs,
  type FinancialsAnswer,
} from '@/features/financials/lib/financials-poll';
import {
  listCardPeriods,
  resolveCardPeriod,
} from '@/features/financials/lib/overview/overview-layout';
import {
  buildDebtCoverageCard,
  buildDividendHistoryCard,
  buildFinancialPositionCard,
  buildPerformanceCard,
  buildRevenueConversionCard,
  buildValuationRatiosCard,
  type StatementCardContext,
} from '@/features/financials/lib/overview/overview-sec';
import {
  buildStatementTableModel,
  findTradingViewYearShift,
  formatSecPeriodLabel,
  listPeriodModes,
} from '@/features/financials/lib/statement-view-model';
import {
  buildSecLagNote,
  readLatestSecPeriod,
  type LatestSecPeriod,
} from '@/features/financials/lib/statistics/guard-notes';
import {
  buildStatisticsTabModel,
  computeAnswerStatistics,
  readRatioSourceReadiness,
  type AnswerStatistics,
} from '@/features/financials/lib/statistics-view-model';
import type {
  CardChartModel,
  CardChartSeries,
  ChartValueKind,
  FinancialPeriod,
  FinancialPositionModel,
  FinancialsPeriodMode,
  FinancialsRowSource,
  OverviewCard,
  OverviewUnavailableReason,
  PeriodModels,
  RevenueConversionModel,
  StatementKind,
  WaterfallStepKind,
} from '@/features/financials/types';
import { readApiErrorMessage } from '@/lib/api-error';
import { NO_VALUE } from '@/lib/financial-number-format';
import type {
  FinancialsReady,
  FinancialsSections,
  FinancialsUnavailableReason,
  FinancialsViewKind,
} from '@/types/financials';

import { toFinancialsSymbol } from '../../../../packages/scanner-core/src/financials/identity.ts';

import { appAccessToken, canSendAppAccessToken, timeoutMs } from './backtester';

export const FINANCIALS_SECTIONS = [
  'overview',
  'statements',
  'statistics',
  'earnings',
  'dividends',
  'segments',
  'holdings',
] as const;
export type FinancialsSection = (typeof FINANCIALS_SECTIONS)[number];

/**
 * The sections answered with data: the Overview's SEC cards, SEC statements, statistics and the
 * Dividends FY table, from SEC statements and lake closes.
 */
export const OFFERED_FINANCIALS_SECTIONS = [
  'overview',
  'statements',
  'statistics',
  'dividends',
] as const;
type OfferedSection = (typeof OFFERED_FINANCIALS_SECTIONS)[number];
type TradingViewSection = Exclude<FinancialsSection, OfferedSection>;

/** What each section left out shows on screen: TradingView's figures, every one of them. */
const TRADINGVIEW_SECTIONS: Record<TradingViewSection, string> = {
  earnings: "TradingView's reported and estimated EPS and revenue",
  segments: "TradingView's revenue by source and by country",
  holdings: "a fund's holdings from TradingView",
};

/** Why nothing from TradingView is served; closes every `source-not-offered` message. */
const SEC_ONLY =
  'TradingView licenses its data for display only, so get_financials serves SEC-sourced data only.';

export const FINANCIALS_STATEMENTS = ['income', 'balance-sheet', 'cash-flow'] as const;
type FinancialsStatement = (typeof FINANCIALS_STATEMENTS)[number];

const STATEMENT_KINDS: Record<FinancialsStatement, StatementKind> = {
  income: 'income',
  'balance-sheet': 'balance',
  'cash-flow': 'cash-flow',
};

export const FINANCIALS_PERIOD_MODES: readonly FinancialsPeriodMode[] = ['annual', 'quarterly'];
export const FINANCIALS_MAX_PERIODS = 20;
export const DEFAULT_FINANCIALS_PERIODS: Record<FinancialsPeriodMode, number> = {
  annual: 5,
  quarterly: 8,
};

/** The wait a ready answer asks for while a section the table reads is still being fetched. */
const SECTION_PENDING_RETRY_SECONDS = 5;
/** A 502, a 503 or a timeout without `Retry-After`. */
const UNAVAILABLE_RETRY_SECONDS = 30;
/** A 429 without `Retry-After` (the route always sends one). */
const RATE_LIMIT_RETRY_SECONDS = 60;
/** Symbols whose last body this process keeps to revalidate with `If-None-Match`. */
const REVALIDATION_CACHE_LIMIT = 8;

export const FINANCIALS_NOT_CONFIGURED =
  'get_financials needs PROCHARTING_API_URL (an HTTPS ProCharting deployment, or loopback HTTP ' +
  'for local development) and PROCHARTING_ACCESS_TOKEN (the access token of a signed-in session).';

// ---------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------

/**
 * Why a section has no data: the route's reasons, plus
 * - `source-not-offered`: the screen shows TradingView's figures there, which are never relayed.
 *   That covers the earnings and segments sections, a fund's Profile, and the statements of
 *   depositary receipts, foreign filers and filers without SEC annual history;
 * - `no-dividends`: the dividends section of a filer whose SEC statements show no dividend
 *   (`describeSecNonPayer`), where the screen prints its non-payer sentence;
 * - `split-window`: the dividends section of a payer after a stock split and before its next SEC
 *   filing, where the screen prints its split line in place of the FY table.
 */
export type FinancialsToolUnavailableReason =
  | FinancialsUnavailableReason
  | 'source-not-offered'
  | 'no-dividends'
  | 'split-window';

export interface FinancialsToolUnavailable {
  status: 'unavailable';
  symbol: string;
  section: FinancialsSection;
  source: FinancialsRowSource | null;
  reason: FinancialsToolUnavailableReason;
  /**
   * The sections served from this symbol's SEC source (`listAvailableSections`); every offered
   * one when the route gave no ready answer. A served section can still answer `no-data`
   * (dividends never tagged).
   */
  availableSections: readonly OfferedSection[];
  viewKind: FinancialsViewKind | null;
  message: string;
}

export interface FinancialsToolPending {
  status: 'pending';
  symbol: string;
  section: FinancialsSection;
  source: null;
  sections: FinancialsSections | null;
  retryAfterSeconds: number;
  nextStep: string;
}

export interface FinancialsColumnData {
  /** `FY2025`, `2025-Q3`, `ttm` or `current`. */
  id: string;
  /** "2025", "Q3 '25", "TTM" or "Current", as the table's header. */
  label: string;
  /** ISO date; `null` for TTM and Current. */
  periodEnd: string | null;
}

/** A row the screen shows from TradingView, left out of the answer: its id, never its values. */
export interface FinancialsOmittedRow {
  id: string;
  reason: 'tradingview-source';
}

export interface FinancialsStatementsData {
  statement: FinancialsStatement;
  availableStatements: readonly FinancialsStatement[];
  period: FinancialsPeriodMode;
  availablePeriods: readonly FinancialsPeriodMode[];
  /** Oldest to newest period, then TTM (not on the balance sheet). */
  columns: (FinancialsColumnData & { filingUrl: string | null })[];
  /** Display order, parents before children. `yoy` only on the rows the table gives a YoY line. */
  rows: {
    id: string;
    label: string;
    depth: number;
    parentId: string | null;
    values: (number | null)[];
    yoy?: (string | null)[];
  }[];
  /** The screen's TradingView rows (a multi-class issuer's per-share rows), in display order. */
  omittedRows: FinancialsOmittedRow[];
}

export interface FinancialsStatisticsData {
  period: FinancialsPeriodMode;
  availablePeriods: readonly FinancialsPeriodMode[];
  /** Oldest to newest period, then Current (the latest period priced at `price`). */
  columns: FinancialsColumnData[];
  /**
   * The SEC period Current is computed from: the latest quarter (flows over its trailing twelve
   * months), else the latest fiscal year. Always sent; the SEC-lag note names it only while
   * TradingView has a newer quarter (KO).
   */
  currentPeriod: FinancialsColumnData | null;
  /** The settled lake close Current is priced at; `null` prints no Current price rows. */
  price: { close: number; date: string | null } | null;
  /**
   * The screen's note rows, in its order: the split window's, without the screen's split factor
   * ("SEC filings through Q2 '26 predate a stock split. Share-based figures are withheld until the
   * next filing."), then the SEC lag's ("Current uses Q1 '26, the latest quarter in SEC filings.").
   */
  notes: string[];
  /** Percent rows are in percent ("Return on assets %": 12.5 is 12.5%). */
  groups: {
    id: string;
    label: string;
    rows: { id: string; label: string; values: (number | null)[] }[];
  }[];
  /**
   * The screen's TradingView rows: free float, employees, shareholders, the six forward rows and
   * a multi-class issuer's weighted-share rows, in display order.
   */
  omittedRows: FinancialsOmittedRow[];
}

export type FinancialsOverviewCardId =
  | 'valuation-ratios'
  | 'performance'
  | 'revenue-conversion'
  | 'dividend-history'
  | 'debt-coverage'
  | 'financial-position';

/** A card's series, aligned to its columns or categories. */
export interface FinancialsSeriesData {
  id: string;
  /** The legend's label: "Net margin %". */
  label: string;
  /** `ratio` is a multiple, `percent` is in percent (12.5 is 12.5%), `per-share` in `currency`. */
  valueKind: ChartValueKind;
  values: (number | null)[];
}

type OverviewCardData =
  | {
      kind: 'chart';
      period: FinancialsPeriodMode;
      currency: string;
      /** The five newest periods, oldest to newest, as the card draws them. */
      columns: FinancialsColumnData[];
      series: FinancialsSeriesData[];
    }
  | {
      kind: 'waterfall';
      period: FinancialsPeriodMode;
      currency: string;
      /** The latest period. */
      column: FinancialsColumnData;
      /** Revenue to Net income: a level (`start`, `subtotal`) or a signed change. */
      steps: { id: string; label: string; kind: WaterfallStepKind; value: number | null }[];
    }
  | {
      kind: 'position';
      period: FinancialsPeriodMode;
      currency: string;
      /** The latest period. */
      column: FinancialsColumnData;
      /** Short term and Long term; the series are aligned to them. */
      categories: { id: string; label: string }[];
      series: FinancialsSeriesData[];
    };

/**
 * One SEC card of the Overview: ready with its figures, or unavailable with the line the screen
 * prints under its head. `no-dividends`: Dividend history of a filer whose SEC statements show no
 * dividend (`describeSecNonPayer`), where the screen shows its "No dividends" card instead.
 * `split-window`: Valuation ratios and Dividend history after a stock split, with the screen's line
 * without its split factor.
 */
export type FinancialsOverviewCardResult = { id: FinancialsOverviewCardId; title: string } & (
  | ({ status: 'ready' } & OverviewCardData)
  | {
      status: 'unavailable';
      reason: OverviewUnavailableReason | 'no-dividends';
      message: string;
    }
);

export interface FinancialsOverviewData {
  /** The mode the period cards answer in; a card without it answers the other (its `period`). */
  period: FinancialsPeriodMode;
  availablePeriods: readonly FinancialsPeriodMode[];
  /**
   * The SEC cards in screen order. The TradingView cards (Key facts, Ownership, Capital
   * structure, Valuation summary, Segment revenue, Earnings, Dividend summary) are not served.
   */
  cards: FinancialsOverviewCardResult[];
}

export interface FinancialsDividendsData {
  /** Fiscal years only. */
  period: 'annual';
  /** Oldest to newest fiscal year. */
  columns: FinancialsColumnData[];
  /** Dividends per share (FY), Dividend yield (FY) % and Payout ratio (FY) %, in percent. */
  rows: { id: string; label: string; values: (number | null)[] }[];
}

export interface FinancialsToolReady {
  status: 'ready';
  symbol: string;
  ticker: string;
  viewKind: 'company';
  section: OfferedSection;
  source: 'sec';
  currency: string;
  /** The newest SEC filing date among the periods shown. */
  asOf: string | null;
  /** The route served its stored copy because the financials service failed. */
  stale: boolean;
  refreshing: boolean;
  sections: FinancialsSections;
  availableSections: readonly OfferedSection[];
  data:
    | FinancialsOverviewData
    | FinancialsStatementsData
    | FinancialsStatisticsData
    | FinancialsDividendsData;
}

export type FinancialsToolResult =
  | FinancialsToolReady
  | FinancialsToolPending
  | FinancialsToolUnavailable;

// ---------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------

interface FinancialsToolRequest {
  symbol: string;
  section: FinancialsSection;
  statement: FinancialsStatement;
  period: FinancialsPeriodMode;
  /** `null`: the period mode's default. */
  periodCount: number | null;
}

const readChoice = <Choice extends string>(
  args: Record<string, unknown>,
  key: string,
  choices: readonly Choice[],
  fallback: Choice,
): Choice => {
  const value = args[key];
  if (value === undefined) return fallback;
  const choice = choices.find((candidate) => candidate === value);
  if (choice === undefined) throw new Error(`${key} must be one of ${choices.join(', ')}.`);
  return choice;
};

const parseFinancialsRequest = (args: Record<string, unknown>): FinancialsToolRequest => {
  const symbol = typeof args.symbol === 'string' ? toFinancialsSymbol(args.symbol) : null;
  if (symbol === null) {
    throw new Error('symbol must be a US stock ticker such as AAPL, BRK.B or STOCK:AAPL.');
  }
  const { periods } = args;
  if (
    periods !== undefined &&
    !(
      Number.isInteger(periods) &&
      Number(periods) >= 1 &&
      Number(periods) <= FINANCIALS_MAX_PERIODS
    )
  ) {
    throw new Error(`periods must be an integer from 1 to ${FINANCIALS_MAX_PERIODS}.`);
  }
  return {
    symbol,
    section: readChoice(args, 'section', FINANCIALS_SECTIONS, 'statements'),
    statement: readChoice(args, 'statement', FINANCIALS_STATEMENTS, 'income'),
    period: readChoice(args, 'period', FINANCIALS_PERIOD_MODES, 'annual'),
    periodCount: periods === undefined ? null : Number(periods),
  };
};

const isOfferedSection = (section: FinancialsSection): section is OfferedSection =>
  (OFFERED_FINANCIALS_SECTIONS as readonly string[]).includes(section);

// ---------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------

const resolveFinancialsEndpoint = (): { url: URL; accessToken: string } => {
  const origin = process.env.PROCHARTING_API_URL?.trim().replace(/\/+$/, '');
  const accessToken = appAccessToken();
  if (!origin || !accessToken) throw new Error(FINANCIALS_NOT_CONFIGURED);
  const url = new URL(`${origin}/api/financials`);
  if (!canSendAppAccessToken(url)) {
    throw new Error(
      'Refusing to send PROCHARTING_ACCESS_TOKEN over non-loopback HTTP. Use an HTTPS ' +
        'PROCHARTING_API_URL, or a loopback app URL for local development.',
    );
  }
  return { url, accessToken };
};

/** Listed only where a call can succeed: both variables set and a URL the token may go to. */
export const isFinancialsConfigured = (): boolean => {
  try {
    resolveFinancialsEndpoint();
    return true;
  } catch {
    return false;
  }
};

/**
 * The last 200 per symbol, sent back as `If-None-Match`: an agent reading statements, then
 * statistics, then another statement of one symbol gets 304s instead of the ~110 KB body again.
 * The stdio process holds one account's token, so one cache serves every call.
 */
const revalidationCache = new Map<string, { etag: string; body: unknown }>();

const rememberBody = (symbol: string, etag: string, body: unknown): void => {
  revalidationCache.delete(symbol);
  revalidationCache.set(symbol, { etag, body });
  if (revalidationCache.size > REVALIDATION_CACHE_LIMIT) {
    const [oldest] = revalidationCache.keys();
    revalidationCache.delete(oldest);
  }
};

const toRetrySeconds = (retryAfterMs: number | null, fallbackSeconds: number): number =>
  retryAfterMs === null ? fallbackSeconds : Math.max(1, Math.ceil(retryAfterMs / 1_000));

const readErrorMessage = async (response: Response): Promise<string> => {
  try {
    return readApiErrorMessage(await response.json(), '');
  } catch {
    return '';
  }
};

/** Each status's thrown message carries the step that recovers from it. */
const raiseForFinancialsStatus = async (response: Response): Promise<never> => {
  const message = await readErrorMessage(response);
  const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
  switch (response.status) {
    case 400:
      throw new Error(message || 'The financials route rejected the symbol.');
    case 401:
      throw new Error(
        'The financials route refused PROCHARTING_ACCESS_TOKEN (expired or signed out). Refresh ' +
          'the signed-in session, update PROCHARTING_ACCESS_TOKEN, then reconnect the MCP server.',
      );
    case 429:
      throw new Error(
        `${message || 'Too many financials requests.'} Retry in ` +
          `${toRetrySeconds(retryAfterMs, RATE_LIMIT_RETRY_SECONDS)} seconds.`,
      );
    case 502:
    case 503:
      throw new Error(
        `${message || 'The financials service is unavailable.'} Retry in ` +
          `${toRetrySeconds(retryAfterMs, UNAVAILABLE_RETRY_SECONDS)} seconds.`,
      );
    default:
      throw new Error(`The financials route returned HTTP ${response.status}.`);
  }
};

/** A 200 or a 202 as the web hook reads it; a 304 becomes the cached 200. Throws otherwise. */
const fetchFinancials = async (symbol: string): Promise<FinancialsAnswer> => {
  const { url, accessToken } = resolveFinancialsEndpoint();
  url.searchParams.set('symbol', `STOCK:${symbol}`);
  const cached = revalidationCache.get(symbol);

  let response: Response;
  try {
    response = await fetch(url, {
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${accessToken}`,
        ...(cached ? { 'if-none-match': cached.etag } : {}),
      },
      signal: AbortSignal.timeout(timeoutMs()),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error(
        `The financials route at ${url.origin} did not answer within ` +
          `${Math.round(timeoutMs() / 1_000)}s. Retry in ${UNAVAILABLE_RETRY_SECONDS} seconds.`,
      );
    }
    throw new Error(`The financials route at ${url.origin} is unreachable.`);
  }

  const stale = response.headers.get('x-financials-stale') === '1';
  const retryAfter = response.headers.get('retry-after');
  if (response.status === 304) {
    if (!cached) throw new Error('The financials route answered 304 to a request without an ETag.');
    rememberBody(symbol, cached.etag, cached.body);
    return { status: 200, body: cached.body, retryAfter, stale };
  }
  if (response.status !== 200 && response.status !== 202) {
    return raiseForFinancialsStatus(response);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const etag = response.headers.get('etag');
  if (response.status === 200 && etag) rememberBody(symbol, etag, body);
  return { status: response.status, body, retryAfter, stale };
};

// ---------------------------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------------------------

const ROUTE_UNAVAILABLE_MESSAGES: Record<FinancialsUnavailableReason, string> = {
  'not-listed': 'is not a listed US stock in the symbol directory.',
  'unsupported-instrument': 'has no financials: it is not a stock, depositary receipt or fund.',
  'no-data': 'has no financial data.',
};

const answerRouteUnavailable = (
  request: FinancialsToolRequest,
  reason: FinancialsUnavailableReason,
): FinancialsToolUnavailable =>
  answerUnavailable(request, reason, `${request.symbol} ${ROUTE_UNAVAILABLE_MESSAGES[reason]}`);

const answerUnavailable = (
  request: FinancialsToolRequest,
  reason: FinancialsToolUnavailableReason,
  message: string,
  details: Partial<
    Pick<FinancialsToolUnavailable, 'source' | 'availableSections' | 'viewKind'>
  > = {},
): FinancialsToolUnavailable => ({
  status: 'unavailable',
  symbol: request.symbol,
  section: request.section,
  source: details.source ?? null,
  reason,
  availableSections: details.availableSections ?? [],
  viewKind: details.viewKind ?? null,
  message,
});

const answerPending = (
  request: FinancialsToolRequest,
  sections: FinancialsSections | null,
  retryAfterSeconds: number,
): FinancialsToolPending => ({
  status: 'pending',
  symbol: request.symbol,
  section: request.section,
  source: null,
  sections,
  retryAfterSeconds,
  nextStep:
    `Call get_financials again with the same arguments in ${retryAfterSeconds} seconds. A ` +
    "symbol's first fetch can take a few minutes.",
});

const readPendingSections = (body: unknown): FinancialsSections | null =>
  typeof body === 'object' && body !== null && 'sections' in body
    ? (body.sections as FinancialsSections)
    : null;

/**
 * Statements: SEC-sourced only. Overview, statistics and dividends: computed from SEC statements
 * whatever `statementSource` says (a filer with only SEC quarters has a TradingView statements
 * table and SEC statistics).
 */
const listAvailableSections = (response: FinancialsReady): OfferedSection[] =>
  OFFERED_FINANCIALS_SECTIONS.filter(
    (section) =>
      response.statements !== null &&
      (section !== 'statements' || response.statementSource === 'sec'),
  );

/**
 * The newest period columns, then the trailing column (TTM or Current). Sliced after the build,
 * so the oldest kept period still has its YoY.
 */
const pickColumnIndexes = (columns: readonly { kind: string }[], periodCount: number): number[] => {
  const periodIndexes = columns.flatMap((column, index) =>
    column.kind === 'period' ? [index] : [],
  );
  const kept = new Set(periodIndexes.slice(-periodCount));
  return columns.flatMap((column, index) =>
    column.kind !== 'period' || kept.has(index) ? [index] : [],
  );
};

const indexPeriods = (response: FinancialsReady): Map<string, FinancialPeriod> =>
  new Map(
    [
      ...(response.statements?.periods.annual ?? []),
      ...(response.statements?.periods.quarterly ?? []),
    ].map((period) => [period.id, period]),
  );

const readNewestFiling = (
  columnIds: readonly string[],
  periods: ReadonlyMap<string, FinancialPeriod>,
): string | null =>
  columnIds
    .map((id) => periods.get(id)?.filed)
    .filter((filed): filed is string => typeof filed === 'string')
    .sort()
    .at(-1) ?? null;

const answerReadySection = (
  request: FinancialsToolRequest & { section: OfferedSection },
  response: FinancialsReady,
  stale: boolean,
  currency: string,
  data: FinancialsToolReady['data'],
  columnIds: readonly string[],
): FinancialsToolReady => ({
  status: 'ready',
  symbol: response.symbol,
  ticker: response.ticker,
  viewKind: 'company',
  section: request.section,
  source: 'sec',
  currency,
  asOf: readNewestFiling(columnIds, indexPeriods(response)),
  stale,
  refreshing: response.refreshing,
  sections: response.sections,
  availableSections: listAvailableSections(response),
  data,
});

/**
 * The Statements tab waits while SEC statements are still being fetched (they may turn the source
 * to SEC), or while no source is chosen and TradingView is still being fetched. The web also
 * waits for a multi-class issuer's TradingView per-share rows; those are not offered, so this
 * does not.
 */
const isWaitingForStatements = (response: FinancialsReady): boolean =>
  response.sections.statements === 'pending' ||
  (response.statementSource === null && response.sections.tradingview === 'pending');

/**
 * Statistics, the Overview cards and the Dividends table wait only for their own inputs: SEC
 * statements and the lake closes. TradingView pending reads as unavailable (`isPolling: false`):
 * this tool has no poll chain to cap, and the figures it then computes are the ones the web
 * settles on after its poll cap. Without SEC statements they also wait, as Statements does, while
 * no source is chosen and TradingView is still being fetched: the source decides between
 * `source-not-offered` and `no-data` (`answerWithoutSecStatements`).
 */
const isWaitingForRatioInputs = (response: FinancialsReady): boolean =>
  response.sections.statements === 'pending' ||
  response.sections.prices === 'pending' ||
  (response.statements === null &&
    response.statementSource === null &&
    response.sections.tradingview === 'pending');

/** What a split window withholds, in the screen's second sentence. */
const SPLIT_WINDOW_WITHHELD = {
  statistics: 'Share-based figures are withheld until the next filing.',
  'valuation-ratios': 'Ratios return with the next filing.',
  'dividend-history': 'Dividend history returns with the next filing.',
} as const;

/**
 * The screen's split line without its factor: "SEC filings through Q2 '26 predate a stock split.",
 * then what is withheld. The screen says "a 2-for-1 split": its factor is TradingView's share count
 * over SEC's cover count, a figure computed from TradingView, so it is never sent.
 */
const describeSplitWindow = (
  period: LatestSecPeriod,
  withheld: keyof typeof SPLIT_WINDOW_WITHHELD,
): string =>
  `SEC filings through ${period.label} predate a stock split. ${SPLIT_WINDOW_WITHHELD[withheld]}`;

/**
 * The screen's Statistics note rows (`buildGuardNotes`): the split window's, then the SEC lag's.
 * Both guards read TradingView's scan document (its share count and quarterly EPS, its latest
 * quarter end) only to decide; neither note carries a value from it.
 */
const listGuardNotes = ({ inputs, guards }: AnswerStatistics): string[] => {
  const period = readLatestSecPeriod(inputs);
  if (!period) return [];
  return [
    ...(guards.splitWindow ? [describeSplitWindow(period, 'statistics')] : []),
    ...(guards.secLag ? [buildSecLagNote(period)] : []),
  ];
};

/**
 * Without SEC statements the screen's ratio sections read TradingView's headline history, which the
 * route names as the statement source when it has annual history: that is `source-not-offered`.
 * With no source (`statementSource` null, once TradingView has answered) neither source has
 * statements, the screen shows none and there is no TradingView figure to withhold: `no-data`.
 */
const answerWithoutSecStatements = (
  request: FinancialsToolRequest & { section: 'overview' | 'statistics' | 'dividends' },
  response: FinancialsReady,
  figures: string,
  noDataMessage: string,
): FinancialsToolUnavailable => {
  const details = {
    availableSections: listAvailableSections(response),
    viewKind: 'company' as const,
  };
  return response.statementSource === 'tradingview'
    ? answerUnavailable(
        request,
        'source-not-offered',
        `${request.symbol}'s ${figures} come from TradingView, not SEC filings. ${SEC_ONLY}`,
        { ...details, source: 'tradingview' },
      )
    : answerUnavailable(request, 'no-data', noDataMessage, details);
};

const listOmittedRows = (rows: readonly { id: string }[]): FinancialsOmittedRow[] =>
  rows.map(({ id }) => ({ id, reason: 'tradingview-source' }));

const answerStatements = (
  request: FinancialsToolRequest & { section: 'statements' },
  response: FinancialsReady,
  stale: boolean,
): FinancialsToolResult => {
  if (!stale && isWaitingForStatements(response)) {
    return answerPending(request, response.sections, SECTION_PENDING_RETRY_SECONDS);
  }
  const availableSections = listAvailableSections(response);
  if (response.statementSource === 'tradingview') {
    return answerUnavailable(
      request,
      'source-not-offered',
      `${request.symbol}'s statements come from TradingView, not SEC filings (a depositary ` +
        `receipt, a foreign filer or a filer without SEC annual history). ${SEC_ONLY}`,
      { source: 'tradingview', availableSections, viewKind: 'company' },
    );
  }
  const periods = listPeriodModes(response);
  const period = periods.includes(request.period) ? request.period : periods[0];
  // The template comes from the SEC rows alone: the banking rows whenever the document has them.
  // TradingView's `report_type`, which picks it on screen, is never read here.
  const model =
    response.statementSource === 'sec' && response.statements
      ? buildStatementTableModel({
          response,
          statement: STATEMENT_KINDS[request.statement],
          period,
          isDepositaryReceipt: false,
          template: 'banking',
        })
      : null;
  if (!model || model.rows.length === 0) {
    return answerUnavailable(
      request,
      'no-data',
      `${request.symbol} has no SEC statements to show.`,
      {
        availableSections,
        viewKind: 'company',
      },
    );
  }

  const indexes = pickColumnIndexes(
    model.columns,
    request.periodCount ?? DEFAULT_FINANCIALS_PERIODS[period],
  );
  const pick = <Value>(values: readonly Value[]): Value[] => indexes.map((index) => values[index]);
  const periodsById = indexPeriods(response);
  const columns = pick(model.columns).map((column) => ({
    id: column.id,
    label: column.label,
    periodEnd: periodsById.get(column.id)?.end ?? null,
    filingUrl: column.filingUrl,
  }));
  const rows = model.rows
    .filter((row) => row.badgeSource === null)
    .map((row) => ({
      id: row.id,
      label: row.label,
      depth: row.depth,
      parentId: row.parentId,
      values: pick(row.cells).map((cell) => cell.value),
      ...(row.hasYoy
        ? {
            yoy: pick(row.cells).map((cell) =>
              cell.yoy === null || cell.yoy.text === NO_VALUE ? null : cell.yoy.text,
            ),
          }
        : {}),
    }));
  return answerReadySection(
    request,
    response,
    stale,
    model.currency,
    {
      statement: request.statement,
      availableStatements: FINANCIALS_STATEMENTS,
      period,
      availablePeriods: periods,
      columns,
      rows,
      omittedRows: listOmittedRows(model.rows.filter((row) => row.badgeSource !== null)),
    },
    columns.map(({ id }) => id),
  );
};

const answerStatistics = (
  request: FinancialsToolRequest & { section: 'statistics' },
  response: FinancialsReady,
  stale: boolean,
  nowMs: number,
): FinancialsToolResult => {
  if (!stale && isWaitingForRatioInputs(response)) {
    return answerPending(request, response.sections, SECTION_PENDING_RETRY_SECONDS);
  }
  const model = buildStatisticsTabModel({
    response,
    period: request.period,
    isPolling: false,
    isDepositaryReceipt: false,
    nowMs,
  });
  // Without SEC statements the table is TradingView's headline history.
  if (model.kind !== 'ready' || model.table.source !== 'sec') {
    return answerWithoutSecStatements(
      request,
      response,
      'statistics',
      `${request.symbol} has no statistics to show.`,
    );
  }
  const { table } = model;
  // The guards the table applied: its `guardNotes` name the split factor, the answer's do not.
  const statistics = computeAnswerStatistics(
    response,
    readRatioSourceReadiness(response, false),
    nowMs,
  );
  // The period Current reads (`readLatestSecPeriod`): the SEC inputs' periods are the statements'.
  // Its label is the one that names it on screen, in TradingView's numbering (NVDA's 2027-Q2
  // reads "Q2 '26").
  const { statements } = response;
  const latestQuarter = statements?.periods.quarterly.at(-1);
  const latestYear = statements?.periods.annual.at(-1);
  const yearShift = statements ? findTradingViewYearShift(statements) : 0;
  const currentPeriod = latestQuarter
    ? {
        id: latestQuarter.id,
        label: formatSecPeriodLabel(latestQuarter, 'quarterly', yearShift),
        periodEnd: latestQuarter.end,
      }
    : latestYear
      ? {
          id: latestYear.id,
          label: formatSecPeriodLabel(latestYear, 'annual', yearShift),
          periodEnd: latestYear.end,
        }
      : null;

  const indexes = pickColumnIndexes(
    table.columns,
    request.periodCount ?? DEFAULT_FINANCIALS_PERIODS[table.period],
  );
  const pick = <Value>(values: readonly Value[]): Value[] => indexes.map((index) => values[index]);
  const periodsById = indexPeriods(response);
  const columns = pick(table.columns).map((column) => ({
    id: column.id,
    label: column.label,
    periodEnd: column.kind === 'period' ? (periodsById.get(column.id)?.end ?? null) : null,
  }));
  const groups = table.groups
    .map((group) => ({
      id: group.id,
      label: group.label,
      rows: group.rows
        .filter((row) => row.badge === null)
        .map((row) => ({
          id: row.id,
          label: row.label,
          values: pick(row.cells).map((cell) => cell.value),
        })),
    }))
    .filter((group) => group.rows.length > 0);
  return answerReadySection(
    request,
    response,
    stale,
    table.currency,
    {
      period: table.period,
      availablePeriods: table.availablePeriods,
      columns,
      currentPeriod,
      price: table.price ? { close: table.price.close, date: table.price.date } : null,
      notes: statistics ? listGuardNotes(statistics) : [],
      groups,
      omittedRows: listOmittedRows(
        table.groups.flatMap((group) => group.rows.filter((row) => row.badge !== null)),
      ),
    },
    columns.map(({ id }) => id),
  );
};

/**
 * The Statistics inputs the Overview cards and the Dividends table read, built as the Overview
 * builds them (`buildOverviewModel`), or the answer when they are not SEC's: without SEC
 * statements the screen reads TradingView's headline history.
 */
const readSecStatistics = (
  request: FinancialsToolRequest & { section: 'overview' | 'dividends' },
  response: FinancialsReady,
  nowMs: number,
): { context: StatementCardContext; statistics: AnswerStatistics } | FinancialsToolUnavailable => {
  const readiness = readRatioSourceReadiness(response, false);
  const statistics = computeAnswerStatistics(response, readiness, nowMs);
  if (statistics === null || statistics.inputs.source !== 'sec') {
    return answerWithoutSecStatements(
      request,
      response,
      request.section === 'overview' ? 'Overview cards' : 'dividend figures',
      `${request.symbol} has no SEC statements to show.`,
    );
  }
  return { context: { readiness, statistics, isPolling: false }, statistics };
};

/** Every value of the row, quarters included, is missing or 0. A missing row has none. */
const hasNoDividend = (
  row: { annual: readonly (number | null)[]; quarterly: readonly (number | null)[] } | undefined,
): boolean =>
  row === undefined ||
  [...row.annual, ...row.quarterly].every((value) => value === null || value === 0);

/**
 * The non-payer line from SEC data, or `null` for a payer. The screen hides Dividend history and
 * prints a non-payer sentence from TradingView's history (`isDividendNonPayer`), which this tool
 * never reads. Here a filer is a non-payer when no fiscal year or quarter has a dividend paid in
 * the cash flow or a dividend per share declared: JPM and GOOGL tag no dividends per share but
 * pay, so the cash-flow row decides. On the fixtures both decisions agree; the fiscal years are
 * SEC's (AAOI 2014 to 2025, where TradingView's history starts 2013), and nothing is said about an
 * announced dividend, which SEC statements cannot show.
 */
const describeSecNonPayer = (response: FinancialsReady, symbol: string): string | null => {
  const { statements } = response;
  const first = statements?.periods.annual[0];
  const last = statements?.periods.annual.at(-1);
  if (!statements || !first || !last) return null;
  const paid = statements.statements['cash-flow'].find((row) => row.id === 'dividends-paid');
  const declared = statements.supplementaryRows?.['dividends-per-share-declared'];
  if (!hasNoDividend(paid) || !hasNoDividend(declared)) return null;
  const years =
    first.fiscalYear === last.fiscalYear
      ? `fiscal year ${last.fiscalYear}`
      : `fiscal years ${first.fiscalYear} to ${last.fiscalYear}`;
  return `${symbol}'s SEC statements show no dividends paid or declared in ${years}.`;
};

/** The screen's card titles. */
const OVERVIEW_CARD_TITLES: Record<FinancialsOverviewCardId, string> = {
  'valuation-ratios': 'Valuation ratios',
  performance: 'Performance',
  'revenue-conversion': 'Revenue to profit conversion',
  'dividend-history': 'Dividend history',
  'debt-coverage': 'Debt level and coverage',
  'financial-position': 'Financial position analysis',
};

const toSeriesData = (series: readonly CardChartSeries[]): FinancialsSeriesData[] =>
  series.map(({ id, legendLabel, valueKind, values }) => ({
    id,
    label: legendLabel,
    valueKind,
    values,
  }));

/**
 * One card, from its builder's state, in the mode its toggle shows (`resolveCardPeriod`): the
 * asked one while the card has it, else the card's first mode.
 */
const readOverviewCard = <Model>(
  id: FinancialsOverviewCardId,
  card: OverviewCard<PeriodModels<Model>>,
  period: FinancialsPeriodMode,
  toData: (model: Model, mode: FinancialsPeriodMode) => OverviewCardData,
): FinancialsOverviewCardResult | 'loading' => {
  const head = { id, title: OVERVIEW_CARD_TITLES[id] };
  if (card.status === 'loading') return 'loading';
  if (card.status === 'unavailable') {
    return { ...head, status: 'unavailable', reason: card.reason, message: card.message };
  }
  const mode = resolveCardPeriod(period, listCardPeriods(card.model));
  const model = card.model[mode];
  // A builder that has a model for neither mode answers unavailable instead.
  if (model === null) throw new Error(`The ${id} card has no figures in either period.`);
  return { ...head, status: 'ready', ...toData(model, mode) };
};

/** Dividend history's single annual model as a card's two modes. */
const wrapAnnual = (
  card: OverviewCard<CardChartModel>,
): OverviewCard<PeriodModels<CardChartModel>> =>
  card.status === 'ready'
    ? { status: 'ready', model: { annual: card.model, quarterly: null } }
    : card;

const answerOverview = (
  request: FinancialsToolRequest & { section: 'overview' },
  response: FinancialsReady,
  stale: boolean,
  nowMs: number,
): FinancialsToolResult => {
  if (!stale && isWaitingForRatioInputs(response)) {
    return answerPending(request, response.sections, SECTION_PENDING_RETRY_SECONDS);
  }
  const source = readSecStatistics(request, response, nowMs);
  if ('status' in source) return source;
  const { context, statistics } = source;
  const { inputs } = statistics;
  const availablePeriods = FINANCIALS_PERIOD_MODES.filter(
    (mode) => inputs.periods[mode].length > 0,
  );
  if (availablePeriods.length === 0) {
    return answerUnavailable(request, 'no-data', `${request.symbol} has no SEC periods to show.`, {
      availableSections: listAvailableSections(response),
      viewKind: 'company',
    });
  }
  const period = availablePeriods.includes(request.period) ? request.period : availablePeriods[0];
  const periodsById = indexPeriods(response);
  const toColumn = (id: string, label: string): FinancialsColumnData => ({
    id,
    label,
    periodEnd: periodsById.get(id)?.end ?? null,
  });
  // Revenue to profit conversion and Financial position read the mode's latest period.
  const toLatestColumn = (mode: FinancialsPeriodMode, label: string) =>
    toColumn(inputs.periods[mode].at(-1)?.id ?? '', label);
  const toChart = (model: CardChartModel, mode: FinancialsPeriodMode): OverviewCardData => ({
    kind: 'chart',
    period: mode,
    currency: model.currency,
    columns: model.columns.map((column) => toColumn(column.id, column.label)),
    series: toSeriesData(model.series),
  });

  const nonPayer = describeSecNonPayer(response, request.symbol);
  const cards = [
    readOverviewCard(
      'valuation-ratios',
      buildValuationRatiosCard(response, context),
      period,
      toChart,
    ),
    readOverviewCard('performance', buildPerformanceCard(response, context), period, toChart),
    readOverviewCard(
      'revenue-conversion',
      buildRevenueConversionCard(response, context),
      period,
      (model: RevenueConversionModel, mode) => ({
        kind: 'waterfall',
        period: mode,
        currency: model.currency,
        column: toLatestColumn(mode, model.periodLabel),
        steps: model.steps.map(({ id, label, kind, value }) => ({ id, label, kind, value })),
      }),
    ),
    // Fiscal years only: one model, read as an Annual one. A non-payer's screen has no such card.
    nonPayer === null
      ? readOverviewCard(
          'dividend-history',
          wrapAnnual(buildDividendHistoryCard(response, context)),
          'annual',
          toChart,
        )
      : {
          id: 'dividend-history' as const,
          title: OVERVIEW_CARD_TITLES['dividend-history'],
          status: 'unavailable' as const,
          reason: 'no-dividends' as const,
          message: nonPayer,
        },
    readOverviewCard('debt-coverage', buildDebtCoverageCard(response, context), period, toChart),
    readOverviewCard(
      'financial-position',
      buildFinancialPositionCard(response, context),
      period,
      (model: FinancialPositionModel, mode) => ({
        kind: 'position',
        period: mode,
        currency: model.chart.currency,
        column: toLatestColumn(mode, model.periodLabel),
        categories: model.chart.columns.map(({ id, label }) => ({ id, label })),
        series: toSeriesData(model.chart.series),
      }),
    ),
  ];
  // Not reached with `isPolling: false`; a card still loading would be a pending source.
  if (cards.includes('loading')) {
    return answerPending(request, response.sections, SECTION_PENDING_RETRY_SECONDS);
  }
  // The builders' split line names the factor; the answer says it without. Only Valuation ratios
  // and Dividend history have one, and only with an SEC period to name.
  const latestSecPeriod = readLatestSecPeriod(inputs);
  const shown = (cards as FinancialsOverviewCardResult[]).map((card) =>
    card.status === 'unavailable' && card.reason === 'split-window' && latestSecPeriod
      ? {
          ...card,
          message: describeSplitWindow(
            latestSecPeriod,
            card.id === 'valuation-ratios' ? 'valuation-ratios' : 'dividend-history',
          ),
        }
      : card,
  );
  const columnIds = shown.flatMap((card) =>
    card.status !== 'ready'
      ? []
      : card.kind === 'chart'
        ? card.columns.map(({ id }) => id)
        : [card.column.id],
  );
  return answerReadySection(
    request,
    response,
    stale,
    inputs.currency,
    { period, availablePeriods, cards: shown },
    columnIds,
  );
};

/**
 * The Dividends tab's FY table over every fiscal year (`resolveDividendHistory`), sliced to the
 * newest `periods`. TradingView's payer decision, top stats and payout history are not read: a
 * non-payer is told from SEC's dividend rows (`describeSecNonPayer`). In a split window the screen
 * prints its split line in place of the table, and the answer is `split-window`.
 */
const answerDividends = (
  request: FinancialsToolRequest & { section: 'dividends' },
  response: FinancialsReady,
  stale: boolean,
  nowMs: number,
): FinancialsToolResult => {
  if (!stale && isWaitingForRatioInputs(response)) {
    return answerPending(request, response.sections, SECTION_PENDING_RETRY_SECONDS);
  }
  const source = readSecStatistics(request, response, nowMs);
  if ('status' in source) return source;
  const nonPayer = describeSecNonPayer(response, request.symbol);
  if (nonPayer !== null) {
    return answerUnavailable(request, 'no-dividends', nonPayer, {
      availableSections: listAvailableSections(response),
      viewKind: 'company',
    });
  }
  const history = resolveDividendHistory(response, source.context);
  if (history.status === 'loading') {
    // Not reached with `isPolling: false`.
    return answerPending(request, response.sections, SECTION_PENDING_RETRY_SECONDS);
  }
  if (history.status === 'unavailable') {
    const details = {
      availableSections: listAvailableSections(response),
      viewKind: 'company' as const,
    };
    // The screen's split line names the factor; the answer says it without.
    const latestSecPeriod = readLatestSecPeriod(source.statistics.inputs);
    return history.reason === 'split-window' && latestSecPeriod
      ? answerUnavailable(
          request,
          'split-window',
          `${request.symbol}: ${describeSplitWindow(latestSecPeriod, 'dividend-history')}`,
          details,
        )
      : answerUnavailable(request, 'no-data', `${request.symbol}: ${history.message}`, details);
  }
  const count = request.periodCount ?? DEFAULT_FINANCIALS_PERIODS.annual;
  const first = Math.max(history.periods.length - count, 0);
  // The tab's labels (`history.columns`, aligned to `periods`): NVDA's FY2026 reads "2025".
  const columns = history.periods.slice(first).map((period, index) => ({
    id: period.id,
    label: history.columns[first + index].label,
    periodEnd: period.end,
  }));
  const valuesById: Record<string, (number | null)[]> = {
    'dividends-per-share': history.dividendsPerShare,
    'dividend-yield': history.dividendYield,
    'payout-ratio': history.payoutRatio,
  };
  return answerReadySection(
    request,
    response,
    stale,
    history.currency,
    {
      period: 'annual',
      columns,
      rows: DIVIDEND_METRIC_ROWS.map(({ id, label }) => ({
        id,
        label,
        values: (valuesById[id] ?? []).slice(first),
      })),
    },
    columns.map(({ id }) => id),
  );
};

/** Every section of a fund: its Profile is TradingView's fund scan, session and series. */
const answerFund = (request: FinancialsToolRequest): FinancialsToolUnavailable =>
  answerUnavailable(
    request,
    'source-not-offered',
    `${request.symbol} is a fund: its Profile (overview, holdings) is TradingView data. ${SEC_ONLY}`,
    { source: 'tradingview', viewKind: 'fund' },
  );

/**
 * Earnings, segments and holdings are TradingView's on every symbol, so they never answer data. The
 * route is asked only for the symbol's kind: a fund answers as a fund, a company with its served
 * sections, and a symbol the route has no financials for with the route's reason (`not-listed`).
 * Without an answer (202, 401, 429, 5xx, a timeout) the kind stays `null`: the section has no data
 * whatever the kind, so there is nothing to wait or retry for. A missing configuration or a URL the
 * token may not go to still throws, as for every section.
 */
const answerTradingViewSection = async (
  request: FinancialsToolRequest & { section: TradingViewSection },
): Promise<FinancialsToolUnavailable> => {
  const notOffered = (
    details: Pick<FinancialsToolUnavailable, 'availableSections' | 'viewKind'>,
  ): FinancialsToolUnavailable =>
    answerUnavailable(
      request,
      'source-not-offered',
      `The ${request.section} section shows ${TRADINGVIEW_SECTIONS[request.section]}. ${SEC_ONLY}`,
      { source: 'tradingview', ...details },
    );
  const unknownKind = { availableSections: OFFERED_FINANCIALS_SECTIONS, viewKind: null };
  resolveFinancialsEndpoint();
  let step: ReturnType<typeof classifyFinancialsAnswer>;
  try {
    step = classifyFinancialsAnswer(await fetchFinancials(request.symbol), { readyAnswers: 0 });
  } catch {
    return notOffered(unknownKind);
  }
  if (step.kind === 'unavailable') return answerRouteUnavailable(request, step.reason);
  if (step.kind !== 'ready') return notOffered(unknownKind);
  return step.response.viewKind === 'fund'
    ? answerFund(request)
    : notOffered({
        availableSections: listAvailableSections(step.response),
        viewKind: 'company',
      });
};

const answerReady = (
  request: FinancialsToolRequest & { section: OfferedSection },
  response: FinancialsReady,
  stale: boolean,
  nowMs: number,
): FinancialsToolResult => {
  if (response.viewKind === 'fund') return answerFund(request);
  switch (request.section) {
    case 'overview':
      return answerOverview({ ...request, section: 'overview' }, response, stale, nowMs);
    case 'statements':
      return answerStatements({ ...request, section: 'statements' }, response, stale);
    case 'statistics':
      return answerStatistics({ ...request, section: 'statistics' }, response, stale, nowMs);
    default:
      return answerDividends({ ...request, section: 'dividends' }, response, stale, nowMs);
  }
};

/**
 * The `get_financials` handler. Throws, as text with its recovery step, on a missing
 * configuration, invalid arguments, 400, 401, 429, 502, 503, a timeout or an unreadable answer.
 * `nowMs` decides whether the latest close is recent enough to price Current.
 */
export const getFinancials = async (
  args: Record<string, unknown>,
  nowMs: number = Date.now(),
): Promise<FinancialsToolResult> => {
  const request = parseFinancialsRequest(args);
  if (!isOfferedSection(request.section)) {
    return answerTradingViewSection({ ...request, section: request.section });
  }
  const offeredRequest = { ...request, section: request.section };
  const answer = await fetchFinancials(request.symbol);
  const step = classifyFinancialsAnswer(answer, { readyAnswers: 0 });
  switch (step.kind) {
    case 'ready':
      return answerReady(offeredRequest, step.response, answer.stale, nowMs);
    case 'pending':
      return answerPending(
        request,
        readPendingSections(answer.body),
        toRetrySeconds(step.retryAfterMs, SECTION_PENDING_RETRY_SECONDS),
      );
    case 'unavailable':
      return answerRouteUnavailable(request, step.reason);
    default:
      // A stale copy whose statements were still pending, or a body of the wrong shape.
      throw new Error(
        answer.stale
          ? `The financials service is unavailable and no statements are stored for ` +
            `${request.symbol} yet. Retry in ${UNAVAILABLE_RETRY_SECONDS} seconds.`
          : 'The financials route returned an unexpected answer.',
      );
  }
};

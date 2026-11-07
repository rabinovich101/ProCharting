/**
 * `get_financials`: one US stock's statements or statistics as the Financials view shows them, read
 * from the app's `GET /api/financials` as the signed-in account in `PROCHARTING_ACCESS_TOKEN`.
 *
 * Not `@/lib/financials-service`: that is the route's server side (`server-only`, the Redis cache,
 * `SCANNER_URL` read at module load). This is plain `fetch` under the host rules of
 * `./backtester.ts`, so `packages/mcp/build.mjs` bundles it unchanged, and the tables come from the
 * builders the Statements and Statistics tabs use, so every value equals the screen.
 *
 * Wave 1 relays nothing from TradingView (docs/architecture/financials.md, MCP): a section answers
 * with data only when its table's source is SEC, and every row the screen badges as TradingView's
 * is left out. Every other section answers `section-not-offered`.
 */
import {
  classifyFinancialsAnswer,
  parseRetryAfterMs,
  type FinancialsAnswer,
} from '@/features/financials/lib/financials-poll';
import {
  buildStatementTableModel,
  listPeriodModes,
} from '@/features/financials/lib/statement-view-model';
import { buildStatisticsTabModel } from '@/features/financials/lib/statistics-view-model';
import type {
  FinancialPeriod,
  FinancialsPeriodMode,
  FinancialsRowSource,
  StatementKind,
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

/** The sections wave 1 answers with data: SEC statements, and statistics from SEC and lake closes. */
export const OFFERED_FINANCIALS_SECTIONS = ['statements', 'statistics'] as const;
type OfferedSection = (typeof OFFERED_FINANCIALS_SECTIONS)[number];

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
 * - `source-not-offered`: the section's table comes from TradingView (depositary receipts, foreign
 *   filers, filers without SEC annual history), which wave 1 does not relay;
 * - `section-not-offered`: the section is not served yet (wave 2);
 * - `not-applicable`: a fund, whose Profile has no statements or statistics.
 */
export type FinancialsToolUnavailableReason =
  | FinancialsUnavailableReason
  | 'source-not-offered'
  | 'section-not-offered'
  | 'not-applicable';

export interface FinancialsToolUnavailable {
  status: 'unavailable';
  symbol: string;
  section: FinancialsSection;
  source: FinancialsRowSource | null;
  reason: FinancialsToolUnavailableReason;
  /** The sections that answer with data for this symbol; every offered one before a fetch. */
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
}

export interface FinancialsStatisticsData {
  period: FinancialsPeriodMode;
  availablePeriods: readonly FinancialsPeriodMode[];
  /** Oldest to newest period, then Current (the latest period priced at `price`). */
  columns: FinancialsColumnData[];
  /** The settled lake close Current is priced at; `null` prints no Current price rows. */
  price: { close: number; date: string | null } | null;
  /** The table's note rows: a split since the latest filing, a lagging SEC quarter. */
  notes: string[];
  /** Percent rows are in percent ("Return on assets %": 12.5 is 12.5%). */
  groups: {
    id: string;
    label: string;
    rows: { id: string; label: string; values: (number | null)[] }[];
  }[];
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
  data: FinancialsStatementsData | FinancialsStatisticsData;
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
 * Statements: SEC-sourced only. Statistics: computed from SEC statements whatever
 * `statementSource` says (a filer with only SEC quarters has a TradingView statements table and
 * SEC statistics).
 */
const listAvailableSections = (response: FinancialsReady): OfferedSection[] => [
  ...(response.statementSource === 'sec' && response.statements ? (['statements'] as const) : []),
  ...(response.statements ? (['statistics'] as const) : []),
];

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
  data: FinancialsStatementsData | FinancialsStatisticsData,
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
        'receipt, a foreign filer or a filer without SEC annual history). get_financials serves ' +
        'SEC-sourced data only.',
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
    },
    columns.map(({ id }) => id),
  );
};

/**
 * Statistics wait only for their own inputs: SEC statements and the lake closes. TradingView
 * pending reads as unavailable (`isPolling: false`): this tool has no poll chain to cap, and the
 * table it then computes is the one the web settles on after its poll cap.
 */
const answerStatistics = (
  request: FinancialsToolRequest & { section: 'statistics' },
  response: FinancialsReady,
  stale: boolean,
  nowMs: number,
): FinancialsToolResult => {
  if (
    !stale &&
    (response.sections.statements === 'pending' || response.sections.prices === 'pending')
  ) {
    return answerPending(request, response.sections, SECTION_PENDING_RETRY_SECONDS);
  }
  const availableSections = listAvailableSections(response);
  const model = buildStatisticsTabModel({
    response,
    period: request.period,
    isPolling: false,
    isDepositaryReceipt: false,
    nowMs,
  });
  if (model.kind !== 'ready') {
    return answerUnavailable(request, 'no-data', `${request.symbol} has no statistics to show.`, {
      availableSections,
      viewKind: 'company',
    });
  }
  const { table } = model;
  if (table.source !== 'sec') {
    return answerUnavailable(
      request,
      'source-not-offered',
      `${request.symbol}'s statistics come from TradingView, not SEC filings. get_financials ` +
        'serves SEC-sourced data only.',
      { source: 'tradingview', availableSections, viewKind: 'company' },
    );
  }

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
      price: table.price ? { close: table.price.close, date: table.price.date } : null,
      notes: table.guardNotes,
      groups,
    },
    columns.map(({ id }) => id),
  );
};

const answerReady = (
  request: FinancialsToolRequest & { section: OfferedSection },
  response: FinancialsReady,
  stale: boolean,
  nowMs: number,
): FinancialsToolResult => {
  if (response.viewKind === 'fund') {
    return answerUnavailable(
      request,
      'not-applicable',
      `${request.symbol} is a fund: its Profile (overview, holdings) has no ${request.section}, ` +
        'and fund sections are not offered yet.',
      { viewKind: 'fund' },
    );
  }
  return request.section === 'statements'
    ? answerStatements({ ...request, section: 'statements' }, response, stale)
    : answerStatistics({ ...request, section: 'statistics' }, response, stale, nowMs);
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
    return answerUnavailable(
      request,
      'section-not-offered',
      `get_financials serves ${OFFERED_FINANCIALS_SECTIONS.join(' and ')} only; ` +
        `${request.section} is not offered yet.`,
      { availableSections: OFFERED_FINANCIALS_SECTIONS },
    );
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
      return answerUnavailable(
        request,
        step.reason,
        `${request.symbol} ${ROUTE_UNAVAILABLE_MESSAGES[step.reason]}`,
      );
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

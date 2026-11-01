import {
  TRADINGVIEW_FUND_CONTENT_REVISION,
  TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
  type TradingViewFundDocument,
  type TradingViewFundSeriesDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import {
  listFundLogoSymbols,
  listUnresolvedTopLogoSymbols,
  normalizeTradingViewFund,
  readTradingViewFundAsOf,
  withFundLogoIds,
  type NormalizedTradingViewFund,
  type TradingViewFundBlock,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import {
  normalizeTradingViewFundSeries,
  readTradingViewFundSeriesAsOf,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund-series.ts';
import { withFundSymbolDescription } from '../../../packages/scanner-core/src/financials/read-tradingview-symbol-description.ts';

import type { DbQueryExecutor } from './db.ts';
import { writeFinancialsDocument } from './financials-db.ts';
import {
  buildSourceRefreshState,
  createSymbolDescriptionReader,
  isFundDue,
  isFundSeriesDue,
  QuoteUnavailableError,
  type FinancialsFundSeriesClient,
  type FinancialsQuoteClient,
  type FinancialsSymbolLogoClient,
  type FundSeriesSymbolAnswer,
  type QuoteStepSummary,
  type QuoteSymbolAnswer,
  type SourceGate,
  type SourceRefreshState,
  type SourceStepContext,
  type SourceWork,
  type StoredSourceDocuments,
} from './financials-sources.ts';
import { clearSourceFailures, recordSourceFailures } from './financials-sources-db.ts';
import { isInQuietWindow } from './quiet-window.ts';

/**
 * A fund's documents inside the financials worker's pass (Phase 6), each beside the claim like the
 * quote step (I1, I2): nothing here completes, fails or postpones a claim, and nothing escapes
 * into the pass.
 * - The fund document: one session of the fund client (`FUND_QUOTE_SESSION`: its own field list,
 *   size cap, pause, failure count and budget, and its own status row `tradingview-fund`) for every
 *   due fund of the batch, then one symbol description call per document it writes.
 * - The series document: one chart socket of the series client (`tradingview-fund-series`) for
 *   every due fund, its AUM and flows.
 */

/** The worker's due gate: due-ness reads the switch only; pause and budget are checked after. */
const WORKER_FUND_DUE_GATE: SourceGate = {
  open: true,
  contentRevision: TRADINGVIEW_FUND_CONTENT_REVISION,
};

/** The blocks I7 reads (`TradingViewFundBlock`). */
export const FUND_BLOCKS: readonly TradingViewFundBlock[] = ['exposure', 'regions', 'holdings', 'payouts'];
const SILENT_ANSWER: QuoteSymbolAnswer = { kind: 'silent' };

const readErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const yieldToEventLoop = (): Promise<void> =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

export interface FundSessionEntry {
  answer: QuoteSymbolAnswer;
  /** The normalizer's document for an `ok` answer it could read; `undefined` otherwise. */
  document: TradingViewFundDocument | null | undefined;
}

/**
 * The fund session's canary: a field list TradingView stopped honouring looks like every answered
 * fund at once carrying no fund field. A verdict sets the fixed `protocol` pause of the fund client
 * only; the companies' quote client is another client and never sees it.
 * @returns the verdict, or `null` when the session looks sound.
 */
export const judgeFundSession = (entries: readonly FundSessionEntry[]): string | null => {
  const answered = entries.filter((entry) => entry.answer.kind === 'ok' && entry.document !== undefined);
  if (answered.length >= 2 && answered.every((entry) => entry.document === null)) {
    return 'fund fields absent';
  }
  if (entries.length >= 3 && entries.every((entry) => entry.answer.kind === 'error')) {
    return 'every symbol refused';
  }
  return null;
};

/**
 * Finishes a fund document the step is about to write: its About and its logo ids.
 * @throws when the logo lookup had no answer and the stored document holds logo ids: they must not
 *   turn absent (I7), so the stored document stays. Also when the worker stopped during the
 *   lookup: nothing is written, and the fund stays due.
 */
export type PrepareFundDocument = (
  document: TradingViewFundDocument,
  stored: StoredSourceDocuments,
) => Promise<TradingViewFundDocument>;

/**
 * Stores one fund's answer, by the quote's table (I7 on the fund's blocks: a block stored `ok` that
 * now reads `absent` is a degraded answer, the stored document stays).
 * @returns `null` when the symbol was served (written, or settled as empty), else its failure.
 */
export const storeFundAnswer = async (
  db: DbQueryExecutor,
  work: SourceWork,
  answer: QuoteSymbolAnswer,
  normalized: NormalizedTradingViewFund | Error | undefined,
  stored: StoredSourceDocuments,
  prepare: PrepareFundDocument = async (document) => document,
): Promise<string | null> => {
  const storedReady = stored.fund?.status === 'ready';
  const write = (document: TradingViewFundDocument | null) =>
    writeFinancialsDocument(db, {
      source: 'tradingview-fund',
      entityKey: work.symbol,
      document,
      asOf: document === null ? null : readTradingViewFundAsOf(document),
    });
  try {
    if (answer.kind === 'silent') return 'fund: no answer within 15 s';
    if (answer.kind === 'error') {
      if (answer.message !== 'no_such_symbol' || storedReady) return `fund: ${answer.message}`;
      await write(null);
      return null;
    }
    if (normalized instanceof Error) return `fund: ${normalized.message}`;
    if (normalized === undefined) return 'fund: the answer was not normalized';
    const { document, blocks } = normalized;
    if (document === null) {
      if (storedReady) return 'fund: answer has no data';
      await write(null);
      return null;
    }
    const lost = storedReady
      ? FUND_BLOCKS.find((block) => stored.fundBlocks?.[block] === 'ok' && blocks[block] === 'absent')
      : undefined;
    if (lost !== undefined) return `fund: ${lost} fields missing`;
    await write(await prepare(document, stored));
    return null;
  } catch (error) {
    return `fund: ${readErrorMessage(error)}`;
  }
};

/**
 * One pass's logo lookups. A fund document's ids: one lookup for every holding and the issuer,
 * then one for the Top 10 holdings and the issuer it left unresolved (the scanner answers at most
 * 10 bond rows a request). `null` when a lookup had no answer: it failed, its heartbeat failed, or
 * the worker stopped. After the first failure the rest of the pass asks nothing (logged once), so
 * a scanner that refuses (429, 403) sees one more request, not one per fund.
 */
const createFundLogoReader = (
  context: SourceStepContext,
  client: FinancialsSymbolLogoClient,
): ((document: TradingViewFundDocument) => Promise<Map<string, string> | null>) => {
  let stopped = false;
  return async (document) => {
    if (stopped || context.signal.aborted) return null;
    try {
      await context.beat();
      const logoIds = await client.fetchLogoIds(listFundLogoSymbols(document), context.signal);
      const unresolved = listUnresolvedTopLogoSymbols(document, logoIds);
      if (unresolved.length > 0) {
        const drawn = await client.fetchLogoIds(unresolved, context.signal);
        for (const [symbol, logoId] of drawn) logoIds.set(symbol, logoId);
      }
      return logoIds;
    } catch (error) {
      if (!context.signal.aborted) {
        stopped = true;
        console.warn(
          `[scanner] financials fund logo lookups stopped for this pass: ${document.ticker} failed (${readErrorMessage(error)})`,
        );
      }
      return null;
    }
  };
};

/**
 * The fund About (the symbol description, else the socket's text: `withFundSymbolDescription`)
 * and the logo ids (`withFundLogoIds`). A lookup with no answer, or none asked because the pass's
 * lookups stopped, writes the document without logo ids, unless the stored document holds logo
 * ids (`fundHasLogoIds`): then it stays. A stored document without them (revision 1, or a revision
 * 2 written while the lookup had no answer) has none to lose. A stop during the lookup writes
 * nothing.
 */
const createFundPrepareStep = (context: SourceStepContext): PrepareFundDocument => {
  const descriptionClient = context.sources.symbolDescription ?? null;
  const logoClient = context.sources.symbolLogos ?? null;
  const readDescription = createSymbolDescriptionReader(context);
  const readLogoIds = logoClient === null ? null : createFundLogoReader(context, logoClient);
  return async (document, stored) => {
    const read = await readDescription(document.ticker);
    const kept = descriptionClient === null ? null : (stored.fundSymbolDescription ?? null);
    const withAbout: TradingViewFundDocument = {
      ...document,
      profile: withFundSymbolDescription(document.profile, read.answered ? read.text : kept),
    };
    if (readLogoIds === null) return withAbout;
    const logoIds = await readLogoIds(withAbout);
    if (logoIds !== null) return withFundLogoIds(withAbout, logoIds);
    if (context.signal.aborted) throw new Error('the worker stopped during the logo lookup');
    if (stored.fundHasLogoIds === true) throw new Error('logo lookup had no answer');
    return withAbout;
  };
};

interface FundOutcomes {
  served: string[];
  failures: Map<string, string>;
}

const runFundSession = async (
  context: SourceStepContext,
  client: FinancialsQuoteClient,
  works: readonly SourceWork[],
  states: ReadonlyMap<string, StoredSourceDocuments>,
  options: { scanPaused: boolean },
): Promise<FundOutcomes> => {
  const outcomes: FundOutcomes = { served: [], failures: new Map() };
  const due = works.flatMap((work) => {
    const stored = states.get(work.symbol);
    if (stored === undefined) return [];
    const state: SourceRefreshState = buildSourceRefreshState(work.listing, stored);
    return isFundDue(state, WORKER_FUND_DUE_GATE) ? [{ work, stored }] : [];
  });
  if (due.length === 0 || context.signal.aborted) return outcomes;
  // I6: TradingView's own outcome postpones these claims; nothing completes.
  if (options.scanPaused) return outcomes;
  if (isInQuietWindow(context.now())) return outcomes;
  if (!client.isAvailable(context.now())) {
    await context.beat();
    return outcomes;
  }

  let answers: Map<string, QuoteSymbolAnswer>;
  try {
    answers = await client.fetchQuotes(
      due.map(({ work }) => work.ticker),
      context.signal,
      context.beat,
    );
  } catch (error) {
    if (context.signal.aborted) return outcomes;
    if (!(error instanceof QuoteUnavailableError)) throw error;
    const charged = new Set(error.chargedTickers);
    for (const { work } of due) {
      if (charged.has(work.ticker)) outcomes.failures.set(work.symbol, `fund: ${error.message}`);
    }
    await context.beat();
    return outcomes;
  }

  const normalize = context.sources.normalizeFund ?? normalizeTradingViewFund;
  const normalized = new Map<string, NormalizedTradingViewFund | Error>();
  for (const { work } of due) {
    const answer = answers.get(work.ticker);
    if (answer?.kind !== 'ok') continue;
    try {
      normalized.set(work.ticker, normalize(work.ticker, answer.values));
    } catch (error) {
      normalized.set(work.ticker, error instanceof Error ? error : new Error(String(error)));
    }
  }
  const verdict = judgeFundSession(
    due.map(({ work }) => {
      const read = normalized.get(work.ticker);
      return {
        answer: answers.get(work.ticker) ?? SILENT_ANSWER,
        document: read === undefined || read instanceof Error ? undefined : read.document,
      };
    }),
  );
  if (verdict !== null) {
    client.reportProtocolFailure(`TradingView fund session: ${verdict}`);
    await context.beat();
    return outcomes;
  }

  const prepareDocument = createFundPrepareStep(context);
  for (const { work, stored } of due) {
    if (context.signal.aborted) break;
    const failure = await storeFundAnswer(
      context.db,
      work,
      answers.get(work.ticker) ?? SILENT_ANSWER,
      normalized.get(work.ticker),
      stored,
      prepareDocument,
    );
    if (failure === null) outcomes.served.push(work.symbol);
    // A stop can cut the fund's logo lookup short: that is not the fund's failure.
    else if (!context.signal.aborted) outcomes.failures.set(work.symbol, failure);
    await yieldToEventLoop();
  }
  return outcomes;
};

/**
 * The fund step, after the companies' quote step: one fund session for every due fund of the
 * batch. Its outcomes stay outside the claim (I1), and nothing it does escapes into the pass (I2).
 */
export const refreshFundDocuments = async (
  context: SourceStepContext,
  works: readonly SourceWork[],
  states: ReadonlyMap<string, StoredSourceDocuments> | null,
  options: { scanPaused: boolean },
): Promise<QuoteStepSummary> => {
  const summary: QuoteStepSummary = { sessions: 0, symbols: 0, failed: 0, firstError: null };
  const client = context.sources.fund ?? null;
  if (client === null || !client.enabled || states === null) return summary;
  const sessionsBefore = client.sessionsSent;
  const symbolsBefore = client.symbolsSent;
  try {
    const outcomes = await runFundSession(context, client, works, states, options);
    try {
      await clearSourceFailures(context.db, 'tradingview-fund', outcomes.served);
    } catch (error) {
      console.error('[scanner] financials tradingview-fund backoff clear failed:', error);
      context.sources.onStatementError(error);
    }
    try {
      await recordSourceFailures(context.db, 'tradingview-fund', outcomes.failures);
    } catch (error) {
      console.error('[scanner] financials tradingview-fund failure write failed:', error);
      context.sources.onStatementError(error);
    }
    summary.failed = outcomes.failures.size;
    summary.firstError = outcomes.failures.values().next().value ?? null;
  } catch (error) {
    console.error('[scanner] financials fund step failed:', error);
    context.sources.onStatementError(error);
  }
  summary.sessions = client.sessionsSent - sessionsBefore;
  summary.symbols = client.symbolsSent - symbolsBefore;
  return summary;
};

// ---------------------------------------------------------------------------------------------
// The fund series step (the chart websocket: AUM and fund flows)
// ---------------------------------------------------------------------------------------------

const WORKER_FUND_SERIES_DUE_GATE: SourceGate = {
  open: true,
  contentRevision: TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
};
const SILENT_SERIES_ANSWER: FundSeriesSymbolAnswer = { kind: 'silent' };

/**
 * The series session's canary: TradingView renaming its fund series, or moving or reshaping their
 * bars, looks like every answered fund at once having no readable day on either series. A verdict
 * pauses the series client only.
 * @returns the verdict, or `null` when the session looks sound.
 */
export const judgeFundSeriesSession = (answers: readonly FundSeriesSymbolAnswer[]): string | null => {
  const answered = answers.filter((answer) => answer.kind === 'ok');
  return answered.length >= 2 &&
    answered.every((answer) => normalizeTradingViewFundSeries('', answer) === null)
    ? 'fund series absent'
    : null;
};

/** The series I7 reads. */
const FUND_SERIES_KEYS = ['aum', 'flows'] as const;

/**
 * Stores one fund's series. A ready document is never replaced by one with no readable day, nor
 * by one missing a series it stored `ok` (I7): those are the fund's failure, the stored document
 * stays.
 * @returns `null` when the fund was served (written, or settled as empty), else its failure.
 */
export const storeFundSeriesAnswer = async (
  db: DbQueryExecutor,
  work: SourceWork,
  answer: FundSeriesSymbolAnswer,
  stored: StoredSourceDocuments,
): Promise<string | null> => {
  const storedReady = stored.fundSeries?.status === 'ready';
  const write = (document: TradingViewFundSeriesDocument | null) =>
    writeFinancialsDocument(db, {
      source: 'tradingview-fund-series',
      entityKey: work.symbol,
      document,
      asOf: document === null ? null : readTradingViewFundSeriesAsOf(document),
    });
  try {
    if (answer.kind === 'silent') return 'series: no answer within 20 s';
    const document = normalizeTradingViewFundSeries(work.ticker, answer);
    if (document === null) {
      if (storedReady) return 'series: answer has no data';
      await write(null);
      return null;
    }
    const lost = storedReady
      ? FUND_SERIES_KEYS.find((key) => stored.fundSeriesBlocks?.[key] === 'ok' && document[key].status === 'absent')
      : undefined;
    if (lost !== undefined) return `series: ${lost === 'aum' ? 'AUM' : 'flows'} series missing`;
    await write(document);
    return null;
  } catch (error) {
    return `series: ${readErrorMessage(error)}`;
  }
};

const runFundSeriesSession = async (
  context: SourceStepContext,
  client: FinancialsFundSeriesClient,
  works: readonly SourceWork[],
  states: ReadonlyMap<string, StoredSourceDocuments>,
  options: { scanPaused: boolean },
): Promise<FundOutcomes> => {
  const outcomes: FundOutcomes = { served: [], failures: new Map() };
  const due = works.flatMap((work) => {
    const stored = states.get(work.symbol);
    if (stored === undefined) return [];
    const state = buildSourceRefreshState(work.listing, stored);
    return isFundSeriesDue(state, WORKER_FUND_SERIES_DUE_GATE) ? [{ work, stored }] : [];
  });
  if (due.length === 0 || context.signal.aborted) return outcomes;
  // I6: TradingView's own outcome postpones these claims; nothing completes.
  if (options.scanPaused) return outcomes;
  if (isInQuietWindow(context.now())) return outcomes;
  if (!client.isAvailable(context.now())) {
    await context.beat();
    return outcomes;
  }

  let answers: Map<string, FundSeriesSymbolAnswer>;
  try {
    answers = await client.fetchSeries(
      due.map(({ work }) => work.ticker),
      context.signal,
      context.beat,
    );
  } catch (error) {
    if (context.signal.aborted) return outcomes;
    if (!(error instanceof QuoteUnavailableError)) throw error;
    const charged = new Set(error.chargedTickers);
    for (const { work } of due) {
      if (charged.has(work.ticker)) outcomes.failures.set(work.symbol, `series: ${error.message}`);
    }
    await context.beat();
    return outcomes;
  }

  const verdict = judgeFundSeriesSession(
    due.map(({ work }) => answers.get(work.ticker) ?? SILENT_SERIES_ANSWER),
  );
  if (verdict !== null) {
    client.reportProtocolFailure(`TradingView fund series session: ${verdict}`);
    await context.beat();
    return outcomes;
  }

  for (const { work, stored } of due) {
    if (context.signal.aborted) break;
    const failure = await storeFundSeriesAnswer(
      context.db,
      work,
      answers.get(work.ticker) ?? SILENT_SERIES_ANSWER,
      stored,
    );
    if (failure === null) outcomes.served.push(work.symbol);
    else outcomes.failures.set(work.symbol, failure);
    await yieldToEventLoop();
  }
  return outcomes;
};

/**
 * The fund series step, after the fund step: one chart socket for every due fund of the batch. Its
 * outcomes stay outside the claim (I1), and nothing it does escapes into the pass (I2).
 */
export const refreshFundSeriesDocuments = async (
  context: SourceStepContext,
  works: readonly SourceWork[],
  states: ReadonlyMap<string, StoredSourceDocuments> | null,
  options: { scanPaused: boolean },
): Promise<QuoteStepSummary> => {
  const summary: QuoteStepSummary = { sessions: 0, symbols: 0, failed: 0, firstError: null };
  const client = context.sources.fundSeries ?? null;
  if (client === null || !client.enabled || states === null) return summary;
  const sessionsBefore = client.sessionsSent;
  const symbolsBefore = client.symbolsSent;
  try {
    const outcomes = await runFundSeriesSession(context, client, works, states, options);
    try {
      await clearSourceFailures(context.db, 'tradingview-fund-series', outcomes.served);
    } catch (error) {
      console.error('[scanner] financials tradingview-fund-series backoff clear failed:', error);
      context.sources.onStatementError(error);
    }
    try {
      await recordSourceFailures(context.db, 'tradingview-fund-series', outcomes.failures);
    } catch (error) {
      console.error('[scanner] financials tradingview-fund-series failure write failed:', error);
      context.sources.onStatementError(error);
    }
    summary.failed = outcomes.failures.size;
    summary.firstError = outcomes.failures.values().next().value ?? null;
  } catch (error) {
    console.error('[scanner] financials fund series step failed:', error);
    context.sources.onStatementError(error);
  }
  summary.sessions = client.sessionsSent - sessionsBefore;
  summary.symbols = client.symbolsSent - symbolsBefore;
  return summary;
};

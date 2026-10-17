import {
  TRADINGVIEW_FUND_CONTENT_REVISION,
  type TradingViewFundDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import {
  normalizeTradingViewFund,
  readTradingViewFundAsOf,
  type NormalizedTradingViewFund,
  type TradingViewFundBlock,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import { withFundSymbolDescription } from '../../../packages/scanner-core/src/financials/read-tradingview-symbol-description.ts';

import type { DbQueryExecutor } from './db.ts';
import { writeFinancialsDocument } from './financials-db.ts';
import {
  buildSourceRefreshState,
  createSymbolDescriptionReader,
  isFundDue,
  QuoteUnavailableError,
  type FinancialsQuoteClient,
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
 * A fund's quote-websocket document inside the financials worker's pass (Phase 6): one session of
 * the fund client (`FUND_QUOTE_SESSION`: its own field list, size cap, pause, failure count and
 * budget, and its own status row `tradingview-fund`) for every due fund of the batch, then one
 * symbol description call per document it writes. It runs beside the claim like the quote step
 * (I1, I2): nothing here completes, fails or postpones a claim, and nothing escapes into the pass.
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

/** Finishes a fund document the step is about to write: its About. Never throws. */
export type PrepareFundDocument = (
  document: TradingViewFundDocument,
  storedDescription: string | null,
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
    await write(await prepare(document, stored.fundSymbolDescription ?? null));
    return null;
  } catch (error) {
    return `fund: ${readErrorMessage(error)}`;
  }
};

/** The fund About: the symbol description, else the socket's text (`withFundSymbolDescription`). */
const createFundAboutStep = (context: SourceStepContext): PrepareFundDocument => {
  const client = context.sources.symbolDescription ?? null;
  const readDescription = createSymbolDescriptionReader(context);
  return async (document, storedDescription) => {
    const read = await readDescription(document.ticker);
    const kept = client === null ? null : storedDescription;
    return {
      ...document,
      profile: withFundSymbolDescription(document.profile, read.answered ? read.text : kept),
    };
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

  const prepareDocument = createFundAboutStep(context);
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
    else outcomes.failures.set(work.symbol, failure);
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

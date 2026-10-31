/**
 * Writes the `FinancialsReady` responses the Financials view tests read, by running the real
 * normalizers over the scanner's captured provider bodies (services/scanner/tests/fixtures/financials)
 * and joining the lake-shaped closes in `prices/<symbol>.json`. The envelope fields mirror
 * `buildReadyBody` in services/scanner/src/financials-endpoint.ts.
 *
 *   cd app/procharts && npx -y tsx tests/fixtures/financials/build-financials-fixtures.mts
 *
 * - aaoi: a 10-K/10-Q filer and loss-maker (the gallery's specimen).
 * - nvda: its quarter-end share counts are read as the worker reads them: each 10-Q the planner
 *   picks from sec-submissions-nvda.json (2026-07-26, then 2025-10-26), from the committed excerpt
 *   of its instance (nvda-10q-instance-excerpt.xml, nvda-10q-2025-10-26-instance-excerpt.xml).
 * - aapl, nvda, ko, jpm: SEC filers with 52/53-week years (AAPL), a January year end (NVDA), an
 *   SEC quarter behind TradingView (KO), and a bank with no COGS, no current split and no total
 *   debt (JPM).
 * - mnst: split 2-for-1 on 2026-08-11, after its latest 10-Q: SEC figures are pre-split while
 *   TradingView and the closes are post-split.
 * - googl, brk-b: multi-class issuers; per-share figures come per class from TradingView.
 * - tsm: a 20-F ADR; SEC has no us-gaap statements, so its tables are TradingView's.
 * - aaoi-revision-1: AAOI as stored before content revision 2 (no supplementary rows).
 * - aaoi-quote-revision-1: AAOI whose quote document is as stored before quote content revision 2
 *   (no `profile`, `segments` or revision-3 block, `contentRevision: 1`).
 * - aapl-yahoo-dividends: AAPL whose quote answer has no payout fields (`groups.dividends`
 *   `absent`), so its payout history comes from Yahoo's document, as the scanner splices it.
 *
 * Every response carries the quote document (`sections.quote: 'ready'`): the ticker's answers in
 * the two quote websocket captures, decoded with the scanner's frame codec, merged and settled as
 * `TradingViewQuoteClient` does, and normalized with `normalizeTradingViewQuote`. The Phase 4
 * fields come from tradingview-quote-frames.json (2026-10-11), only the 6 revision-2 fields
 * (profile and segments) from tradingview-quote-frames-revision-2.json (2026-10-12) and only the
 * 89 revision-3 fields (the annual release time, layout, capital structure and history) from
 * tradingview-quote-frames-revision-3.json (2026-10-31), so the earlier pins do not move with the
 * newer captures. The `history` block is then that capture's answer normalized alone: its arrays
 * are aligned to `fiscal_period_fy_h` / `fiscal_period_fq_h`, which the merged values keep from
 * the 2026-10-11 capture (the forward block's labels), and KO, JPM, GOOGL and TSM reported a
 * quarter in between. Their business descriptions are length-preserving stand-ins. A fixture
 * ticker without an `ok` answer in any of the captures fails the build. The About
 * is the ticker's answer in tradingview-symbol-descriptions.json (also stand-ins), put in as the
 * worker's quote step does (`withSymbolDescription`, `aboutSource: 'symbol-description'`); a
 * ticker without text there fails the build.
 * `yahooDividends` is `null` and its section `unavailable`, except in aapl-yahoo-dividends, whose
 * Yahoo document is yahoo-dividends-aapl.json's body through `normalizeYahooDividends`.
 *
 * Funds (Phase 6), in `buildFundReadyBody`'s shape (every company document `null`):
 * - spy, bnd: ETFs (BND's holdings cut at 1,000 of its 17,397); vxx: an exchange-traded note.
 * - `fundScan` is the ticker's row in tradingview-fund-scan.json (2026-10-17) through
 *   `normalizeTradingViewFundScan`; `fund` its answer in tradingview-fund-frames.json (2026-10-17,
 *   descriptions already stand-ins) with `issuer_stock_symbol` from
 *   tradingview-fund-frames-revision-2.json (2026-10-31) through `normalizeTradingViewFund`, with
 *   the socket's About (`aboutSource: 'quote'`, as the worker writes it when the symbol description
 *   has no text), and the logo ids of the worker's lookups recorded in tradingview-fund-logos.json
 *   (2026-10-31) through `withFundLogoIds`. A fund without a recorded lookup fails the build.
 * - `fundSeries` (SPY, VXX) is the two series of tradingview-fund-series-frames.json (300 sessions
 *   each, 2026-10-17) through `normalizeTradingViewFundSeries`; BND has none recorded, so its
 *   section reads `unavailable`.
 *
 * `prices/<symbol>.json` (wire shape `FinancialsPrices`) holds Yahoo's public chart-API daily
 * closes (split-adjusted, not dividend-adjusted: the lake's basis), fetched 2026-10-10, at every
 * period end of the symbol's fiscal calendar, each the last session on or before that end. The
 * 64 closes at the eight latest quarter ends of AAOI, AAPL, NVDA, KO, GOOGL, JPM, BRK.B and TSM
 * were checked equal to the production lake's. `latest` is pinned to the lake's settled close at
 * capture: 2026-10-09 for most symbols, 2026-10-08 for AAOI and BRK.B (their tails lagged). Each
 * response keeps only the closes for its own document's period ends, as the scanner reads them.
 */
import { readFileSync, writeFileSync } from 'node:fs';

import type {
  SecInstanceShareCounts,
  SecStatementsDocument,
  TradingViewHistoryDocument,
  TradingViewQuoteDocument,
  TradingViewQuoteHistory,
  YahooDividendsDocument,
} from '../../../../../packages/scanner-core/src/financials/document.ts';
import { normalizeCompanyFacts } from '../../../../../packages/scanner-core/src/financials/normalize-company-facts.ts';
import {
  normalizeTradingViewFund,
  withFundLogoIds,
} from '../../../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import { normalizeTradingViewFundScan } from '../../../../../packages/scanner-core/src/financials/normalize-tradingview-fund-scan.ts';
import {
  normalizeTradingViewFundSeries,
  type FundSeriesAnswer,
} from '../../../../../packages/scanner-core/src/financials/normalize-tradingview-fund-series.ts';
import { normalizeTradingViewHistory } from '../../../../../packages/scanner-core/src/financials/normalize-tradingview-history.ts';
import { normalizeTradingViewQuote } from '../../../../../packages/scanner-core/src/financials/normalize-tradingview-quote.ts';
import { normalizeYahooDividends } from '../../../../../packages/scanner-core/src/financials/normalize-yahoo-dividends.ts';
import {
  readTradingViewSymbolDescription,
  withSymbolDescription,
} from '../../../../../packages/scanner-core/src/financials/read-tradingview-symbol-description.ts';
import { FINANCIALS_HISTORY_COLUMNS } from '../../../../../packages/scanner-core/src/financials/tradingview-fields.ts';
import {
  FUND_SCAN_COLUMNS,
  toFundSeriesSymbol,
} from '../../../../../packages/scanner-core/src/financials/tradingview-fund-fields.ts';
import {
  TRADINGVIEW_QUOTE_FIELDS,
  type TradingViewQuoteField,
} from '../../../../../packages/scanner-core/src/financials/tradingview-quote-fields.ts';
import { listTradingViewPeriodEnds } from '../../../../../packages/scanner-core/src/financials/tradingview-period-ends.ts';
import { readSecFilerSummary } from '../../../../../services/scanner/src/sec-edgar.ts';
import { collectInstanceShareCounts } from '../../../../../services/scanner/src/sec-xbrl-instance.ts';
import {
  decodeQuoteFrames,
  isQuoteHeartbeat,
} from '../../../../../services/scanner/src/tradingview-quote-frames.ts';
import { readSymbolLogoAnswer } from '../../../../../services/scanner/src/tradingview-symbol-logos.ts';
import type { FinancialsPrices, FinancialsReady } from '../../../types/financials.ts';

const SOURCE_DIRECTORY = new URL(
  '../../../../../services/scanner/tests/fixtures/financials/',
  import.meta.url,
);

const readSourceJson = <T,>(name: string): T =>
  JSON.parse(readFileSync(new URL(name, SOURCE_DIRECTORY), 'utf8')) as T;

const tradingViewRows = readSourceJson<{ rows: Record<string, Record<string, unknown>> }>(
  'tradingview-history.json',
).rows;

const buildTradingViewDocument = (ticker: string): TradingViewHistoryDocument => {
  const row = tradingViewRows[ticker];
  if (!row) throw new Error(`${ticker} is not in tradingview-history.json`);
  const document = normalizeTradingViewHistory(
    ticker,
    FINANCIALS_HISTORY_COLUMNS.map((column) => row[column] ?? null),
  );
  if (!document) throw new Error(`${ticker} normalized to null`);
  return document;
};

const readCompanyFacts = (name: string) =>
  readSourceJson<{ cik: number }>(`sec-company-facts-${name}.json`);

/** The scanner's fixtures a filer's 10-Q instances are read from: excerpts by accession. */
interface InstanceFixtures {
  submissions: string;
  excerpts: Readonly<Record<string, string>>;
}

/**
 * The instance reads of `buildSecDocument` in services/scanner/src/financials-refresh.ts, through
 * the same `collectInstanceShareCounts`: each 10-Q it picks from the submissions file is read from
 * its committed excerpt. A pick without an excerpt fails the build.
 */
const listInstanceReads = async (
  document: SecStatementsDocument,
  cik: string,
  multiClassIssuer: boolean,
  fixtures: InstanceFixtures,
): Promise<SecInstanceShareCounts[]> => {
  const reports = readSecFilerSummary(cik, readSourceJson(fixtures.submissions)).quarterlyReports;
  const { reads, failure } = await collectInstanceShareCounts(document, reports, [], {
    multiClassIssuer,
    fetchInstance: async (report) => {
      const file = fixtures.excerpts[report.accession];
      if (file === undefined) throw new Error(`no instance excerpt for ${report.accession}`);
      return readFileSync(new URL(file, SOURCE_DIRECTORY), 'utf8');
    },
  });
  if (failure !== null) throw failure.error;
  return reads;
};

const buildSecDocument = async (
  name: string,
  multiClassIssuer: boolean,
  instances?: InstanceFixtures,
): Promise<SecStatementsDocument> => {
  const body = readCompanyFacts(name);
  const cik = String(body.cik).padStart(10, '0');
  const normalize = (instanceShareCounts?: readonly SecInstanceShareCounts[]) => {
    const document = normalizeCompanyFacts(body, {
      cik: String(body.cik),
      multiClassIssuer,
      instanceShareCounts,
    });
    if (!document) throw new Error(`sec-company-facts-${name}.json normalized to null`);
    return document;
  };
  if (instances === undefined) return normalize();
  return normalize(await listInstanceReads(normalize([]), cik, multiClassIssuer, instances));
};

type QuoteValues = Record<string, unknown>;

type CapturedQuoteAnswer = { kind: 'ok'; values: QuoteValues } | { kind: 'error'; message: string };

const PHASE_4_QUOTE_CAPTURE = 'tradingview-quote-frames.json';
const REVISION_2_QUOTE_CAPTURE = 'tradingview-quote-frames-revision-2.json';
const REVISION_3_QUOTE_CAPTURE = 'tradingview-quote-frames-revision-3.json';

/** The fields quote content revision 2 added: the `profile` and `segments` blocks. */
const REVISION_2_QUOTE_FIELDS: readonly TradingViewQuoteField[] = [
  'ceo',
  'founded',
  'web_site_url',
  'business_description',
  'revenue_seg_by_business_h',
  'revenue_seg_by_region_h',
];

/**
 * The fields quote content revision 3 added: the annual release time, `layout`,
 * `capitalStructure` and `history`, every name after the revision-2 list.
 */
const REVISION_3_QUOTE_FIELDS: readonly TradingViewQuoteField[] = TRADINGVIEW_QUOTE_FIELDS.slice(
  TRADINGVIEW_QUOTE_FIELDS.indexOf('revenue_seg_by_region_h') + 1,
);

/**
 * Every ticker's answer in one quote capture. Each received message goes through the frame codec
 * with the previous message's unfinished frame in front; a ticker's `qsd` `ok` values merge field
 * by field until `quote_completed` settles it, and a `qsd` `error` settles it at once.
 */
const readQuoteAnswers = (file: string): Map<string, CapturedQuoteAnswer> => {
  const { timeline } = readSourceJson<{ timeline: { dir: 'in' | 'out'; text: string }[] }>(file);
  const merged = new Map<string, QuoteValues>();
  const answers = new Map<string, CapturedQuoteAnswer>();
  let rest = '';
  for (const entry of timeline) {
    if (entry.dir !== 'in') continue;
    const decoded = decodeQuoteFrames(rest + entry.text);
    rest = decoded.rest;
    for (const payload of decoded.frames) {
      if (isQuoteHeartbeat(payload)) continue;
      const message = JSON.parse(payload) as { m?: unknown; p?: unknown };
      const body: unknown = Array.isArray(message.p) ? message.p[1] : undefined;
      if (message.m === 'quote_completed' && typeof body === 'string' && !answers.has(body)) {
        answers.set(body, { kind: 'ok', values: merged.get(body) ?? Object.create(null) });
      }
      if (message.m !== 'qsd' || typeof body !== 'object' || body === null) continue;
      const { n: ticker, s: status, errmsg, v } = body as Record<string, unknown>;
      if (typeof ticker !== 'string' || answers.has(ticker)) continue;
      if (status === 'error') {
        answers.set(ticker, {
          kind: 'error',
          message: typeof errmsg === 'string' ? errmsg : 'error',
        });
      } else if (status === 'ok' && typeof v === 'object' && v !== null) {
        const values: QuoteValues = merged.get(ticker) ?? Object.create(null);
        for (const [field, value] of Object.entries(v)) values[field] = value;
        merged.set(ticker, values);
      }
    }
  }
  if (rest !== '') throw new Error(`${file} ends inside a frame`);
  return answers;
};

const FUND_QUOTE_CAPTURE = 'tradingview-fund-frames.json';
const REVISION_2_FUND_QUOTE_CAPTURE = 'tradingview-fund-frames-revision-2.json';

const quoteAnswersByCapture = new Map(
  [
    PHASE_4_QUOTE_CAPTURE,
    REVISION_2_QUOTE_CAPTURE,
    REVISION_3_QUOTE_CAPTURE,
    FUND_QUOTE_CAPTURE,
    REVISION_2_FUND_QUOTE_CAPTURE,
  ].map((file) => [file, readQuoteAnswers(file)]),
);

const readCapturedValues = (file: string, ticker: string): QuoteValues => {
  const answer = quoteAnswersByCapture.get(file)?.get(ticker);
  if (!answer) throw new Error(`${ticker} has no settled answer in ${file}`);
  if (answer.kind === 'error') throw new Error(`${ticker} answered ${answer.message} in ${file}`);
  return answer.values;
};

/**
 * The ticker's 2026-10-11 values with only the revision-2 fields of the 2026-10-12 capture and
 * only the revision-3 fields of the 2026-10-31 one.
 */
const readQuoteValues = (ticker: string): QuoteValues => {
  const values: QuoteValues = Object.assign(
    Object.create(null),
    readCapturedValues(PHASE_4_QUOTE_CAPTURE, ticker),
  );
  for (const [file, fields] of [
    [REVISION_2_QUOTE_CAPTURE, REVISION_2_QUOTE_FIELDS],
    [REVISION_3_QUOTE_CAPTURE, REVISION_3_QUOTE_FIELDS],
  ] as const) {
    const later = readCapturedValues(file, ticker);
    for (const field of fields) {
      if (Object.hasOwn(later, field)) values[field] = later[field];
    }
  }
  return values;
};

const symbolDescriptionAnswers = readSourceJson<{
  answers: { ticker: string; status: number; body: unknown }[];
}>('tradingview-symbol-descriptions.json').answers;

/** The ticker's text in tradingview-symbol-descriptions.json. */
const readSymbolDescription = (ticker: string): string => {
  const answer = symbolDescriptionAnswers.find((entry) => entry.ticker === ticker);
  const text = answer?.status === 200 ? readTradingViewSymbolDescription(answer.body) : null;
  if (text === null) {
    throw new Error(`${ticker} has no text in tradingview-symbol-descriptions.json`);
  }
  return text;
};

/**
 * The ticker's `history` block from the 2026-10-31 answer alone, so its labels and arrays come
 * from one session, as the worker stores them. The merged values carry the 2026-10-11 labels.
 */
const readRevisionThreeHistory = (ticker: string): TradingViewQuoteHistory => {
  const { document } = normalizeTradingViewQuote(
    ticker,
    readCapturedValues(REVISION_3_QUOTE_CAPTURE, ticker),
  );
  if (!document?.history) throw new Error(`${ticker}'s 2026-10-31 answer has no history block`);
  return document.history;
};

const buildQuoteDocument = (
  ticker: string,
  values: QuoteValues = readQuoteValues(ticker),
): TradingViewQuoteDocument => {
  const { document } = normalizeTradingViewQuote(ticker, values);
  if (!document) throw new Error(`${ticker}'s quote answer normalized to null`);
  if (!document.profile) throw new Error(`${ticker}'s quote document has no profile`);
  return {
    ...document,
    profile: withSymbolDescription(document.profile, readSymbolDescription(ticker)),
    history: readRevisionThreeHistory(ticker),
  };
};

/** `yahoo-dividends-<file>.json`'s body, with the capture instant as today. */
const buildYahooDividendsDocument = (file: string, yahooSymbol: string): YahooDividendsDocument => {
  const capture = readSourceJson<{ capturedAt: string; body: unknown }>(
    `yahoo-dividends-${file}.json`,
  );
  const document = normalizeYahooDividends(capture.body, {
    yahooSymbol,
    todayMs: Date.parse(capture.capturedAt),
  });
  if (!document) throw new Error(`yahoo-dividends-${file}.json normalized to null`);
  return document;
};

/** The period ends the scanner prices: the SEC document's, else the TradingView document's. */
const listPricedEnds = (
  statements: SecStatementsDocument | null,
  tradingview: TradingViewHistoryDocument,
): Set<string> => {
  if (statements) {
    return new Set(
      [...statements.periods.annual, ...statements.periods.quarterly].map((period) => period.end),
    );
  }
  const ends = listTradingViewPeriodEnds(tradingview);
  return new Set([...ends.annual, ...ends.quarterly].filter((end): end is string => end !== null));
};

/**
 * The closes for a document's period ends. Every end from the prices file's first session on must
 * have one: a period end the file was not built for would otherwise go unpriced without an error.
 */
const readPrices = (file: string, ends: ReadonlySet<string>): FinancialsPrices => {
  const prices = JSON.parse(
    readFileSync(new URL(`prices/${file}.json`, import.meta.url), 'utf8'),
  ) as FinancialsPrices;
  const closes = prices.closes.filter((entry) => ends.has(entry.asOf));
  const firstSession = prices.closes[0]?.date ?? '';
  const priced = new Set(closes.map((entry) => entry.asOf));
  const missing = [...ends].filter((end) => end >= firstSession && !priced.has(end));
  if (missing.length > 0) {
    throw new Error(`prices/${file}.json has no close for ${missing.sort().join(', ')}`);
  }
  return { ...prices, closes };
};

const writeResponse = (file: string, response: FinancialsReady) => {
  writeFileSync(new URL(`${file}-ready.json`, import.meta.url), `${JSON.stringify(response)}\n`);
};

interface CompanyFixture {
  /** `aapl` → `aapl-ready.json` and `prices/aapl.json`. */
  file: string;
  /** `sec-company-facts-<companyFacts>.json`. */
  companyFacts: string;
  symbol: string;
  ticker: string;
  multiClassIssuer: boolean;
  instances?: InstanceFixtures;
}

const COMPANIES: readonly CompanyFixture[] = [
  {
    file: 'aaoi',
    companyFacts: 'aaoi-2014-2026',
    symbol: 'AAOI',
    ticker: 'NASDAQ:AAOI',
    multiClassIssuer: false,
  },
  {
    file: 'aapl',
    companyFacts: 'aapl-2020-2026',
    symbol: 'AAPL',
    ticker: 'NASDAQ:AAPL',
    multiClassIssuer: false,
  },
  {
    file: 'nvda',
    companyFacts: 'nvda',
    symbol: 'NVDA',
    ticker: 'NASDAQ:NVDA',
    multiClassIssuer: false,
    instances: {
      submissions: 'sec-submissions-nvda.json',
      excerpts: {
        '0001045810-26-000075': 'nvda-10q-instance-excerpt.xml',
        '0001045810-25-000230': 'nvda-10q-2025-10-26-instance-excerpt.xml',
      },
    },
  },
  { file: 'ko', companyFacts: 'ko', symbol: 'KO', ticker: 'NYSE:KO', multiClassIssuer: false },
  { file: 'jpm', companyFacts: 'jpm', symbol: 'JPM', ticker: 'NYSE:JPM', multiClassIssuer: false },
  {
    file: 'mnst',
    companyFacts: 'mnst',
    symbol: 'MNST',
    ticker: 'NASDAQ:MNST',
    multiClassIssuer: false,
  },
  {
    file: 'googl',
    companyFacts: 'googl',
    symbol: 'GOOGL',
    ticker: 'NASDAQ:GOOGL',
    multiClassIssuer: true,
  },
  // The company's companyfacts (CIK 1067983), shared by BRK.A and BRK.B.
  {
    file: 'brk-b',
    companyFacts: 'brk',
    symbol: 'BRK.B',
    ticker: 'NYSE:BRK.B',
    multiClassIssuer: true,
  },
];

const buildCompanyResponse = async (company: CompanyFixture): Promise<FinancialsReady> => {
  const statements = await buildSecDocument(
    company.companyFacts,
    company.multiClassIssuer,
    company.instances,
  );
  const tradingview = buildTradingViewDocument(company.ticker);
  return {
    status: 'ready',
    symbol: company.symbol,
    ticker: company.ticker,
    viewKind: 'company',
    cik: statements.cik,
    multiClassIssuer: company.multiClassIssuer,
    statementSource: 'sec',
    sections: {
      statements: 'ready',
      tradingview: 'ready',
      prices: 'ready',
      quote: 'ready',
      yahooDividends: 'unavailable',
    },
    refreshing: false,
    statements,
    tradingview,
    prices: readPrices(company.file, listPricedEnds(statements, tradingview)),
    quote: buildQuoteDocument(company.ticker),
    yahooDividends: null,
  };
};

const failures: string[] = [];
const written: string[] = [];
const attempt = async (file: string, build: () => void | Promise<void>) => {
  try {
    await build();
    written.push(file);
  } catch (error) {
    failures.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

for (const company of COMPANIES) {
  await attempt(company.file, async () => {
    const response = await buildCompanyResponse(company);
    writeResponse(company.file, response);
    if (company.file !== 'aaoi') return;
    // AAOI as stored before content revision 2: no supplementary rows, no revision stamp.
    const revisionOne = { ...(response.statements as SecStatementsDocument) };
    delete revisionOne.contentRevision;
    delete revisionOne.supplementaryRows;
    writeResponse('aaoi-revision-1', { ...response, statements: revisionOne });
    // AAOI's quote as a Phase 4 worker stored it: no profile, segments or revision-3 block,
    // revision 1.
    const quote = response.quote as TradingViewQuoteDocument;
    const phase4NextReport = { ...quote.nextReport };
    delete phase4NextReport.annualExactReleasedAt;
    const quoteRevisionOne = { ...quote, contentRevision: 1, nextReport: phase4NextReport };
    delete quoteRevisionOne.profile;
    delete quoteRevisionOne.segments;
    delete quoteRevisionOne.layout;
    delete quoteRevisionOne.capitalStructure;
    delete quoteRevisionOne.history;
    writeResponse('aaoi-quote-revision-1', { ...response, quote: quoteRevisionOne });
  });
}

await attempt('tsm', () => {
  // The TSM companyfacts body is ifrs-full only, so the SEC normalizer has nothing to store.
  const tsmCompanyFacts = readCompanyFacts('tsm');
  if (normalizeCompanyFacts(tsmCompanyFacts, { cik: String(tsmCompanyFacts.cik) }) !== null) {
    throw new Error(
      'sec-company-facts-tsm.json now yields an SEC document; revisit tsm-ready.json',
    );
  }
  const tradingview = buildTradingViewDocument('NYSE:TSM');
  writeResponse('tsm', {
    status: 'ready',
    symbol: 'TSM',
    ticker: 'NYSE:TSM',
    viewKind: 'company',
    cik: String(tsmCompanyFacts.cik).padStart(10, '0'),
    multiClassIssuer: false,
    statementSource: 'tradingview',
    sections: {
      statements: 'unavailable',
      tradingview: 'ready',
      prices: 'ready',
      quote: 'ready',
      yahooDividends: 'unavailable',
    },
    refreshing: false,
    statements: null,
    tradingview,
    prices: readPrices('tsm', listPricedEnds(null, tradingview)),
    quote: buildQuoteDocument('NYSE:TSM'),
    yahooDividends: null,
  });
});

await attempt('aapl-yahoo-dividends', async () => {
  const aapl = COMPANIES.find((company) => company.file === 'aapl');
  if (!aapl) throw new Error('COMPANIES has no aapl');
  const response = await buildCompanyResponse(aapl);
  // AAPL's answer without its payout fields, as TradingView would send it if it stopped
  // publishing them: the scanner then splices Yahoo's payouts for this payer.
  const values: QuoteValues = Object.assign(Object.create(null), readQuoteValues(aapl.ticker));
  for (const field of Object.keys(values)) {
    if (field.startsWith('dividend_')) delete values[field];
  }
  const quote = buildQuoteDocument(aapl.ticker, values);
  if (quote.groups.dividends !== 'absent' || quote.dividends.length > 0) {
    throw new Error(`${aapl.ticker} without its dividend fields still has payouts`);
  }
  writeResponse('aapl-yahoo-dividends', {
    ...response,
    sections: { ...response.sections, yahooDividends: 'ready' },
    quote,
    yahooDividends: buildYahooDividendsDocument('aapl', 'AAPL'),
  });
});

const fundScanRows = readSourceJson<{ rows: Record<string, Record<string, unknown>> }>(
  'tradingview-fund-scan.json',
).rows;

/**
 * Every series answer in the chart capture, by its FUND: symbol: the bars of its
 * `timescale_update`s and its currency once `series_completed`, `missing` on `symbol_error`.
 */
const readSeriesAnswers = (): Map<string, FundSeriesAnswer> => {
  const { timeline } = readSourceJson<{ timeline: { dir: 'in' | 'out'; text: string }[] }>(
    'tradingview-fund-series-frames.json',
  );
  const symbols = new Map<string, string>();
  const pending = new Map<string, { currency: string | null; bars: unknown[] }>();
  const answers = new Map<string, FundSeriesAnswer>();
  for (const entry of timeline) {
    for (const payload of decodeQuoteFrames(entry.text, 10_000_000).frames) {
      if (isQuoteHeartbeat(payload)) continue;
      const message = JSON.parse(payload) as { m?: string; p?: unknown[] };
      const chartSession = String(message.p?.[0]);
      if (entry.dir === 'out') {
        if (message.m === 'resolve_symbol') {
          const { symbol } = JSON.parse(String(message.p![2]).slice(1)) as { symbol: string };
          symbols.set(chartSession, symbol);
          pending.set(chartSession, { currency: null, bars: [] });
        }
        continue;
      }
      const series = pending.get(chartSession);
      const symbol = symbols.get(chartSession);
      if (!series || !symbol || answers.has(symbol)) continue;
      const body = message.p?.[1] as { sds_1?: { s?: unknown[] } } | undefined;
      const info = message.p?.[2] as { currency_code?: string } | undefined;
      if (message.m === 'symbol_resolved') series.currency = info?.currency_code ?? null;
      if (message.m === 'timescale_update' && Array.isArray(body?.sds_1?.s)) {
        series.bars.push(...body.sds_1.s);
      }
      if (message.m === 'series_completed') {
        answers.set(symbol, { kind: 'ok', currency: series.currency, bars: series.bars });
      }
      if (message.m === 'symbol_error') answers.set(symbol, { kind: 'missing' });
    }
  }
  return answers;
};

const seriesAnswers = readSeriesAnswers();

/** The fund's series document from the chart capture, or `null` when it was not recorded. */
const buildFundSeriesDocument = (ticker: string) => {
  const aum = seriesAnswers.get(toFundSeriesSymbol(ticker, 'AUM_D') ?? '');
  const flows = seriesAnswers.get(toFundSeriesSymbol(ticker, 'FUND_FLOWS_D') ?? '');
  return aum && flows ? normalizeTradingViewFundSeries(ticker, { aum, flows }) : null;
};

interface FundFixture {
  /** `spy` → `spy-ready.json`. */
  file: string;
  symbol: string;
  ticker: string;
}

const FUNDS: readonly FundFixture[] = [
  { file: 'spy', symbol: 'SPY', ticker: 'AMEX:SPY' },
  { file: 'bnd', symbol: 'BND', ticker: 'NASDAQ:BND' },
  { file: 'vxx', symbol: 'VXX', ticker: 'CBOE:VXX' },
];

const fundLogoLookups = readSourceJson<{ lookups: Record<string, { body: unknown }[]> }>(
  'tradingview-fund-logos.json',
).lookups;

/** Every logo id the fund's recorded lookups answered, as the worker's fund step merges them. */
const readFundLogoIds = (ticker: string): Map<string, string> => {
  const lookups = fundLogoLookups[ticker];
  if (!lookups) throw new Error(`${ticker} has no lookup in tradingview-fund-logos.json`);
  const logoIds = new Map<string, string>();
  for (const { body } of lookups) {
    for (const [symbol, logoId] of readSymbolLogoAnswer(body)) logoIds.set(symbol, logoId);
  }
  return logoIds;
};

const buildFundResponse = (fund: FundFixture): FinancialsReady => {
  const row = fundScanRows[fund.ticker];
  if (!row) throw new Error(`${fund.ticker} is not in tradingview-fund-scan.json`);
  const values = readCapturedValues(FUND_QUOTE_CAPTURE, fund.ticker);
  const revisionTwo = readCapturedValues(REVISION_2_FUND_QUOTE_CAPTURE, fund.ticker);
  const { document: normalized } = normalizeTradingViewFund(fund.ticker, {
    ...values,
    issuer_stock_symbol: revisionTwo.issuer_stock_symbol,
  });
  if (!normalized) throw new Error(`${fund.ticker}'s fund answer normalized to null`);
  const document = withFundLogoIds(normalized, readFundLogoIds(fund.ticker));
  const fundSeries = buildFundSeriesDocument(fund.ticker);
  return {
    status: 'ready',
    symbol: fund.symbol,
    ticker: fund.ticker,
    viewKind: 'fund',
    cik: null,
    multiClassIssuer: false,
    statementSource: null,
    sections: {
      statements: 'unavailable',
      tradingview: 'ready',
      prices: 'unavailable',
      quote: 'unavailable',
      yahooDividends: 'unavailable',
      fund: 'ready',
      fundSeries: fundSeries === null ? 'unavailable' : 'ready',
    },
    refreshing: false,
    statements: null,
    tradingview: null,
    prices: null,
    quote: null,
    yahooDividends: null,
    fundScan: normalizeTradingViewFundScan(
      fund.ticker,
      FUND_SCAN_COLUMNS.map((column) => row[column] ?? null),
    ),
    fund: document,
    fundSeries,
  };
};

for (const fund of FUNDS) {
  await attempt(fund.file, () => writeResponse(fund.file, buildFundResponse(fund)));
}

console.log(`wrote ${written.join(', ')}`);
if (failures.length > 0) {
  console.error(`not written:\n  ${failures.join('\n  ')}`);
  process.exitCode = 1;
}

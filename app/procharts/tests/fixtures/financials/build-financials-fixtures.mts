/**
 * Writes the `FinancialsReady` responses the Financials view tests read, by running the real
 * normalizers over the scanner's captured provider bodies (services/scanner/tests/fixtures/financials)
 * and joining the lake-shaped closes in `prices/<symbol>.json`. The envelope fields mirror
 * `buildReadyBody` in services/scanner/src/financials-endpoint.ts.
 *
 *   cd app/procharts && npx -y tsx tests/fixtures/financials/build-financials-fixtures.mts
 *
 * - aaoi: a 10-K/10-Q filer and loss-maker (the gallery's specimen).
 * - aapl, nvda, ko, jpm: SEC filers with 52/53-week years (AAPL), a January year end (NVDA), an
 *   SEC quarter behind TradingView (KO), and a bank with no COGS, no current split and no total
 *   debt (JPM).
 * - mnst: split 2-for-1 on 2026-08-11, after its latest 10-Q: SEC figures are pre-split while
 *   TradingView and the closes are post-split.
 * - googl, brk-b: multi-class issuers; per-share figures come per class from TradingView.
 * - tsm: a 20-F ADR; SEC has no us-gaap statements, so its tables are TradingView's.
 * - aaoi-revision-1: AAOI as stored before content revision 2 (no supplementary rows).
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
  SecStatementsDocument,
  TradingViewHistoryDocument,
} from '../../../../../packages/scanner-core/src/financials/document.ts';
import { normalizeCompanyFacts } from '../../../../../packages/scanner-core/src/financials/normalize-company-facts.ts';
import { normalizeTradingViewHistory } from '../../../../../packages/scanner-core/src/financials/normalize-tradingview-history.ts';
import { FINANCIALS_HISTORY_COLUMNS } from '../../../../../packages/scanner-core/src/financials/tradingview-fields.ts';
import { listTradingViewPeriodEnds } from '../../../../../packages/scanner-core/src/financials/tradingview-period-ends.ts';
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

const buildSecDocument = (name: string, multiClassIssuer: boolean): SecStatementsDocument => {
  const body = readCompanyFacts(name);
  const document = normalizeCompanyFacts(body, { cik: String(body.cik), multiClassIssuer });
  if (!document) throw new Error(`sec-company-facts-${name}.json normalized to null`);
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

const buildCompanyResponse = (company: CompanyFixture): FinancialsReady => {
  const statements = buildSecDocument(company.companyFacts, company.multiClassIssuer);
  const tradingview = buildTradingViewDocument(company.ticker);
  return {
    status: 'ready',
    symbol: company.symbol,
    ticker: company.ticker,
    viewKind: 'company',
    cik: statements.cik,
    multiClassIssuer: company.multiClassIssuer,
    statementSource: 'sec',
    sections: { statements: 'ready', tradingview: 'ready', prices: 'ready' },
    refreshing: false,
    statements,
    tradingview,
    prices: readPrices(company.file, listPricedEnds(statements, tradingview)),
  };
};

const failures: string[] = [];
const written: string[] = [];
const attempt = (file: string, build: () => void) => {
  try {
    build();
    written.push(file);
  } catch (error) {
    failures.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

for (const company of COMPANIES) {
  attempt(company.file, () => {
    const response = buildCompanyResponse(company);
    writeResponse(company.file, response);
    if (company.file !== 'aaoi') return;
    // AAOI as stored before content revision 2: no supplementary rows, no revision stamp.
    const revisionOne = { ...(response.statements as SecStatementsDocument) };
    delete revisionOne.contentRevision;
    delete revisionOne.supplementaryRows;
    writeResponse('aaoi-revision-1', { ...response, statements: revisionOne });
  });
}

attempt('tsm', () => {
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
    sections: { statements: 'unavailable', tradingview: 'ready', prices: 'ready' },
    refreshing: false,
    statements: null,
    tradingview,
    prices: readPrices('tsm', listPricedEnds(null, tradingview)),
  });
});

console.log(`wrote ${written.join(', ')}`);
if (failures.length > 0) {
  console.error(`not written:\n  ${failures.join('\n  ')}`);
  process.exitCode = 1;
}

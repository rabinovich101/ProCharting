/**
 * Writes the `FinancialsReady` responses the Financials view tests read, by running Phase 1's real
 * normalizers over the scanner's captured provider bodies (services/scanner/tests/fixtures/financials,
 * fetched 2026-10-09). The envelope fields mirror `buildReadyBody` in
 * services/scanner/src/financials-endpoint.ts.
 *
 *   cd app/procharts && npx -y tsx tests/fixtures/financials/build-financials-fixtures.mts
 *
 * - aaoi-ready.json: a 10-K/10-Q filer, statements from SEC.
 * - brk-b-ready.json: a multi-class issuer; the SEC document leaves per-share rows empty and the
 *   view takes them from the TradingView document.
 * - tsm-ready.json: a 20-F ADR; SEC has no us-gaap statements, so the table is TradingView's.
 */
import { readFileSync, writeFileSync } from 'node:fs';

import type {
  SecStatementsDocument,
  TradingViewHistoryDocument,
} from '../../../../../packages/scanner-core/src/financials/document.ts';
import { normalizeCompanyFacts } from '../../../../../packages/scanner-core/src/financials/normalize-company-facts.ts';
import { normalizeTradingViewHistory } from '../../../../../packages/scanner-core/src/financials/normalize-tradingview-history.ts';
import { FINANCIALS_HISTORY_COLUMNS } from '../../../../../packages/scanner-core/src/financials/tradingview-fields.ts';
import type { FinancialsReady } from '../../../types/financials.ts';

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

const buildSecDocument = (name: string, multiClassIssuer: boolean): SecStatementsDocument => {
  const body = readSourceJson<{ cik: number }>(`sec-company-facts-${name}.json`);
  const document = normalizeCompanyFacts(body, { cik: String(body.cik), multiClassIssuer });
  if (!document) throw new Error(`sec-company-facts-${name}.json normalized to null`);
  return document;
};

const writeResponse = (fileName: string, response: FinancialsReady) => {
  writeFileSync(new URL(fileName, import.meta.url), `${JSON.stringify(response)}\n`);
};

const aaoiStatements = buildSecDocument('aaoi', false);
writeResponse('aaoi-ready.json', {
  status: 'ready',
  symbol: 'AAOI',
  ticker: 'NASDAQ:AAOI',
  viewKind: 'company',
  cik: aaoiStatements.cik,
  multiClassIssuer: false,
  statementSource: 'sec',
  sections: { statements: 'ready', tradingview: 'ready' },
  refreshing: false,
  statements: aaoiStatements,
  tradingview: buildTradingViewDocument('NASDAQ:AAOI'),
});

const brkStatements = buildSecDocument('brk', true);
writeResponse('brk-b-ready.json', {
  status: 'ready',
  symbol: 'BRK.B',
  ticker: 'NYSE:BRK.B',
  viewKind: 'company',
  cik: brkStatements.cik,
  multiClassIssuer: true,
  statementSource: 'sec',
  sections: { statements: 'ready', tradingview: 'ready' },
  refreshing: false,
  statements: brkStatements,
  tradingview: buildTradingViewDocument('NYSE:BRK.B'),
});

// The TSM companyfacts body is ifrs-full only, so the SEC normalizer has nothing to store.
const tsmCompanyFacts = readSourceJson<{ cik: number }>('sec-company-facts-tsm.json');
if (normalizeCompanyFacts(tsmCompanyFacts, { cik: String(tsmCompanyFacts.cik) }) !== null) {
  throw new Error('sec-company-facts-tsm.json now yields an SEC document; revisit tsm-ready.json');
}
writeResponse('tsm-ready.json', {
  status: 'ready',
  symbol: 'TSM',
  ticker: 'NYSE:TSM',
  viewKind: 'company',
  cik: String(tsmCompanyFacts.cik).padStart(10, '0'),
  multiClassIssuer: false,
  statementSource: 'tradingview',
  sections: { statements: 'unavailable', tradingview: 'ready' },
  refreshing: false,
  statements: null,
  tradingview: buildTradingViewDocument('NYSE:TSM'),
});

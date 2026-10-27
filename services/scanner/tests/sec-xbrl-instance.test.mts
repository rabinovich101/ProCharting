import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { SecInstanceShareCounts } from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeCompanyFacts } from '../../../packages/scanner-core/src/financials/normalize-company-facts.ts';
import { readSecFilerSummary } from '../src/sec-edgar.ts';
import {
  INSTANCE_SHARE_COUNT_QUARTERS,
  pickNextInstanceRead,
  readEquityStatementShareCounts,
} from '../src/sec-xbrl-instance.ts';

const readFixtureText = (name: string): string =>
  readFileSync(new URL(`./fixtures/financials/${name}`, import.meta.url), 'utf8');

const EQUITY_AXIS = 'us-gaap:StatementEquityComponentsAxis';
const COMMON = 'us-gaap:CommonStockMember';
const TREASURY = 'us-gaap:TreasuryStockCommonMember';

/** An instant context as EDGAR writes one, with its explicit members. */
const context = (id: string, instant: string, members: [string, string][]): string => {
  const segment =
    members.length === 0
      ? ''
      : `<segment>${members
          .map(
            ([dimension, member]) =>
              `<xbrldi:explicitMember dimension="${dimension}">${member}</xbrldi:explicitMember>`,
          )
          .join('')}</segment>`;
  return `<context id="${id}"><entity><identifier scheme="http://www.sec.gov/CIK">0000831259</identifier>${segment}</entity><period><instant>${instant}</instant></period></context>`;
};

const fact = (concept: string, contextId: string, value: string): string =>
  `<${concept} contextRef="${contextId}" decimals="-6" unitRef="shares">${value}</${concept}>`;

const instance = (parts: string[]): string =>
  `<?xml version="1.0" encoding="utf-8"?><xbrl xmlns="http://www.xbrl.org/2003/instance" xmlns:us-gaap="http://fasb.org/us-gaap/2026" xmlns:xbrldi="http://xbrl.org/2006/xbrldi">${parts.join('')}</xbrl>`;

test("NVDA: the Common Stock column of the 10-Q for 2026-07-26, TradingView's quarterly counts", () => {
  // An excerpt of nvda-20260726_htm.xml (0001045810-26-000075, filed 2026-08-26). TradingView's
  // `total_shares_outstanding_fq_h` (2026-10-27): 24,147M, 24,221M, 24,304M, 24,347M, 24,388M and
  // 24,477M at these quarter ends.
  assert.deepEqual(
    readEquityStatementShareCounts(readFixtureText('nvda-10q-instance-excerpt.xml')),
    [
      { end: '2025-01-26', value: 24_477_000_000 },
      { end: '2025-04-27', value: 24_388_000_000 },
      { end: '2025-07-27', value: 24_347_000_000 },
      { end: '2026-01-25', value: 24_304_000_000 },
      { end: '2026-04-26', value: 24_221_000_000 },
      { end: '2026-07-26', value: 24_147_000_000 },
    ],
  );
});

test('FCX: issued shares less the Treasury Stock column of the same date', () => {
  // FCX's 10-Q for 2026-06-30 shows issued shares in its Common Stock column (1,630M) and 194M in
  // treasury; TradingView's count is 1,436M. Without a treasury figure the column is the count.
  const counts = readEquityStatementShareCounts(
    instance([
      context('c-1', '2026-06-30', [[EQUITY_AXIS, COMMON]]),
      context('c-2', '2026-06-30', [[EQUITY_AXIS, TREASURY]]),
      context('c-3', '2026-03-31', [[EQUITY_AXIS, COMMON]]),
      fact('us-gaap:SharesOutstanding', 'c-1', '1630000000'),
      fact('us-gaap:TreasuryStockCommonShares', 'c-2', '194000000'),
      fact('us-gaap:CommonStockSharesOutstanding', 'c-3', '1437000000'),
    ]),
  );
  assert.deepEqual(counts, [
    { end: '2026-03-31', value: 1_437_000_000 },
    { end: '2026-06-30', value: 1_436_000_000 },
  ]);
});

test('a column with a second dimension, a preferred column and a non-positive count are not counts', () => {
  const counts = readEquityStatementShareCounts(
    instance([
      // ED splits the column by legal entity, Up-C filers by class: neither is the company's count.
      context('c-1', '2026-06-30', [
        [EQUITY_AXIS, COMMON],
        ['dei:LegalEntityAxis', 'ed:ConsolidatedEdisonCompanyofNewYorkInc.Member'],
      ]),
      context('c-2', '2026-06-30', [
        [EQUITY_AXIS, COMMON],
        ['us-gaap:StatementClassOfStockAxis', 'us-gaap:CommonClassAMember'],
      ]),
      context('c-3', '2026-06-30', [[EQUITY_AXIS, 'us-gaap:PreferredStockMember']]),
      context('c-4', '2026-03-31', [[EQUITY_AXIS, COMMON]]),
      // An older instance's prefixed contexts read the same.
      '<xbrli:context id="c-5"><xbrli:entity><xbrli:segment><xbrldi:explicitMember dimension="us-gaap:StatementEquityComponentsAxis">us-gaap:CommonStockMember</xbrldi:explicitMember></xbrli:segment></xbrli:entity><xbrli:period><xbrli:instant>2025-12-31</xbrli:instant></xbrli:period></xbrli:context>',
      fact('us-gaap:CommonStockSharesOutstanding', 'c-1', '235000000'),
      fact('us-gaap:SharesOutstanding', 'c-2', '120000000'),
      fact('us-gaap:SharesOutstanding', 'c-3', '1000'),
      fact('us-gaap:SharesOutstanding', 'c-4', '0'),
      fact('us-gaap:CommonStockSharesOutstanding', 'c-5', '361000000'),
    ]),
  );
  assert.deepEqual(counts, [{ end: '2025-12-31', value: 361_000_000 }]);
});

// ---------------------------------------------------------------------------------------------
// Which 10-Qs a build reads
// ---------------------------------------------------------------------------------------------

const readNvdaDocument = (
  reads: readonly SecInstanceShareCounts[] = [],
  multiClassIssuer = false,
) => {
  const body = JSON.parse(readFixtureText('sec-company-facts-nvda.json')) as { cik: number };
  const document = normalizeCompanyFacts(body, {
    cik: String(body.cik),
    multiClassIssuer,
    instanceShareCounts: reads,
  });
  assert.ok(document);
  return document;
};

const nvdaReports = readSecFilerSummary(
  '0001045810',
  JSON.parse(readFixtureText('sec-submissions-nvda.json')),
).quarterlyReports;

test('the 10-Qs in the submissions file are the inline XBRL ones, newest first', () => {
  assert.deepEqual(
    nvdaReports.map((report) => [report.reportDate, report.primaryDocument, report.filed]),
    [
      ['2026-07-26', 'nvda-20260726.htm', '2026-08-26'],
      ['2026-04-26', 'nvda-20260426.htm', '2026-05-20'],
      ['2025-10-26', 'nvda-20251026.htm', '2025-11-19'],
      ['2025-07-27', 'nvda-20250727.htm', '2025-08-27'],
      ['2025-04-27', 'nvda-20250427.htm', '2025-05-28'],
    ],
  );
});

test('a build reads the newest uncounted quarter first and skips quarters a read covered', () => {
  // NVDA's 10-Qs tag no count in companyfacts: every first-to-third quarter is empty.
  const empty = readNvdaDocument();
  assert.equal(empty.periods.quarterly.length > INSTANCE_SHARE_COUNT_QUARTERS, true);
  const first = pickNextInstanceRead(empty, nvdaReports, []);
  assert.equal(first?.accession, '0001045810-26-000075');
  const firstRead: SecInstanceShareCounts = {
    accession: '0001045810-26-000075',
    filed: '2026-08-26',
    counts: readEquityStatementShareCounts(readFixtureText('nvda-10q-instance-excerpt.xml')),
  };
  // Its equity statement covered 2026-04-26 as well, so the next is the 10-Q for 2025-10-26.
  const second = pickNextInstanceRead(readNvdaDocument([firstRead]), nvdaReports, [firstRead]);
  assert.ok(second);
  assert.equal(second.reportDate, '2025-10-26');
  // A 10-Q read with no count in it is not read again. The older quarters have no 10-Q in this
  // trimmed submissions file, so nothing is left to read.
  const blank: SecInstanceShareCounts = {
    accession: second.accession,
    filed: second.filed,
    counts: [],
  };
  const reads = [firstRead, blank];
  assert.equal(pickNextInstanceRead(readNvdaDocument(reads), nvdaReports, reads), null);
});

test('no read for a filer whose cover lists no company-wide count', () => {
  // A multi-class issuer's share rows stay empty, so its counts would never be used.
  assert.equal(pickNextInstanceRead(readNvdaDocument([], true), nvdaReports, []), null);
});

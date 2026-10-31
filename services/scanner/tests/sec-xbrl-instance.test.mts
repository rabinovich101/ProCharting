import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { SecInstanceShareCounts } from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeCompanyFacts } from '../../../packages/scanner-core/src/financials/normalize-company-facts.ts';
import { readSecFilerSummary } from '../src/sec-edgar.ts';
import type { SecQuarterlyReport } from '../src/sec-edgar.ts';
import {
  collectInstanceShareCounts,
  INSTANCE_SHARE_COUNT_QUARTERS,
  pickNextInstanceRead,
  readInstanceShareCounts,
} from '../src/sec-xbrl-instance.ts';

const readFixtureText = (name: string): string =>
  readFileSync(new URL(`./fixtures/financials/${name}`, import.meta.url), 'utf8');

const EQUITY_AXIS = 'us-gaap:StatementEquityComponentsAxis';
const CLASS_AXIS = 'us-gaap:StatementClassOfStockAxis';
const COMMON = 'us-gaap:CommonStockMember';
const TREASURY = 'us-gaap:TreasuryStockCommonMember';
const CLASS_A = 'us-gaap:CommonClassAMember';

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
    readInstanceShareCounts(readFixtureText('nvda-10q-instance-excerpt.xml')).counts,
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
  // treasury; its cover counts 1,436,017,523 and TradingView 1,436M. Without a treasury figure the
  // column is the count.
  const parts = [
    context('c-1', '2026-06-30', [[EQUITY_AXIS, COMMON]]),
    context('c-2', '2026-06-30', [[EQUITY_AXIS, TREASURY]]),
    context('c-3', '2026-03-31', [[EQUITY_AXIS, COMMON]]),
    fact('us-gaap:SharesOutstanding', 'c-1', '1630000000'),
    fact('us-gaap:TreasuryStockCommonShares', 'c-2', '194000000'),
    fact('us-gaap:CommonStockSharesOutstanding', 'c-3', '1437000000'),
  ];
  const expected = [
    { end: '2026-03-31', value: 1_437_000_000 },
    { end: '2026-06-30', value: 1_436_000_000 },
  ];
  assert.deepEqual(readInstanceShareCounts(instance(parts)).counts, expected);
  // With the cover count, the column less treasury is the nearer reading: still subtracted.
  const cover = [
    context('c-4', '2026-07-31', []),
    fact('dei:EntityCommonStockSharesOutstanding', 'c-4', '1436017523'),
  ];
  assert.deepEqual(readInstanceShareCounts(instance([...parts, ...cover])).counts, expected);
});

test('Cineverse: a Common Stock column of outstanding shares keeps its count beside treasury', () => {
  // CNVS's 10-Q for 2025-12-31 counts outstanding shares in its Common Stock column and shows the
  // 830,000 treasury shares in their own column; its cover counts 19,569,866 at 2026-02-13.
  // TradingView: 19,126,475 and 19,427,699. Subtracting the treasury column made them 4% low.
  const counts = readInstanceShareCounts(
    instance([
      context('c-1', '2025-12-31', [[EQUITY_AXIS, COMMON]]),
      context('c-2', '2025-12-31', [[EQUITY_AXIS, TREASURY]]),
      context('c-3', '2025-09-30', [[EQUITY_AXIS, COMMON]]),
      context('c-4', '2025-09-30', [[EQUITY_AXIS, TREASURY]]),
      context('c-5', '2026-02-13', []),
      fact('us-gaap:SharesOutstanding', 'c-1', '19428000'),
      fact('us-gaap:TreasuryStockCommonShares', 'c-2', '830000'),
      fact('us-gaap:SharesOutstanding', 'c-3', '19127000'),
      fact('us-gaap:TreasuryStockCommonShares', 'c-4', '830000'),
      fact('dei:EntityCommonStockSharesOutstanding', 'c-5', '19569866'),
    ]),
  ).counts;
  assert.deepEqual(counts, [
    { end: '2025-09-30', value: 19_127_000 },
    { end: '2025-12-31', value: 19_428_000 },
  ]);
});

test('a column with a second dimension, a preferred column and a non-positive count are not counts', () => {
  const counts = readInstanceShareCounts(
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
  ).counts;
  assert.deepEqual(counts, [{ end: '2025-12-31', value: 361_000_000 }]);
});

test("Cineverse: one class's balance-sheet count wins over a column of issued shares", () => {
  // CNVS's 10-Q for 2026-06-30 (0001193125-26-349428): its Common Stock column holds 21,363,000
  // at 2026-03-31, the issued count (21,362,845), and 23,417,000 outstanding at 2026-06-30; the
  // balance sheet counts its one class, outstanding, on both dates. TradingView: 20,532,531 and
  // 23,417,021.
  const read = readInstanceShareCounts(
    instance([
      context('c-1', '2026-03-31', [[EQUITY_AXIS, COMMON]]),
      context('c-2', '2026-06-30', [[EQUITY_AXIS, COMMON]]),
      context('c-3', '2026-06-30', [[EQUITY_AXIS, TREASURY]]),
      context('c-4', '2026-03-31', [[CLASS_AXIS, CLASS_A]]),
      context('c-5', '2026-06-30', [[CLASS_AXIS, CLASS_A]]),
      context('c-6', '2025-06-30', [[EQUITY_AXIS, COMMON]]),
      context('c-7', '2026-08-07', []),
      fact('us-gaap:SharesOutstanding', 'c-1', '21363000'),
      fact('us-gaap:SharesOutstanding', 'c-2', '23417000'),
      fact('us-gaap:TreasuryStockCommonShares', 'c-3', '830000'),
      fact('us-gaap:CommonStockSharesOutstanding', 'c-4', '20532531'),
      fact('us-gaap:CommonStockSharesOutstanding', 'c-5', '23417021'),
      fact('us-gaap:SharesOutstanding', 'c-6', '17110000'),
      fact('dei:EntityCommonStockSharesOutstanding', 'c-7', '23771387'),
    ]),
  );
  assert.deepEqual(read, {
    counts: [
      { end: '2025-06-30', value: 17_110_000 },
      { end: '2026-03-31', value: 20_532_531 },
      { end: '2026-06-30', value: 23_417_021 },
    ],
  });
});

test("META: the listed class's balance-sheet count beside every class's equity statement count", () => {
  // An excerpt of meta-20260930_htm.xml (0001628280-26-066773, filed 2026-10-22). The cover counts
  // Class A and Class B, and lists Class A. TradingView (quote socket, 2026-10-27): Total common
  // shares outstanding 2,187M at 2025-12-31 (Class A); book value per share 85.8668 =
  // 217,243M / 2,530M and 106.55724 at 2026-09-30, over every class.
  const read = readInstanceShareCounts(readFixtureText('meta-10q-instance-excerpt.xml'));
  assert.deepEqual(read.counts, [
    { end: '2024-12-31', value: 2_534_000_000 },
    { end: '2025-06-30', value: 2_516_000_000 },
    { end: '2025-09-30', value: 2_521_000_000 },
    { end: '2025-12-31', value: 2_530_000_000 },
    { end: '2026-06-30', value: 2_548_000_000 },
    { end: '2026-09-30', value: 2_556_000_000 },
  ]);
  assert.deepEqual(read.listedClassCounts, [
    { end: '2025-12-31', value: 2_187_000_000 },
    { end: '2026-09-30', value: 2_214_000_000 },
  ]);
  // A cover with a company-wide count names no listed class.
  const withTotal = readFixtureText('meta-10q-instance-excerpt.xml').replace(
    '</xbrl>',
    `${context('c-total', '2026-10-16', [])}${fact('dei:EntityCommonStockSharesOutstanding', 'c-total', '2556241253')}</xbrl>`,
  );
  assert.equal(readInstanceShareCounts(withTotal).listedClassCounts, undefined);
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
  const first = pickNextInstanceRead(empty, nvdaReports, [], false);
  assert.equal(first?.accession, '0001045810-26-000075');
  const firstRead: SecInstanceShareCounts = {
    accession: '0001045810-26-000075',
    filed: '2026-08-26',
    counts: readInstanceShareCounts(readFixtureText('nvda-10q-instance-excerpt.xml')).counts,
  };
  // Its equity statement covered 2026-04-26 as well, so the next is the 10-Q for 2025-10-26.
  const second = pickNextInstanceRead(
    readNvdaDocument([firstRead]),
    nvdaReports,
    [firstRead],
    false,
  );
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
  assert.equal(pickNextInstanceRead(readNvdaDocument(reads), nvdaReports, reads, false), null);
});

test("NVDA's second read, the 10-Q for 2025-10-26, counts the quarters the first left empty", () => {
  // An excerpt of nvda-20251026_htm.xml (0001045810-25-000230, filed 2025-11-19). TradingView's
  // `total_shares_outstanding_fq_h` (2026-10-27): 24,562M, 24,508M and 24,305M at 2024-07-28,
  // 2024-10-27 and 2025-10-26.
  const counts = readInstanceShareCounts(
    readFixtureText('nvda-10q-2025-10-26-instance-excerpt.xml'),
  ).counts;
  assert.deepEqual(counts, [
    { end: '2024-01-28', value: 24_643_000_000 },
    { end: '2024-07-28', value: 24_562_000_000 },
    { end: '2024-10-27', value: 24_508_000_000 },
    { end: '2025-01-26', value: 24_477_000_000 },
    { end: '2025-07-27', value: 24_347_000_000 },
    { end: '2025-10-26', value: 24_305_000_000 },
  ]);
  const reads: SecInstanceShareCounts[] = [
    {
      accession: '0001045810-26-000075',
      filed: '2026-08-26',
      counts: readInstanceShareCounts(readFixtureText('nvda-10q-instance-excerpt.xml')).counts,
    },
    { accession: '0001045810-25-000230', filed: '2025-11-19', counts },
  ];
  const document = readNvdaDocument(reads);
  const shares = document.supplementaryRows?.['common-shares-outstanding'];
  const countAt = (end: string) =>
    shares?.quarterly[document.periods.quarterly.findIndex((period) => period.end === end)];
  assert.equal(countAt('2024-10-27'), 24_508_000_000);
  assert.equal(countAt('2025-10-26'), 24_305_000_000);
  // The quarters still empty (2024-04-28, 2023-10-29) have no 10-Q in this submissions file.
  assert.equal(pickNextInstanceRead(document, nvdaReports, reads, false), null);
});

test("a cover that counts each class: one read, then each quarter's own 10-Q while it names the listed class", () => {
  // NVDA's document without its cover counts stands in for a filer whose companyfacts hold none.
  const body = JSON.parse(readFixtureText('sec-company-facts-nvda.json')) as {
    cik: number;
    facts: Record<string, unknown>;
  };
  delete body.facts.dei;
  const document = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(document);
  assert.deepEqual(document.sharesOutstanding, []);
  const first = pickNextInstanceRead(document, nvdaReports, [], false);
  assert.ok(first);
  assert.equal(first.reportDate, '2026-07-26');
  const counts = [
    { end: '2026-04-26', value: 2 },
    { end: '2026-07-26', value: 2 },
  ];
  // Without a listed class the counts are not used: no second read.
  const unnamed: SecInstanceShareCounts = {
    accession: first.accession,
    filed: first.filed,
    counts,
  };
  assert.equal(pickNextInstanceRead(document, nvdaReports, [unnamed], false), null);
  // With one, 2026-04-26 still needs its own 10-Q: the 10-Q for 2026-07-26 has its company count
  // and no Class A count there.
  const named: SecInstanceShareCounts = {
    ...unnamed,
    listedClassCounts: [{ end: '2026-07-26', value: 1 }],
  };
  assert.equal(
    pickNextInstanceRead(document, nvdaReports, [named], false)?.reportDate,
    '2026-04-26',
  );
});

test('no read for a multi-class issuer', () => {
  // Its share rows stay empty: the ratio tabs read TradingView's per-class figures.
  assert.equal(pickNextInstanceRead(readNvdaDocument([], true), nvdaReports, [], true), null);
});

// ---------------------------------------------------------------------------------------------
// One build's reads (`collectInstanceShareCounts`), as the worker and the app fixtures make them
// ---------------------------------------------------------------------------------------------

const NVDA_EXCERPTS: Readonly<Record<string, string>> = {
  '0001045810-26-000075': 'nvda-10q-instance-excerpt.xml',
  '0001045810-25-000230': 'nvda-10q-2025-10-26-instance-excerpt.xml',
};

/** A fetcher over the committed NVDA excerpts that records each 10-Q it is asked for. */
const createNvdaFetcher = (answer?: (report: SecQuarterlyReport) => string | null) => {
  const asked: string[] = [];
  const fetchInstance = async (report: SecQuarterlyReport): Promise<string | null> => {
    asked.push(report.reportDate);
    if (answer !== undefined) return answer(report);
    const file = NVDA_EXCERPTS[report.accession];
    if (file === undefined) throw new Error(`no excerpt for ${report.accession}`);
    return readFixtureText(file);
  };
  return { asked, fetchInstance };
};

test("a build reads NVDA's two 10-Qs, then has nothing left to read", async () => {
  const { asked, fetchInstance } = createNvdaFetcher();
  const { reads, failure } = await collectInstanceShareCounts(readNvdaDocument(), nvdaReports, [], {
    multiClassIssuer: false,
    fetchInstance,
  });
  assert.equal(failure, null);
  assert.deepEqual(asked, ['2026-07-26', '2025-10-26']);
  assert.deepEqual(
    reads.map((read) => [read.accession, read.filed, read.counts.length]),
    [
      ['0001045810-26-000075', '2026-08-26', 6],
      ['0001045810-25-000230', '2025-11-19', 6],
    ],
  );
  // A rebuild from the stored reads asks for nothing.
  const again = createNvdaFetcher();
  const rebuilt = await collectInstanceShareCounts(readNvdaDocument(reads), nvdaReports, reads, {
    multiClassIssuer: false,
    fetchInstance: again.fetchInstance,
  });
  assert.deepEqual(again.asked, []);
  assert.deepEqual(rebuilt.reads, reads);
});

test('a 404 is kept as an empty read and stops the build; the next build skips that 10-Q', async () => {
  const missing = createNvdaFetcher(() => null);
  const first = await collectInstanceShareCounts(readNvdaDocument(), nvdaReports, [], {
    multiClassIssuer: false,
    fetchInstance: missing.fetchInstance,
  });
  assert.equal(first.failure, null);
  assert.deepEqual(missing.asked, ['2026-07-26']);
  assert.deepEqual(first.reads, [
    { accession: '0001045810-26-000075', filed: '2026-08-26', counts: [] },
  ]);
  const next = createNvdaFetcher(() => null);
  await collectInstanceShareCounts(readNvdaDocument(first.reads), nvdaReports, first.reads, {
    multiClassIssuer: false,
    fetchInstance: next.fetchInstance,
  });
  assert.deepEqual(next.asked, ['2026-04-26']);
});

test("an instance without its own quarter's count stops the build after one request", async () => {
  // DE's and BWA's equity statements have no share column: their 10-Qs name other dates only.
  const otherDates = createNvdaFetcher(() =>
    instance([
      context('c-1', '2026-04-26', [[EQUITY_AXIS, COMMON]]),
      fact('us-gaap:CommonStockSharesOutstanding', 'c-1', '24221000000'),
    ]),
  );
  const { reads, failure } = await collectInstanceShareCounts(readNvdaDocument(), nvdaReports, [], {
    multiClassIssuer: false,
    fetchInstance: otherDates.fetchInstance,
  });
  assert.equal(failure, null);
  assert.deepEqual(otherDates.asked, ['2026-07-26']);
  assert.deepEqual(reads[0]?.counts, [{ end: '2026-04-26', value: 24_221_000_000 }]);
});

test('a failed request keeps the reads before it and leaves its 10-Q unread', async () => {
  const stored: SecInstanceShareCounts = {
    accession: '0001045810-24-000999',
    filed: '2024-01-01',
    counts: [],
  };
  const error = new Error('SEC did not answer within 20000 ms.');
  const flaky = createNvdaFetcher((report) => {
    if (report.reportDate === '2025-10-26') throw error;
    return readFixtureText('nvda-10q-instance-excerpt.xml');
  });
  const { reads, failure } = await collectInstanceShareCounts(
    readNvdaDocument([stored]),
    nvdaReports,
    [stored],
    { multiClassIssuer: false, fetchInstance: flaky.fetchInstance },
  );
  assert.deepEqual(flaky.asked, ['2026-07-26', '2025-10-26']);
  assert.deepEqual(failure, { accession: '0001045810-25-000230', error });
  assert.deepEqual(
    reads.map((read) => read.accession),
    ['0001045810-24-000999', '0001045810-26-000075'],
  );
});

test('a stop rethrows the failed request', async () => {
  const controller = new AbortController();
  const aborted = new Error('The operation was aborted.');
  const stopping = createNvdaFetcher(() => {
    controller.abort();
    throw aborted;
  });
  await assert.rejects(
    collectInstanceShareCounts(readNvdaDocument(), nvdaReports, [], {
      multiClassIssuer: false,
      fetchInstance: stopping.fetchInstance,
      signal: controller.signal,
    }),
    aborted,
  );
});

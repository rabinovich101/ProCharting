import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  BANK_ROW_DEFINITIONS,
  BANK_TEMPLATE_ANCHOR_ROW_IDS,
  isConceptSource,
  parseFormulaTerm,
  STATEMENT_ROW_DEFINITIONS,
  SUPPLEMENTARY_ROW_DEFINITIONS,
  type StatementRowDefinition,
} from '../../../packages/scanner-core/src/financials/concept-map.ts';
import {
  SEC_STATEMENTS_CONTENT_REVISION,
  type SecStatementsDocument,
  type SecSupplementaryRowId,
  type StatementRow,
} from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeCompanyFacts } from '../../../packages/scanner-core/src/financials/normalize-company-facts.ts';
import { readInstanceShareCounts } from '../src/sec-xbrl-instance.ts';
import {
  buildFiscalCalendar,
  classifyDuration,
  findFiscalYearNumber,
  locateFiscalQuarter,
  toDayNumber,
  toIsoDate,
} from '../../../packages/scanner-core/src/financials/period-derivation.ts';

// Fixtures are real `data.sec.gov/api/xbrl/companyfacts` bodies, trimmed to the concepts the map
// reads and to a date window (fetched 2026-10-09). Every number asserted below is in the filing
// named next to it.

interface CompanyFactsBody {
  cik: number;
  entityName: string;
  facts: Record<string, Record<string, { label: string; units: Record<string, RawFact[]> }>>;
}

interface RawFact {
  start?: string;
  end: string;
  val: number;
  accn: string;
  form: string;
  filed: string;
}

const loadFixture = (name: string): CompanyFactsBody =>
  JSON.parse(
    readFileSync(
      new URL(`./fixtures/financials/sec-company-facts-${name}.json`, import.meta.url),
      'utf8',
    ),
  ) as CompanyFactsBody;

const normalizeFixture = (name: string): SecStatementsDocument => {
  const body = loadFixture(name);
  const document = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(document, `${name} produced no document`);
  return document;
};

const findRow = (document: SecStatementsDocument, id: string): StatementRow => {
  const row = [
    ...document.statements.income,
    ...document.statements.balance,
    ...document.statements['cash-flow'],
  ].find((candidate) => candidate.id === id);
  assert.ok(row, `row ${id} is missing`);
  return row;
};

const readAnnual = (document: SecStatementsDocument, id: string, periodId: string) => {
  const index = document.periods.annual.findIndex((period) => period.id === periodId);
  assert.ok(index >= 0, `period ${periodId} is missing`);
  return findRow(document, id).annual[index];
};

const readQuarter = (document: SecStatementsDocument, id: string, periodId: string) => {
  const index = document.periods.quarterly.findIndex((period) => period.id === periodId);
  assert.ok(index >= 0, `period ${periodId} is missing`);
  const row = findRow(document, id);
  return { value: row.quarterly[index], derivation: row.quarterlyDerivation[index] };
};

const isAllNull = (row: StatementRow) =>
  row.annual.every((value) => value === null) && row.quarterly.every((value) => value === null);

// ---------------------------------------------------------------------------------------------
// The concept map
// ---------------------------------------------------------------------------------------------

const visibleIds = (statement: StatementRowDefinition['statement']) =>
  STATEMENT_ROW_DEFINITIONS.filter((row) => row.statement === statement && !row.hidden).map(
    (row) => row.id,
  );

test('the row set and order are TradingView statements', () => {
  assert.deepEqual(visibleIds('income'), [
    'total-revenue',
    'cost-of-goods-sold',
    'cost-of-goods-sold-depreciation-amortization',
    'other-cost-of-goods-sold',
    'gross-profit',
    'operating-expenses',
    'selling-general-administrative-expenses',
    'research-development',
    'other-operating-expenses',
    'operating-income',
    'non-operating-income',
    'interest-expense',
    'non-operating-income-excluding-interest',
    'pretax-equity-in-earnings',
    'pretax-income',
    'equity-in-earnings',
    'taxes',
    'non-controlling-interest',
    'after-tax-other-income',
    'net-income-before-discontinued-operations',
    'discontinued-operations',
    'net-income',
    'dilution-adjustment',
    'preferred-dividends',
    'diluted-net-income-available-to-common',
    'earnings-per-share-basic',
    'earnings-per-share-diluted',
    'average-basic-shares-outstanding',
    'diluted-shares-outstanding',
    'ebitda',
    'ebit',
    'total-operating-expenses',
  ]);
  assert.deepEqual(visibleIds('balance'), [
    'total-assets',
    'total-current-assets',
    'cash-and-short-term-investments',
    'total-receivables',
    'total-inventory',
    'other-current-assets',
    'total-non-current-assets',
    'net-property-plant-equipment',
    'goodwill',
    'intangible-assets',
    'long-term-investments',
    'other-non-current-assets',
    'total-liabilities',
    'total-current-liabilities',
    'accounts-payable',
    'short-term-debt',
    'other-current-liabilities',
    'total-non-current-liabilities',
    'long-term-debt',
    'other-non-current-liabilities',
    'total-equity',
    'common-equity',
    'minority-interest',
    'total-liabilities-and-equity',
    'total-debt',
    'net-debt',
  ]);
  assert.deepEqual(visibleIds('cash-flow'), [
    'cash-from-operating-activities',
    'cash-flow-net-income',
    'cash-flow-depreciation-amortization',
    'stock-based-compensation',
    'changes-in-working-capital',
    'other-operating-activities',
    'cash-from-investing-activities',
    'capital-expenditures',
    'purchase-sale-of-investments',
    'acquisitions',
    'other-investing-activities',
    'cash-from-financing-activities',
    'debt-issuance-retirement',
    'stock-issuance-retirement',
    'dividends-paid',
    'other-financing-activities',
    'free-cash-flow',
  ]);
});

test('the concept map is well formed: references resolve, no cycles, one unit per concept', () => {
  const byId = new Map(STATEMENT_ROW_DEFINITIONS.map((row) => [row.id, row]));
  assert.equal(byId.size, STATEMENT_ROW_DEFINITIONS.length, 'row ids are unique');
  const conceptUnits = new Map<string, string>();
  const dependencies = new Map<string, string[]>();
  for (const row of STATEMENT_ROW_DEFINITIONS) {
    assert.match(row.id, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${row.id} is kebab-case`);
    if (row.parentId !== null) {
      const parent = byId.get(row.parentId);
      assert.ok(parent && !parent.hidden, `${row.id}: parent ${row.parentId} is a visible row`);
      assert.equal(parent.statement, row.statement, `${row.id}: parent is on the same statement`);
      const order =
        STATEMENT_ROW_DEFINITIONS.indexOf(parent) < STATEMENT_ROW_DEFINITIONS.indexOf(row);
      assert.ok(order, `${row.id}: parent comes first`);
    }
    const references: string[] = [
      ...(row.requires ?? []),
      ...(row.excludes ?? []),
      ...(row.distinctFrom ?? []),
    ];
    for (const source of row.sources) {
      if (typeof source !== 'string' && 'formula' in source && source.sameFiling) {
        const required = source.formula.filter((term) => parseFormulaTerm(term).required);
        assert.ok(required.length > 0, `${row.id}: a same-filing formula has a required term`);
      }
      if (typeof source !== 'string' && 'formula' in source && source.whenRowEmpty) {
        references.push(source.whenRowEmpty);
      }
      if (typeof source !== 'string' && 'formula' in source && source.whenRowFilled) {
        references.push(source.whenRowFilled);
      }
      const concepts =
        typeof source === 'string'
          ? [source]
          : 'largest' in source
            ? [...source.largest]
            : source.formula.map((term) => parseFormulaTerm(term).source);
      for (const reference of concepts) {
        if (!isConceptSource(reference)) {
          references.push(reference);
          continue;
        }
        assert.match(reference, /^us-gaap:[A-Za-z0-9]+$/, `${row.id}: ${reference}`);
        const use = `${row.unit}/${row.statement === 'balance' ? 'instant' : 'flow'}`;
        assert.equal(conceptUnits.get(reference) ?? use, use, `${reference} has one unit`);
        conceptUnits.set(reference, use);
      }
    }
    for (const reference of references) assert.ok(byId.has(reference), `${row.id}: ${reference}`);
    dependencies.set(row.id, references);
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string, path: string[]) => {
    if (done.has(id)) return;
    assert.ok(!visiting.has(id), `cycle: ${[...path, id].join(' -> ')}`);
    visiting.add(id);
    for (const next of dependencies.get(id) ?? []) visit(next, [...path, id]);
    visiting.delete(id);
    done.add(id);
  };
  for (const id of byId.keys()) visit(id, []);
});

test('formula terms parse their sign, source and optional mark', () => {
  assert.deepEqual(parseFormulaTerm('-us-gaap:CostOfServices?'), {
    source: 'us-gaap:CostOfServices',
    factor: -1,
    required: false,
  });
  assert.deepEqual(parseFormulaTerm('+gross-profit'), {
    source: 'gross-profit',
    factor: 1,
    required: true,
  });
});


// ---------------------------------------------------------------------------------------------
// TradingView's banking template
// ---------------------------------------------------------------------------------------------

const bankRowById = new Map(BANK_ROW_DEFINITIONS.map((row) => [row.id, row]));

/** A bank row's label, two spaces per level under its parents. */
const outlineBankRows = (statement: StatementRowDefinition['statement']) =>
  BANK_ROW_DEFINITIONS.filter((row) => row.statement === statement).map((row) => {
    let depth = 0;
    for (let parentId = row.parentId; parentId !== null; depth += 1) {
      parentId = bankRowById.get(parentId)?.parentId ?? null;
    }
    return `${'  '.repeat(depth)}${row.label}`;
  });

test("the banking rows are TradingView's banking statements, labels, order and parents", () => {
  // `/financial/fundamentals_config_v2/` (fundViewMode banking, hidden fields left out) and NYSE:JPM's
  // in-chart Statements with every row expanded, 2026-11-01: 50, 81 and 43 rows.
  assert.deepEqual(outlineBankRows('income'), [
    'Net revenue',
    'Net interest income',
    '  Interest income',
    '    Interest Income - loans',
    '    Interest Income - interbank & repos',
    '    Interest Income - investment securities',
    '    Interest Income - deposits with banks',
    '    Other interest income',
    '  Interest expense',
    '    Interest expense - deposits',
    '    Interest expense - interbank funds',
    '    Other interest expense',
    'Non-interest income',
    '  Realized gains (losses) on securities',
    '  Trading account income',
    '  Foreign exchange income',
    '  Trust income',
    '  Fee & commission Income',
    '  Investment income',
    '  Other operating income',
    'Provision for credit losses',
    'Net revenue after provisions',
    'Non-interest expense',
    '  Labor & related expense',
    '  Equipment expense',
    '  Litigation & other operating provisions',
    '  Taxes other than income taxes',
    '  Depreciation and amortization',
    '  Other operating expenses',
    'Net operating profit',
    'Non-operating income (expense)',
    '  Miscellaneous non-operating expense',
    '  Equity in earnings of affiliates',
    'Unusual income/expense',
    'Pretax income',
    'Income tax expense',
    'Net income from continuing operations',
    'Discontinued operations',
    'Equity in earnings',
    'Non-controlling/minority interest',
    'After tax other income/expense',
    'Net income',
    'Total revenue',
    'Dilution adjustment',
    'Preferred dividends',
    'Diluted net income available to common stockholders',
    'Basic EPS',
    'Diluted EPS',
    'Average basic shares outstanding',
    'Diluted shares outstanding',
  ]);
  assert.deepEqual(outlineBankRows('balance'), [
    'Total assets',
    '  Total cash & due from banks',
    '  Investment securities and trading assets',
    '    Trading account securities',
    '    Interbank placements & reverse repos',
    '      Federal funds sold',
    '      Securities bought under resale agreements',
    '    Treasury securities',
    '    Federal agency securities',
    '    State & municipal securities',
    '    Mortgage backed securities',
    '    Other securities',
    '    Other investments',
    '  Net loans',
    '    Gross loans',
    '      Commercial & industrial loans',
    '      Consumer loans',
    '      Interbank loans',
    '      Real estate mortgage loans',
    '      Lease financing loans',
    '      Loans to foreign borrowers',
    '      Broker & financial institution loans',
    '      Unspecified/Other loans',
    '      Unearned income on loans',
    '    Allowance for credit losses',
    '  Investments in unconsolidated subsidiaries',
    '  Customer liability on acceptances',
    '  Real estate assets',
    '  Net property/plant/equipment',
    '  Interest receivables',
    '  Deferred tax assets',
    '  Other assets',
    '    Tangible other assets',
    '    Intangible assets',
    '      Net goodwill',
    '      Other intangible assets',
    '    Deferred charges',
    'Total liabilities',
    '  Total deposits',
    '    Demand deposits',
    '    Savings/time deposits',
    '    Foreign office deposits',
    '    Unspecified deposits',
    '  Total borrowings',
    '    Short-term borrowings',
    '      Current portion of LT debt and capital leases',
    '      Short term debt (excl. current portion of LT debt)',
    '        Notes payable',
    '        Other short term debt',
    '    Long term debt',
    '      Long term debt (excl. lease liabilities)',
    '      Lease liabilities',
    '  Other provisions and liabilities',
    '  Deferred tax liabilities',
    '  Deferred income (non-current)',
    '  Other liabilities (total)',
    'Total equity',
    "  Shareholders' equity",
    '    Common equity (total)',
    '      Common stock par / Carrying value',
    '      Additional paid-in capital / Capital surplus',
    '      Retained earnings',
    '      ESOP debt guarantee',
    '      Cumulative translation adjustment',
    '      Unrealized gain/Loss marketable securities',
    '      Revaluation reserves',
    '      Other appropriated reserves',
    '      Unappropriated (free) reserves',
    '      Treasury stock (common)',
    '    Preferred stock (carrying value)',
    '      Redeemable preferred stock',
    '      Non redeemable preferred stock',
    '  Minority interest',
    'Total liabilities & equity',
    'Common equity tier 1',
    'Tier 1 capital',
    'Tier 2 capital',
    'Risk weighted assets',
    'Nonperforming loans (NPLs)',
    'Loan losses (actual)',
    'Net loan losses',
  ]);
  assert.deepEqual(outlineBankRows('cash-flow'), [
    'Cash flow from operating activities',
    '  Operating CF before asset & liability changes',
    '  Net changes in operating assets and liabilities',
    'Cash flow from investing activities',
    '  Capital expenditures',
    '    Capital expenditures (fixed assets)',
    '    Capital expenditures (other assets)',
    '  Purchase/sale of investments (net)',
    '    Sale/maturity of investments',
    '    Purchase of investments',
    '  Change in loans',
    '    Increase in loans',
    '    Decrease in loans',
    '  Purchase/sale of business (net)',
    '    Sale of fixed assets & businesses',
    '    Purchase/acquisition of business',
    '  Federal home loan advances increase',
    '  Other investing cash flow items (total)',
    '    Investing activities (other sources)',
    '    Investing activities (other uses)',
    'Cash flow from financing activities',
    '  Change in deposits',
    '    Decrease in deposits',
    '    Increase in deposits',
    '  Issuance/retirement of stock (net)',
    '    Sale of common & preferred stock',
    '    Repurchase of common & preferred stock',
    '  Issuance/retirement of debt (net)',
    '    Issuance/retirement of long term debt',
    '      Issuance of long term debt',
    '      Reduction of long term debt',
    '    Issuance/retirement of short term debt',
    '    Issuance/retirement of other debt',
    '  Total cash dividends paid',
    '    Common dividends paid',
    '    Preferred dividends paid',
    '  Other financing activities (net)',
    '    Financing activities (other sources)',
    '    Financing activities (other uses)',
    'Exchange rate effect',
    'Miscellaneous funds',
    'Net change in cash',
    'Free cash flow',
  ]);
});

test('the banking rows are well formed: bank ids, parents, references, no cycles', () => {
  const industrialById = new Map(STATEMENT_ROW_DEFINITIONS.map((row) => [row.id, row]));
  assert.equal(bankRowById.size, BANK_ROW_DEFINITIONS.length, 'row ids are unique');
  const dependencies = new Map<string, string[]>();
  for (const row of BANK_ROW_DEFINITIONS) {
    assert.match(row.id, /^bank(-[a-z0-9]+)+$/, `${row.id} is a bank- id`);
    assert.ok(!industrialById.has(row.id), `${row.id} is not an industrial id`);
    assert.ok(!row.hidden && !row.requires && !row.excludes && !row.distinctFrom, row.id);
    if (row.parentId !== null) {
      const parent = bankRowById.get(row.parentId);
      assert.ok(parent, `${row.id}: parent ${row.parentId} is a bank row`);
      assert.equal(parent.statement, row.statement, `${row.id}: parent is on the same statement`);
      assert.ok(BANK_ROW_DEFINITIONS.indexOf(parent) < BANK_ROW_DEFINITIONS.indexOf(row), row.id);
    }
    const references: string[] = [];
    for (const source of row.sources) {
      const entries =
        typeof source === 'string'
          ? [source]
          : 'largest' in source
            ? [...source.largest]
            : [
                ...source.formula.map((term) => parseFormulaTerm(term).source),
                ...(source.whereRowZeroOrEmpty ? [source.whereRowZeroOrEmpty] : []),
              ];
      for (const entry of entries) {
        if (isConceptSource(entry)) {
          assert.match(entry, /^us-gaap:[A-Za-z0-9]+$/, `${row.id}: ${entry}`);
          assert.equal(row.unit, 'currency', `${row.id} reads concepts in currency only`);
        } else {
          assert.ok(bankRowById.has(entry) || industrialById.has(entry), `${row.id}: ${entry}`);
          if (bankRowById.has(entry)) references.push(entry);
        }
      }
    }
    dependencies.set(row.id, references);
  }
  const done = new Set<string>();
  const visit = (id: string, path: string[]) => {
    if (done.has(id)) return;
    assert.ok(!path.includes(id), `cycle: ${[...path, id].join(' -> ')}`);
    for (const next of dependencies.get(id) ?? []) visit(next, [...path, id]);
    done.add(id);
  };
  for (const id of bankRowById.keys()) visit(id, []);
  for (const id of BANK_TEMPLATE_ANCHOR_ROW_IDS) assert.ok(bankRowById.has(id), id);
});

const readBankAnnual = (document: SecStatementsDocument, id: string, periodId: string) => {
  const index = document.periods.annual.findIndex((period) => period.id === periodId);
  const row = Object.values(document.bankStatements ?? {})
    .flat()
    .find((candidate) => candidate.id === id);
  assert.ok(index >= 0 && row, `${id} ${periodId}`);
  return row.annual[index];
};

test("JPM: the banking template against TradingView's FY2024 column and the 10-K", () => {
  // The JPM fixture gained the banking rows' concepts in its own filing window (2024-02-16 to
  // 2026-08-06, from the companyfacts bodies fetched 2026-11-01 and, for the participating
  // securities, the redeemable preferred redemptions and the write-offs, 2026-11-06); TradingView's
  // figures, logged out, 2026-11-01 and 2026-11-06, are in the comments.
  const jpm = normalizeFixture('jpm');
  assert.ok(jpm.bankStatements);
  assert.deepEqual(
    (['income', 'balance', 'cash-flow'] as const).map((kind) => jpm.bankStatements?.[kind].length),
    [50, 81, 43],
  );
  const expected: [string, number][] = [
    // Equal to TradingView: 92.58 B, 193.93 B, 92.35 B, −101.35 B, −49.56 B, −19.15 B, −32.64 B,
    // −10.68 B, −51.36 B, −7.94 B, 75.08 B, 0.00, 1.26 B.
    ['bank-net-interest-income', 92_583_000_000],
    ['bank-interest-income', 193_933_000_000],
    ['bank-interest-income-loans', 92_353_000_000],
    ['bank-interest-expense', -101_350_000_000],
    ['bank-interest-expense-deposits', -49_559_000_000],
    ['bank-interest-expense-interbank', -19_149_000_000],
    ['bank-interest-expense-other', -32_642_000_000],
    ['bank-provision', -10_678_000_000],
    ['bank-labor-expense', -51_357_000_000],
    ['bank-depreciation-amortization', -7_938_000_000],
    ['bank-pretax-income', 75_081_000_000],
    ['bank-non-operating-income', 0],
    ['bank-preferred-dividends', 1_259_000_000],
    // FactSet moves 223 M of unusual items out of non-interest income and 967 M out of
    // non-interest expense: TradingView 84.75 B, 177.33 B, 166.66 B, −90.83 B, 75.82 B, 278.68 B.
    ['bank-non-interest-income', 84_973_000_000],
    ['bank-net-revenue', 177_556_000_000],
    ['bank-net-revenue-after-provisions', 166_878_000_000],
    ['bank-non-interest-expense', -91_797_000_000],
    ['bank-net-operating-profit', 75_081_000_000],
    ['bank-total-revenue', 278_906_000_000],
    // Trading gains, TradingView 24.79 B: principal transactions fail the concept test on C.
    ['bank-trading-account-income', 24_720_000_000],
    // The participating securities' 344 M come out as after-tax other, as on TradingView: −344 M
    // and 58.13 B.
    ['bank-after-tax-other-income', -344_000_000],
    ['bank-net-income', 58_127_000_000],
    // Balance sheet, 2024-12-31: TradingView 2.41 T, 592.50 B, 1.35 T, 467.62 B, 514.55 B,
    // −24.34 B, 324.71 B, 20.05 B, −134.02 B.
    ['bank-total-deposits', 2_406_032_000_000],
    ['bank-demand-deposits', 592_500_000_000],
    ['bank-savings-time-deposits', 1_345_914_000_000],
    ['bank-foreign-office-deposits', 467_618_000_000],
    ['bank-interbank-placements', 514_547_000_000],
    ['bank-loan-loss-allowance', -24_345_000_000],
    ['bank-common-equity', 324_708_000_000],
    ['bank-preferred-stock', 20_050_000_000],
    ['bank-treasury-stock', -134_018_000_000],
    // Loan write-offs, before and after recoveries: TradingView 10.52 B and 8.64 B.
    ['bank-loan-losses', 10_519_000_000],
    ['bank-net-loan-losses', 8_638_000_000],
    // Cash flow: TradingView 3.30 B, −2.15 B, −1.47 B, −12.87 B, −154.83 B.
    ['bank-change-in-deposits', 3_299_000_000],
    ['bank-other-investing-activities', -2_146_000_000],
    ['bank-other-financing-activities', -1_469_000_000],
    ['bank-exchange-rate-effect', -12_866_000_000],
    ['bank-net-change-in-cash', -154_834_000_000],
    // TradingView −26.18 B (2.50 B issued, 18.83 B common and 9.85 B preferred redeemed), the
    // financing remainder 102.58 B and Miscellaneous funds 0.00.
    ['bank-stock-issuance-retirement', -26_180_000_000],
    ['bank-debt-issuance-retirement', 102_580_000_000],
    ['bank-miscellaneous-funds', 0],
  ];
  for (const [id, value] of expected) assert.equal(readBankAnnual(jpm, id, 'FY2024'), value, id);
  assert.equal(readBankAnnual(jpm, 'bank-earnings-per-share-basic', 'FY2024'), 19.79);
  assert.equal(readBankAnnual(jpm, 'bank-earnings-per-share-diluted', 'FY2024'), 19.75);
  // No us-gaap concept carries TradingView's −740 M and CET1 274.79 B. JPM's and BAC's legal
  // expense is TradingView's Unusual income/expense, MS's is not (TradingView 0.00), so it is not
  // read. Free cash flow stays empty without a capex: TradingView's 79.41 B is its own operating
  // cash flow, which FactSet rearranges (filed −42.01 B). The concept test refuses the rest, each
  // another line on some sampled bank, though several were TradingView's JPM figure (deposits with
  // banks 22.30 B, realized gains −1.02 B, equipment −5.03 B, securities borrowed 219.55 B).
  for (const id of [
    'bank-unusual-income-expense',
    'bank-common-equity-tier-1',
    'bank-free-cash-flow',
    'bank-interest-income-interbank',
    'bank-interest-income-securities',
    'bank-interest-income-deposits',
    'bank-realized-gains',
    'bank-trust-income',
    'bank-fee-commission-income',
    'bank-other-operating-income',
    'bank-equipment-expense',
    'bank-cash-due-from-banks',
    'bank-securities-bought-under-resale',
    'bank-interest-receivables',
    'bank-deferred-tax-assets',
    'bank-unrealized-gain',
  ]) {
    assert.equal(readBankAnnual(jpm, id, 'FY2024'), null, id);
  }
  // TradingView's Quarterly tables leave the annual-only rows out: no quarter and no TTM.
  for (const id of ['bank-interbank-placements', 'bank-loan-losses']) {
    const row = Object.values(jpm.bankStatements)
      .flat()
      .find((candidate) => candidate.id === id);
    assert.ok(row && row.annual.some((value) => value !== null), id);
    assert.ok(row.quarterly.every((value) => value === null) && row.trailing === null, id);
  }
  // TradingView prints Change in deposits' quarters and no TTM (JPM and BAC, 2026-11-07).
  const changeInDeposits = jpm.bankStatements['cash-flow'].find(
    (row) => row.id === 'bank-change-in-deposits',
  );
  assert.ok(changeInDeposits?.quarterly.slice(-4).every((value) => value !== null));
  assert.equal(changeInDeposits?.trailing, null);
  // Rows that name an industrial row carry its figures and concepts.
  const bankPretax = jpm.bankStatements.income.find((row) => row.id === 'bank-pretax-income');
  assert.deepEqual(
    { ...bankPretax, id: 'pretax-income', label: 'Pretax income' },
    findRow(jpm, 'pretax-income'),
  );
});

test('a zero preferred par is no figure, and common equity then needs the preferred stock', () => {
  // PNC files its preferred par as 0.00 while TradingView's carrying value is 5.75 B (2024): the
  // zero is skipped, and Common equity stays empty in a period with preferred dividends.
  const body = loadFixture('jpm');
  const preferred =
    body.facts['us-gaap'].PreferredStockIncludingAdditionalPaidInCapitalNetOfDiscount;
  delete body.facts['us-gaap'].PreferredStockIncludingAdditionalPaidInCapitalNetOfDiscount;
  body.facts['us-gaap'].PreferredStockValue = {
    ...preferred,
    units: { USD: preferred.units.USD.map((fact) => ({ ...fact, val: 0 })) },
  };
  const parOnly = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(parOnly);
  assert.equal(readBankAnnual(parOnly, 'bank-preferred-stock', 'FY2024'), null);
  assert.equal(readBankAnnual(parOnly, 'bank-common-equity', 'FY2024'), null);
  // A period without preferred dividends is the shareholders' equity (AXP between its preferred
  // issues): FY2024's dividends deleted, FY2025's kept.
  const dividends = body.facts['us-gaap'].DividendsPreferredStock;
  dividends.units.USD = dividends.units.USD.filter((fact) => !fact.end.startsWith('2024'));
  const withoutFy2024 = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(withoutFy2024);
  assert.equal(readBankAnnual(withoutFy2024, 'bank-preferred-dividends', 'FY2024'), null);
  assert.equal(readBankAnnual(withoutFy2024, 'bank-common-equity', 'FY2024'), 344_758_000_000);
  assert.ok(readBankAnnual(withoutFy2024, 'bank-preferred-dividends', 'FY2025'));
  assert.equal(readBankAnnual(withoutFy2024, 'bank-common-equity', 'FY2025'), null);
});

test("the annual-only banking rows are TradingView's rows without a quarterly field", () => {
  // fundamentals_config_v2, banking: the rows with no `_fq` id (read 2026-10-26); JPM's Quarterly
  // tables on 2026-11-06 drew 49, 64 and 42 rows.
  assert.deepEqual(
    BANK_ROW_DEFINITIONS.filter((row) => row.annualOnly).map((row) => row.label),
    [
      'Foreign exchange income',
      'Trading account securities',
      'Interbank placements & reverse repos',
      'Federal funds sold',
      'Securities bought under resale agreements',
      'Treasury securities',
      'Federal agency securities',
      'State & municipal securities',
      'Mortgage backed securities',
      'Other securities',
      'Other investments',
      'Lease financing loans',
      'Notes payable',
      'Other short term debt',
      'ESOP debt guarantee',
      'Revaluation reserves',
      'Loan losses (actual)',
      'Net loan losses',
      'Federal home loan advances increase',
    ],
  );
  assert.deepEqual(
    (['income', 'balance', 'cash-flow'] as const).map(
      (kind) =>
        BANK_ROW_DEFINITIONS.filter((row) => row.statement === kind && !row.annualOnly).length,
    ),
    [49, 64, 42],
  );
  assert.deepEqual(
    BANK_ROW_DEFINITIONS.filter((row) => row.noTrailing).map((row) => row.label),
    ['Change in loans', 'Change in deposits'],
  );
  assert.ok(
    STATEMENT_ROW_DEFINITIONS.every((row) => !row.annualOnly && !row.noTrailing && !row.measure),
  );
});

test('the banking rows are written only for a filer with deposits and net and non-interest income', () => {
  const fixtures = [
    'aaoi',
    'aaoi-2014-2026',
    'aapl',
    'aapl-2020-2026',
    'aei',
    'bf-2026',
    'brk',
    'ge',
    'googl',
    'jpm-2012',
    'ko',
    'len-2026',
    'meta-2025',
    'mnst',
    'msft',
    'nvda',
    'wmt-2020-2025',
    'xncr',
  ];
  for (const name of fixtures) {
    assert.equal(normalizeFixture(name).bankStatements, undefined, name);
  }
  // Net interest income falls back to interest income plus interest expense.
  for (const concepts of [
    ['Deposits'],
    ['NoninterestIncome'],
    ['InterestIncomeExpenseNet', 'InterestIncomeOperating'],
  ]) {
    const body = loadFixture('jpm');
    for (const concept of concepts) delete body.facts['us-gaap'][concept];
    const document = normalizeCompanyFacts(body, { cik: String(body.cik) });
    assert.equal(document?.bankStatements, undefined, `JPM without ${concepts.join(', ')}`);
  }
});

test('the banking rows never move the statements, the periods or the supplementary rows', () => {
  const jpm = normalizeFixture('jpm');
  const body = loadFixture('jpm');
  const industrialConcepts = new Set(
    STATEMENT_ROW_DEFINITIONS.flatMap((row) =>
      row.sources.flatMap((source) =>
        typeof source === 'string'
          ? [source]
          : 'largest' in source
            ? [...source.largest]
            : source.formula.map((term) => parseFormulaTerm(term).source),
      ),
    ),
  );
  for (const row of BANK_ROW_DEFINITIONS) {
    for (const source of row.sources) {
      if (typeof source !== 'string' || industrialConcepts.has(source)) continue;
      delete body.facts['us-gaap'][source.slice('us-gaap:'.length)];
    }
  }
  const without = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(without);
  assert.deepEqual(without.periods, jpm.periods);
  assert.deepEqual(without.statements, jpm.statements);
  assert.deepEqual(without.supplementaryRows, jpm.supplementaryRows);
  assert.deepEqual(without.sharesOutstanding, jpm.sharesOutstanding);
});

test("a multi-class bank's per-share and share rows are empty, as its industrial ones", () => {
  const body = loadFixture('jpm');
  const document = normalizeCompanyFacts(body, { cik: String(body.cik), multiClassIssuer: true });
  assert.ok(document?.bankStatements);
  for (const row of document.bankStatements.income) {
    const definition = bankRowById.get(row.id);
    if (definition?.unit === 'currency') continue;
    assert.ok(isAllNull(row), `${row.id} is empty`);
  }
  assert.equal(readBankAnnual(document, 'bank-net-income', 'FY2024'), 58_127_000_000);
});

// ---------------------------------------------------------------------------------------------
// Fiscal calendars
// ---------------------------------------------------------------------------------------------

test('a fiscal year is named after the calendar year it ends in, early-January ends excepted', () => {
  // Snap-on's 52/53-week years (companyfacts CIK 91440): fiscal 2021 ended 2022-01-01 and the
  // 53-week fiscal 2025 ended 2026-01-03.
  assert.equal(findFiscalYearNumber(toDayNumber('2022-01-01')), 2021);
  assert.equal(findFiscalYearNumber(toDayNumber('2026-01-03')), 2025);
  // Walmart's year ending 2026-01-31 is its fiscal 2026; Apple's ending 2025-09-27 its 2025.
  assert.equal(findFiscalYearNumber(toDayNumber('2026-01-31')), 2026);
  assert.equal(findFiscalYearNumber(toDayNumber('2025-09-27')), 2025);
});

test('durations admit 14-week quarters and 53-week years', () => {
  // AAPL fiscal 2023: Q1 ran 2022-09-25..2022-12-31 (14 weeks), the year to 2023-09-30 (53 weeks).
  assert.equal(classifyDuration(toDayNumber('2022-09-25'), toDayNumber('2022-12-31')), 'quarter');
  assert.equal(classifyDuration(toDayNumber('2022-09-25'), toDayNumber('2023-09-30')), 'year');
  assert.equal(classifyDuration(toDayNumber('2025-01-01'), toDayNumber('2025-06-30')), 'half-year');
  assert.equal(
    classifyDuration(toDayNumber('2025-01-01'), toDayNumber('2025-09-30')),
    'nine-months',
  );
  assert.equal(classifyDuration(toDayNumber('2025-01-01'), toDayNumber('2025-02-28')), null);
});

test('the calendar fills missing years and locates quarters after the latest 10-K', () => {
  const calendar = buildFiscalCalendar(
    [toDayNumber('2019-12-31'), toDayNumber('2022-12-31')],
    [],
    toDayNumber('2019-03-31'),
    toDayNumber('2023-06-30'),
  );
  assert.ok(calendar);
  const ends = calendar.yearEnds.map((day) => toIsoDate(day));
  for (const end of ['2018-12-31', '2019-12-31', '2020-12-31', '2021-12-31', '2022-12-31']) {
    assert.ok(ends.includes(end), `${end} in ${ends.join(', ')}`);
  }
  assert.ok(ends.includes('2023-12-31'), 'projected past the last reported year');
  const quarter = locateFiscalQuarter(calendar, toDayNumber('2023-06-30'));
  assert.deepEqual(quarter && { end: toIsoDate(quarter.yearEnd), q: quarter.quarter }, {
    end: '2023-12-31',
    q: 2,
  });
  assert.equal(locateFiscalQuarter(calendar, toDayNumber('2023-05-15')), null);
});

// ---------------------------------------------------------------------------------------------
// AAOI: no tagged fourth quarter, a revenue tag switch, a proxy repeating the 10-K
// ---------------------------------------------------------------------------------------------

test('AAOI FY2025 matches its 10-K', () => {
  const document = normalizeFixture('aaoi');
  assert.equal(document.cik, '0001158114');
  assert.equal(document.entityName, 'APPLIED OPTOELECTRONICS, INC.');
  assert.equal(document.currency, 'USD');
  assert.equal(readAnnual(document, 'total-revenue', 'FY2025'), 455_715_000);
  assert.equal(readAnnual(document, 'cost-of-goods-sold', 'FY2025'), -318_802_000);
  assert.equal(readAnnual(document, 'gross-profit', 'FY2025'), 136_913_000);
  assert.equal(readAnnual(document, 'operating-income', 'FY2025'), -54_602_000);
  assert.equal(readAnnual(document, 'pretax-income', 'FY2025'), -46_704_000);
  // A tax benefit raises income, so it is positive (TradingView shows +8.48M).
  assert.equal(readAnnual(document, 'taxes', 'FY2025'), 8_476_000);
  assert.equal(readAnnual(document, 'net-income', 'FY2025'), -38_228_000);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2025'), -0.64);
  // EBITDA = operating income + cash-flow D&A (27,696,000); TradingView: −26.91M.
  assert.equal(readAnnual(document, 'ebitda', 'FY2025'), -26_906_000);
  assert.equal(readAnnual(document, 'total-operating-expenses', 'FY2025'), -510_317_000);
  assert.equal(readAnnual(document, 'total-assets', 'FY2025'), 1_168_423_000);
  assert.equal(readAnnual(document, 'cash-from-operating-activities', 'FY2025'), -174_428_000);
  assert.equal(readAnnual(document, 'capital-expenditures', 'FY2025'), -179_148_000);
  assert.equal(readAnnual(document, 'free-cash-flow', 'FY2025'), -353_576_000);
  const fiscal2025 = document.periods.annual.find((period) => period.id === 'FY2025');
  assert.deepEqual(fiscal2025, {
    id: 'FY2025',
    fiscalYear: 2025,
    fiscalPeriod: 'FY',
    start: '2025-01-01',
    end: '2025-12-31',
    form: '10-K',
    accession: '0001437749-26-005875',
    filed: '2026-02-26',
  });
});

test('AAOI: a DEF 14A fact for the same period is not read', () => {
  const body = loadFixture('aaoi');
  const proxyFacts = body.facts['us-gaap'].NetIncomeLoss.units.USD.filter(
    (fact) => fact.form === 'DEF 14A',
  );
  // The proxy filed 2026-04-24 repeats CY2025 net income; filed after the 10-K, it would win.
  assert.deepEqual(
    proxyFacts.map((fact) => [fact.end, fact.val, fact.filed]),
    [
      ['2024-12-31', -186_733_000, '2026-04-24'],
      ['2025-12-31', -38_228_000, '2026-04-24'],
    ],
  );
  proxyFacts.forEach((fact) => {
    fact.val = 1;
  });
  const document = normalizeCompanyFacts(body, { cik: '1158114' });
  assert.ok(document);
  assert.equal(readAnnual(document, 'net-income', 'FY2025'), -38_228_000);
  assert.equal(readAnnual(document, 'net-income', 'FY2024'), -186_733_000);
});

test('AAOI Q4 2025 is the 10-K year less the nine-month 10-Q', () => {
  const document = normalizeFixture('aaoi');
  // 455,715,000 − 321,441,000 (9M to 2025-09-30); TradingView shows Q4 '25 revenue 134.27M.
  assert.deepEqual(readQuarter(document, 'total-revenue', '2025-Q4'), {
    value: 134_274_000,
    derivation: 'fy-minus-nine-months',
  });
  assert.deepEqual(readQuarter(document, 'net-income', '2025-Q4'), {
    value: -2_022_000,
    derivation: 'fy-minus-nine-months',
  });
  // The cash-flow statement reads the same net income, labelled as a year-to-date difference.
  assert.deepEqual(readQuarter(document, 'cash-flow-net-income', '2025-Q4'), {
    value: -2_022_000,
    derivation: 'ytd-difference',
  });
  assert.deepEqual(readQuarter(document, 'cash-from-operating-activities', '2025-Q4'), {
    value: -29_577_000,
    derivation: 'ytd-difference',
  });
  // EPS is never derived by subtraction.
  assert.deepEqual(readQuarter(document, 'earnings-per-share-diluted', '2025-Q4'), {
    value: null,
    derivation: null,
  });
  assert.deepEqual(readQuarter(document, 'earnings-per-share-diluted', '2026-Q2'), {
    value: -0.28,
    derivation: 'reported',
  });
  const fourthQuarter = document.periods.quarterly.find((period) => period.id === '2025-Q4');
  assert.deepEqual(fourthQuarter, {
    id: '2025-Q4',
    fiscalYear: 2025,
    fiscalPeriod: 'Q4',
    start: '2025-10-01',
    end: '2025-12-31',
    form: '10-K',
    accession: '0001437749-26-005875',
    filed: '2026-02-26',
  });
});

test('AAOI: cash-flow quarters come from year-to-date differences, across a tag switch', () => {
  const document = normalizeFixture('aaoi');
  // 10-Q to 2026-06-30: six-month CFO −73,781,000, Q1 −85,353,000.
  assert.deepEqual(readQuarter(document, 'cash-from-operating-activities', '2026-Q2'), {
    value: 11_572_000,
    derivation: 'ytd-difference',
  });
  // Q1 capex is `PaymentsToAcquirePropertyPlantAndEquipment` (58,225,000); the six-month figure
  // moved to `PaymentsToAcquireOtherPropertyPlantAndEquipment` (335,132,000).
  assert.deepEqual(readQuarter(document, 'capital-expenditures', '2026-Q2'), {
    value: -276_907_000,
    derivation: 'ytd-difference',
  });
});

test('AAOI trailing twelve months: flows sum four quarters, balances take the latest', () => {
  const document = normalizeFixture('aaoi');
  // TradingView's TTM revenue: 595.97M.
  assert.equal(findRow(document, 'total-revenue').trailing, 595_970_000);
  assert.equal(findRow(document, 'net-income').trailing, -57_020_000);
  assert.equal(findRow(document, 'total-assets').trailing, 2_301_192_000);
  assert.equal(findRow(document, 'earnings-per-share-diluted').trailing, null);
  assert.equal(findRow(document, 'diluted-shares-outstanding').trailing, null);
});

test('AAOI cover-page shares: one value per cover date', () => {
  const document = normalizeFixture('aaoi');
  assert.deepEqual(document.sharesOutstanding.slice(-2), [
    { end: '2026-05-05', value: 80_242_767 },
    { end: '2026-08-03', value: 84_569_237 },
  ]);
});

test('AAOI 2016-2019: revenue survives the SalesRevenueNet to ASC 606 tag switch', () => {
  const document = normalizeFixture('aaoi-2016-2019');
  assert.deepEqual(
    document.periods.annual.map((period, index) => [
      period.id,
      findRow(document, 'total-revenue').annual[index],
    ]),
    [
      ['FY2016', 260_713_000],
      ['FY2017', 382_329_000],
      ['FY2018', 267_465_000],
      ['FY2019', 190_872_000],
    ],
  );
  const concepts = findRow(document, 'total-revenue').concepts;
  assert.ok(concepts.includes('us-gaap:SalesRevenueNet'));
  assert.ok(concepts.includes('us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax'));
  assert.equal(document.periods.quarterly.length, 16);
});

// ---------------------------------------------------------------------------------------------
// AAPL, MSFT: other calendars
// ---------------------------------------------------------------------------------------------

test('AAPL: a late-September 52/53-week calendar', () => {
  const document = normalizeFixture('aapl');
  assert.equal(readAnnual(document, 'total-revenue', 'FY2025'), 416_161_000_000);
  assert.equal(readAnnual(document, 'net-income', 'FY2025'), 112_010_000_000);
  const fiscal2023 = document.periods.annual.find((period) => period.id === 'FY2023');
  assert.deepEqual([fiscal2023?.start, fiscal2023?.end], ['2022-09-25', '2023-09-30']);
  const first2023 = document.periods.quarterly.find((period) => period.id === '2023-Q1');
  assert.deepEqual([first2023?.start, first2023?.end], ['2022-09-25', '2022-12-31']);
  assert.deepEqual(readQuarter(document, 'total-revenue', '2023-Q1'), {
    value: 117_154_000_000,
    derivation: 'reported',
  });
  const latest = document.periods.quarterly.at(-1);
  assert.deepEqual(
    [latest?.id, latest?.fiscalYear, latest?.fiscalPeriod, latest?.end],
    ['2026-Q3', 2026, 'Q3', '2026-06-27'],
  );
  assert.deepEqual(readQuarter(document, 'total-revenue', '2025-Q4'), {
    value: 102_466_000_000,
    derivation: 'fy-minus-nine-months',
  });
});

test('AAPL debt counts lease liabilities, as TradingView does', () => {
  const document = normalizeFixture('aapl');
  // Commercial paper 7,979M + current term debt 12,350M + leases 1,579M + 538M.
  assert.equal(readAnnual(document, 'short-term-debt', 'FY2025'), 22_446_000_000);
  // Term debt 78,328M + leases 10,911M + 692M.
  assert.equal(readAnnual(document, 'long-term-debt', 'FY2025'), 89_931_000_000);
  assert.equal(readAnnual(document, 'total-debt', 'FY2025'), 112_377_000_000);
  // Cash 35,934M + current marketable securities 18,763M.
  assert.equal(readAnnual(document, 'cash-and-short-term-investments', 'FY2025'), 54_697_000_000);
  assert.equal(readAnnual(document, 'net-debt', 'FY2025'), 57_680_000_000);
});

test('MSFT: a June year end, lease splits taken from the total', () => {
  const document = normalizeFixture('msft');
  const fiscal2026 = document.periods.annual.at(-1);
  assert.deepEqual(
    [fiscal2026?.id, fiscal2026?.start, fiscal2026?.end],
    ['FY2026', '2025-07-01', '2026-06-30'],
  );
  assert.equal(readAnnual(document, 'total-revenue', 'FY2026'), 331_839_000_000);
  assert.equal(readAnnual(document, 'net-income', 'FY2026'), 133_749_000_000);
  const third = document.periods.quarterly.find((period) => period.id === '2026-Q3');
  assert.deepEqual([third?.start, third?.end, third?.form], ['2026-01-01', '2026-03-31', '10-Q']);
  // MSFT tags the operating lease total and its non-current part only; TradingView: 128,813M.
  assert.equal(readAnnual(document, 'total-debt', 'FY2026'), 128_813_000_000);
  assert.equal(readAnnual(document, 'free-cash-flow', 'FY2026'), 66_987_000_000);
});

// ---------------------------------------------------------------------------------------------
// Banks, custom namespaces, amendments, splits, 20-F filers
// ---------------------------------------------------------------------------------------------

test('JPM: a bank has no cost of goods sold or gross profit', () => {
  const document = normalizeFixture('jpm');
  assert.ok(isAllNull(findRow(document, 'cost-of-goods-sold')));
  assert.ok(isAllNull(findRow(document, 'gross-profit')));
  // Total net revenue, as JPM reports it (TradingView's 279B is gross of interest expense).
  assert.equal(readAnnual(document, 'total-revenue', 'FY2025'), 182_447_000_000);
  assert.equal(readAnnual(document, 'net-income', 'FY2025'), 57_048_000_000);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2025'), 20.02);
});

test('JPM 2012: the 10-Q/A restatement replaces the original first quarter', () => {
  const body = loadFixture('jpm-2012');
  const original = body.facts['us-gaap'].NetIncomeLoss.units.USD.filter(
    (fact) => fact.start === '2012-01-01' && fact.end === '2012-03-31',
  );
  assert.deepEqual(
    original.map((fact) => [fact.val, fact.form]),
    [
      [5_383_000_000, '10-Q'],
      [4_924_000_000, '10-Q/A'],
    ],
  );
  const document = normalizeFixture('jpm-2012');
  assert.deepEqual(readQuarter(document, 'net-income', '2012-Q1'), {
    value: 4_924_000_000,
    derivation: 'reported',
  });
  assert.deepEqual(readQuarter(document, 'total-revenue', '2012-Q1'), {
    value: 26_052_000_000,
    derivation: 'reported',
  });
  const quarter = document.periods.quarterly.find((period) => period.id === '2012-Q1');
  assert.deepEqual(
    [quarter?.form, quarter?.accession, quarter?.filed],
    ['10-Q/A', '0000019617-12-000262', '2012-08-09'],
  );
});

test('BRK: EPS in a custom namespace leaves the per-share rows empty', () => {
  const document = normalizeFixture('brk');
  assert.ok(isAllNull(findRow(document, 'earnings-per-share-basic')));
  assert.ok(isAllNull(findRow(document, 'earnings-per-share-diluted')));
  assert.ok(isAllNull(findRow(document, 'cost-of-goods-sold')));
  // `Revenues`, not the contract-revenue subtotal (247,244M).
  assert.equal(readAnnual(document, 'total-revenue', 'FY2025'), 371_444_000_000);
  assert.equal(readAnnual(document, 'net-income', 'FY2025'), 66_968_000_000);
  assert.equal(readAnnual(document, 'total-assets', 'FY2025'), 1_222_176_000_000);
});

test('WMT: figures from before the 2024 3-for-1 split are put on the current basis', () => {
  const body = loadFixture('wmt-2020-2025');
  const reported = body.facts['us-gaap'].EarningsPerShareDiluted.units['USD/shares'].filter(
    (fact) => fact.start === '2020-02-01' && fact.end === '2021-01-31',
  );
  // Every filing that carries FY2021 predates the split.
  assert.deepEqual([...new Set(reported.map((fact) => fact.val))], [4.75]);
  const document = normalizeFixture('wmt-2020-2025');
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2021'), 1.5833);
  assert.equal(readAnnual(document, 'diluted-shares-outstanding', 'FY2021'), 8_541_000_000);
  // FY2022 is the FY2023 10-K's 4.87 on the current basis (TradingView: 1.6248). The FY2024 10-K
  // restated it to 1.62, but it is two 10-Ks on.
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2022'), 1.6233);
  // Cover dates before the split: 2,691,563,850 shares on 2023-08-30.
  assert.deepEqual(
    document.sharesOutstanding.find((entry) => entry.end === '2023-08-30'),
    { end: '2023-08-30', value: 8_074_691_550 },
  );
});

test('a share count restated in one period only is a correction, not a split', () => {
  // Constructed from AAOI: a later filing doubles FY2024's basic and diluted counts. A split would
  // restate every period it repeats; one period alone must leave older EPS as filed.
  const body = loadFixture('aaoi');
  const concepts = [
    'WeightedAverageNumberOfSharesOutstandingBasic',
    'WeightedAverageNumberOfDilutedSharesOutstanding',
  ];
  for (const concept of concepts) {
    const facts = body.facts['us-gaap'][concept].units.shares;
    const fiscal2024 = facts.find(
      (fact) => fact.start === '2024-01-01' && fact.end === '2024-12-31',
    );
    assert.ok(fiscal2024, `${concept} has FY2024`);
    facts.push({
      ...fiscal2024,
      val: fiscal2024.val * 2,
      accn: '0001437749-26-015620',
      form: '10-Q',
      filed: '2026-05-07',
    });
  }
  const document = normalizeCompanyFacts(body, { cik: '1158114' });
  assert.ok(document);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2025'), -0.64);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2024'), -4.5);
});

/** AAOI's 10-Ks that carry FY2023: the first two are inside its cutoff, the third is not. */
const AAOI_10K_2023 = '0001437749-24-005367';
const AAOI_10K_2024 = '0001437749-25-005575';
const AAOI_10K_2025 = '0001437749-26-005875';

const normalizeAaoiFiscal2023 = (
  edits: readonly { concept: string; accession: string; value: number }[],
): SecStatementsDocument => {
  const body = loadFixture('aaoi-2014-2026');
  for (const { concept, accession, value } of edits) {
    const units = body.facts['us-gaap'][concept].units;
    const fact = (units.shares ?? units['USD/shares']).find(
      (candidate) =>
        candidate.start === '2023-01-01' &&
        candidate.end === '2023-12-31' &&
        candidate.accn === accession,
    );
    assert.ok(fact, `${concept} FY2023 in ${accession}`);
    fact.val = value;
  }
  const document = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(document);
  return document;
};

test('a later filing that restates per-share figures by a split ratio gives their basis', () => {
  // GOOGL tags no company-wide weighted count, so the split ledger never sees its 2022 20-for-1
  // split. Inside the cutoff, FY2020 is the FY2021 10-K's 58.61; the FY2022 10-K restates it to
  // 2.93, and TradingView prints 2.9307.
  const googl = normalizeFixture('googl');
  assert.equal(readAnnual(googl, 'earnings-per-share-diluted', 'FY2020'), 2.93);
  assert.equal(readAnnual(googl, 'earnings-per-share-basic', 'FY2020'), 2.96);
  // FCX's shape: one later 10-K shows the split for one period only, too little for the ledger.
  // FCX's 2008 diluted EPS went from -29.72 to -14.86, and its count from 382M to 763M, which is
  // not an exact 2 because the counts are rounded to millions. The counts follow the EPS.
  const document = normalizeAaoiFiscal2023([
    { concept: 'EarningsPerShareDiluted', accession: AAOI_10K_2025, value: -3.5 },
    { concept: 'EarningsPerShareBasic', accession: AAOI_10K_2025, value: -3.5 },
    {
      concept: 'WeightedAverageNumberOfDilutedSharesOutstanding',
      accession: AAOI_10K_2025,
      value: 15_972_000,
    },
    {
      concept: 'WeightedAverageNumberOfSharesOutstandingBasic',
      accession: AAOI_10K_2025,
      value: 15_972_000,
    },
  ]);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2023'), -3.5);
  assert.equal(readAnnual(document, 'earnings-per-share-basic', 'FY2023'), -3.5);
  assert.equal(readAnnual(document, 'diluted-shares-outstanding', 'FY2023'), 15_972_000);
  assert.equal(readAnnual(document, 'average-basic-shares-outstanding', 'FY2023'), 15_972_000);
  // The ledger found no split, so a year the later filing does not restate stays as filed.
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2022'), -2.38);
  // A restatement by no split ratio stays held back: WMT's FY2022 is 1.6233, not the FY2024
  // 10-K's 1.62 (the ledger's 3-for-1 split already gives the basis).
  const wmt = normalizeFixture('wmt-2020-2025');
  assert.equal(readAnnual(wmt, 'earnings-per-share-diluted', 'FY2022'), 1.6233);
});

test('a figure 1000 times off its own filing never wins over another filing of the period', () => {
  // BALL's FY2010 10-K tagged 2009's diluted count in thousands (189,978 for 189,978,000): its
  // net income over EPS (387.9M / 2.04) says the count is 1000 times larger.
  const count = normalizeAaoiFiscal2023([
    {
      concept: 'WeightedAverageNumberOfDilutedSharesOutstanding',
      accession: AAOI_10K_2024,
      value: 31_944,
    },
  ]);
  assert.equal(readAnnual(count, 'diluted-shares-outstanding', 'FY2023'), 31_944_259);
  // ACFN's FY2011 10-K tagged 2010's diluted EPS as -1,680 beside -25,088,000 of net income and
  // 14,910,000 shares; its FY2012 10-K has -1.68.
  const perShare = normalizeAaoiFiscal2023([
    { concept: 'EarningsPerShareDiluted', accession: AAOI_10K_2024, value: -1750 },
  ]);
  assert.equal(readAnnual(perShare, 'earnings-per-share-diluted', 'FY2023'), -1.75);
  // WRB's FY2023 and FY2024 10-Ks both tagged 2023's count in thousands. With no figure left
  // inside the cutoff, the FY2025 10-K's count in shares is read.
  const thousands = [AAOI_10K_2023, AAOI_10K_2024].map((accession) => ({
    concept: 'WeightedAverageNumberOfSharesOutstandingBasic',
    accession,
    value: 31_944,
  }));
  const everyHeldFiling = normalizeAaoiFiscal2023(thousands);
  assert.equal(
    readAnnual(everyHeldFiling, 'average-basic-shares-outstanding', 'FY2023'),
    31_944_259,
  );
  // With no other filing's figure on the right scale, the figure stays as tagged.
  const everyFiling = normalizeAaoiFiscal2023([
    ...thousands,
    {
      concept: 'WeightedAverageNumberOfSharesOutstandingBasic',
      accession: AAOI_10K_2025,
      value: 31_944,
    },
  ]);
  assert.equal(readAnnual(everyFiling, 'average-basic-shares-outstanding', 'FY2023'), 31_944);
});

test('a per-share figure with the wrong sign loses to a filing that corrects it', () => {
  // PSA's FY2009 10-K tagged 2008's diluted EPS as -0.04 beside 935.2M of net income; its FY2010
  // 10-K has 4.18 on the same net income (TradingView 4.19).
  const corrected = normalizeAaoiFiscal2023([
    { concept: 'EarningsPerShareDiluted', accession: AAOI_10K_2024, value: 1.75 },
  ]);
  assert.equal(readAnnual(corrected, 'earnings-per-share-diluted', 'FY2023'), -1.75);
  // A filing with another net income restated the period and corrects nothing. A diluted figure
  // can differ in sign from net income by its own adjustments: DLPN's 2022 Q2 is -0.01 on 178,687
  // of net income (TradingView -0.0115).
  const body = loadFixture('aaoi-2014-2026');
  for (const fact of body.facts['us-gaap'].NetIncomeLoss.units.USD) {
    const restated = fact.accn === AAOI_10K_2023 || fact.accn === AAOI_10K_2025;
    if (fact.start === '2023-01-01' && fact.end === '2023-12-31' && restated) {
      fact.val = -60_000_000;
    }
  }
  const held = body.facts['us-gaap'].EarningsPerShareDiluted.units['USD/shares'].find(
    (fact) =>
      fact.start === '2023-01-01' && fact.end === '2023-12-31' && fact.accn === AAOI_10K_2024,
  );
  assert.ok(held);
  held.val = 1.75;
  const restated = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(restated);
  assert.equal(readAnnual(restated, 'earnings-per-share-diluted', 'FY2023'), 1.75);
});

test('HEI: a split takes effect with the first filing on its basis', () => {
  // HEI's two 5-for-4 splits of 2018 first showed together: its 10-Q of 2018-03-01 restated the
  // quarter to 2017-01-31 from 69.1M to 108.0M shares (×1.5625). The second split restated a period
  // by its own factor only in 2019, so it was dated 2019-05-30, and the 10-Q of 2018-08-31 and the
  // FY2018 10-K, which already show it, were divided by 1.25 once more. (Trimmed body, fetched
  // 2026-10-27.)
  const document = normalizeFixture('hei-2016-2019');
  // TradingView: 1.1731 and 1.3696. FY2016 is the FY2017 10-K's 1.83 over both 2018 splits; FY2017
  // is the FY2018 10-K's 1.37 as filed.
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2016'), 1.1712);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2017'), 1.37);
  assert.equal(readAnnual(document, 'diluted-shares-outstanding', 'FY2017'), 135_588_000);
  assert.deepEqual(
    ['2017-Q1', '2017-Q2', '2017-Q3', '2017-Q4'].map(
      (id) => readQuarter(document, 'earnings-per-share-diluted', id).value,
    ),
    [0.3, 0.34, 0.34, 0.39],
  );
  // In AAPL's trimmed body the first count restated by its 4-for-1 split of 2020 is the quarter to
  // 2019-12-28, in the 10-Q of 2021-01-28. The FY2020 10-K's per-share figures, which the 10-Qs of
  // 2021 repeat unchanged, date the split at that 10-K: its fourth quarter is 0.73 (TradingView
  // 0.73), not 0.73 / 4.
  const aapl = normalizeFixture('aapl-2020-2026');
  assert.equal(readQuarter(aapl, 'earnings-per-share-diluted', '2020-Q4').value, 0.73);
});

interface SyntheticSplit {
  effective: string;
  factor: number;
}

/** A 10-K/A restating `years` as the amended 10-K, filed `basisFiled`, stated them. */
interface SyntheticAmendment {
  filed: string;
  basisFiled: string;
  years: readonly number[];
}

const SYNTHETIC_CONCEPTS = [
  ['NetIncomeLoss', 'USD'],
  ['Revenues', 'USD'],
  ['WeightedAverageNumberOfSharesOutstandingBasic', 'shares'],
  ['WeightedAverageNumberOfDilutedSharesOutstanding', 'shares'],
  ['EarningsPerShareBasic', 'USD/shares'],
  ['EarningsPerShareDiluted', 'USD/shares'],
] as const;

/**
 * A synthetic filer with December years from 2014 to 2024. Each 10-Q, 40 days after its quarter,
 * states the quarter and the year to date with last year's; each 10-K, 55 days after its year,
 * states three years, and the quarters of its year and the year before in `quarterNotes` years.
 * Counts, and EPS in cents, are on the basis of the splits before the filing, less the latest of
 * them where `repeatsUnrestated` holds (a period repeated as first filed).
 */
const buildSplitFiler = (
  splits: readonly SyntheticSplit[],
  repeatsUnrestated: (filed: string, end: string) => boolean,
  {
    amendments = [],
    quarterNotes = [],
  }: { amendments?: readonly SyntheticAmendment[]; quarterNotes?: readonly number[] } = {},
): CompanyFactsBody => {
  const facts = new Map<string, RawFact[]>(SYNTHETIC_CONCEPTS.map(([concept]) => [concept, []]));
  const toDate = (year: number, month: number, day: number) =>
    new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
  const addDays = (date: string, days: number) =>
    new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
  const toQuarterIndex = (date: string) =>
    (Number(date.slice(0, 4)) - 2014) * 4 + Math.floor((Number(date.slice(5, 7)) - 1) / 3);
  const state = (
    start: string,
    end: string,
    accn: string,
    form: string,
    filed: string,
    basisFiled = filed,
  ) => {
    const quarters: number[] = [];
    for (let index = toQuarterIndex(start); index <= toQuarterIndex(end); index += 1) {
      quarters.push(index);
    }
    const netIncome = quarters.reduce(
      (sum, index) => sum + 100e6 + 7e6 * ((index * 37) % 11) - (index % 5 === 3 ? 30e6 : 0),
      0,
    );
    const basic = quarters.reduce((sum, index) => sum + 50e6 * 1.005 ** index, 0) / quarters.length;
    const applied = splits.filter((split) => split.effective < basisFiled);
    const unrestated = repeatsUnrestated(filed, end) ? (applied.at(-1)?.factor ?? 1) : 1;
    const basis = applied.reduce((product, split) => product * split.factor, 1) / unrestated;
    const values = [
      netIncome,
      netIncome * 5,
      Math.round(basic * basis),
      Math.round(basic * 1.01 * basis),
      Math.round((netIncome / (basic * basis)) * 100) / 100,
      Math.round((netIncome / (basic * 1.01 * basis)) * 100) / 100,
    ];
    SYNTHETIC_CONCEPTS.forEach(([concept], index) => {
      facts.get(concept)?.push({ start, end, val: values[index], accn, form, filed });
    });
  };
  let filings = 0;
  for (let year = 2014; year <= 2024; year += 1) {
    for (let quarter = 0; quarter < 3; quarter += 1) {
      const filed = addDays(toDate(year, quarter * 3 + 3, 0), 40);
      filings += 1;
      for (const back of year > 2014 ? [0, 1] : [0]) {
        const end = toDate(year - back, quarter * 3 + 3, 0);
        const accn = `0009999999-${filings}`;
        state(toDate(year - back, quarter * 3, 1), end, accn, '10-Q', filed);
        if (quarter > 0) state(toDate(year - back, 0, 1), end, accn, '10-Q', filed);
      }
    }
    const filed = addDays(toDate(year, 12, 0), 55);
    filings += 1;
    for (let back = 0; back < 3 && year - back >= 2014; back += 1) {
      const accn = `0009999999-${filings}`;
      state(toDate(year - back, 0, 1), toDate(year - back, 12, 0), accn, '10-K', filed);
      if (back > 1 || year - back < 2014 || !quarterNotes.includes(year)) continue;
      for (let quarter = 0; quarter < 4; quarter += 1) {
        const end = toDate(year - back, quarter * 3 + 3, 0);
        state(toDate(year - back, quarter * 3, 1), end, accn, '10-K', filed);
      }
    }
  }
  for (const { filed, basisFiled, years } of amendments) {
    filings += 1;
    for (const year of years) {
      const accn = `0009999999-${filings}`;
      state(toDate(year, 0, 1), toDate(year, 12, 0), accn, '10-K/A', filed, basisFiled);
    }
  }
  return {
    cik: 9_999_999,
    entityName: 'Synthetic',
    facts: {
      'us-gaap': Object.fromEntries(
        SYNTHETIC_CONCEPTS.map(([concept, unit]) => [
          concept,
          { label: concept, units: { [unit]: facts.get(concept) ?? [] } },
        ]),
      ),
    },
  };
};

/** The three 10-Qs of 2021 repeat 2020's periods as first filed (XBIO's pattern). */
const isRepeatedIn2021 = (filed: string, end: string) =>
  filed > '2021-03-20' && filed < '2021-12-31' && end.startsWith('2020');

test('a split stays inside its evidence when later 10-Qs repeat old figures unrestated', () => {
  // A 2-for-1 split effective 2020-12-01: the FY2020 10-K (2021-02-24) restates 2018 and 2019 by
  // 2, and the 10-Qs of 2021 repeat 2020's quarters unrestated. Their unchanged comparatives
  // outvoted the restatements, so the split was dated at the first filing (2014-05-10), before
  // every figure, which erased it. The FY2019 10-K is the last filing to state a period the FY2020
  // 10-K restates on the old basis; the split takes effect after it.
  const document = normalizeCompanyFacts(
    buildSplitFiler([{ effective: '2020-12-01', factor: 2 }], isRepeatedIn2021),
    { cik: '9999999' },
  );
  assert.ok(document);
  // FY2014 and FY2017 as filed: 9.06, and 9.18 on 54,018,182 shares.
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2014'), 4.53);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2017'), 4.59);
  assert.equal(readAnnual(document, 'diluted-shares-outstanding', 'FY2017'), 108_036_364);
});

test('a split before a later one is dated by its own evidence', () => {
  // The same filer with a 3-for-1 split of 2023: the 2-for-1 split was erased there too, so the
  // figures before it were divided by 3 only.
  const document = normalizeCompanyFacts(
    buildSplitFiler(
      [
        { effective: '2020-12-01', factor: 2 },
        { effective: '2023-06-01', factor: 3 },
      ],
      isRepeatedIn2021,
    ),
    { cik: '9999999' },
  );
  assert.ok(document);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2014'), 1.51);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2017'), 1.53);
  assert.equal(readAnnual(document, 'diluted-shares-outstanding', 'FY2017'), 324_109_092);
});

test('an amendment filed after a split repeats old figures without a second split', () => {
  // A 2-for-1 split effective 2020-10-01: the 10-Q of 2020-11-09 restates the third quarter of
  // 2019. A 10-K/A filed 2020-12-15 repeats the FY2019 10-K's three years on the old basis, and
  // the FY2020 10-K restates two of them. Read from the 10-K/A, that restatement was a second
  // 2-for-1 split, which halved every figure before it again (FY2014 2.265). The 10-K/A's own
  // FY2017 (9.18 on 54,018,182 shares) is on the FY2019 10-K's basis, before the split.
  const document = normalizeCompanyFacts(
    buildSplitFiler([{ effective: '2020-10-01', factor: 2 }], () => false, {
      amendments: [{ filed: '2020-12-15', basisFiled: '2020-02-24', years: [2019, 2018, 2017] }],
    }),
    { cik: '9999999' },
  );
  assert.ok(document);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2014'), 4.53);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2017'), 4.59);
  assert.equal(readAnnual(document, 'diluted-shares-outstanding', 'FY2017'), 108_036_364);
});

test('an amendment filed after a split does not date it', () => {
  // A 2-for-1 split effective 2021-03-15, after the FY2020 10-K. A 10-K/A filed 2021-06-01
  // repeats that 10-K's three years on the old basis. Read at its own filing day, its unchanged
  // figures dated the split at the FY2020 10-K, and they stayed on the old basis themselves
  // (FY2018 basic EPS 10.25).
  const document = normalizeCompanyFacts(
    buildSplitFiler([{ effective: '2021-03-15', factor: 2 }], () => false, {
      amendments: [{ filed: '2021-06-01', basisFiled: '2021-02-24', years: [2020, 2019, 2018] }],
    }),
    { cik: '9999999' },
  );
  assert.ok(document);
  assert.equal(readAnnual(document, 'earnings-per-share-basic', 'FY2018'), 5.125);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2014'), 4.53);
  assert.equal(readAnnual(document, 'diluted-shares-outstanding', 'FY2018'), 110_213_350);
});

test('10-Qs repeating old figures after the first restating filing make no second split', () => {
  // A 2-for-1 split effective 2020-10-01, restated by the 10-Q of 2020-11-09. The 10-Qs of 2021
  // repeat the first half of 2020 unrestated, and the FY2021 10-K's quarterly note restates it.
  // Read from those 10-Qs, that restatement was a second 2-for-1 split.
  const document = normalizeCompanyFacts(
    buildSplitFiler(
      [{ effective: '2020-10-01', factor: 2 }],
      (filed, end) => filed > '2021-03-20' && filed < '2021-12-31' && end < '2020-07-01',
      { quarterNotes: [2021] },
    ),
    { cik: '9999999' },
  );
  assert.ok(document);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2014'), 4.53);
  assert.equal(readAnnual(document, 'earnings-per-share-diluted', 'FY2017'), 4.59);
  assert.equal(readAnnual(document, 'diluted-shares-outstanding', 'FY2017'), 108_036_364);
});

test('TSM: a 20-F filer with ifrs-full facts only gives no document', () => {
  const body = loadFixture('tsm');
  assert.ok(body.facts['ifrs-full'].Revenue);
  assert.equal(normalizeCompanyFacts(body, { cik: String(body.cik) }), null);
});

test('a filer with one 10-Q has quarters and no fiscal year', () => {
  // ExxonMobil Holdings Corp (CIK 2115436), XOM's new holding company, has filed one 10-Q
  // (0000034088-26-000093). Its balance-sheet comparatives and year-to-date starts name year
  // ends, but no 10-K reported those years, so they get no annual column.
  const document = normalizeFixture('xom-holdings');
  assert.deepEqual(document.periods.annual, []);
  assert.deepEqual(
    document.periods.quarterly.map((period) => [period.id, period.form]),
    [
      ['2025-Q2', '10-Q'],
      ['2026-Q2', '10-Q'],
    ],
  );
  assert.deepEqual(readQuarter(document, 'total-revenue', '2026-Q2'), {
    value: 116_017_000_000,
    derivation: 'reported',
  });
  assert.equal(findRow(document, 'total-assets').trailing, 464_482_000_000);
});

test("XOM: the holding company's 10-Q read after Exxon Mobil Corp's history", () => {
  // Exxon Mobil Corp (CIK 34088), trimmed to the map's concepts from 2023 on. TradingView
  // (in-chart, 2026-10-27): net income 36.01, 33.68 and 28.84 B for 2023-2025, TTM 32.76 B;
  // operating cash flow 55.37, 55.02 and 51.97 B, TTM 59.73 B; free cash flow TTM 30.55 B.
  const body = loadFixture('xom-holdings');
  const predecessor = loadFixture('xom-corp-2023-2026');
  const document = normalizeCompanyFacts(body, {
    cik: String(body.cik),
    predecessorCompanyFacts: predecessor,
  });
  assert.ok(document);
  assert.equal(document.cik, '0002115436');
  assert.equal(document.entityName, 'ExxonMobil Holdings Corp');
  assert.deepEqual(
    document.periods.annual.map((period) => [period.id, period.accession]),
    [
      ['FY2023', '0000034088-24-000018'],
      ['FY2024', '0000034088-25-000010'],
      ['FY2025', '0000034088-26-000045'],
    ],
  );
  assert.deepEqual(
    document.periods.quarterly.slice(-2).map((period) => [period.id, period.accession]),
    [
      ['2026-Q1', '0000034088-26-000067'],
      ['2026-Q2', '0000034088-26-000093'],
    ],
  );
  assert.deepEqual(
    findRow(document, 'net-income').annual,
    [36_010_000_000, 33_680_000_000, 28_844_000_000],
  );
  assert.equal(findRow(document, 'net-income').trailing, 32_757_000_000);
  assert.equal(findRow(document, 'cash-from-operating-activities').trailing, 59_727_000_000);
  assert.equal(findRow(document, 'free-cash-flow').trailing, 30_553_000_000);
  // The successor's half year less the predecessor's first quarter.
  assert.deepEqual(readQuarter(document, 'cash-from-operating-activities', '2026-Q2'), {
    value: 23_555_000_000,
    derivation: 'ytd-difference',
  });
  // XOM tags one weighted count, the basic one: TradingView's diluted shares outstanding
  // (`diluted_shares_outstanding_fy_h` 4,052M, 4,298M and 4,305M; 4,174M for 2026-Q2).
  const diluted = findRow(document, 'diluted-shares-outstanding');
  assert.deepEqual(diluted.annual, [4_052_000_000, 4_298_000_000, 4_305_000_000]);
  assert.equal(diluted.quarterly.at(-1), 4_174_000_000);
  assert.deepEqual(diluted.concepts, ['us-gaap:WeightedAverageNumberOfSharesOutstandingBasic']);
});

test("a predecessor's facts filed after the successor's first 10-Q are not read", () => {
  // Were Exxon Mobil Corp to file for 2026-06-30 after the holding company's 10-Q, its figure
  // would be a subsidiary's, not the company's.
  const body = loadFixture('xom-holdings');
  const predecessor = loadFixture('xom-corp-2023-2026');
  predecessor.facts['us-gaap'].Revenues.units.USD.push({
    start: '2026-04-01',
    end: '2026-06-30',
    val: 1,
    accn: '0000034088-26-000099',
    form: '10-Q',
    filed: '2026-08-04',
  });
  const document = normalizeCompanyFacts(body, {
    cik: String(body.cik),
    predecessorCompanyFacts: predecessor,
  });
  assert.ok(document);
  assert.deepEqual(readQuarter(document, 'total-revenue', '2026-Q2'), {
    value: 116_017_000_000,
    derivation: 'reported',
  });
});

// ---------------------------------------------------------------------------------------------
// Restatements, quarterly notes, multi-class filers
// ---------------------------------------------------------------------------------------------

test('GE: a 10-K quarterly note that does not add up to its year is not read', () => {
  // GE's 10-K filed 2017-02-24 tagged segment-sized `Revenues` for each quarter of 2015. Filed
  // last, the note would replace the 10-Q quarters (as restated in the 2016 10-Qs).
  const body = loadFixture('ge');
  const filed2015 = body.facts['us-gaap'].Revenues.units.USD.filter(
    (fact) => fact.accn === '0000040545-17-000010' && fact.start?.startsWith('2015-'),
  );
  assert.deepEqual(
    filed2015.map((fact) => [fact.start, fact.end, fact.val]),
    [
      ['2015-01-01', '2015-03-31', 2_866_000_000],
      ['2015-04-01', '2015-06-30', 2_690_000_000],
      ['2015-07-01', '2015-09-30', 2_660_000_000],
      ['2015-01-01', '2015-12-31', 117_386_000_000],
      ['2015-10-01', '2015-12-31', 2_585_000_000],
    ],
  );
  const document = normalizeFixture('ge');
  assert.equal(readAnnual(document, 'total-revenue', 'FY2015'), 117_386_000_000);
  assert.deepEqual(
    ['2015-Q1', '2015-Q2', '2015-Q3', '2015-Q4'].map((period) =>
      readQuarter(document, 'total-revenue', period),
    ),
    [
      { value: 26_239_000_000, derivation: 'reported' },
      { value: 29_226_000_000, derivation: 'reported' },
      { value: 28_028_000_000, derivation: 'reported' },
      { value: 33_892_000_000, derivation: 'fy-minus-nine-months' },
    ],
  );
});

test('GE: a year is as the next 10-K states it, and its quarters add up to it', () => {
  const document = normalizeFixture('ge');
  // The FY2023 10-K restated 2021 and 2022 revenue for the spin-offs (56,469M and 29,139M). The
  // next year's 10-K figures are TradingView's: 74.17 B and 58.12 B.
  assert.equal(readAnnual(document, 'total-revenue', 'FY2021'), 74_196_000_000);
  assert.equal(readAnnual(document, 'total-revenue', 'FY2022'), 58_100_000_000);
  // The FY2021 10-K (filed 2022-02-11) restated 2019 capex from 5,813M to 2,216M; the FY2020 10-K
  // (filed 2021-02-12) has 5,813M, which TradingView's 2019 free cash flow (2,959M) subtracts.
  assert.equal(readAnnual(document, 'capital-expenditures', 'FY2019'), -5_813_000_000);
  const quarters = ['2019-Q1', '2019-Q2', '2019-Q3', '2019-Q4'].map(
    (period) => readQuarter(document, 'capital-expenditures', period).value ?? 0,
  );
  assert.deepEqual(quarters, [-1_395_000_000, -1_551_000_000, -1_229_000_000, -1_638_000_000]);
  assert.equal(
    quarters.reduce((sum, value) => sum + value, 0),
    -5_813_000_000,
  );
  // Revenue the same way (95,214M, restated to 90,221M): Q4 is 95,214M − 68,976M.
  assert.equal(readAnnual(document, 'total-revenue', 'FY2019'), 95_214_000_000);
  assert.deepEqual(readQuarter(document, 'total-revenue', '2019-Q4'), {
    value: 26_238_000_000,
    derivation: 'fy-minus-nine-months',
  });
});

test('GE: a quarter whose inputs were restated apart comes from them as first filed', () => {
  // The 10-Q filed 2018-07-27 restated 2017's six months of capex from 3,470M to 3,293M and kept
  // the first quarter's 1,470M. The second quarter is the six months as filed on 2017-07-28 less
  // the first quarter.
  const document = normalizeFixture('ge');
  assert.deepEqual(readQuarter(document, 'capital-expenditures', '2017-Q2'), {
    value: -2_000_000_000,
    derivation: 'ytd-difference',
  });
});

test('GE: comparatives restated one 10-Q after another are subtracted together', () => {
  // For the GE Capital exit the 2016 10-Qs restated each 2015 comparative in turn: the first
  // quarter's capex from 3,011M to 1,496M (filed 2016-05-04), six months from 3,289M to 3,223M
  // (2016-08-01), nine months from 4,893M to 4,807M (2016-11-02). The restated quarters add up
  // to the restated year of 7,309M; the originals would give a second quarter of 278M.
  const document = normalizeFixture('ge');
  assert.deepEqual(
    ['2015-Q1', '2015-Q2', '2015-Q3', '2015-Q4'].map(
      (period) => readQuarter(document, 'capital-expenditures', period).value,
    ),
    [-1_496_000_000, -1_727_000_000, -1_584_000_000, -2_502_000_000],
  );
  assert.equal(readAnnual(document, 'capital-expenditures', 'FY2015'), -7_309_000_000);
});

test('GE: dividends tagged as ordinary dividends', () => {
  // `PaymentsOfOrdinaryDividends` is the only dividend concept GE tags (10-K filed 2026-01-29).
  const document = normalizeFixture('ge');
  assert.equal(readAnnual(document, 'dividends-paid', 'FY2025'), -1_452_000_000);
  assert.deepEqual(findRow(document, 'dividends-paid').concepts, [
    'us-gaap:PaymentsOfOrdinaryDividends',
  ]);
});

test('JPM: with long-term debt untagged, total debt is unknown, not the short-term part', () => {
  const document = normalizeFixture('jpm');
  // Commercial paper and other short-term borrowings; the long-term debt is a JPM extension.
  assert.equal(readAnnual(document, 'short-term-debt', 'FY2025'), 64_776_000_000);
  assert.equal(readAnnual(document, 'long-term-debt', 'FY2025'), null);
  assert.equal(readAnnual(document, 'total-debt', 'FY2025'), null);
  assert.equal(readAnnual(document, 'net-debt', 'FY2025'), null);
});

test('AAOI: long-term debt holds the convertible notes its debt total leaves out', () => {
  // 10-K for 2025 (0001437749-26-005875): `LongTermDebtNoncurrent` is the bank notes only (0 and
  // 4,313,000), and the balance sheet shows `ConvertibleLongTermNotesPayable` (129,829,000 and
  // 134,497,000) beside `NotesPayableToBankNoncurrent`. TradingView, captured 2026-10-25:
  // `long_term_debt_fy` 177,222,000, `total_debt_fy_h` 248,082,000 and 190,860,000. The rest of its
  // total is AAOI's bank acceptances (33,363,000 and 19,259,000), an `aaoi:` extension.
  const aaoi = normalizeFixture('aaoi-2014-2026');
  // 129,829,000 + 47,393,000 operating leases: the whole of total non-current liabilities.
  assert.equal(readAnnual(aaoi, 'long-term-debt', 'FY2025'), 177_222_000);
  assert.equal(readAnnual(aaoi, 'other-non-current-liabilities', 'FY2025'), 0);
  assert.equal(readAnnual(aaoi, 'total-debt', 'FY2025'), 214_719_000);
  // 4,313,000 + 134,497,000 + 9,041,000 operating leases.
  assert.equal(readAnnual(aaoi, 'long-term-debt', 'FY2024'), 147_851_000);
  assert.equal(readAnnual(aaoi, 'total-debt', 'FY2024'), 171_600_000);
  assert.deepEqual(findRow(aaoi, 'long-term-debt').concepts, [
    'us-gaap:OperatingLeaseLiabilityNoncurrent',
    'us-gaap:LongTermDebtNoncurrent',
    'us-gaap:FinanceLeaseLiabilityNoncurrent',
    'us-gaap:FinanceLeaseLiability',
    'us-gaap:FinanceLeaseLiabilityCurrent',
    'us-gaap:LongTermDebt',
    'us-gaap:ConvertibleLongTermNotesPayable',
    'us-gaap:NotesPayableToBankNoncurrent',
  ]);
});

test('long-term notes within the debt total, or without one, leave long-term debt as tagged', () => {
  // Parts the total already holds: AAPL's term debt read again as senior notes of half its size.
  const aapl = loadFixture('aapl');
  const before = normalizeCompanyFacts(aapl, { cik: String(aapl.cik) });
  const termDebt = aapl.facts['us-gaap'].LongTermDebtNoncurrent;
  aapl.facts['us-gaap'].SeniorLongTermNotes = {
    label: 'Senior Notes, Noncurrent',
    units: { USD: termDebt.units.USD.map((fact) => ({ ...fact, val: fact.val / 2 })) },
  };
  assert.deepEqual(
    normalizeCompanyFacts(aapl, { cik: String(aapl.cik) })?.statements,
    before?.statements,
  );
  // Parts and no total: JPM's long-term debt stays unknown, not the parts alone.
  const jpm = loadFixture('jpm');
  jpm.facts['us-gaap'].ConvertibleLongTermNotesPayable = {
    label: 'Convertible Notes Payable, Noncurrent',
    units: { USD: jpm.facts['us-gaap'].ShortTermBorrowings.units.USD },
  };
  const document = normalizeCompanyFacts(jpm, { cik: String(jpm.cik) });
  assert.ok(document);
  assert.equal(readAnnual(document, 'long-term-debt', 'FY2025'), null);
  assert.equal(readAnnual(document, 'total-debt', 'FY2025'), null);
});

test('convertible notes tagged under both non-current concepts are counted once', () => {
  const body = loadFixture('aaoi-2014-2026');
  const before = normalizeCompanyFacts(body, { cik: String(body.cik) });
  body.facts['us-gaap'].ConvertibleDebtNoncurrent = {
    label: 'Convertible Debt, Noncurrent',
    units: { USD: body.facts['us-gaap'].ConvertibleLongTermNotesPayable.units.USD },
  };
  const both = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(both);
  assert.deepEqual(both.statements, before?.statements);
});

test('BF: short-term borrowings that include commercial paper are counted once', () => {
  // At 2026-04-30 BF tags `ShortTermBorrowings` 68M and `CommercialPaper` 68M for the same paper.
  // 351M current long-term debt + 68M + 31M current operating leases; TradingView: 2,611M total.
  const document = normalizeFixture('bf-2026');
  assert.equal(readAnnual(document, 'short-term-debt', 'FY2026'), 450_000_000);
  assert.equal(readAnnual(document, 'total-debt', 'FY2026'), 2_611_000_000);
});

test('META: current lease liabilities are short-term debt when there is no current debt', () => {
  // FY2025: operating 2,213M and finance 308M current leases; TradingView's total debt 85,081M.
  const document = normalizeFixture('meta-2025');
  assert.equal(readAnnual(document, 'short-term-debt', 'FY2025'), 2_521_000_000);
  assert.equal(readAnnual(document, 'long-term-debt', 'FY2025'), 82_560_000_000);
  assert.equal(readAnnual(document, 'total-debt', 'FY2025'), 85_081_000_000);
});

test('notes payable count as short-term borrowings when no borrowings concept is tagged', () => {
  // SNA tags its notes payable only as `NotesPayableCurrent` (16.2M at 2026-01-03), and
  // TradingView's 1,293.3M total debt includes them. Here META's 10-K for 2025 gains 100M of them.
  const body = loadFixture('meta-2025');
  const notes = (val: number) => ({
    label: 'Notes Payable, Current',
    units: {
      USD: [
        {
          end: '2025-12-31',
          val,
          accn: '0001628280-26-003942',
          form: '10-K',
          filed: '2026-01-29',
        },
      ],
    },
  });
  body.facts['us-gaap'].NotesPayableCurrent = notes(100_000_000);
  const document = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(document);
  assert.equal(readAnnual(document, 'short-term-debt', 'FY2025'), 2_621_000_000);
  assert.equal(readAnnual(document, 'total-debt', 'FY2025'), 85_181_000_000);
  // FUL tags one amount under both names (1,841,000 at 2023-12-02): it counts once.
  body.facts['us-gaap'].ShortTermBankLoansAndNotesPayable = notes(100_000_000);
  const both = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(both);
  assert.equal(readAnnual(both, 'short-term-debt', 'FY2025'), 2_621_000_000);
});

test('notes payable that are also the current portion of long-term debt count once', () => {
  // EBS tags 957.3M at 2022-12-31 as both `NotesPayableCurrent` and `LongTermDebtCurrent`, and
  // TradingView's 963.1M short term debt holds it once beside 5.8M of current leases.
  const body = loadFixture('meta-2025');
  const instant = (label: string, val: number) => ({
    label,
    units: {
      USD: [
        {
          end: '2025-12-31',
          val,
          accn: '0001628280-26-003942',
          form: '10-K',
          filed: '2026-01-29',
        },
      ],
    },
  });
  body.facts['us-gaap'].NotesPayableCurrent = instant('Notes Payable, Current', 100_000_000);
  body.facts['us-gaap'].LongTermDebtCurrent = instant('Long-Term Debt, Current', 100_000_000);
  const same = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(same);
  assert.equal(readAnnual(same, 'short-term-debt', 'FY2025'), 2_621_000_000);
  // SNA tags a current portion of 0 beside 16.2M of notes payable at 2026-01-03: the notes count.
  body.facts['us-gaap'].LongTermDebtCurrent = instant('Long-Term Debt, Current', 0);
  const zero = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(zero);
  assert.equal(readAnnual(zero, 'short-term-debt', 'FY2025'), 2_621_000_000);
});

test('with no capex tagged in any period, free cash flow is operating cash flow', () => {
  // TradingView counts the missing capex as zero (VKTX 2024: −87.79 M on both rows). AAOI without
  // its capex concepts has that shape.
  const body = loadFixture('aaoi');
  delete body.facts['us-gaap'].PaymentsToAcquirePropertyPlantAndEquipment;
  delete body.facts['us-gaap'].PaymentsToAcquireOtherPropertyPlantAndEquipment;
  const document = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(document);
  assert.ok(isAllNull(findRow(document, 'capital-expenditures')));
  const operating = findRow(document, 'cash-from-operating-activities');
  const free = findRow(document, 'free-cash-flow');
  assert.equal(readAnnual(document, 'free-cash-flow', 'FY2025'), -174_428_000);
  assert.deepEqual(free.annual, operating.annual);
  assert.deepEqual(free.quarterly, operating.quarterly);
  assert.equal(free.trailing, operating.trailing);
  assert.deepEqual(free.concepts, ['us-gaap:NetCashProvidedByUsedInOperatingActivities']);
});

test('a filer without current assets keeps free cash flow empty when it tags no capex', () => {
  // JPM's balance sheet has no current/non-current split. TradingView rearranges a bank's
  // operating cash flow (FY2025: 100.87 B there, −147,782M filed), so the filed one is not its
  // free cash flow.
  const document = normalizeFixture('jpm');
  assert.ok(isAllNull(findRow(document, 'capital-expenditures')));
  assert.ok(isAllNull(findRow(document, 'total-current-assets')));
  assert.equal(readAnnual(document, 'cash-from-operating-activities', 'FY2025'), -147_782_000_000);
  assert.ok(isAllNull(findRow(document, 'free-cash-flow')));
  assert.deepEqual(findRow(document, 'free-cash-flow').concepts, []);
});

test('a capex missing from one year only leaves that year without free cash flow', () => {
  const body = loadFixture('aaoi');
  for (const concept of [
    'PaymentsToAcquirePropertyPlantAndEquipment',
    'PaymentsToAcquireOtherPropertyPlantAndEquipment',
  ]) {
    const units = body.facts['us-gaap'][concept].units;
    units.USD = units.USD.filter((fact) => !fact.end.startsWith('2025-'));
  }
  const document = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(document);
  assert.equal(readAnnual(document, 'capital-expenditures', 'FY2025'), null);
  assert.equal(readAnnual(document, 'free-cash-flow', 'FY2025'), null);
  assert.equal(
    readAnnual(document, 'free-cash-flow', 'FY2024'),
    (readAnnual(document, 'cash-from-operating-activities', 'FY2024') ?? 0) - 43_406_000,
  );
});

test('LEN: total assets from the balance sheet total when Assets is untagged', () => {
  // The 10-Q filed 2026-10-02 tags LiabilitiesAndStockholdersEquity (33,378,225,000) only.
  const document = normalizeFixture('len-2026');
  assert.deepEqual(readQuarter(document, 'total-assets', '2026-Q3'), {
    value: 33_378_225_000,
    derivation: 'reported',
  });
  assert.equal(findRow(document, 'total-assets').trailing, 33_378_225_000);
});

test('equity in earnings shows only below a pretax income that leaves it out', () => {
  // TradingView prints — for KO (pretax includes it: 16.00 B for 2025) and BRK (both pretax
  // concepts tagged; its 110.38 B for 2024 is the including one), and shows the figure as
  // Pretax equity in earnings instead: KO 1.44 to 2.03 B for 2021-2025, BRK TTM −4.55 B.
  const ko = normalizeFixture('ko');
  assert.ok(isAllNull(findRow(ko, 'equity-in-earnings')));
  assert.equal(readAnnual(ko, 'pretax-income', 'FY2025'), 15_998_000_000);
  assert.equal(readAnnual(ko, 'pretax-equity-in-earnings', 'FY2021'), 1_438_000_000);
  assert.equal(readAnnual(ko, 'pretax-equity-in-earnings', 'FY2025'), 2_031_000_000);
  assert.equal(
    findRow(ko, 'pretax-equity-in-earnings').parentId,
    'non-operating-income-excluding-interest',
  );
  const brk = loadFixture('brk');
  const both = normalizeFixture('brk');
  assert.ok(isAllNull(findRow(both, 'equity-in-earnings')));
  assert.equal(readAnnual(both, 'pretax-equity-in-earnings', 'FY2024'), 1_841_000_000);
  assert.equal(findRow(both, 'pretax-equity-in-earnings').trailing, -4_547_000_000);
  // CAT's shape (TradingView: 109 M below 11.54 B for 2025): only the excluding concept.
  delete brk.facts['us-gaap']
    .IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest;
  const excluding = normalizeCompanyFacts(brk, { cik: String(brk.cik) });
  assert.ok(excluding);
  assert.equal(readAnnual(excluding, 'pretax-income', 'FY2024'), 108_535_000_000);
  assert.equal(readAnnual(excluding, 'equity-in-earnings', 'FY2024'), 1_841_000_000);
  assert.equal(readAnnual(excluding, 'equity-in-earnings', 'FY2025'), -9_590_000_000);
  assert.equal(readAnnual(excluding, 'pretax-equity-in-earnings', 'FY2024'), null);
  assert.equal(readAnnual(excluding, 'pretax-equity-in-earnings', 'FY2025'), null);
});

test("BRK: a multi-class issuer's document has no per-share figures or share counts", () => {
  const body = loadFixture('brk-2008-2013');
  const plain = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(plain);
  // Read as one class, BRK's figures are Class A's. Its 10-K filed 2011-02-28 tagged the 2008
  // weighted shares a million times too large, two 10-Ks on; the FY2009 10-K's 1,548,960 counts.
  assert.equal(readQuarter(plain, 'earnings-per-share-basic', '2013-Q1').value, 2_977);
  assert.equal(readAnnual(plain, 'average-basic-shares-outstanding', 'FY2008'), 1_548_960);

  const document = normalizeCompanyFacts(body, { cik: String(body.cik), multiClassIssuer: true });
  assert.ok(document);
  for (const id of [
    'earnings-per-share-basic',
    'earnings-per-share-diluted',
    'average-basic-shares-outstanding',
    'diluted-shares-outstanding',
  ]) {
    assert.ok(isAllNull(findRow(document, id)), `${id} is empty`);
    assert.deepEqual(findRow(document, id).concepts, []);
  }
  assert.deepEqual(document.sharesOutstanding, []);
  // Amounts in dollars belong to the company, not a class.
  assert.equal(readAnnual(document, 'net-income', 'FY2013'), 19_476_000_000);
});

// ---------------------------------------------------------------------------------------------
// Robustness
// ---------------------------------------------------------------------------------------------

const shuffleInPlace = <Item,>(items: Item[], seed: number): void => {
  let state = seed;
  for (let index = items.length - 1; index > 0; index -= 1) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    const other = state % (index + 1);
    [items[index], items[other]] = [items[other], items[index]];
  }
};

test('the document does not depend on fact order', () => {
  const body = loadFixture('aaoi');
  const expected = JSON.stringify(normalizeCompanyFacts(body, { cik: '1158114' }));
  let seed = 7;
  for (const concepts of Object.values(body.facts)) {
    for (const concept of Object.values(concepts)) {
      for (const facts of Object.values(concept.units)) shuffleInPlace(facts, (seed += 1));
    }
  }
  assert.equal(JSON.stringify(normalizeCompanyFacts(body, { cik: '1158114' })), expected);
});

test('malformed bodies give null instead of throwing', () => {
  const malformed: unknown[] = [
    null,
    [],
    'companyfacts',
    {},
    { facts: null },
    { facts: { dei: {} } },
    { facts: { 'us-gaap': { Revenues: 'x' } } },
    {
      facts: { 'us-gaap': { Revenues: { units: { USD: [null, 1, { end: 'never', val: 'x' }] } } } },
    },
  ];
  for (const body of malformed) assert.equal(normalizeCompanyFacts(body, { cik: '1' }), null);
});

test('cover shares sum the classes of one filing and take the latest filing per date', () => {
  // Constructed from AAOI's 10-K cover (2026-02-01, 75,198,817 shares) to exercise the rule: a
  // second class in the same filing adds; a later 10-K/A repeating the cover replaces, not adds.
  const fact = (val: number, accn: string, form: string, filed: string) => ({
    end: '2026-02-01',
    val,
    accn,
    form,
    filed,
  });
  const body = loadFixture('aaoi');
  body.facts.dei.EntityCommonStockSharesOutstanding.units.shares = [
    fact(75_000_000, '0001437749-26-005875', '10-K', '2026-02-26'),
    fact(198_817, '0001437749-26-005875', '10-K', '2026-02-26'),
  ];
  const summed = normalizeCompanyFacts(body, { cik: '1158114' });
  assert.deepEqual(summed?.sharesOutstanding, [{ end: '2026-02-01', value: 75_198_817 }]);
  body.facts.dei.EntityCommonStockSharesOutstanding.units.shares.push(
    fact(75_198_817, '0001437749-26-009999', '10-K/A', '2026-04-30'),
  );
  const amended = normalizeCompanyFacts(body, { cik: '1158114' });
  assert.deepEqual(amended?.sharesOutstanding, [{ end: '2026-02-01', value: 75_198_817 }]);
});

// ---------------------------------------------------------------------------------------------
// Content revisions 2 to 6: supplementary rows, the golden statements and the banking rows
// ---------------------------------------------------------------------------------------------

interface StatementsGolden {
  hashes: Record<string, string | null>;
  supplementaryHashes: Record<string, string | null>;
  revision3: {
    /** The concept revision 3 reads that revision 2 did not. */
    reads: string;
    expectedDiffs: Record<string, { hash: string; rows: string[] }>;
  };
  revision4: {
    /** The concepts revision 4 reads that revision 3 did not. */
    reads: string[];
    expectedDiffs: Record<string, { hash: string; rows: string[] }>;
  };
  revision5: {
    /** The normalizer rules revision 5 changes, one line each. */
    changes: string[];
    /**
     * `periods` lists the period ids whose filing changed. `revision4Hash` is revision 4's document
     * without the listed rows and periods (`omitChanges`). A fixture with a revision 4 diff adds
     * `revision3Hash` (revision 4's document without its notes concepts, so omitted), and one with a
     * revision 3 diff adds `revision2Hash` (without `revision3.reads`). Where a split moved to an
     * earlier filing, `sharesOutstanding` marks changed cover counts, omitted from those hashes, and
     * `supplementaryRows` the changed supplementary rows: `supplementaryHash` pins them all, and
     * `revision4SupplementaryHash` is revision 4's supplementary rows without the listed ones.
     */
    expectedDiffs: Record<
      string,
      {
        hash: string;
        rows: string[];
        periods: string[];
        sharesOutstanding?: true;
        supplementaryRows?: string[];
        supplementaryHash?: string;
        revision4Hash: string;
        revision4SupplementaryHash?: string;
        revision3Hash?: string;
        revision2Hash?: string;
      }
    >;
  };
  revision6: {
    changes: string[];
    /** SHA-256 of `JSON.stringify(bankStatements)`; a fixture not listed has none. */
    bankHashes: Record<string, string>;
  };
}

const hashText = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

const hashStatements = (document: SecStatementsDocument | null): string | null =>
  document === null
    ? null
    : hashText({
        periods: document.periods,
        statements: document.statements,
        sharesOutstanding: document.sharesOutstanding,
      });

/** The document's hashed parts without the listed rows and periods, and cover counts if listed. */
const omitChanges = (
  document: SecStatementsDocument,
  { rows, periods, sharesOutstanding }: StatementsGolden['revision5']['expectedDiffs'][string],
) => ({
  periods: {
    annual: document.periods.annual.filter((period) => !periods.includes(period.id)),
    quarterly: document.periods.quarterly.filter((period) => !periods.includes(period.id)),
  },
  statements: Object.fromEntries(
    (['income', 'balance', 'cash-flow'] as const).map((kind) => [
      kind,
      document.statements[kind].filter((row) => !rows.includes(row.id)),
    ]),
  ),
  sharesOutstanding: sharesOutstanding ? null : document.sharesOutstanding,
});

/** Ids of the statement rows that differ between two documents of one filer. */
const listChangedRows = (after: SecStatementsDocument, before: SecStatementsDocument) =>
  (['income', 'balance', 'cash-flow'] as const).flatMap((kind) =>
    after.statements[kind]
      .filter(
        (row, index) => JSON.stringify(row) !== JSON.stringify(before.statements[kind][index]),
      )
      .map((row) => row.id),
  );

/**
 * `hashes` and `supplementaryHashes` are what the revision 2 normalizer gave for every committed
 * fixture (20fe45b8). Revision 3 reads `EquitySecuritiesFvNi` in short-term investments: a fixture
 * that tags it beside `DebtSecuritiesCurrent` (Alset, NVDA, Xencor) differs in the listed rows only,
 * and without the concept it gives revision 2's statements byte for byte. The other fixtures tag no
 * `DebtSecuritiesCurrent`, and SEC frames at 2022-12-31, 2024-12-31 and 2026-06-30 list none of
 * those filers among its taggers. Revision 4 reads the long-term notes (`long-term-notes`): the AAOI
 * fixtures, which gained AAOI's real notes facts with it, differ in the listed rows only, and
 * without those concepts they give revision 3's statements. No other fixture tags them.
 * Revision 5 changes rules, not concepts, so it cannot be undone by deleting one: a fixture it
 * changes pins its new hash, and outside the listed rows and periods it hashes as revision 4 did
 * (`revision4Hash`, recorded from the revision 4 normalizer at 1e1223b8). Every fixture lists the
 * new `pretax-equity-in-earnings` row; AEI, BRK 2008-2013, LEN and XOM Holdings also list
 * `diluted-shares-outstanding`, the basic count where no diluted count is tagged. The periods are BRK's 2008, whose figures now come from the
 * FY2009 10-K. AAPL 2020-2026 and AEI date a split at an earlier filing, so their per-share and
 * share rows, cover counts and (AEI) balance-sheet common shares change; the rest of their
 * supplementary rows, and every other fixture's, do not. The revision 4 and 3 steps still run on
 * such a fixture: deleting their concepts changes the same rows, and the result, without the
 * revision 5 rows, hashes as the revision 4 normalizer's did without them (`revision3Hash`,
 * `revision2Hash`). Revision 6 adds `bankStatements` to the bank fixtures (JPM) and nothing else:
 * every hash above holds, and the banking rows have their own hash.
 */
test('golden: revisions 3 to 6 change only the listed rows of the listed fixtures', () => {
  const golden = JSON.parse(
    readFileSync(
      new URL('./fixtures/financials/sec-statements-golden.json', import.meta.url),
      'utf8',
    ),
  ) as StatementsGolden;
  assert.equal(Object.keys(golden.hashes).length, 46);
  assert.deepEqual(Object.keys(golden.supplementaryHashes), Object.keys(golden.hashes));
  const [namespace, concept] = golden.revision3.reads.split(':');
  for (const [key, expected] of Object.entries(golden.hashes)) {
    const [name, variant] = key.split('+');
    const body = loadFixture(name);
    const options = { cik: String(body.cik), multiClassIssuer: variant === 'multi' };
    const document = normalizeCompanyFacts(body, options);
    assert.equal(
      document?.bankStatements ? hashText(document.bankStatements) : null,
      golden.revision6.bankHashes[key] ?? null,
      `${key} banking rows`,
    );
    const ruleDiff = golden.revision5.expectedDiffs[key];
    const changedSupplementary = ruleDiff?.supplementaryRows;
    if (changedSupplementary) {
      assert.ok(document?.supplementaryRows);
      const { supplementaryRows } = document;
      assert.equal(hashText(supplementaryRows), ruleDiff.supplementaryHash, key);
      assert.equal(
        hashText(
          Object.fromEntries(
            Object.entries(supplementaryRows).filter(([id]) => !changedSupplementary.includes(id)),
          ),
        ),
        ruleDiff.revision4SupplementaryHash,
        `${key} outside the listed supplementary rows`,
      );
    } else {
      assert.equal(
        document === null ? null : hashText(document.supplementaryRows),
        golden.supplementaryHashes[key],
        `${key} supplementary rows`,
      );
    }
    /** The hash an older revision pinned: outside the revision 5 rows on a fixture it changes. */
    const hashAsPinned = (revisionDocument: SecStatementsDocument | null): string | null =>
      ruleDiff && revisionDocument
        ? hashText(omitChanges(revisionDocument, ruleDiff))
        : hashStatements(revisionDocument);
    if (ruleDiff) {
      assert.ok(document);
      assert.equal(hashStatements(document), ruleDiff.hash, key);
      assert.equal(
        hashAsPinned(document),
        ruleDiff.revision4Hash,
        `${key} outside the listed rows`,
      );
    }
    let revision3 = document;
    const notesDiff = golden.revision4.expectedDiffs[key];
    if (notesDiff) {
      if (!ruleDiff) assert.equal(hashStatements(document), notesDiff.hash, key);
      for (const reference of golden.revision4.reads) {
        const [notesNamespace, notesConcept] = reference.split(':');
        delete body.facts[notesNamespace][notesConcept];
      }
      revision3 = normalizeCompanyFacts(body, options);
      assert.ok(document && revision3);
      assert.deepEqual(listChangedRows(document, revision3), notesDiff.rows, key);
    }
    const diff = golden.revision3.expectedDiffs[key];
    if (!diff) {
      if (ruleDiff && !notesDiff) continue;
      assert.equal(
        hashAsPinned(revision3),
        ruleDiff ? ruleDiff.revision3Hash : expected,
        notesDiff ? `${key} revision 3` : key,
      );
      continue;
    }
    if (!ruleDiff) assert.equal(hashStatements(revision3), diff.hash, key);
    delete body.facts[namespace][concept];
    const revision2 = normalizeCompanyFacts(body, options);
    assert.equal(
      hashAsPinned(revision2),
      ruleDiff ? ruleDiff.revision2Hash : expected,
      `${key} without ${golden.revision3.reads}`,
    );
    assert.ok(revision3 && revision2);
    assert.deepEqual(listChangedRows(revision3, revision2), diff.rows, key);
  }
});

test('supplementary rows stay out of the statement map and read concepts only', () => {
  const statementIds = new Set(STATEMENT_ROW_DEFINITIONS.map((row) => row.id));
  const statementConcepts = new Set(
    STATEMENT_ROW_DEFINITIONS.flatMap((row) =>
      row.sources.flatMap((source) =>
        typeof source === 'string'
          ? [source]
          : 'largest' in source
            ? [...source.largest]
            : source.formula.map((term) => parseFormulaTerm(term).source),
      ),
    ),
  );
  assert.deepEqual(
    SUPPLEMENTARY_ROW_DEFINITIONS.map((row) => row.id),
    [
      'common-shares-outstanding',
      'dividends-per-share-declared',
      'listed-class-shares-outstanding',
    ] satisfies SecSupplementaryRowId[],
  );
  for (const row of SUPPLEMENTARY_ROW_DEFINITIONS) {
    assert.equal(statementIds.has(row.id), false, row.id);
    for (const source of row.sources) {
      const concepts =
        typeof source === 'string'
          ? [source]
          : 'largest' in source
            ? [...source.largest]
            : source.formula.map((term) => parseFormulaTerm(term).source);
      for (const concept of concepts) {
        assert.match(concept, /^us-gaap:[A-Za-z0-9]+$/, `${row.id}: ${concept}`);
        // In the statement map a share or dividend concept would vote on splits and the calendar.
        assert.equal(statementConcepts.has(concept), false, `${row.id}: ${concept}`);
      }
    }
  }
});

const findSupplementaryRow = (document: SecStatementsDocument, id: SecSupplementaryRowId) => {
  const row = document.supplementaryRows?.[id];
  assert.ok(row, `supplementary row ${id} is missing`);
  return row;
};

const readSupplementary = (
  document: SecStatementsDocument,
  id: SecSupplementaryRowId,
  periodId: string,
): number | null => {
  const row = findSupplementaryRow(document, id);
  const annual = document.periods.annual.findIndex((period) => period.id === periodId);
  if (annual >= 0) return row.annual[annual];
  const quarter = document.periods.quarterly.findIndex((period) => period.id === periodId);
  assert.ok(quarter >= 0, `period ${periodId} is missing`);
  return row.quarterly[quarter];
};

test('AAOI 2014-2026: balance-sheet common shares at each period end, Q4 the year-end count', () => {
  // Recaptured 2026-10-10 from companyfacts, trimmed to the map's concepts from 2014 on.
  const aaoi = normalizeFixture('aaoi-2014-2026');
  assert.equal(aaoi.contentRevision, SEC_STATEMENTS_CONTENT_REVISION);
  assert.equal(aaoi.contentRevision, 6);
  // 10-K for 2025 (0001437749-26-005875) and the 10-Q for 2026-06-30.
  assert.equal(readSupplementary(aaoi, 'common-shares-outstanding', 'FY2025'), 74_998_000);
  assert.equal(readSupplementary(aaoi, 'common-shares-outstanding', '2025-Q4'), 74_998_000);
  assert.equal(readSupplementary(aaoi, 'common-shares-outstanding', '2026-Q2'), 84_386_000);
  assert.equal(readSupplementary(aaoi, 'common-shares-outstanding', 'FY2024'), 49_393_000);
  const shares = findSupplementaryRow(aaoi, 'common-shares-outstanding');
  assert.equal(shares.unit, 'shares');
  assert.deepEqual(shares.concepts, ['us-gaap:CommonStockSharesOutstanding']);
  assert.equal(shares.trailing, null);
  assert.equal(shares.annual.length, aaoi.periods.annual.length);
  assert.equal(shares.quarterly.length, aaoi.periods.quarterly.length);
  // AAOI has never paid a dividend: the row is there and empty.
  assert.ok(isAllNull(findSupplementaryRow(aaoi, 'dividends-per-share-declared')));
  assert.deepEqual(findSupplementaryRow(aaoi, 'dividends-per-share-declared').concepts, []);
});

test('AAPL: dividends declared per share, reported quarters only', () => {
  const aapl = normalizeFixture('aapl-2020-2026');
  assert.equal(readSupplementary(aapl, 'dividends-per-share-declared', 'FY2025'), 1.02);
  assert.equal(readSupplementary(aapl, 'dividends-per-share-declared', '2026-Q3'), 0.27);
  // Never derived from the year less nine months, as for EPS.
  assert.equal(readSupplementary(aapl, 'dividends-per-share-declared', '2025-Q4'), null);
  assert.equal(readSupplementary(aapl, 'common-shares-outstanding', 'FY2025'), 14_773_260_000);
  assert.equal(readSupplementary(aapl, 'common-shares-outstanding', '2026-Q3'), 14_608_963_000);
});

test("NVDA: a quarter companyfacts leaves empty takes the 10-Q equity statement's count", () => {
  // NVDA's 10-Qs show the count only in the equity statement's Common Stock column. Its 10-Q for
  // 2026-07-26 (0001045810-26-000075) gives 24,147M, TradingView's count; book value per share is
  // 228,984M / 24,147M = 9.48, TradingView's `book_value_per_share_fq` 9.48292.
  const body = loadFixture('nvda');
  const latest = {
    accession: '0001045810-26-000075',
    filed: '2026-08-26',
    counts: readInstanceShareCounts(
      readFileSync(
        new URL('./fixtures/financials/nvda-10q-instance-excerpt.xml', import.meta.url),
        'utf8',
      ),
    ).counts,
  };
  // Its 10-Q for 2024-04-28 (0001045810-24-000124, before the 10-for-1 split of June 2024)
  // showed 2,459M: 24,590M on today's basis, TradingView's count.
  const beforeSplit = {
    accession: '0001045810-24-000124',
    filed: '2024-05-29',
    counts: [{ end: '2024-04-28', value: 2_459_000_000 }],
  };
  const without = normalizeCompanyFacts(body, { cik: String(body.cik) });
  const document = normalizeCompanyFacts(body, {
    cik: String(body.cik),
    instanceShareCounts: [latest, beforeSplit],
  });
  assert.ok(without && document);
  assert.equal(readSupplementary(without, 'common-shares-outstanding', '2027-Q2'), null);
  assert.equal(readSupplementary(document, 'common-shares-outstanding', '2027-Q2'), 24_147_000_000);
  assert.equal(readSupplementary(document, 'common-shares-outstanding', '2027-Q1'), 24_221_000_000);
  assert.equal(readSupplementary(document, 'common-shares-outstanding', '2026-Q2'), 24_347_000_000);
  assert.equal(readSupplementary(document, 'common-shares-outstanding', '2025-Q1'), 24_590_000_000);
  // No instance read covers 2025-10-26.
  assert.equal(readSupplementary(document, 'common-shares-outstanding', '2026-Q3'), null);
  assert.equal(
    Math.round((readQuarter(document, 'total-equity', '2027-Q2')!.value / 24_147_000_000) * 100),
    948,
  );
  assert.deepEqual(findSupplementaryRow(document, 'common-shares-outstanding').concepts, [
    'us-gaap:CommonStockSharesOutstanding',
    'us-gaap:CommonStockMember',
  ]);
  // The document keeps every read for the next build, in accession order.
  assert.deepEqual(
    document.instanceShareCounts?.map((read) => [read.accession, read.counts.length]),
    [
      ['0001045810-24-000124', 1],
      ['0001045810-26-000075', 6],
    ],
  );
  assert.equal(without.instanceShareCounts, undefined);
  // The statements do not move.
  assert.deepEqual(document.statements, without.statements);
});

test("a companyfacts count wins over an instance's, and a filer without a cover count takes none", () => {
  const body = loadFixture('nvda');
  const read = {
    accession: '0001045810-26-000075',
    filed: '2026-08-26',
    counts: [
      { end: '2026-01-25', value: 1 },
      { end: '2026-07-26', value: 24_147_000_000 },
    ],
  };
  const document = normalizeCompanyFacts(body, {
    cik: String(body.cik),
    instanceShareCounts: [read],
  });
  assert.ok(document);
  // The FY2026 10-K's balance-sheet count.
  assert.equal(readSupplementary(document, 'common-shares-outstanding', 'FY2026'), 24_304_000_000);
  assert.equal(readSupplementary(document, 'common-shares-outstanding', '2026-Q4'), 24_304_000_000);
  // A filer whose cover lists per-class counts only (none in companyfacts) has several classes;
  // TradingView counts the listed one, the equity statement all of them (ABNB 434M against 623M).
  // Without the listed class's count, the instance's are not used.
  delete (body.facts as Record<string, unknown>).dei;
  const perClass = normalizeCompanyFacts(body, {
    cik: String(body.cik),
    instanceShareCounts: [read],
  });
  assert.ok(perClass);
  assert.deepEqual(perClass.sharesOutstanding, []);
  assert.equal(readSupplementary(perClass, 'common-shares-outstanding', '2027-Q2'), null);
  assert.equal(perClass.supplementaryRows?.['listed-class-shares-outstanding'], undefined);
});

test("META: every class's count for the per-share rows, the listed class's beside it", () => {
  // META's 10-Q for 2026-09-30 (0001628280-26-066773). TradingView (quote socket, 2026-10-27):
  // Total common shares outstanding 2,187M for FY2025, Class A; book value per share 85.8668 =
  // 217,243M / 2,530M, and 102.52002 = 261,221M / 2,548M at 2026-06-30, over every class.
  const body = loadFixture('meta-2025');
  const read = {
    accession: '0001628280-26-066773',
    filed: '2026-10-22',
    ...readInstanceShareCounts(
      readFileSync(
        new URL('./fixtures/financials/meta-10q-instance-excerpt.xml', import.meta.url),
        'utf8',
      ),
    ),
  };
  const document = normalizeCompanyFacts(body, {
    cik: String(body.cik),
    instanceShareCounts: [read],
  });
  assert.ok(document);
  assert.deepEqual(document.sharesOutstanding, []);
  assert.equal(readSupplementary(document, 'common-shares-outstanding', 'FY2025'), 2_530_000_000);
  assert.equal(readSupplementary(document, 'common-shares-outstanding', '2026-Q2'), 2_548_000_000);
  assert.equal(
    readSupplementary(document, 'listed-class-shares-outstanding', 'FY2025'),
    2_187_000_000,
  );
  assert.equal(readSupplementary(document, 'listed-class-shares-outstanding', '2026-Q2'), null);
  assert.deepEqual(findSupplementaryRow(document, 'listed-class-shares-outstanding').concepts, [
    'us-gaap:StatementClassOfStockAxis',
  ]);
  // The read is kept with its listed counts for the next build.
  assert.deepEqual(document.instanceShareCounts?.[0]?.listedClassCounts, read.listedClassCounts);
  // A multi-class issuer still takes none.
  const multi = normalizeCompanyFacts(body, {
    cik: String(body.cik),
    multiClassIssuer: true,
    instanceShareCounts: [read],
  });
  assert.equal(multi?.supplementaryRows?.['listed-class-shares-outstanding'], undefined);
  assert.equal(readSupplementary(multi!, 'common-shares-outstanding', 'FY2025'), null);
});

test('KO: issued less treasury in both treasury tags, dividends paid where declared stops', () => {
  const ko = normalizeFixture('ko');
  // 7,040M issued less 2,715M `TreasuryStockShares` (10-K filed 2022-02-22): never issued alone.
  assert.equal(readSupplementary(ko, 'common-shares-outstanding', 'FY2021'), 4_325_000_000);
  // 7,040M less 2,738M `TreasuryStockCommonShares` (10-K filed 2026-02-20).
  assert.equal(readSupplementary(ko, 'common-shares-outstanding', 'FY2025'), 4_302_000_000);
  assert.deepEqual(findSupplementaryRow(ko, 'common-shares-outstanding').concepts, [
    'us-gaap:CommonStockSharesIssued',
    'us-gaap:TreasuryStockCommonShares',
    'us-gaap:TreasuryStockShares',
  ]);
  assert.equal(readSupplementary(ko, 'dividends-per-share-declared', 'FY2025'), 2.04);
  assert.deepEqual(findSupplementaryRow(ko, 'dividends-per-share-declared').concepts, [
    'us-gaap:CommonStockDividendsPerShareCashPaid',
  ]);
});

test('NVDA: counts filed before the 2024 10-for-1 split are put on the current basis', () => {
  const nvda = normalizeFixture('nvda');
  // The 2021-01-31 count was last filed as 2,479,000,000 (10-K filed 2022-03-18).
  assert.equal(readSupplementary(nvda, 'common-shares-outstanding', 'FY2021'), 24_790_000_000);
  assert.equal(readSupplementary(nvda, 'common-shares-outstanding', 'FY2026'), 24_304_000_000);
  // NVDA's 10-Qs put the quarter-end count only in the Common Stock column of the equity statement
  // (24,147M at 2026-07-26, the count behind TradingView's `book_value_per_share_fq` 9.48292 =
  // 228,984M / 24,147M). That fact carries a dimension, and companyfacts keeps none: only the
  // year-end quarter has a count. Repurchases alone roll 24,304M forward to 24,101M (issuance and
  // tax withholding are dimensional too), and the cover reads 24,100M at 2026-08-21: no exact basis.
  assert.equal(readSupplementary(nvda, 'common-shares-outstanding', '2027-Q2'), null);
  assert.equal(readSupplementary(nvda, 'common-shares-outstanding', '2026-Q4'), 24_304_000_000);
  // Per-share dividends from before the split, adjusted the same way (FY2021: 0.16 / 10).
  assert.equal(readSupplementary(nvda, 'dividends-per-share-declared', 'FY2021'), 0.016);
  assert.equal(readSupplementary(nvda, 'dividends-per-share-declared', '2027-Q2'), 0.25);
});

test('NVDA: short-term investments add the equity securities filed beside the debt ones', () => {
  // Expected difference of revision 3. NVDA's FY2026 10-K tags its "Marketable securities" line in
  // its own namespace; its 10-Qs from FY2027 Q1 show two current lines, "Marketable debt
  // securities" (`DebtSecuritiesCurrent`) and "Marketable equity securities"
  // (`EquitySecuritiesFvNi`), and restate 2026-01-25 the same way. Revision 2 read the debt line
  // only (FY2026 49,670M, 2027-Q2 56,586M). Oracles: TradingView's `cash_n_short_term_invest_fy` /
  // `_fq` and `net_debt_fy` / `_fq`, captured 2026-10-11.
  const nvda = normalizeFixture('nvda');
  // 10,605M cash + 39,065M debt + 12,886M equity securities (10-Q filed 2026-08-26).
  assert.equal(readAnnual(nvda, 'cash-and-short-term-investments', 'FY2026'), 62_556_000_000);
  // 22,443M + 34,143M + 42,783M (10-Q filed 2026-08-26).
  assert.equal(
    readQuarter(nvda, 'cash-and-short-term-investments', '2027-Q2').value,
    99_369_000_000,
  );
  assert.equal(
    readQuarter(nvda, 'cash-and-short-term-investments', '2027-Q1').value,
    80_572_000_000,
  );
  assert.equal(readAnnual(nvda, 'net-debt', 'FY2026'), -51_144_000_000);
  assert.equal(readQuarter(nvda, 'net-debt', '2027-Q2').value, -60_509_000_000);
  // The residual is the 10-Q's "Prepaid expenses and other current assets" line.
  assert.equal(readAnnual(nvda, 'other-current-assets', 'FY2026'), 3_180_000_000);
  assert.equal(readQuarter(nvda, 'other-current-assets', '2027-Q2').value, 3_409_000_000);
  // A total comes first: at 2021-05-02 `MarketableSecuritiesCurrent` (11,689M) is the line, and
  // the 133M of equity securities tagged that quarter are not added to it.
  assert.equal(
    readQuarter(nvda, 'cash-and-short-term-investments', '2022-Q1').value,
    12_667_000_000,
  );
  assert.equal(readAnnual(nvda, 'cash-and-short-term-investments', 'FY2025'), 43_210_000_000);
  assert.deepEqual(findRow(nvda, 'cash-and-short-term-investments').concepts, [
    'us-gaap:CashAndCashEquivalentsAtCarryingValue',
    'us-gaap:MarketableSecuritiesCurrent',
    'us-gaap:DebtSecuritiesCurrent',
    'us-gaap:EquitySecuritiesFvNi',
  ]);

  // Every row the new term moves: the equity securities leave the other-current-assets residual.
  const body = loadFixture('nvda');
  delete body.facts['us-gaap'].EquitySecuritiesFvNi;
  const before = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(before);
  assert.deepEqual(before.periods, nvda.periods);
  assert.deepEqual(listChangedRows(nvda, before), [
    'cash-and-short-term-investments',
    'other-current-assets',
    'net-debt',
  ]);
  assert.equal(readAnnual(before, 'cash-and-short-term-investments', 'FY2026'), 49_670_000_000);
});

test('Xencor: debt and equity securities filed together match TradingView', () => {
  // Recaptured 2026-10-11, trimmed to the map's concepts from 2021 on. Its balance sheet shows
  // both lines every quarter. Oracles: TradingView's `cash_n_short_term_invest_fy` / `_fq` and
  // `net_debt_fy` / `_fq`, captured 2026-10-11.
  const xencor = normalizeFixture('xncr');
  // 54.073M cash + 381.158M debt + 112.502M equity securities (10-Q filed 2026-08-05).
  assert.equal(readAnnual(xencor, 'cash-and-short-term-investments', 'FY2025'), 547_733_000);
  // 44.663M + 333.152M + 78.637M.
  assert.equal(
    readQuarter(xencor, 'cash-and-short-term-investments', '2026-Q2').value,
    456_452_000,
  );
  assert.equal(readAnnual(xencor, 'net-debt', 'FY2025'), -359_986_000);
  assert.equal(readQuarter(xencor, 'net-debt', '2026-Q2').value, -286_345_000);
});

test('Alset: equity securities from a later filing than the debt ones are not added', () => {
  // Recaptured 2026-10-11, trimmed to the map's concepts from 2021 on. At 2022-12-31 its 10-K filed
  // 2023-03-31 tags 6,288,236 of debt and 52,987,224 of equity securities; the 10-K filed
  // 2024-04-01 tags the same 6,288,236 as equity securities and no debt figure. Each concept's
  // latest filing alone would count the 6,288,236 twice.
  const alset = normalizeFixture('aei');
  // 17,827,383 cash + 6,288,236 debt securities: the later equity figure is not added.
  assert.equal(readAnnual(alset, 'cash-and-short-term-investments', 'FY2022'), 24_115_619);
  // 56,061,309 + 19,211,582 + 30,801,129, all three from the 10-K filed 2023-03-31.
  assert.equal(readAnnual(alset, 'cash-and-short-term-investments', 'FY2021'), 106_074_020);

  // Without the 2024 re-tagging, the equity figure filed with the debt one is added.
  const body = loadFixture('aei');
  const equity = body.facts['us-gaap'].EquitySecuritiesFvNi.units.USD;
  body.facts['us-gaap'].EquitySecuritiesFvNi.units.USD = equity.filter(
    (fact) => !(fact.end === '2022-12-31' && fact.filed > '2023-03-31'),
  );
  const filedTogether = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(filedTogether);
  assert.equal(
    readAnnual(filedTogether, 'cash-and-short-term-investments', 'FY2022'),
    24_115_619 + 52_987_224,
  );
});

test('KO: intangible assets read the trademarks it tags as its indefinite-lived intangibles', () => {
  // Expected difference of revision 2: KO tags no intangibles total, and its balance-sheet
  // "Trademarks" line is `IndefiniteLivedTrademarks`, so the row was the finite-lived part alone,
  // empty from FY2024. TradingView's 2025 tangible book subtracts the 12,531M. Recaptured
  // 2026-10-10 with the concept; no golden fixture tags it.
  const ko = normalizeFixture('ko');
  // 10-K filed 2026-02-20 (no finite-lived figure), and the 10-Q filed 2026-04-30.
  assert.equal(readAnnual(ko, 'intangible-assets', 'FY2025'), 12_531_000_000);
  assert.equal(readQuarter(ko, 'intangible-assets', '2026-Q1').value, 12_463_000_000);
  // 14,465M of trademarks plus 574M finite-lived (10-K filed 2022-02-22).
  assert.equal(readAnnual(ko, 'intangible-assets', 'FY2021'), 15_039_000_000);
  assert.deepEqual(findRow(ko, 'intangible-assets').concepts, [
    'us-gaap:FiniteLivedIntangibleAssetsNet',
    'us-gaap:IndefiniteLivedTrademarks',
  ]);

  // Every row the new source moves: the trademarks leave the other-non-current-assets residual.
  const body = loadFixture('ko');
  delete body.facts['us-gaap'].IndefiniteLivedTrademarks;
  const before = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(before);
  assert.deepEqual(before.periods, ko.periods);
  assert.deepEqual(before.supplementaryRows, ko.supplementaryRows);
  const changed = (['income', 'balance', 'cash-flow'] as const).flatMap((kind) =>
    ko.statements[kind]
      .filter(
        (row, index) => JSON.stringify(row) !== JSON.stringify(before.statements[kind][index]),
      )
      .map((row) => row.id),
  );
  assert.deepEqual(changed, ['intangible-assets', 'other-non-current-assets']);
  assert.equal(readAnnual(before, 'intangible-assets', 'FY2025'), null);
});

test('a filer tagging the indefinite-lived total and its trademarks counts them once', () => {
  // Trademarks are a part of `IndefiniteLivedIntangibleAssetsExcludingGoodwill` in the taxonomy.
  const body = loadFixture('jpm');
  const totalOnly = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(totalOnly);
  // JPM 2025: 1,300M finite-lived plus 1,300M indefinite-lived.
  assert.equal(readAnnual(totalOnly, 'intangible-assets', 'FY2025'), 2_600_000_000);
  const total = body.facts['us-gaap'].IndefiniteLivedIntangibleAssetsExcludingGoodwill;
  body.facts['us-gaap'].IndefiniteLivedTrademarks = {
    label: 'Indefinite-Lived Trademarks',
    units: { USD: total.units.USD.map((fact) => ({ ...fact, val: fact.val / 2 })) },
  };
  const both = normalizeCompanyFacts(body, { cik: String(body.cik) });
  assert.ok(both);
  assert.deepEqual(both.statements, totalOnly.statements);
});

test("a multi-class issuer's supplementary rows are all empty", () => {
  const body = loadFixture('aapl-2020-2026');
  const document = normalizeCompanyFacts(body, { cik: String(body.cik), multiClassIssuer: true });
  assert.ok(document);
  assert.equal(document.contentRevision, 6);
  for (const id of ['common-shares-outstanding', 'dividends-per-share-declared'] as const) {
    assert.ok(isAllNull(findSupplementaryRow(document, id)), `${id} is empty`);
    assert.deepEqual(findSupplementaryRow(document, id).concepts, []);
  }
});

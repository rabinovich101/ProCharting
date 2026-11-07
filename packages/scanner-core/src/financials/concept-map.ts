/**
 * Which XBRL concepts fill each statement row of the SEC statements document, in TradingView's row
 * order and labels. Pure data plus the term parser; `normalize-company-facts.ts` evaluates it.
 *
 * Each row lists its sources in priority order. For every period the first source with a value
 * wins: a source is a concept (`us-gaap:Revenues`), a formula over other rows and concepts, or the
 * largest of several rows and concepts. Rows nobody tags stay empty (`after-tax-other-income` always
 * is).
 * The orders below were checked against real companyfacts bodies (AAOI, AAPL, MSFT, JPM, BRK, WMT,
 * XOM, O, DUK, PGR, CRM, KO, GE, GOOGL, HEI) and TradingView's figures for them:
 * - `Revenues` comes first: BRK and WMT tag `RevenueFromContractWithCustomer…` for contract
 *   revenue only (BRK FY2025: 247.2B of 371.4B), and no filer had `Revenues` below it.
 * - `CostOfRevenue` comes before `CostOfGoodsAndServicesSold`: HEI tags the latter for a sub-line.
 * - Debt follows TradingView: lease liabilities count as debt (AAPL FY2025 short 22,446M, long
 *   89,931M, both exact). Finance leases are added only to debt figures that exclude them.
 *
 * Signs follow TradingView's statements: a value is its effect on the total above it, so costs,
 * taxes and cash outflows are negative and a tax benefit is positive. `sign` converts a concept's
 * XBRL value (costs are tagged positive) to that convention; formula terms carry their own sign.
 */
import type { SecSupplementaryRowId, StatementKind, StatementRowUnit } from './document.ts';

/**
 * One formula term: `+` or `-`, then a row id or a `prefix:Concept`, then `?` when the term may be
 * missing (it then counts as zero). A term without `?` is required: the formula has no value for a
 * period where it is missing. A formula with only optional terms needs at least one of them.
 */
export type FormulaTerm = `${'+' | '-'}${string}`;

export interface RowFormula {
  formula: readonly FormulaTerm[];
  /**
   * An optional term counts only when its figure comes from the filing the required terms' figures
   * come from. Each concept takes its latest filing on its own, so two concepts can come from
   * filings that tagged one amount under each: Alset's 2022-12-31 securities are 6,288,236 of
   * `DebtSecuritiesCurrent` in its 10-K filed 2023 and the same 6,288,236 of `EquitySecuritiesFvNi`
   * in the 10-K filed 2024. Needs a required term.
   */
  sameFiling?: true;
  /** The formula is read only when this row has no value in any period. */
  whenRowEmpty?: string;
  /** The formula is read only when this row has a value in some period. */
  whenRowFilled?: string;
  /** The formula keeps only the periods where this row has no figure or a zero. */
  whereRowZeroOrEmpty?: string;
}

/**
 * The largest of several concepts in each period. For depreciation, where filers tag the
 * cash-flow add-back and narrower footnote figures with overlapping names (CRM FY2026:
 * `DepreciationAndAmortization` 3,631M on the cash-flow statement, `DepreciationDepletion…`
 * 1,200M for property only). An entry without `:` is a row id, as in a formula: long-term debt
 * takes the larger of the filer's total and the sum of its notes.
 */
export interface RowLargest {
  largest: readonly string[];
}

/** A concept name (`us-gaap:Revenues`), a formula, or the largest of several rows and concepts. */
export type RowSource = string | RowFormula | RowLargest;

export interface StatementRowDefinition {
  id: string;
  label: string;
  parentId: string | null;
  statement: StatementKind;
  unit: StatementRowUnit;
  /** Multiplies the XBRL value of every concept source: -1 shows a cost or an outflow as negative. */
  sign: 1 | -1;
  /** Tried in order for each period; the first that yields a value wins. */
  sources: readonly RowSource[];
  /** The row has no value in a period where any of these rows has none. */
  requires?: readonly string[];
  /** The row has no value in a period where any of these rows has one. */
  excludes?: readonly string[];
  /** The row has no value in a period where any of these rows has the same value. */
  distinctFrom?: readonly string[];
  /** Helper rows feed formulas and are not written to the document. */
  hidden?: boolean;
  /**
   * TradingView's template has no quarterly field for the row (no `_fq` id in its
   * `fundamentals_config_v2`), so its Quarterly table leaves the row out: the row's quarterly and
   * trailing cells are written empty.
   */
  annualOnly?: boolean;
  /** TradingView prints no TTM for the row, so its trailing cell is written empty. */
  noTrailing?: boolean;
  /** Read the concepts as flows on a balance-sheet row (TradingView's loan-loss rows). */
  measure?: 'flow';
  /** A zero is no figure: PNC's preferred par of 0.00 says nothing of its carrying value. */
  zeroIsEmpty?: true;
}

export interface ParsedFormulaTerm {
  /** A row id, or a concept when it contains `:`. */
  source: string;
  factor: 1 | -1;
  required: boolean;
}

export const parseFormulaTerm = (term: FormulaTerm): ParsedFormulaTerm => {
  const required = !term.endsWith('?');
  const source = term.slice(1, required ? undefined : -1);
  return { source, factor: term.startsWith('-') ? -1 : 1, required };
};

export const isConceptSource = (source: string): boolean => source.includes(':');

const defineIncomeRow = (
  id: string,
  label: string,
  parentId: string | null,
  sign: 1 | -1,
  sources: readonly RowSource[],
  extra: Partial<StatementRowDefinition> = {},
): StatementRowDefinition => ({
  id,
  label,
  parentId,
  statement: 'income',
  unit: 'currency',
  sign,
  sources,
  ...extra,
});

const defineBalanceRow = (
  id: string,
  label: string,
  parentId: string | null,
  sources: readonly RowSource[],
  extra: Partial<StatementRowDefinition> = {},
): StatementRowDefinition => ({
  id,
  label,
  parentId,
  statement: 'balance',
  unit: 'currency',
  sign: 1,
  sources,
  ...extra,
});

const defineCashFlowRow = (
  id: string,
  label: string,
  parentId: string | null,
  sign: 1 | -1,
  sources: readonly RowSource[],
  extra: Partial<StatementRowDefinition> = {},
): StatementRowDefinition => ({
  id,
  label,
  parentId,
  statement: 'cash-flow',
  unit: 'currency',
  sign,
  sources,
  ...extra,
});

const INCOME_ROWS: readonly StatementRowDefinition[] = [
  defineIncomeRow('total-revenue', 'Total revenue', null, 1, [
    'us-gaap:Revenues',
    'us-gaap:RegulatedAndUnregulatedOperatingRevenue',
    'us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax',
    'us-gaap:RevenueFromContractWithCustomerIncludingAssessedTax',
    'us-gaap:SalesRevenueNet',
    'us-gaap:RevenuesNetOfInterestExpense',
    'us-gaap:SalesRevenueServicesNet',
    // MSFT and GE use this for the goods-only line, so it is the last resort.
    'us-gaap:SalesRevenueGoodsNet',
    // Banks without a revenue total: gross interest income plus fee income, as TradingView does.
    { formula: ['+us-gaap:InterestAndDividendIncomeOperating', '+us-gaap:NoninterestIncome'] },
  ]),
  defineIncomeRow('cost-of-goods-sold', 'Cost of goods sold', null, -1, [
    'us-gaap:CostOfRevenue',
    'us-gaap:CostOfGoodsAndServicesSold',
    { formula: ['-us-gaap:CostOfGoodsSold?', '-us-gaap:CostOfServices?'] },
  ]),
  // TradingView files all depreciation under cost of goods sold, and the rest of it as "other".
  defineIncomeRow(
    'cost-of-goods-sold-depreciation-amortization',
    'Depreciation and amortization',
    'cost-of-goods-sold',
    1,
    [{ formula: ['-cash-flow-depreciation-amortization'] }],
    { requires: ['cost-of-goods-sold'] },
  ),
  defineIncomeRow('other-cost-of-goods-sold', 'Other cost of goods sold', 'cost-of-goods-sold', 1, [
    { formula: ['+cost-of-goods-sold', '-cost-of-goods-sold-depreciation-amortization?'] },
  ]),
  defineIncomeRow('gross-profit', 'Gross profit', null, 1, [
    'us-gaap:GrossProfit',
    { formula: ['+total-revenue', '+cost-of-goods-sold'] },
  ]),
  // The difference comes first: some filers tag `OperatingExpenses` for all costs, COGS included.
  defineIncomeRow('operating-expenses', 'Operating expenses (excl. COGS)', null, -1, [
    { formula: ['+operating-income', '-gross-profit'] },
    'us-gaap:OperatingExpenses',
  ]),
  defineIncomeRow(
    'selling-general-administrative-expenses',
    'Selling/general/admin expenses',
    'operating-expenses',
    -1,
    [
      'us-gaap:SellingGeneralAndAdministrativeExpense',
      {
        formula: [
          '-us-gaap:SellingAndMarketingExpense?',
          '-us-gaap:GeneralAndAdministrativeExpense?',
        ],
      },
    ],
  ),
  defineIncomeRow('research-development', 'Research & development', 'operating-expenses', -1, [
    'us-gaap:ResearchAndDevelopmentExpense',
    'us-gaap:ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost',
    'us-gaap:ResearchAndDevelopmentExpenseSoftwareExcludingAcquiredInProcessCost',
  ]),
  defineIncomeRow('other-operating-expenses', 'Other operating expenses', 'operating-expenses', 1, [
    {
      formula: [
        '+operating-expenses',
        '-selling-general-administrative-expenses?',
        '-research-development?',
      ],
    },
  ]),
  defineIncomeRow('operating-income', 'Operating income', null, 1, ['us-gaap:OperatingIncomeLoss']),
  defineIncomeRow('non-operating-income', 'Non-operating income (total)', null, 1, [
    { formula: ['+pretax-income', '-operating-income'] },
    'us-gaap:NonoperatingIncomeExpense',
  ]),
  // A bank's interest expense is operating; requiring the parent keeps it out of this group.
  defineIncomeRow(
    'interest-expense',
    'Interest expense, net of interest capitalized',
    'non-operating-income',
    -1,
    [
      'us-gaap:InterestExpenseNonoperating',
      'us-gaap:InterestExpense',
      'us-gaap:InterestExpenseDebt',
      'us-gaap:InterestAndDebtExpense',
    ],
    { requires: ['non-operating-income'] },
  ),
  defineIncomeRow(
    'non-operating-income-excluding-interest',
    'Non-operating income, excl. interest expenses',
    'non-operating-income',
    1,
    [{ formula: ['+non-operating-income', '-interest-expense?'] }],
  ),
  // The equity-method income `equity-in-earnings` leaves out: TradingView shows it here when the
  // pretax income includes it (KO 2025: 2.03 B inside 16.00 B).
  defineIncomeRow(
    'pretax-equity-in-earnings',
    'Pretax equity in earnings',
    'non-operating-income-excluding-interest',
    1,
    ['us-gaap:IncomeLossFromEquityMethodInvestments'],
    { excludes: ['equity-in-earnings'] },
  ),
  defineIncomeRow('pretax-income', 'Pretax income', null, 1, [
    'us-gaap:IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest',
    'us-gaap:IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments',
    {
      formula: [
        '+us-gaap:IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic',
        '+us-gaap:IncomeLossFromContinuingOperationsBeforeIncomeTaxesForeign',
      ],
    },
  ]),
  // TradingView fills this row only below a pretax income that leaves it out (CAT 2025: 109 M
  // after 11.54 B). Where pretax income includes it, the row is empty there (KO, BRK) and
  // `pretax-equity-in-earnings` has the value.
  defineIncomeRow(
    'equity-in-earnings',
    'Equity in earnings',
    null,
    1,
    ['us-gaap:IncomeLossFromEquityMethodInvestments'],
    {
      requires: ['pretax-income-excluding-equity-method'],
      excludes: ['pretax-income-including-equity-method'],
    },
  ),
  defineIncomeRow('taxes', 'Taxes', null, -1, [
    'us-gaap:IncomeTaxExpenseBenefit',
    {
      formula: [
        '-us-gaap:CurrentIncomeTaxExpenseBenefit',
        '-us-gaap:DeferredIncomeTaxExpenseBenefit',
      ],
    },
  ]),
  defineIncomeRow('non-controlling-interest', 'Non-controlling/minority interest', null, -1, [
    'us-gaap:NetIncomeLossAttributableToNoncontrollingInterest',
  ]),
  // No us-gaap concept carries TradingView's after-tax other items; the row stays empty.
  defineIncomeRow('after-tax-other-income', 'After tax other income/expense', null, 1, []),
  defineIncomeRow(
    'net-income-before-discontinued-operations',
    'Net income before discontinued operations',
    null,
    1,
    [
      'us-gaap:IncomeLossFromContinuingOperations',
      { formula: ['+net-income', '-discontinued-operations?'] },
    ],
  ),
  defineIncomeRow('discontinued-operations', 'Discontinued operations', null, 1, [
    'us-gaap:IncomeLossFromDiscontinuedOperationsNetOfTaxAttributableToReportingEntity',
    'us-gaap:IncomeLossFromDiscontinuedOperationsNetOfTax',
    'us-gaap:DiscontinuedOperationIncomeLossFromDiscontinuedOperationNetOfTax',
    'us-gaap:IncomeLossFromDiscontinuedOperationsNetOfTaxIncludingPortionAttributableToNoncontrollingInterest',
  ]),
  defineIncomeRow('net-income', 'Net income', null, 1, [
    'us-gaap:NetIncomeLoss',
    'us-gaap:ProfitLoss',
    'us-gaap:NetIncomeLossAvailableToCommonStockholdersBasic',
  ]),
  defineIncomeRow('dilution-adjustment', 'Dilution adjustment', null, 1, [
    {
      formula: [
        '+us-gaap:NetIncomeLossAvailableToCommonStockholdersDiluted',
        '-us-gaap:NetIncomeLossAvailableToCommonStockholdersBasic',
      ],
    },
  ]),
  defineIncomeRow('preferred-dividends', 'Preferred dividends', null, -1, [
    'us-gaap:PreferredStockDividendsIncomeStatementImpact',
    'us-gaap:PreferredStockDividendsAndOtherAdjustments',
    'us-gaap:DividendsPreferredStock',
  ]),
  defineIncomeRow(
    'diluted-net-income-available-to-common',
    'Diluted net income available to common stockholders',
    null,
    1,
    [
      'us-gaap:NetIncomeLossAvailableToCommonStockholdersDiluted',
      'us-gaap:NetIncomeLossAvailableToCommonStockholdersBasic',
      { formula: ['+net-income', '+preferred-dividends?'] },
    ],
  ),
  defineIncomeRow(
    'earnings-per-share-basic',
    'Basic earnings per share (basic EPS)',
    null,
    1,
    ['us-gaap:EarningsPerShareBasic', 'us-gaap:EarningsPerShareBasicAndDiluted'],
    { unit: 'per-share' },
  ),
  defineIncomeRow(
    'earnings-per-share-diluted',
    'Diluted earnings per share (diluted EPS)',
    null,
    1,
    ['us-gaap:EarningsPerShareDiluted', 'us-gaap:EarningsPerShareBasicAndDiluted'],
    { unit: 'per-share' },
  ),
  defineIncomeRow(
    'average-basic-shares-outstanding',
    'Average basic shares outstanding',
    null,
    1,
    [
      'us-gaap:WeightedAverageNumberOfSharesOutstandingBasic',
      'us-gaap:WeightedAverageNumberOfShareOutstandingBasicAndDiluted',
    ],
    { unit: 'shares' },
  ),
  // Last the basic count, for a period with no diluted count: XOM tags one weighted count from
  // 2014 (`WeightedAverageNumberOfSharesOutstandingBasic`, 4,305M for FY2025), TradingView's
  // diluted figure. Frames gate: financials.md, SEC statements.
  defineIncomeRow(
    'diluted-shares-outstanding',
    'Diluted shares outstanding',
    null,
    1,
    [
      'us-gaap:WeightedAverageNumberOfDilutedSharesOutstanding',
      'us-gaap:WeightedAverageNumberOfShareOutstandingBasicAndDiluted',
      'us-gaap:WeightedAverageNumberOfSharesOutstandingBasic',
    ],
    { unit: 'shares' },
  ),
  defineIncomeRow('ebitda', 'EBITDA', null, 1, [
    { formula: ['+operating-income', '+cash-flow-depreciation-amortization'] },
  ]),
  defineIncomeRow('ebit', 'EBIT', null, 1, [{ formula: ['+operating-income'] }]),
  defineIncomeRow('total-operating-expenses', 'Total operating expenses', null, -1, [
    { formula: ['+operating-income', '-total-revenue'] },
    'us-gaap:CostsAndExpenses',
    'us-gaap:BenefitsLossesAndExpenses',
  ]),
];

const BALANCE_ROWS: readonly StatementRowDefinition[] = [
  // The balance sheet balances: LEN's 10-Q filed 2026-10-02 tags only the right-hand total.
  defineBalanceRow('total-assets', 'Total assets', null, [
    'us-gaap:Assets',
    'us-gaap:LiabilitiesAndStockholdersEquity',
  ]),
  defineBalanceRow('total-current-assets', 'Total current assets', 'total-assets', [
    'us-gaap:AssetsCurrent',
  ]),
  defineBalanceRow(
    'cash-and-short-term-investments',
    'Cash and short term investments',
    'total-current-assets',
    [
      'us-gaap:CashCashEquivalentsAndShortTermInvestments',
      { formula: ['+cash-and-equivalents', '+short-term-investments?'] },
    ],
  ),
  defineBalanceRow('total-receivables', 'Total receivables, net', 'total-current-assets', [
    'us-gaap:ReceivablesNetCurrent',
    // AAPL shows vendor non-trade receivables as a second receivables line.
    {
      formula: ['+us-gaap:AccountsReceivableNetCurrent', '+us-gaap:NontradeReceivablesCurrent?'],
    },
    'us-gaap:AccountsNotesAndLoansReceivableNetCurrent',
  ]),
  defineBalanceRow('total-inventory', 'Total inventory', 'total-current-assets', [
    'us-gaap:InventoryNet',
    'us-gaap:InventoryNetOfAllowancesCustomerAdvancesAndProgressBillings',
    'us-gaap:RetailRelatedInventoryMerchandise',
    'us-gaap:EnergyRelatedInventory',
  ]),
  defineBalanceRow('other-current-assets', 'Other current assets', 'total-current-assets', [
    {
      formula: [
        '+total-current-assets',
        '-cash-and-short-term-investments?',
        '-total-receivables?',
        '-total-inventory?',
      ],
    },
  ]),
  // `NoncurrentAssets` is not this: it is long-lived assets by geography (AAPL tags PP&E there).
  defineBalanceRow('total-non-current-assets', 'Total non-current assets', 'total-assets', [
    'us-gaap:AssetsNoncurrent',
    { formula: ['+total-assets', '-total-current-assets'] },
  ]),
  defineBalanceRow(
    'net-property-plant-equipment',
    'Net property/plant/equipment',
    'total-non-current-assets',
    [
      'us-gaap:PropertyPlantAndEquipmentNet',
      'us-gaap:PropertyPlantAndEquipmentAndFinanceLeaseRightOfUseAssetAfterAccumulatedDepreciationAndAmortization',
      'us-gaap:PublicUtilitiesPropertyPlantAndEquipmentNet',
      'us-gaap:RealEstateInvestmentPropertyNet',
    ],
  ),
  defineBalanceRow('goodwill', 'Goodwill, net', 'total-non-current-assets', ['us-gaap:Goodwill']),
  defineBalanceRow('intangible-assets', 'Intangible assets, net', 'total-non-current-assets', [
    'us-gaap:IntangibleAssetsNetExcludingGoodwill',
    {
      formula: ['+us-gaap:FiniteLivedIntangibleAssetsNet?', '+indefinite-lived-intangibles?'],
    },
  ]),
  defineBalanceRow('long-term-investments', 'Long term investments', 'total-non-current-assets', [
    'us-gaap:LongTermInvestments',
    {
      formula: [
        '+long-term-securities?',
        '+us-gaap:EquityMethodInvestments?',
        '+us-gaap:OtherLongTermInvestments?',
      ],
    },
  ]),
  defineBalanceRow(
    'other-non-current-assets',
    'Other non-current assets',
    'total-non-current-assets',
    [
      {
        formula: [
          '+total-non-current-assets',
          '-net-property-plant-equipment?',
          '-goodwill?',
          '-intangible-assets?',
          '-long-term-investments?',
        ],
      },
    ],
  ),
  defineBalanceRow('total-liabilities', 'Total liabilities', null, [
    'us-gaap:Liabilities',
    // Mezzanine equity is neither liability nor equity; TradingView leaves it out of both.
    { formula: ['+total-liabilities-and-equity', '-total-equity', '-temporary-equity?'] },
  ]),
  defineBalanceRow('total-current-liabilities', 'Total current liabilities', 'total-liabilities', [
    'us-gaap:LiabilitiesCurrent',
  ]),
  defineBalanceRow('accounts-payable', 'Accounts payable', 'total-current-liabilities', [
    'us-gaap:AccountsPayableCurrent',
    'us-gaap:AccountsPayableTradeCurrent',
    'us-gaap:AccountsPayableAndAccruedLiabilitiesCurrent',
  ]),
  defineBalanceRow('short-term-debt', 'Short term debt', 'total-current-liabilities', [
    // `DebtCurrent` and the `…CapitalLeaseObligations…` totals already hold finance leases.
    { formula: ['+us-gaap:DebtCurrent', '+operating-lease-current?'] },
    {
      formula: [
        '+us-gaap:LongTermDebtAndCapitalLeaseObligationsCurrent',
        '+short-term-borrowings?',
        '+operating-lease-current?',
      ],
    },
    {
      formula: [
        '+us-gaap:LongTermDebtCurrent',
        '+short-term-borrowings?',
        '+operating-lease-current?',
        '+finance-lease-current?',
      ],
    },
    {
      formula: ['+short-term-borrowings', '+operating-lease-current?', '+finance-lease-current?'],
    },
    // META has no current debt, only current lease liabilities (FY2025: 2,213M + 308M).
    { formula: ['+current-lease-liabilities'] },
  ]),
  defineBalanceRow(
    'other-current-liabilities',
    'Other current liabilities',
    'total-current-liabilities',
    [
      {
        formula: ['+total-current-liabilities', '-accounts-payable?', '-short-term-debt?'],
      },
    ],
  ),
  defineBalanceRow(
    'total-non-current-liabilities',
    'Total non-current liabilities',
    'total-liabilities',
    [
      'us-gaap:LiabilitiesNoncurrent',
      { formula: ['+total-liabilities', '-total-current-liabilities'] },
    ],
  ),
  // A total is at least its parts. AAOI's `LongTermDebtNoncurrent` (0 at 2025-12-31) covers its bank
  // notes only, and its balance sheet shows 129,829,000 of convertible notes beside them; TradingView's
  // long-term debt is 177,222,000, the notes plus 47,393,000 of operating leases. Most filers' total
  // already holds the parts they tag, so it is kept. A filer with parts and no total stays unknown.
  defineBalanceRow(
    'long-term-debt',
    'Long term debt',
    'total-non-current-liabilities',
    [{ largest: ['reported-long-term-debt', 'long-term-notes-and-leases'] }],
    { requires: ['reported-long-term-debt'] },
  ),
  defineBalanceRow(
    'other-non-current-liabilities',
    'Other non-current liabilities',
    'total-non-current-liabilities',
    [{ formula: ['+total-non-current-liabilities', '-long-term-debt?'] }],
  ),
  defineBalanceRow('total-equity', 'Total equity', null, [
    'us-gaap:StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest',
    { formula: ['+us-gaap:StockholdersEquity', '+us-gaap:MinorityInterest?'] },
  ]),
  defineBalanceRow('common-equity', 'Common equity, total', 'total-equity', [
    { formula: ['+us-gaap:StockholdersEquity', '-us-gaap:PreferredStockValue?'] },
  ]),
  defineBalanceRow('minority-interest', 'Minority interest', 'total-equity', [
    'us-gaap:MinorityInterest',
  ]),
  defineBalanceRow(
    'total-liabilities-and-equity',
    "Total liabilities & shareholders' equities",
    null,
    ['us-gaap:LiabilitiesAndStockholdersEquity'],
  ),
  // Long-term debt is required: JPM tags its long-term debt outside us-gaap, and its short-term
  // borrowings alone (FY2025: 64,776M against TradingView's 979,666M) would read as its total.
  defineBalanceRow('total-debt', 'Total debt', null, [
    { formula: ['+short-term-debt?', '+long-term-debt'] },
  ]),
  defineBalanceRow('net-debt', 'Net debt', null, [
    { formula: ['+total-debt', '-cash-and-short-term-investments'] },
  ]),
];

const CASH_FLOW_ROWS: readonly StatementRowDefinition[] = [
  defineCashFlowRow(
    'cash-from-operating-activities',
    'Cash flow from operating activities',
    null,
    1,
    [
      'us-gaap:NetCashProvidedByUsedInOperatingActivities',
      'us-gaap:NetCashProvidedByUsedInOperatingActivitiesContinuingOperations',
    ],
  ),
  defineCashFlowRow(
    'cash-flow-net-income',
    'Net income (cash flow)',
    'cash-from-operating-activities',
    1,
    ['us-gaap:ProfitLoss', 'us-gaap:NetIncomeLoss'],
  ),
  defineCashFlowRow(
    'cash-flow-depreciation-amortization',
    'Depreciation and amortization',
    'cash-from-operating-activities',
    1,
    [
      {
        largest: [
          'us-gaap:DepreciationDepletionAndAmortization',
          'us-gaap:DepreciationAmortizationAndAccretionNet',
          'us-gaap:DepreciationAndAmortization',
        ],
      },
      { formula: ['+us-gaap:Depreciation', '+us-gaap:AmortizationOfIntangibleAssets?'] },
    ],
  ),
  defineCashFlowRow(
    'stock-based-compensation',
    'Stock-based compensation',
    'cash-from-operating-activities',
    1,
    ['us-gaap:ShareBasedCompensation', 'us-gaap:AllocatedShareBasedCompensationExpense'],
  ),
  // `IncreaseDecrease…` concepts are positive when the balance grows: a growing asset uses cash.
  defineCashFlowRow(
    'changes-in-working-capital',
    'Changes in working capital',
    'cash-from-operating-activities',
    -1,
    [
      'us-gaap:IncreaseDecreaseInOperatingCapital',
      {
        formula: [
          '-us-gaap:IncreaseDecreaseInAccountsReceivable?',
          '-us-gaap:IncreaseDecreaseInOtherReceivables?',
          '-us-gaap:IncreaseDecreaseInInventories?',
          '-us-gaap:IncreaseDecreaseInPrepaidDeferredExpenseAndOtherAssets?',
          '-us-gaap:IncreaseDecreaseInOtherCurrentAssets?',
          '-us-gaap:IncreaseDecreaseInOtherOperatingAssets?',
          '-us-gaap:IncreaseDecreaseInOtherOperatingCapitalNet?',
          '+payables-change?',
          '+us-gaap:IncreaseDecreaseInContractWithCustomerLiability?',
          '+us-gaap:IncreaseDecreaseInOtherCurrentLiabilities?',
          '+us-gaap:IncreaseDecreaseInOtherOperatingLiabilities?',
          '+us-gaap:IncreaseDecreaseInAccruedIncomeTaxesPayable?',
          '+us-gaap:IncreaseDecreaseInIncomeTaxes?',
        ],
      },
    ],
  ),
  defineCashFlowRow(
    'other-operating-activities',
    'Other operating activities',
    'cash-from-operating-activities',
    1,
    [
      {
        formula: [
          '+cash-from-operating-activities',
          '-cash-flow-net-income?',
          '-cash-flow-depreciation-amortization?',
          '-stock-based-compensation?',
          '-changes-in-working-capital?',
        ],
      },
    ],
  ),
  defineCashFlowRow(
    'cash-from-investing-activities',
    'Cash flow from investing activities',
    null,
    1,
    [
      'us-gaap:NetCashProvidedByUsedInInvestingActivities',
      'us-gaap:NetCashProvidedByUsedInInvestingActivitiesContinuingOperations',
    ],
  ),
  defineCashFlowRow(
    'capital-expenditures',
    'Capital expenditures',
    'cash-from-investing-activities',
    -1,
    [
      'us-gaap:PaymentsToAcquirePropertyPlantAndEquipment',
      'us-gaap:PaymentsToAcquireProductiveAssets',
      'us-gaap:PaymentsForCapitalImprovements',
      'us-gaap:PaymentsToAcquireOilAndGasPropertyAndEquipment',
      'us-gaap:PaymentsToAcquireOilAndGasProperty',
      'us-gaap:PaymentsToAcquireOtherPropertyPlantAndEquipment',
    ],
  ),
  defineCashFlowRow(
    'purchase-sale-of-investments',
    'Purchase/sale of investments',
    'cash-from-investing-activities',
    1,
    [
      {
        formula: [
          '-us-gaap:PaymentsToAcquireInvestments?',
          '-us-gaap:PaymentsToAcquireAvailableForSaleSecuritiesDebt?',
          '-us-gaap:PaymentsToAcquireMarketableSecurities?',
          '-us-gaap:PaymentsToAcquireShortTermInvestments?',
          '-us-gaap:PaymentsForProceedsFromInvestments?',
          '-us-gaap:PaymentsForProceedsFromShortTermInvestments?',
          '+us-gaap:ProceedsFromSaleMaturityAndCollectionsOfInvestments?',
          '+us-gaap:ProceedsFromMaturitiesPrepaymentsAndCallsOfAvailableForSaleSecurities?',
          '+us-gaap:ProceedsFromSaleOfAvailableForSaleSecuritiesDebt?',
          '+us-gaap:ProceedsFromSaleAndMaturityOfMarketableSecurities?',
          '+us-gaap:ProceedsFromSaleOfShortTermInvestments?',
        ],
      },
    ],
  ),
  defineCashFlowRow('acquisitions', 'Acquisitions', 'cash-from-investing-activities', -1, [
    'us-gaap:PaymentsToAcquireBusinessesNetOfCashAcquired',
    'us-gaap:PaymentsToAcquireBusinessesGross',
  ]),
  defineCashFlowRow(
    'other-investing-activities',
    'Other investing',
    'cash-from-investing-activities',
    1,
    [
      {
        formula: [
          '+cash-from-investing-activities',
          '-capital-expenditures?',
          '-purchase-sale-of-investments?',
          '-acquisitions?',
        ],
      },
    ],
  ),
  defineCashFlowRow(
    'cash-from-financing-activities',
    'Cash flow from financing activities',
    null,
    1,
    [
      'us-gaap:NetCashProvidedByUsedInFinancingActivities',
      'us-gaap:NetCashProvidedByUsedInFinancingActivitiesContinuingOperations',
    ],
  ),
  defineCashFlowRow(
    'debt-issuance-retirement',
    'Issuance/retirement of debt, net',
    'cash-from-financing-activities',
    1,
    [
      'us-gaap:ProceedsFromRepaymentsOfDebt',
      {
        formula: [
          '+debt-proceeds?',
          '-debt-repayments?',
          '+us-gaap:ProceedsFromRepaymentsOfShortTermDebt?',
          '+us-gaap:ProceedsFromRepaymentsOfCommercialPaper?',
          '+us-gaap:ProceedsFromRepaymentsOfLongTermDebtAndCapitalSecurities?',
        ],
      },
    ],
  ),
  defineCashFlowRow(
    'stock-issuance-retirement',
    'Issuance/retirement of stock, net',
    'cash-from-financing-activities',
    1,
    [
      {
        formula: [
          '+us-gaap:ProceedsFromIssuanceOfCommonStock?',
          '+us-gaap:ProceedsFromStockOptionsExercised?',
          '+us-gaap:ProceedsFromIssuanceOfSharesUnderIncentiveAndShareBasedCompensationPlans?',
          '+us-gaap:ProceedsFromIssuanceOfPreferredStockAndPreferenceStock?',
          '-stock-repurchases?',
        ],
      },
    ],
  ),
  // GE tags only `PaymentsOfOrdinaryDividends`, and DUK has since FY2023.
  defineCashFlowRow('dividends-paid', 'Dividends paid', 'cash-from-financing-activities', -1, [
    'us-gaap:PaymentsOfDividends',
    'us-gaap:PaymentsOfOrdinaryDividends',
    {
      formula: [
        '-us-gaap:PaymentsOfDividendsCommonStock?',
        '-us-gaap:PaymentsOfDividendsPreferredStockAndPreferenceStock?',
      ],
    },
  ]),
  defineCashFlowRow(
    'other-financing-activities',
    'Other financing',
    'cash-from-financing-activities',
    1,
    [
      {
        formula: [
          '+cash-from-financing-activities',
          '-debt-issuance-retirement?',
          '-stock-issuance-retirement?',
          '-dividends-paid?',
        ],
      },
    ],
  ),
  // TradingView counts the capex of a filer that never tags one as zero: VKTX's free cash flow is
  // its operating cash flow. Only a filer with current assets gets that: TradingView rearranges
  // the operating cash flow of a bank or a business development company (JPM 2024: 79.41 B there,
  // −42.01 B filed), and a balance sheet without a current/non-current split marks them. A capex
  // missing from some periods only is more often an untagged one, so those periods stay empty
  // rather than overstate free cash flow.
  defineCashFlowRow('free-cash-flow', 'Free cash flow', null, 1, [
    { formula: ['+cash-from-operating-activities', '+capital-expenditures'] },
    {
      formula: ['+cash-from-operating-activities'],
      whenRowEmpty: 'capital-expenditures',
      whenRowFilled: 'total-current-assets',
    },
  ]),
];

const HELPER_ROWS: readonly StatementRowDefinition[] = [
  // The two pretax concepts `pretax-income` reads first, for `equity-in-earnings`.
  defineIncomeRow(
    'pretax-income-including-equity-method',
    'Pretax income including equity in earnings',
    null,
    1,
    [
      'us-gaap:IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest',
    ],
    { hidden: true },
  ),
  defineIncomeRow(
    'pretax-income-excluding-equity-method',
    'Pretax income excluding equity in earnings',
    null,
    1,
    [
      'us-gaap:IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments',
    ],
    { hidden: true },
  ),
  defineBalanceRow(
    'cash-and-equivalents',
    'Cash and equivalents',
    null,
    [
      'us-gaap:CashAndCashEquivalentsAtCarryingValue',
      'us-gaap:Cash',
      'us-gaap:CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
    ],
    { hidden: true },
  ),
  defineBalanceRow(
    'short-term-investments',
    'Short term investments',
    null,
    [
      'us-gaap:ShortTermInvestments',
      'us-gaap:MarketableSecuritiesCurrent',
      'us-gaap:AvailableForSaleSecuritiesDebtSecuritiesCurrent',
      'us-gaap:OtherShortTermInvestments',
      // Debt and equity securities as two current lines (NVDA's 10-Qs from FY2027 Q1: 34,143M and
      // 42,783M at 2026-07-26). `EquitySecuritiesFvNi` is the current part in the taxonomy and
      // holds no debt securities, so adding it counts nothing twice. Read only after the totals
      // above, which can include the equity part. As TradingView: NVDA's cash and short-term
      // investments 62,556M (FY2026) and 99,369M (2027-Q2), Xencor's 547.733M and 456.452M.
      {
        formula: ['+us-gaap:DebtSecuritiesCurrent', '+us-gaap:EquitySecuritiesFvNi?'],
        sameFiling: true,
      },
    ],
    { hidden: true },
  ),
  defineBalanceRow(
    'long-term-securities',
    'Long term securities',
    null,
    [
      'us-gaap:MarketableSecuritiesNoncurrent',
      'us-gaap:AvailableForSaleSecuritiesDebtSecuritiesNoncurrent',
    ],
    { hidden: true },
  ),
  // KO tags its trademarks (12,531M at 2025-12-31) as `IndefiniteLivedTrademarks` and no total.
  // Trademarks are a part of the total in the taxonomy: a filer tagging both reads the total alone.
  defineBalanceRow(
    'indefinite-lived-intangibles',
    'Indefinite-lived intangible assets',
    null,
    [
      'us-gaap:IndefiniteLivedIntangibleAssetsExcludingGoodwill',
      'us-gaap:IndefiniteLivedTrademarks',
    ],
    { hidden: true },
  ),
  defineBalanceRow(
    'temporary-equity',
    'Temporary equity',
    null,
    [
      'us-gaap:TemporaryEquityCarryingAmountIncludingPortionAttributableToNoncontrollingInterests',
      'us-gaap:RedeemableNoncontrollingInterestEquityCarryingAmount',
      'us-gaap:TemporaryEquityCarryingAmountAttributableToParent',
    ],
    { hidden: true },
  ),
  // The long-term debt total the filer tags, for `long-term-debt`.
  defineBalanceRow(
    'reported-long-term-debt',
    'Reported long term debt',
    null,
    [
      {
        formula: [
          '+us-gaap:LongTermDebtAndCapitalLeaseObligations',
          '+operating-lease-non-current?',
        ],
      },
      {
        formula: [
          '+us-gaap:LongTermDebtNoncurrent',
          '+operating-lease-non-current?',
          '+finance-lease-non-current?',
        ],
      },
      // A combined total (PGR) or a total including the current part: take the current part out.
      {
        formula: [
          '+us-gaap:DebtLongtermAndShorttermCombinedAmount',
          '-us-gaap:LongTermDebtCurrent?',
          '+operating-lease-non-current?',
          '+finance-lease-non-current?',
        ],
      },
      {
        formula: [
          '+us-gaap:LongTermDebt',
          '-us-gaap:LongTermDebtCurrent?',
          '+operating-lease-non-current?',
          '+finance-lease-non-current?',
        ],
      },
      {
        formula: [
          '+us-gaap:LongTermNotesPayable',
          '+operating-lease-non-current?',
          '+finance-lease-non-current?',
        ],
      },
      {
        formula: [
          '+us-gaap:NotesPayable',
          '+operating-lease-non-current?',
          '+finance-lease-non-current?',
        ],
      },
      // No leases-only fallback: BRK and JPM tag their debt outside us-gaap, and their lease
      // liabilities alone would show as a small debt instead of an unknown one.
    ],
    { hidden: true },
  ),
  defineBalanceRow(
    'long-term-notes-and-leases',
    'Long-term notes and lease liabilities',
    null,
    [
      {
        formula: [
          '+long-term-notes',
          '+operating-lease-non-current?',
          '+finance-lease-non-current?',
        ],
      },
    ],
    { hidden: true },
  ),
  // The parts of `LongTermNotesPayable` in the us-gaap 2025 classified balance sheet.
  defineBalanceRow(
    'long-term-notes',
    'Long-term notes payable',
    null,
    [
      {
        formula: [
          '+convertible-notes-non-current?',
          '+us-gaap:NotesPayableToBankNoncurrent?',
          '+us-gaap:SeniorLongTermNotes?',
          '+us-gaap:MediumtermNotesNoncurrent?',
          '+us-gaap:JuniorSubordinatedLongTermNotes?',
          '+us-gaap:OtherLongTermNotesPayable?',
        ],
      },
    ],
    { hidden: true },
  ),
  // `ConvertibleDebtNoncurrent` names the same notes outside `LongTermNotesPayable`: CYRX tags
  // 406,708,000 under both at 2022-12-31 (10-K filed 2024-03-13), so the first one tagged counts.
  defineBalanceRow(
    'convertible-notes-non-current',
    'Convertible notes, non-current',
    null,
    ['us-gaap:ConvertibleLongTermNotesPayable', 'us-gaap:ConvertibleDebtNoncurrent'],
    { hidden: true },
  ),
  // `ShortTermBorrowings` is the total of the others when tagged: BF's 68M at 2026-04-30 is its
  // commercial paper, and KO's 3,307M for 2021 is 2,462M of paper plus 845M of other borrowings.
  // `NotesPayableCurrent` comes last, never added to them: FUL tags one amount under it and
  // `ShortTermBankLoansAndNotesPayable`. SNA tags only it (16.2M at 2026-01-03), which makes its
  // total debt TradingView's 1,293.3M.
  defineBalanceRow(
    'short-term-borrowings',
    'Short term borrowings',
    null,
    [
      'us-gaap:ShortTermBorrowings',
      {
        formula: [
          '+us-gaap:CommercialPaper?',
          '+us-gaap:OtherShortTermBorrowings?',
          '+us-gaap:LinesOfCreditCurrent?',
          '+us-gaap:ShortTermBankLoansAndNotesPayable?',
        ],
      },
      { formula: ['+notes-payable-current'] },
    ],
    { hidden: true },
  ),
  // Notes payable that `short-term-debt` does not already count as `LongTermDebtCurrent`: EBS tags
  // its 957.3M at 2022-12-31 under both, and TradingView's short term debt holds it once.
  defineBalanceRow(
    'notes-payable-current',
    'Notes payable, current',
    null,
    ['us-gaap:NotesPayableCurrent'],
    { hidden: true, distinctFrom: ['long-term-debt-current'] },
  ),
  defineBalanceRow(
    'long-term-debt-current',
    'Current portion of long term debt',
    null,
    ['us-gaap:LongTermDebtCurrent'],
    { hidden: true },
  ),
  // Only beside a known long-term debt: BRK's lease liabilities alone are not its debt.
  defineBalanceRow(
    'current-lease-liabilities',
    'Lease liabilities, current',
    null,
    [{ formula: ['+operating-lease-current?', '+finance-lease-current?'] }],
    { hidden: true, requires: ['long-term-debt'] },
  ),
  // MSFT tags only the total and the non-current part of its lease liabilities.
  defineBalanceRow(
    'operating-lease-current',
    'Operating lease liabilities, current',
    null,
    [
      'us-gaap:OperatingLeaseLiabilityCurrent',
      {
        formula: ['+us-gaap:OperatingLeaseLiability', '-us-gaap:OperatingLeaseLiabilityNoncurrent'],
      },
    ],
    { hidden: true },
  ),
  defineBalanceRow(
    'operating-lease-non-current',
    'Operating lease liabilities, non-current',
    null,
    [
      'us-gaap:OperatingLeaseLiabilityNoncurrent',
      { formula: ['+us-gaap:OperatingLeaseLiability', '-operating-lease-current?'] },
    ],
    { hidden: true },
  ),
  defineBalanceRow(
    'finance-lease-current',
    'Finance lease liabilities, current',
    null,
    [
      'us-gaap:FinanceLeaseLiabilityCurrent',
      { formula: ['+us-gaap:FinanceLeaseLiability', '-us-gaap:FinanceLeaseLiabilityNoncurrent'] },
    ],
    { hidden: true },
  ),
  defineBalanceRow(
    'finance-lease-non-current',
    'Finance lease liabilities, non-current',
    null,
    [
      'us-gaap:FinanceLeaseLiabilityNoncurrent',
      { formula: ['+us-gaap:FinanceLeaseLiability', '-finance-lease-current?'] },
    ],
    { hidden: true },
  ),
  defineCashFlowRow(
    'payables-change',
    'Change in payables and accruals',
    null,
    1,
    [
      'us-gaap:IncreaseDecreaseInAccountsPayableAndAccruedLiabilities',
      {
        formula: [
          '+us-gaap:IncreaseDecreaseInAccountsPayable?',
          '+us-gaap:IncreaseDecreaseInAccruedLiabilities?',
        ],
      },
    ],
    { hidden: true },
  ),
  defineCashFlowRow(
    'debt-proceeds',
    'Proceeds from debt',
    null,
    1,
    [
      'us-gaap:ProceedsFromIssuanceOfDebt',
      {
        formula: [
          '+us-gaap:ProceedsFromIssuanceOfLongTermDebt?',
          '+us-gaap:ProceedsFromIssuanceOfSeniorLongTermDebt?',
          '+us-gaap:ProceedsFromConvertibleDebt?',
          '+us-gaap:ProceedsFromBankDebt?',
          '+us-gaap:ProceedsFromLinesOfCredit?',
          '+us-gaap:ProceedsFromShortTermDebt?',
          '+us-gaap:ProceedsFromIssuanceOfCommercialPaper?',
        ],
      },
    ],
    { hidden: true },
  ),
  defineCashFlowRow(
    'debt-repayments',
    'Repayments of debt',
    null,
    1,
    [
      'us-gaap:RepaymentsOfDebt',
      {
        formula: [
          '+us-gaap:RepaymentsOfLongTermDebt?',
          '+us-gaap:RepaymentsOfSeniorDebt?',
          '+us-gaap:RepaymentsOfConvertibleDebt?',
          '+us-gaap:RepaymentsOfBankDebt?',
          '+us-gaap:RepaymentsOfLinesOfCredit?',
          '+us-gaap:RepaymentsOfShortTermDebt?',
          '+us-gaap:RepaymentsOfCommercialPaper?',
          '+us-gaap:FinanceLeasePrincipalPayments?',
        ],
      },
    ],
    { hidden: true },
  ),
  defineCashFlowRow(
    'stock-repurchases',
    'Repurchases of stock',
    null,
    1,
    [
      'us-gaap:PaymentsForRepurchaseOfEquity',
      {
        formula: [
          '+us-gaap:PaymentsForRepurchaseOfCommonStock?',
          '+us-gaap:PaymentsForRepurchaseOfPreferredStockAndPreferenceStock?',
        ],
      },
    ],
    { hidden: true },
  ),
];

/** Every row in document order, helper rows last. */
export const STATEMENT_ROW_DEFINITIONS: readonly StatementRowDefinition[] = [
  ...INCOME_ROWS,
  ...BALANCE_ROWS,
  ...CASH_FLOW_ROWS,
  ...HELPER_ROWS,
];

// ---------------------------------------------------------------------------------------------
// TradingView's banking template
// ---------------------------------------------------------------------------------------------

const defineBankRow = (
  statement: StatementKind,
  id: string,
  label: string,
  parentId: string | null,
  sources: readonly RowSource[],
  extra: Partial<StatementRowDefinition> = {},
): StatementRowDefinition => ({
  id,
  label,
  parentId,
  statement,
  unit: 'currency',
  sign: 1,
  sources,
  ...extra,
});

/** A bank row that shows an industrial statement row's own figures. */
const sameAs = (rowId: string): readonly RowSource[] => [{ formula: [`+${rowId}`] }];

type BankRowFactory = (
  id: string,
  label: string,
  parentId: string | null,
  sources: readonly RowSource[],
  extra?: Partial<StatementRowDefinition>,
) => StatementRowDefinition;

const bankIncome: BankRowFactory = (...args) => defineBankRow('income', ...args);
const bankBalance: BankRowFactory = (...args) => defineBankRow('balance', ...args);
const bankCashFlow: BankRowFactory = (...args) => defineBankRow('cash-flow', ...args);

/**
 * TradingView's banking statements (`fundViewMode` `banking` in its
 * `/financial/fundamentals_config_v2/`, as NYSE:JPM's in-chart Statements draw them on
 * 2026-11-01): labels, order and parents verbatim, 50 income, 81 balance sheet and 43 cash-flow
 * rows. A row reads a us-gaap concept, an industrial statement row by id (`sameAs`: pretax income,
 * net income, the cash-flow totals), or a formula over both.
 *
 * The concept test, run on the sample (JPM, BAC, WFC, C, GS, MS, USB, PNC and FITB against
 * TradingView's `_fy_h` histories, 2021-2025, or the full history for a concept with no figure
 * there): a breakdown row of the income statement or the balance sheet reads a concept only if, on
 * no sampled bank it feeds, most of the years it supplies miss TradingView's figure in kind
 * (TradingView 0.00 against a filed figure, the opposite sign, or a gap over 10%). A concept that
 * does is another line on that bank and is not read (LitigationSettlementExpense on MS,
 * InterestAndDividendIncomeSecurities on USB, PNC and FITB), even where it is TradingView's figure
 * on other banks. Smaller or rarer misses are FactSet restating the same line: the concept stays
 * and financials.md lists them (Banking template figures). TradingView's top-level rows keep the
 * filer's total (non-interest income and expense, the provision) and the cash-flow lines the filed
 * lines FactSet rearranges, as the industrial rows do: its Non-interest income leaves out items it
 * calls unusual (JPM 2024: 84.75 B there, 84.97 B filed), so Net revenue, Total revenue and Net
 * operating profit differ by them. Net interest income and interest income equal TradingView's in
 * all 45 bank-years of the sample; non-interest income in 1. Rows no concept passes have no source
 * and stay empty.
 *
 * Rows TradingView's template has no quarterly field for are `annualOnly`, so the Quarterly
 * tables leave them out as TradingView's do: 1 income, 17 balance sheet and 1 cash-flow row.
 *
 * Built after the industrial rows, on their periods, from concepts that never vote in the
 * calendar, the splits or the period list (`normalize-company-facts.ts`): the statements are the
 * same with or without them. Written to `bankStatements` only for a filer whose
 * `BANK_TEMPLATE_ANCHOR_ROW_IDS` each have a value.
 */
const BANK_TEMPLATE_ROWS: readonly StatementRowDefinition[] = [
  bankIncome('bank-net-revenue', 'Net revenue', null, [
    { formula: ['+bank-net-interest-income', '+bank-non-interest-income'] },
    'us-gaap:RevenuesNetOfInterestExpense',
  ]),
  bankIncome('bank-net-interest-income', 'Net interest income', null, [
    'us-gaap:InterestIncomeExpenseNet',
    { formula: ['+bank-interest-income', '+bank-interest-expense'] },
  ]),
  // MS tags its interest income twice: 54.13 B in total and 5.16 B as `InterestIncomeOperating`.
  bankIncome('bank-interest-income', 'Interest income', 'bank-net-interest-income', [
    'us-gaap:InterestAndDividendIncomeOperating',
    'us-gaap:InterestIncomeOperating',
  ]),
  bankIncome('bank-interest-income-loans', 'Interest Income - loans', 'bank-interest-income', [
    'us-gaap:InterestAndFeeIncomeLoansAndLeases',
  ]),
  // The concept test refuses the breakdown's concepts. Resale interest: JPM's 18.30 B against
  // 27.51 B (2024, TradingView adds its securities-borrowed interest), WFC's 4.02 B against 0.00.
  // Securities interest: USB's, PNC's and FITB's billions against 0.00 in every year. Deposits with
  // banks: WFC's 9.18 B against 0.00 (2024).
  bankIncome(
    'bank-interest-income-interbank',
    'Interest Income - interbank & repos',
    'bank-interest-income',
    [],
  ),
  bankIncome(
    'bank-interest-income-securities',
    'Interest Income - investment securities',
    'bank-interest-income',
    [],
  ),
  bankIncome(
    'bank-interest-income-deposits',
    'Interest Income - deposits with banks',
    'bank-interest-income',
    [],
  ),
  bankIncome('bank-interest-income-other', 'Other interest income', 'bank-interest-income', [
    {
      formula: [
        '+bank-interest-income',
        '-bank-interest-income-loans?',
        '-bank-interest-income-interbank?',
        '-bank-interest-income-securities?',
        '-bank-interest-income-deposits?',
      ],
    },
  ]),
  bankIncome(
    'bank-interest-expense',
    'Interest expense',
    'bank-net-interest-income',
    ['us-gaap:InterestExpenseOperating', 'us-gaap:InterestExpense'],
    { sign: -1 },
  ),
  bankIncome(
    'bank-interest-expense-deposits',
    'Interest expense - deposits',
    'bank-interest-expense',
    ['us-gaap:InterestExpenseDeposits'],
    { sign: -1 },
  ),
  bankIncome(
    'bank-interest-expense-interbank',
    'Interest expense - interbank funds',
    'bank-interest-expense',
    ['us-gaap:InterestExpenseFederalFundsPurchasedAndSecuritiesSoldUnderAgreementsToRepurchase'],
    { sign: -1 },
  ),
  bankIncome('bank-interest-expense-other', 'Other interest expense', 'bank-interest-expense', [
    {
      formula: [
        '+bank-interest-expense',
        '-bank-interest-expense-deposits?',
        '-bank-interest-expense-interbank?',
      ],
    },
  ]),
  bankIncome('bank-non-interest-income', 'Non-interest income', null, [
    'us-gaap:NoninterestIncome',
  ]),
  // TradingView's realized gains are not the securities line on WFC, C, GS and MS (C 2024 −323 M
  // against +328 M, GS 2021 187 M against 9.98 B) and 0.00 on BAC, so none of the securities gain
  // concepts is read.
  bankIncome(
    'bank-realized-gains',
    'Realized gains (losses) on securities',
    'bank-non-interest-income',
    [],
  ),
  // Trading gains: BAC, WFC and MS mostly TradingView's, JPM 24.72 B against 24.79 B (2024).
  // Principal transactions are refused: C's 11.11 B against 6.04 B in every year.
  bankIncome('bank-trading-account-income', 'Trading account income', 'bank-non-interest-income', [
    'us-gaap:TradingGainsLosses',
  ]),
  bankIncome(
    'bank-foreign-exchange-income',
    'Foreign exchange income',
    'bank-non-interest-income',
    [],
  ),
  // The trust and fee concepts were last tagged in 2014-2017 and miss TradingView in every year
  // (WFC's trust 14.28 B against 3.39 B, JPM's fees 4.11 B against 33.32 B, 2014).
  bankIncome('bank-trust-income', 'Trust income', 'bank-non-interest-income', []),
  bankIncome(
    'bank-fee-commission-income',
    'Fee & commission Income',
    'bank-non-interest-income',
    [],
  ),
  bankIncome('bank-investment-income', 'Investment income', 'bank-non-interest-income', []),
  // The filer's "other" lines are refused: BAC's −1.81 B against 78 M (2021), FITB's 20 M against
  // 72 M (2024); JPM's never matched (12.46 B against 11.99 B, 2024).
  bankIncome(
    'bank-other-operating-income',
    'Other operating income',
    'bank-non-interest-income',
    [],
  ),
  // BAC, C and PNC tag only the loans' credit loss expense.
  bankIncome(
    'bank-provision',
    'Provision for credit losses',
    null,
    [
      'us-gaap:ProvisionForLoanLeaseAndOtherLosses',
      'us-gaap:ProvisionForLoanAndLeaseLosses',
      'us-gaap:FinancingReceivableExcludingAccruedInterestCreditLossExpenseReversal',
    ],
    { sign: -1 },
  ),
  bankIncome('bank-net-revenue-after-provisions', 'Net revenue after provisions', null, [
    { formula: ['+bank-net-revenue', '+bank-provision'] },
  ]),
  bankIncome(
    'bank-non-interest-expense',
    'Non-interest expense',
    null,
    ['us-gaap:NoninterestExpense'],
    { sign: -1 },
  ),
  bankIncome(
    'bank-labor-expense',
    'Labor & related expense',
    'bank-non-interest-expense',
    ['us-gaap:LaborAndRelatedExpense'],
    { sign: -1 },
  ),
  // Occupancy is TradingView's equipment expense on JPM, C, GS and MS but not on BAC, WFC, USB, PNC
  // or FITB (BAC 7.29 B against 5.18 B, PNC 0.95 B against 1.57 B, 2024), so it is not read.
  bankIncome('bank-equipment-expense', 'Equipment expense', 'bank-non-interest-expense', []),
  bankIncome(
    'bank-operating-provisions',
    'Litigation & other operating provisions',
    'bank-non-interest-expense',
    [],
  ),
  bankIncome(
    'bank-non-income-taxes',
    'Taxes other than income taxes',
    'bank-non-interest-expense',
    ['us-gaap:TaxesExcludingIncomeAndExciseTaxes'],
    { sign: -1 },
  ),
  bankIncome(
    'bank-depreciation-amortization',
    'Depreciation and amortization',
    'bank-non-interest-expense',
    [{ formula: ['-cash-flow-depreciation-amortization'] }],
  ),
  bankIncome(
    'bank-other-operating-expenses',
    'Other operating expenses',
    'bank-non-interest-expense',
    [
      {
        formula: [
          '+bank-non-interest-expense',
          '-bank-labor-expense?',
          '-bank-equipment-expense?',
          '-bank-operating-provisions?',
          '-bank-non-income-taxes?',
          '-bank-depreciation-amortization?',
        ],
      },
    ],
  ),
  bankIncome('bank-net-operating-profit', 'Net operating profit', null, [
    { formula: ['+bank-net-revenue-after-provisions', '+bank-non-interest-expense'] },
  ]),
  bankIncome('bank-non-operating-income', 'Non-operating income (expense)', null, [
    { formula: ['+pretax-income', '-bank-net-operating-profit'] },
  ]),
  bankIncome(
    'bank-miscellaneous-non-operating-expense',
    'Miscellaneous non-operating expense',
    'bank-non-operating-income',
    [],
  ),
  bankIncome(
    'bank-equity-in-earnings-of-affiliates',
    'Equity in earnings of affiliates',
    'bank-non-operating-income',
    sameAs('pretax-equity-in-earnings'),
  ),
  bankIncome('bank-unusual-income-expense', 'Unusual income/expense', null, []),
  bankIncome('bank-pretax-income', 'Pretax income', null, sameAs('pretax-income')),
  bankIncome('bank-income-tax', 'Income tax expense', null, sameAs('taxes')),
  // Before non-controlling interests, as TradingView's row (MS 2024 13.53 B, WFC 2023 19.03 B;
  // 44 of the sample's 45 bank-years). The industrial row is the attributable figure, and
  // `ProfitLoss` includes discontinued operations.
  bankIncome(
    'bank-income-from-continuing-operations',
    'Net income from continuing operations',
    null,
    [
      'us-gaap:IncomeLossFromContinuingOperationsIncludingPortionAttributableToNoncontrollingInterest',
      { formula: ['+us-gaap:ProfitLoss', '-bank-discontinued-operations?'] },
      ...sameAs('net-income-before-discontinued-operations'),
    ],
  ),
  bankIncome(
    'bank-discontinued-operations',
    'Discontinued operations',
    null,
    sameAs('discontinued-operations'),
  ),
  bankIncome('bank-equity-in-earnings', 'Equity in earnings', null, sameAs('equity-in-earnings')),
  bankIncome(
    'bank-non-controlling-interest',
    'Non-controlling/minority interest',
    null,
    sameAs('non-controlling-interest'),
  ),
  // The earnings allocated to participating securities (unvested share awards), which
  // TradingView takes out of Net income here: JPM 2021-2025 −231, −189, −291, −344 and −268 M,
  // USB's undistributed share −38 to −47 M, PNC's −27 to −43 M, each TradingView's figure.
  bankIncome(
    'bank-after-tax-other-income',
    'After tax other income/expense',
    null,
    [
      'us-gaap:ParticipatingSecuritiesDistributedAndUndistributedEarningsLossBasic',
      'us-gaap:UndistributedEarningsLossAllocatedToParticipatingSecuritiesBasic',
    ],
    { sign: -1 },
  ),
  // JPM 2024: 58.471 − 0.344 = 58.13 B, TradingView's; the filed net income stays on the industrial
  // rows, which Statistics and the Overview read.
  bankIncome('bank-net-income', 'Net income', null, [
    { formula: ['+net-income', '+bank-after-tax-other-income?'] },
  ]),
  bankIncome('bank-total-revenue', 'Total revenue', null, [
    { formula: ['+bank-interest-income', '+bank-non-interest-income'] },
  ]),
  bankIncome(
    'bank-dilution-adjustment',
    'Dilution adjustment',
    null,
    sameAs('dilution-adjustment'),
  ),
  // The banking template prints preferred dividends positive (JPM 2024: 1.26 B).
  bankIncome('bank-preferred-dividends', 'Preferred dividends', null, [
    { formula: ['-preferred-dividends'] },
  ]),
  bankIncome(
    'bank-diluted-net-income-available-to-common',
    'Diluted net income available to common stockholders',
    null,
    sameAs('diluted-net-income-available-to-common'),
  ),
  bankIncome(
    'bank-earnings-per-share-basic',
    'Basic EPS',
    null,
    sameAs('earnings-per-share-basic'),
    { unit: 'per-share' },
  ),
  bankIncome(
    'bank-earnings-per-share-diluted',
    'Diluted EPS',
    null,
    sameAs('earnings-per-share-diluted'),
    { unit: 'per-share' },
  ),
  bankIncome(
    'bank-average-basic-shares-outstanding',
    'Average basic shares outstanding',
    null,
    sameAs('average-basic-shares-outstanding'),
    { unit: 'shares' },
  ),
  bankIncome(
    'bank-diluted-shares-outstanding',
    'Diluted shares outstanding',
    null,
    sameAs('diluted-shares-outstanding'),
    { unit: 'shares' },
  ),

  bankBalance('bank-total-assets', 'Total assets', null, sameAs('total-assets')),
  // TradingView's cash & due is not the filed cash and due from banks on JPM, BAC and C (JPM 2024
  // 49.47 B against 23.37 B), so it is not read.
  bankBalance('bank-cash-due-from-banks', 'Total cash & due from banks', 'bank-total-assets', []),
  bankBalance(
    'bank-investment-securities',
    'Investment securities and trading assets',
    'bank-total-assets',
    [],
  ),
  bankBalance(
    'bank-trading-account-securities',
    'Trading account securities',
    'bank-investment-securities',
    [],
  ),
  // TradingView's figure is the resale agreements plus the securities borrowed (JPM 2024-12-31:
  // 295.00 B and 219.55 B, 514.55 B; GS 205.70 B and 178.77 B, 384.47 B in 2021). It splits them
  // differently by bank: the securities borrowed are JPM's resale line, while GS's and MS's resale
  // line is both (GS 384.47 B), so that line reads no concept. The fed funds fallback is C's 20 M
  // against TradingView's 257.04 B (2013).
  bankBalance(
    'bank-interbank-placements',
    'Interbank placements & reverse repos',
    'bank-investment-securities',
    [{ formula: ['+bank-federal-funds-sold?', '+us-gaap:SecuritiesBorrowed?'] }],
  ),
  bankBalance('bank-federal-funds-sold', 'Federal funds sold', 'bank-interbank-placements', [
    'us-gaap:FederalFundsSoldAndSecuritiesPurchasedUnderAgreementsToResell',
  ]),
  bankBalance(
    'bank-securities-bought-under-resale',
    'Securities bought under resale agreements',
    'bank-interbank-placements',
    [],
  ),
  bankBalance('bank-treasury-securities', 'Treasury securities', 'bank-investment-securities', []),
  bankBalance(
    'bank-federal-agency-securities',
    'Federal agency securities',
    'bank-investment-securities',
    [],
  ),
  bankBalance(
    'bank-state-municipal-securities',
    'State & municipal securities',
    'bank-investment-securities',
    [],
  ),
  bankBalance(
    'bank-mortgage-backed-securities',
    'Mortgage backed securities',
    'bank-investment-securities',
    [],
  ),
  bankBalance('bank-other-securities', 'Other securities', 'bank-investment-securities', []),
  bankBalance('bank-other-investments', 'Other investments', 'bank-investment-securities', []),
  bankBalance('bank-net-loans', 'Net loans', 'bank-total-assets', [
    'us-gaap:LoansAndLeasesReceivableNetReportedAmount',
    'us-gaap:FinancingReceivableExcludingAccruedInterestAfterAllowanceForCreditLoss',
  ]),
  bankBalance('bank-gross-loans', 'Gross loans', 'bank-net-loans', [
    { formula: ['+bank-net-loans', '-bank-loan-loss-allowance'] },
  ]),
  bankBalance(
    'bank-commercial-industrial-loans',
    'Commercial & industrial loans',
    'bank-gross-loans',
    [],
  ),
  bankBalance('bank-consumer-loans', 'Consumer loans', 'bank-gross-loans', []),
  bankBalance('bank-interbank-loans', 'Interbank loans', 'bank-gross-loans', []),
  bankBalance('bank-mortgage-loans', 'Real estate mortgage loans', 'bank-gross-loans', []),
  bankBalance('bank-lease-financing-loans', 'Lease financing loans', 'bank-gross-loans', []),
  bankBalance('bank-foreign-loans', 'Loans to foreign borrowers', 'bank-gross-loans', []),
  bankBalance('bank-broker-loans', 'Broker & financial institution loans', 'bank-gross-loans', []),
  bankBalance('bank-other-loans', 'Unspecified/Other loans', 'bank-gross-loans', []),
  bankBalance('bank-unearned-income', 'Unearned income on loans', 'bank-gross-loans', []),
  bankBalance(
    'bank-loan-loss-allowance',
    'Allowance for credit losses',
    'bank-net-loans',
    // WFC's `FinancingReceivableAllowanceForCreditLosses` holds its lending commitments too (13.79 B
    // against TradingView's 12.49 B, 2021), so that one is not read.
    [
      'us-gaap:FinancingReceivableAllowanceForCreditLossExcludingAccruedInterest',
      'us-gaap:LoansAndLeasesReceivableAllowance',
    ],
    { sign: -1 },
  ),
  bankBalance(
    'bank-unconsolidated-investments',
    'Investments in unconsolidated subsidiaries',
    'bank-total-assets',
    ['us-gaap:EquityMethodInvestments'],
  ),
  bankBalance(
    'bank-customer-acceptances',
    'Customer liability on acceptances',
    'bank-total-assets',
    [],
  ),
  bankBalance('bank-real-estate-assets', 'Real estate assets', 'bank-total-assets', []),
  bankBalance(
    'bank-net-property-plant-equipment',
    'Net property/plant/equipment',
    'bank-total-assets',
    sameAs('net-property-plant-equipment'),
  ),
  // Interest receivable is 0.00 on TradingView for MS (4.21 B filed, 2023); the net deferred tax
  // assets are BAC's 23.33 B against 16.36 B (2024). Neither is read.
  bankBalance('bank-interest-receivables', 'Interest receivables', 'bank-total-assets', []),
  bankBalance('bank-deferred-tax-assets', 'Deferred tax assets', 'bank-total-assets', []),
  bankBalance('bank-other-assets', 'Other assets', 'bank-total-assets', []),
  bankBalance('bank-tangible-other-assets', 'Tangible other assets', 'bank-other-assets', []),
  bankBalance('bank-intangible-assets', 'Intangible assets', 'bank-other-assets', [
    { formula: ['+goodwill?', '+intangible-assets?'] },
  ]),
  bankBalance('bank-goodwill', 'Net goodwill', 'bank-intangible-assets', sameAs('goodwill')),
  bankBalance(
    'bank-other-intangible-assets',
    'Other intangible assets',
    'bank-intangible-assets',
    sameAs('intangible-assets'),
  ),
  bankBalance('bank-deferred-charges', 'Deferred charges', 'bank-other-assets', []),
  bankBalance('bank-total-liabilities', 'Total liabilities', null, sameAs('total-liabilities')),
  bankBalance('bank-total-deposits', 'Total deposits', 'bank-total-liabilities', [
    'us-gaap:Deposits',
  ]),
  // JPM, BAC and C split their deposits domestic and foreign: TradingView's demand deposits are the
  // domestic non-interest-bearing ones (JPM 592.50 B, 2024-12-31), its savings/time deposits the
  // domestic interest-bearing ones (1.35 T). The undivided concepts are not TradingView's split
  // (WFC 2021: 527.75 B non-interest-bearing against 993.63 B demand), so they are not read.
  bankBalance('bank-demand-deposits', 'Demand deposits', 'bank-total-deposits', [
    'us-gaap:NoninterestBearingDepositLiabilitiesDomestic',
  ]),
  bankBalance('bank-savings-time-deposits', 'Savings/time deposits', 'bank-total-deposits', [
    'us-gaap:InterestBearingDepositLiabilitiesDomestic',
  ]),
  bankBalance('bank-foreign-office-deposits', 'Foreign office deposits', 'bank-total-deposits', [
    'us-gaap:DepositsForeign',
  ]),
  bankBalance('bank-unspecified-deposits', 'Unspecified deposits', 'bank-total-deposits', []),
  bankBalance('bank-total-borrowings', 'Total borrowings', 'bank-total-liabilities', []),
  bankBalance('bank-short-term-borrowings', 'Short-term borrowings', 'bank-total-borrowings', []),
  bankBalance(
    'bank-current-portion-long-term-debt',
    'Current portion of LT debt and capital leases',
    'bank-short-term-borrowings',
    [],
  ),
  bankBalance(
    'bank-short-term-debt-excluding-current-portion',
    'Short term debt (excl. current portion of LT debt)',
    'bank-short-term-borrowings',
    [],
  ),
  bankBalance(
    'bank-notes-payable',
    'Notes payable',
    'bank-short-term-debt-excluding-current-portion',
    [],
  ),
  bankBalance(
    'bank-other-short-term-debt',
    'Other short term debt',
    'bank-short-term-debt-excluding-current-portion',
    [],
  ),
  bankBalance('bank-long-term-debt', 'Long term debt', 'bank-total-borrowings', []),
  bankBalance(
    'bank-long-term-debt-excluding-leases',
    'Long term debt (excl. lease liabilities)',
    'bank-long-term-debt',
    [],
  ),
  bankBalance('bank-lease-liabilities', 'Lease liabilities', 'bank-long-term-debt', []),
  bankBalance(
    'bank-other-provisions',
    'Other provisions and liabilities',
    'bank-total-liabilities',
    [],
  ),
  bankBalance(
    'bank-deferred-tax-liabilities',
    'Deferred tax liabilities',
    'bank-total-liabilities',
    // WFC's net figure is 7.05 B against TradingView's 20.38 B (2016); the gross one passes.
    ['us-gaap:DeferredIncomeTaxLiabilities'],
  ),
  bankBalance(
    'bank-deferred-income',
    'Deferred income (non-current)',
    'bank-total-liabilities',
    [],
  ),
  bankBalance('bank-other-liabilities', 'Other liabilities (total)', 'bank-total-liabilities', []),
  bankBalance('bank-total-equity', 'Total equity', null, sameAs('total-equity')),
  bankBalance('bank-shareholders-equity', "Shareholders' equity", 'bank-total-equity', [
    'us-gaap:StockholdersEquity',
  ]),
  // Shareholders' equity less the preferred stock. A period with preferred dividends needs the
  // preferred figure: MS's and PNC's carrying values are not in companyfacts, and without them the
  // row would read 9.75 B and 5.75 B high (2024). A period without them is shareholders' equity
  // (AXP 2010-2013, between its preferred issues).
  bankBalance('bank-common-equity', 'Common equity (total)', 'bank-shareholders-equity', [
    { formula: ['+us-gaap:StockholdersEquity', '-bank-preferred-stock'] },
    { formula: ['+us-gaap:StockholdersEquity'], whereRowZeroOrEmpty: 'bank-preferred-dividends' },
  ]),
  bankBalance('bank-common-stock-par', 'Common stock par / Carrying value', 'bank-common-equity', [
    'us-gaap:CommonStockValue',
  ]),
  bankBalance(
    'bank-additional-paid-in-capital',
    'Additional paid-in capital / Capital surplus',
    'bank-common-equity',
    ['us-gaap:AdditionalPaidInCapitalCommonStock', 'us-gaap:AdditionalPaidInCapital'],
  ),
  bankBalance('bank-retained-earnings', 'Retained earnings', 'bank-common-equity', [
    'us-gaap:RetainedEarningsAccumulatedDeficit',
  ]),
  bankBalance('bank-esop-debt-guarantee', 'ESOP debt guarantee', 'bank-common-equity', []),
  bankBalance(
    'bank-cumulative-translation-adjustment',
    'Cumulative translation adjustment',
    'bank-common-equity',
    ['us-gaap:AccumulatedOtherComprehensiveIncomeLossForeignCurrencyTranslationAdjustmentNetOfTax'],
  ),
  // The AFS adjustment is BAC's 3.10 B against TradingView's −685 M (2011), so it is not read.
  bankBalance(
    'bank-unrealized-gain',
    'Unrealized gain/Loss marketable securities',
    'bank-common-equity',
    [],
  ),
  bankBalance('bank-revaluation-reserves', 'Revaluation reserves', 'bank-common-equity', []),
  bankBalance(
    'bank-other-appropriated-reserves',
    'Other appropriated reserves',
    'bank-common-equity',
    [],
  ),
  bankBalance(
    'bank-unappropriated-reserves',
    'Unappropriated (free) reserves',
    'bank-common-equity',
    [],
  ),
  bankBalance(
    'bank-treasury-stock',
    'Treasury stock (common)',
    'bank-common-equity',
    ['us-gaap:TreasuryStockCommonValue', 'us-gaap:TreasuryStockValue'],
    { sign: -1 },
  ),
  // The carrying values come before the par line: JPM and USB tag their preferred stock with its
  // surplus (JPM 20.05 B, 2024-12-31), BAC without the discount (23.16 B), each TradingView's
  // figure. PNC's par is 0.00 against TradingView's 5.75 B, so a zero is no figure.
  bankBalance(
    'bank-preferred-stock',
    'Preferred stock (carrying value)',
    'bank-shareholders-equity',
    [
      'us-gaap:PreferredStockIncludingAdditionalPaidInCapitalNetOfDiscount',
      'us-gaap:PreferredStockIncludingAdditionalPaidInCapital',
      'us-gaap:PreferredStockValueOutstanding',
      'us-gaap:PreferredStockValue',
    ],
    { zeroIsEmpty: true },
  ),
  bankBalance(
    'bank-redeemable-preferred-stock',
    'Redeemable preferred stock',
    'bank-preferred-stock',
    [],
  ),
  bankBalance(
    'bank-non-redeemable-preferred-stock',
    'Non redeemable preferred stock',
    'bank-preferred-stock',
    [],
  ),
  bankBalance(
    'bank-minority-interest',
    'Minority interest',
    'bank-total-equity',
    sameAs('minority-interest'),
  ),
  bankBalance(
    'bank-total-liabilities-and-equity',
    'Total liabilities & equity',
    null,
    sameAs('total-liabilities-and-equity'),
  ),
  bankBalance('bank-common-equity-tier-1', 'Common equity tier 1', null, []),
  bankBalance('bank-tier-1-capital', 'Tier 1 capital', null, []),
  bankBalance('bank-tier-2-capital', 'Tier 2 capital', null, []),
  bankBalance('bank-risk-weighted-assets', 'Risk weighted assets', null, []),
  bankBalance('bank-nonperforming-loans', 'Nonperforming loans (NPLs)', null, []),
  // The year's loan write-offs, before and after recoveries: TradingView's figures wherever the
  // concepts are tagged (JPM FY2024 10.52 B and 8.64 B; BAC, MS, USB, PNC and FITB 2021-2025).
  bankBalance(
    'bank-loan-losses',
    'Loan losses (actual)',
    null,
    ['us-gaap:FinancingReceivableExcludingAccruedInterestAllowanceForCreditLossWriteoff'],
    { measure: 'flow' },
  ),
  bankBalance(
    'bank-net-loan-losses',
    'Net loan losses',
    null,
    [
      'us-gaap:FinancingReceivableExcludingAccruedInterestAllowanceForCreditLossWriteoffAfterRecovery',
    ],
    { measure: 'flow' },
  ),

  bankCashFlow(
    'bank-cash-from-operating-activities',
    'Cash flow from operating activities',
    null,
    sameAs('cash-from-operating-activities'),
  ),
  bankCashFlow(
    'bank-operating-cash-flow-before-changes',
    'Operating CF before asset & liability changes',
    'bank-cash-from-operating-activities',
    [],
  ),
  bankCashFlow(
    'bank-changes-in-operating-assets-liabilities',
    'Net changes in operating assets and liabilities',
    'bank-cash-from-operating-activities',
    [],
  ),
  bankCashFlow(
    'bank-cash-from-investing-activities',
    'Cash flow from investing activities',
    null,
    sameAs('cash-from-investing-activities'),
  ),
  bankCashFlow(
    'bank-capital-expenditures',
    'Capital expenditures',
    'bank-cash-from-investing-activities',
    sameAs('capital-expenditures'),
  ),
  bankCashFlow(
    'bank-capital-expenditures-fixed-assets',
    'Capital expenditures (fixed assets)',
    'bank-capital-expenditures',
    [],
  ),
  bankCashFlow(
    'bank-capital-expenditures-other-assets',
    'Capital expenditures (other assets)',
    'bank-capital-expenditures',
    [],
  ),
  bankCashFlow(
    'bank-purchase-sale-of-investments',
    'Purchase/sale of investments (net)',
    'bank-cash-from-investing-activities',
    sameAs('purchase-sale-of-investments'),
  ),
  bankCashFlow(
    'bank-sale-of-investments',
    'Sale/maturity of investments',
    'bank-purchase-sale-of-investments',
    [],
  ),
  bankCashFlow(
    'bank-purchase-of-investments',
    'Purchase of investments',
    'bank-purchase-sale-of-investments',
    [],
  ),
  bankCashFlow(
    'bank-change-in-loans',
    'Change in loans',
    'bank-cash-from-investing-activities',
    [],
  ),
  bankCashFlow('bank-increase-in-loans', 'Increase in loans', 'bank-change-in-loans', []),
  bankCashFlow('bank-decrease-in-loans', 'Decrease in loans', 'bank-change-in-loans', []),
  bankCashFlow(
    'bank-purchase-sale-of-business',
    'Purchase/sale of business (net)',
    'bank-cash-from-investing-activities',
    sameAs('acquisitions'),
  ),
  bankCashFlow(
    'bank-sale-of-business',
    'Sale of fixed assets & businesses',
    'bank-purchase-sale-of-business',
    [],
  ),
  bankCashFlow(
    'bank-purchase-of-business',
    'Purchase/acquisition of business',
    'bank-purchase-sale-of-business',
    sameAs('acquisitions'),
  ),
  bankCashFlow(
    'bank-federal-home-loan-advances',
    'Federal home loan advances increase',
    'bank-cash-from-investing-activities',
    [],
  ),
  bankCashFlow(
    'bank-other-investing-activities',
    'Other investing cash flow items (total)',
    'bank-cash-from-investing-activities',
    ['us-gaap:PaymentsForProceedsFromOtherInvestingActivities'],
    { sign: -1 },
  ),
  bankCashFlow(
    'bank-other-investing-sources',
    'Investing activities (other sources)',
    'bank-other-investing-activities',
    [],
  ),
  bankCashFlow(
    'bank-other-investing-uses',
    'Investing activities (other uses)',
    'bank-other-investing-activities',
    [],
  ),
  bankCashFlow(
    'bank-cash-from-financing-activities',
    'Cash flow from financing activities',
    null,
    sameAs('cash-from-financing-activities'),
  ),
  bankCashFlow(
    'bank-change-in-deposits',
    'Change in deposits',
    'bank-cash-from-financing-activities',
    ['us-gaap:IncreaseDecreaseInDeposits'],
  ),
  bankCashFlow('bank-decrease-in-deposits', 'Decrease in deposits', 'bank-change-in-deposits', []),
  bankCashFlow('bank-increase-in-deposits', 'Increase in deposits', 'bank-change-in-deposits', []),
  // Common and preferred stock issued less common, preferred and redeemable preferred stock
  // repurchased. TradingView counts the redemptions and leaves out option and award proceeds (USB
  // tags its common issuance twice, FITB its options alone): JPM 2024 2.50 − 18.83 − 9.85 =
  // −26.18 B, and JPM's, BAC's, WFC's, C's, GS's, USB's and FITB's figures in every year 2021-2025.
  bankCashFlow(
    'bank-stock-issuance-retirement',
    'Issuance/retirement of stock (net)',
    'bank-cash-from-financing-activities',
    [
      {
        formula: [
          '+us-gaap:ProceedsFromIssuanceOfCommonStock?',
          '+us-gaap:ProceedsFromIssuanceOfPreferredStockAndPreferenceStock?',
          '-us-gaap:PaymentsForRepurchaseOfEquity',
        ],
      },
      {
        formula: [
          '+us-gaap:ProceedsFromIssuanceOfCommonStock?',
          '+us-gaap:ProceedsFromIssuanceOfPreferredStockAndPreferenceStock?',
          '-us-gaap:PaymentsForRepurchaseOfCommonStock?',
          '-us-gaap:PaymentsForRepurchaseOfPreferredStockAndPreferenceStock?',
          '-us-gaap:PaymentsForRepurchaseOfRedeemablePreferredStock?',
        ],
      },
    ],
  ),
  bankCashFlow(
    'bank-sale-of-stock',
    'Sale of common & preferred stock',
    'bank-stock-issuance-retirement',
    [],
  ),
  bankCashFlow(
    'bank-repurchase-of-stock',
    'Repurchase of common & preferred stock',
    'bank-stock-issuance-retirement',
    [],
  ),
  // TradingView's financing lines add up to the section: its debt line is what the deposits,
  // stock, dividends and other lines leave (JPM 2024: 63.45 − 3.30 + 26.18 + 14.78 + 1.47 =
  // 102.58 B; BAC's and WFC's too in every year 2021-2025). The filer's debt concepts miss its
  // repo and short-term borrowing flows (JPM: 7.44 B).
  bankCashFlow(
    'bank-debt-issuance-retirement',
    'Issuance/retirement of debt (net)',
    'bank-cash-from-financing-activities',
    [
      {
        formula: [
          '+bank-cash-from-financing-activities',
          '-bank-change-in-deposits?',
          '-bank-stock-issuance-retirement?',
          '-bank-dividends-paid?',
          '-bank-other-financing-activities?',
        ],
      },
      ...sameAs('debt-issuance-retirement'),
    ],
  ),
  bankCashFlow(
    'bank-long-term-debt-issuance-retirement',
    'Issuance/retirement of long term debt',
    'bank-debt-issuance-retirement',
    [],
  ),
  bankCashFlow(
    'bank-long-term-debt-issuance',
    'Issuance of long term debt',
    'bank-long-term-debt-issuance-retirement',
    [],
  ),
  bankCashFlow(
    'bank-long-term-debt-reduction',
    'Reduction of long term debt',
    'bank-long-term-debt-issuance-retirement',
    [],
  ),
  bankCashFlow(
    'bank-short-term-debt-issuance-retirement',
    'Issuance/retirement of short term debt',
    'bank-debt-issuance-retirement',
    [],
  ),
  bankCashFlow(
    'bank-other-debt-issuance-retirement',
    'Issuance/retirement of other debt',
    'bank-debt-issuance-retirement',
    [],
  ),
  bankCashFlow(
    'bank-dividends-paid',
    'Total cash dividends paid',
    'bank-cash-from-financing-activities',
    sameAs('dividends-paid'),
  ),
  bankCashFlow(
    'bank-common-dividends-paid',
    'Common dividends paid',
    'bank-dividends-paid',
    ['us-gaap:PaymentsOfDividendsCommonStock'],
    { sign: -1 },
  ),
  bankCashFlow(
    'bank-preferred-dividends-paid',
    'Preferred dividends paid',
    'bank-dividends-paid',
    ['us-gaap:PaymentsOfDividendsPreferredStockAndPreferenceStock'],
    { sign: -1 },
  ),
  // The filer's own "other" line (JPM 2024: −1.47 B, TradingView's). The industrial remainder
  // would hold the deposit and short-term borrowing flows.
  bankCashFlow(
    'bank-other-financing-activities',
    'Other financing activities (net)',
    'bank-cash-from-financing-activities',
    ['us-gaap:ProceedsFromPaymentsForOtherFinancingActivities'],
  ),
  bankCashFlow(
    'bank-other-financing-sources',
    'Financing activities (other sources)',
    'bank-other-financing-activities',
    [],
  ),
  bankCashFlow(
    'bank-other-financing-uses',
    'Financing activities (other uses)',
    'bank-other-financing-activities',
    [],
  ),
  // GS and USB tag the effect with the disposal groups' cash (GS 2024: −3.97 B, TradingView's).
  bankCashFlow('bank-exchange-rate-effect', 'Exchange rate effect', null, [
    'us-gaap:EffectOfExchangeRateOnCashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
    'us-gaap:EffectOfExchangeRateOnCashAndCashEquivalents',
    'us-gaap:EffectOfExchangeRateOnCashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsIncludingDisposalGroupAndDiscontinuedOperations',
  ]),
  // What the sections and the exchange rate effect leave of the net change: 0.00 for JPM in every
  // period, as on TradingView (44 of the sample's 45 bank-years).
  bankCashFlow('bank-miscellaneous-funds', 'Miscellaneous funds', null, [
    {
      formula: [
        '+bank-net-change-in-cash',
        '-bank-cash-from-operating-activities',
        '-bank-cash-from-investing-activities',
        '-bank-cash-from-financing-activities',
        '-bank-exchange-rate-effect?',
      ],
    },
  ]),
  bankCashFlow('bank-net-change-in-cash', 'Net change in cash', null, [
    'us-gaap:CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsPeriodIncreaseDecreaseIncludingExchangeRateEffect',
    'us-gaap:CashAndCashEquivalentsPeriodIncreaseDecrease',
  ]),
  bankCashFlow('bank-free-cash-flow', 'Free cash flow', null, sameAs('free-cash-flow')),
];

/**
 * The banking rows TradingView's `fundamentals_config_v2` has no `_fq` field for (read
 * 2026-10-26; NYSE:JPM's Quarterly tables on 2026-11-06 leave out exactly these: 49 income, 64
 * balance sheet and 42 cash-flow rows of 50, 81 and 43).
 */
export const BANK_ANNUAL_ONLY_ROW_IDS: ReadonlySet<string> = new Set([
  'bank-foreign-exchange-income',
  'bank-trading-account-securities',
  'bank-interbank-placements',
  'bank-federal-funds-sold',
  'bank-securities-bought-under-resale',
  'bank-treasury-securities',
  'bank-federal-agency-securities',
  'bank-state-municipal-securities',
  'bank-mortgage-backed-securities',
  'bank-other-securities',
  'bank-other-investments',
  'bank-lease-financing-loans',
  'bank-notes-payable',
  'bank-other-short-term-debt',
  'bank-esop-debt-guarantee',
  'bank-revaluation-reserves',
  'bank-loan-losses',
  'bank-net-loan-losses',
  'bank-federal-home-loan-advances',
]);

/**
 * The banking rows whose TTM TradingView leaves empty while it fills their quarters: NYSE:JPM's and
 * NYSE:BAC's Annual and Quarterly cash flows on 2026-11-07 print — there and put the change's
 * trailing figure on the Increase line (JPM 236.54 B, BAC 36.55 B), which has no source here.
 */
export const BANK_NO_TRAILING_ROW_IDS: ReadonlySet<string> = new Set([
  'bank-change-in-loans',
  'bank-change-in-deposits',
]);

/** The banking template's rows in TradingView's order, the annual-only and no-TTM ones flagged. */
export const BANK_ROW_DEFINITIONS: readonly StatementRowDefinition[] = BANK_TEMPLATE_ROWS.map(
  (row) => ({
    ...row,
    ...(BANK_ANNUAL_ONLY_ROW_IDS.has(row.id) && { annualOnly: true }),
    ...(BANK_NO_TRAILING_ROW_IDS.has(row.id) && { noTrailing: true }),
  }),
);

/**
 * The banking rows are written only for a filer with a value in each of these: total deposits,
 * net interest income and non-interest income. In SEC's 2024 frames 364 filers tag all three, each
 * a bank, a broker-dealer or a lender. `Deposits` alone is also a customer-deposit liability
 * (GoPro, Vail Resorts), and net interest income a non-operating line of many industrial filers.
 */
export const BANK_TEMPLATE_ANCHOR_ROW_IDS: readonly string[] = [
  'bank-total-deposits',
  'bank-net-interest-income',
  'bank-non-interest-income',
];

/**
 * The source of the equity statement's common share count: `instanceShareCounts`, read from 10-Q
 * XBRL instances, where the count is a fact on `StatementEquityComponentsAxis` =
 * `us-gaap:CommonStockMember` that companyfacts leaves out. It names that member, so the row's
 * `concepts` say where a value came from.
 */
export const EQUITY_STATEMENT_SHARES_SOURCE = 'us-gaap:CommonStockMember';

/**
 * The source of the listed class's count: `instanceShareCounts`' `listedClassCounts`, a 10-Q
 * balance-sheet fact on `StatementClassOfStockAxis`, for a filer whose cover counts each class.
 */
export const LISTED_CLASS_SHARES_SOURCE = 'us-gaap:StatementClassOfStockAxis';

/** The balance-sheet count companyfacts tags: outstanding, else issued less treasury. */
const BALANCE_SHEET_SHARE_SOURCES: readonly RowSource[] = [
  'us-gaap:CommonStockSharesOutstanding',
  { formula: ['+us-gaap:CommonStockSharesIssued', '-us-gaap:TreasuryStockCommonShares'] },
  { formula: ['+us-gaap:CommonStockSharesIssued', '-us-gaap:TreasuryStockShares'] },
];

/**
 * Rows the computed tabs read and no statement table renders (`supplementaryRows`). Kept out of
 * `STATEMENT_ROW_DEFINITIONS`, so their concepts never take part in the currency, the calendar, the
 * split evidence or the period list: the statements are the same with or without them.
 * - Common shares outstanding is the balance-sheet count. Issued less treasury needs a treasury
 *   figure: KO tags no outstanding count, and its treasury shares are `TreasuryStockShares` up to
 *   2023 (7,040M issued, 2,715M in treasury at 2021-12-31), so issued alone would overstate it.
 *   Last comes the 10-Q equity statement's Common Stock column (`EQUITY_STATEMENT_SHARES_SOURCE`).
 * - Dividends per share: declared, else paid (KO tags declared only up to 2018).
 * - The listed class's count, for a filer whose cover counts each class: TradingView's Total common
 *   shares outstanding there (META's Class A), while its per-share rows divide by every class.
 *   Only 10-Q instances carry it (`LISTED_CLASS_SHARES_SOURCE`). A period without one takes the
 *   balance-sheet count companyfacts tags, never the equity statement's count of every class.
 */
export const SUPPLEMENTARY_ROW_DEFINITIONS: readonly (StatementRowDefinition & {
  id: SecSupplementaryRowId;
})[] = [
  {
    id: 'common-shares-outstanding',
    label: 'Common shares outstanding',
    parentId: null,
    statement: 'balance',
    unit: 'shares',
    sign: 1,
    sources: [...BALANCE_SHEET_SHARE_SOURCES, EQUITY_STATEMENT_SHARES_SOURCE],
  },
  {
    id: 'dividends-per-share-declared',
    label: 'Dividends per share (declared)',
    parentId: null,
    statement: 'income',
    unit: 'per-share',
    sign: 1,
    sources: [
      'us-gaap:CommonStockDividendsPerShareDeclared',
      'us-gaap:CommonStockDividendsPerShareCashPaid',
    ],
  },
  {
    id: 'listed-class-shares-outstanding',
    label: 'Listed class shares outstanding',
    parentId: null,
    statement: 'balance',
    unit: 'shares',
    sign: 1,
    sources: [LISTED_CLASS_SHARES_SOURCE, ...BALANCE_SHEET_SHARE_SOURCES],
  },
];

/** The cover-page share count, reported per class on the same date. */
export const SHARES_OUTSTANDING_CONCEPT = 'dei:EntityCommonStockSharesOutstanding';

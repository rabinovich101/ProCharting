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

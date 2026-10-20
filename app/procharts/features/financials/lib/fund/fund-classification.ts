/**
 * The fund Profile's Classification rows (design/DESIGN.md § Financials view → Fund Profile):
 * TradingView's codes in our own words. Only the codes that occur across the 6,131 US ETFs of
 * TradingView's scan on 2026-10-17 have a label (`tests/fixtures/financials/fund-classification-codes.json`
 * lists them with their counts). A code with no label hides its row, as TradingView hides a code it
 * has no label for; the codes no source names (category 75, focus 2203, …) hide everywhere.
 *
 * Geography is `holdings_region_specific`: an ISO country code prints the country's English name,
 * a numeric region code our name for the region.
 */
import type { TradingViewFundClassification } from '../../../../../../packages/scanner-core/src/financials/document.ts';
import { COUNTRY_NAMES } from './fund-country-names.ts';

export type FundClassificationField = Exclude<keyof TradingViewFundClassification, 'geography'>;

type LabelTable = Readonly<Record<string, string>>;

const ASSET_CLASS: LabelTable = {
  c05f85d35d1cd0be6ebb2af4be16e06a: 'Equity',
  b6e443a6c4a8a2e7918c5dbf3d45c796: 'Fixed income',
  '4071518f1736a5a43dae51b47590322f': 'Alternatives',
  b090e99b8d95f5837ec178c2d3d3fc50: 'Asset allocation',
  '1af0389838508d7016a9841eb6273962': 'Currency',
  '8fe80395f389e29e3ea42210337f0350': 'Commodities',
};

const CATEGORY: LabelTable = {
  '1': 'Hedge fund strategies',
  '3': 'Asset allocation',
  '4': 'Agriculture',
  '5': 'Broad market',
  '6': 'Energy',
  '7': 'Industrial metals',
  '8': 'Precious metals',
  '26': 'Size and style',
  '27': 'Sector',
  '34': 'Basket',
  '35': 'Tactical tools',
  '44': 'High dividend yield',
  '50': 'Metals',
  '56': 'Corporate asset-backed',
  '57': 'Asset-backed, broad market',
  '58': 'Treasury',
  '59': 'Government, non-local currency',
  '60': 'Government mortgage-backed',
  '61': 'Municipal',
  '62': 'Inflation-linked government',
  '63': 'Government, broad-based',
  '64': 'Government agency',
  '65': 'Preferred stock',
  '66': 'Convertible',
  '68': 'Corporate, broad-based',
  '69': 'Bank loans',
  '70': 'Broad market, broad-based',
  '71': 'Currency pair',
};

const FOCUS: LabelTable = {
  '1': 'Global macro',
  '6': 'Volatility',
  '9': 'Target risk',
  '10': 'Broad market',
  '13': 'Corn',
  '18': 'Sugar',
  '20': 'Crude oil',
  '23': 'Natural gas',
  '25': 'Copper',
  '29': 'Gold',
  '30': 'Palladium',
  '31': 'Platinum',
  '32': 'Silver',
  '52': 'Total market',
  '53': 'Large cap',
  '54': 'Financials',
  '55': 'Small cap',
  '56': 'Mid cap',
  '58': 'Thematic',
  '59': 'Energy',
  '61': 'Industrials',
  '62': 'Real estate',
  '63': 'Information technology',
  '64': 'High dividend yield',
  '66': 'Extended market',
  '68': 'Health care',
  '70': 'Utilities',
  '73': 'Investment grade',
  '78': 'High yield',
  '87': 'Long/short',
  '90': 'Wheat',
  '91': 'Soybeans',
  '94': 'Target outcome',
  '105': 'Consumer discretionary',
  '106': 'Consumer staples',
  '115': 'Materials',
  '123': 'Gasoline',
  '2011': 'Multi-strategy',
  '2025': 'Broad credit',
  '2029': 'Carbon credits',
  '2034': 'Long AUD, short USD',
  '2037': 'Long bitcoin, short SEK',
  '2040': 'Long CAD, short USD',
  '2043': 'Long CHF, short USD',
  '2055': 'Long EUR, short USD',
  '2056': 'Long emerging-market currencies, short USD',
  '2059': 'Long G10 currencies, short USD',
  '2069': 'Long GBP, short USD',
  '2071': 'Long global currencies, short USD',
  '2075': 'Long JPY, short USD',
  '2091': 'Long USD, short EUR',
  '2092': 'Long USD, short G10 currencies',
  '2094': 'Long USD, short global currencies',
  '2096': 'Long USD, short JPY',
  '2103': 'Micro cap',
  '2107': 'Spreads',
  '2108': 'Target date',
  '2111': 'Long bitcoin, short USD',
  '2113': 'Long crypto basket, short USD',
  '2114': 'Long XRP, short USD',
  '2116': 'Long BNB, short USD',
  '2119': 'Long Polkadot, short USD',
  '2120': 'Long ether, short CAD',
  '2121': 'Long bitcoin, short CAD',
  '2122': 'Long Cardano, short USD',
  '2123': 'Long Stellar, short USD',
  '2125': 'Long ether, short USD',
  '2127': 'Communication services',
  '2128': 'Long Solana, short USD',
  '2129': 'Long USD, short bitcoin',
  '2135': 'Electricity',
};

const NICHE: LabelTable = {
  '4': 'Global macro',
  '6': 'Inflation',
  '7': 'Merger arbitrage',
  '9': 'Market neutral',
  '10': 'Long/short',
  '11': 'Absolute return',
  '12': 'S&P 500',
  '13': 'Broad-based',
  '14': 'Income',
  '16': 'Broad thematic',
  '18': 'Long/short volatility',
  '19': 'S&P 500 mid-term',
  '20': 'S&P 500 short-term',
  '30': 'Risk premia',
  '33': 'Aggressive',
  '34': 'Conservative',
  '35': 'Moderate',
  '36': 'Front month',
  '37': 'Laddered',
  '38': 'Optimized',
  '39': 'Physically held',
  '40': 'Held in kind',
  '42': 'Derivatives',
  '43': 'Infrastructure',
  '47': 'Growth',
  '48': 'Value',
  '49': 'Metals and mining',
  '50': 'Agriculture',
  '53': 'Casinos and gaming',
  '55': 'Construction and engineering',
  '56': 'Copper miners',
  '57': 'Environment',
  '58': 'Gold miners',
  '60': 'Natural resources',
  '61': 'Nuclear energy',
  '65': 'Renewable energy',
  '67': 'Silver miners',
  '69': 'Steel producers',
  '70': 'Timber',
  '72': 'Water',
  '83': 'Aerospace and defense',
  '85': 'Banks',
  '86': 'Biotechnology',
  '88': 'Food, beverage and tobacco',
  '89': 'Health care equipment and supplies',
  '90': 'Health care providers and services',
  '92': 'Insurance',
  '93': 'Internet',
  '94': 'Hotels, restaurants and leisure',
  '97': 'MLPs',
  '98': 'Mortgage REITs',
  '100': 'Oil and gas equipment and services',
  '101': 'Oil and gas exploration and production',
  '102': 'Pharmaceuticals',
  '104': 'Semiconductors',
  '105': 'Software',
  '106': 'Transportation',
  '107': 'Broad maturities',
  '108': 'Short-term maturities',
  '110': 'Intermediate maturities',
  '111': 'Long-term maturities',
  '116': 'Ultra-short maturities',
  '126': 'Floating rate',
  '127': 'Managed futures',
  '141': 'Oil, gas and consumable fuels',
  '143': 'Communications equipment',
  '144': 'Capital appreciation',
  '145': 'Income and capital appreciation',
  '150': 'Consumer',
  '155': 'Variable',
  '167': 'Extended term',
  '169': 'Automobile makers',
  '171': 'Low carbon',
  '174': 'Cybersecurity',
  '192': 'Event-driven',
  '193': 'Multi-strategy',
  '1000': 'Risk parity',
  '1011': '2030',
  '1013': '2035',
  '1015': '2040',
  '1016': '2045',
  '1017': '2050',
  '1018': '2055',
  '1019': '2060',
  '1028': 'Moderately aggressive',
  '1033': 'Video games and esports',
  '1034': 'Robotics and AI',
  '1035': 'Mobility',
  '1037': 'Cannabis',
  '1038': 'Blockchain',
  '1040': 'Fintech',
  '1043': 'Digital economy',
  '1044': '5G',
  '1066': 'Space',
  '1067': 'Telecoms',
  '1072': 'Industrial REITs',
  '1073': 'REITs',
  '1074': 'Specialized REITs',
  '1075': 'Housing',
  '1077': 'Diversified metals and mining',
  '1078': 'Application software',
  '1079': 'Software and services',
  '1081': 'Pharma, biotech and life sciences',
  '1082': 'Life sciences tools and services',
  '1083': 'Health care technology',
  '1084': 'Health care equipment',
  '1085': 'Health care equipment and services',
  '1086': 'Asset management and custody banks',
  '1087': 'Capital markets',
  '1088': 'Property and casualty insurance',
  '1089': 'Regional banks',
  '1091': 'Energy equipment and services',
  '1092': 'Oil and gas refining and marketing',
  '1094': 'Media and entertainment',
  '1095': 'Hotels, resorts and cruise lines',
  '1096': 'Internet services and infrastructure',
  '1098': 'Big tech',
  '1100': 'Genomics',
  '1101': 'Broad technology',
  '9521': 'Broadline retail',
  '9522': 'Passenger airlines',
  '9523': 'Passenger ground transportation',
  '9524': 'Transaction and payment processing',
  '9527': 'Diversified banks',
  '9528': 'Electric utilities',
  '9529': 'Electrical components and equipment',
  '9530': 'Financial exchanges and data',
  '9532': 'Industrial conglomerates',
  '9535': 'Interactive media and services',
};

const STRATEGY: LabelTable = {
  '1': 'Active',
  '2': 'Bullet maturity',
  '4': 'Buy-write',
  '5': 'Copycat',
  '10': 'Currency-hedged',
  '13': 'Dividends',
  '14': 'Duration-hedged',
  '15': 'Equal weight',
  '16': 'ESG',
  '17': 'Exchange-specific',
  '18': 'Fixed asset allocation',
  '19': 'Fundamental',
  '20': 'Growth',
  '22': 'Laddered',
  '23': 'Low volatility',
  '24': 'Momentum',
  '25': 'Multi-factor',
  '26': 'Optimized commodity',
  '27': 'Price-weighted',
  '28': 'Target duration',
  '30': 'Technical',
  '31': 'Time since launch',
  '32': 'Value',
  '33': 'Vanilla',
  '34': 'Volatility-hedged',
  '35': 'Extended term',
  '41': 'Inflation-hedged',
  '48': 'Long/short',
};

const WEIGHTING_SCHEME: LabelTable = {
  '1': 'Proprietary',
  '3': 'Momentum',
  '4': 'Production',
  '5': 'Equal',
  '6': 'Fundamental',
  '7': 'Fixed',
  '8': 'Duration',
  '9': 'Single asset',
  '10': 'Tiered',
  '11': 'Liquidity',
  '12': 'Market cap',
  '13': 'Dividends',
  '14': 'Revenue',
  '15': 'Earnings',
  '16': 'Price',
  '17': 'Market value',
  '18': 'Multi-factor',
  '19': 'Volatility',
  '20': 'Beta',
  '22': 'Technical',
  '25': 'Principles-based',
  '28': 'Distributions',
};

const SELECTION_CRITERIA: LabelTable = {
  '1': 'AMT-free',
  '2': 'Beta',
  '3': 'Committee',
  '5': 'Credit downgrade',
  '6': 'Credit rating',
  '8': 'Developed-market currencies',
  '9': 'Distributions',
  '10': 'Dividends',
  '12': 'Earnings',
  '13': 'Euro-denominated',
  '16': 'Fixed',
  '17': 'Fundamental',
  '20': 'Hong Kong-listed',
  '21': 'Inflation-protected',
  '23': 'Liquidity',
  '24': 'Market cap',
  '25': 'Market value',
  '26': 'Maturity',
  '27': 'Momentum',
  '28': 'Multi-factor',
  '29': 'Nasdaq-listed',
  '31': 'Principles-based',
  '32': 'Proprietary',
  '35': 'Share buybacks',
  '36': 'Single asset',
  '38': 'Technical',
  '39': 'Time since listing',
  '40': 'Dollar-denominated',
  '43': 'Volatility',
  '45': 'Revenue',
};

/** `holdings_region_specific` region codes seen on 2026-10-17 (a sample of 60 ETFs). */
const GEOGRAPHY_REGIONS: LabelTable = {
  '11': 'Developed markets ex-North America',
  '26': 'Emerging markets',
  '50': 'Africa',
  '59': 'Global',
  '62': 'Global ex-U.S.',
  '63': 'Latin America',
  '89': 'Developed markets ex-U.S.',
  '91': 'Emerging markets ex-China',
  '92': 'Puerto Rico',
};

/** Every coded field's labels, by the document's key. */
export const FUND_CLASSIFICATION_LABELS: Readonly<Record<FundClassificationField, LabelTable>> = {
  assetClass: ASSET_CLASS,
  category: CATEGORY,
  focus: FOCUS,
  niche: NICHE,
  strategy: STRATEGY,
  weightingScheme: WEIGHTING_SCHEME,
  selectionCriteria: SELECTION_CRITERIA,
};

export const FUND_GEOGRAPHY_REGIONS = GEOGRAPHY_REGIONS;

const COUNTRY_CODE = /^[A-Z]{2}$/;
// Hermes (the native app) has no Intl.DisplayNames, and constructing it there throws on import.
const countryNames =
  typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
    : null;

/** An ISO country code's English name ("United States"), our name for a region code, else `null`. */
export const readFundGeographyLabel = (code: string | null): string | null => {
  if (code === null) return null;
  if (Object.hasOwn(GEOGRAPHY_REGIONS, code)) return GEOGRAPHY_REGIONS[code] ?? null;
  if (!COUNTRY_CODE.test(code)) return null;
  if (countryNames === null) {
    return Object.hasOwn(COUNTRY_NAMES, code) ? (COUNTRY_NAMES[code] ?? null) : null;
  }
  try {
    return countryNames.of(code) ?? null;
  } catch {
    return null;
  }
};

/** A coded field's label, or `null` when the code has none. Own keys only: codes are TradingView's. */
export const readFundClassificationLabel = (
  field: FundClassificationField,
  code: string | null,
): string | null => {
  const table = FUND_CLASSIFICATION_LABELS[field];
  return code !== null && Object.hasOwn(table, code) ? (table[code] ?? null) : null;
};

export interface FundClassificationRow {
  id: keyof TradingViewFundClassification;
  /** TradingView's row title, verbatim ("Asset Class"). */
  label: string;
  value: string;
}

/** TradingView's row order and titles. */
const ROWS: readonly { id: keyof TradingViewFundClassification; label: string }[] = [
  { id: 'assetClass', label: 'Asset Class' },
  { id: 'category', label: 'Category' },
  { id: 'focus', label: 'Focus' },
  { id: 'niche', label: 'Niche' },
  { id: 'strategy', label: 'Strategy' },
  { id: 'geography', label: 'Geography' },
  { id: 'weightingScheme', label: 'Weighting scheme' },
  { id: 'selectionCriteria', label: 'Selection criteria' },
];

/** The rows to print, in order: every code we have a label for; the rest are left out. */
export const buildFundClassificationRows = (
  classification: TradingViewFundClassification,
): FundClassificationRow[] =>
  ROWS.flatMap(({ id, label }) => {
    const value =
      id === 'geography'
        ? readFundGeographyLabel(classification.geography)
        : readFundClassificationLabel(id, classification[id]);
    return value === null ? [] : [{ id, label, value }];
  });

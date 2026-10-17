/**
 * Fund info (design/DESIGN.md § Financials view → Fund Profile): the rows in TradingView's order,
 * each left out when the socket does not send it, so the grid closes up (an ETN has no Replication
 * method, Dividend treatment, Primary advisor or CFI code). Structure, replication and the two tax
 * rows arrive as readable codes and print in our own sentence case. Pure.
 */
import { readWebsiteHost } from '@/features/financials/lib/quote-document';
import { formatCalendarDate, formatPercentFigure } from '@/lib/financial-number-format';

import type { TradingViewFundDocument } from '../../../../../../packages/scanner-core/src/financials/document.ts';

export type FundInfoRowId =
  | 'issuer'
  | 'brand'
  | 'homepage'
  | 'inception'
  | 'structure'
  | 'index'
  | 'replication'
  | 'management'
  | 'dividend-treatment'
  | 'distribution-tax'
  | 'income-tax'
  | 'max-short-term-rate'
  | 'max-long-term-rate'
  | 'primary-advisor'
  | 'distributor'
  | 'identifiers'
  | 'cfi-code';

export type FundInfoRow =
  | { id: Exclude<FundInfoRowId, 'homepage' | 'identifiers' | 'cfi-code'>; label: string; kind: 'text'; value: string }
  | { id: 'homepage'; label: string; kind: 'link'; host: string; href: string }
  | {
      id: 'identifiers';
      label: string;
      kind: 'identifiers';
      /** The first identifier sent, ISIN before CUSIP before FIGI, with a copy button. */
      primary: { name: string; value: string };
      /** The others, behind "+N more". */
      more: { name: string; value: string }[];
    }
  | { id: 'cfi-code'; label: string; kind: 'copy'; value: string };

const STRUCTURES: Readonly<Record<string, string>> = {
  'commodities-pool': 'Commodity pool',
  'exchange-traded-note': 'Exchange-traded note',
  'grantor-trust': 'Grantor trust',
  'open-ended-fund': 'Open-end fund',
  'unit-investment-trust': 'Unit investment trust',
};

const TAX_TREATMENTS: Readonly<Record<string, string>> = {
  'no-distributions': 'No distributions',
  'ordinary-income': 'Ordinary income',
  'qualified-dividends': 'Qualified dividends',
  'return-of-capital': 'Return of capital',
};

const INCOME_TAX_TYPES: Readonly<Record<string, string>> = {
  '60-40': '60/40 (futures)',
  'capital-gains': 'Capital gains',
  collectibles: 'Collectibles',
};

/** A readable code we have no label for, in sentence case: `grantor-trust` → "Grantor trust". */
const humanize = (code: string): string => {
  const text = code.replace(/[-_]+/g, ' ').trim();
  return text === '' ? code : text[0].toUpperCase() + text.slice(1).toLowerCase();
};

const readLabel = (table: Readonly<Record<string, string>>, code: string | null): string | null =>
  code === null ? null : Object.hasOwn(table, code) ? table[code] : humanize(code);

/** The rows to print for a fund document, in TradingView's order. */
export const buildFundInfoRows = (fund: TradingViewFundDocument): FundInfoRow[] => {
  const { info } = fund;
  const rows: FundInfoRow[] = [];
  const text = (id: Extract<FundInfoRow, { kind: 'text' }>['id'], label: string, value: string | null) => {
    if (value !== null) rows.push({ id, label, kind: 'text', value });
  };
  text('issuer', 'Issuer', info.issuer);
  text('brand', 'Brand', info.brand);
  const host = info.homepage === null ? null : readWebsiteHost(info.homepage);
  if (info.homepage !== null && host !== null) {
    rows.push({ id: 'homepage', label: 'Home page', kind: 'link', host, href: info.homepage });
  }
  text('inception', 'Inception date', info.launchDate === null ? null : formatCalendarDate(info.launchDate));
  text('structure', 'Structure', readLabel(STRUCTURES, fund.legalStructure));
  text('index', 'Index tracked', info.indexTracked);
  text(
    'replication',
    'Replication method',
    info.replicationMethod === null ? null : humanize(info.replicationMethod),
  );
  text(
    'management',
    'Management style',
    info.activelyManaged === null ? null : info.activelyManaged ? 'Active' : 'Passive',
  );
  text('dividend-treatment', 'Dividend treatment', info.dividendTreatment);
  text('distribution-tax', 'Distribution tax treatment', readLabel(TAX_TREATMENTS, info.distributionTaxTreatment));
  text('income-tax', 'Income tax type', readLabel(INCOME_TAX_TYPES, info.incomeTaxType));
  text(
    'max-short-term-rate',
    'Max ST capital gains rate',
    info.maxShortTermCapitalGainsRate === null ? null : formatPercentFigure(info.maxShortTermCapitalGainsRate),
  );
  text(
    'max-long-term-rate',
    'Max LT capital gains rate',
    info.maxLongTermCapitalGainsRate === null ? null : formatPercentFigure(info.maxLongTermCapitalGainsRate),
  );
  text('primary-advisor', 'Primary advisor', info.primaryAdvisor);
  text('distributor', 'Distributor', info.distributor);
  const identifiers = [
    { name: 'ISIN', value: info.isin },
    { name: 'CUSIP', value: info.cusip },
    { name: 'FIGI', value: info.figi },
  ].filter((identifier): identifier is { name: string; value: string } => identifier.value !== null);
  if (identifiers.length > 0) {
    rows.push({
      id: 'identifiers',
      label: 'Identifiers',
      kind: 'identifiers',
      primary: identifiers[0],
      more: identifiers.slice(1),
    });
  }
  if (info.cfiCode !== null) rows.push({ id: 'cfi-code', label: 'CFI code', kind: 'copy', value: info.cfiCode });
  return rows;
};

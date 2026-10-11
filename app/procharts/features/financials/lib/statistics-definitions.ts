/**
 * The Statistics definition sheet's texts (financials-statistics.html, "Show definition · open"):
 * the metric's name without the row's unit, and one or two sentences on how the row is computed,
 * written from the Statistics formula table. They name no source: a company without SEC
 * statements reads the same rows from TradingView's figures.
 */
import type { StatisticsRowId } from '@/features/financials/types';

/** `title`: the metric's name, "Return on equity" for the row label "Return on equity %". */
export const STATISTICS_DEFINITIONS: Record<StatisticsRowId, { title: string; text: string }> = {
  'total-common-shares-outstanding': {
    title: 'Total common shares outstanding',
    text: 'The number of common shares outstanding at the end of each period. Current shows the most recently reported count.',
  },
  'free-float': {
    title: 'Free float',
    text: 'The shares available for public trading: shares outstanding less those held by insiders, strategic holders and other long-term owners. Only a current figure is shown.',
  },
  'number-of-employees': {
    title: 'Number of employees',
    text: 'The number of people the company employed in its latest report. Only a current figure is shown.',
  },
  'number-of-shareholders': {
    title: 'Number of shareholders',
    text: "The number of holders of record of the company's common shares in its latest report. Only a current figure is shown.",
  },
  'price-to-earnings': {
    title: 'Price to earnings ratio',
    text: 'The share price at the end of the period divided by diluted earnings per share: fiscal-year earnings in annual columns, trailing twelve months in quarterly columns and Current, which uses the latest close. The cell stays empty when earnings are zero or negative.',
  },
  'price-to-sales': {
    title: 'Price to sales ratio',
    text: 'Market capitalization, the period-end share price times weighted diluted shares, divided by revenue. Annual columns use the fiscal year; quarterly columns and Current use the trailing twelve months.',
  },
  'price-to-cash-flow': {
    title: 'Price to cash flow ratio',
    text: 'Market capitalization divided by cash from operating activities, over the fiscal year or the trailing twelve months. The cell stays empty when operating cash flow is zero or negative.',
  },
  'price-to-book': {
    title: 'Price to book ratio',
    text: "The share price divided by book value per share, which is common shareholders' equity over the common shares outstanding at the end of the period. The cell stays empty when book value is zero or negative.",
  },
  'enterprise-value': {
    title: 'Enterprise value',
    text: 'Market capitalization plus total debt, minority interest and preferred equity, minus cash and short-term investments, all at the end of the period.',
  },
  'enterprise-value-to-ebitda': {
    title: 'Enterprise value to EBITDA ratio',
    text: 'Enterprise value divided by EBITDA (earnings before interest, taxes, depreciation and amortization) over the fiscal year or the trailing twelve months. The cell stays empty when EBITDA is zero or negative.',
  },
  'price-to-sales-forward': {
    title: 'Price to sales forward',
    text: 'Market capitalization divided by the consensus revenue estimate for the next twelve months, or for the next fiscal year in annual columns.',
  },
  'price-to-earnings-forward': {
    title: 'Price to earnings forward',
    text: 'Share price divided by the consensus estimate of adjusted earnings per share for the next twelve months, or for the next fiscal year in annual columns.',
  },
  'price-to-book-forward': {
    title: 'Price to book forward',
    text: 'Share price divided by the consensus estimate of book value per share.',
  },
  'enterprise-value-to-ebitda-forward': {
    title: 'Enterprise value to EBITDA forward',
    text: 'Enterprise value divided by the consensus EBITDA estimate for the next twelve months, or for the next fiscal year in annual columns.',
  },
  'enterprise-value-to-ebit-forward': {
    title: 'Enterprise value to EBIT forward',
    text: 'Enterprise value divided by the consensus EBIT estimate for the next twelve months, or for the next fiscal year in annual columns.',
  },
  'enterprise-value-to-revenue-forward': {
    title: 'Enterprise value to revenue forward',
    text: 'Enterprise value divided by the consensus revenue estimate for the next twelve months, or for the next fiscal year in annual columns.',
  },
  'return-on-assets': {
    title: 'Return on assets',
    text: 'Net income as a percentage of average total assets, averaging the balance at the end of the period and a year earlier. Quarterly columns and Current use trailing twelve-month net income.',
  },
  'return-on-equity': {
    title: 'Return on equity',
    text: "Net income as a percentage of average shareholders' equity without minority interest, averaging the end of the period and a year earlier. Quarterly columns and Current use trailing twelve-month net income.",
  },
  'return-on-invested-capital': {
    title: 'Return on invested capital',
    text: "Net income as a percentage of average invested capital, which is shareholders' equity plus long-term debt, averaged over the end of the period and a year earlier. Quarterly columns and Current use the trailing twelve months.",
  },
  'gross-margin': {
    title: 'Gross margin',
    text: 'Gross profit as a percentage of revenue for the same period: the fiscal year in annual columns, the single quarter in quarterly columns and Current.',
  },
  'operating-margin': {
    title: 'Operating margin',
    text: 'Operating income as a percentage of revenue for the same period: the fiscal year in annual columns, the single quarter in quarterly columns and Current.',
  },
  'ebitda-margin': {
    title: 'EBITDA margin',
    text: 'EBITDA as a percentage of revenue for the same period: the fiscal year in annual columns, the single quarter in quarterly columns and Current.',
  },
  'net-margin': {
    title: 'Net margin',
    text: 'Net income as a percentage of revenue for the same period: the fiscal year in annual columns, the single quarter in quarterly columns and Current.',
  },
  'quick-ratio': {
    title: 'Quick ratio',
    text: 'Current assets minus inventory, divided by current liabilities, at the end of the period: how far short-term obligations are covered without selling inventory.',
  },
  'current-ratio': {
    title: 'Current ratio',
    text: 'Current assets divided by current liabilities at the end of the period.',
  },
  'inventory-turnover': {
    title: 'Inventory turnover',
    text: 'Cost of goods sold divided by average inventory, averaging the end of the period and a year earlier: how many times the inventory is sold and replaced. Quarterly columns and Current use the trailing twelve months.',
  },
  'asset-turnover': {
    title: 'Asset turnover',
    text: 'Revenue divided by average total assets, averaging the end of the period and a year earlier: the revenue each dollar of assets brings in. Quarterly columns and Current use the trailing twelve months.',
  },
  'debt-to-assets': {
    title: 'Debt to assets ratio',
    text: 'Total debt divided by total assets at the end of the period.',
  },
  'debt-to-equity': {
    title: 'Debt to equity ratio',
    text: "Total debt divided by shareholders' equity without minority interest, at the end of the period.",
  },
  'long-term-debt-to-total-assets': {
    title: 'Long term debt to total assets ratio',
    text: 'Long-term debt divided by total assets at the end of the period.',
  },
  'long-term-debt-to-total-equity': {
    title: 'Long term debt to total equity ratio',
    text: "Long-term debt divided by shareholders' equity without minority interest, at the end of the period.",
  },
  'revenue-per-share': {
    title: 'Revenue per share',
    text: 'Revenue divided by weighted average diluted shares: the fiscal year in annual columns, the trailing twelve months in quarterly columns and Current.',
  },
  'operating-cash-flow-per-share': {
    title: 'Operating cash flow per share',
    text: 'Cash from operating activities divided by weighted average diluted shares, over the fiscal year or the trailing twelve months.',
  },
  'free-cash-flow-per-share': {
    title: 'Free cash flow per share',
    text: 'Free cash flow, operating cash flow less capital expenditures, divided by weighted average diluted shares, over the fiscal year or the trailing twelve months.',
  },
  'ebit-per-share': {
    title: 'EBIT per share',
    text: 'Earnings before interest and taxes divided by weighted average diluted shares, over the fiscal year or the trailing twelve months.',
  },
  'ebitda-per-share': {
    title: 'EBITDA per share',
    text: 'Earnings before interest, taxes, depreciation and amortization divided by weighted average diluted shares, over the fiscal year or the trailing twelve months.',
  },
  'book-value-per-share': {
    title: 'Book value per share',
    text: "Common shareholders' equity divided by the common shares outstanding at the end of the period.",
  },
  'total-debt-per-share': {
    title: 'Total debt per share',
    text: "Total debt at the end of the period divided by the period's weighted average diluted shares.",
  },
  'cash-per-share': {
    title: 'Cash per share',
    text: "Cash and short-term investments at the end of the period divided by the period's weighted average diluted shares.",
  },
  'net-current-asset-value-per-share': {
    title: 'Net current asset value per share',
    text: 'Current assets minus total liabilities and preferred equity, divided by the common shares outstanding at the end of the period.',
  },
  'tangible-book-value-per-share': {
    title: 'Tangible book value per share',
    text: "Common shareholders' equity less goodwill and intangible assets, divided by the common shares outstanding at the end of the period.",
  },
  'working-capital-per-share': {
    title: 'Working capital per share',
    text: 'Current assets minus current liabilities, divided by the common shares outstanding at the end of the period.',
  },
  'capex-per-share': {
    title: 'CapEx per share',
    text: 'Capital expenditures divided by weighted average diluted shares, over the fiscal year or the trailing twelve months, shown as a positive figure.',
  },
};

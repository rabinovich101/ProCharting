/**
 * The Dividends tab (financials-earnings-dividends.html, Dividends). TradingView decides payer or
 * non-payer, as on the Overview. A payer shows TradingView's top stats, the annual dividend history
 * over every fiscal year (`resolveDividendHistory`, the Overview Dividend history card's
 * computation) as a paged chart above its Metrics table, and the payout history.
 *
 * The payout history has one source per table, never merged, decided in this order: the quote
 * document still loading → loading rows (so the table never flips from Yahoo to TradingView on one
 * visit); a Yahoo document → its rows; the quote document's rows; Yahoo still loading → loading
 * rows; otherwise the block is omitted. The scanner splices Yahoo in only while the quote websocket
 * is not covering the payer. Both documents are read through `quote-document.ts`. Pure.
 */
import { resolveDividendHistory } from '@/features/financials/lib/dividends/dividend-history';
import { readSourceReadiness } from '@/features/financials/lib/financials-poll';
import { TRADINGVIEW_UNAVAILABLE_COPY } from '@/features/financials/lib/overview/overview-copy';
import {
  buildDividendSummary,
  describeDividendNonPayer,
  isDividendNonPayer,
} from '@/features/financials/lib/overview/overview-tradingview';
import {
  readQuoteDocument,
  readQuotePayouts,
  readYahooDividendsDocument,
} from '@/features/financials/lib/quote-document';
import {
  computeAnswerStatistics,
  readRatioSourceReadiness,
} from '@/features/financials/lib/statistics-view-model';
import type {
  CardChartSeries,
  ChartColumn,
  PeriodMetricsTableModel,
  TabFact,
} from '@/features/financials/types';
import {
  NO_VALUE,
  formatCalendarDate,
  formatCompactFigure,
  formatPayoutAmount,
} from '@/lib/financial-number-format';
import type { FinancialsReady } from '@/types/financials';

import type { TradingViewHistoryDocument } from '../../../../../packages/scanner-core/src/financials/document.ts';

/** The payout history lists the newest nine distributions, declared ones included. */
export const DIVIDEND_PAYOUT_ROW_COUNT = 9;

export const YAHOO_PAYOUTS_NOTE =
  "Ex-dividend dates and amounts from Yahoo Finance. Record and payment dates and the frequency aren't available from this source.";

/** A dividend amount is per share in the listing's currency: US listings, USD. */
const PRICE_CURRENCY = 'USD';

const DIVIDENDS_PER_SHARE_LABEL = 'Dividends per share (FY)';
/** The tooltip's name for the yield; the legend and the table row add " %". */
const DIVIDEND_YIELD_LABEL = 'Dividend yield (FY)';

interface DividendMetricRow {
  id: string;
  label: string;
  /** The charted rows' accent, their series' colour; `null` for a plain row. */
  colorVar: string | null;
}

/** The Metrics table's rows, in order. The first two are charted. */
export const DIVIDEND_METRIC_ROWS: readonly DividendMetricRow[] = [
  { id: 'dividends-per-share', label: DIVIDENDS_PER_SHARE_LABEL, colorVar: '--viz-series-1' },
  { id: 'dividend-yield', label: `${DIVIDEND_YIELD_LABEL} %`, colorVar: '--viz-series-2' },
  { id: 'payout-ratio', label: 'Payout ratio (FY) %', colorVar: null },
];

const FACT_LABELS = [
  { id: 'last-ex-dividend-date', label: 'Last ex-dividend date' },
  { id: 'last-payment-date', label: 'Last payment date' },
  { id: 'dividend-amount', label: 'Dividend amount' },
  { id: 'dividend-yield-ttm', label: 'Dividend yield TTM' },
] as const;

type DividendsFactId = (typeof FACT_LABELS)[number]['id'];

/** The four top stats with no values: the loading frame keeps the labels. */
export const DIVIDENDS_LOADING_FACTS: readonly TabFact[] = FACT_LABELS.map(({ id, label }) => ({
  id,
  label,
  text: NO_VALUE,
  unit: null,
  srPrefix: null,
}));

export interface DividendPayoutRow {
  id: string;
  /** "Aug 10, 2026". */
  exDateText: string;
  /** "—" when the source has none (every Yahoo row). */
  recordDateText: string;
  /** "—" on a declared row with no payment date yet, and on every Yahoo row. */
  paymentDateText: string;
  /** Three decimals: "0.270". */
  amountText: string;
  /** TradingView's type as sent ("Quarterly", "Other"); "—" on Yahoo rows. */
  frequencyText: string;
}

export type DividendPayoutsState =
  | { status: 'loading' }
  | { status: 'absent' }
  | {
      status: 'ready';
      source: 'tradingview' | 'yahoo';
      /** The source note under the title (Yahoo rows), else `null`. */
      note: string | null;
      /** Newest first, at most `DIVIDEND_PAYOUT_ROW_COUNT`. */
      rows: DividendPayoutRow[];
    };

export type DividendsHistoryState =
  | { status: 'loading' }
  /** One line in place of the chart and the table (DESIGN § States, the Dividend history copies). */
  | { status: 'unavailable'; message: string }
  | {
      status: 'ready';
      /** Every fiscal year, oldest → newest: `FY2025` / "2025". */
      columns: ChartColumn[];
      /** Dividends per share (FY) bars on the right axis, the FY yield line on the left. */
      series: CardChartSeries[];
      table: PeriodMetricsTableModel;
    };

export type DividendsTabModel =
  | { kind: 'loading' }
  /** No TradingView document: payer or non-payer cannot be told, so the tab is one line. */
  | { kind: 'unavailable'; message: string }
  /** The settled fact: "AAOI paid no dividends in fiscal years 2013 to 2025 and has not …". */
  | { kind: 'non-payer'; message: string }
  | {
      kind: 'payer';
      facts: TabFact[];
      history: DividendsHistoryState;
      payouts: DividendPayoutsState;
    };

export interface DividendsTabModelInput {
  response: FinancialsReady;
  /** From the hook state: a pending source reads `loading` only while polling. */
  isPolling: boolean;
  /** The listing is a depositary receipt (the "USD · per ADR" note on a TradingView table). */
  isDepositaryReceipt: boolean;
  /** The ticker for the non-payer sentence. */
  displaySymbol: string;
  /** Pinned in tests; `Date.now()` in the component. */
  nowMs: number;
}

/** TradingView's scalars: the latest ex-date and payment date, the amount and the TTM yield. */
export const buildDividendsFacts = (document: TradingViewHistoryDocument): TabFact[] => {
  const summary = buildDividendSummary(document);
  const texts: Record<DividendsFactId, string> = {
    'last-ex-dividend-date': summary.lastExDateText,
    'last-payment-date': summary.lastPaymentDateText,
    'dividend-amount': summary.lastPaymentText,
    'dividend-yield-ttm': summary.yieldTtmText,
  };
  return FACT_LABELS.map(({ id, label }) => ({
    id,
    label,
    text: texts[id],
    unit: id === 'dividend-amount' && texts[id] !== NO_VALUE ? PRICE_CURRENCY : null,
    srPrefix: null,
  }));
};

/** The newest rows of an oldest → newest list, newest first. */
const takeNewest = <Row>(rows: readonly Row[]): Row[] =>
  rows.slice(-DIVIDEND_PAYOUT_ROW_COUNT).reverse();

const formatOptionalDate = (isoDate: string | null) =>
  isoDate === null ? NO_VALUE : formatCalendarDate(isoDate);

export const buildDividendPayouts = (
  response: FinancialsReady,
  isPolling: boolean,
): DividendPayoutsState => {
  const quoteReadiness = readSourceReadiness(response.sections.quote, isPolling);
  if (quoteReadiness === 'loading') return { status: 'loading' };
  const yahooReadiness = readSourceReadiness(response.sections.yahooDividends, isPolling);
  const yahoo = readYahooDividendsDocument(response, yahooReadiness);
  if (yahoo !== null && yahoo.payouts.length > 0) {
    return {
      status: 'ready',
      source: 'yahoo',
      note: YAHOO_PAYOUTS_NOTE,
      rows: takeNewest(yahoo.payouts).map((payout, index) => ({
        // A special and a regular payout can share an ex-date.
        id: `${payout.exDate}:${index}`,
        exDateText: formatCalendarDate(payout.exDate),
        recordDateText: NO_VALUE,
        paymentDateText: NO_VALUE,
        amountText: formatPayoutAmount(payout.amount),
        frequencyText: NO_VALUE,
      })),
    };
  }
  const payouts = readQuotePayouts(readQuoteDocument(response, quoteReadiness));
  if (payouts !== null) {
    return {
      status: 'ready',
      source: 'tradingview',
      note: null,
      rows: takeNewest(payouts).map((payout, index) => ({
        id: `${payout.exDate}:${index}`,
        exDateText: formatCalendarDate(payout.exDate),
        recordDateText: formatOptionalDate(payout.recordDate),
        paymentDateText: formatOptionalDate(payout.paymentDate),
        amountText: formatPayoutAmount(payout.amount),
        frequencyText: payout.frequency ?? NO_VALUE,
      })),
    };
  }
  return yahooReadiness === 'loading' ? { status: 'loading' } : { status: 'absent' };
};

const formatMetric = (value: number | null) =>
  formatCompactFigure(value, { fixedSmallFigures: true });

const buildDividendsHistory = ({
  response,
  isPolling,
  isDepositaryReceipt,
  nowMs,
}: DividendsTabModelInput): DividendsHistoryState => {
  const readiness = readRatioSourceReadiness(response, isPolling);
  const history = resolveDividendHistory(response, {
    readiness,
    statistics: computeAnswerStatistics(response, readiness, nowMs),
    isPolling,
  });
  if (history.status === 'loading') return history;
  if (history.status === 'unavailable') return { status: 'unavailable', message: history.message };
  const { currency, dividendsPerShare, dividendYield, payoutRatio } = history;
  const columns = history.periods.map((period) => ({
    id: period.id,
    label: String(period.fiscalYear),
  }));
  return {
    status: 'ready',
    columns,
    series: [
      {
        id: 'dividends-per-share',
        legendLabel: DIVIDENDS_PER_SHARE_LABEL,
        tooltipLabel: DIVIDENDS_PER_SHARE_LABEL,
        colorVar: '--viz-series-1',
        mark: 'bar',
        axis: 'value',
        valueKind: 'per-share',
        values: dividendsPerShare,
      },
      {
        id: 'dividend-yield',
        legendLabel: `${DIVIDEND_YIELD_LABEL} %`,
        tooltipLabel: DIVIDEND_YIELD_LABEL,
        colorVar: '--viz-series-2',
        mark: 'line',
        axis: 'percent',
        valueKind: 'percent',
        values: dividendYield,
      },
    ],
    table: {
      ariaLabel: 'Dividend metrics',
      currency,
      columns,
      rows: [dividendsPerShare, dividendYield, payoutRatio].map((values, index) => ({
        ...DIVIDEND_METRIC_ROWS[index],
        cells: values.map((value) => ({ text: formatMetric(value), tone: null })),
      })),
      unitNote:
        history.source === 'tradingview' && isDepositaryReceipt ? `${currency} · per ADR` : null,
    },
  };
};

export const buildDividendsTabModel = (input: DividendsTabModelInput): DividendsTabModel => {
  const { response, isPolling, displaySymbol } = input;
  const tradingviewReadiness = readSourceReadiness(response.sections.tradingview, isPolling);
  if (tradingviewReadiness === 'loading') return { kind: 'loading' };
  const document = tradingviewReadiness === 'ready' ? response.tradingview : null;
  if (!document) return { kind: 'unavailable', message: TRADINGVIEW_UNAVAILABLE_COPY };
  if (isDividendNonPayer(document)) {
    return { kind: 'non-payer', message: describeDividendNonPayer(displaySymbol, document) };
  }
  return {
    kind: 'payer',
    facts: buildDividendsFacts(document),
    history: buildDividendsHistory(input),
    payouts: buildDividendPayouts(response, isPolling),
  };
};

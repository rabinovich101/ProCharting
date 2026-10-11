/**
 * Turns one ticker's quote-websocket answer (every `qsd` `v` merged) into the stored
 * `TradingViewQuoteDocument`: every array oldest -> newest, a missing value `null`.
 *
 * Every object is built as a literal in the interface's key order and the merged values are never
 * spread, so the JSON text, and the hash the change-only write compares, depends only on the
 * values: not on how TradingView split them across `qsd` frames or ordered their keys.
 */
import { FINANCIALS_SCHEMA_VERSION, TRADINGVIEW_QUOTE_CONTENT_REVISION } from './document.ts';
import type {
  QuoteGroupStatus,
  TradingViewEstimatePoint,
  TradingViewForwardRatio,
  TradingViewPayout,
  TradingViewQuoteDocument,
  TradingViewQuoteGroup,
  TradingViewReportDate,
} from './document.ts';
import { TRADINGVIEW_QUOTE_GROUP_KEYS } from './tradingview-quote-fields.ts';
import type { TradingViewQuoteField } from './tradingview-quote-fields.ts';

/** One ticker's merged `v`, keyed by field name. */
export type TradingViewQuoteValues = Readonly<Record<string, unknown>>;

export interface NormalizedTradingViewQuote {
  /** `null` when every group is `none` or `absent`. */
  document: TradingViewQuoteDocument | null;
  /** Judged on the key fields alone, so the session canary can read them without a document. */
  groups: Record<TradingViewQuoteGroup, QuoteGroupStatus>;
}

type RatioSeries = Partial<Record<TradingViewForwardRatio, (number | null)[]>>;

/** In `TradingViewForwardRatio` order, which is the stored key order. */
const FORWARD_RATIO_FIELDS: readonly {
  ratio: TradingViewForwardRatio;
  annual: TradingViewQuoteField;
  quarterly: TradingViewQuoteField;
}[] = [
  { ratio: 'price-to-sales', annual: 'price_sales_fwd_fy_h', quarterly: 'price_sales_fwd_fq_h' },
  {
    ratio: 'price-to-earnings',
    annual: 'price_earnings_fwd_fy_h',
    quarterly: 'price_earnings_fwd_fq_h',
  },
  { ratio: 'price-to-book', annual: 'price_book_fwd_fy_h', quarterly: 'price_book_fwd_fq_h' },
  {
    ratio: 'enterprise-value-to-ebitda',
    annual: 'enterprise_value_ebitda_fwd_fy_h',
    quarterly: 'enterprise_value_ebitda_fwd_fq_h',
  },
  {
    ratio: 'enterprise-value-to-ebit',
    annual: 'enterprise_value_ebit_fwd_fy_h',
    quarterly: 'enterprise_value_ebit_fwd_fq_h',
  },
  {
    ratio: 'enterprise-value-to-revenue',
    annual: 'enterprise_value_sales_fwd_fy_h',
    quarterly: 'enterprise_value_sales_fwd_fq_h',
  },
];

const DIVIDEND_FIELDS = [
  'dividend_ex_date_h',
  'dividend_record_date_h',
  'dividend_payment_date_h',
  'dividend_amount_h',
  'dividend_type_h',
] as const satisfies readonly TradingViewQuoteField[];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Own keys only: a merged `v` is TradingView's JSON, never trusted for its prototype. */
const readField = (values: TradingViewQuoteValues, field: TradingViewQuoteField): unknown =>
  Object.hasOwn(values, field) ? values[field] : undefined;

const isLabel = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** `YYYY`, `YYYY-Qn` and `YYYY-Hn` labels sort correctly as text. */
const comparePeriods = (left: { period: string }, right: { period: string }): number =>
  left.period < right.period ? -1 : left.period > right.period ? 1 : 0;

/** Epoch seconds to epoch ms. */
const toEpochMilliseconds = (value: unknown): number | null => {
  const seconds = toFiniteNumber(value);
  return seconds === null ? null : seconds * 1000;
};

/** `YYYY-MM-DD` in UTC, or `null` outside the range a `Date` holds. */
const toIsoDay = (milliseconds: number): string | null => {
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

/** The UTC day of an epoch-seconds stamp (TradingView's payout dates are 11:59Z). */
const toUtcDay = (value: unknown): string | null => {
  const milliseconds = toEpochMilliseconds(value);
  return milliseconds === null ? null : toIsoDay(milliseconds);
};

/** `ok` when a key field has entries, `none` when one is published and all are empty. */
const readGroupStatus = (
  values: TradingViewQuoteValues,
  group: TradingViewQuoteGroup,
): QuoteGroupStatus => {
  const published = TRADINGVIEW_QUOTE_GROUP_KEYS[group]
    .map((field) => readField(values, field))
    .filter((value): value is unknown[] => Array.isArray(value));
  if (published.length === 0) return 'absent';
  return published.some((entries) => entries.length > 0) ? 'ok' : 'none';
};

/** `earnings_fy_h` / `revenues_fy_h`: reported years then forecasts, sorted by label. */
const readEstimatePoints = (value: unknown): TradingViewEstimatePoint[] => {
  if (!Array.isArray(value)) return [];
  const points = value.flatMap((entry): TradingViewEstimatePoint[] =>
    isRecord(entry) && isLabel(entry.FiscalPeriod)
      ? [
          {
            period: entry.FiscalPeriod,
            actual: toFiniteNumber(entry.Actual),
            estimate: toFiniteNumber(entry.Estimate),
            reported: entry.IsReported === true,
          },
        ]
      : [],
  );
  return points.sort(comparePeriods);
};

/**
 * `earnings_fiscal_period_*_h[i]` with `earnings_release_date_*_h[i]`, both newest first. A label
 * listed twice keeps its first (newest) date. Readers join by label, never by index.
 */
const readReportDates = (labels: unknown, dates: unknown): TradingViewReportDate[] => {
  if (!Array.isArray(labels) || !Array.isArray(dates)) return [];
  const releasedAtByPeriod = new Map<string, number>();
  labels.forEach((label: unknown, index) => {
    const releasedAt = toEpochMilliseconds(dates[index]);
    if (!isLabel(label) || releasedAt === null || releasedAtByPeriod.has(label)) return;
    releasedAtByPeriod.set(label, releasedAt);
  });
  return Array.from(
    releasedAtByPeriod,
    ([period, releasedAt]): TradingViewReportDate => ({ period, releasedAt }),
  ).sort(comparePeriods);
};

/** `fiscal_period_*_h` oldest first, or `[]` unless every entry is a label. */
const readForwardLabels = (value: unknown): string[] =>
  Array.isArray(value) && value.every(isLabel) ? [...value].reverse() : [];

/** The ratio arrays whose length equals their labels', oldest first; the rest are unpublished. */
const readRatioSeries = (
  values: TradingViewQuoteValues,
  side: 'annual' | 'quarterly',
  length: number,
): RatioSeries => {
  const series: RatioSeries = {};
  for (const fields of FORWARD_RATIO_FIELDS) {
    const raw = readField(values, fields[side]);
    if (!Array.isArray(raw) || raw.length !== length) continue;
    series[fields.ratio] = raw.map((entry: unknown) => toFiniteNumber(entry)).reverse();
  }
  return series;
};

/**
 * TradingView's Current P/B forward basis: the sum of the next four unreported quarterly book
 * value per share estimates (AAPL 7.808211 + 9.063365 + 9.971307 + 10.36794 = 37.210823).
 * `null` unless those four quarters all have a finite average.
 */
const readNextFourQuartersBookValue = (value: unknown): number | null => {
  if (!Array.isArray(value)) return null;
  const upcoming = value
    .filter(
      (entry: unknown): entry is Record<string, unknown> =>
        isRecord(entry) && entry.IsReported === false && isLabel(entry.FiscalPeriod),
    )
    .map((entry) => ({
      period: entry.FiscalPeriod as string,
      average: isRecord(entry.Estimate) ? toFiniteNumber(entry.Estimate.average) : null,
    }))
    .sort(comparePeriods)
    .slice(0, 4);
  if (upcoming.length < 4) return null;
  let sum = 0;
  for (const { average } of upcoming) {
    if (average === null) return null;
    sum += average;
  }
  return Number(sum.toFixed(6));
};

const formatColumnLengths = (columns: readonly unknown[]): string =>
  DIVIDEND_FIELDS.map(
    (field, index) =>
      `${field} ${Array.isArray(columns[index]) ? (columns[index] as unknown[]).length : 'absent'}`,
  ).join(', ');

const comparePayouts = (left: TradingViewPayout, right: TradingViewPayout): number => {
  if (left.exDate !== right.exDate) return left.exDate < right.exDate ? -1 : 1;
  if (left.amount !== right.amount) return left.amount - right.amount;
  const leftKey = JSON.stringify(left);
  const rightKey = JSON.stringify(right);
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
};

/**
 * The five parallel payout arrays (newest first) as rows, oldest first, declared future rows
 * included. A row without an ex-date or an amount is dropped.
 * @throws when the arrays are not all present with one length: zipping them would put dates
 * against another distribution's amount.
 */
const readPayouts = (ticker: string, values: TradingViewQuoteValues): TradingViewPayout[] => {
  const columns = DIVIDEND_FIELDS.map((field) => readField(values, field));
  const [exDates, recordDates, paymentDates, amounts, types] = columns as unknown[][];
  if (!columns.every(Array.isArray) || columns.some((column) => column.length !== exDates.length)) {
    throw new Error(
      `TradingView dividend arrays for ${ticker} are misaligned (${formatColumnLengths(columns)}).`,
    );
  }
  const rows = new Map<string, TradingViewPayout>();
  exDates.forEach((exDateValue, index) => {
    const exDate = toUtcDay(exDateValue);
    const amount = toFiniteNumber(amounts[index]);
    if (exDate === null || amount === null) return;
    const frequency = types[index];
    const row: TradingViewPayout = {
      exDate,
      recordDate: toUtcDay(recordDates[index]),
      paymentDate: toUtcDay(paymentDates[index]),
      amount: Number(amount.toFixed(6)),
      frequency: typeof frequency === 'string' ? frequency : null,
    };
    rows.set(JSON.stringify(row), row);
  });
  return Array.from(rows.values()).sort(comparePayouts);
};

const readCurrency = (values: TradingViewQuoteValues): string | null => {
  const code = readField(values, 'fundamental_currency_code');
  return typeof code === 'string' && code.trim() ? code.trim() : null;
};

/**
 * One ticker's quote answer as a document, and each group's status.
 * @throws when the payout arrays are misaligned (a per-symbol failure: the stored document stays).
 */
export const normalizeTradingViewQuote = (
  ticker: string,
  values: TradingViewQuoteValues,
): NormalizedTradingViewQuote => {
  const groups: Record<TradingViewQuoteGroup, QuoteGroupStatus> = {
    earnings: readGroupStatus(values, 'earnings'),
    reportDates: readGroupStatus(values, 'reportDates'),
    forward: readGroupStatus(values, 'forward'),
    dividends: readGroupStatus(values, 'dividends'),
  };
  if (Object.values(groups).every((status) => status !== 'ok')) return { document: null, groups };

  const annualPeriods = readForwardLabels(readField(values, 'fiscal_period_fy_h'));
  const quarterlyPeriods = readForwardLabels(readField(values, 'fiscal_period_fq_h'));
  const document: TradingViewQuoteDocument = {
    schemaVersion: FINANCIALS_SCHEMA_VERSION,
    source: 'tradingview-quote',
    contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
    ticker,
    currency: readCurrency(values),
    groups: {
      earnings: groups.earnings,
      reportDates: groups.reportDates,
      forward: groups.forward,
      dividends: groups.dividends,
    },
    annualEarnings: readEstimatePoints(readField(values, 'earnings_fy_h')),
    annualRevenues: readEstimatePoints(readField(values, 'revenues_fy_h')),
    reportDates: {
      quarterly: readReportDates(
        readField(values, 'earnings_fiscal_period_fq_h'),
        readField(values, 'earnings_release_date_fq_h'),
      ),
      annual: readReportDates(
        readField(values, 'earnings_fiscal_period_fy_h'),
        readField(values, 'earnings_release_date_fy_h'),
      ),
    },
    nextReport: {
      releasedAt: toEpochMilliseconds(readField(values, 'earnings_release_next_date')),
      publicationType: toFiniteNumber(readField(values, 'earnings_publication_type_next_fq')),
      annualReleasedAt: toEpochMilliseconds(
        readField(values, 'earnings_release_next_trading_date_fy'),
      ),
    },
    forward: {
      annualPeriods,
      quarterlyPeriods,
      annual: readRatioSeries(values, 'annual', annualPeriods.length),
      quarterly: readRatioSeries(values, 'quarterly', quarterlyPeriods.length),
      ntm: {
        revenue: toFiniteNumber(readField(values, 'revenue_estimate_ntm')),
        eps: toFiniteNumber(readField(values, 'eps_estimate_ntm')),
        ebitda: toFiniteNumber(readField(values, 'ebitda_estimate_ntm')),
        ebit: toFiniteNumber(readField(values, 'ebit_estimate_ntm')),
        'book-value-per-share': readNextFourQuartersBookValue(
          readField(values, 'book_value_per_share_estimates_fq_h'),
        ),
      },
    },
    dividends: groups.dividends === 'ok' ? readPayouts(ticker, values) : [],
  };
  return { document, groups };
};

/**
 * The document's `as_of`: the UTC day of the newest quarterly report, else of the newest annual
 * report, else `null`.
 */
export const readTradingViewQuoteAsOf = (document: TradingViewQuoteDocument): string | null => {
  const newest = document.reportDates.quarterly.at(-1) ?? document.reportDates.annual.at(-1);
  return newest === undefined ? null : toIsoDay(newest.releasedAt);
};

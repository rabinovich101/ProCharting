/**
 * Turns one ticker's quote-websocket answer (every `qsd` `v` merged) into the stored
 * `TradingViewQuoteDocument`: every array oldest -> newest, a missing value `null`.
 *
 * Every object is built as a literal in the interface's key order and the merged values are never
 * spread, so the JSON text, and the hash the change-only write compares, depends only on the
 * values: not on how TradingView split them across `qsd` frames or ordered their keys.
 */
import {
  FINANCIALS_SCHEMA_VERSION,
  TRADINGVIEW_QUOTE_CONTENT_REVISION,
  TRADINGVIEW_VIEW_MODES,
} from './document.ts';
import type {
  QuoteGroupStatus,
  TradingViewEstimatePoint,
  TradingViewForwardRatio,
  TradingViewPayout,
  TradingViewQuoteDocument,
  TradingViewQuoteGroup,
  TradingViewQuoteHistory,
  TradingViewQuoteLayout,
  TradingViewQuoteProfile,
  TradingViewReportDate,
  TradingViewSegmentBreakdown,
  TradingViewViewMode,
} from './document.ts';
import {
  TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS,
  TRADINGVIEW_QUOTE_GROUP_KEYS,
  TRADINGVIEW_QUOTE_HISTORY_FIELDS,
} from './tradingview-quote-fields.ts';
import type {
  TradingViewCapitalStructureField,
  TradingViewQuoteField,
} from './tradingview-quote-fields.ts';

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
 * included. A row without an ex-date or an amount is dropped. A fund's document reads them too.
 * @throws when the arrays are not all present with one length: zipping them would put dates
 * against another distribution's amount.
 */
export const readTradingViewPayouts = (
  ticker: string,
  values: TradingViewQuoteValues,
): TradingViewPayout[] => {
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

/** Trimmed text, or `null` for anything else or blank text. */
const readTrimmedText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

const isYear = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 9999;

/**
 * `new URL(text).href` for an http(s) URL with no username or password, else `null`. A fund's
 * home page reads it too.
 */
export const readTradingViewWebsite = (value: unknown): string | null => {
  const text = readTrimmedText(value);
  if (text === null) return null;
  try {
    const url = new URL(text);
    const isWeb = url.protocol === 'http:' || url.protocol === 'https:';
    return isWeb && url.username === '' && url.password === '' ? url.href : null;
  } catch {
    return null;
  }
};

/** The status reads `business_description` alone; the other fields only fill their slots. */
const readProfile = (values: TradingViewQuoteValues): TradingViewQuoteProfile => {
  const description = readField(values, 'business_description');
  const about = readTrimmedText(description);
  const founded = readField(values, 'founded');
  return {
    status:
      description === undefined || description === null ? 'absent' : about === null ? 'none' : 'ok',
    ceo: readTrimmedText(readField(values, 'ceo')),
    founded: isYear(founded) ? founded : null,
    website: readTradingViewWebsite(readField(values, 'web_site_url')),
    about,
  };
};

/**
 * `revenue_seg_by_*_h`: `[{ date, segments: [{ label, value }] }]`, newest year first as sent.
 * - A year needs an integer `date` 1–9999; a repeated date keeps its first entry. A year whose
 *   `segments` is not an array stays, with no values (MFG By source 2014–2025).
 * - Within a year an entry needs a label with text left after trimming and a finite value; the
 *   first such entry of a label wins. Values are stored as published, negatives included.
 * - Series order is TradingView's: years newest first (sorted here, not trusted as sent), entries
 *   in the order sent, a label entering at its first value `>= 0`. Labels never `>= 0` follow, in
 *   the order first seen. Maps keep a `__proto__` label an ordinary label.
 */
const readSegmentBreakdown = (value: unknown): TradingViewSegmentBreakdown => {
  if (value === undefined || value === null) {
    return { status: 'absent', periods: [], series: [] };
  }
  if (!Array.isArray(value)) return { status: 'none', periods: [], series: [] };
  const segmentsByYear = new Map<number, unknown>();
  for (const entry of value) {
    if (!isRecord(entry) || !isYear(entry.date) || segmentsByYear.has(entry.date)) continue;
    segmentsByYear.set(entry.date, entry.segments);
  }
  const yearsNewestFirst = [...segmentsByYear.keys()].sort((left, right) => right - left);
  const valuesByYear = new Map<number, Map<string, number>>();
  const charted = new Set<string>();
  const seen = new Set<string>();
  for (const year of yearsNewestFirst) {
    const yearValues = new Map<string, number>();
    valuesByYear.set(year, yearValues);
    const segments = segmentsByYear.get(year);
    if (!Array.isArray(segments)) continue;
    for (const segment of segments) {
      if (!isRecord(segment) || typeof segment.label !== 'string') continue;
      const label = segment.label.trim();
      const amount = toFiniteNumber(segment.value);
      if (label === '' || yearValues.has(label) || amount === null) continue;
      yearValues.set(label, amount);
      seen.add(label);
      if (amount >= 0) charted.add(label);
    }
  }
  const labels = [...charted, ...[...seen].filter((label) => !charted.has(label))];
  const yearsOldestFirst = [...yearsNewestFirst].reverse();
  return {
    status: labels.length > 0 ? 'ok' : 'none',
    periods: yearsOldestFirst.map((year) => String(year)),
    series: labels.map((label) => ({
      label,
      values: yearsOldestFirst.map((year) => valuesByYear.get(year)?.get(label) ?? null),
    })),
  };
};

/** A template or view mode name TradingView's own enum has (`TRADINGVIEW_VIEW_MODES`). */
const readLayoutName = (value: unknown): TradingViewViewMode | null =>
  TRADINGVIEW_VIEW_MODES.find((mode) => mode === value) ?? null;

/**
 * `report_type` as sent (`banking`), and `fund_view_modes`, sent as `{ traditional: ['banking'] }`,
 * read as TradingView's `extractTraditionalFundViewMode` reads it: the first `traditional` entry.
 */
const readLayout = (values: TradingViewQuoteValues): TradingViewQuoteLayout => {
  const viewModes = readField(values, 'fund_view_modes');
  const traditional =
    isRecord(viewModes) && Object.hasOwn(viewModes, 'traditional')
      ? viewModes.traditional
      : undefined;
  return {
    reportType: readLayoutName(readField(values, 'report_type')),
    viewMode: Array.isArray(traditional) ? readLayoutName(traditional[0]) : null,
  };
};

/** Every capital structure field, in list order, `null` when not sent. */
const readCapitalStructure = (
  values: TradingViewQuoteValues,
): Record<TradingViewCapitalStructureField, number | null> =>
  Object.fromEntries(
    TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS.map((field) => [
      field,
      toFiniteNumber(readField(values, field)),
    ]),
  ) as Record<TradingViewCapitalStructureField, number | null>;

/** The history arrays whose length equals their labels', oldest first, in list order. */
const readHistorySeries = (
  values: TradingViewQuoteValues,
  period: 'fy' | 'fq',
  length: number,
): TradingViewQuoteHistory['annual'] => {
  const series: TradingViewQuoteHistory['annual'] = {};
  for (const field of TRADINGVIEW_QUOTE_HISTORY_FIELDS) {
    const raw = readField(values, `${field}_${period}_h`);
    if (!Array.isArray(raw) || raw.length !== length) continue;
    series[field] = raw.map((entry: unknown) => toFiniteNumber(entry)).reverse();
  }
  return series;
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
      annualExactReleasedAt: toEpochMilliseconds(
        readField(values, 'earnings_release_next_date_fy'),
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
    dividends: groups.dividends === 'ok' ? readTradingViewPayouts(ticker, values) : [],
    profile: readProfile(values),
    segments: {
      bySource: readSegmentBreakdown(readField(values, 'revenue_seg_by_business_h')),
      byCountry: readSegmentBreakdown(readField(values, 'revenue_seg_by_region_h')),
    },
    layout: readLayout(values),
    capitalStructure: readCapitalStructure(values),
    // The `_fy_h` / `_fq_h` arrays share the forward ratios' labels.
    history: {
      annualPeriods,
      quarterlyPeriods,
      annual: readHistorySeries(values, 'fy', annualPeriods.length),
      quarterly: readHistorySeries(values, 'fq', quarterlyPeriods.length),
    },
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

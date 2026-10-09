/**
 * Turns one TradingView scanner row (values in `FINANCIALS_HISTORY_COLUMNS` order) into the stored
 * `TradingViewHistoryDocument`: every series oldest -> newest, a missing value `null`.
 */
import { FINANCIALS_SCHEMA_VERSION } from './document.ts';
import type {
  TradingViewEstimatePoint,
  TradingViewHistoryDocument,
  TradingViewHistoryField,
} from './document.ts';
import {
  FINANCIALS_HISTORY_COLUMNS,
  TRADINGVIEW_HISTORY_SERIES,
  TRADINGVIEW_SCALAR_COLUMNS,
  TRADINGVIEW_TIME_COLUMNS,
} from './tradingview-fields.ts';
import type { FinancialsHistoryColumn } from './tradingview-fields.ts';

type Series = (number | null)[];
type SeriesByField = Partial<Record<TradingViewHistoryField, Series>>;

interface PeriodHistory<Period> {
  periods: Period[];
  series: SeriesByField;
}

const COLUMN_INDEX = new Map<FinancialsHistoryColumn, number>(
  FINANCIALS_HISTORY_COLUMNS.map((column, index) => [column, index]),
);
const QUARTER_LABEL = /^(\d{4})-Q([1-4])$/;
/** How far a misplaced fiscal-year balance is looked for, in quarterly slots either way. */
const SHIFT_SEARCH_SLOTS = 3;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** The scanner sends `time` columns as epoch seconds. */
const toEpochMilliseconds = (value: number | null): number | null => {
  if (value === null || value <= 0) return null;
  return value < 1_000_000_000_000 ? value * 1000 : value;
};

/** Year * 12 + month, in UTC, for counting whole months between two period ends. */
const toMonthIndex = (epochSeconds: number): number => {
  const date = new Date(epochSeconds * 1000);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
};

const formatQuarterLabel = (ordinal: number): string =>
  `${Math.floor(ordinal / 4)}-Q${(ordinal % 4) + 1}`;

/** A history column as TradingView sent it (newest first), or `null` when it is not published. */
const readSeries = (values: readonly unknown[], column: FinancialsHistoryColumn): Series | null => {
  const raw = values[COLUMN_INDEX.get(column) ?? -1];
  return Array.isArray(raw) ? raw.map(toFiniteNumber) : null;
};

const readNumber = (values: readonly unknown[], column: FinancialsHistoryColumn): number | null =>
  toFiniteNumber(values[COLUMN_INDEX.get(column) ?? -1]);

const hasAnyValue = (series: SeriesByField): boolean =>
  Object.values(series).some((values) => values?.some((value) => value !== null));

/** Pads a newest-first series with nulls at the old end, cuts it to `length`, flips it. */
const alignOldestFirst = (newestFirst: Series, length: number): Series =>
  Array.from({ length }, (_, slot) => newestFirst[slot] ?? null).reverse();

const negateValue = (value: number | null): number | null =>
  value === null || value === 0 ? value : -value;

const readSeriesByField = (
  values: readonly unknown[],
  side: 'annual' | 'quarterly',
): Map<TradingViewHistoryField, Series> => {
  const found = new Map<TradingViewHistoryField, Series>();
  for (const series of TRADINGVIEW_HISTORY_SERIES) {
    const column = series[side];
    const newestFirst = column === null ? null : readSeries(values, column);
    if (newestFirst === null) continue;
    found.set(series.field, series.negated ? newestFirst.map(negateValue) : newestFirst);
  }
  return found;
};

const alignSeries = (found: Map<TradingViewHistoryField, Series>, length: number): SeriesByField =>
  Object.fromEntries(
    Array.from(found, ([field, newestFirst]) => [field, alignOldestFirst(newestFirst, length)]),
  );

const findLongestLength = (found: Map<TradingViewHistoryField, Series>, floor: number): number =>
  Math.max(floor, ...Array.from(found.values(), (series) => series.length));

/** `fiscal_period_fy_h` as whole years, newest first, or `null` when any entry is unusable. */
const readFiscalYears = (values: readonly unknown[]): number[] | null => {
  const years = readSeries(values, 'fiscal_period_fy_h');
  if (years === null || years.length === 0) return null;
  return years.every((year): year is number => year !== null && Number.isInteger(year))
    ? years
    : null;
};

/**
 * Annual series keyed by `fiscal_period_fy_h`. A series longer than the year list continues it one
 * year per slot. TradingView's fiscal year is its own label: a year ending January-May is the
 * previous calendar year (NVDA's year to 2026-01-25 is 2025), unlike the SEC filer's own FY2026.
 */
const buildAnnualHistory = (values: readonly unknown[]): PeriodHistory<number> => {
  const years = readFiscalYears(values);
  const found = readSeriesByField(values, 'annual');
  if (years === null) return { periods: [], series: {} };
  const length = findLongestLength(found, years.length);
  const oldestKnown = years[years.length - 1];
  const periods = Array.from({ length }, (_, slot) =>
    slot < years.length ? years[slot] : oldestKnown - (slot - years.length + 1),
  ).reverse();
  const series = alignSeries(found, length);
  return hasAnyValue(series) ? { periods, series } : { periods: [], series: {} };
};

/**
 * The fiscal quarter of slot 0 of the quarterly arrays, as year * 4 + (quarter - 1).
 *
 * `fiscal_period_current` is TradingView's own label for the latest statement quarter, and it
 * follows a change of fiscal year (FUBO's June 2026 quarter is 2026-Q3) where the end dates do not.
 * Semiannual reporters carry `2026-H1` there instead, so the second source counts quarters from the
 * last fiscal-year end to the last quarter end. The estimate arrays are not used: they run ahead of
 * the statements on report day (DAL on 2026-10-09: `revenues_fq_h` had 2026-Q3 reported while the
 * statements still ended at 2026-Q2).
 */
const findNewestQuarterOrdinal = (
  values: readonly unknown[],
  fiscalYears: number[] | null,
): number | null => {
  const current = values[COLUMN_INDEX.get('fiscal_period_current') ?? -1];
  const currentEnd = readNumber(values, 'fiscal_period_end_current');
  const quarterEnd = readNumber(values, 'fiscal_period_end_fq');
  const label = typeof current === 'string' ? current.match(QUARTER_LABEL) : null;
  if (label !== null && currentEnd !== null && currentEnd === quarterEnd) {
    return Number(label[1]) * 4 + Number(label[2]) - 1;
  }
  const yearEnd = readNumber(values, 'fiscal_period_end_fy');
  if (yearEnd === null || quarterEnd === null || fiscalYears === null) return null;
  const quartersAfterYearEnd = Math.round((toMonthIndex(quarterEnd) - toMonthIndex(yearEnd)) / 3);
  if (quartersAfterYearEnd < 0 || quartersAfterYearEnd > 3) return null;
  return fiscalYears[0] * 4 + 3 + quartersAfterYearEnd;
};

const isValueNearSlot = (quarterly: Series, slot: number, value: number): boolean => {
  for (let distance = 1; distance <= SHIFT_SEARCH_SLOTS; distance += 1) {
    if (quarterly[slot - distance] === value || quarterly[slot + distance] === value) return true;
  }
  return false;
};

/**
 * How many quarterly slots carry a trustworthy label.
 *
 * The labels step back one quarter per slot, which assumes TradingView's quarterly arrays have no
 * gaps. Some do: FRO has no 2022-Q4, so every older slot sits one quarter off. A fiscal year's total
 * assets is the balance at its fourth quarter, so it must equal the quarterly total assets in that
 * quarter's slot. When it equals a nearby slot instead, the quarters past the last fiscal year that
 * did line up are dropped. A balance that matches no slot (a restatement) proves nothing either way.
 */
const countLabelledQuarters = (
  values: readonly unknown[],
  newestOrdinal: number,
  fiscalYears: number[] | null,
  length: number,
): number => {
  const annualAssets = readSeries(values, 'total_assets_fy_h');
  const quarterlyAssets = readSeries(values, 'total_assets_fq_h');
  if (fiscalYears === null || annualAssets === null || quarterlyAssets === null) return length;
  let lastConfirmedSlot = 0;
  for (const [index, year] of fiscalYears.entries()) {
    const slot = newestOrdinal - (year * 4 + 3);
    const yearEndAssets = annualAssets[index] ?? null;
    const slotAssets = quarterlyAssets[slot] ?? null;
    if (slot < 0 || yearEndAssets === null || slotAssets === null) continue;
    if (slotAssets === yearEndAssets) lastConfirmedSlot = slot;
    else if (isValueNearSlot(quarterlyAssets, slot, yearEndAssets)) return lastConfirmedSlot + 1;
  }
  return length;
};

const buildQuarterlyHistory = (values: readonly unknown[]): PeriodHistory<string> => {
  const fiscalYears = readFiscalYears(values);
  const newestOrdinal = findNewestQuarterOrdinal(values, fiscalYears);
  const found = readSeriesByField(values, 'quarterly');
  if (newestOrdinal === null) return { periods: [], series: {} };
  const longest = findLongestLength(found, 0);
  const length = Math.min(
    longest,
    countLabelledQuarters(values, newestOrdinal, fiscalYears, longest),
  );
  const periods = Array.from({ length }, (_, slot) =>
    formatQuarterLabel(newestOrdinal - slot),
  ).reverse();
  const series = alignSeries(found, length);
  return hasAnyValue(series) ? { periods, series } : { periods: [], series: {} };
};

/** `earnings_fq_h` / `revenues_fq_h`: already oldest first, forecasts after the reported quarters. */
const readEstimates = (
  values: readonly unknown[],
  column: FinancialsHistoryColumn,
): TradingViewEstimatePoint[] => {
  const raw = values[COLUMN_INDEX.get(column) ?? -1];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): TradingViewEstimatePoint[] => {
    if (!isRecord(entry) || typeof entry.FiscalPeriod !== 'string' || !entry.FiscalPeriod)
      return [];
    return [
      {
        period: entry.FiscalPeriod,
        actual: toFiniteNumber(entry.Actual),
        estimate: toFiniteNumber(entry.Estimate),
        reported: entry.IsReported === true,
      },
    ];
  });
};

const readScalarValue = (
  values: readonly unknown[],
  column: FinancialsHistoryColumn,
): number | null => {
  const value = readNumber(values, column);
  return TRADINGVIEW_TIME_COLUMNS.has(column) ? toEpochMilliseconds(value) : value;
};

const readScalars = (values: readonly unknown[]): Record<string, number | null> =>
  Object.fromEntries(
    TRADINGVIEW_SCALAR_COLUMNS.map((column) => [column, readScalarValue(values, column)]),
  );

const readCurrency = (values: readonly unknown[]): string | null => {
  const code = values[COLUMN_INDEX.get('fundamental_currency_code') ?? -1];
  return typeof code === 'string' && code.trim() ? code.trim() : null;
};

/**
 * `null` when TradingView has neither statement history nor estimates for the symbol (ETFs: AMEX:SPY
 * returns null for every history column). A fund's scalars are not stored here.
 *
 * @throws when `values` does not have one entry per `FINANCIALS_HISTORY_COLUMNS` column, because a
 * misaligned row would put every figure under the wrong field.
 */
export const normalizeTradingViewHistory = (
  ticker: string,
  values: unknown[],
): TradingViewHistoryDocument | null => {
  if (values.length !== FINANCIALS_HISTORY_COLUMNS.length) {
    throw new Error(
      `Expected ${FINANCIALS_HISTORY_COLUMNS.length} TradingView values for ${ticker}, got ${values.length}.`,
    );
  }
  const annual = buildAnnualHistory(values);
  const quarterly = buildQuarterlyHistory(values);
  const earnings = readEstimates(values, 'earnings_fq_h');
  const revenues = readEstimates(values, 'revenues_fq_h');
  const hasHistory = annual.periods.length > 0 || quarterly.periods.length > 0;
  if (!hasHistory && earnings.length === 0 && revenues.length === 0) return null;
  return {
    schemaVersion: FINANCIALS_SCHEMA_VERSION,
    source: 'tradingview',
    ticker,
    currency: readCurrency(values),
    annualPeriods: annual.periods,
    quarterlyPeriods: quarterly.periods,
    annual: annual.series,
    quarterly: quarterly.series,
    earnings,
    revenues,
    scalars: readScalars(values),
    earningsReleaseDate: readScalarValue(values, 'earnings_release_date'),
    earningsReleaseNextDate: readScalarValue(values, 'earnings_release_next_date'),
  };
};

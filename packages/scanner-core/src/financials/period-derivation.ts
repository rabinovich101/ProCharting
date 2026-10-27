/**
 * Fiscal calendars for SEC companyfacts: which fiscal year and quarter a reported period belongs
 * to, and how the quarters a filer reports only as year-to-date or full-year totals are recovered.
 * Dates are ISO day strings; the arithmetic runs on UTC day numbers.
 */
import type { PeriodDerivation, StatementKind } from './document.ts';

const DAY_MS = 86_400_000;
const QUARTER_DAYS = 365.25 / 4;
/** A 52/53-week year ends up to six days away from the same date a year earlier. */
const YEAR_END_TOLERANCE_DAYS = 7;
/** How far a quarter end may sit from a whole number of quarters after the year start. */
const QUARTER_END_TOLERANCE_DAYS = 20;
/** Two reported year ends closer than this are the same year end tagged twice. */
const SAME_YEAR_END_DAYS = 14;
const MIN_YEAR_DAYS = 330;
const MAX_YEAR_DAYS = 380;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const toDayNumber = (isoDate: string): number => Date.parse(`${isoDate}T00:00:00Z`) / DAY_MS;

export const toIsoDate = (dayNumber: number): string =>
  new Date(dayNumber * DAY_MS).toISOString().slice(0, 10);

export const isIsoDate = (value: unknown): value is string =>
  typeof value === 'string' && ISO_DATE.test(value) && Number.isFinite(toDayNumber(value));

export type DurationKind = 'year' | 'quarter' | 'half-year' | 'nine-months';

/**
 * The length of a duration fact. The ranges admit 52/53-week calendars: AAPL's 14-week first
 * quarter of FY2023 is 97 days and its 53-week year 370.
 */
export const classifyDuration = (startDay: number, endDay: number): DurationKind | null => {
  const days = endDay - startDay;
  if (days >= MIN_YEAR_DAYS && days <= MAX_YEAR_DAYS) return 'year';
  if (days >= 80 && days <= 100) return 'quarter';
  if (days >= 170 && days <= 200) return 'half-year';
  if (days >= 260 && days <= 290) return 'nine-months';
  return null;
};

/** The same month and day `years` later; 29 February becomes 28 February in a common year. */
const shiftYears = (dayNumber: number, years: number): number => {
  const date = new Date(dayNumber * DAY_MS);
  const year = date.getUTCFullYear() + years;
  const month = date.getUTCMonth();
  const shifted = Date.UTC(year, month, date.getUTCDate());
  const sameMonth = new Date(shifted).getUTCMonth() === month;
  return (sameMonth ? shifted : Date.UTC(year, month + 1, 0)) / DAY_MS;
};

export interface FiscalCalendar {
  /** Every fiscal year end, ascending: the reported ones plus yearly steps over gaps and edges. */
  yearEnds: readonly number[];
  /**
   * The ends of the years a 10-K reported. Only these get an annual column: a year end known
   * only from a 10-Q's year-to-date start has balance-sheet comparatives but no year.
   */
  annualReportYearEnds: ReadonlySet<number>;
}

const mergeYearEnds = (annualEnds: Iterable<number>, boundaries: Iterable<number>): number[] => {
  const ends = [...new Set(annualEnds)].sort((left, right) => left - right);
  for (const boundary of [...new Set(boundaries)].sort((left, right) => left - right)) {
    if (ends.every((end) => Math.abs(end - boundary) >= SAME_YEAR_END_DAYS)) ends.push(boundary);
  }
  return ends.sort((left, right) => left - right);
};

const fillYearGaps = (reported: readonly number[]): number[] => {
  const filled: number[] = [];
  for (const end of reported) {
    const previous = filled.at(-1);
    if (previous !== undefined && end - previous > MAX_YEAR_DAYS) {
      const steps: number[] = [];
      for (
        let step = shiftYears(end, -1);
        step - previous >= MIN_YEAR_DAYS;
        step = shiftYears(step, -1)
      ) {
        steps.unshift(step);
      }
      filled.push(...steps);
    }
    filled.push(end);
  }
  return filled;
};

/**
 * The filer's fiscal year ends, from the ends of its 10-K years and from the starts of its
 * year-to-date 10-Q periods (each starts the day after a year end). Missing years are filled by
 * stepping one calendar year, and the calendar is extended past `firstDay` and `lastDay` the same
 * way, so a quarter after the latest 10-K still finds its year. `null` when no year end is known.
 */
export const buildFiscalCalendar = (
  annualEnds: Iterable<number>,
  yearToDateBoundaries: Iterable<number>,
  firstDay: number,
  lastDay: number,
): FiscalCalendar | null => {
  const annualReportYearEnds = new Set(annualEnds);
  const reported = mergeYearEnds(annualReportYearEnds, yearToDateBoundaries);
  if (reported.length === 0) return null;
  const yearEnds = fillYearGaps(reported);
  while (yearEnds[0] > firstDay - MAX_YEAR_DAYS) yearEnds.unshift(shiftYears(yearEnds[0], -1));
  while (yearEnds[yearEnds.length - 1] < lastDay) {
    yearEnds.push(shiftYears(yearEnds[yearEnds.length - 1], 1));
  }
  return { yearEnds, annualReportYearEnds };
};

export interface FiscalQuarter {
  yearEnd: number;
  quarter: 1 | 2 | 3 | 4;
}

/** The fiscal year and quarter that end on `endDay`, or `null` when it is not a quarter end. */
export const locateFiscalQuarter = (
  calendar: FiscalCalendar,
  endDay: number,
): FiscalQuarter | null => {
  const { yearEnds } = calendar;
  const index = yearEnds.findIndex((yearEnd) => yearEnd >= endDay - YEAR_END_TOLERANCE_DAYS);
  if (index <= 0) return null;
  const elapsed = endDay - yearEnds[index - 1];
  const quarter = Math.round(elapsed / QUARTER_DAYS);
  if (quarter < 1 || quarter > 4) return null;
  if (Math.abs(elapsed - quarter * QUARTER_DAYS) > QUARTER_END_TOLERANCE_DAYS) return null;
  return { yearEnd: yearEnds[index], quarter: quarter as FiscalQuarter['quarter'] };
};

/**
 * The last day a filing may report through and still restate a period ending on `endDay`: the end
 * of the next fiscal year, with a week's slack for 52/53-week years. `null` when the period is in
 * no fiscal year or the calendar has no year after it.
 */
export const findRestatementCutoff = (calendar: FiscalCalendar, endDay: number): number | null => {
  const period = locateFiscalQuarter(calendar, endDay);
  if (period === null) return null;
  const nextYearEnd = calendar.yearEnds[calendar.yearEnds.indexOf(period.yearEnd) + 1];
  return nextYearEnd === undefined ? null : nextYearEnd + YEAR_END_TOLERANCE_DAYS;
};

/** The day after the previous fiscal year end, or `null` for the calendar's first year. */
export const findFiscalYearStart = (calendar: FiscalCalendar, yearEnd: number): number | null => {
  const index = calendar.yearEnds.indexOf(yearEnd);
  return index > 0 ? calendar.yearEnds[index - 1] + 1 : null;
};

/** The position of a fiscal quarter in the calendar; consecutive quarters differ by one. */
export const findQuarterOrdinal = (calendar: FiscalCalendar, period: FiscalQuarter): number =>
  calendar.yearEnds.indexOf(period.yearEnd) * 4 + period.quarter - 1;

/**
 * The fiscal year a year end is named after: the calendar year it ends in, except that a
 * 52/53-week year ending in the first days of January belongs to the year before (Snap-on's
 * fiscal 2021 ended on 2022-01-01).
 */
export const findFiscalYearNumber = (yearEnd: number): number =>
  new Date((yearEnd - YEAR_END_TOLERANCE_DAYS) * DAY_MS).getUTCFullYear();

export interface ReportedAmount {
  value: number;
}

/** The facts a filer reported for one fiscal year of one concept, by duration. */
export interface FiscalYearSlots<Source extends ReportedAmount> {
  year?: Source;
  quarters: [Source?, Source?, Source?, Source?];
  halfYear?: Source;
  nineMonths?: Source;
}

export interface QuarterAmount<Source extends ReportedAmount> {
  value: number;
  derivation: PeriodDerivation;
  /** The reported facts the value was computed from. */
  sources: readonly Source[];
}

type QuarterInput<Source extends ReportedAmount> =
  | Source
  | QuarterAmount<Source>
  | null
  | undefined;

const isQuarterAmount = <Source extends ReportedAmount>(
  input: Source | QuarterAmount<Source>,
): input is QuarterAmount<Source> => 'derivation' in input && 'sources' in input;

const listInputSources = <Source extends ReportedAmount>(
  input: Source | QuarterAmount<Source>,
): readonly Source[] => (isQuarterAmount(input) ? input.sources : [input]);

const reportQuarter = <Source extends ReportedAmount>(
  source: Source | undefined,
): QuarterAmount<Source> | null =>
  source ? { value: source.value, derivation: 'reported', sources: [source] } : null;

/**
 * Whether reported amounts describe the company on one basis, so one can be subtracted from
 * another. A full year restated for a spin-off, less nine months as first reported, is not a
 * fourth quarter (GE's 2019 capital expenditures would come out positive).
 */
export type SameBasisCheck<Source extends ReportedAmount> = (sources: readonly Source[]) => boolean;

/** `total − parts`, or `null` when any input is missing or the inputs are on different bases. */
const subtractParts = <Source extends ReportedAmount>(
  total: QuarterInput<Source>,
  parts: readonly QuarterInput<Source>[],
  derivation: PeriodDerivation,
  isSameBasis: SameBasisCheck<Source>,
): QuarterAmount<Source> | null => {
  if (!total || parts.some((part) => !part)) return null;
  const present = parts as readonly (Source | QuarterAmount<Source>)[];
  const sources = [total, ...present].flatMap((input) => listInputSources(input));
  if (!isSameBasis(sources)) return null;
  const value = present.reduce((rest, part) => rest - part.value, total.value);
  return { value: value === 0 ? 0 : value, derivation, sources };
};

/**
 * Quarterly values for one fiscal year. A reported three-month fact wins. Otherwise, for amounts
 * that can be subtracted (`derivable`; never per-share or share counts): Q2 = 6M − Q1,
 * Q3 = 9M − 6M (or 9M − Q1 − Q2), Q4 = FY − 9M (or FY − Q1 − Q2 − Q3). Cash-flow statements
 * report year-to-date in every 10-Q, so all their recovered quarters are `ytd-difference`; an
 * income statement's recovered fourth quarter is `fy-minus-nine-months`. Inputs that
 * `isSameBasis` rejects leave the quarter null.
 */
export const deriveQuarterAmounts = <Source extends ReportedAmount>(
  slots: FiscalYearSlots<Source>,
  statement: StatementKind,
  derivable: boolean,
  isSameBasis: SameBasisCheck<Source>,
): (QuarterAmount<Source> | null)[] => {
  // `quarters` may be sparse, and `map` skips holes: index it instead.
  const [q1, q2, q3, q4] = [0, 1, 2, 3].map((index) => reportQuarter(slots.quarters[index]));
  if (!derivable) return [q1, q2, q3, q4];
  const fourthDerivation: PeriodDerivation =
    statement === 'cash-flow' ? 'ytd-difference' : 'fy-minus-nine-months';
  const subtract = (
    total: QuarterInput<Source>,
    parts: readonly QuarterInput<Source>[],
    derivation: PeriodDerivation,
  ): QuarterAmount<Source> | null => subtractParts(total, parts, derivation, isSameBasis);
  const second = q2 ?? subtract(slots.halfYear, [q1], 'ytd-difference');
  const third =
    q3 ??
    subtract(slots.nineMonths, [slots.halfYear], 'ytd-difference') ??
    subtract(slots.nineMonths, [q1, second], 'ytd-difference');
  const fourth =
    q4 ??
    subtract(slots.year, [slots.nineMonths], fourthDerivation) ??
    subtract(slots.year, [q1, second, third], fourthDerivation);
  return [q1, second, third, fourth];
};

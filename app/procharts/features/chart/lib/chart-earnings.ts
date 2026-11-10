/**
 * TradingView's earnings markers and their card on the price pane (design/DESIGN.md § Chart
 * earnings markers), built from the signed-in `/api/financials` answer the Financials view reads:
 * the scan document's quarterly EPS and revenue with their estimates, and the quote document's
 * report dates (TradingView's last eight quarters) and next report. Pure: no fetch, React or
 * canvas, so tests/chart-earnings.test.mts covers the model, the placement and the card's text.
 */
import type {
  TradingViewEstimatePoint,
  TradingViewHistoryDocument,
} from '../../../../../packages/scanner-core/src/financials/document.ts';
import {
  resolveBarCloseDays,
  resolveExchangeDays,
} from '../../../../../packages/scanner-core/src/vwap.ts';
import type { FinancialsReady } from '../../../types/financials.ts';
import { readSourceReadiness } from '../../financials/lib/financials-poll.ts';
import { readQuoteDocument, readReportDates } from '../../financials/lib/quote-document.ts';
import type { Candle } from '../types/market.ts';
import { getDrawingAnchorLogicalIndex } from './drawing-anchors.ts';
import type { EarningsMarkerShape } from './earnings-marker-shape.ts';
import { DAY_MS, timeframeToMilliseconds } from './timeframes.ts';

/** TradingView's chart shows its last eight reported quarters. */
export const CHART_EARNINGS_REPORTS = 8;

/** `earnings_publication_type_next_fq`: how TradingView marks the next report date. */
const PUBLICATION_TYPE = { projected: 10, beforeOpen: 11, afterClose: 12 } as const;

const NEW_YORK_TIME_ZONE = 'America/New_York';
const REGULAR_OPEN_MINUTES = 9 * 60 + 30;
const REGULAR_CLOSE_MINUTES = 16 * 60;

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MINUS_SIGN = '−';
const NARROW_NO_BREAK_SPACE = ' ';
const QUARTER_LABEL = /^(\d{4})-Q([1-4])$/;

export type ChartEarningsTone = 'beat' | 'miss' | 'neutral' | 'upcoming';
export type ChartEarningsSession = 'before-open' | 'after-close';

/** One metric of one report: what was reported and what analysts expected. */
export interface ChartEarningsFigures {
  reported: number | null;
  estimate: number | null;
}

export interface ChartEarningsEvent {
  /** TradingView's fiscal label, `2026-Q2`; the next report's is its first quarter to come. */
  period: string;
  /** Epoch ms: the release time, or 00:00 UTC of the report day when TradingView has no time. */
  releasedAt: number;
  isUpcoming: boolean;
  /** The next report's date is TradingView's projection, not the company's (its "≈"). */
  isDateProjected: boolean;
  session: ChartEarningsSession | null;
  /** "Mar '26", the fiscal quarter's last month; `null` when the document cannot place it. */
  periodEndText: string | null;
  eps: ChartEarningsFigures;
  revenue: ChartEarningsFigures;
}

// ---------------------------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------------------------

const newYorkClock = new Intl.DateTimeFormat('en-US', {
  timeZone: NEW_YORK_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
});

const readNewYorkClock = (epochMs: number) => {
  const parts = { year: 0, month: 0, day: 0, hour: 0, minute: 0 };
  for (const part of newYorkClock.formatToParts(epochMs)) {
    if (part.type in parts) parts[part.type as keyof typeof parts] = Number(part.value);
  }
  return parts;
};

/** A stamp at 00:00 UTC carries a date and no time of day. */
const isDateOnly = (epochMs: number) => epochMs % DAY_MS === 0;

/**
 * The report's calendar day, as days since 1970-01-01: New York's for a timed release (a report at
 * 8:05 pm New York is that day's, not the next UTC day's), the stamp's own UTC day for a date.
 */
export const getEarningsReportDay = (releasedAt: number): number => {
  if (isDateOnly(releasedAt)) return releasedAt / DAY_MS;
  const { year, month, day } = readNewYorkClock(releasedAt);
  return Date.UTC(year, month - 1, day) / DAY_MS;
};

/** Before the open or after the close by New York's clock; `null` for a date or a release mid-session. */
const readReleaseSession = (releasedAt: number): ChartEarningsSession | null => {
  if (isDateOnly(releasedAt)) return null;
  const { hour, minute } = readNewYorkClock(releasedAt);
  const minutes = hour * 60 + minute;
  if (minutes < REGULAR_OPEN_MINUTES) return 'before-open';
  return minutes >= REGULAR_CLOSE_MINUTES ? 'after-close' : null;
};

const toQuarterOrdinal = (label: string | undefined): number | null => {
  const match = label?.match(QUARTER_LABEL);
  return match ? Number(match[1]) * 4 + Number(match[2]) - 1 : null;
};

/**
 * "Mar '26": the month a fiscal quarter ends, stepped in whole quarters from the document's newest
 * quarter, which ends on `fiscal_period_end_fq` (the anchor `listTradingViewPeriodEnds` uses).
 * `null` for a half-year label or without the anchor.
 */
const formatPeriodEnd = (period: string, document: TradingViewHistoryDocument): string | null => {
  const anchorMs = document.scalars.fiscal_period_end_fq;
  const anchorOrdinal = toQuarterOrdinal(document.quarterlyPeriods.at(-1));
  const ordinal = toQuarterOrdinal(period);
  if (typeof anchorMs !== 'number' || !Number.isFinite(anchorMs) || anchorMs <= 0) return null;
  if (anchorOrdinal === null || ordinal === null) return null;
  const anchor = new Date(anchorMs);
  const monthIndex =
    anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + (ordinal - anchorOrdinal) * 3;
  const year = Math.floor(monthIndex / 12);
  return `${MONTHS[monthIndex - year * 12]} '${String(year % 100).padStart(2, '0')}`;
};

const readFigures = (point: TradingViewEstimatePoint | undefined): ChartEarningsFigures => ({
  reported: point?.reported ? point.actual : null,
  estimate: point?.estimate ?? null,
});

/** The first quarter after the newest reported one. */
const findNextPeriod = (points: readonly TradingViewEstimatePoint[]): string | null => {
  const lastReportedIndex = points.findLastIndex((point) => point.reported);
  return points.slice(lastReportedIndex + 1).find((point) => !point.reported)?.period ?? null;
};

/**
 * A company's reports, oldest first, then its next report. Reported quarters are the quote
 * document's report dates joined by label with the scan document's figures; the scan document's
 * latest release stands in for a quote document that has not caught up with it. Nothing until the
 * scan document is stored, and nothing for a fund.
 */
export const buildChartEarnings = (response: FinancialsReady): ChartEarningsEvent[] => {
  const document =
    response.viewKind === 'company' &&
    readSourceReadiness(response.sections.tradingview, false) === 'ready'
      ? response.tradingview
      : null;
  if (!document) return [];
  const quote = readQuoteDocument(response, readSourceReadiness(response.sections.quote, false));
  const epsByPeriod = new Map(document.earnings.map((point) => [point.period, point]));
  const revenueByPeriod = new Map(document.revenues.map((point) => [point.period, point]));

  const releasedAtByPeriod = new Map(readReportDates(quote, 'quarterly'));
  const latestReported = document.earnings.findLast((point) => point.reported);
  const latestReleasedAt = document.earningsReleaseDate;
  if (
    latestReported &&
    latestReleasedAt !== null &&
    !releasedAtByPeriod.has(latestReported.period) &&
    [...releasedAtByPeriod.values()].every((releasedAt) => releasedAt < latestReleasedAt)
  ) {
    releasedAtByPeriod.set(latestReported.period, latestReleasedAt);
  }

  const reported = [...releasedAtByPeriod]
    .filter(
      ([period]) => epsByPeriod.get(period)?.reported || revenueByPeriod.get(period)?.reported,
    )
    .sort(([, left], [, right]) => left - right)
    .slice(-CHART_EARNINGS_REPORTS)
    .map(
      ([period, releasedAt]): ChartEarningsEvent => ({
        period,
        releasedAt,
        isUpcoming: false,
        isDateProjected: false,
        session: readReleaseSession(releasedAt),
        periodEndText: formatPeriodEnd(period, document),
        eps: readFigures(epsByPeriod.get(period)),
        revenue: readFigures(revenueByPeriod.get(period)),
      }),
    );

  const nextReleasedAt = document.earningsReleaseNextDate;
  const newestReleasedAt = reported.at(-1)?.releasedAt ?? -Infinity;
  // A next date at or before the newest report is one the documents have not moved on from yet.
  if (nextReleasedAt === null || nextReleasedAt <= newestReleasedAt) return reported;

  const nextPeriod = findNextPeriod(document.earnings) ?? findNextPeriod(document.revenues);
  const readEstimate = (byPeriod: ReadonlyMap<string, TradingViewEstimatePoint>) => ({
    reported: null,
    estimate: nextPeriod === null ? null : (byPeriod.get(nextPeriod)?.estimate ?? null),
  });
  // The quote document's type belongs to its own date: an older copy may describe another one.
  const type =
    quote !== null && quote.nextReport.releasedAt === nextReleasedAt
      ? quote.nextReport.publicationType
      : null;
  const upcoming: ChartEarningsEvent = {
    period: nextPeriod ?? '',
    releasedAt: nextReleasedAt,
    isUpcoming: true,
    isDateProjected: type === PUBLICATION_TYPE.projected,
    session:
      type === PUBLICATION_TYPE.beforeOpen
        ? 'before-open'
        : type === PUBLICATION_TYPE.afterClose
          ? 'after-close'
          : null,
    periodEndText: nextPeriod === null ? null : formatPeriodEnd(nextPeriod, document),
    eps: readEstimate(epsByPeriod),
    revenue: readEstimate(revenueByPeriod),
  };
  return [...reported, upcoming];
};

/** By EPS alone: met or beat is a beat, below the estimate a miss, no estimate neutral. */
export const getChartEarningsTone = (event: ChartEarningsEvent): ChartEarningsTone => {
  if (event.isUpcoming) return 'upcoming';
  const { reported, estimate } = event.eps;
  if (reported === null || estimate === null) return 'neutral';
  return reported >= estimate ? 'beat' : 'miss';
};

export const CHART_EARNINGS_SHAPES: Record<ChartEarningsTone, EarningsMarkerShape> = {
  beat: 'up',
  miss: 'down',
  neutral: 'square',
  upcoming: 'square',
};

/** Identifies one report's marker across paints and answers of the same symbol. */
export const getChartEarningsKey = (event: ChartEarningsEvent): string =>
  `${event.isUpcoming ? 'next' : 'reported'}:${event.period}:${event.releasedAt}`;

// ---------------------------------------------------------------------------------------------
// Placement on the bars
// ---------------------------------------------------------------------------------------------

export interface ChartEarningsPlacement {
  event: ChartEarningsEvent;
  /** The bar it sits on; from `candles.length` on, the empty slot under its date on the time axis. */
  index: number;
}

/** The first index whose value is at least `target` in an ascending list, or -1. */
const findFirstAtLeast = (values: readonly number[], target: number): number => {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((values[middle] ?? Infinity) < target) low = middle + 1;
    else high = middle;
  }
  return low < values.length ? low : -1;
};

/**
 * Where each report sits (design/DESIGN.md § Chart earnings markers):
 * - 1d and 1w: the first bar that closes on or after the report day, the rule VWAP's Earnings
 *   anchor restarts on, so a weekend report lands on the next bar;
 * - intraday: the first bar at or after the release time, so an after-close report sits on the
 *   next session's opening bar (TradingView's AAPL report at 16:30 New York, 1h);
 * - past the last bar: the slot whose time on the time axis holds it (`getDrawingAnchorLogicalIndex`,
 *   the inverse of the axis's extrapolation);
 * - 1M: nowhere, as on TradingView. A report before the loaded history is left out.
 */
export const placeChartEarnings = (
  events: readonly ChartEarningsEvent[],
  candles: Candle[],
  timeframe: string,
  timeZone: string,
): ChartEarningsPlacement[] => {
  if (timeframe === '1M' || candles.length === 0 || events.length === 0) return [];
  const intervalMs = timeframeToMilliseconds(timeframe);
  const isDaily = timeframe === '1d' || timeframe === '1w';
  const openDays = isDaily ? resolveExchangeDays(candles, timeZone) : [];
  const closeDays = isDaily
    ? resolveBarCloseDays(openDays, timeframe === '1w' ? 'week' : undefined)
    : [];
  const times = isDaily ? [] : candles.map((candle) => candle.time);
  // A report before the first loaded bar is left for when its history pages in.
  const firstOpenDay = openDays[0] ?? Infinity;
  const firstTime = times[0] ?? Infinity;
  const findFutureSlot = (time: number) =>
    Math.max(
      candles.length,
      Math.floor(
        getDrawingAnchorLogicalIndex({ logicalIndex: 0, price: 0, time }, candles, intervalMs) +
          1e-9,
      ),
    );

  const placements: ChartEarningsPlacement[] = [];
  for (const event of events) {
    let index: number;
    if (isDaily) {
      const day = getEarningsReportDay(event.releasedAt);
      if (day < firstOpenDay) continue;
      index = findFirstAtLeast(closeDays, day);
    } else {
      if (event.releasedAt < firstTime) continue;
      index = findFirstAtLeast(times, event.releasedAt);
    }
    placements.push({ event, index: index === -1 ? findFutureSlot(event.releasedAt) : index });
  }
  return placements;
};

// ---------------------------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------------------------

export interface ChartEarningsCardRow {
  label: 'Reported' | 'Estimate' | 'Surprise';
  value: string;
  /** A Surprise row's ink: met or beat is up. */
  tone: 'up' | 'down' | null;
}

export interface ChartEarningsCardGroup {
  title: 'Earnings' | 'Revenue';
  rows: ChartEarningsCardRow[];
}

export interface ChartEarningsCardModel {
  tone: ChartEarningsTone;
  shape: EarningsMarkerShape;
  isDateProjected: boolean;
  dateLabel: 'Date' | 'Estimated date';
  /** "Thu 30 Apr '26"; the card prints a projected one after "≈ ". */
  dateText: string;
  session: ChartEarningsSession | null;
  periodEndText: string | null;
  /** Groups without a figure are left out. */
  groups: ChartEarningsCardGroup[];
}

const formatGrouped = (
  value: number,
  minimumFractionDigits: number,
  maximumFractionDigits: number,
) => value.toLocaleString('en-US', { minimumFractionDigits, maximumFractionDigits });

const withSign = (value: number, digits: string) =>
  value < 0 && /[1-9]/.test(digits) ? `${MINUS_SIGN}${digits}` : digits;

/** EPS as the card prints it: 2 to 3 decimals ("2.10", "1.946", "−0.109"). */
export const formatEarningsPerShare = (value: number): string =>
  withSign(value, formatGrouped(Math.abs(value), 2, 3));

const COMPACT_SCALES: ReadonlyArray<readonly [number, string]> = [
  [1e12, 'T'],
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

/** Revenue as the card prints it: a compact figure with up to 2 decimals ("108.8 B", "1.88 M"). */
export const formatEarningsRevenue = (value: number): string => {
  const magnitude = Math.abs(value);
  for (const [index, [threshold, suffix]] of COMPACT_SCALES.entries()) {
    if (magnitude < threshold) continue;
    let digits = formatGrouped(magnitude / threshold, 0, 2);
    let unit = suffix;
    // 999.996 B rounds to "1,000": it prints on the next scale up, as "1 T".
    const larger = COMPACT_SCALES[index - 1];
    if (digits === '1,000' && larger) {
      digits = formatGrouped(magnitude / larger[0], 0, 2);
      unit = larger[1];
    }
    return withSign(value, `${digits}${NARROW_NO_BREAK_SPACE}${unit}`);
  }
  return withSign(value, formatGrouped(magnitude, 0, 2));
};

/** "Thu 30 Apr '26": the report day as TradingView's card prints it. */
export const formatEarningsCardDate = (releasedAt: number): string => {
  const date = new Date(getEarningsReportDay(releasedAt) * DAY_MS);
  return `${WEEKDAYS[date.getUTCDay()]} ${String(date.getUTCDate()).padStart(2, '0')} ${
    MONTHS[date.getUTCMonth()]
  } '${String(date.getUTCFullYear() % 100).padStart(2, '0')}`;
};

const buildGroup = (
  title: ChartEarningsCardGroup['title'],
  figures: ChartEarningsFigures,
  format: (value: number) => string,
): ChartEarningsCardGroup | null => {
  const { reported, estimate } = figures;
  const rows: ChartEarningsCardRow[] = [];
  if (reported !== null) rows.push({ label: 'Reported', value: format(reported), tone: null });
  if (estimate !== null) rows.push({ label: 'Estimate', value: format(estimate), tone: null });
  if (reported !== null && estimate !== null) {
    const surprise = reported - estimate;
    // Signed amount, unsigned share of the estimate: "−0.109 (15.68%)".
    const percent =
      estimate === 0 ? '' : ` (${formatGrouped(Math.abs((surprise / estimate) * 100), 2, 2)}%)`;
    rows.push({
      label: 'Surprise',
      value: `${format(surprise)}${percent}`,
      tone: reported >= estimate ? 'up' : 'down',
    });
  }
  return rows.length === 0 ? null : { title, rows };
};

export const buildChartEarningsCard = (event: ChartEarningsEvent): ChartEarningsCardModel => {
  const tone = getChartEarningsTone(event);
  return {
    tone,
    shape: CHART_EARNINGS_SHAPES[tone],
    isDateProjected: event.isDateProjected,
    dateLabel: event.isDateProjected ? 'Estimated date' : 'Date',
    dateText: formatEarningsCardDate(event.releasedAt),
    session: event.isDateProjected ? null : event.session,
    periodEndText: event.periodEndText,
    groups: [
      buildGroup('Earnings', event.eps, formatEarningsPerShare),
      buildGroup('Revenue', event.revenue, formatEarningsRevenue),
    ].filter((group): group is ChartEarningsCardGroup => group !== null),
  };
};

/**
 * The closes behind every price-dependent figure of the ratio tabs: the period-end closes and the
 * settled latest close the scanner reads from the lake (`FinancialsPrices`). The route passes the
 * `prices` body through without a shape check, so it is read defensively here: an entry with a
 * malformed date or a non-positive close counts as missing.
 *
 * A 1d key sits at 13:30Z/14:30Z of its New York trading date, so the bar's `date` is already the
 * New York date: nothing here converts time zones for closes. Pure, with `nowMs` injected.
 */
import type { PriceBasis } from '../../types.ts';
import type { FinancialsPrices, FinancialsReady } from '../../../../types/financials.ts';

/**
 * A close more than this many calendar days before the date it stands for is not that date's
 * close: a halt, a delisting gap, or a stale cached copy. The longest US market closure since 2001
 * is 6 calendar days.
 */
export const CLOSE_STALE_DAYS = 7;

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const NEW_YORK_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** New York's calendar date at an instant, `YYYY-MM-DD`. */
export const toNewYorkDate = (nowMs: number): string => {
  const parts = new Map(
    NEW_YORK_DATE_FORMAT.formatToParts(new Date(nowMs)).map(({ type, value }) => [type, value]),
  );
  return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`;
};

const isIsoDate = (value: unknown): value is string =>
  typeof value === 'string' && value.match(ISO_DATE) !== null && Number.isFinite(Date.parse(value));

const isPositiveClose = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Calendar days from `earlier` to `later`, both `YYYY-MM-DD`. */
const countDaysBetween = (earlier: string, later: string): number =>
  Math.round((Date.parse(later) - Date.parse(earlier)) / DAY_MS);

/**
 * Period-end closes keyed by the period end (`asOf`). A close whose bar is more than
 * {@link CLOSE_STALE_DAYS} days before its period end is left out, and an end with no bar on or
 * before it never had an entry (a period before the listing's first session).
 */
export const buildPeriodCloseIndex = (
  prices: FinancialsPrices | null | undefined,
): ReadonlyMap<string, number> => {
  const index = new Map<string, number>();
  if (!prices || !Array.isArray(prices.closes)) return index;
  for (const entry of prices.closes) {
    if (
      !entry ||
      !isIsoDate(entry.asOf) ||
      !isIsoDate(entry.date) ||
      !isPositiveClose(entry.close)
    ) {
      continue;
    }
    const lagDays = countDaysBetween(entry.date, entry.asOf);
    if (lagDays >= 0 && lagDays <= CLOSE_STALE_DAYS) index.set(entry.asOf, entry.close);
  }
  return index;
};

/**
 * The settled latest close (the Statistics Current column's price), or `null` when the lake has
 * none or its date is more than {@link CLOSE_STALE_DAYS} days before New York's today. The second
 * case also covers a 7-day stale copy of the response. No fallback: Statistics shows — instead.
 */
export const resolveLakePrice = (
  prices: FinancialsPrices | null | undefined,
  nowMs: number,
): PriceBasis | null => {
  const latest = prices?.latest;
  if (!latest || !isIsoDate(latest.date) || !isPositiveClose(latest.close)) return null;
  if (countDaysBetween(latest.date, toNewYorkDate(nowMs)) > CLOSE_STALE_DAYS) return null;
  return { source: 'lake-settled', close: latest.close, date: latest.date };
};

/**
 * The Overview's price: the settled lake close, else the TradingView document's capture `close`
 * (TradingView's stored values then come back unchanged after re-pricing).
 */
export const resolveOverviewPrice = (
  response: FinancialsReady,
  nowMs: number,
): PriceBasis | null => {
  const lake = resolveLakePrice(response.prices, nowMs);
  if (lake) return lake;
  const close = response.tradingview?.scalars.close;
  return isPositiveClose(close) ? { source: 'tradingview-close', close, date: null } : null;
};

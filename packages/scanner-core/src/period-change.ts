// TradingView's `change|1W` and `change|1M`: the last price against the close of the last completed
// week or month before the one the row's bar falls in. Not `Perf.W` / `Perf.1M`, which look back a
// rolling 7 or 30 days.

import type { VwapBarPeriod } from './vwap.ts';
import { getExchangePeriodKey } from './vwap-snapshot.ts';

/** The bar of a `1w` or `1M` snapshot row: its key, its close and the close of the bar before it. */
export interface PeriodBarCloses {
  time: number;
  close?: number;
  previousClose?: number;
}

/** How far apart the keys of two adjacent periods are (`getExchangePeriodKey`). */
const PERIOD_KEY_STEP: Record<VwapBarPeriod, number> = { week: 7, month: 1 };

/**
 * The close of the period before the one `rowTime` falls in, read off a weekly or monthly bar, in
 * the exchange's calendar. When the bar is that same period, the reference is the bar's previous
 * close; when the bar is the period before, it is the bar's own close. Any other bar says nothing
 * about the reference and gives undefined, as does a reference that is not positive.
 */
export const resolvePreviousPeriodClose = (
  rowTime: number,
  bar: PeriodBarCloses | undefined,
  period: VwapBarPeriod,
  timeZone: string,
): number | undefined => {
  if (!bar) return undefined;
  const rowPeriod = getExchangePeriodKey(rowTime, period, timeZone);
  const barPeriod = getExchangePeriodKey(bar.time, period, timeZone);
  const reference =
    barPeriod === rowPeriod
      ? bar.previousClose
      : barPeriod === rowPeriod - PERIOD_KEY_STEP[period]
        ? bar.close
        : undefined;
  return reference !== undefined && Number.isFinite(reference) && reference > 0 ? reference : undefined;
};

/** `(price / reference - 1) * 100`, or undefined when either side is missing or not positive. */
export const periodChangePercent = (price: number, reference: number | undefined): number | undefined =>
  reference !== undefined && reference > 0 && price > 0 ? (price / reference - 1) * 100 : undefined;

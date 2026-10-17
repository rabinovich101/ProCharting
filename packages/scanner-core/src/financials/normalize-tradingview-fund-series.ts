/**
 * Turns a fund's two chart-websocket series (`FUND:{EX};{SYM};AUM_D` and `FUND_FLOWS_D`) into the
 * stored `TradingViewFundSeriesDocument`. Pure and deterministic: the flows window is counted back
 * from the series' own last bar, never from a clock.
 *
 * A bar arrives as `{ i, v: [time, open, high, low, close] }`; `time` is the session open in epoch
 * seconds (14:30 or 13:30 UTC), so its UTC day is the session's date. Every bar has open = close
 * (one value a day) and there is one bar per weekday, holidays included. Values are kept as whole
 * dollars: the view prints two decimals of millions at least.
 */
import {
  FINANCIALS_SCHEMA_VERSION,
  FUND_FLOWS_SERIES_DAYS,
  TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
} from './document.ts';
import type { TradingViewFundDailySeries, TradingViewFundSeriesDocument } from './document.ts';

/** One series as the chart client settled it. */
export type FundSeriesAnswer =
  /** Resolved: its `currency_code` and every bar received, in any order. */
  | { kind: 'ok'; currency: string | null; bars: readonly unknown[] }
  /** `symbol_error` (TradingView has no such series) or `series_error`. */
  | { kind: 'missing' };

const DAY_SECONDS = 86_400;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** A bar's day and value: `{ v: [time, …, close] }` or the bare array. */
const readBar = (bar: unknown): { day: number; value: number } | null => {
  const values = isRecord(bar) && Object.hasOwn(bar, 'v') ? bar.v : bar;
  if (!Array.isArray(values)) return null;
  const time = toFiniteNumber(values[0]);
  const close = toFiniteNumber(values[4]);
  if (time === null || close === null || time <= 0) return null;
  return { day: Math.floor(time / DAY_SECONDS), value: Math.round(close) };
};

/** Ascending days, one value each (a repeated day keeps the bar received last). */
const readDailySeries = (answer: FundSeriesAnswer, keepDays: number | null): TradingViewFundDailySeries => {
  if (answer.kind !== 'ok') return { status: 'absent', days: [], values: [] };
  const byDay = new Map<number, number>();
  for (const bar of answer.bars) {
    const read = readBar(bar);
    if (read !== null) byDay.set(read.day, read.value);
  }
  let days = [...byDay.keys()].sort((left, right) => left - right);
  const last = days.at(-1);
  if (keepDays !== null && last !== undefined) days = days.filter((day) => day > last - keepDays);
  return {
    status: days.length > 0 ? 'ok' : 'none',
    days,
    values: days.map((day) => byDay.get(day)!),
  };
};

const readCurrency = (answer: FundSeriesAnswer): string | null =>
  answer.kind === 'ok' && answer.currency !== null && answer.currency.trim()
    ? answer.currency.trim()
    : null;

/**
 * The series document of one fund, or `null` when TradingView has neither series (the worker
 * stores `empty`). AUM keeps every session; flows the last `FUND_FLOWS_SERIES_DAYS` days.
 */
export const normalizeTradingViewFundSeries = (
  ticker: string,
  answers: { aum: FundSeriesAnswer; flows: FundSeriesAnswer },
): TradingViewFundSeriesDocument | null => {
  const aum = readDailySeries(answers.aum, null);
  const flows = readDailySeries(answers.flows, FUND_FLOWS_SERIES_DAYS);
  if (aum.status === 'absent' && flows.status === 'absent') return null;
  return {
    schemaVersion: FINANCIALS_SCHEMA_VERSION,
    source: 'tradingview-fund-series',
    contentRevision: TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
    ticker,
    currency: readCurrency(answers.aum) ?? readCurrency(answers.flows),
    aum,
    flows,
  };
};

/** The document's `as_of`: the UTC date of its newest AUM or flow day, else `null`. */
export const readTradingViewFundSeriesAsOf = (
  document: TradingViewFundSeriesDocument,
): string | null => {
  const newest = Math.max(document.aum.days.at(-1) ?? -1, document.flows.days.at(-1) ?? -1);
  return newest < 0 ? null : new Date(newest * DAY_SECONDS * 1000).toISOString().slice(0, 10);
};

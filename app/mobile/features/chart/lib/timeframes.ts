import type { Venue } from '../../watchlist/api/watchlist-api';
import type {
  ChartInterval,
  ChartRange,
  ChartSelection,
  IntervalId,
  RangeId,
  Timeframe,
} from '../types/chart';

/**
 * The symbol page's ranges. Every interval is accepted by both history endpoints, so
 * a range means the same thing for a stock and a pair; only the bar count differs,
 * because a stock's day is a 6.5-hour session and a pair's day is 24 hours.
 */
export const CHART_RANGES: readonly ChartRange[] = [
  { id: '1D', interval: '5m', bars: { stocks: 78, binance: 288 }, intraday: true, suffix: null },
  { id: '5D', interval: '30m', bars: { stocks: 65, binance: 240 }, intraday: true, suffix: 'past 5 days' },
  { id: '1M', interval: '1d', bars: { stocks: 22, binance: 30 }, intraday: false, suffix: 'past month' },
  { id: '3M', interval: '1d', bars: { stocks: 66, binance: 90 }, intraday: false, suffix: 'past 3 months' },
  { id: 'YTD', interval: '1d', bars: 'calendar', intraday: false, suffix: 'year to date' },
  { id: '1Y', interval: '1d', bars: { stocks: 252, binance: 365 }, intraday: false, suffix: 'past year' },
  { id: '5Y', interval: '1w', bars: { stocks: 260, binance: 260 }, intraday: false, suffix: 'past 5 years' },
  { id: 'All', interval: '1M', bars: { stocks: 240, binance: 240 }, intraday: false, suffix: 'all time' },
];

export const DEFAULT_RANGE: RangeId = '3M';

/** The Chart tab's intervals, grouped the way the sheet lists them. */
export const CHART_INTERVALS: readonly ChartInterval[] = [
  { id: '1m', interval: '1m', intraday: true },
  { id: '5m', interval: '5m', intraday: true },
  { id: '15m', interval: '15m', intraday: true },
  { id: '30m', interval: '30m', intraday: true },
  { id: '1H', interval: '1h', intraday: true },
  { id: '4H', interval: '4h', intraday: true },
  { id: '8H', interval: '8h', intraday: true },
  { id: '12H', interval: '12h', intraday: true },
  { id: '1D', interval: '1d', intraday: false },
  { id: '1W', interval: '1w', intraday: false },
  { id: '1M', interval: '1M', intraday: false },
];

export const INTERVAL_GROUPS: readonly { title: string; ids: readonly IntervalId[] }[] = [
  { title: 'Minutes', ids: ['1m', '5m', '15m', '30m'] },
  { title: 'Hours', ids: ['1H', '4H', '8H', '12H'] },
  { title: 'Days', ids: ['1D', '1W', '1M'] },
];

export const DEFAULT_INTERVAL: IntervalId = '1D';

/** Bars the Chart tab loads at any interval; panning and pinching move a window over them. */
export const CHART_BARS = 500;
/** The window the Chart tab opens with: about 2.3px a column on a 402px phone. */
export const CHART_VISIBLE_BARS = 150;

const WEEKDAYS_PER_YEAR = 261;
const TRADING_DAYS_PER_YEAR = 252;
const DAY_MS = 86_400_000;

export function findRange(id: RangeId): ChartRange {
  const range = CHART_RANGES.find((entry) => entry.id === id);
  if (!range) throw new Error(`Unknown chart range: ${id}`);
  return range;
}

export function findInterval(id: IntervalId): ChartInterval {
  const interval = CHART_INTERVALS.find((entry) => entry.id === id);
  if (!interval) throw new Error(`Unknown chart interval: ${id}`);
  return interval;
}

/**
 * Daily bars since 1 January, UTC. A pair trades every day; a stock trades weekdays
 * less holidays, approximated as 252 of 261 weekdays so the plot does not reach back
 * into December.
 */
export function yearToDateBars(venue: Venue, now: number): number {
  const date = new Date(now);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const days = Math.floor((now - yearStart) / DAY_MS) + 1;
  if (venue === 'binance') return Math.max(2, days);
  const fullWeeks = Math.floor(days / 7);
  const remainder = days % 7;
  const firstWeekday = new Date(yearStart).getUTCDay();
  let weekdays = fullWeeks * 5;
  for (let offset = 0; offset < remainder; offset += 1) {
    const weekday = (firstWeekday + fullWeeks * 7 + offset) % 7;
    if (weekday !== 0 && weekday !== 6) weekdays += 1;
  }
  return Math.max(2, Math.round((weekdays * TRADING_DAYS_PER_YEAR) / WEEKDAYS_PER_YEAR));
}

export function resolveRange(id: RangeId, venue: Venue, now = Date.now()): Timeframe {
  const range = findRange(id);
  const limit = range.bars === 'calendar' ? yearToDateBars(venue, now) : range.bars[venue];
  return { id: range.id, interval: range.interval, limit, intraday: range.intraday };
}

export function resolveInterval(id: IntervalId): Timeframe {
  const interval = findInterval(id);
  return { id: interval.id, interval: interval.interval, limit: CHART_BARS, intraday: interval.intraday };
}

export function resolveSelection(selection: ChartSelection, venue: Venue, now = Date.now()): Timeframe {
  return selection.kind === 'range' ? resolveRange(selection.id, venue, now) : resolveInterval(selection.id);
}

/** The toolbar names the interval on screen, whichever way it was chosen. */
export function selectionIntervalLabel(selection: ChartSelection): IntervalId {
  if (selection.kind === 'interval') return selection.id;
  const interval = CHART_INTERVALS.find((entry) => entry.interval === findRange(selection.id).interval);
  if (!interval) throw new Error(`Range ${selection.id} has no sheet interval`);
  return interval.id;
}

import type { Timeframe, TimeframeId } from '../types/chart';

/**
 * Every interval here is accepted by both history endpoints, so a timeframe means
 * the same thing for a stock and for a crypto pair.
 */
export const TIMEFRAMES: readonly Timeframe[] = [
  { id: '1D', interval: '5m', limit: 96, intraday: true },
  { id: '1W', interval: '30m', limit: 120, intraday: true },
  { id: '1M', interval: '1d', limit: 24, intraday: false },
  { id: '3M', interval: '1d', limit: 66, intraday: false },
  { id: '1Y', interval: '1d', limit: 252, intraday: false },
  { id: '5Y', interval: '1w', limit: 260, intraday: false },
];

export const DEFAULT_TIMEFRAME: TimeframeId = '3M';

export function findTimeframe(id: TimeframeId): Timeframe {
  const timeframe = TIMEFRAMES.find((entry) => entry.id === id);
  if (!timeframe) throw new Error(`Unknown chart timeframe: ${id}`);
  return timeframe;
}

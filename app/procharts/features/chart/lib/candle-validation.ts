import type { Candle } from '../types/market';

export interface RawCandleFields {
  time: unknown;
  open: unknown;
  high: unknown;
  low: unknown;
  close: unknown;
  volume: unknown;
  takerBuyVolume?: unknown;
}

const finiteNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

// A price of zero or below is not a shape error. WTI crude settled at -$37.63 on 2020-04-20 and
// short-dated Treasury yields printed through zero in March 2020, so these are real bars that a
// chart must render. The business rule still exists, but it belongs at the persistence boundary
// where the venue is known (services/market-data validateCandle + the market_candles CHECK), not
// here: these validators are batch-atomic, so rejecting one legitimate bar fails the entire
// request rather than leaving a gap. Finiteness, nonnegative volume and the high/low envelope
// below are unchanged and still apply to every venue.
/** One strict client boundary shared by HTTP, WebSocket, merge, and cache paths. */
export const parseCanonicalCandleFields = (fields: RawCandleFields): Candle | null => {
  const time = finiteNumber(fields.time);
  const open = finiteNumber(fields.open);
  const high = finiteNumber(fields.high);
  const low = finiteNumber(fields.low);
  const close = finiteNumber(fields.close);
  const volume = finiteNumber(fields.volume);
  const takerBuyVolume =
    fields.takerBuyVolume === undefined ? undefined : finiteNumber(fields.takerBuyVolume);

  if (
    time === null ||
    !Number.isSafeInteger(time) ||
    time <= 0 ||
    open === null ||
    high === null ||
    low === null ||
    close === null ||
    volume === null ||
    volume < 0 ||
    high < Math.max(open, close) ||
    low > Math.min(open, close) ||
    (fields.takerBuyVolume !== undefined &&
      (typeof takerBuyVolume !== 'number' || takerBuyVolume < 0))
  ) {
    return null;
  }

  return {
    time,
    open,
    high,
    low,
    close,
    volume,
    ...(typeof takerBuyVolume === 'number' ? { takerBuyVolume } : {}),
  };
};

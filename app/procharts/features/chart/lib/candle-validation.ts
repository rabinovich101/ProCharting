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
    open <= 0 ||
    high === null ||
    high <= 0 ||
    low === null ||
    low <= 0 ||
    close === null ||
    close <= 0 ||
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

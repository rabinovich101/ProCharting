import type { Candle } from '../types/market.ts';

export const SUPPORT_RESISTANCE_HISTORY_PAGE_SIZE = 1000;

/** Loads to inception because valuewhen can retain an event older than its rolling window. */
export async function loadSupportResistanceHistory(
  fetchPage: (endTime?: number) => Promise<{ candles: Candle[]; confirmed: boolean }>,
  signal: AbortSignal,
): Promise<Candle[]> {
  const pages: Candle[][] = [];
  let endTime: number | undefined;
  for (;;) {
    signal.throwIfAborted();
    const batch = await fetchPage(endTime);
    signal.throwIfAborted();
    // Confirmation describes a live-tail refresh. Historical pages are authoritative
    // lake reads and deliberately carry confirmed:false because no refresh is requested.
    if (endTime === undefined && !batch.confirmed) {
      throw new Error('SNR history is awaiting confirmation.');
    }
    const firstCandle = batch.candles[0];
    const lastCandle = batch.candles[batch.candles.length - 1];
    if (!firstCandle || !lastCandle) break;
    const first = firstCandle.time;
    const last = lastCandle.time;
    if (endTime !== undefined && (first > endTime || last > endTime)) {
      throw new Error('SNR history pagination did not move backwards.');
    }
    pages.push(batch.candles);
    // A short window does not prove inception; only an empty historical read does.
    endTime = first - 1;
  }
  return pages.reverse().flat();
}

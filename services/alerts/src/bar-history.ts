import type { BarTime } from '../../../app/procharts/features/chart/lib/bar-index.ts';
import { fetchBarTimes, type FetchLike } from './sources.ts';
import type { CandleRoute } from './venues.ts';

/** Bars per request: the most every candle route serves (Binance spot and Bybit stop at 1,000). */
export const BAR_HISTORY_PAGE = 1_000;
/** At most this many bars a series. An older line point is placed the way the chart places one
 * before its loaded bars: extrapolated at the measured spacing. */
export const BAR_HISTORY_CAP = 20_000;

export interface SeriesBars {
  /** Oldest first; the last one is the newest bar the series has served. */
  readonly bars: readonly BarTime[];
  /** No older bar exists, or the cap was reached: paging further back is pointless. */
  readonly complete: boolean;
}

interface Entry {
  bars: BarTime[];
  complete: boolean;
}

export interface BarHistoryFetch {
  readonly fetchImpl: FetchLike;
  readonly appUrl: string;
  readonly timeoutMs: number;
}

/**
 * The bar times of each series a line alert reads, from the line's oldest point to now. A line's
 * price on a bar depends on how many bars lie between its points, and on a stock nights and
 * weekends are not bars, so the service counts real bars exactly as the chart does. Loaded once
 * by paging back through the app's candle routes, then advanced by the two-bar read every pass
 * already makes. Kept in memory: a restart pages again.
 */
export class SeriesBarHistory {
  private readonly entries = new Map<string, Entry>();
  private readonly fetch: BarHistoryFetch;

  constructor(fetch: BarHistoryFetch) {
    this.fetch = fetch;
  }

  get(key: string): SeriesBars | undefined {
    return this.entries.get(key);
  }

  /**
   * Loads the series until its oldest bar is at or before `from`, it has no older bars, or it
   * holds the cap. False when a page fails; what was loaded stays for the next pass.
   */
  async ensure(key: string, route: CandleRoute, interval: string, from: number): Promise<boolean> {
    const { fetchImpl, appUrl, timeoutMs } = this.fetch;
    let entry = this.entries.get(key);
    if (!entry) {
      const page = await fetchBarTimes(fetchImpl, appUrl, route, interval, { limit: BAR_HISTORY_PAGE }, timeoutMs);
      if (!page) return false;
      entry = { bars: page.map((time) => ({ time })), complete: page.length < BAR_HISTORY_PAGE };
      this.entries.set(key, entry);
    }
    while (!entry.complete && entry.bars.length > 0 && entry.bars[0]!.time > from) {
      if (entry.bars.length >= BAR_HISTORY_CAP) {
        entry.complete = true;
        break;
      }
      const oldest = entry.bars[0]!.time;
      const page = await fetchBarTimes(
        fetchImpl,
        appUrl,
        route,
        interval,
        { limit: BAR_HISTORY_PAGE, endTime: oldest - 1 },
        timeoutMs,
      );
      if (!page) return false;
      const older = page.filter((time) => time < oldest);
      if (older.length === 0) {
        entry.complete = true;
        break;
      }
      const room = BAR_HISTORY_CAP - entry.bars.length;
      entry.bars = [...older.slice(-room).map((time) => ({ time })), ...entry.bars];
      if (older.length < BAR_HISTORY_PAGE) entry.complete = true;
    }
    return true;
  }

  /**
   * Adds the newest bars from a pass's read (`times`, oldest first). If the read no longer
   * overlaps the history (the service missed bars), the history is dropped and the next pass
   * loads it again, so no bar is ever missing from the count.
   */
  advance(key: string, times: readonly number[]): void {
    const entry = this.entries.get(key);
    if (!entry || times.length === 0) return;
    const last = entry.bars[entry.bars.length - 1]?.time;
    if (last === undefined || times[0]! > last) {
      this.entries.delete(key);
      return;
    }
    for (const time of times) {
      if (time > entry.bars[entry.bars.length - 1]!.time) entry.bars.push({ time });
    }
    if (entry.bars.length > BAR_HISTORY_CAP) {
      entry.bars = entry.bars.slice(entry.bars.length - BAR_HISTORY_CAP);
    }
  }

  /** Forgets every series no line alert reads any more. */
  keepOnly(keys: ReadonlySet<string>): void {
    for (const key of this.entries.keys()) {
      if (!keys.has(key)) this.entries.delete(key);
    }
  }
}

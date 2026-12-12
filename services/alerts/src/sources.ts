import type { CandleRoute } from './venues.ts';

export interface LatestBar {
  readonly time: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

/** The newest bar of one series, or the reason there is none to evaluate this cycle. */
export type LatestBarResult =
  | {
      readonly ok: true;
      readonly bar: LatestBar;
      /** Every bar time in the response, oldest first: the bar before the newest shows a gap. */
      readonly times: readonly number[];
    }
  | { readonly ok: false; readonly reason: 'unconfirmed' | 'empty' | 'failed' };

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const readNumber = (value: unknown): number | null => {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
};

/** `[time, open, high, low, close, volume]`, as numbers (the lake) or strings (Binance). */
export const parseLatestBar = (payload: unknown): LatestBar | null => {
  if (!Array.isArray(payload) || payload.length === 0) return null;
  let latest: LatestBar | null = null;
  for (const entry of payload) {
    if (!Array.isArray(entry) || entry.length < 6) return null;
    const [time, open, high, low, close, volume] = entry.slice(0, 6).map(readNumber);
    if (
      time === null ||
      open === null ||
      high === null ||
      low === null ||
      close === null ||
      volume === null ||
      time === undefined
    ) {
      return null;
    }
    if (!latest || time > latest.time) {
      latest = { time, open: open!, high: high!, low: low!, close: close!, volume: volume! };
    }
  }
  return latest;
};

/** The bar times of a candle response, oldest first, or null when one entry is malformed. */
export const parseBarTimes = (payload: unknown): number[] | null => {
  if (!Array.isArray(payload)) return null;
  const times: number[] = [];
  for (const entry of payload) {
    const time = Array.isArray(entry) ? readNumber(entry[0]) : null;
    if (time === null) return null;
    times.push(time);
  }
  return [...new Set(times)].sort((first, second) => first - second);
};

export const buildCandleUrl = (
  appUrl: string,
  route: CandleRoute,
  interval: string,
  { limit = 2, endTime }: { limit?: number; endTime?: number } = {},
): string => {
  const query = new URLSearchParams({ symbol: route.symbol, interval, limit: String(limit) });
  if (endTime !== undefined) query.set('endTime', String(endTime));
  const separator = route.endpoint.includes('?') ? '&' : '?';
  return `${appUrl}${route.endpoint}${separator}${query.toString()}`;
};

/**
 * Reads the newest bar the chart itself would show, from the app's own candle route. A lake
 * series counts only when the app confirms it fresh (`X-Candle-Confirmed: true`), the same rule
 * the chart applies before it lets an alert evaluate.
 */
export const fetchLatestBar = async (
  fetchImpl: FetchLike,
  appUrl: string,
  route: CandleRoute,
  interval: string,
  timeoutMs: number,
): Promise<LatestBarResult> => {
  try {
    const response = await fetchImpl(buildCandleUrl(appUrl, route, interval), {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { ok: false, reason: 'failed' };
    }
    const confirmedHeader = response.headers.get('x-candle-confirmed');
    const confirmed = route.lake ? confirmedHeader === 'true' : confirmedHeader !== 'false';
    const payload: unknown = await response.json();
    const bar = parseLatestBar(payload);
    if (!bar) return { ok: false, reason: 'empty' };
    if (!confirmed) return { ok: false, reason: 'unconfirmed' };
    return { ok: true, bar, times: parseBarTimes(payload) ?? [bar.time] };
  } catch {
    return { ok: false, reason: 'failed' };
  }
};

/**
 * One page of bar times ending at `endTime` (inclusive), oldest first: the same paging the chart
 * uses to load older history. Null when the route fails.
 */
export const fetchBarTimes = async (
  fetchImpl: FetchLike,
  appUrl: string,
  route: CandleRoute,
  interval: string,
  options: { limit: number; endTime?: number },
  timeoutMs: number,
): Promise<number[] | null> => {
  try {
    const response = await fetchImpl(buildCandleUrl(appUrl, route, interval, options), {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    return parseBarTimes(await response.json());
  } catch {
    return null;
  }
};

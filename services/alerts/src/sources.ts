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
  | { readonly ok: true; readonly bar: LatestBar }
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

export const buildCandleUrl = (appUrl: string, route: CandleRoute, interval: string): string => {
  const query = new URLSearchParams({ symbol: route.symbol, interval, limit: '2' });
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
    const bar = parseLatestBar(await response.json());
    if (!bar) return { ok: false, reason: 'empty' };
    if (!confirmed) return { ok: false, reason: 'unconfirmed' };
    return { ok: true, bar };
  } catch {
    return { ok: false, reason: 'failed' };
  }
};

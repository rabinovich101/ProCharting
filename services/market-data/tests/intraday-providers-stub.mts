import { canonicalPeriodOpen } from '../src/intervals.ts';
import type { Candle } from '../src/types.ts';

export const HOUR = 3_600_000;

/**
 * New York date, SIP's open and close, Yahoo's close (null where a provider has no row), and both
 * volumes. Without SIP's row the open is Yahoo's.
 */
export type SessionRow = [
  date: string,
  open: number,
  sipClose: number | null,
  yahooClose: number | null,
  sipVolume?: number,
  yahooVolume?: number,
];

// What Alpaca (`adjustment=split,spin-off`) and Yahoo served on 2026-12-22 and 23.
/** Alpaca lists a 1:10 split of 2026-11-30 that did not happen. */
export const FGL: SessionRow[] = [
  ['2026-11-23', 4.8, 4.401, 0.44, 10_097, 97_300],
  ['2026-11-24', 6.604, 6.3, 0.63, 10_374_148, 103_741_400],
  ['2026-11-25', 6.218, 6.999, 0.7, 154_926, 1_549_300],
  ['2026-11-27', 6.506, 6.799, 0.68, 27_305, 273_100],
  ['2026-11-30', 0.6762, 0.5401, 0.54, 253_029, 248_300],
  ['2026-12-01', 0.5374, 0.5481, 0.548, 140_017, 138_000],
  ['2026-12-02', 0.5294, 0.5255, 0.526, 3_442_399, 3_442_400],
];
/** Yahoo has not applied the 1:25 split of 2026-12-04 to its older days. */
export const CAN: SessionRow[] = [
  ['2026-11-30', 3.205, 3.065, 0.123],
  ['2026-12-01', 3.023, 3.265, 0.131],
  ['2026-12-02', 3.17, 3.218, null],
  ['2026-12-03', 2.8, 2.89, null],
  ['2026-12-04', 2.55, 2.54, 2.54],
  ['2026-12-07', 2.3, 1.95, 1.95],
];
/** Alpaca multiplied the days before the fall of 2026-10-14 by 7.07 / 9.27; Yahoo has no event. */
export const SKYD: SessionRow[] = [
  ['2026-10-09', 7.131, 6.986, 9.16, 24_651_119, 24_650_700],
  ['2026-10-12', 6.963, 6.986, 9.16, 22_780_532, 22_774_200],
  ['2026-10-13', 6.978, 7.07, 9.27, 26_586_137, 26_585_800],
  ['2026-10-14', 7.6, 7.06, 7.06, 92_470_740, 92_470_100],
  ['2026-10-15', 7.06, 7.26, 7.26, 52_586_194, 52_583_600],
];
/** Alpaca applied a spin-off adjustment the price did not follow. */
export const ENVX: SessionRow[] = [
  ['2026-11-10', 2.309, 2.279, 2.64],
  ['2026-11-11', 2.382, 2.184, 2.53],
  ['2026-11-12', 1.959, 1.558, 1.805],
  ['2026-11-13', 1.82, 1.6, 1.6],
  ['2026-11-16', 1.51, 1.42, 1.42],
];
/** Alpaca lacks a bonus issue. */
export const ITUB: SessionRow[] = [
  ['2025-03-14', 5.86, 5.99, 5.28685],
  ['2025-03-17', 6.05, 6.26, 5.52515],
  ['2025-03-18', 6.26, 6.28, 5.54281],
  ['2025-03-19', 5.74, 5.73, 5.56311],
  ['2025-03-20', 5.75, 5.66, 5.49515],
];

const opens = new Map<string, number>();
export const openOf = (date: string): number => {
  const known = opens.get(date);
  if (known !== undefined) return known;
  const winter = Date.parse(`${date}T14:30:00Z`);
  const clock = new Date(winter).toLocaleTimeString('en-GB', { timeZone: 'America/New_York' });
  const open = clock.startsWith('09') ? winter : winter - HOUR;
  opens.set(date, open);
  return open;
};
export const dailyBar = (date: string, open: number, close: number, volume = 1_000): Candle => ({
  time: openOf(date),
  open,
  high: Math.max(open, close) * 1.01,
  low: Math.min(open, close) * 0.99,
  close,
  volume,
});
/** Three bars of a session, from its open to its close: 09:30, 12:00 and 15:30. */
export const sessionBars = (
  date: string,
  open: number,
  close: number,
  volume: number,
): Candle[] => {
  const middle = (open + close) / 2;
  return [
    [0, open, middle],
    [2.5 * HOUR, middle, middle],
    [6 * HOUR, middle, close],
  ].map(([offset, from, to]) => ({
    time: openOf(date) + offset!,
    open: from!,
    high: Math.max(from!, to!),
    low: Math.min(from!, to!),
    close: to!,
    volume: volume / 4,
  }));
};
export const extendedBars = (date: string, before: number, after: number): Candle[] =>
  [
    [-2 * HOUR, before],
    [8 * HOUR, after],
  ].map(([offset, price]) => ({
    time: openOf(date) + offset!,
    open: price!,
    high: price!,
    low: price!,
    close: price!,
    volume: 100,
  }));

/** Yahoo's weeks or months: its days folded, each keyed at New York midnight of its first date. */
export const foldPeriods = <T extends Candle>(days: readonly T[], interval: '1w' | '1M'): T[] => {
  const periods = new Map<number, T>();
  for (const day of days) {
    const date = new Date(canonicalPeriodOpen(day.time, interval)).toISOString().slice(0, 10);
    const time = openOf(date) - 9.5 * HOUR;
    const period = periods.get(time) ?? { ...day, time, volume: 0 };
    periods.set(time, {
      ...period,
      high: Math.max(period.high, day.high),
      low: Math.min(period.low, day.low),
      close: day.close,
      volume: period.volume + day.volume,
    });
  }
  return [...periods.values()];
};

interface Scenario {
  now: string;
  sessions: readonly SessionRow[];
  /** What a request gets instead of `sessions`, for a provider whose answers differ. */
  sessionsOf?: (url: URL) => readonly SessionRow[];
  /** The splits Yahoo records, by date. */
  splits?: Record<string, [numerator: number, denominator: number]>;
  /** Whether SIP serves a session in a range that ends at `end`; it serves each when absent. */
  isServedBySip?: (date: string, end: number) => boolean;
  /** Pre- and post-market bars SIP also serves. */
  extended?: readonly Candle[];
  refuse?: (url: URL) => boolean;
  /** Requests without an answer: they end with the caller's signal. */
  hang?: (url: URL) => boolean;
}

export const isYahoo = (url: URL): boolean => url.hostname === 'query2.finance.yahoo.com';
export const isYahooDaily = (url: URL): boolean =>
  isYahoo(url) && url.searchParams.get('interval') === '1d';
export const isSipDaily = (url: URL): boolean => url.searchParams.get('timeframe') === '1Day';

/** Answers the calendar and both providers' daily and intraday requests for their range. */
export const withProviders = async (
  scenario: Scenario,
  run: (requests: URL[]) => Promise<void>,
): Promise<void> => {
  const original = {
    fetch: globalThis.fetch,
    now: Date.now,
    key: process.env.ALPACA_API_KEY,
    secret: process.env.ALPACA_SECRET_KEY,
  };
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const now = Date.parse(scenario.now);
  Date.now = () => now;
  const requests: URL[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input));
    requests.push(url);
    if (scenario.refuse?.(url)) return json({ message: 'unavailable' }, 400);
    if (scenario.hang?.(url)) {
      const { signal } = init!;
      return new Promise((_resolve, reject) => {
        // The timer of a signal does not keep the process alive.
        const waiting = setInterval(() => {}, 1_000);
        signal!.addEventListener('abort', () => {
          clearInterval(waiting);
          reject(signal!.reason);
        });
      });
    }
    const sessions = scenario.sessionsOf?.(url) ?? scenario.sessions;
    if (url.hostname === 'api.alpaca.markets') {
      return json(sessions.map(([date]) => ({ date, open: '09:30', close: '16:00' })));
    }
    const isSip = url.hostname === 'data.alpaca.markets';
    const [start, end] = isSip
      ? ['start', 'end'].map((name) => Date.parse(url.searchParams.get(name)!))
      : ['period1', 'period2'].map((name) => Number(url.searchParams.get(name)) * 1_000);
    const isDaily = isSip ? isSipDaily(url) : isYahooDaily(url);
    const period = isYahoo(url)
      ? ({ '1wk': '1w', '1mo': '1M' } as const)[url.searchParams.get('interval') ?? '']
      : undefined;
    const served = [
      ...sessions.flatMap(([date, open, sipClose, yahooClose, sipVolume, yahooVolume]) => {
        const close = isSip ? sipClose : yahooClose;
        if (close === null) return [];
        if (isSip && scenario.isServedBySip?.(date, end!) === false) return [];
        const from = isSip || sipClose === null ? open : (open * close) / sipClose;
        const volume = (isSip ? sipVolume : yahooVolume) ?? 1_000;
        return isDaily || period
          ? [dailyBar(date, from, close, volume)]
          : sessionBars(date, from, close, volume);
      }),
      ...(isSip && !isDaily ? (scenario.extended ?? []) : []),
    ];
    const rows = (period ? foldPeriods(served, period) : served).filter(
      ({ time }) => time <= now && time <= end! && time >= start!,
    );
    if (isSip) {
      const bars = rows.map(({ time, open: o, high: h, low: l, close: c, volume: v }) => {
        // Alpaca labels a day with New York midnight.
        return { t: new Date(isDaily ? time - 9.5 * HOUR : time).toISOString(), o, h, l, c, v };
      });
      return json({ bars, next_page_token: null });
    }
    const column = (name: keyof Candle) => rows.map((row) => row[name]);
    return json({
      chart: {
        result: [
          {
            meta: { exchangeTimezoneName: 'America/New_York' },
            events: {
              splits: Object.fromEntries(
                Object.entries(scenario.splits ?? {}).map(([date, [numerator, denominator]]) => [
                  date,
                  { date: openOf(date) / 1_000, numerator, denominator },
                ]),
              ),
            },
            timestamp: rows.map(({ time }) => time / 1_000),
            indicators: {
              quote: [
                {
                  open: column('open'),
                  high: column('high'),
                  low: column('low'),
                  close: column('close'),
                  volume: column('volume'),
                },
              ],
            },
          },
        ],
        error: null,
      },
    });
  }) as typeof fetch;
  try {
    await run(requests);
  } finally {
    globalThis.fetch = original.fetch;
    Date.now = original.now;
    if (original.key === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = original.key;
    if (original.secret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = original.secret;
  }
};

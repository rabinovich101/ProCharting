import { readFileSync } from 'node:fs';
import type { Candle, SourcedCandle } from '../src/types.ts';
import { openOf } from './intraday-providers-stub.mts';

/** New York date, open, high, low, close, volume. */
export type DayRow = [
  date: string,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
];

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/dv-pre-listing-2026-12-26.json', import.meta.url), 'utf8'),
) as {
  untradedPrice: number;
  untraded: string[];
  traded: DayRow[];
  yahoo: { meta: Record<string, unknown> };
};

export const flatDay = (date: string, price: number, volume = 0): DayRow => [
  date,
  price,
  price,
  price,
  price,
  volume,
];
export const DV_LISTING = '2021-04-21';
export const DV_UNTRADED: DayRow[] = fixture.untraded.map((date) =>
  flatDay(date, fixture.untradedPrice),
);
export const DV_TRADED: DayRow[] = fixture.traded;
/** Yahoo's answer about DV once its history was cut. */
export const DV_YAHOO_CUT: unknown = fixture.yahoo;

export const toCandle = ([date, open, high, low, close, volume]: DayRow): Candle => ({
  time: openOf(date),
  open,
  high,
  low,
  close,
  volume,
});
export const toStored = (
  rows: readonly DayRow[],
  sourceProvider: SourcedCandle['sourceProvider'],
): SourcedCandle[] => rows.map((row) => ({ ...toCandle(row), sourceProvider }));

export interface ListingScenario {
  now?: string;
  sip: readonly DayRow[];
  yahoo: {
    days?: readonly DayRow[];
    /** Sessions Yahoo lists without prices. */
    nullDays?: readonly string[];
    firstTrade?: string;
    /** Yahoo's months, by their first date. */
    months?: readonly DayRow[];
    /** A recorded answer to every daily request it has rows for. */
    raw?: unknown;
  };
  refuse?: (url: URL) => boolean;
  /** Changes one answer of Alpaca's: its rows for the range, and whether the range reaches `now`. */
  changeSip?: (rows: DayRow[], isWhole: boolean) => readonly DayRow[];
}

const DAY_MS = 86_400_000;

/** Answers Alpaca's calendar and daily bars and Yahoo's days and months for the range asked for. */
export const withListing = async (
  { now = '2026-12-26T12:00:00Z', sip, yahoo, refuse, changeSip }: ListingScenario,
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
  Date.now = () => Date.parse(now);
  const requests: URL[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    if (refuse?.(url)) return json({ message: 'unavailable' }, 400);
    if (url.hostname === 'api.alpaca.markets') {
      const dates = new Set([...sip, ...(yahoo.days ?? [])].map(([date]) => date));
      return json([...dates].sort().map((date) => ({ date, open: '09:30', close: '16:00' })));
    }
    if (url.hostname === 'data.alpaca.markets') {
      const [start, end] = ['start', 'end'].map((name) => Date.parse(url.searchParams.get(name)!));
      const midnight = ([date]: DayRow): number => openOf(date) - 9.5 * 3_600_000;
      const asked = sip.filter((row) => midnight(row) >= start! && midnight(row) <= end!);
      const isWhole = end! > Date.parse(now) - DAY_MS;
      const bars = (changeSip?.(asked, isWhole) ?? asked).map((row) => {
        const [, o, h, l, c, v] = row;
        return { t: new Date(midnight(row)).toISOString(), o, h, l, c, v };
      });
      return json({ bars, next_page_token: null });
    }
    const [from, to] = ['period1', 'period2'].map(
      (name) => Number(url.searchParams.get(name)) * 1_000,
    );
    const isMonthly = url.searchParams.get('interval') === '1mo';
    const nothing = {
      chart: { result: null, error: { code: 'Bad Request', description: "Data doesn't exist" } },
    };
    if (yahoo.raw && !isMonthly) {
      const { timestamp } = yahoo.raw as { timestamp: number[] };
      const isServed = timestamp.some((time) => time * 1_000 >= from! && time * 1_000 <= to!);
      return json(isServed ? { chart: { result: [yahoo.raw], error: null } } : nothing);
    }
    const priced = (isMonthly ? (yahoo.months ?? []) : (yahoo.days ?? [])).map((row) => ({
      ...toCandle(row),
      // Yahoo keys a month at New York midnight.
      time: isMonthly ? openOf(row[0]) - 9.5 * 3_600_000 : openOf(row[0]),
    }));
    const listed = (isMonthly ? [] : (yahoo.nullDays ?? [])).map((date) => ({
      time: openOf(date),
      open: null,
      high: null,
      low: null,
      close: null,
      volume: null,
    }));
    const rows = [...priced, ...listed]
      .filter(({ time }) => time >= from! - DAY_MS && time <= to!)
      .sort((left, right) => left.time - right.time);
    if (rows.length === 0) return json(nothing);
    const column = (name: keyof Candle) => rows.map((row) => row[name]);
    return json({
      chart: {
        result: [
          {
            meta: {
              exchangeTimezoneName: 'America/New_York',
              ...(yahoo.firstTrade ? { firstTradeDate: openOf(yahoo.firstTrade) / 1_000 } : {}),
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

import type { Db } from '../../market-data/src/db.ts';
import type { Interval } from '../../market-data/src/intervals.ts';
import type { Venue } from '../../market-data/src/types.ts';
import { BASIS_TOLERANCE, SPLIT_FACTOR } from '../../market-data/src/upstream/sip-basis.ts';
import { SESSION_DATE_REST_MS } from '../../market-data/src/upstream/stocks.ts';
import { planCandleAuditWindow } from './candle-audit.ts';
import type { QualityIssue } from './types.ts';

/**
 * Stored intraday bars on another price level than the daily bar of their session.
 *
 * New bars are put on the daily level before they are stored (market-data's intraday-level.ts). The
 * stored ones are left behind when the days move: after a split the audit rewrites a stock's days
 * within hours, while an intraday history walk takes one window every few days (ABTS's hourly bars of
 * 2020 to 2025 were still 22 times too low two weeks after its 1:22 of 2026-12-07). They also stay
 * when the days are corrected without a split, as by SKYD's restore script of 2026-12-23.
 *
 * The stored series are compared with each other, which costs no request, and only the stretches that
 * are off are audited again. The audit decides the price: where the days are the ones left behind it
 * changes nothing.
 *
 * Both ends of a session must be off by one factor. A close alone differs from the last bar's by more
 * than 9% on 164 of 624,970 sessions (2026-12-23), where the closing auction or a late trade of a thin
 * stock was far away. Only SIP bars beside a day that traded are compared: Alpaca repeats a price
 * without volume after a stock has left its exchange (TAIT), and Yahoo's bars of over-the-counter
 * stocks differ from its own days.
 *
 * A session also counts whose last bar is Yahoo's and a split's factor away from the day: a quote at
 * the close that no provider serves on the new price. The audit takes it out (`findStrayTimes` in
 * candle-audit.ts).
 */

const DAY_MS = 86_400_000;

/** From the start of a session's New York date to its open. */
const SESSION_DATE_LEAD_MS = DAY_MS - SESSION_DATE_REST_MS;

const REGULAR_SESSION_MS = 6.5 * 60 * 60 * 1000;

/**
 * The longest stretch one audit asks for. `4h` to `12h` bars are built from half-hour ones, and a
 * liquid stock has 32 of those a day: 400 days stay inside one page of 10,000. An audit's own window
 * of 1,536 days for `12h` runs into the request timeout.
 */
const LONGEST_WINDOW_MS = 400 * DAY_MS;

export const INTRADAY_LEVEL_MISMATCH = 'intraday_level_mismatch';

export const intradayLevelIssueKey = (symbol: string): string => `intraday-level:stocks:${symbol}`;

/** A stored intraday series with sessions off the level of their daily bars. */
export interface OffLevelSeries {
  venue: Venue;
  symbol: string;
  interval: Interval;
  /** Sessions compared, and the opens of those that are off, newest first. */
  sessions: number;
  offTimes: number[];
  /** Both closes of the newest one that is off. */
  dailyClose: number;
  intradayClose: number;
}

/** Every stock with a stored intraday series, in regular or extended hours. */
export const selectIntradayStocks = async (db: Pick<Db, 'query'>): Promise<string[]> => {
  const result = await db.query<{ symbol: string }>(
    `select distinct symbol from public.data_quality_jobs
      where venue in ('stocks', 'stocks_extended') and mode = 'history'
        and interval not in ('1d', '1w', '1M')
      order by symbol`,
  );
  return result.rows.map((row) => row.symbol);
};

/** The intraday series of a stock that are off their daily bars, by at least one session. */
export const findOffLevelSeries = async (
  db: Pick<Db, 'query'>,
  symbol: string,
): Promise<OffLevelSeries[]> => {
  // The first and the last SIP bar of a session, and its last bar of any provider.
  const selectSessionBar = (column: string, condition: string, order: string): string =>
    `select bar.${column}, bar.source_provider from public.market_candles as bar
      where bar.venue = series.venue and bar.symbol = $1 and bar.interval = series.interval
        and bar.time >= days.time - series.lead and ${condition}
      order by bar.time ${order} limit 1`;
  const isRegularSip = `bar.time < days.time + $4::bigint and bar.source_provider = 'alpaca_sip'`;
  const result = await db.query<{
    venue: Venue;
    interval: Interval;
    sessions: number;
    off_times: (number | string)[];
    daily_close: number;
    intraday_close: number;
  }>(
    `with series as materialized (
       select job.venue, job.interval, stored.first_time, stored.last_time,
              -- A regular 4h to 12h bar is keyed on the UTC grid, up to hours before the open.
              case when job.venue = 'stocks' then $3::bigint else 0 end as lead
         from public.data_quality_jobs as job
         cross join lateral (
           select min(bar.time) as first_time, max(bar.time) as last_time
             from public.market_candles as bar
            where bar.venue = job.venue and bar.symbol = job.symbol and bar.interval = job.interval
         ) as stored
        where job.symbol = $1 and job.mode = 'history'
          and job.venue in ('stocks', 'stocks_extended')
          and job.interval not in ('1d', '1w', '1M')
     ), days as materialized (
       select time, open, close from public.market_candles
        where venue = 'stocks' and symbol = $1 and interval = '1d'
          and (volume > 0 or high > low) and open > 0 and close > 0
          and time >= (select min(first_time) from series) - $5::bigint
     ), compared as (
       select series.venue, series.interval, days.time, days.close as daily_close,
              last_bar.close as last_close, final_bar.close as final_close,
              ln(first_bar.open / days.open) as open_offset,
              ln(last_bar.close / days.close) as close_offset,
              series.venue = 'stocks' and final_bar.source_provider in ('yahoo', 'legacy')
                and abs(ln(final_bar.close / days.close)) >= $6 as is_stray
         from series
         join days on days.time between series.first_time - $5::bigint and series.last_time + $5::bigint
         cross join lateral (${selectSessionBar('open', isRegularSip, 'asc')}) as first_bar
         cross join lateral (${selectSessionBar('close', isRegularSip, 'desc')}) as last_bar
         cross join lateral (
           ${selectSessionBar('close', 'bar.time < days.time + $5::bigint - series.lead', 'desc')}
         ) as final_bar
     ), judged as (
       select venue, interval, time, daily_close,
              case when is_stray then final_close else last_close end as intraday_close,
              is_stray or (abs(open_offset) > $2 and abs(close_offset) > $2
                and abs(open_offset - close_offset) <= $2) as is_off
         from compared
     )
     select venue, interval, count(*)::int as sessions,
            array_agg(time order by time desc) filter (where is_off) as off_times,
            (array_agg(daily_close order by time desc) filter (where is_off))[1] as daily_close,
            (array_agg(intraday_close order by time desc) filter (where is_off))[1] as intraday_close
       from judged
      group by venue, interval
     having bool_or(is_off)
      order by venue, interval`,
    [symbol, BASIS_TOLERANCE, SESSION_DATE_LEAD_MS, REGULAR_SESSION_MS, DAY_MS, SPLIT_FACTOR],
  );
  return result.rows.map((row) => ({
    venue: row.venue,
    symbol,
    interval: row.interval,
    sessions: row.sessions,
    offTimes: row.off_times.map(Number),
    dailyClose: row.daily_close,
    intradayClose: row.intraday_close,
  }));
};

/** The windows to audit again, newest first: whole sessions, and only stretches with an off one. */
export const planLevelWindows = (
  { venue, symbol, interval, offTimes }: OffLevelSeries,
  now: number,
): { start: number; end: number }[] => {
  const windows: { start: number; end: number }[] = [];
  let left = offTimes;
  while (left.length > 0) {
    const end = Math.min(left[0]! + SESSION_DATE_REST_MS - 1, now);
    const audit = planCandleAuditWindow(
      { venue, symbol, interval, mode: 'history', cursor: end },
      now,
    );
    const earliest = Math.max(audit.start, end - LONGEST_WINDOW_MS);
    const inWindow = left.filter(
      (time) => time === left[0] || time - SESSION_DATE_LEAD_MS >= earliest,
    );
    windows.push({ start: inWindow.at(-1)! - SESSION_DATE_LEAD_MS, end });
    left = left.slice(inWindow.length);
  }
  return windows;
};

/** The issue of a stock whose bars stay off after their stretches were audited again. */
export const buildIntradayLevelIssue = (
  symbol: string,
  series: readonly OffLevelSeries[],
): QualityIssue => ({
  key: intradayLevelIssueKey(symbol),
  kind: INTRADAY_LEVEL_MISMATCH,
  venue: 'stocks',
  symbol,
  details: {
    series: series.map(({ venue, interval, sessions, offTimes, dailyClose, intradayClose }) => ({
      venue,
      interval,
      sessions,
      offSessions: offTimes.length,
      newestOffTime: offTimes[0],
      oldestOffTime: offTimes.at(-1),
      dailyClose,
      intradayClose,
    })),
  },
});

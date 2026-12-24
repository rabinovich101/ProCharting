import { settledCandleBatchEndTime } from '../../market-data/src/candle-batch-settlement.ts';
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
 * changes nothing. A comparison reads about 190 blocks that are rarely in memory. Production's disk took
 * nine seconds for them in market hours (2026-12-23), so the worker compares a stock when it has a reason
 * to, and one more every few minutes (`levelNextStocks` in worker.ts).
 *
 * A session is off where both its ends are, by one factor. A close alone differs from the last bar's by
 * more than 9% on 164 of 624,970 sessions (2026-12-23), where the closing auction or a late trade of a
 * thin stock was far away. It is also off where its first or its last bar reaches more than 9% outside the
 * day's low to high, which no trade of the session can, the auction included. That finds the session an
 * auction hides (AAOG on 2026-11-30, 50 times too low) and the one of which only a part has moved: a
 * request that begins in the middle of a session leaves the bars before it (AAOG on 2026-12-01). Of
 * 181,274 stored sessions of 77 stocks the two measures named the 2,738 that were off and no other. The
 * newest finished day waits until the next one has closed: until the night its row can be the one a chart
 * stored before the close, on a smaller range.
 *
 * Only SIP bars beside a day that traded are compared: Alpaca repeats a price without volume after a
 * stock has left its exchange (TAIT), and Yahoo's bars of over-the-counter stocks differ from its own days.
 *
 * A session also counts whose last bar is Yahoo's and a split's factor away from SIP's last one: a
 * quote at the close that no provider serves on the new price. The audit takes it out by the same
 * measure (`findStrayTimes` in candle-audit.ts).
 */

const DAY_MS = 86_400_000;

/** From the start of a session's New York date to its open. */
const SESSION_DATE_LEAD_MS = DAY_MS - SESSION_DATE_REST_MS;

const REGULAR_SESSION_MS = 6.5 * 60 * 60 * 1000;

/**
 * The longest stretch one audit asks for. `4h` to `12h` bars are built from half-hour ones, and Alpaca
 * sends about 400 of a liquid stock's per page: a year of AAPL took 22 pages and 7 of an audit's 12
 * seconds (2026-12-23). An audit's own window of 1,536 days for `12h` runs into that timeout.
 */
const LONGEST_WINDOW_MS = 200 * DAY_MS;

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

/** The stock after `afterSymbol` among those with a stored intraday series; null past the last one. */
export const selectNextIntradayStock = async (
  db: Pick<Db, 'query'>,
  afterSymbol: string | null,
): Promise<string | null> => {
  const result = await db.query<{ symbol: string }>(
    `select symbol from public.data_quality_jobs
      where venue in ('stocks', 'stocks_extended') and symbol > $1 and mode = 'history'
        and interval not in ('1d', '1w', '1M')
      order by symbol limit 1`,
    [afterSymbol ?? ''],
  );
  return result.rows[0]?.symbol ?? null;
};

type IntradaySeries = Pick<OffLevelSeries, 'venue' | 'symbol' | 'interval'>;

/** The sessions of one intraday series that are off their daily bars; undefined where none is. */
const findOffSessions = async (
  db: Pick<Db, 'query'>,
  { venue, symbol, interval }: IntradaySeries,
): Promise<OffLevelSeries | undefined> => {
  // A regular 4h to 12h bar is keyed on the UTC grid, up to hours before the open. With extended hours
  // the 8h and 12h ones that hold the session start at 04:00. They hold trades from outside it too, but one
  // end of each is a trade of the session: such a bar reaches outside the day where both its ends do.
  const isExtended = venue === 'stocks_extended';
  const isLongExtended = isExtended && (interval === '8h' || interval === '12h');
  const [lowest, highest] = isLongExtended
    ? ['greatest(bar.open, bar.close)', 'least(bar.open, bar.close)']
    : ['bar.low', 'bar.high'];
  // The first and the last SIP bar of a session, and its last bar of any provider.
  const selectSessionBar = (condition: string, order: string): string =>
    `select bar.open, bar.close, ${lowest} as lowest, ${highest} as highest, bar.source_provider
       from public.market_candles as bar
      where bar.venue = $2 and bar.symbol = $1 and bar.interval = $3
        and bar.time >= days.time - $4::bigint and ${condition}
      order by bar.time ${order} limit 1`;
  const isRegularSip = `bar.time < days.time + $5::bigint and bar.source_provider = 'alpaca_sip'`;
  const reachesOutside = (bar: string): string =>
    `(${bar}.lowest * exp($7::float8) < days.low or ${bar}.highest > days.high * exp($7::float8))`;
  const selectEdge = (edge: 'min' | 'max'): string =>
    `(select ${edge}(time) from public.market_candles
       where venue = $2 and symbol = $1 and interval = $3)`;
  const result = await db.query<{
    sessions: number;
    off_times: (number | string)[];
    daily_close: number;
    intraday_close: number;
  }>(
    `with days as materialized (
       select time, open, low, high, close from public.market_candles
        where venue = 'stocks' and symbol = $1 and interval = '1d'
          and (volume > 0 or high > low) and open > 0 and close > 0
          and time between ${selectEdge('min')} - $6::bigint and ${selectEdge('max')} + $6::bigint
          and time < $9::bigint
     ), compared as (
       select days.time, days.close as daily_close, first_bar.close as first_close,
              last_bar.close as last_close, final_bar.close as final_close,
              ln(first_bar.open / days.open) as open_offset,
              ln(last_bar.close / days.close) as close_offset,
              ${reachesOutside('first_bar')} as is_first_outside,
              ${reachesOutside('last_bar')} as is_last_outside,
              $2 = 'stocks' and final_bar.source_provider in ('yahoo', 'legacy')
                and abs(ln(final_bar.close / last_bar.close)) >= $8 as is_stray
         from days
         cross join lateral (${selectSessionBar(isRegularSip, 'asc')}) as first_bar
         cross join lateral (${selectSessionBar(isRegularSip, 'desc')}) as last_bar
         cross join lateral (
           ${selectSessionBar('bar.time < days.time + $6::bigint - $4::bigint', 'desc')}
         ) as final_bar
     ), judged as (
       select time, daily_close,
              case when is_stray then final_close
                   when is_first_outside and not is_last_outside then first_close
                   else last_close end as intraday_close,
              is_stray or is_first_outside or is_last_outside
                or (abs(open_offset) > $7 and abs(close_offset) > $7
                  and abs(open_offset - close_offset) <= $7) as is_off
         from compared
     )
     select count(*)::int as sessions,
            array_agg(time order by time desc) filter (where is_off) as off_times,
            (array_agg(daily_close order by time desc) filter (where is_off))[1] as daily_close,
            (array_agg(intraday_close order by time desc) filter (where is_off))[1] as intraday_close
       from judged
     having bool_or(is_off)`,
    [
      symbol,
      venue,
      interval,
      isExtended && !isLongExtended ? 0 : SESSION_DATE_LEAD_MS,
      REGULAR_SESSION_MS,
      DAY_MS,
      BASIS_TOLERANCE,
      SPLIT_FACTOR,
      settledCandleBatchEndTime('1d', Date.now()),
    ],
  );
  const [row] = result.rows;
  return (
    row && {
      venue,
      symbol,
      interval,
      sessions: row.sessions,
      offTimes: row.off_times.map(Number),
      dailyClose: row.daily_close,
      intradayClose: row.intraday_close,
    }
  );
};

/**
 * The intraday series of a stock that are off their daily bars, by at least one session. A comparison
 * that fails, as one that runs into the statement timeout, is left to `onFailure`: the stock's other
 * series are compared all the same.
 */
export const findOffLevelSeries = async (
  db: Pick<Db, 'query'>,
  symbol: string,
  onFailure = (_series: IntradaySeries, error: unknown): void => {
    throw error;
  },
): Promise<OffLevelSeries[]> => {
  const { rows } = await db.query<{ venue: Venue; interval: Interval }>(
    `select venue, interval from public.data_quality_jobs
      where venue in ('stocks', 'stocks_extended') and symbol = $1 and mode = 'history'
        and interval not in ('1d', '1w', '1M')
      order by venue, interval`,
    [symbol],
  );
  const found: OffLevelSeries[] = [];
  for (const { venue, interval } of rows) {
    const series = { venue, symbol, interval };
    try {
      const off = await findOffSessions(db, series);
      if (off) found.push(off);
    } catch (error) {
      onFailure(series, error);
    }
  }
  return found;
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

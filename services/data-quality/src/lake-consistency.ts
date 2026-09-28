import type { Db } from '../../market-data/src/db.ts';
import type { QualityIssue } from './types.ts';

/**
 * Checking stored candles against each other, without a provider.
 *
 * The candle audit compares storage with the provider that wrote it, so a defect in that
 * provider's own data is invisible to it: SPY's 2026-02-02 SIP daily row carried a 69.005 low
 * (the session traded above 689) and every audit reported `healthy`. Rows of different intervals
 * and providers must still agree, and checking that costs one read per batch of series:
 *
 * - `period_extreme_mismatch`: a settled 1w/1M bar's high or low and the extremes of its daily
 *   bars differ by more than 5%, either way. Seen: a daily bad print (SPY 2026-02-02), busted
 *   opening trades Alpaca kept (NYSE 2023-01-24: T, VZ, WMT, LLY), a Yahoo period high no daily
 *   supports (XLE week of 2024-09-02, 90.94 against daily highs of 45).
 * - `period_close_mismatch`: a settled period's close and its last daily close differ by more
 *   than 5%: the two intervals sit on different adjustment bases (AMC 2020, a steady 1.63x), or
 *   the period's last daily session is missing (`sessions` and `lastDailyTime` tell which).
 *   Those periods are left out of the extreme check, which would otherwise fire on every one.
 * - `duplicate_daily_session`: two daily rows for one New York session (QQQ 2026-09-08 at 13:30Z
 *   and 20:00Z). `npm run repair-daily` in market-data folds them.
 *
 * Detection only: which row is wrong takes a provider. The candle audit repairs the case that is
 * provable (a SIP daily extreme neither Yahoo nor SIP's own intraday bars reach). 5% sits above
 * the ordinary seams between the two providers measured on 55 symbols (spin-off and dividend
 * adjustments, opening-print definitions: all under 2%). Stocks only, because the grouping uses
 * New York calendar weeks and months.
 */

export const CONSISTENCY_TOLERANCE = 0.05;

export const CONSISTENCY_KINDS = [
  'period_extreme_mismatch',
  'period_close_mismatch',
  'duplicate_daily_session',
] as const;

export type ConsistencyKind = (typeof CONSISTENCY_KINDS)[number];

const CONSISTENCY_SAMPLE_LIMIT = 20;

export interface ConsistencyFinding {
  symbol: string;
  kind: ConsistencyKind;
  interval: '1d' | '1w' | '1M';
  /** New York calendar date of the session or the period start. */
  period: string;
  time: number;
  evidence: Record<string, unknown>;
}

export const consistencyIssueKey = (symbol: string, kind: ConsistencyKind): string =>
  `consistency:stocks:${symbol}:${kind}`;

/** The next page of stock symbols with a daily audit job, in key order. */
export const selectConsistencySymbols = async (
  db: Db,
  afterSymbol: string,
  limit: number,
): Promise<string[]> => {
  const result = await db.query<{ symbol: string }>(
    `select symbol from public.data_quality_jobs
      where venue = 'stocks' and interval = '1d' and mode = 'tail' and symbol > $1
      order by symbol limit $2`,
    [afterSymbol, limit],
  );
  return result.rows.map((row) => row.symbol);
};

/**
 * One read over a batch of series. A period counts only when the daily history covers it from its
 * first day and has already moved past it, so a listing mid-week, the forming period and a daily
 * tail that lags are not mismatches. A period key sits at New York midnight, an hour early in
 * winter, or at the period's last trade (thin symbols): one hour later is inside that period
 * either way.
 */
export const findConsistencyViolations = async (
  db: Db,
  symbols: readonly string[],
  tolerance = CONSISTENCY_TOLERANCE,
): Promise<ConsistencyFinding[]> => {
  if (symbols.length === 0) return [];
  const result = await db.query<{
    kind: ConsistencyKind;
    symbol: string;
    interval: '1d' | '1w' | '1M';
    period: string;
    time: number;
    evidence: Record<string, unknown>;
  }>(
    `with daily as (
       select symbol, time, high, low, close, local_time::date as session,
              date_trunc('week', local_time)::date as week,
              date_trunc('month', local_time)::date as month
         from (select symbol, time, high, low, close,
                      to_timestamp(time / 1000.0) at time zone 'America/New_York' as local_time
                 from public.market_candles
                where venue = 'stocks' and interval = '1d' and symbol = any($1::text[])) rows
     ), history as (
       select symbol, min(session) as first_session, max(session) as last_session
         from daily group by symbol
     ), periods as (
       select candle.symbol, candle.interval, candle.time, candle.high, candle.low, candle.close,
              date_trunc(case candle.interval when '1w' then 'week' else 'month' end,
                (to_timestamp(candle.time / 1000.0) at time zone 'America/New_York')
                  + interval '1 hour')::date as period
         from public.market_candles candle
        where candle.venue = 'stocks' and candle.interval in ('1w', '1M')
          and candle.symbol = any($1::text[])
     ), settled as (
       select periods.* from periods join history using (symbol)
        where history.first_session <= periods.period
          and history.last_session >= periods.period
            + case periods.interval when '1w' then interval '7 days' else interval '1 month' end
     ), daily_periods as (
       -- Aggregate before joining: a join on a per-row CASE cannot be hashed.
       select symbol, interval, period, max(high) as daily_high, min(low) as daily_low,
              count(*)::int as sessions, max(time) as last_time,
              (array_agg(close order by time desc))[1] as last_close,
              (array_agg(time order by high desc))[1] as high_time,
              (array_agg(time order by low))[1] as low_time
         from (select symbol, '1w' as interval, week as period, time, high, low, close from daily
               union all
               select symbol, '1M', month, time, high, low, close from daily) spread
        group by symbol, interval, period
     ), rollup as (
       select settled.symbol, settled.interval, settled.period, settled.time,
              settled.high, settled.low, settled.close, daily_periods.daily_high,
              daily_periods.daily_low, daily_periods.sessions, daily_periods.last_time,
              daily_periods.last_close, daily_periods.high_time, daily_periods.low_time
         from settled join daily_periods using (symbol, interval, period)
     )
     select 'duplicate_daily_session' as kind, symbol, '1d' as interval, session::text as period,
            min(time) as time, jsonb_build_object('times', array_agg(time order by time)) as evidence
       from daily group by symbol, session having count(*) > 1
     union all
     select 'period_close_mismatch', symbol, interval, period::text, time,
            jsonb_build_object('close', close, 'lastDailyClose', last_close,
              'lastDailyTime', last_time, 'sessions', sessions)
       from rollup where abs(close / last_close - 1) > $2
     union all
     select 'period_extreme_mismatch', symbol, interval, period::text, time,
            jsonb_build_object('high', high, 'low', low, 'dailyHigh', daily_high,
              'dailyLow', daily_low, 'dailyHighTime', high_time, 'dailyLowTime', low_time,
              'sessions', sessions)
       from rollup
      where abs(close / last_close - 1) <= $2
        and (daily_low < low * (1 - $2) or daily_high > high * (1 + $2)
             or low < daily_low * (1 - $2) or high > daily_high * (1 + $2))
     order by symbol, kind, time`,
    [symbols, tolerance],
  );
  return result.rows.map((row) => ({ ...row, time: Number(row.time) }));
};

/**
 * Turns one batch's findings into an open issue per series and kind, and lists the keys of every
 * checked series and kind that is now clean so a recovered series closes its issue.
 */
export const summarizeConsistency = (
  symbols: readonly string[],
  findings: readonly ConsistencyFinding[],
): { issues: QualityIssue[]; resolvedKeys: string[] } => {
  const grouped = new Map<string, ConsistencyFinding[]>();
  for (const finding of findings) {
    const key = consistencyIssueKey(finding.symbol, finding.kind);
    grouped.set(key, [...(grouped.get(key) ?? []), finding]);
  }
  const issues = [...grouped.entries()].map<QualityIssue>(([key, group]) => ({
    key,
    kind: group[0]!.kind,
    venue: 'stocks',
    symbol: group[0]!.symbol,
    interval: '1d',
    details: {
      count: group.length,
      samples: group.slice(0, CONSISTENCY_SAMPLE_LIMIT).map(({ interval, period, time, evidence }) => ({
        interval,
        period,
        time,
        ...evidence,
      })),
    },
  }));
  const resolvedKeys = symbols.flatMap((symbol) =>
    CONSISTENCY_KINDS.map((kind) => consistencyIssueKey(symbol, kind)).filter(
      (key) => !grouped.has(key),
    ),
  );
  return { issues, resolvedKeys };
};

export interface ConsistencyAuditOptions {
  batchSize: number;
  signal?: AbortSignal;
  /** Called with each batch's database time; the worker yields to live traffic in between. */
  pause(databaseElapsedMs: number): Promise<void>;
  save(issue: QualityIssue): Promise<void>;
  resolve(keys: readonly string[]): Promise<void>;
}

export interface ConsistencyAuditSummary {
  series: number;
  issues: number;
  findings: Record<ConsistencyKind, number>;
}

/** Walks every stock series with a daily audit job once, in keyset batches. */
export const auditLakeConsistency = async (
  db: Db,
  options: ConsistencyAuditOptions,
): Promise<ConsistencyAuditSummary> => {
  const summary: ConsistencyAuditSummary = {
    series: 0,
    issues: 0,
    findings: { period_extreme_mismatch: 0, period_close_mismatch: 0, duplicate_daily_session: 0 },
  };
  let afterSymbol = '';
  for (;;) {
    options.signal?.throwIfAborted();
    const started = Date.now();
    const symbols = await selectConsistencySymbols(db, afterSymbol, options.batchSize);
    if (symbols.length === 0) return summary;
    const findings = await findConsistencyViolations(db, symbols);
    const { issues, resolvedKeys } = summarizeConsistency(symbols, findings);
    for (const issue of issues) await options.save(issue);
    await options.resolve(resolvedKeys);
    summary.series += symbols.length;
    summary.issues += issues.length;
    for (const finding of findings) summary.findings[finding.kind] += 1;
    afterSymbol = symbols[symbols.length - 1]!;
    if (symbols.length < options.batchSize) return summary;
    await options.pause(Date.now() - started);
  }
};

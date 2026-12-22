import type { Interval } from '../intervals.ts';
import type { Candle } from '../types.ts';

/**
 * SIP daily basis check: whether Alpaca's adjusted daily prices can be trusted, and since when.
 *
 * Alpaca restates a stock's whole SIP history for every split and spin-off it has on record, and
 * some records are wrong or missing. FGL's bars before 2026-11-30 came ten times too high, for a
 * reverse split that did not happen; ITUB's before 2021-10-04 lack a bonus issue. Yahoo cannot
 * decide it alone: weeks after EMBJ's 4:1 and CAN's 1:25 split it still served the old prices.
 *
 * The prices decide. Both providers quote the same price today, so if they disagree about older
 * sessions there is a changeover: the day they part. The market moved once across it, and the
 * provider with the wrong adjustment also jumps by the whole factor. On 2026-12-22, 490 stored
 * series held 284 changeovers, and one provider was clearly smoother in nine of ten. In 15 of the
 * 16 checked against TradingView, its prices were the smoother provider's (ADEA's were neither's).
 *
 * A real move close to the factor misleads it: a stock that halves on the day of a 1:2 split only one
 * provider applied. Over the 736 splits and spin-offs Yahoo lists since 2010 for 1,700 stocks, the
 * market's move that day would have done so once (AVZO, a 69% fall).
 */

/**
 * Closes within this distance (natural log) are on one price basis. Yahoo's close of a penny stock
 * is off by up to 7% once later reverse splits multiply its rounding, and ENVX's wrong spin-off
 * adjustment was 14%. A smaller disagreement is not judged.
 */
const BASIS_TOLERANCE = Math.log(1.1);

/** Sessions in a row on another basis that make a changeover: one bad close does not. */
const CHANGEOVER_SESSIONS = 3;

/** Across a changeover, the provider at fault moves at least this many times as far. */
const CLEAR_MOVE_RATIO = 2;

/** A session later than any: a provider trusted from here on is not trusted at all. */
const NEVER = Number.MAX_SAFE_INTEGER;

/** From which session on (epoch ms) each provider's daily prices hold; 0 when all of them do. */
export interface TrustedDailyBasis {
  sipFrom: number;
  yahooFrom: number;
}

/** Whether two closes of one session are on the same price basis. */
export const isSamePriceBasis = (left: number, right: number): boolean =>
  left > 0 && right > 0 && Math.abs(Math.log(left / right)) <= BASIS_TOLERANCE;

/**
 * Whether a stored row is on a served row's price basis. A week or month can open before a split its
 * close already reflects, so its open counts too. Highs and lows do not: on a thin stock the
 * providers' extremes differ by more than a small adjustment.
 */
export const isOnServedBasis = (interval: Interval, stored: Candle, served: Candle): boolean =>
  isSamePriceBasis(stored.close, served.close) &&
  ((interval !== '1w' && interval !== '1M') || isSamePriceBasis(stored.open, served.open));

/**
 * Walks both providers' daily rows back from today and stops trusting a provider at the first
 * changeover it does not cross clearly smoother than the other. Neither is trusted before a
 * changeover that is not clear, or where they share no traded session: SIP's word alone proves
 * nothing. The rows must reach today: a changeover after them cannot be seen.
 */
export const findTrustedDailyBasis = (
  sipCandles: readonly Candle[],
  yahooCandles: readonly Candle[],
): TrustedDailyBasis => {
  const yahooCloses = new Map(yahooCandles.map((candle) => [candle.time, candle.close]));
  // A SIP row without volume repeats an older price and shows no move.
  const sessions = sipCandles
    .flatMap(({ time, open, close, volume }) => {
      const yahooClose = yahooCloses.get(time) ?? 0;
      return volume > 0 && open > 0 && close > 0 && yahooClose > 0
        ? [{ time, open, close, offset: Math.log(close / yahooClose) }]
        : [];
    })
    .sort((left, right) => right.time - left.time);
  if (sessions.length === 0) return { sipFrom: NEVER, yahooFrom: NEVER };
  const trusted: TrustedDailyBasis = { sipFrom: 0, yahooFrom: 0 };
  // The current distance between the providers, and the oldest session seen on it so far. It
  // starts at the session after the last shared one, in today's prices: on the day of a split only
  // Yahoo has it, and its open shows which provider's older prices it continues.
  let basis = 0;
  let newer: Pick<Candle, 'time' | 'open'> | null = yahooCandles.reduce<Candle | null>(
    (next, candle) =>
      candle.time > sessions[0].time && candle.open > 0 && (!next || candle.time < next.time)
        ? candle
        : next,
    null,
  );
  // Sessions past `newer` that share another distance.
  let run: typeof sessions = [];
  for (const session of sessions) {
    if (Math.abs(session.offset - basis) <= BASIS_TOLERANCE) {
      newer = session;
      run = [];
      continue;
    }
    if (run.length > 0 && Math.abs(session.offset - run[0].offset) > BASIS_TOLERANCE) run = [];
    run.push(session);
    if (run.length < CHANGEOVER_SESSIONS) continue;
    const olderBasis = run.map(({ offset }) => offset).sort((left, right) => left - right)[
      Math.floor(run.length / 2)
    ];
    // Without a newer session there is no move to compare, and neither provider is smoother.
    const sipMove = newer ? Math.log(newer.open / run[0].close) : 0;
    // The same market move on Yahoo's prices: its distance to SIP changes across the changeover.
    const yahooMove = newer ? sipMove + olderBasis - basis : 0;
    const isSipSmoother =
      newer !== null && Math.abs(sipMove) * CLEAR_MOVE_RATIO <= Math.abs(yahooMove);
    const isYahooSmoother =
      newer !== null && Math.abs(yahooMove) * CLEAR_MOVE_RATIO <= Math.abs(sipMove);
    const changeover = newer?.time ?? NEVER;
    if (!isSipSmoother && trusted.sipFrom === 0) trusted.sipFrom = changeover;
    if (!isYahooSmoother && trusted.yahooFrom === 0) trusted.yahooFrom = changeover;
    if (trusted.sipFrom > 0 && trusted.yahooFrom > 0) break;
    basis = olderBasis;
    newer = session;
    run = [];
  }
  return trusted;
};

/**
 * Whose row stands for a session SIP serves: SIP's where its basis holds or Yahoo's close agrees
 * with it, Yahoo's where only Yahoo's holds, and `unproven` where neither does.
 */
export const judgeSipSession = (
  trusted: TrustedDailyBasis,
  sip: Candle,
  yahoo: Candle | undefined,
): 'sip' | 'yahoo' | 'unproven' => {
  if (sip.time >= trusted.sipFrom || (yahoo && isSamePriceBasis(sip.close, yahoo.close))) {
    return 'sip';
  }
  return sip.time >= trusted.yahooFrom ? 'yahoo' : 'unproven';
};

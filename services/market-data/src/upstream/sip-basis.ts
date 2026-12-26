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
 *
 * A spin-off only Alpaca applied is not judged this way: one factor under 2:1 on every older price.
 * A split's factor is fixed beforehand. A spin-off's is worked out from market prices of the day,
 * so Alpaca's prices run on smoothly whether it is right (APTV 2026-04-01, 0.847) or not (SKYD
 * 2026-10-14: 0.763, where TradingView has 0.979 and a real fall). Of the four checked against
 * TradingView, APTV's alone was right.
 */

/**
 * Closes within this distance (natural log) are on one price basis. Yahoo's close of a penny stock
 * is off by up to 7% once later reverse splits multiply its rounding, and an 11:10 stock dividend
 * moves a close by 10%: at a limit of 10%, rounding put SSBI's days on either side of it. A smaller
 * disagreement is not judged.
 */
export const BASIS_TOLERANCE = Math.log(1.09);

/** Sessions in a row on another basis that make a changeover: one bad close does not. */
const CHANGEOVER_SESSIONS = 3;

/** Across a changeover, the provider at fault moves at least this many times as far. */
const CLEAR_MOVE_RATIO = 2;

/** The smallest factor taken for a split's: 2:1, less the rounding. */
export const SPLIT_FACTOR = Math.log(2) - BASIS_TOLERANCE;

/** Sessions before a changeover that show whether the older prices are one factor apart. */
const FACTOR_SESSIONS = 10;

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

/** Whether a factor between two prices (natural log) is as large as a split's, up or down. */
export const isSplitFactor = (factor: number): boolean => Math.abs(factor) >= SPLIT_FACTOR;

/**
 * Whether a factor lowers prices as a spin-off does: by more than a rounding and less than a split.
 * A stock dividend and a 3:2 split look the same.
 */
export const isSpinOffFactor = (factor: number): boolean =>
  factor < -BASIS_TOLERANCE && !isSplitFactor(factor);

/** Whether a step (natural log) makes up half a factor or more, in the factor's direction. */
export const isStepOfFactor = (step: number, factor: number): boolean =>
  (step / factor) * CLEAR_MOVE_RATIO >= 1;

/** Whether one price lies clearly nearer to a reference than another one does. */
export const isClearlyNearer = (price: number, other: number, reference: number): boolean =>
  Math.abs(Math.log(price / reference)) * CLEAR_MOVE_RATIO <= Math.abs(Math.log(other / reference));

/** A session both providers hold, and the distance of SIP's close from Yahoo's (natural log). */
interface SharedSession extends Pick<Candle, 'time' | 'open' | 'close'> {
  yahooClose: number;
  offset: number;
}

/** The middle distance of some sessions, which one bad close among them does not move. */
const medianOffset = (sessions: readonly SharedSession[]): number =>
  sessions.map(({ offset }) => offset).sort((left, right) => left - right)[
    Math.floor(sessions.length / 2)
  ];

/**
 * Whether sessions are one factor apart, as an adjustment leaves them: four of five within half a
 * percent and half of Yahoo's price step. That step is a cent, times every later reverse split
 * (0.20 for OBAI). The prices of another company under the same ticker drift (SW before 2024-07-08
 * and SAFE before 2023-03-31, where Yahoo has them).
 */
export const isOneFactorApart = (sessions: readonly SharedSession[]): boolean => {
  const factor = Math.exp(medianOffset(sessions));
  const prices = [...new Set(sessions.map(({ yahooClose }) => yahooClose))].sort(
    (left, right) => left - right,
  );
  const priceStep = Math.min(...prices.slice(1).map((price, index) => price - prices[index]));
  const onFactor = sessions.filter(
    ({ close, yahooClose }) =>
      Math.abs(close / factor - yahooClose) <= 0.005 * yahooClose + priceStep / 2,
  );
  return onFactor.length * 5 >= sessions.length * 4;
};

/**
 * Whether a session traded. One that did not repeats an older price and shows no move. Alpaca's
 * volumes are whole numbers after later reverse splits, so a traded day can read 0 (12,007 of the
 * flagged stocks' rows on 2026-12-22): its price range still shows it.
 */
export const isTradedSession = ({ high, low, volume }: Candle): boolean => volume > 0 || high > low;

/**
 * Whether a provider's own trades from one session to another include a step of half the factor or
 * more in the factor's direction. The compared sessions can be far apart: AOMC left Alpaca for 814
 * days and fell 90%, so its 1:25 split, which Yahoo's older rows lack, made Yahoo's move across the
 * gap look small. Yahoo's own rows jump 23x inside it.
 */
const hasOwnStep = (
  candles: readonly Candle[],
  from: number,
  to: number,
  factor: number,
): boolean => {
  const trades = candles
    .filter(
      (candle) =>
        candle.time >= from &&
        candle.time <= to &&
        candle.open > 0 &&
        candle.close > 0 &&
        isTradedSession(candle),
    )
    .sort((left, right) => left.time - right.time);
  return trades.some(
    (candle, index) =>
      index > 0 && isStepOfFactor(Math.log(candle.open / trades[index - 1].close), factor),
  );
};

/**
 * Walks both providers' daily rows back from today and stops trusting a provider at the first
 * changeover it does not cross clearly smoother than the other. Neither is trusted before a
 * changeover that is not clear, or where they share no traded session: SIP's word alone proves
 * nothing. The rows must reach today: a changeover after them cannot be seen.
 *
 * `isSpinOffProven` says that SIP's lower older prices do not rest on its word alone: the writer
 * asks about rows whose newer neighbours have moved already.
 */
export const findTrustedDailyBasis = (
  sipCandles: readonly Candle[],
  yahooCandles: readonly Candle[],
  isSpinOffProven = false,
): TrustedDailyBasis => {
  const yahooCloses = new Map(yahooCandles.map((candle) => [candle.time, candle.close]));
  const sessions: SharedSession[] = sipCandles
    .flatMap((candle) => {
      const { time, open, close } = candle;
      const yahooClose = yahooCloses.get(time) ?? 0;
      return isTradedSession(candle) && open > 0 && close > 0 && yahooClose > 0
        ? [{ time, open, close, yahooClose, offset: Math.log(close / yahooClose) }]
        : [];
    })
    .sort((left, right) => right.time - left.time);
  if (sessions.length === 0) return { sipFrom: NEVER, yahooFrom: NEVER };
  const trusted: TrustedDailyBasis = { sipFrom: 0, yahooFrom: 0 };
  // The current distance between the providers, and the oldest session seen on it so far. It
  // starts at the running session, which only Yahoo has, in today's prices: on the day of a split
  // its open shows which provider's older prices it continues. SIP's own last session shows nothing.
  // Alpaca restates a stock the evening before a split, that session included. Nor do several of
  // Yahoo's: it went on for years without SIP on IDWM, and always continues itself.
  const isLater = (candle: Candle): boolean =>
    candle.time > sessions[0].time && candle.open > 0 && isTradedSession(candle);
  const later = yahooCandles.filter(isLater);
  let basis = 0;
  let newer: Pick<Candle, 'time' | 'open'> | null =
    later.length === 1 && !sipCandles.some(isLater) ? later[0] : null;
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
    // Where the rows end, fewer sessions can clear SIP. They never refuse it.
    const isShortRun = run.length < CHANGEOVER_SESSIONS;
    if (isShortRun && session !== sessions[sessions.length - 1]) continue;
    const olderBasis = medianOffset(run);
    const factor = olderBasis - basis;
    // Without a newer session there is no move to compare, and neither provider is smoother.
    const sipMove = newer ? Math.log(newer.open / run[0].close) : 0;
    // The same market move on Yahoo's prices: its distance to SIP changes across the changeover.
    const yahooMove = sipMove + factor;
    const olderStart = sessions.indexOf(run[0]);
    // One or two sessions that begin both histories are a listing's, and the bad close is Yahoo's.
    const isListing = isShortRun && !sipCandles.some((candle) => candle.time < session.time);
    const isSipSpinOff =
      !isSpinOffProven &&
      !isListing &&
      isSpinOffFactor(factor) &&
      isOneFactorApart(sessions.slice(olderStart, olderStart + FACTOR_SESSIONS));
    const isSipSmoother =
      newer !== null &&
      !isSipSpinOff &&
      Math.abs(sipMove) * CLEAR_MOVE_RATIO <= Math.abs(yahooMove) &&
      !hasOwnStep(sipCandles, run[0].time, newer.time, -factor);
    const isYahooSmoother =
      newer !== null &&
      !isShortRun &&
      Math.abs(yahooMove) * CLEAR_MOVE_RATIO <= Math.abs(sipMove) &&
      !hasOwnStep(yahooCandles, run[0].time, newer.time, factor);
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

/**
 * Yahoo's days that SIP has none of, where Yahoo's price holds. A day both have bears them out: one from
 * `yahooFrom` on, or one where they are less than a split's factor apart. GPUS's days before 2023 need the
 * second: Yahoo rounds them to 9,000 dollars, and neither provider is proven there.
 *
 * Yahoo's splits since such a day are right, so the days after it hold as well. Those before it hold only
 * while Yahoo's own prices run on up to it: a step of a split's size can be a split it invents.
 */
export const selectYahooOnlyDays = <T extends Candle>(
  sipCandles: readonly Candle[],
  yahooCandles: readonly T[],
  yahooFrom: number,
): T[] => {
  const sipCloses = new Map(sipCandles.map(({ time, close }) => [time, close]));
  const isShared = ({ time }: Candle): boolean => sipCloses.has(time);
  const isBorneOut = ({ time, close }: Candle): boolean =>
    time >= yahooFrom || !isSplitFactor(Math.log(close / (sipCloses.get(time) ?? 0)));
  return yahooCandles.filter((day, index) => {
    if (isShared(day)) return false;
    const older = yahooCandles.slice(0, index).filter(isShared).at(-1);
    if (older && isBorneOut(older)) return true;
    const later = yahooCandles.slice(index);
    const newer = later.findIndex(isShared);
    return (
      newer > 0 &&
      isBorneOut(later[newer]) &&
      later
        .slice(0, newer)
        .every(({ close }, step) => !isSplitFactor(Math.log(later[step + 1].open / close)))
    );
  });
};

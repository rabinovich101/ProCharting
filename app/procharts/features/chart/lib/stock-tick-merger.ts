import { createTradeSequence, type StockTick } from '../../../lib/stock-ticks.ts';
import type { WatchlistQuote } from '../types/watchlist';
import type { LiveQuoteStore } from './live-quote-store';

/**
 * How long a trade outranks the poll. A poll answer can be over a minute old (a 15s server cache
 * that starts after a load of up to 8s, and a batch turn of up to 40s), so a stock that goes quiet
 * after a trade would otherwise step back to the price before it.
 */
export const STOCK_TICK_HOLD_MS = 80_000;
/**
 * A regular trade later than this after the snapshot's last one may belong to the next session,
 * which has another previous close. It then waits for the poll that brings the new close.
 */
export const STOCK_TICK_MAX_GAP_MS = 30 * 60_000;
/**
 * How long a figure lasts without a new answer that confirms it: the snapshot as the base for
 * trades, a suspect trade time, and the extended price.
 */
export const STOCK_SNAPSHOT_MAX_AGE_MS = 120_000;
/** How often expired figures are looked for while there are any. */
export const STOCK_TICK_SWEEP_MS = 5_000;
/** A quote dated further ahead than this of its own answer is misdated. */
const MAX_QUOTE_LEAD_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;
/** Yahoo's chart can trail its own socket by some seconds. */
const EXTENDED_CHART_LAG_MS = 10_000;

/** One polled row of `/api/stocks/snapshots`: the figures a tick does not carry. */
export interface StockSnapshot {
  symbol: string;
  quote: WatchlistQuote;
  previousClose: number;
  /** Epoch ms of the last regular trade, or null when the provider did not date it. */
  quoteTime: number | null;
  /** IANA name; tells trades of one day from those of another. */
  exchangeTimeZone: string | null;
  /**
   * Epoch ms the server asked the provider. Orders answers that overlap or come from a cache. Null
   * from an older server: the browser's clock cannot stand in for it, so such answers count in the
   * order they arrive.
   */
  asOf: number | null;
  /** Whether the poll asked for the extended-hours change; without it a missing one says nothing. */
  hasExtended: boolean;
  /**
   * Epoch ms of the row the extended price comes from: the start of a one-minute candle, or the
   * moment of the question for the quote row that ends Yahoo's pre- and post-market charts.
   */
  extendedTime: number | null;
  /** When the server asked for the extended print; it has a cache of its own. */
  extendedAsOf: number | null;
}

interface Trade {
  price: number;
  time: number;
  receivedAt: number;
}

interface PolledExtended {
  price: number;
  /** The provider's own figure, valid against `last`. */
  percent: number;
  last: number;
  /** The minute of `extendedTime`, or null when the answer did not date it. */
  minute: number | null;
}

interface SymbolState {
  /** The regular session's figures, from the poll with the newest regular trade. */
  regular: StockSnapshot;
  /** The newest dated trade among the figures shown so far; an undated answer leaves it alone. */
  knownQuoteTime: number | null;
  /**
   * When the held figures were the current ones: their trade time, or for undated figures the time
   * of an answer in the regular session. Outside it an answer says nothing about a new day.
   */
  figuresTime: number | null;
  /** When a new answer last agreed that `regular` holds the newest regular trade. */
  confirmedAt: number;
  /** The newest answer of any content, and when it came. */
  answeredAsOf: StockSnapshot['asOf'];
  answeredAt: number;
  /** The session, from the newest answer whatever its regular trade. */
  session: WatchlistQuote['session'];
  sessionAsOf: StockSnapshot['asOf'];
  polledExtended: PolledExtended | null;
  /**
   * Dates `polledExtended` apart from the session: the selected symbol's poll does not ask for
   * the extended change, and must not outdate the list's answer that has it.
   */
  extendedAsOf: StockSnapshot['asOf'];
  extendedConfirmedAt: number;
  /** The newest minute with a candle of its own; a print of an earlier one is not the newest. */
  newestCandleMinute: number;
  /** An extended trade up to this time is already in a polled price, or older than one. */
  extendedCoveredUntil: number;
  /**
   * Regular trades `regular` does not contain yet, oldest first: the newest one, and the earlier
   * ones that were higher or lower than every trade after them.
   */
  trades: Trade[];
  extendedTrade: (Trade & { session: StockTick['session'] }) | null;
  regularSequence: ReturnType<typeof createTradeSequence>;
  extendedSequence: ReturnType<typeof createTradeSequence>;
  newestRegularTime: number;
  /** The row shows a streamed quote until then. */
  liveUntil: number;
}

type QuotesListener = (quotes: ReadonlyMap<string, WatchlistQuote>) => void;

export interface StockTickMerger {
  /**
   * Call with every poll answer. Returns the quotes to show as polled: an older answer does not
   * undo a newer one.
   */
  applySnapshots: (snapshots: readonly StockSnapshot[]) => Map<string, WatchlistQuote>;
  applyTick: (tick: StockTick) => void;
  /** Hears the polled quotes that change because a figure in them ran out, without any answer. */
  onExpired: (listener: QuotesListener) => () => void;
  /** Lets go of every symbol that is not in `symbols`: nobody polls it any more. */
  retain: (symbols: Iterable<string>) => void;
  /** Ends the streamed quote of every symbol that is not in `symbols`: nobody streams it any more. */
  retainLive: (symbols: Iterable<string>) => void;
}

const isExtendedSession = (session: WatchlistQuote['session']) =>
  session === 'pre' || session === 'post';

const isLater = (asOf: StockSnapshot['asOf'], held: StockSnapshot['asOf']) =>
  asOf === null || held === null || asOf > held;

const dayFormats = new Map<string, Intl.DateTimeFormat>();
/** The calendar day at the exchange. An unknown zone counts as UTC. */
const readExchangeDay = (time: number, timeZone: string | null): string => {
  const zone = timeZone ?? 'UTC';
  let format = dayFormats.get(zone);
  if (!format) {
    try {
      format = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
    } catch {
      format = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' });
    }
    dayFormats.set(zone, format);
  }
  return format.format(time);
};

const isSnapshotContaining = ({ regular, session }: SymbolState, trade: Trade) =>
  regular.quoteTime !== null &&
  // Yahoo dates a quote to the second. After the close its official price replaces every trade of
  // that second; during the session a trade later in the second is still the newer price.
  trade.time <= regular.quoteTime + (session === 'regular' ? 0 : 999);

/**
 * Whether the extended print is a one-minute candle's. The quote row can be stamped on a full minute
 * too, but only at the moment of the question.
 */
const isCandleTime = (extendedTime: number, extendedAsOf: number | null) =>
  extendedTime % MINUTE_MS === 0 &&
  (extendedAsOf === null || extendedTime <= extendedAsOf - EXTENDED_CHART_LAG_MS);

/** The newest trade time a polled extended price is sure to contain. */
const readCoveredUntil = ({ extendedTime, extendedAsOf }: StockSnapshot): number => {
  if (extendedTime === null) return Number.NEGATIVE_INFINITY;
  const isCandle = isCandleTime(extendedTime, extendedAsOf);
  if (extendedAsOf === null) return isCandle ? extendedTime : extendedTime - EXTENDED_CHART_LAG_MS;
  // A candle holds the last price of its minute, as far as the chart had come when it was asked for.
  const lastMoment = extendedTime + (isCandle ? MINUTE_MS - 1 : 999);
  const asAnswered = Math.min(lastMoment, extendedAsOf - EXTENDED_CHART_LAG_MS);
  // A candle proves a trade in its minute. The quote row proves none: it carries the time it was
  // asked for, whenever the trade was.
  return isCandle ? Math.min(extendedAsOf, Math.max(extendedTime, asAnswered)) : asAnswered;
};

/** Prices are rebuilt from a percentage, so the same one can differ in its last digits. */
const isSamePrice = (left: number, right: number) =>
  Math.abs(left - right) <= Math.abs(right) * 1e-9;

const readExtendedPercent = (state: SymbolState, last: number): number | undefined => {
  const { extendedTrade, polledExtended, session } = state;
  if (!isExtendedSession(session) || last === 0) return undefined;
  const price = extendedTrade?.price ?? polledExtended?.price;
  if (price === undefined) return undefined;
  if (!extendedTrade && polledExtended?.last === last) return polledExtended.percent;
  return ((price - last) / last) * 100;
};

/** Drops the trades that neither are the newest nor can still be the high or low of the rest. */
const keepRangeTrades = (trades: readonly Trade[]): Trade[] => {
  let highest = Number.NEGATIVE_INFINITY;
  let lowest = Number.POSITIVE_INFINITY;
  return [...trades]
    .reverse()
    .filter(({ price }) => {
      const isExtreme = price > highest || price < lowest;
      highest = Math.max(highest, price);
      lowest = Math.min(lowest, price);
      return isExtreme;
    })
    .reverse();
};

/** The polled figures alone, with the extended change measured from the Last shown beside it. */
const readPolledQuote = (state: SymbolState): WatchlistQuote => ({
  ...state.regular.quote,
  session: state.session,
  extendedChangePercent: readExtendedPercent(
    { ...state, extendedTrade: null },
    state.regular.quote.last,
  ),
});

const readLiveQuote = (state: SymbolState): WatchlistQuote => {
  const { quote, previousClose } = state.regular;
  const trade = state.trades.at(-1);
  if (!trade) {
    return {
      ...readPolledQuote(state),
      extendedChangePercent: readExtendedPercent(state, quote.last),
    };
  }
  const last = trade.price;
  const prices = state.trades.map(({ price }) => price);
  return {
    ...quote,
    last,
    change: last - previousClose,
    changePercent: ((last - previousClose) / previousClose) * 100,
    // NaN marks a range the provider does not publish, and stays NaN here.
    high: Math.max(quote.high, ...prices),
    low: Math.min(quote.low, ...prices),
    session: state.session,
    extendedChangePercent: readExtendedPercent(state, last),
  };
};

/**
 * Puts stock ticks on top of the polled snapshots and publishes the result as a streamed quote.
 * A regular trade moves Last and its change from the official previous close; a pre- or
 * post-market one moves only the extended-hours change, measured from Last. The two are dated and
 * expire on their own.
 *
 * A tick counts only while the snapshot is in the same session, so a trade filed under the wrong
 * one, or an opening trade before the new previous close is known, waits for the next poll.
 */
export const createStockTickMerger = (
  store: Pick<LiveQuoteStore, 'push' | 'drop'>,
  now: () => number = Date.now,
): StockTickMerger => {
  const states = new Map<string, SymbolState>();
  /**
   * Symbols nobody polls now, for as long as a snapshot lasts: a list that is left and opened again
   * still knows a lagging answer, and an extended price its row still shows runs out on time.
   */
  const forgottenStates = new Map<string, { state: SymbolState; forgottenAt: number }>();
  const expiredListeners = new Set<QuotesListener>();
  let sweepTimer: ReturnType<typeof setTimeout> | undefined;

  const isAnswered = (state: SymbolState) => now() - state.answeredAt <= STOCK_SNAPSHOT_MAX_AGE_MS;

  const endLive = (state: SymbolState) => {
    state.liveUntil = 0;
    state.trades = [];
    state.extendedTrade = null;
  };

  const expireTrades = (state: SymbolState) => {
    const oldest = now() - STOCK_TICK_HOLD_MS;
    const lastTrade = state.trades.at(-1);
    if (lastTrade && lastTrade.receivedAt < oldest) state.trades = [];
    if (state.extendedTrade && state.extendedTrade.receivedAt < oldest) state.extendedTrade = null;
  };

  /** Returns whether the polled extended price ran out just now. */
  const expirePolledExtended = (state: SymbolState): boolean => {
    if (
      state.polledExtended === null ||
      now() - state.extendedConfirmedAt <= STOCK_SNAPSHOT_MAX_AGE_MS
    ) {
      return false;
    }
    state.polledExtended = null;
    return true;
  };

  /** Shows the state as a streamed quote, or hands the row back to the poll when it is over. */
  const publish = (symbol: string, state: SymbolState) => {
    expireTrades(state);
    if (state.liveUntil === 0) return;
    if (now() > state.liveUntil || !isAnswered(state)) {
      endLive(state);
      store.drop([symbol]);
      return;
    }
    store.push(symbol, readLiveQuote(state));
  };

  // Runs on its own clock: a figure must not stay because no poll or trade comes any more.
  const sweep = () => {
    sweepTimer = undefined;
    const expired = new Map<string, WatchlistQuote>();
    let isNeeded = false;
    for (const [symbol, state] of states) {
      const hasExtendedExpired = expirePolledExtended(state);
      if (hasExtendedExpired) expired.set(symbol, readPolledQuote(state));
      if (state.liveUntil > 0) {
        const { trades, extendedTrade } = state;
        expireTrades(state);
        const hasTradeExpired = trades !== state.trades || extendedTrade !== state.extendedTrade;
        if (
          hasExtendedExpired ||
          hasTradeExpired ||
          now() > state.liveUntil ||
          !isAnswered(state)
        ) {
          publish(symbol, state);
        }
      }
      isNeeded ||= state.liveUntil > 0 || state.polledExtended !== null;
    }
    for (const [symbol, { state, forgottenAt }] of forgottenStates) {
      if (expirePolledExtended(state)) expired.set(symbol, readPolledQuote(state));
      if (now() - forgottenAt > STOCK_SNAPSHOT_MAX_AGE_MS) forgottenStates.delete(symbol);
    }
    if (isNeeded || forgottenStates.size > 0) scheduleSweep();
    if (expired.size > 0) for (const listener of expiredListeners) listener(expired);
  };
  const scheduleSweep = () => {
    sweepTimer ??= setTimeout(sweep, STOCK_TICK_SWEEP_MS);
  };

  // Without `asOf` the day is not known: the browser's clock can be on another one.
  const readFiguresTime = ({ quoteTime, asOf, quote }: StockSnapshot): number | null =>
    quoteTime ?? (quote.session === 'regular' ? asOf : null);

  const createState = (snapshot: StockSnapshot): SymbolState => ({
    regular: snapshot,
    knownQuoteTime: snapshot.quoteTime,
    figuresTime: readFiguresTime(snapshot),
    confirmedAt: now(),
    answeredAsOf: snapshot.asOf,
    answeredAt: now(),
    session: snapshot.quote.session,
    sessionAsOf: Number.NEGATIVE_INFINITY,
    polledExtended: null,
    extendedAsOf: Number.NEGATIVE_INFINITY,
    extendedConfirmedAt: 0,
    newestCandleMinute: Number.NEGATIVE_INFINITY,
    extendedCoveredUntil: Number.NEGATIVE_INFINITY,
    trades: [],
    extendedTrade: null,
    regularSequence: createTradeSequence(),
    extendedSequence: createTradeSequence(),
    newestRegularTime: 0,
    liveUntil: 0,
  });

  /**
   * Whether an answer's regular figures take the place of the held ones.
   *
   * The trade time decides. It is missing or wrong at times, and a provider can lag by a whole
   * session while it answers promptly, which must never bring back that session's price and
   * previous close. So what contradicts the held figures waits until nothing has confirmed them for
   * STOCK_SNAPSHOT_MAX_AGE_MS, and a trade of an earlier day than theirs is refused even then. An
   * equal previous close proves nothing: after a flat day two sessions have the same one.
   */
  const canReplaceRegular = (state: SymbolState, snapshot: StockSnapshot): boolean => {
    const { regular: held, knownQuoteTime: knownTime, figuresTime } = state;
    const { asOf, quoteTime } = snapshot;
    const isNewAnswer = isLater(asOf, held.asOf);
    const isHeldDated = held.quoteTime !== null;
    if (isHeldDated && quoteTime !== null && quoteTime > held.quoteTime!) return true;
    if (!isNewAnswer) return false;
    // Nothing was ever dated: the newest answer is all there is.
    if (knownTime === null || figuresTime === null) return true;

    const readDay = (time: number) => readExchangeDay(time, held.exchangeTimeZone);
    const isSamePreviousClose = snapshot.previousClose === held.previousClose;
    const isUnconfirmed = now() - state.confirmedAt > STOCK_SNAPSHOT_MAX_AGE_MS;

    if (quoteTime === null) {
      // On the day of the last dated trade its previous close still tells another session's figures.
      const isPlausible = isSamePreviousClose || readDay(asOf ?? now()) !== readDay(knownTime);
      return isHeldDated ? isPlausible && isUnconfirmed : isPlausible || isUnconfirmed;
    }
    // The held trade is still to come: its time is wrong, whatever the rest says.
    if (asOf !== null && knownTime > asOf + MAX_QUOTE_LEAD_MS) return true;
    if (readDay(quoteTime) < readDay(figuresTime)) return false;
    if (quoteTime === knownTime && (isHeldDated || snapshot.quote.last === held.quote.last)) {
      return true;
    }
    // Only undated figures are held from here on, or a later trade than the answer's.
    if (quoteTime > knownTime) return true;
    if (!isUnconfirmed) return false;
    return (
      quoteTime === knownTime ||
      // An earlier trade of the same day: the held time was wrong, unless a streamed trade proves it.
      (isSamePreviousClose && state.newestRegularTime < knownTime)
    );
  };

  const applyRegularFigures = (state: SymbolState, snapshot: StockSnapshot) => {
    // A cache repeating one old answer confirms nothing.
    if (isLater(snapshot.asOf, state.answeredAsOf)) {
      state.answeredAsOf = snapshot.asOf;
      state.answeredAt = now();
    }
    if (!canReplaceRegular(state, snapshot)) return;
    if (isLater(snapshot.asOf, state.regular.asOf)) state.confirmedAt = now();
    state.regular = snapshot;
    state.knownQuoteTime = snapshot.quoteTime ?? state.knownQuoteTime;
    state.figuresTime = readFiguresTime(snapshot) ?? state.figuresTime;
  };

  const applySession = (state: SymbolState, { asOf, quote }: StockSnapshot) => {
    if (!isLater(asOf, state.sessionAsOf) && asOf !== state.sessionAsOf) return;
    state.sessionAsOf = asOf;
    if (quote.session === state.session) return;
    state.session = quote.session;
    state.extendedTrade = null;
    state.polledExtended = null;
  };

  const applyExtended = (state: SymbolState, snapshot: StockSnapshot) => {
    const { hasExtended, extendedTime, extendedAsOf } = snapshot;
    const { last, session, extendedChangePercent: percent } = snapshot.quote;
    if (!hasExtended || session !== state.session) return;
    const isNewAnswer = isLater(extendedAsOf, state.extendedAsOf);
    if (!isNewAnswer && extendedAsOf !== state.extendedAsOf) return;
    let print: PolledExtended | null = null;
    if (percent !== undefined) {
      const minute = extendedTime === null ? null : Math.floor(extendedTime / MINUTE_MS);
      print = { price: last * (1 + percent / 100), percent, last, minute };
      const held = state.polledExtended;
      const newestMinute = Math.max(state.newestCandleMinute, held?.minute ?? 0);
      // A lagging provider: the held print stays, and runs out if nothing confirms it. The same
      // price under an earlier time confirms it, as when a chart comes without its quote row.
      const isConfirmed = held !== null && isSamePrice(print.price, held.price);
      if (minute !== null && minute < newestMinute && !isConfirmed) return;
      if (extendedTime !== null && minute !== null) {
        if (isCandleTime(extendedTime, extendedAsOf)) {
          state.newestCandleMinute = Math.max(state.newestCandleMinute, minute);
        }
        state.extendedCoveredUntil = Math.max(
          state.extendedCoveredUntil,
          readCoveredUntil(snapshot),
        );
      }
    }
    if (isNewAnswer) state.extendedConfirmedAt = now();
    state.extendedAsOf = extendedAsOf;
    state.polledExtended = print;
  };

  /** Whether an extended trade is newer than every polled figure that could contain it. */
  const isExtendedNews = (state: SymbolState, time: number) =>
    time > state.extendedCoveredUntil &&
    // A trade this much older than the newest answer is a late report, not the current price.
    time > (state.answeredAsOf ?? Number.NEGATIVE_INFINITY) - STOCK_TICK_HOLD_MS;

  return {
    applySnapshots: (polled) => {
      const quotes = new Map<string, WatchlistQuote>();
      for (const received of polled) {
        const { symbol, quoteTime, asOf, previousClose } = received;
        // An older server does not say when it asked, and the browser's clock can be hours off.
        const latestTime = asOf === null ? now() + DAY_MS : asOf + MAX_QUOTE_LEAD_MS;
        const isDated = quoteTime !== null && quoteTime <= latestTime && previousClose > 0;
        const snapshot = isDated ? received : { ...received, quoteTime: null };
        let state = states.get(symbol) ?? forgottenStates.get(symbol)?.state;
        if (state) {
          applyRegularFigures(state, snapshot);
        } else {
          state = createState(snapshot);
        }
        states.set(symbol, state);
        forgottenStates.delete(symbol);
        applySession(state, snapshot);
        applyExtended(state, snapshot);
        expirePolledExtended(state);
        const { extendedTrade } = state;
        if (extendedTrade && !isExtendedNews(state, extendedTrade.time)) state.extendedTrade = null;
        state.trades = state.trades.filter((trade) => !isSnapshotContaining(state, trade));
        quotes.set(symbol, readPolledQuote(state));
        publish(symbol, state);
        if (state.polledExtended !== null) scheduleSweep();
      }
      return quotes;
    },
    applyTick: ({ symbol, price, time, session }) => {
      const state = states.get(symbol);
      if (!state || state.regular.quoteTime === null || state.session !== session) return;
      if (!isAnswered(state)) return;

      const trade = { price, time, receivedAt: now() };
      if (session === 'regular') {
        const sinceSnapshot = time - state.regular.quoteTime;
        if (sinceSnapshot < 0 || sinceSnapshot > STOCK_TICK_MAX_GAP_MS) return;
        if (!state.regularSequence.accept(trade)) return;
        state.newestRegularTime = time;
        state.trades = keepRangeTrades([...state.trades, trade]);
      } else {
        // The gap leaves room for a close that is dated minutes after the first post-market trades.
        if (time < state.regular.quoteTime - STOCK_TICK_MAX_GAP_MS) return;
        if (!isExtendedNews(state, time) || !state.extendedSequence.accept(trade)) return;
        state.extendedTrade = { ...trade, session };
      }
      state.liveUntil = trade.receivedAt + STOCK_TICK_HOLD_MS;
      publish(symbol, state);
      scheduleSweep();
    },
    onExpired: (listener) => {
      expiredListeners.add(listener);
      return () => expiredListeners.delete(listener);
    },
    retain: (symbols) => {
      const kept = new Set(symbols);
      for (const symbol of kept) {
        const remembered = forgottenStates.get(symbol);
        if (!remembered) continue;
        states.set(symbol, remembered.state);
        forgottenStates.delete(symbol);
      }
      const forgotten = Array.from(states.keys()).filter((symbol) => !kept.has(symbol));
      for (const symbol of forgotten) {
        const state = states.get(symbol);
        states.delete(symbol);
        if (!state) continue;
        endLive(state);
        // Back on the list, the trade the provider repeats is what puts its price back.
        state.regularSequence = createTradeSequence();
        state.extendedSequence = createTradeSequence();
        forgottenStates.set(symbol, { state, forgottenAt: now() });
        scheduleSweep();
      }
      store.drop(forgotten);
    },
    retainLive: (symbols) => {
      const kept = new Set(symbols);
      const ended: string[] = [];
      for (const [symbol, state] of states) {
        if (kept.has(symbol) || state.liveUntil === 0) continue;
        endLive(state);
        ended.push(symbol);
      }
      store.drop(ended);
    },
  };
};

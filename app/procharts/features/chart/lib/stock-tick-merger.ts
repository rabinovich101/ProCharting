import type { StockTick } from '../../../lib/stock-ticks.ts';
import type { WatchlistQuote } from '../types/watchlist';
import type { LiveQuoteStore } from './live-quote-store';

/**
 * How long a trade outranks the poll. A poll answer can be over a minute old (a 15s server cache
 * that starts after a load of up to 8s, and a batch turn of up to 40s), so a stock that goes quiet
 * after a trade would otherwise step back to the price before it.
 */
export const STOCK_TICK_HOLD_MS = 80_000;
/**
 * A longer gap than this between two regular trades may be a session break, after which the
 * previous close is another one. The price then waits for the poll that brings the new close.
 */
export const STOCK_TICK_MAX_GAP_MS = 30 * 60_000;
/**
 * Polled figures no new answer has confirmed for this long are given up: the previous close under
 * the trades, and the extended price, which a plain poll does not renew.
 */
export const STOCK_SNAPSHOT_MAX_AGE_MS = 120_000;
/** How often expired trades are looked for while any row is live. */
export const STOCK_TICK_SWEEP_MS = 5_000;
/** A poll dated further ahead than this of its own answer is misdated. */
const MAX_QUOTE_LEAD_MS = 60_000;

/** One polled row of `/api/stocks/snapshots`: the figures a tick does not carry. */
export interface StockSnapshot {
  symbol: string;
  quote: WatchlistQuote;
  previousClose: number;
  /** Epoch ms of the last regular trade, or null when the provider did not date it. */
  quoteTime: number | null;
  /**
   * Epoch ms the server asked the provider. Orders answers that overlap or come from a cache. Null
   * from an older server: the browser's clock cannot stand in for it, so such answers count in the
   * order they arrive.
   */
  asOf: number | null;
  /** Whether the poll asked for the extended-hours change; without it a missing one says nothing. */
  hasExtended: boolean;
}

interface Trade {
  price: number;
  time: number;
  receivedAt: number;
}

interface SymbolState {
  /** The regular session's figures, from the poll with the newest regular trade. */
  regular: StockSnapshot;
  /** When a new poll last confirmed `regular`. */
  vouchedAt: number;
  /** The session and extended price, from the newest poll whatever its regular trade. */
  session: WatchlistQuote['session'];
  sessionAsOf: StockSnapshot['asOf'];
  /** `percent` is the provider's own, valid against `last`. */
  polledExtended: { price: number; percent: number; last: number } | null;
  /**
   * Dates `polledExtended` apart from the session: the selected symbol's poll does not ask for
   * the extended change, and must not outdate the list's answer that has it.
   */
  extendedAsOf: StockSnapshot['asOf'];
  extendedVouchedAt: number;
  /**
   * Regular trades `regular` does not contain yet, oldest first: the newest one, and the earlier
   * ones that were higher or lower than every trade after them.
   */
  trades: Trade[];
  extendedTrade: (Trade & { session: StockTick['session'] }) | null;
  newestRegularTime: number;
  newestExtendedTime: number;
  /** The row shows a streamed quote until then. */
  liveUntil: number;
}

export interface StockTickMerger {
  /**
   * Call with every poll answer. Returns the quotes to show as polled: an older answer does not
   * undo a newer one.
   */
  applySnapshots: (snapshots: readonly StockSnapshot[]) => Map<string, WatchlistQuote>;
  applyTick: (tick: StockTick) => void;
  /** Forgets every symbol that is not in `symbols`. */
  retain: (symbols: Iterable<string>) => void;
}

const isExtendedSession = (session: WatchlistQuote['session']) =>
  session === 'pre' || session === 'post';

const isLater = (asOf: StockSnapshot['asOf'], held: StockSnapshot['asOf']) =>
  asOf === null || held === null || asOf > held;

const isSnapshotContaining = ({ regular, session }: SymbolState, trade: Trade) =>
  regular.quoteTime !== null &&
  // Yahoo dates a quote to the second. After the close its official price replaces every trade of
  // that second; during the session a trade later in the second is still the newer price.
  trade.time <= regular.quoteTime + (session === 'regular' ? 0 : 999);

const readExtendedPercent = (state: SymbolState, last: number): number | undefined => {
  const { extendedTrade, polledExtended, session } = state;
  if (!isExtendedSession(session) || last === 0) return undefined;
  const price = extendedTrade?.session === session ? extendedTrade.price : polledExtended?.price;
  if (price === undefined) return undefined;
  if (extendedTrade?.session !== session && polledExtended?.last === last) {
    return polledExtended.percent;
  }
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
  let sweepTimer: ReturnType<typeof setTimeout> | undefined;

  const isVouched = (state: SymbolState) => now() - state.vouchedAt <= STOCK_SNAPSHOT_MAX_AGE_MS;

  const expireTrades = (state: SymbolState) => {
    const oldest = now() - STOCK_TICK_HOLD_MS;
    const lastTrade = state.trades.at(-1);
    if (lastTrade && lastTrade.receivedAt < oldest) state.trades = [];
    if (state.extendedTrade && state.extendedTrade.receivedAt < oldest) state.extendedTrade = null;
  };

  /** Shows the state as a streamed quote, or hands the row back to the poll when it is over. */
  const publish = (symbol: string, state: SymbolState) => {
    expireTrades(state);
    if (state.liveUntil === 0) return;
    if (now() > state.liveUntil || !isVouched(state)) {
      state.liveUntil = 0;
      state.trades = [];
      state.extendedTrade = null;
      store.drop([symbol]);
      return;
    }
    store.push(symbol, readLiveQuote(state));
  };

  // Runs on its own clock: a row must not stay live because no poll or trade comes any more.
  const sweep = () => {
    sweepTimer = undefined;
    let isLive = false;
    for (const [symbol, state] of states) {
      if (state.liveUntil === 0) continue;
      const { trades, extendedTrade } = state;
      expireTrades(state);
      const hasExpired = trades !== state.trades || extendedTrade !== state.extendedTrade;
      if (hasExpired || now() > state.liveUntil || !isVouched(state)) publish(symbol, state);
      isLive ||= state.liveUntil > 0;
    }
    if (isLive) scheduleSweep();
  };
  const scheduleSweep = () => {
    sweepTimer ??= setTimeout(sweep, STOCK_TICK_SWEEP_MS);
  };

  const createState = (snapshot: StockSnapshot): SymbolState => ({
    regular: snapshot,
    vouchedAt: now(),
    session: snapshot.quote.session,
    sessionAsOf: Number.NEGATIVE_INFINITY,
    polledExtended: null,
    extendedAsOf: Number.NEGATIVE_INFINITY,
    extendedVouchedAt: 0,
    trades: [],
    extendedTrade: null,
    newestRegularTime: 0,
    newestExtendedTime: 0,
    liveUntil: 0,
  });

  const applyRegularFigures = (state: SymbolState, snapshot: StockSnapshot) => {
    const held = state.regular;
    const isNewAnswer = isLater(snapshot.asOf, held.asOf);
    if (isVouched(state)) {
      // Two caches and a lagging provider can answer with yesterday's close after today's open.
      if (held.quoteTime !== null && (snapshot.quoteTime ?? 0) < held.quoteTime) return;
      // Without two dates to compare, only the time of the answer orders them.
      const isSameTrade = held.quoteTime === null || snapshot.quoteTime === held.quoteTime;
      if (isSameTrade && !isNewAnswer) return;
    } else if (!isNewAnswer) {
      return;
    }
    state.regular = snapshot;
    // A cache repeating one old answer confirms nothing.
    if (isNewAnswer) state.vouchedAt = now();
  };

  const applySession = (state: SymbolState, { asOf, hasExtended, quote }: StockSnapshot) => {
    const { last, session, extendedChangePercent: percent } = quote;
    if (isLater(asOf, state.sessionAsOf) || asOf === state.sessionAsOf) {
      state.sessionAsOf = asOf;
      if (session !== state.session) {
        state.session = session;
        state.extendedTrade = null;
        state.polledExtended = null;
      }
    }
    const isNewExtended = isLater(asOf, state.extendedAsOf);
    if (hasExtended && session === state.session && (isNewExtended || asOf === state.extendedAsOf)) {
      if (isNewExtended) state.extendedVouchedAt = now();
      state.extendedAsOf = asOf;
      state.polledExtended =
        percent === undefined ? null : { price: last * (1 + percent / 100), percent, last };
    }
    if (now() - state.extendedVouchedAt > STOCK_SNAPSHOT_MAX_AGE_MS) state.polledExtended = null;
  };

  return {
    applySnapshots: (polled) => {
      const quotes = new Map<string, WatchlistQuote>();
      for (const received of polled) {
        const { symbol, quoteTime, asOf, previousClose } = received;
        const isDated =
          quoteTime !== null &&
          (asOf === null || quoteTime <= asOf + MAX_QUOTE_LEAD_MS) &&
          previousClose > 0;
        const snapshot = isDated ? received : { ...received, quoteTime: null };
        let state = states.get(symbol);
        if (state) {
          applyRegularFigures(state, snapshot);
        } else {
          state = createState(snapshot);
          states.set(symbol, state);
        }
        applySession(state, snapshot);
        state.trades = state.trades.filter((trade) => !isSnapshotContaining(state, trade));
        quotes.set(symbol, readPolledQuote(state));
        publish(symbol, state);
      }
      return quotes;
    },
    applyTick: ({ symbol, price, time, session }) => {
      const state = states.get(symbol);
      if (!state || state.regular.quoteTime === null || state.session !== session) return;
      if (!isVouched(state)) return;

      const trade = { price, time, receivedAt: now() };
      if (session === 'regular') {
        const lastTradeTime = Math.max(state.newestRegularTime, state.regular.quoteTime);
        if (time < lastTradeTime || time - lastTradeTime > STOCK_TICK_MAX_GAP_MS) return;
        state.newestRegularTime = time;
        state.trades = keepRangeTrades([...state.trades, trade]);
      } else {
        // The gap leaves room for a close that is dated minutes after the first post-market trades.
        if (time < state.newestExtendedTime) return;
        if (time < state.regular.quoteTime - STOCK_TICK_MAX_GAP_MS) return;
        state.newestExtendedTime = time;
        state.extendedTrade = { ...trade, session };
      }
      state.liveUntil = trade.receivedAt + STOCK_TICK_HOLD_MS;
      publish(symbol, state);
      scheduleSweep();
    },
    retain: (symbols) => {
      const kept = new Set(symbols);
      const forgotten = Array.from(states.keys()).filter((symbol) => !kept.has(symbol));
      for (const symbol of forgotten) states.delete(symbol);
      store.drop(forgotten);
    },
  };
};

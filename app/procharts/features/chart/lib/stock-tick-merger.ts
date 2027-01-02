import type { StockTick } from '../../../lib/stock-ticks.ts';
import type { WatchlistQuote } from '../types/watchlist';
import type { LiveQuoteStore } from './live-quote-store';

/**
 * How long a tick outranks the poll. A poll answer can be 35s old (two 15s server caches and a 5s
 * poll), so a stock that goes quiet after a trade would otherwise step back to the price before it.
 */
export const STOCK_TICK_HOLD_MS = 45_000;
/**
 * A longer gap than this between two regular trades may be a session break, after which the
 * previous close is another one. The price then waits for the poll that brings the new close.
 */
export const STOCK_TICK_MAX_GAP_MS = 30 * 60_000;

/** One polled row of `/api/stocks/snapshots`: the figures a tick does not carry. */
export interface StockSnapshot {
  symbol: string;
  quote: WatchlistQuote;
  previousClose: number;
  /** Epoch ms of the last regular trade, or null when the provider did not date it. */
  quoteTime: number | null;
}

interface ReceivedTrade {
  time: number;
  receivedAt: number;
}

export interface StockTickMerger {
  /** Call with every poll answer, before the polled quotes are shown. */
  applySnapshots: (snapshots: readonly StockSnapshot[]) => void;
  applyTick: (tick: StockTick) => void;
}

/**
 * Puts stock ticks on top of the polled snapshot and publishes the result as a streamed quote.
 * A regular trade moves Last and its change from the official previous close; a pre- or
 * post-market one moves only the extended-hours change, measured from Last.
 *
 * A tick counts only while the snapshot is in the same session, so a trade filed under the wrong
 * one, or an opening trade before the new previous close is known, waits for the next poll.
 */
export const createStockTickMerger = (
  store: Pick<LiveQuoteStore, 'push' | 'drop'>,
  now: () => number = Date.now,
): StockTickMerger => {
  const snapshots = new Map<string, StockSnapshot>();
  const regularTrades = new Map<string, ReceivedTrade & { price: number }>();
  const newestTrades = new Map<string, ReceivedTrade>();

  const withLast = ({ quote, previousClose }: StockSnapshot, last: number): WatchlistQuote => ({
    ...quote,
    last,
    change: last - previousClose,
    changePercent: ((last - previousClose) / previousClose) * 100,
    // NaN marks a range the provider does not publish, and stays NaN here.
    high: Math.max(quote.high, last),
    low: Math.min(quote.low, last),
  });

  return {
    applySnapshots: (polled) => {
      const expired: string[] = [];
      for (const snapshot of polled) {
        const { symbol, quote, quoteTime } = snapshot;
        snapshots.set(symbol, snapshot);
        const newest = newestTrades.get(symbol);
        if (!newest) continue;
        if (now() - newest.receivedAt > STOCK_TICK_HOLD_MS) {
          newestTrades.delete(symbol);
          expired.push(symbol);
        } else if (quoteTime !== null && quoteTime > newest.time) {
          // Published as the live quote, or the chart's older bar would cover it.
          newestTrades.set(symbol, { ...newest, time: quoteTime });
          store.push(symbol, quote);
        }
      }
      store.drop(expired);
    },
    applyTick: ({ symbol, price, time, session }) => {
      const snapshot = snapshots.get(symbol);
      if (!snapshot || snapshot.quoteTime === null || snapshot.quote.session !== session) return;

      const held = regularTrades.get(symbol);
      const regular =
        held && held.time > snapshot.quoteTime && now() - held.receivedAt <= STOCK_TICK_HOLD_MS
          ? held
          : null;
      const lastTradeTime = regular?.time ?? snapshot.quoteTime;
      if (time < lastTradeTime) return;

      const trade = { price, time, receivedAt: now() };
      if (session === 'regular') {
        if (time - lastTradeTime > STOCK_TICK_MAX_GAP_MS) return;
        regularTrades.set(symbol, trade);
        newestTrades.set(symbol, trade);
        store.push(symbol, withLast(snapshot, price));
        return;
      }

      const quote = regular ? withLast(snapshot, regular.price) : snapshot.quote;
      newestTrades.set(symbol, trade);
      store.push(symbol, {
        ...quote,
        extendedChangePercent: ((price - quote.last) / quote.last) * 100,
      });
    },
  };
};

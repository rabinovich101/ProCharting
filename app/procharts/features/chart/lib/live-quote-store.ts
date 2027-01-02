import type { WatchlistQuote } from '../types/watchlist';

/** Bybit pushes a ticker up to ten times a second; the list repaints at most four. */
export const LIVE_QUOTE_FLUSH_MS = 250;

/**
 * How long a streamed quote outranks the REST poll. The poll's answer can be 8s old (a 4s cache
 * in the app behind a 4s one in Redis), so a younger streamed quote is the newer of the two. An
 * older one belongs to a quiet symbol, where both agree, or to a dead socket.
 */
export const LIVE_QUOTE_HOLD_MS = 10_000;

export interface LiveQuoteStore {
  subscribe: (listener: () => void) => () => void;
  get: (symbol: string) => WatchlistQuote | undefined;
  /** Changes identity with every published batch. */
  getAll: () => ReadonlyMap<string, WatchlistQuote>;
  push: (symbol: string, quote: WatchlistQuote) => void;
  /** Call when a poll answered for `symbols`: streamed quotes past the hold give way to it. */
  yieldToPoll: (symbols: Iterable<string>) => void;
  /** Forgets the streamed quotes of `symbols`, so their polled ones show. */
  drop: (symbols: Iterable<string>) => void;
  /** Drops every symbol that is not in `symbols`: nothing would expire its last quote. */
  retain: (symbols: Iterable<string>) => void;
}

/**
 * Streamed quotes, held outside React state: a tick re-renders the rows that read it, not the
 * whole chart workspace.
 */
export const createLiveQuoteStore = (now: () => number = Date.now): LiveQuoteStore => {
  let published: ReadonlyMap<string, WatchlistQuote> = new Map();
  const receivedAt = new Map<string, number>();
  const pending = new Map<string, WatchlistQuote>();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const publish = (next: ReadonlyMap<string, WatchlistQuote>) => {
    published = next;
    for (const listener of listeners) listener();
  };

  const flush = () => {
    timer = undefined;
    const next = new Map(published);
    for (const [symbol, quote] of pending) next.set(symbol, quote);
    pending.clear();
    publish(next);
  };

  const drop = (symbols: Iterable<string>) => {
    const next = new Map(published);
    for (const symbol of symbols) {
      pending.delete(symbol);
      receivedAt.delete(symbol);
      next.delete(symbol);
    }
    if (next.size !== published.size) publish(next);
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: (symbol) => published.get(symbol),
    getAll: () => published,
    push: (symbol, quote) => {
      pending.set(symbol, quote);
      receivedAt.set(symbol, now());
      timer ??= setTimeout(flush, LIVE_QUOTE_FLUSH_MS);
    },
    yieldToPoll: (symbols) =>
      drop(
        Array.from(symbols).filter(
          (symbol) => now() - (receivedAt.get(symbol) ?? 0) > LIVE_QUOTE_HOLD_MS,
        ),
      ),
    drop,
    retain: (symbols) => {
      const kept = new Set(symbols);
      drop(Array.from(receivedAt.keys()).filter((symbol) => !kept.has(symbol)));
    },
  };
};

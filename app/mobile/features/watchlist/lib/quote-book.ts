import {
  LIVE_QUOTE_FLUSH_MS,
  LIVE_QUOTE_HOLD_MS,
} from '../../../../procharts/features/chart/lib/live-quote-store.ts';
import type { WatchlistQuote } from '../../../../procharts/features/chart/types/watchlist';
import { getQuoteRequest } from '../api/watchlist-api.ts';
import type { WatchlistAsset } from '../types/watchlist';

export interface QuoteBook {
  subscribe: (listener: () => void) => () => void;
  /** The collection. Its identity changes with a poll or a row's status, not with a tick. */
  getAssets: () => readonly WatchlistAsset[];
  /** The collection as last ranked: after a poll or `rank()`, not with a tick or a status. */
  getRanked: () => readonly WatchlistAsset[];
  /** Ranks by the newest quotes, and shows them; call it when the user picks a sort. */
  rank: () => void;
  /** One row with its newest quote. */
  getAsset: (symbol: string) => WatchlistAsset | undefined;
  /** Every row with its newest quote: what a poll starts from and keeps when it fails. */
  getLatest: () => readonly WatchlistAsset[];
  /** Binance spot pairs the collection quotes, without duplicates. */
  tickers: readonly string[];
  /** Takes a streamed quote; rows repaint at most every `LIVE_QUOTE_FLUSH_MS`. */
  pushTick: (ticker: string, quote: WatchlistQuote) => void;
  /** Takes a poll's answer; a row streamed within `LIVE_QUOTE_HOLD_MS` keeps its newer quote. */
  applyPoll: (updated: readonly WatchlistAsset[]) => void;
  /** Marks every quoted row stale and drops ticks not shown yet. */
  markStale: () => void;
}

/**
 * The quotes of one collection, held outside React state: a tick re-renders the rows that read
 * it, not the whole list.
 */
export function createQuoteBook(
  source: readonly WatchlistAsset[],
  now: () => number = Date.now,
): QuoteBook {
  const latest = new Map(source.map((asset) => [asset.symbol, asset]));
  const symbolsByTicker = new Map<string, string[]>();
  for (const asset of source) {
    const request = getQuoteRequest(asset);
    if (request?.venue !== 'binance') continue;
    const symbols = symbolsByTicker.get(request.symbol) ?? [];
    symbols.push(asset.symbol);
    symbolsByTicker.set(request.symbol, symbols);
  }
  const streamedAt = new Map<string, number>();
  const pending = new Map<string, WatchlistAsset>();
  const listeners = new Set<() => void>();
  let assets = source;
  let ranked = source;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const getLatest = (): readonly WatchlistAsset[] =>
    source.map((asset) => latest.get(asset.symbol) ?? asset);

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  /** Moves the waiting ticks into the rows. */
  const showPending = (): void => {
    clearTimeout(timer);
    timer = undefined;
    let statusChanged = false;
    for (const [symbol, asset] of pending) {
      statusChanged ||= latest.get(symbol)?.quoteStatus !== asset.quoteStatus;
      latest.set(symbol, asset);
    }
    pending.clear();
    if (statusChanged) assets = getLatest();
  };

  const flush = (): void => {
    showPending();
    notify();
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    getAssets: () => assets,
    getRanked: () => ranked,
    rank: (): void => {
      showPending();
      ranked = getLatest();
      notify();
    },
    getAsset: (symbol) => latest.get(symbol),
    getLatest,
    tickers: [...symbolsByTicker.keys()],
    pushTick: (ticker, quote): void => {
      const receivedAt = now();
      for (const symbol of symbolsByTicker.get(ticker) ?? []) {
        const asset = latest.get(symbol);
        if (!asset) continue;
        streamedAt.set(symbol, receivedAt);
        pending.set(symbol, {
          ...asset,
          price: quote.last,
          change: quote.change,
          changePercent: quote.changePercent,
          quoteStatus: 'ready',
          receivedAt,
          quoteTime: undefined,
          source: 'Binance',
        });
        timer ??= setTimeout(flush, LIVE_QUOTE_FLUSH_MS);
      }
    },
    applyPoll: (updated): void => {
      // First, or a row the hold keeps would be ranked by the quote before its waiting tick.
      showPending();
      for (const asset of updated) {
        const current = latest.get(asset.symbol);
        const answered = asset.quoteStatus === 'ready';
        // One slow venue holds back the other's answer, so the hold counts from its receipt.
        const answeredAt = answered ? (asset.receivedAt ?? now()) : now();
        if (answeredAt - (streamedAt.get(asset.symbol) ?? 0) <= LIVE_QUOTE_HOLD_MS) continue;
        // A failed read echoes the price it started from, if any; ticks may have come since.
        latest.set(
          asset.symbol,
          !answered && current && current.price !== null
            ? { ...current, quoteStatus: 'stale' }
            : asset,
        );
      }
      assets = getLatest();
      ranked = assets;
      notify();
    },
    markStale: (): void => {
      clearTimeout(timer);
      timer = undefined;
      pending.clear();
      streamedAt.clear();
      for (const [symbol, asset] of latest) {
        if (asset.quoteStatus === 'ready') latest.set(symbol, { ...asset, quoteStatus: 'stale' });
      }
      assets = getLatest();
      notify();
    },
  };
}

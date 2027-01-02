import { useEffect, useState, useSyncExternalStore } from 'react';

import type { WatchlistQuote } from '../types/watchlist';
import { startCryptoTickerStream } from './crypto-ticker-stream';
import { isCryptoVenue, type CryptoWebSocketVenue } from './crypto-websocket-coordinator';
import { createLiveQuoteStore, type LiveQuoteStore } from './live-quote-store';
import { getSymbolVenue, stripExchangePrefix } from './symbol-venue';

const NO_QUOTE = () => undefined;

/**
 * Streams the 24h tickers of the crypto symbols in `symbols` while the tab is visible. The
 * sockets are separate from the chart's: a symbol a venue refuses must not take a chart's
 * candles down with it.
 *
 * @param symbolsKey JSON array of chart symbols, so the sockets reopen on a membership change
 *   and not on every render.
 */
export const useLiveQuoteStream = (symbolsKey: string): LiveQuoteStore => {
  const [store] = useState(createLiveQuoteStore);

  useEffect(() => {
    const tickersByVenue = new Map<CryptoWebSocketVenue, Map<string, string>>();
    for (const symbol of JSON.parse(symbolsKey) as string[]) {
      const venue = getSymbolVenue(symbol);
      if (!isCryptoVenue(venue)) continue;
      const symbolByTicker = tickersByVenue.get(venue) ?? new Map<string, string>();
      symbolByTicker.set(stripExchangePrefix(symbol), symbol);
      tickersByVenue.set(venue, symbolByTicker);
    }
    if (tickersByVenue.size === 0) return;

    let stops: Array<() => void> = [];
    const stop = () => {
      for (const stopVenue of stops) stopVenue();
      stops = [];
    };
    const syncWithVisibility = () => {
      stop();
      if (document.visibilityState === 'hidden') return;
      stops = Array.from(tickersByVenue, ([venue, symbolByTicker]) =>
        startCryptoTickerStream({
          venue,
          tickers: Array.from(symbolByTicker.keys()),
          onQuote: (ticker, quote) => {
            const symbol = symbolByTicker.get(ticker);
            if (symbol) store.push(symbol, quote);
          },
        }),
      );
    };

    syncWithVisibility();
    document.addEventListener('visibilitychange', syncWithVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncWithVisibility);
      stop();
    };
  }, [store, symbolsKey]);

  return store;
};

/** The streamed quote of one symbol; re-renders the caller only when that quote changes. */
export const useLiveQuote = (store: LiveQuoteStore, symbol: string): WatchlistQuote | undefined =>
  useSyncExternalStore(store.subscribe, () => store.get(symbol), NO_QUOTE);

/** Every streamed quote, for a view that sorts by them. */
export const useLiveQuotes = (store: LiveQuoteStore): ReadonlyMap<string, WatchlistQuote> =>
  useSyncExternalStore(store.subscribe, store.getAll, store.getAll);

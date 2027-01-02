import { useEffect, useState, useSyncExternalStore } from 'react';

import type { FinancialsAccessTokenReader } from '@/features/financials/types';
import type { WatchlistQuote } from '../types/watchlist';
import { startCryptoTickerStream } from './crypto-ticker-stream';
import { isCryptoVenue, type CryptoWebSocketVenue } from './crypto-websocket-coordinator';
import { createLiveQuoteStore, type LiveQuoteStore } from './live-quote-store';
import { connectStockTicks } from './stock-tick-connection';
import { createStockTickMerger, type StockTickMerger } from './stock-tick-merger';
import {
  getSymbolVenue,
  isYahooFinanceVenue,
  stripExchangePrefix,
} from './symbol-venue';

const NO_QUOTE = () => undefined;

interface LiveQuoteStream {
  liveQuotes: LiveQuoteStore;
  /** Needs every answer of the stock polls: a tick carries a price and nothing else. */
  stockTicks: StockTickMerger;
}

const createLiveQuoteStream = () => {
  const liveQuotes = createLiveQuoteStore();
  return {
    liveQuotes,
    stockTicks: createStockTickMerger(liveQuotes),
    stockRetryState: { retryAfter: 0 },
  };
};

/**
 * Streams the quotes of `symbols` while the tab is visible: the 24h tickers of crypto symbols
 * from their venues, and the trades of Yahoo symbols from our own relay. The sockets are separate
 * from the chart's: a symbol a venue refuses must not take a chart's candles down with it.
 *
 * @param symbolsKey JSON array of chart symbols, so the streams reopen on a membership change
 *   and not on every render.
 * @param hasStockTicks Whether the deployment serves the relay; the snapshot poll says so.
 */
export const useLiveQuoteStream = (
  symbolsKey: string,
  hasStockTicks: boolean,
  getAccessToken: FinancialsAccessTokenReader,
): LiveQuoteStream => {
  const [{ liveQuotes, stockTicks, stockRetryState }] = useState(createLiveQuoteStream);

  useEffect(() => {
    const tickersByVenue = new Map<CryptoWebSocketVenue, Map<string, string>>();
    const symbolByStockTicker = new Map<string, string>();
    const symbols = JSON.parse(symbolsKey) as string[];
    liveQuotes.retain(symbols);
    stockTicks.retainLive(hasStockTicks ? symbols : []);
    for (const symbol of symbols) {
      const venue = getSymbolVenue(symbol);
      if (hasStockTicks && isYahooFinanceVenue(venue)) symbolByStockTicker.set(stripExchangePrefix(symbol), symbol);
      if (!isCryptoVenue(venue)) continue;
      const symbolByTicker = tickersByVenue.get(venue) ?? new Map<string, string>();
      symbolByTicker.set(stripExchangePrefix(symbol), symbol);
      tickersByVenue.set(venue, symbolByTicker);
    }
    if (tickersByVenue.size === 0 && symbolByStockTicker.size === 0) return;

    const startStockTicks = () =>
      connectStockTicks({
        symbols: Array.from(symbolByStockTicker.keys()),
        getAccessToken,
        retryState: stockRetryState,
        onTick: (tick) => {
          const symbol = symbolByStockTicker.get(tick.symbol);
          if (symbol) stockTicks.applyTick({ ...tick, symbol });
        },
      }).close;

    let stops: Array<() => void> = [];
    const stop = () => {
      for (const stopStream of stops) stopStream();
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
            if (symbol) liveQuotes.push(symbol, quote);
          },
        }),
      );
      if (symbolByStockTicker.size > 0) stops.push(startStockTicks());
    };

    syncWithVisibility();
    document.addEventListener('visibilitychange', syncWithVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncWithVisibility);
      stop();
    };
  }, [liveQuotes, stockTicks, stockRetryState, symbolsKey, hasStockTicks, getAccessToken]);

  return { liveQuotes, stockTicks };
};

/** The streamed quote of one symbol; re-renders the caller only when that quote changes. */
export const useLiveQuote = (store: LiveQuoteStore, symbol: string): WatchlistQuote | undefined =>
  useSyncExternalStore(store.subscribe, () => store.get(symbol), NO_QUOTE);

/** Every streamed quote, for a view that sorts by them. */
export const useLiveQuotes = (store: LiveQuoteStore): ReadonlyMap<string, WatchlistQuote> =>
  useSyncExternalStore(store.subscribe, store.getAll, store.getAll);

import type { SymbolSearchOption } from '../types/market.ts';

import { sanitizeWatchlistSymbolMeta } from './watchlist-symbols.ts';

/**
 * The symbols last picked in the Symbol search dialog, listed when its query is empty.
 * Each entry keeps the whole option, not just the symbol: live search results live in
 * memory only, so a reload could not otherwise restore their names and logos.
 */
export const MAX_RECENT_SYMBOLS = 100;

/** Most-recent-first, deduped by symbol, capped. */
export const addRecentSymbol = (
  recents: readonly SymbolSearchOption[],
  option: SymbolSearchOption,
): SymbolSearchOption[] =>
  [option, ...recents.filter((entry) => entry.symbol !== option.symbol)].slice(
    0,
    MAX_RECENT_SYMBOLS,
  );

/** Stored in the same shape as the watchlist meta cache, so it shares that defensive parser. */
export const sanitizeRecentSymbols = (value: unknown): SymbolSearchOption[] =>
  sanitizeWatchlistSymbolMeta(value).slice(0, MAX_RECENT_SYMBOLS);

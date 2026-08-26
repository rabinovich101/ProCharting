import type { SymbolSearchCategory, SymbolSearchOption } from '@/features/chart/types/market';
import type { WatchlistList, WatchlistSection } from '@/features/chart/types/watchlist';

/**
 * Watchlist membership — adding and removing one symbol, kept pure and out of
 * `ChartWorkspace` so the rules can be tested without rendering the workspace
 * (same split as `watchlist-columns.ts`, which owns the header geometry).
 *
 * TradingView's model: a list is an ordered set of symbols with section dividers.
 * A new symbol is appended to the end — that is, into the last section — and a
 * symbol never appears twice in the same list.
 */

// Rows carry a name, an exchange and a logo that come from the search catalog, but
// most of that catalog is fetched, not bundled: remote results live in memory only.
// So the options behind the symbols a user added are cached alongside the lists,
// or a reload would leave those rows as bare tickers. Capped because it grows by
// one entry per add and never shrinks on its own.
export const MAX_WATCHLIST_SYMBOL_META = 300;

const withUpdatedList = (
  lists: readonly WatchlistList[],
  activeId: string,
  update: (list: WatchlistList) => WatchlistList
) => lists.map((list) => (list.id === activeId ? update(list) : list));

export const watchlistSymbolSet = (list: WatchlistList | undefined): ReadonlySet<string> =>
  new Set(list ? list.sections.flatMap((section) => section.symbols) : []);

export const watchlistHasSymbol = (list: WatchlistList | undefined, symbol: string) =>
  Boolean(list?.sections.some((section) => section.symbols.includes(symbol)));

/**
 * Append `symbol` to the end of the active list. A symbol already anywhere in that
 * list is left alone — clicking an already-listed search result is a no-op, not a
 * duplicate row. The target section is un-collapsed so the new row is actually
 * visible; adding into a folded section and showing nothing reads as another
 * button that did not work.
 */
export const addWatchlistSymbol = (
  lists: readonly WatchlistList[],
  activeId: string,
  symbol: string,
  now = Date.now()
): WatchlistList[] => {
  const active = lists.find((list) => list.id === activeId);
  if (!active || watchlistHasSymbol(active, symbol)) return lists.slice();

  return withUpdatedList(lists, activeId, (list) => {
    if (list.sections.length === 0) {
      const section: WatchlistSection = {
        id: `section-${now}`,
        name: 'Watchlist',
        collapsed: false,
        symbols: [symbol],
      };
      return { ...list, updatedAt: now, sections: [section] };
    }

    const lastIndex = list.sections.length - 1;
    return {
      ...list,
      updatedAt: now,
      sections: list.sections.map((section, index) =>
        index === lastIndex
          ? { ...section, collapsed: false, symbols: [...section.symbols, symbol] }
          : section
      ),
    };
  });
};

/** Drop `symbol` from every section of the active list, leaving the sections themselves. */
export const removeWatchlistSymbol = (
  lists: readonly WatchlistList[],
  activeId: string,
  symbol: string,
  now = Date.now()
): WatchlistList[] => {
  const active = lists.find((list) => list.id === activeId);
  if (!active || !watchlistHasSymbol(active, symbol)) return lists.slice();

  return withUpdatedList(lists, activeId, (list) => ({
    ...list,
    updatedAt: now,
    sections: list.sections.map((section) => ({
      ...section,
      symbols: section.symbols.filter((entry) => entry !== symbol),
    })),
  }));
};

/** Most-recent-first, deduped by symbol, capped. */
export const upsertWatchlistSymbolMeta = (
  cache: readonly SymbolSearchOption[],
  option: SymbolSearchOption
): SymbolSearchOption[] =>
  [option, ...cache.filter((entry) => entry.symbol !== option.symbol)].slice(
    0,
    MAX_WATCHLIST_SYMBOL_META
  );

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

/**
 * Parse the persisted meta cache defensively — it is localStorage, so it can hold
 * anything an older build or a hand-edit left behind. Same shape as the other
 * `sanitize*` hydration helpers in `ChartWorkspace`.
 */
export const sanitizeWatchlistSymbolMeta = (value: unknown): SymbolSearchOption[] => {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  const options: SymbolSearchOption[] = [];

  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Partial<SymbolSearchOption>;
    if (typeof entry.symbol !== 'string' || entry.symbol.length === 0) continue;
    if (seen.has(entry.symbol)) continue;
    seen.add(entry.symbol);

    options.push({
      symbol: entry.symbol,
      base: typeof entry.base === 'string' ? entry.base : entry.symbol,
      quote: typeof entry.quote === 'string' ? entry.quote : '',
      name: typeof entry.name === 'string' ? entry.name : entry.symbol,
      exchange: typeof entry.exchange === 'string' ? entry.exchange : '',
      tags: asStringArray(entry.tags),
      categories: asStringArray(entry.categories) as SymbolSearchCategory[],
      color: typeof entry.color === 'string' ? entry.color : '',
      ...(typeof entry.iconUrl === 'string' ? { iconUrl: entry.iconUrl } : {}),
      ...(typeof entry.popularity === 'number' ? { popularity: entry.popularity } : {}),
    });

    if (options.length >= MAX_WATCHLIST_SYMBOL_META) break;
  }

  return options;
};

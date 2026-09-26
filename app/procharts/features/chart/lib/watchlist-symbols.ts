import type { SymbolSearchCategory, SymbolSearchOption } from '@/features/chart/types/market';
import type { WatchlistList, WatchlistSection } from '@/features/chart/types/watchlist';
import { isMarketBreadthChartSymbol } from '../../../lib/market-breadth.ts';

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

export type WatchlistDropPosition = 'before' | 'after';

/** Move one section around another while preserving every section object. */
export const reorderWatchlistSection = (
  lists: readonly WatchlistList[],
  activeId: string,
  sourceSectionId: string,
  targetSectionId: string,
  position: WatchlistDropPosition,
  now = Date.now()
): WatchlistList[] => {
  const active = lists.find((list) => list.id === activeId);
  if (!active || sourceSectionId === targetSectionId) return lists.slice();

  const sourceIndex = active.sections.findIndex((section) => section.id === sourceSectionId);
  const targetIndex = active.sections.findIndex((section) => section.id === targetSectionId);
  if (sourceIndex < 0 || targetIndex < 0) return lists.slice();

  const sections = [...active.sections];
  const [sourceSection] = sections.splice(sourceIndex, 1);
  if (!sourceSection) return lists.slice();

  const remainingTargetIndex = sections.findIndex((section) => section.id === targetSectionId);
  sections.splice(remainingTargetIndex + (position === 'after' ? 1 : 0), 0, sourceSection);

  if (sections.every((section, index) => section === active.sections[index])) return lists.slice();

  return withUpdatedList(lists, activeId, (list) => ({ ...list, updatedAt: now, sections }));
};

/**
 * Move one stock before/after another stock, or to the end of a section when
 * `targetSymbol` is null. A cross-section move expands its destination so the
 * successful drop remains visible.
 */
export const moveWatchlistSymbol = (
  lists: readonly WatchlistList[],
  activeId: string,
  sourceSectionId: string,
  symbol: string,
  targetSectionId: string,
  targetSymbol: string | null,
  position: WatchlistDropPosition,
  now = Date.now()
): WatchlistList[] => {
  const active = lists.find((list) => list.id === activeId);
  if (!active) return lists.slice();

  const sourceSection = active.sections.find((section) => section.id === sourceSectionId);
  const targetSection = active.sections.find((section) => section.id === targetSectionId);
  const sourceIndex = sourceSection?.symbols.indexOf(symbol) ?? -1;
  if (!sourceSection || !targetSection || sourceIndex < 0) return lists.slice();
  if (sourceSectionId === targetSectionId && targetSymbol === symbol) return lists.slice();

  const sourceSymbols = sourceSection.symbols.filter((_, index) => index !== sourceIndex);
  const targetSymbols = sourceSectionId === targetSectionId ? sourceSymbols : [...targetSection.symbols];
  const targetIndex =
    targetSymbol === null
      ? targetSymbols.length
      : targetSymbols.indexOf(targetSymbol) + (position === 'after' ? 1 : 0);

  if (targetIndex < 0 || (targetSymbol !== null && !targetSymbols.includes(targetSymbol))) {
    return lists.slice();
  }

  targetSymbols.splice(targetIndex, 0, symbol);
  if (
    sourceSectionId === targetSectionId &&
    targetSymbols.every((entry, index) => entry === sourceSection.symbols[index])
  ) {
    return lists.slice();
  }

  return withUpdatedList(lists, activeId, (list) => ({
    ...list,
    updatedAt: now,
    sections: list.sections.map((section) => {
      if (section.id === sourceSectionId && section.id === targetSectionId) {
        return { ...section, symbols: targetSymbols };
      }
      if (section.id === sourceSectionId) return { ...section, symbols: sourceSymbols };
      if (section.id === targetSectionId) {
        return { ...section, collapsed: false, symbols: targetSymbols };
      }
      return section;
    }),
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

/**
 * Resolves the tokens of an uploaded list against the symbol catalog, in file order and once
 * each; unmatched tokens are dropped. A token matches a row's full symbol (`STOCK:AAPL`,
 * `INDEX:S5FI`) or its bare ticker, except that breadth rows need their full symbol: `DCTH` is
 * Delcath Systems as well as the Dow Composite 200-day breadth code, and TradingView exports
 * breadth as `INDEX:DCTH`, so a bare ticker means the listed instrument.
 */
export const resolveWatchlistImportSymbols = (
  tokens: readonly string[],
  catalog: readonly SymbolSearchOption[],
): string[] => {
  const symbols: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const match = catalog.find(
      (option) =>
        option.symbol === token ||
        (option.base === token && !isMarketBreadthChartSymbol(option.symbol)),
    );
    if (match && !seen.has(match.symbol)) {
      seen.add(match.symbol);
      symbols.push(match.symbol);
    }
  }
  return symbols;
};

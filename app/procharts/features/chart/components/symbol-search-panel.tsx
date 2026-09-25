import type { Dispatch, RefObject, SetStateAction } from 'react';

import { parseSymbolExpression } from '@/lib/symbolExpressions';
import { stripExchangePrefix } from '@/features/chart/lib/symbol-venue';
import type {
  SymbolSearchCategory,
  SymbolSearchMode,
  SymbolSearchOption,
} from '@/features/chart/types/market';
import type { QuickAction, QuickActionId } from '@/features/chart/types/rendering';

import { ExchangeLogo } from './exchange-logo';
import { HeaderIcon } from './header-icon';
import { SymbolLogo } from './symbol-logo';

const SYMBOL_SEARCH_TABS: Array<{ id: SymbolSearchCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'stocks', label: 'Stocks' },
  { id: 'funds', label: 'Funds' },
  { id: 'futures', label: 'Futures' },
  { id: 'forex', label: 'Forex' },
  { id: 'crypto', label: 'Crypto' },
  { id: 'indices', label: 'Indices' },
  { id: 'bonds', label: 'Bonds' },
  { id: 'economy', label: 'Economy' },
  { id: 'options', label: 'Options' },
];

interface SymbolSearchPanelProps {
  symbolSearchQuery: string;
  setSymbolSearchQuery: Dispatch<SetStateAction<string>>;
  /** Trails `symbolSearchQuery` by a tick; the option list is built from this, not the input. */
  deferredSymbolSearchQuery: string;
  symbolSearchCategory: SymbolSearchCategory;
  setSymbolSearchCategory: Dispatch<SetStateAction<SymbolSearchCategory>>;
  symbolSearchPending: boolean;
  symbolSearchInputRef: RefObject<HTMLInputElement | null>;
  /** Already ranked and capped by `rankSymbolOptions` — this is the visible slice. */
  filteredSymbolOptions: SymbolSearchOption[];
  /** Every match, including the ones past the visible cap. */
  symbolSearchMatchTotal: number;
  /** An empty query lists recent picks for the active tab instead of the catalog. */
  hasRecentSymbols: boolean;
  buildSymbolSearchOptions: (query: string) => SymbolSearchOption[];
  activeSymbolSearchIndex: number;
  setActiveSymbolSearchIndex: Dispatch<SetStateAction<number>>;
  activeSymbol: string;
  /** `watchlist` when the watchlist's "+" opened this — picking a row adds instead of charts. */
  symbolSearchMode: SymbolSearchMode;
  /** Everything already in the active list, so those rows can say so. Watchlist mode only. */
  addedSymbols: ReadonlySet<string>;
  watchlistName: string;
  selectSymbolSearchOption: (nextSymbol: string) => void;
  closeHeaderOverlays: () => void;
}

interface QuickSearchPanelProps {
  quickSearchQuery: string;
  setQuickSearchQuery: Dispatch<SetStateAction<string>>;
  filteredQuickActions: QuickAction[];
  executeQuickAction: (actionId: QuickActionId) => void;
  closeHeaderOverlays: () => void;
}

/**
 * The symbol search modal: the query input, the seven category tabs and the result list,
 * with keyboard navigation over `filteredSymbolOptions`. State stays in `ChartWorkspace`
 * and the setters arrive as props.
 */
export function SymbolSearchPanel({
  symbolSearchQuery,
  setSymbolSearchQuery,
  deferredSymbolSearchQuery,
  symbolSearchCategory,
  setSymbolSearchCategory,
  symbolSearchPending,
  symbolSearchInputRef,
  filteredSymbolOptions,
  symbolSearchMatchTotal,
  hasRecentSymbols,
  buildSymbolSearchOptions,
  activeSymbolSearchIndex,
  setActiveSymbolSearchIndex,
  activeSymbol,
  symbolSearchMode,
  addedSymbols,
  watchlistName,
  selectSymbolSearchOption,
  closeHeaderOverlays,
}: SymbolSearchPanelProps) {
  const addingToWatchlist = symbolSearchMode === 'watchlist';

  return (
    <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
      <div
        className="header-modal symbol-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Symbol search"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title">
          {/*
            TradingView keeps the generic title here, but an identical dialog is exactly
            what made the "+" read as broken: you picked a symbol and the chart moved.
            Naming the list the row is going into is the cheapest way to say which verb
            is armed, and it reuses the modal chrome as-is.
          */}
          <strong>{addingToWatchlist ? `Add symbol to “${watchlistName}”` : 'Symbol search'}</strong>
          <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
            ×
          </button>
        </div>
        <label className="symbol-search-input">
          <HeaderIcon name="search" />
          <input
            ref={symbolSearchInputRef}
            autoFocus
            type="text"
            aria-label="Search symbols"
            aria-controls="symbol-search-results"
            aria-activedescendant={
              filteredSymbolOptions[activeSymbolSearchIndex]
                ? `symbol-search-option-${activeSymbolSearchIndex}`
                : undefined
            }
            placeholder="Symbol or company name"
            value={symbolSearchQuery}
            onChange={(event) => {
              setSymbolSearchQuery(event.target.value);
              setActiveSymbolSearchIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeHeaderOverlays();
                return;
              }

              // Both arrows move from the *clamped* index, not the raw
              // state, so a shrunken result list cannot leave the
              // highlight needing several presses to come back.
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveSymbolSearchIndex(
                  Math.min(
                    activeSymbolSearchIndex + 1,
                    Math.max(filteredSymbolOptions.length - 1, 0),
                  ),
                );
                return;
              }

              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveSymbolSearchIndex(Math.max(activeSymbolSearchIndex - 1, 0));
                return;
              }

            if (event.key === 'Enter') {
              const expression = parseSymbolExpression(symbolSearchQuery);
              // Enter must never act on a list the deferred query has
              // not caught up to yet, so on the rare stale frame the
              // options are rebuilt from the query actually typed.
              const currentOptions =
                deferredSymbolSearchQuery === symbolSearchQuery
                  ? filteredSymbolOptions
                  : buildSymbolSearchOptions(symbolSearchQuery);
              const selectedOption = currentOptions[activeSymbolSearchIndex];
              if (expression || selectedOption) {
                event.preventDefault();
                selectSymbolSearchOption(expression?.symbol ?? selectedOption!.symbol);
              }
            }
            }}
          />
          {symbolSearchQuery.length > 0 && (
            <button
              type="button"
              className="symbol-search-clear"
              aria-label="Clear symbol search"
              onClick={() => {
                setSymbolSearchQuery('');
                setActiveSymbolSearchIndex(0);
              }}
            >
              ×
            </button>
          )}
        </label>
        <div className="symbol-search-tabs" role="tablist" aria-label="Symbol categories">
          {SYMBOL_SEARCH_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={symbolSearchCategory === tab.id}
              data-active={symbolSearchCategory === tab.id}
              onClick={() => {
                setSymbolSearchCategory(tab.id);
                setActiveSymbolSearchIndex(0);
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="symbol-search-status" role="status" data-pending={symbolSearchPending}>
          {symbolSearchPending
            ? 'Searching company listings…'
            : symbolSearchQuery.trim().length > 0
              ? `${symbolSearchMatchTotal} matching symbols`
              : hasRecentSymbols
                ? 'Recent searches'
                : 'Search by ticker or company name'}
        </div>
        <div
          id="symbol-search-results"
          className="symbol-search-results"
          role="listbox"
          aria-label="Symbol search results"
        >
          {filteredSymbolOptions.map((option, index) => {
            const active = index === activeSymbolSearchIndex;
            const ticker = stripExchangePrefix(option.symbol);
            /*
              `data-current` paints the inset accent bar, and DESIGN.md's state grammar
              reads that as "committed". In watchlist mode the committed row is the one
              already on the list, not the one on the chart — same mark, same meaning,
              no new style. Clicking it again is a no-op; the list dedupes.
            */
            const committed = addingToWatchlist
              ? addedSymbols.has(option.symbol)
              : option.symbol === activeSymbol;

            return (
              <button
                key={option.symbol}
                id={`symbol-search-option-${index}`}
                type="button"
                role="option"
                aria-selected={active}
                aria-label={
                  addingToWatchlist
                    ? committed
                      ? `${ticker} on ${option.exchange} is already in ${watchlistName}`
                      : `Add ${ticker} on ${option.exchange} to ${watchlistName}`
                    : undefined
                }
                className="symbol-search-result"
                data-active={active}
                data-current={committed}
                onMouseEnter={() => setActiveSymbolSearchIndex(index)}
                onClick={() => selectSymbolSearchOption(option.symbol)}
              >
                <SymbolLogo option={option} className="symbol-result-badge" />
                <span className="symbol-result-main">
                  <strong>{ticker}</strong>
                  <span>{option.name}</span>
                </span>
                <span className="symbol-result-tags" aria-label={option.tags.join(' ')}>
                  {option.tags.slice(0, 3).map((tag) => (
                    <small key={tag}>{tag}</small>
                  ))}
                </span>
                <span className="symbol-result-exchange">
                  {option.exchange}
                  <ExchangeLogo exchange={option.exchange} className="exchange-mark" />
                </span>
              </button>
            );
          })}
          {/*
            While a lookup is in flight the local catalog usually has nothing to show yet, and
            claiming "No symbols found" there contradicts the status row directly above and reads
            as a failed search seconds before the results arrive. Same element and class either
            way, so only the copy changes.
          */}
          {filteredSymbolOptions.length === 0 && (
            <span className="header-panel-empty symbol-search-empty">
              {symbolSearchPending ? 'Searching…' : 'No symbols found'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * "Search tool or function" — the command palette over `QUICK_ACTIONS`, filtered by label
 * and description.
 */
export function QuickSearchPanel({
  quickSearchQuery,
  setQuickSearchQuery,
  filteredQuickActions,
  executeQuickAction,
  closeHeaderOverlays,
}: QuickSearchPanelProps) {
  return (
    <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
      <div
        className="header-modal quick-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Search tool or function"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title">
          <strong>Search tool or function</strong>
          <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
            ×
          </button>
        </div>
        <label className="quick-search-input">
          <HeaderIcon name="search" />
          <input
            autoFocus
            type="search"
            placeholder="Type to search for drawings, functions and settings"
            value={quickSearchQuery}
            onChange={(event) => setQuickSearchQuery(event.target.value)}
          />
        </label>
        <div className="quick-action-list" role="menu" aria-label="Search results">
          {filteredQuickActions.map((action) => (
            <button key={action.id} type="button" role="menuitem" onClick={() => executeQuickAction(action.id)}>
              <strong>{action.label}</strong>
              <small>{action.description}</small>
            </button>
          ))}
          {filteredQuickActions.length === 0 && <span className="header-panel-empty">No matching tools</span>}
        </div>
      </div>
    </div>
  );
}

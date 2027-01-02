import type { Dispatch, SetStateAction } from 'react';

import {
  WB_NO_VALUE,
  formatWbChange,
  formatWbCompact,
  formatWbPercent,
} from '@/features/chart/lib/widgetbar-format';
import type { LiveQuoteStore } from '@/features/chart/lib/live-quote-store';
import { useLiveQuotes } from '@/features/chart/lib/use-live-quotes';
import type { SymbolSearchOption } from '@/features/chart/types/market';
import type {
  WatchlistAdvancedSort,
  WatchlistList,
  WatchlistNameDialogState,
  WatchlistQuote,
  WatchlistSortColumn,
} from '@/features/chart/types/watchlist';

import { SymbolLogo } from './symbol-logo';
import { WbPrice, WbValue } from './widgetbar-value';
import { WbIcon } from './widgetbar-icon';

interface WatchlistNameDialogProps {
  /** Non-null by construction: the call site keeps the `watchlistNameDialog &&` guard. */
  watchlistNameDialog: WatchlistNameDialogState;
  setWatchlistNameDialog: Dispatch<SetStateAction<WatchlistNameDialogState | null>>;
  confirmWatchlistNameDialog: () => void;
}

interface WatchlistOpenPickerProps {
  watchlistLists: WatchlistList[];
  activeWatchlistId: string;
  switchActiveWatchlist: (id: string) => void;
  deleteWatchlistList: (id: string) => void;
  setWatchlistOpenPickerOpen: Dispatch<SetStateAction<boolean>>;
}

interface WatchlistAdvancedViewProps {
  activeWatchlistList: WatchlistList;
  watchlistAdvancedSort: WatchlistAdvancedSort | null;
  toggleWatchlistAdvancedSort: (column: WatchlistSortColumn) => void;
  toggleWatchlistShare: () => void;
  /** Never `undefined`: falls back to a venue-derived row so a saved symbol cannot vanish. */
  resolveWatchlistSymbolOption: (symbol: string) => SymbolSearchOption;
  /** `live` is the symbol's streamed quote, which outranks the polled one. */
  resolveWatchlistQuote: (symbol: string, live?: WatchlistQuote) => WatchlistQuote | null;
  liveQuotes: LiveQuoteStore;
  /** True while the poll that owns this symbol's venue has not answered yet. */
  isQuotePending: (symbol: string) => boolean;
  selectSymbolSearchOption: (nextSymbol: string) => void;
  closeWatchlistAdvancedView: () => void;
}

/**
 * The rename / create / make-a-copy prompt behind TV's "Watchlist ⌄" menu. One dialog for
 * all three modes; `mode` only changes the title and the confirm label.
 */
export function WatchlistNameDialog({
  watchlistNameDialog,
  setWatchlistNameDialog,
  confirmWatchlistNameDialog,
}: WatchlistNameDialogProps) {
  return (
    <div className="header-modal-backdrop" onMouseDown={() => setWatchlistNameDialog(null)}>
      <div
        className="header-modal template-save-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={
          watchlistNameDialog.mode === 'rename'
            ? 'Rename list'
            : watchlistNameDialog.mode === 'copy'
              ? 'Make a copy'
              : 'Create new list'
        }
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title">
          <strong>
            {watchlistNameDialog.mode === 'rename'
              ? 'Rename list'
              : watchlistNameDialog.mode === 'copy'
                ? 'Make a copy'
                : 'Create new list'}
          </strong>
          <button type="button" aria-label="Close menu" onClick={() => setWatchlistNameDialog(null)}>
            ×
          </button>
        </div>
        <div className="template-save-body">
          <label className="header-panel-field">
            <span>List name</span>
            <input
              autoFocus
              value={watchlistNameDialog.value}
              onChange={(event) =>
                setWatchlistNameDialog((current) =>
                  current ? { ...current, value: event.target.value } : current
                )
              }
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  confirmWatchlistNameDialog();
                }
              }}
            />
          </label>
        </div>
        <div className="settings-footer">
          <button type="button" onClick={() => setWatchlistNameDialog(null)}>
            Cancel
          </button>
          <button type="button" className="settings-ok" onClick={confirmWatchlistNameDialog}>
            {watchlistNameDialog.mode === 'rename'
              ? 'Rename'
              : watchlistNameDialog.mode === 'copy'
                ? 'Copy'
                : 'Create'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * "Open list" — every saved watchlist, with the active one marked and a delete control on
 * each of the others.
 */
export function WatchlistOpenPicker({
  watchlistLists,
  activeWatchlistId,
  switchActiveWatchlist,
  deleteWatchlistList,
  setWatchlistOpenPickerOpen,
}: WatchlistOpenPickerProps) {
  return (
    <div className="header-modal-backdrop" onMouseDown={() => setWatchlistOpenPickerOpen(false)}>
      <div
        className="header-modal watchlist-open-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Open list"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title">
          <strong>Open list</strong>
          <button type="button" aria-label="Close menu" onClick={() => setWatchlistOpenPickerOpen(false)}>
            ×
          </button>
        </div>
        <div className="watchlist-open-list">
          {watchlistLists.map((list) => {
            const symbolCount = list.sections.reduce((sum, section) => sum + section.symbols.length, 0);
            return (
              <button
                key={list.id}
                type="button"
                className="watchlist-open-row"
                data-active={list.id === activeWatchlistId ? 'true' : 'false'}
                onClick={() => switchActiveWatchlist(list.id)}
              >
                <span className="watchlist-open-row-name">{list.name}</span>
                <span className="watchlist-open-row-count">{symbolCount} symbols</span>
                {watchlistLists.length > 1 && (
                  <span
                    role="button"
                    tabIndex={0}
                    className="watchlist-open-row-delete"
                    aria-label={`Delete ${list.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      deleteWatchlistList(list.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        event.stopPropagation();
                        deleteWatchlistList(list.id);
                      }
                    }}
                  >
                    <WbIcon name="ot-trash" size={18} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * "Advanced view" — the full-screen sortable table across every section of the active list,
 * with the share toggle and CSV export. The row set, its sort and the CSV builder are derived
 * inside the returned IIFE, exactly as they were inline.
 */
export function WatchlistAdvancedView({
  activeWatchlistList,
  watchlistAdvancedSort,
  toggleWatchlistAdvancedSort,
  toggleWatchlistShare,
  resolveWatchlistSymbolOption,
  resolveWatchlistQuote,
  liveQuotes,
  isQuotePending,
  selectSymbolSearchOption,
  closeWatchlistAdvancedView,
}: WatchlistAdvancedViewProps) {
  const liveQuoteBySymbol = useLiveQuotes(liveQuotes);
  return (
    <div className="header-modal-backdrop" onMouseDown={closeWatchlistAdvancedView}>
      <div
        className="header-modal watchlist-advanced-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Advanced view"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {(() => {
          const resolveOption = resolveWatchlistSymbolOption;

          type AdvancedRow = {
            section: string;
            symbol: string;
            option: SymbolSearchOption;
            quote: WatchlistQuote | null;
            /** The polled quote: sorting by the streamed one would move rows under the pointer. */
            sortQuote: WatchlistQuote | null;
            pending: boolean;
          };
          const rows: AdvancedRow[] = [];
          for (const section of activeWatchlistList.sections) {
            for (const symbol of section.symbols) {
              const option = resolveOption(symbol);
              rows.push({
                section: section.name,
                symbol,
                option,
                quote: resolveWatchlistQuote(symbol, liveQuoteBySymbol.get(symbol)),
                sortQuote: resolveWatchlistQuote(symbol),
                pending: isQuotePending(symbol),
              });
            }
          }

          if (watchlistAdvancedSort) {
            const { column, direction } = watchlistAdvancedSort;
            const sign = direction === 'asc' ? 1 : -1;
            rows.sort((a, b) => {
              if (column === 'symbol') return sign * a.option.base.localeCompare(b.option.base);
              const pick = (row: AdvancedRow) =>
                column === 'last'
                  ? row.sortQuote?.last
                  : column === 'change'
                    ? row.sortQuote?.change
                    : column === 'changePercent'
                      ? row.sortQuote?.changePercent
                      : column === 'extendedChangePercent'
                        ? row.sortQuote?.extendedChangePercent
                        : row.sortQuote?.volume;
              // A missing value, or a NaN one (no volume published, a streamed-only
              // quote), sorts lowest. NaN would make the comparator return NaN, which
              // ties the row with every other row and scrambles the order.
              const toSortValue = (value: number | undefined) =>
                value !== undefined && Number.isFinite(value) ? value : -Infinity;
              const aValue = toSortValue(pick(a));
              const bValue = toSortValue(pick(b));
              return aValue === bValue ? 0 : sign * (aValue - bValue);
            });
          }

          const exportWatchlistCsv = () => {
            const header = [
              'Section',
              'Symbol',
              'Name',
              'Last',
              'Change',
              'Change %',
              'Extended hours change %',
              'Volume',
            ];
            const lines = [header.join(',')];
            for (const row of rows) {
              const cells = [
                row.section,
                row.option.base,
                row.option.name,
                row.quote ? row.quote.last : '',
                row.quote ? row.quote.change : '',
                row.quote ? row.quote.changePercent : '',
                row.quote?.extendedChangePercent ?? '',
                // NaN when no volume is published; blank rather than the string "NaN".
                row.quote && Number.isFinite(row.quote.volume) ? row.quote.volume : '',
              ];
              lines.push(cells.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','));
            }
            const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `${activeWatchlistList.name.trim().replace(/\s+/g, '-').toLowerCase() || 'watchlist'}.csv`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
          };

          const sortIndicator = (column: WatchlistSortColumn) =>
            watchlistAdvancedSort?.column === column ? (watchlistAdvancedSort.direction === 'asc' ? '▲' : '▼') : '';

          return (
            <>
              <div className="header-modal-title watchlist-advanced-title">
                <strong>{activeWatchlistList.name}</strong>
                <div className="watchlist-advanced-title-actions">
                  <label className="wb-wlmenu-switch-wrap" aria-label="Share list">
                    <input
                      type="checkbox"
                      className="layout-sync-input"
                      checked={activeWatchlistList.shared}
                      onChange={toggleWatchlistShare}
                    />
                    <span className="layout-sync-switch" aria-hidden="true" />
                  </label>
                  <span className="watchlist-advanced-share-label">Share list</span>
                  <button type="button" className="wb-icon-button" aria-label="Download CSV" onClick={exportWatchlistCsv}>
                    <WbIcon name="wl-download" />
                  </button>
                  <button type="button" aria-label="Close menu" onClick={closeWatchlistAdvancedView}>
                    ×
                  </button>
                </div>
              </div>
              <div className="watchlist-advanced-body">
                <div className="watchlist-advanced-heading">Symbols</div>
                <div className="watchlist-advanced-table">
                  <div className="watchlist-advanced-row watchlist-advanced-header">
                    <button type="button" onClick={() => toggleWatchlistAdvancedSort('symbol')}>
                      Symbol {sortIndicator('symbol')}
                    </button>
                    <button type="button" onClick={() => toggleWatchlistAdvancedSort('last')}>
                      Last {sortIndicator('last')}
                    </button>
                    <button type="button" onClick={() => toggleWatchlistAdvancedSort('change')}>
                      Chg {sortIndicator('change')}
                    </button>
                    <button type="button" onClick={() => toggleWatchlistAdvancedSort('changePercent')}>
                      Chg% {sortIndicator('changePercent')}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleWatchlistAdvancedSort('extendedChangePercent')}
                    >
                      Ext% {sortIndicator('extendedChangePercent')}
                    </button>
                    <button type="button" onClick={() => toggleWatchlistAdvancedSort('volume')}>
                      Volume {sortIndicator('volume')}
                    </button>
                  </div>
                  {rows.map((row) => {
                    const positive = (row.quote?.changePercent ?? 0) >= 0;
                    const toneClass = positive ? 'wb-up' : 'wb-down';
                    // The extended print takes its own sign, never the row's.
                    const extendedToneClass =
                      row.quote?.extendedChangePercent === undefined
                        ? 'wb-none'
                        : row.quote.extendedChangePercent >= 0
                          ? 'wb-up'
                          : 'wb-down';
                    return (
                      <button
                        type="button"
                        key={row.symbol}
                        className="watchlist-advanced-row"
                        onClick={() => {
                          selectSymbolSearchOption(row.symbol);
                          closeWatchlistAdvancedView();
                        }}
                      >
                        <span className="watchlist-advanced-symbol-cell">
                          <SymbolLogo option={row.option} className="wb-row-logo" />
                          <span className="wb-row-name">{row.option.base}</span>
                          <span className="watchlist-advanced-name">{row.option.name}</span>
                        </span>
                        <span className="wb-col-num">
                          <WbPrice pending={row.pending} width={62} quote={row.quote} symbol={row.symbol} />
                        </span>
                        <span className={`wb-col-num ${toneClass}`}>
                          <WbValue pending={row.pending} width={48}>
                            {row.quote ? formatWbChange(row.quote.change, row.quote.last, false, row.symbol) : WB_NO_VALUE}
                          </WbValue>
                        </span>
                        <span className={`wb-col-num ${toneClass}`}>
                          <WbValue pending={row.pending} width={48}>
                            {row.quote ? formatWbPercent(row.quote.changePercent) : WB_NO_VALUE}
                          </WbValue>
                        </span>
                        <span className={`wb-col-num ${extendedToneClass}`}>
                          <WbValue pending={row.pending} width={48}>
                            {row.quote?.extendedChangePercent !== undefined
                              ? formatWbPercent(row.quote.extendedChangePercent)
                              : WB_NO_VALUE}
                          </WbValue>
                        </span>
                        <span className="wb-col-num">
                          <WbValue pending={row.pending} width={54}>
                            {row.quote ? formatWbCompact(row.quote.volume) : WB_NO_VALUE}
                          </WbValue>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          );
        })()}
      </div>
    </div>
  );
}

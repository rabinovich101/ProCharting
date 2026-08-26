import type { ChangeEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react';

import { ASSET_DETAIL_STANDARDS, type AssetDetails, type AssetType } from '@/lib/assetDetails';
import {
  getSymbolVenue,
  isYahooFinanceVenue,
  stripExchangePrefix,
} from '@/features/chart/lib/symbol-venue';
import {
  formatAssetDetailValue,
  formatWbChange,
  formatWbCompact,
  formatWbPercent,
  formatWbPrice,
} from '@/features/chart/lib/widgetbar-format';
import {
  visibleWatchlistColumns,
  watchlistGridTemplate as buildWatchlistGridTemplate,
} from '@/features/chart/lib/watchlist-columns';
import type { WatchlistResizableColumn } from '@/features/chart/lib/use-widgetbar-resize-controller';
import type { SymbolSearchOption } from '@/features/chart/types/market';
import type {
  StockSessionQuote,
  WatchlistColumnSettings,
  WatchlistDisplaySettings,
  WatchlistList,
  WatchlistQuote,
} from '@/features/chart/types/watchlist';
import { MARKET_SESSION_LABEL, MarketSessionGlyph, PriceFlash, type MarketSession } from './market-session';
import { SymbolLogo } from './symbol-logo';
import { WbIcon } from './widgetbar-icon';

const WbCaretIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 8" width="16" height="8" aria-hidden="true">
    <path fill="currentColor" d="M0 1.475l7.396 6.04.596.485.593-.49L16 1.39 14.807 0 7.393 6.122 8.58 6.12 1.186.08z" />
  </svg>
);

const WATCHLIST_COLUMN_LABELS: Record<WatchlistResizableColumn, string> = {
  symbol: 'Symbol',
  last: 'Last',
  change: 'Chg',
  changePercent: 'Chg%',
  volume: 'Vol',
};

const getAssetStatusLabel = (assetType: AssetType) => {
  if (assetType === 'crypto') return '24/7 market';
  if (assetType === 'futures') return 'Contract trading';
  return 'Market open';
};

const getBaseVolumeLabel = (symbol: string, option: SymbolSearchOption) =>
  getSymbolVenue(symbol) === 'expression'
    ? 'Expression volume'
    : getSymbolVenue(symbol) === 'stocks'
      ? 'Volume (shares)'
      : getSymbolVenue(symbol) === 'indices'
        ? 'Volume'
      : `Volume (${option.base})`;

interface WatchlistPageProps {
  activeSymbol: string;
  activeWatchlistList: WatchlistList;
  assetDetailsBySymbol: Record<string, AssetDetails>;
  closeWatchlistMenu: () => void;
  closeWatchlistSettingsMenu: () => void;
  commitWatchlistSectionRename: (sectionId: string, rawName: string) => void;
  getSymbolAssetType: (symbol: string) => AssetType;
  getSymbolMarketDescription: (symbol: string) => string;
  handleAddAlertOnList: () => void;
  handleAddWatchlistSection: () => void;
  handleClearActiveWatchlist: () => void;
  handleWatchlistSplitDrag: (event: ReactPointerEvent<HTMLDivElement>) => void;
  handleWatchlistUploadFile: (event: ChangeEvent<HTMLInputElement>) => void;
  openWatchlistAdvancedView: () => void;
  openWatchlistNameDialog: (mode: 'rename' | 'create' | 'copy') => void;
  openWatchlistPicker: () => void;
  openWatchlistSymbolSearch: () => void;
  removeSymbolFromActiveWatchlist: (symbol: string) => void;
  /** Never `undefined`: falls back to a venue-derived row so a saved symbol cannot vanish. */
  resolveWatchlistSymbolOption: (symbol: string) => SymbolSearchOption;
  resolveWatchlistQuote: (symbol: string) => WatchlistQuote | null;
  selectSymbolSearchOption: (nextSymbol: string) => void;
  selectedSymbolOption: SymbolSearchOption;
  setWatchlistSectionRenamingId: (sectionId: string | null) => void;
  startWatchlistColumnResize: (event: ReactPointerEvent<HTMLElement>, column: WatchlistResizableColumn) => void;
  setWatchlistSymbolDisplay: (symbolDisplay: 'symbol' | 'name') => void;
  stockSessions: Record<string, StockSessionQuote>;
  toggleWatchlistColumn: (column: keyof WatchlistColumnSettings) => void;
  toggleWatchlistMenu: () => void;
  toggleWatchlistSectionCollapsed: (sectionId: string) => void;
  toggleWatchlistSettingsMenu: () => void;
  toggleWatchlistShare: () => void;
  toggleWatchlistShowLogo: () => void;
  toggleWatchlistTableView: () => void;
  triggerWatchlistUpload: () => void;
  /** The scrolling half of the list, so an appended row can be brought into view. */
  watchlistBodyRef: RefObject<HTMLDivElement | null>;
  watchlistDisplaySettings: WatchlistDisplaySettings;
  watchlistMenuOpen: boolean;
  watchlistResizingColumn: WatchlistResizableColumn | null;
  watchlistSectionRenamingId: string | null;
  watchlistSettingsMenuOpen: boolean;
  watchlistShareStatus: string;
  watchlistSplit: number;
  watchlistUploadInputRef: RefObject<HTMLInputElement | null>;
}

/**
 * The widget bar's Watchlist page: the saved list on top, a drag handle, and the
 * details read-out for the active symbol below it. Owns no state — every setter
 * comes down from `ChartWorkspace` so the chart's dirty gate still sees a parent
 * render (see ARCHITECTURE.md "Chart Render Loop Contract").
 */
export function WatchlistPage({
  activeSymbol,
  activeWatchlistList,
  assetDetailsBySymbol,
  closeWatchlistMenu,
  closeWatchlistSettingsMenu,
  commitWatchlistSectionRename,
  getSymbolAssetType,
  getSymbolMarketDescription,
  handleAddAlertOnList,
  handleAddWatchlistSection,
  handleClearActiveWatchlist,
  handleWatchlistSplitDrag,
  handleWatchlistUploadFile,
  openWatchlistAdvancedView,
  openWatchlistNameDialog,
  openWatchlistPicker,
  openWatchlistSymbolSearch,
  removeSymbolFromActiveWatchlist,
  resolveWatchlistSymbolOption,
  resolveWatchlistQuote,
  selectSymbolSearchOption,
  selectedSymbolOption,
  setWatchlistSectionRenamingId,
  setWatchlistSymbolDisplay,
  startWatchlistColumnResize,
  stockSessions,
  toggleWatchlistColumn,
  toggleWatchlistMenu,
  toggleWatchlistSectionCollapsed,
  toggleWatchlistSettingsMenu,
  toggleWatchlistShare,
  toggleWatchlistShowLogo,
  toggleWatchlistTableView,
  triggerWatchlistUpload,
  watchlistBodyRef,
  watchlistDisplaySettings,
  watchlistMenuOpen,
  watchlistResizingColumn,
  watchlistSectionRenamingId,
  watchlistSettingsMenuOpen,
  watchlistShareStatus,
  watchlistSplit,
  watchlistUploadInputRef,
}: WatchlistPageProps) {
  const selectedQuote = resolveWatchlistQuote(activeSymbol);
  // The relay quote is fresher than the snapshot poll, so it wins when both exist.
  const selectedSessionQuote = isYahooFinanceVenue(getSymbolVenue(activeSymbol))
    ? stockSessions[stripExchangePrefix(activeSymbol)]
    : undefined;
  const selectedSession: MarketSession | undefined =
    selectedSessionQuote?.session ??
    (isYahooFinanceVenue(getSymbolVenue(activeSymbol)) ? selectedQuote?.session : undefined);
  const selectedAssetDetails = assetDetailsBySymbol[activeSymbol] ?? null;
  const isSelectedIndex = getSymbolVenue(activeSymbol) === 'indices';
  const selectedAssetType = getSymbolAssetType(activeSymbol);
  const selectedAssetStandard = ASSET_DETAIL_STANDARDS[selectedAssetType];
  const resolveWatchlistOption = resolveWatchlistSymbolOption;
  const { columns: watchlistColumns, columnWidths } = watchlistDisplaySettings;
  const visibleColumns = visibleWatchlistColumns(watchlistColumns);
  const watchlistGridTemplate = buildWatchlistGridTemplate(watchlistColumns, columnWidths);
  // One draggable divider per column boundary. The last column is the elastic one — it
  // absorbs every drag and owns no boundary of its own, only the table's edge, so it
  // gets no handle (DESIGN.md § Column resizer). Each handle hangs off the right edge of
  // the cell it belongs to, so it tracks the grid even when the columns outgrow a narrow
  // panel and the track widths stop adding up to it.
  const elasticColumn = visibleColumns[visibleColumns.length - 1];
  const renderColumnResizer = (column: WatchlistResizableColumn) => {
    if (!elasticColumn || column === elasticColumn) return null;
    return (
      <span className="wb-col-resizer" data-resizing={watchlistResizingColumn === column ? 'true' : 'false'}>
        {/* Only the header row is grabbable — over the rows the pointer stays a pointer. */}
        <span
          className="wb-col-resizer-grip"
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize ${WATCHLIST_COLUMN_LABELS[column]} column`}
          onPointerDown={(event) => startWatchlistColumnResize(event, column)}
        />
      </span>
    );
  };

  return (
    <div className="wb-page wb-page-watchlist">
      <div className="wb-widget wb-watchlist" style={{ flexBasis: `${watchlistSplit * 100}%` }}>
        <div className="wb-widget-header">
          <div className="wb-watchlists-menu-anchor">
            <button
              type="button"
              className="wb-title-button"
              aria-label="Watchlist"
              aria-expanded={watchlistMenuOpen}
              data-name="wb-watchlists-button"
              onClick={toggleWatchlistMenu}
            >
              <span className="wb-title-text">{activeWatchlistList.name}</span>
              <WbCaretIcon />
            </button>
            {watchlistMenuOpen && (
              <>
                <div className="wb-menu-scrim" onClick={closeWatchlistMenu} />
                <div className="wb-wlmenu" role="menu" aria-label="Watchlist actions">
                  <div
                    className="wb-wlmenu-row wb-wlmenu-switch-row"
                    role="menuitemcheckbox"
                    aria-checked={activeWatchlistList.shared}
                  >
                    <span className="wb-wlmenu-title">{watchlistShareStatus || 'Share list'}</span>
                    <label className="wb-wlmenu-switch-wrap">
                      <input
                        type="checkbox"
                        className="layout-sync-input"
                        checked={activeWatchlistList.shared}
                        onChange={toggleWatchlistShare}
                      />
                      <span className="layout-sync-switch" aria-hidden="true" />
                    </label>
                  </div>
                  <div className="wb-wlmenu-divider" role="separator" />
                  <button type="button" className="wb-wlmenu-row" role="menuitem" onClick={handleAddAlertOnList}>
                    <WbIcon name="wl-menu-alert" className="wb-wlmenu-icon" />
                    <span className="wb-wlmenu-title">Add alert on the list…</span>
                  </button>
                  <button
                    type="button"
                    className="wb-wlmenu-row"
                    role="menuitem"
                    onClick={() => openWatchlistNameDialog('copy')}
                  >
                    <WbIcon name="ot-clone" className="wb-wlmenu-icon" />
                    <span className="wb-wlmenu-title">Make a copy…</span>
                  </button>
                  <button
                    type="button"
                    className="wb-wlmenu-row"
                    role="menuitem"
                    onClick={() => openWatchlistNameDialog('rename')}
                  >
                    <WbIcon name="wl-menu-rename" className="wb-wlmenu-icon" />
                    <span className="wb-wlmenu-title">Rename</span>
                  </button>
                  <button type="button" className="wb-wlmenu-row" role="menuitem" onClick={handleAddWatchlistSection}>
                    <WbIcon name="wl-menu-section" className="wb-wlmenu-icon" />
                    <span className="wb-wlmenu-title">Add section</span>
                  </button>
                  <button type="button" className="wb-wlmenu-row" role="menuitem" onClick={handleClearActiveWatchlist}>
                    <WbIcon name="wl-menu-clear" className="wb-wlmenu-icon" />
                    <span className="wb-wlmenu-title">Clear list</span>
                  </button>
                  <div className="wb-wlmenu-divider" role="separator" />
                  <button
                    type="button"
                    className="wb-wlmenu-row"
                    role="menuitem"
                    onClick={() => openWatchlistNameDialog('create')}
                  >
                    <WbIcon name="wl-menu-create" className="wb-wlmenu-icon" />
                    <span className="wb-wlmenu-title">Create new list…</span>
                  </button>
                  <button type="button" className="wb-wlmenu-row" role="menuitem" onClick={triggerWatchlistUpload}>
                    <WbIcon name="wl-menu-upload" className="wb-wlmenu-icon" />
                    <span className="wb-wlmenu-title">Upload list…</span>
                  </button>
                  <div className="wb-wlmenu-divider" role="separator" />
                  <button type="button" className="wb-wlmenu-row" role="menuitem" onClick={openWatchlistPicker}>
                    <WbIcon name="wl-menu-open" className="wb-wlmenu-icon" />
                    <span className="wb-wlmenu-title">Open list…</span>
                    <span className="wb-wlmenu-hotkey">⇧ W</span>
                  </button>
                </div>
              </>
            )}
            <input
              ref={watchlistUploadInputRef}
              type="file"
              accept=".txt,.csv"
              className="sr-only"
              onChange={handleWatchlistUploadFile}
            />
          </div>
          <span className="wb-header-spacer" />
          <button type="button" className="wb-icon-button" aria-label="Add symbol" onClick={openWatchlistSymbolSearch}>
            <WbIcon name="wl-add" />
          </button>
          <button type="button" className="wb-icon-button" aria-label="Advanced view" onClick={openWatchlistAdvancedView}>
            <WbIcon name="wl-advanced" />
          </button>
          <div className="wb-watchlist-settings-anchor">
            <button
              type="button"
              className="wb-icon-button"
              aria-label="Settings"
              aria-expanded={watchlistSettingsMenuOpen}
              onClick={toggleWatchlistSettingsMenu}
            >
              <WbIcon name="wl-dots" />
            </button>
            {watchlistSettingsMenuOpen && (
              <>
                <div className="wb-menu-scrim" onClick={closeWatchlistSettingsMenu} />
                <div className="wb-wlmenu wb-wlmenu--settings" role="menu" aria-label="Watchlist settings">
                  <div
                    className="wb-wlmenu-row wb-wlmenu-switch-row"
                    role="menuitemcheckbox"
                    aria-checked={watchlistDisplaySettings.tableView}
                  >
                    <span className="wb-wlmenu-title">Table view</span>
                    <label className="wb-wlmenu-switch-wrap">
                      <input
                        type="checkbox"
                        className="layout-sync-input"
                        checked={watchlistDisplaySettings.tableView}
                        onChange={toggleWatchlistTableView}
                      />
                      <span className="layout-sync-switch" aria-hidden="true" />
                    </label>
                  </div>
                  <div className="wb-wlmenu-divider" role="separator" />
                  <span className="wb-wlmenu-section-label">Customize columns</span>
                  <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                    <input
                      type="checkbox"
                      checked={watchlistDisplaySettings.columns.last}
                      onChange={() => toggleWatchlistColumn('last')}
                    />
                    <span className="wb-wlmenu-title">Last</span>
                  </label>
                  <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                    <input
                      type="checkbox"
                      checked={watchlistDisplaySettings.columns.change}
                      onChange={() => toggleWatchlistColumn('change')}
                    />
                    <span className="wb-wlmenu-title">Change</span>
                  </label>
                  <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                    <input
                      type="checkbox"
                      checked={watchlistDisplaySettings.columns.changePercent}
                      onChange={() => toggleWatchlistColumn('changePercent')}
                    />
                    <span className="wb-wlmenu-title">Change %</span>
                  </label>
                  <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                    <input
                      type="checkbox"
                      checked={watchlistDisplaySettings.columns.volume}
                      onChange={() => toggleWatchlistColumn('volume')}
                    />
                    <span className="wb-wlmenu-title">Volume</span>
                  </label>
                  <div className="wb-wlmenu-divider" role="separator" />
                  <span className="wb-wlmenu-section-label">Symbol display</span>
                  <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                    <input type="checkbox" checked={watchlistDisplaySettings.showLogo} onChange={toggleWatchlistShowLogo} />
                    <span className="wb-wlmenu-title">Logo</span>
                  </label>
                  <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                    <input
                      type="radio"
                      name="wb-watchlist-symbol-display"
                      checked={watchlistDisplaySettings.symbolDisplay === 'symbol'}
                      onChange={() => setWatchlistSymbolDisplay('symbol')}
                    />
                    <span className="wb-wlmenu-title">Symbol</span>
                  </label>
                  <label className="wb-wlmenu-row wb-wlmenu-checkbox-row">
                    <input
                      type="radio"
                      name="wb-watchlist-symbol-display"
                      checked={watchlistDisplaySettings.symbolDisplay === 'name'}
                      onChange={() => setWatchlistSymbolDisplay('name')}
                    />
                    <span className="wb-wlmenu-title">Name</span>
                  </label>
                </div>
              </>
            )}
          </div>
        </div>
        {/* Header row + list share one positioned box: the column-resize guide is
            measured against it, so it runs from the top of the header to the bottom
            of the list exactly as TV's does. */}
        <div className="wb-watchlist-table">
          {watchlistDisplaySettings.tableView && (
          <div className="wb-table-header" style={{ gridTemplateColumns: watchlistGridTemplate }}>
            <span className="wb-col-flag" aria-hidden="true" />
            <span className="wb-col-symbol">
              Symbol
              {renderColumnResizer('symbol')}
            </span>
            {watchlistColumns.last && (
              <span className="wb-col-num wb-col-last">
                Last
                {renderColumnResizer('last')}
              </span>
            )}
            {watchlistColumns.change && (
              <span className="wb-col-num wb-col-chg">
                Chg
                {renderColumnResizer('change')}
              </span>
            )}
            {watchlistColumns.changePercent && (
              <span className="wb-col-num wb-col-chgpct">
                Chg%
                {renderColumnResizer('changePercent')}
              </span>
            )}
            {watchlistColumns.volume && <span className="wb-col-num wb-col-vol">Vol</span>}
          </div>
          )}
          <div className="wb-watchlist-body" ref={watchlistBodyRef}>
            {activeWatchlistList.sections.map((section) => {
              const isRenamingSection = watchlistSectionRenamingId === section.id;
              return (
                <div className="wb-section-group" key={section.id}>
                  <button
                    type="button"
                    className="wb-section-row"
                    aria-expanded={!section.collapsed}
                    onClick={() => toggleWatchlistSectionCollapsed(section.id)}
                  >
                    <svg
                      viewBox="0 0 8 8"
                      width="8"
                      height="8"
                      aria-hidden="true"
                      className="wb-section-caret"
                      data-collapsed={section.collapsed ? 'true' : 'false'}
                    >
                      <path fill="currentColor" d="m0 2.17 4 3.21 4-3.2L7.06 1 4 3.46.94 1z" />
                    </svg>
                    {isRenamingSection ? (
                      <input
                        autoFocus
                        type="text"
                        className="wb-section-rename-input"
                        defaultValue={section.name}
                        onClick={(event) => event.stopPropagation()}
                        onBlur={(event) => commitWatchlistSectionRename(section.id, event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                          if (event.key === 'Escape') {
                            event.stopPropagation();
                            setWatchlistSectionRenamingId(null);
                          }
                        }}
                      />
                    ) : (
                      <span className="wb-section-label">{section.name}</span>
                    )}
                  </button>
                  {!section.collapsed &&
                    section.symbols.map((symbol) => {
                      const option = resolveWatchlistOption(symbol);
                      const quote = resolveWatchlistQuote(symbol);
                      const positive = (quote?.changePercent ?? 0) >= 0;
                      const toneClass = positive ? 'wb-up' : 'wb-down';
                      // Rows only carry the glyph when the exchange is *not* in its
                      // regular session — it explains a price that is standing still.
                      const rowSession = quote?.session;
                      const showRowSession = rowSession !== undefined && rowSession !== 'regular';
                      if (!watchlistDisplaySettings.tableView) {
                        return (
                          <div className="wb-row-wrap" key={symbol}>
                            <button
                              type="button"
                              className="wb-row wb-row-compact"
                              data-selected={symbol === activeSymbol ? 'true' : 'false'}
                              onClick={() => selectSymbolSearchOption(symbol)}
                            >
                              <span className="wb-row-compact-symbol">
                                {watchlistDisplaySettings.showLogo && (
                                  <SymbolLogo option={option} className="wb-row-logo" />
                                )}
                                <span className="wb-row-compact-textstack">
                                  <span className="wb-row-compact-ticker">
                                    {option.base}
                                    {showRowSession && <MarketSessionGlyph session={rowSession} />}
                                  </span>
                                  <span className="wb-row-compact-name">{option.name}</span>
                                </span>
                              </span>
                              <span className="wb-row-compact-pricestack">
                                <span className="wb-row-compact-last">
                                  <PriceFlash value={quote?.last ?? null}>
                                    {quote ? formatWbPrice(quote.last, symbol) : '—'}
                                  </PriceFlash>
                                </span>
                                <span className={`wb-row-compact-chgline ${toneClass}`}>
                                  {quote
                                    ? `${formatWbChange(quote.change, quote.last, false, symbol)} ${formatWbPercent(quote.changePercent)}`
                                    : '—'}
                                </span>
                              </span>
                            </button>
                            <button
                              type="button"
                              className="wb-row-remove"
                              aria-label={`Remove ${option.base} from ${activeWatchlistList.name}`}
                              onClick={() => removeSymbolFromActiveWatchlist(symbol)}
                            >
                              <WbIcon name="ot-trash" size={16} viewBox="0 0 18 18" />
                            </button>
                          </div>
                        );
                      }
                      return (
                        <div className="wb-row-wrap" key={symbol}>
                          <button
                            type="button"
                            className="wb-row"
                            data-selected={symbol === activeSymbol ? 'true' : 'false'}
                            style={{ gridTemplateColumns: watchlistGridTemplate }}
                            onClick={() => selectSymbolSearchOption(symbol)}
                          >
                            {/* The row is a grid whose first track is this 12px marker
                                cell — exactly one glyph wide, so the session badge costs
                                the symbol name no room. */}
                            <span className="wb-col-flag">
                              {showRowSession && <MarketSessionGlyph session={rowSession} />}
                            </span>
                            <span className="wb-col-symbol wb-row-symbol">
                              {watchlistDisplaySettings.showLogo && <SymbolLogo option={option} className="wb-row-logo" />}
                              <span className="wb-row-name">
                                {watchlistDisplaySettings.symbolDisplay === 'name' ? option.name : option.base}
                              </span>
                            </span>
                            {watchlistColumns.last && (
                              <span className="wb-col-num wb-col-last">
                                <PriceFlash value={quote?.last ?? null}>
                                  {quote ? formatWbPrice(quote.last, symbol) : '—'}
                                </PriceFlash>
                              </span>
                            )}
                            {watchlistColumns.change && (
                              <span className={`wb-col-num wb-col-chg ${toneClass}`}>
                                {quote ? formatWbChange(quote.change, quote.last, false, symbol) : '—'}
                              </span>
                            )}
                            {watchlistColumns.changePercent && (
                              <span className={`wb-col-num wb-col-chgpct ${toneClass}`}>
                                {quote ? formatWbPercent(quote.changePercent) : '—'}
                              </span>
                            )}
                            {watchlistColumns.volume && (
                              <span className="wb-col-num wb-col-vol">{quote ? formatWbCompact(quote.volume) : '—'}</span>
                            )}
                          </button>
                          <button
                            type="button"
                            className="wb-row-remove"
                            aria-label={`Remove ${option.base} from ${activeWatchlistList.name}`}
                            onClick={() => removeSymbolFromActiveWatchlist(symbol)}
                          >
                            <WbIcon name="ot-trash" size={16} viewBox="0 0 18 18" />
                          </button>
                        </div>
                      );
                    })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div
        className="wb-widgethandle"
        role="separator"
        aria-orientation="horizontal"
        onPointerDown={handleWatchlistSplitDrag}
      />
      <div className="wb-widget wb-details">
        <div className="wb-widget-header">
          <span className="wb-details-symbol">
            <SymbolLogo option={selectedSymbolOption} className="wb-details-logo" />
            <span className="wb-details-symbol-name">{selectedSymbolOption.base}</span>
          </span>
          <span className="wb-header-spacer" />
          <button type="button" className="wb-icon-button" aria-label="Advanced view">
            <WbIcon name="dt-grid" />
          </button>
          <button type="button" className="wb-icon-button" aria-label="Customize">
            <WbIcon name="dt-edit" />
          </button>
          <button type="button" className="wb-icon-button" aria-label="More">
            <WbIcon name="wl-dots" />
          </button>
        </div>
        <div className="wb-details-body">
          <div className="wb-details-name">
            {selectedSymbolOption.name}
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 18 18"
              width="18"
              height="18"
              aria-hidden="true"
              className="wb-details-link-icon"
            >
              <path
                fill="currentColor"
                d="M4.5 3C3.67 3 3 3.67 3 4.5v9c0 .83.67 1.5 1.5 1.5h9c.83 0 1.5-.67 1.5-1.5V10h-1v3.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-9c0-.28.22-.5.5-.5H8V3H4.5ZM11 4h2.3L9.14 8.15l.7.7L14 4.71V7h1V3h-4v1Z"
              />
            </svg>
            {' · '}
            {selectedSymbolOption.exchange}
          </div>
          <div className="wb-details-sector">{getSymbolMarketDescription(activeSymbol)}</div>
          <div className="wb-details-price-row">
            <span className="wb-details-price">
              <PriceFlash value={selectedQuote?.last ?? null}>
                {selectedQuote ? formatWbPrice(selectedQuote.last, activeSymbol) : '—'}
              </PriceFlash>
            </span>
            {(selectedSymbolOption.quote || selectedAssetDetails?.currency) && (
              <span className="wb-details-currency">
                {selectedSymbolOption.quote || selectedAssetDetails?.currency}
              </span>
            )}
            <span className={`wb-details-change ${(selectedQuote?.changePercent ?? 0) >= 0 ? 'wb-up' : 'wb-down'}`}>
              {selectedQuote ? formatWbChange(selectedQuote.change, selectedQuote.last, true, activeSymbol) : ''}{' '}
              {selectedQuote ? formatWbPercent(selectedQuote.changePercent, true) : ''}
            </span>
          </div>
          {selectedSessionQuote?.extendedPrice !== undefined &&
            (selectedSession === 'pre' || selectedSession === 'post') && (
              // TradingView's symbol header prints the extended session as a second
              // quote block under the regular one; same shape here. No session label
              // on this row — the status line right below it already names the
              // session, and next to it the price reads as the extended one.
              <div className="wb-details-session-row">
                <span
                  className={`wb-details-session-price ${
                    (selectedSessionQuote.extendedChange ?? 0) >= 0 ? 'wb-up' : 'wb-down'
                  }`}
                >
                  <PriceFlash value={selectedSessionQuote.extendedPrice ?? null}>
                    {formatWbPrice(selectedSessionQuote.extendedPrice, activeSymbol)}
                  </PriceFlash>
                </span>
                <span
                  className={`wb-details-session-change ${
                    (selectedSessionQuote.extendedChange ?? 0) >= 0 ? 'wb-up' : 'wb-down'
                  }`}
                >
                  {formatWbChange(
                    selectedSessionQuote.extendedChange ?? 0,
                    selectedSessionQuote.extendedPrice,
                    true,
                    activeSymbol,
                  )}{' '}
                  {formatWbPercent(selectedSessionQuote.extendedChangePercent ?? 0, true)}
                </span>
              </div>
            )}
          <div className="wb-details-status">
            {selectedSession ? (
              <MarketSessionGlyph session={selectedSession} />
            ) : (
              <span className="wb-details-status-dot" aria-hidden="true" />
            )}
            {selectedSession
              ? MARKET_SESSION_LABEL[selectedSession]
              : isSelectedIndex
                ? 'Market index'
                : getAssetStatusLabel(selectedAssetType)}
          </div>
          <div className="wb-details-stats-title">Market data</div>
          <div className="wb-details-stat-row">
            <span>{selectedAssetType === 'stock' || isSelectedIndex ? 'Day high' : '24h high'}</span>
            <span>{selectedQuote ? formatWbPrice(selectedQuote.high, activeSymbol) : '—'}</span>
          </div>
          <div className="wb-details-stat-row">
            <span>{selectedAssetType === 'stock' || isSelectedIndex ? 'Day low' : '24h low'}</span>
            <span>{selectedQuote ? formatWbPrice(selectedQuote.low, activeSymbol) : '—'}</span>
          </div>
          {(selectedAssetType === 'stock' || isSelectedIndex) && (
            <div className="wb-details-stat-row">
              <span>{getBaseVolumeLabel(activeSymbol, selectedSymbolOption)}</span>
              <span>{formatWbCompact(selectedQuote?.volume)}</span>
            </div>
          )}
          {!isSelectedIndex && <div className="wb-details-stats-title">{selectedAssetStandard.label}</div>}
          {!isSelectedIndex && selectedAssetStandard.fields.map((field) => {
            const providerValue = selectedAssetDetails?.fields[field.key];
            const fallbackValue = field.key === 'volume24h' ? selectedQuote?.quoteVolume : null;
            return (
              <div className="wb-details-stat-row" key={field.key}>
                <span>{field.label}</span>
                <span>{formatAssetDetailValue(field, providerValue ?? fallbackValue, selectedAssetDetails)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

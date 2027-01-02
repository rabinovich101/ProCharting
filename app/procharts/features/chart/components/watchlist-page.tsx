import {
  useLayoutEffect,
  useRef,
  type ChangeEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';

import {
  ASSET_DETAIL_STANDARDS,
  ASSET_DETAILS_VENUES,
  type AssetDetails,
  type AssetType,
} from '@/lib/assetDetails';
import { useDismissLayer } from '@/lib/useDismissLayer';
import {
  getSymbolVenue,
  isYahooFinanceVenue,
  stripExchangePrefix,
} from '@/features/chart/lib/symbol-venue';
import {
  WB_NO_VALUE,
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
import { fitMenuToViewport } from '@/features/chart/lib/menu-viewport-fit';
import type { WatchlistResizableColumn } from '@/features/chart/lib/use-widgetbar-resize-controller';
import type { WatchlistDropPosition } from '@/features/chart/lib/watchlist-symbols';
import type { SymbolSearchOption } from '@/features/chart/types/market';
import type {
  StockSessionQuote,
  WatchlistColumnSettings,
  WatchlistDisplaySettings,
  WatchlistList,
  WatchlistQuote,
} from '@/features/chart/types/watchlist';
import { Skeleton } from '@/components/ui/skeleton';
import { MetricsMenu } from '@/features/financials/components/metrics-menu';
import type { MetricsEntry } from '@/features/financials/types';
import { useLiveQuote } from '@/features/chart/lib/use-live-quotes';
import type { LiveQuoteStore } from '@/features/chart/lib/live-quote-store';
import { MARKET_SESSION_LABEL, MarketSessionGlyph, PriceFlash, type MarketSession } from './market-session';
import { WbPrice, WbValue } from './widgetbar-value';
import { SymbolLogo } from './symbol-logo';
import { SymbolPerformance, SymbolPerformancePending } from './symbol-performance';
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
  extendedChangePercent: 'Ext%',
  volume: 'Vol',
};

const getAssetStatusLabel = (assetType: AssetType) => {
  if (assetType === 'crypto') return '24/7 market';
  if (assetType === 'futures') return 'Contract trading';
  return 'Market open';
};

// Only the Yahoo venues and market breadth render this row (see selectedHasVolumeRow). On the
// Yahoo venues `option.base` is the ticker itself, so `Volume (${option.base})` only repeated
// the header (`Volume (^TNX)`). The fallthrough is now reached only by forex, whose row is not
// rendered.
const getBaseVolumeLabel = (symbol: string, option: SymbolSearchOption) =>
  getSymbolVenue(symbol) === 'expression'
    ? 'Expression volume'
    : getSymbolVenue(symbol) === 'stocks'
      ? 'Volume (shares)'
      : ['indices', 'breadth', 'commodities', 'bonds'].includes(getSymbolVenue(symbol))
        ? 'Volume'
      : `Volume (${option.base})`;

type WatchlistDragItem =
  | { kind: 'section'; sectionId: string }
  | { kind: 'symbol'; sectionId: string; symbol: string };

type WatchlistDropIndicator = WatchlistDropPosition | 'inside';

const WATCHLIST_REORDER_INSTRUCTIONS_ID = 'watchlist-reorder-instructions';

/** The menu opens this far under its trigger, as TradingView's does. */
const WATCHLIST_MENU_GAP_PX = 2;
const WATCHLIST_RECENT_LABEL_ID = 'wb-wlmenu-recent-label';

const pointerDropPosition = (event: ReactDragEvent<HTMLElement>): WatchlistDropPosition => {
  const bounds = event.currentTarget.getBoundingClientRect();
  return event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
};

type ResolveWatchlistQuote = (symbol: string, live?: WatchlistQuote) => WatchlistQuote | null;

/** Re-renders one row when its streamed quote moves, and nothing else. */
function LiveWatchlistQuote({
  store,
  symbol,
  resolveQuote,
  children,
}: {
  store: LiveQuoteStore;
  symbol: string;
  resolveQuote: ResolveWatchlistQuote;
  children: (quote: WatchlistQuote | null) => ReactNode;
}) {
  return children(resolveQuote(symbol, useLiveQuote(store, symbol)));
}

interface WatchlistPageProps {
  watchlistSyncStatus: string;
  retryWatchlistSync: () => void;
  watchlistReady: boolean;
  activeSymbol: string;
  activeWatchlistList: WatchlistList;
  assetDetailsBySymbol: Record<string, AssetDetails>;
  /** True while /api/asset-details has not answered for the charted symbol yet. */
  assetDetailsLoading: boolean;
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
  isAuthenticated: boolean;
  /** What the details header's Metrics menu offers for the active symbol; `null` disables it. */
  metricsEntry: MetricsEntry | null;
  /** The kind of the open Financials/Profile view, `null` while the chart shows. */
  financialsViewKind: MetricsEntry | null;
  openFinancialsView: (entry: MetricsEntry) => void;
  requestFinancialsSignIn: () => void;
  openWatchlistAdvancedView: () => void;
  openWatchlistNameDialog: (mode: 'rename' | 'create' | 'copy') => void;
  openWatchlistPicker: () => void;
  openWatchlistSymbolSearch: () => void;
  /** The lists opened last, newest first, at most five; the block is hidden when empty. */
  recentWatchlists: readonly WatchlistList[];
  selectRecentWatchlist: (id: string) => void;
  moveWatchlistSection: (
    sourceSectionId: string,
    targetSectionId: string,
    position: WatchlistDropPosition
  ) => boolean;
  moveWatchlistSymbol: (
    sourceSectionId: string,
    symbol: string,
    targetSectionId: string,
    targetSymbol: string | null,
    position: WatchlistDropPosition
  ) => boolean;
  removeSymbolFromActiveWatchlist: (symbol: string) => void;
  /** Never `undefined`: falls back to a venue-derived row so a saved symbol cannot vanish. */
  resolveWatchlistSymbolOption: (symbol: string) => SymbolSearchOption;
  /** `live` is the symbol's streamed quote, which outranks the polled one. */
  resolveWatchlistQuote: ResolveWatchlistQuote;
  liveQuotes: LiveQuoteStore;
  /** True while the poll that owns this symbol's venue has not answered yet. */
  isQuotePending: (symbol: string) => boolean;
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
 * details read-out for the active symbol below it. Owns no React state — every
 * durable setter comes down from `ChartWorkspace` so the chart's dirty gate still
 * sees a parent render. Native drag refs are visual-only (see
 * docs/architecture/chart-canvas.md "Chart Render Loop Contract").
 */
export function WatchlistPage({
  watchlistSyncStatus,
  retryWatchlistSync,
  watchlistReady,
  activeSymbol,
  activeWatchlistList,
  assetDetailsBySymbol,
  assetDetailsLoading,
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
  isAuthenticated,
  metricsEntry,
  financialsViewKind,
  openFinancialsView,
  requestFinancialsSignIn,
  openWatchlistAdvancedView,
  openWatchlistNameDialog,
  openWatchlistPicker,
  openWatchlistSymbolSearch,
  recentWatchlists,
  selectRecentWatchlist,
  moveWatchlistSection,
  moveWatchlistSymbol,
  removeSymbolFromActiveWatchlist,
  resolveWatchlistSymbolOption,
  resolveWatchlistQuote,
  liveQuotes,
  isQuotePending,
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
  // Both menus are dismissed by clicking their `.wb-menu-scrim`, which is pointer-only by
  // design -- a backdrop must not be a tab stop. Escape is the keyboard equivalent, and neither
  // menu had it: ChartWorkspace's `base` sweep clears `headerPanel`, `openMenu` and friends but
  // never `watchlistMenuOpen` / `watchlistSettingsMenuOpen`. `popup` rank means closing one of
  // these does not also run that sweep and disarm the active drawing tool.
  useDismissLayer({
    active: watchlistMenuOpen,
    priority: 'popup',
    onEscape: (event) => {
      event.preventDefault();
      closeWatchlistMenu();
    },
  });
  useDismissLayer({
    active: watchlistSettingsMenuOpen,
    priority: 'popup',
    onEscape: (event) => {
      event.preventDefault();
      closeWatchlistSettingsMenu();
    },
  });

  // The menu is `position: fixed`; its left and top (and a height, once it has to scroll) come
  // from the trigger's rect. Imperative DOM writes keep this component free of React state.
  const watchlistMenuAnchorRef = useRef<HTMLDivElement | null>(null);
  const watchlistMenuRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const anchor = watchlistMenuAnchorRef.current;
    const menu = watchlistMenuRef.current;
    if (!watchlistMenuOpen || !anchor || !menu) return;
    const place = () => {
      // Clearing the height collapses the scroller, which would reset a menu the user scrolled.
      const scrolled = menu.scrollTop;
      menu.style.height = '';
      const trigger = anchor.getBoundingClientRect();
      const fit = fitMenuToViewport({
        anchorLeft: trigger.left,
        anchorBottom: trigger.bottom,
        gap: WATCHLIST_MENU_GAP_PX,
        menuWidth: menu.offsetWidth,
        menuHeight: menu.offsetHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
      menu.style.left = `${fit.left}px`;
      menu.style.top = `${fit.top}px`;
      menu.style.height = fit.height === null ? '' : `${fit.height}px`;
      menu.scrollTop = scrolled;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [watchlistMenuOpen, recentWatchlists.length]);

  const selectedQuote = resolveWatchlistQuote(activeSymbol, useLiveQuote(liveQuotes, activeSymbol));
  const selectedQuotePending = isQuotePending(activeSymbol);
  // The relay quote is fresher than the snapshot poll, so it wins when both exist.
  const selectedSessionQuote = isYahooFinanceVenue(getSymbolVenue(activeSymbol))
    ? stockSessions[stripExchangePrefix(activeSymbol)]
    : undefined;
  const selectedSession: MarketSession | undefined =
    selectedSessionQuote?.session ??
    (isYahooFinanceVenue(getSymbolVenue(activeSymbol)) ? selectedQuote?.session : undefined);
  const selectedAssetDetails = assetDetailsBySymbol[activeSymbol] ?? null;
  // A provider row is pending until the details fetch settles, but a quote-backed
  // fallback (24h volume) is only pending while the quote poll is still out.
  const assetDetailsPending = assetDetailsLoading && !selectedAssetDetails;
  // Sector and industry, joined only between two present values so a half-classified instrument
  // never shows a dangling separator. Null when the directory carries no classification for this
  // symbol -- crypto, forex, futures and anything it does not list -- and the line then keeps the
  // per-asset-class description it has always shown (design/DESIGN.md § Symbol classification).
  const selectedClassification =
    [selectedAssetDetails?.classification?.sector, selectedAssetDetails?.classification?.industry]
      .filter((part): part is string => Boolean(part))
      .join(' · ') || null;
  const isSelectedIndex =
    getSymbolVenue(activeSymbol) === 'indices' || getSymbolVenue(activeSymbol) === 'breadth';
  const selectedAssetType = getSymbolAssetType(activeSymbol);
  const selectedAssetStandard = ASSET_DETAIL_STANDARDS[selectedAssetType];
  // The key-stats band exists only where a provider can fill it. Elsewhere it would be a
  // heading over a column of em dashes, so the details stop at Market data, as TradingView's
  // do for a currency pair.
  const hasKeyStats = ASSET_DETAILS_VENUES.has(getSymbolVenue(activeSymbol));
  // Forex is the one venue where no instrument publishes volume, so its row is absent rather
  // than a permanent em dash. Bonds and indices keep the row: each mixes instruments with and
  // without volume (ZN=F and ^TNX, ^GSPC and ^VIX), and the snapshot's null dashes the figure.
  const selectedHasVolumeRow =
    (selectedAssetType === 'stock' || isSelectedIndex) && getSymbolVenue(activeSymbol) !== 'forex';
  const resolveWatchlistOption = resolveWatchlistSymbolOption;
  const { columns: watchlistColumns, columnWidths } = watchlistDisplaySettings;
  const visibleColumns = visibleWatchlistColumns(watchlistColumns);
  const watchlistGridTemplate = buildWatchlistGridTemplate(watchlistColumns, columnWidths);
  // The high-frequency native drag session is visual-only and deliberately stays
  // out of React state. A completed drop is the sole durable mutation, delegated
  // to ChartWorkspace so persistence and the chart dirty gate keep one owner.
  const dragItemRef = useRef<WatchlistDragItem | null>(null);
  const dragSourceRef = useRef<HTMLElement | null>(null);
  const dropTargetRef = useRef<HTMLElement | null>(null);
  const orderAnnouncementRef = useRef<HTMLSpanElement | null>(null);

  const clearDropIndicator = () => {
    dropTargetRef.current?.removeAttribute('data-drop-position');
    dropTargetRef.current = null;
  };

  const resetDragSession = () => {
    clearDropIndicator();
    dragSourceRef.current?.removeAttribute('data-dragging');
    dragSourceRef.current = null;
    dragItemRef.current = null;
  };

  const showDropIndicator = (target: HTMLElement, position: WatchlistDropIndicator) => {
    if (dropTargetRef.current === target && target.dataset.dropPosition === position) return;
    clearDropIndicator();
    target.dataset.dropPosition = position;
    dropTargetRef.current = target;
  };

  const beginDrag = (event: ReactDragEvent<HTMLElement>, item: WatchlistDragItem) => {
    if (item.kind === 'symbol' && event.target instanceof Element && event.target.closest('.wb-row-remove')) {
      event.preventDefault();
      return;
    }
    dragItemRef.current = item;
    dragSourceRef.current = event.currentTarget;
    event.currentTarget.dataset.dragging = 'true';
    event.dataTransfer.effectAllowed = 'move';
    // Firefox requires at least one data item before it will start a native drag.
    event.dataTransfer.setData('text/plain', item.kind);
  };

  const handleSectionDragOver = (event: ReactDragEvent<HTMLElement>, targetSectionId: string) => {
    const item = dragItemRef.current;
    if (!item || (item.kind === 'section' && item.sectionId === targetSectionId)) {
      clearDropIndicator();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    const indicatorTarget =
      item.kind === 'section'
        ? event.currentTarget.closest<HTMLElement>('.wb-section-group') ?? event.currentTarget
        : event.currentTarget;
    showDropIndicator(indicatorTarget, item.kind === 'section' ? pointerDropPosition(event) : 'inside');
  };

  const handleSectionDrop = (event: ReactDragEvent<HTMLElement>, targetSectionId: string) => {
    const item = dragItemRef.current;
    if (!item) return;
    event.preventDefault();
    event.stopPropagation();
    const indicator = dropTargetRef.current?.dataset.dropPosition;
    resetDragSession();
    if (item.kind === 'section') {
      if (item.sectionId !== targetSectionId) {
        moveWatchlistSection(
          item.sectionId,
          targetSectionId,
          indicator === 'after' ? 'after' : 'before'
        );
      }
      return;
    }
    moveWatchlistSymbol(item.sectionId, item.symbol, targetSectionId, null, 'after');
  };

  const handleSymbolDragOver = (event: ReactDragEvent<HTMLElement>, targetSymbol: string) => {
    const item = dragItemRef.current;
    if (!item || item.kind !== 'symbol' || item.symbol === targetSymbol) {
      clearDropIndicator();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    showDropIndicator(event.currentTarget, pointerDropPosition(event));
  };

  const handleSymbolDrop = (
    event: ReactDragEvent<HTMLElement>,
    targetSectionId: string,
    targetSymbol: string
  ) => {
    const item = dragItemRef.current;
    if (!item || item.kind !== 'symbol' || item.symbol === targetSymbol) return;
    event.preventDefault();
    event.stopPropagation();
    const position = event.currentTarget.dataset.dropPosition === 'after' ? 'after' : 'before';
    resetDragSession();
    moveWatchlistSymbol(item.sectionId, item.symbol, targetSectionId, targetSymbol, position);
  };

  const announceOrderChange = (message: string, symbolToFocus?: string) => {
    const announcement = orderAnnouncementRef.current;
    if (announcement) announcement.textContent = '';
    requestAnimationFrame(() => {
      if (symbolToFocus) {
        const movedRow = Array.from(
          watchlistBodyRef.current?.querySelectorAll<HTMLElement>('[data-watchlist-symbol]') ?? []
        ).find((row) => row.dataset.watchlistSymbol === symbolToFocus);
        movedRow?.querySelector<HTMLButtonElement>('.wb-row')?.focus();
      }
      if (orderAnnouncementRef.current) orderAnnouncementRef.current.textContent = message;
    });
  };

  const handleSectionReorderKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    sectionIndex: number
  ) => {
    if (event.target !== event.currentTarget || !event.altKey) return;
    const offset = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (offset === 0) return;
    event.preventDefault();
    event.stopPropagation();

    const section = activeWatchlistList.sections[sectionIndex];
    const targetSection = activeWatchlistList.sections[sectionIndex + offset];
    if (!section || !targetSection) {
      if (section) announceOrderChange(`${section.name} is already at the ${offset < 0 ? 'top' : 'bottom'}.`);
      return;
    }

    if (moveWatchlistSection(section.id, targetSection.id, offset < 0 ? 'before' : 'after')) {
      announceOrderChange(
        `Moved ${section.name} to position ${sectionIndex + offset + 1} of ${activeWatchlistList.sections.length}.`
      );
    }
  };

  const handleSymbolReorderKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    sectionIndex: number,
    symbolIndex: number,
    symbol: string,
    label: string
  ) => {
    if (!event.altKey) return;
    const offset = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (offset === 0) return;
    event.preventDefault();
    event.stopPropagation();

    const section = activeWatchlistList.sections[sectionIndex];
    if (!section) return;

    let targetSection = section;
    let targetSymbol: string | null = null;
    let position: WatchlistDropPosition = 'after';
    let finalIndex = symbolIndex;

    if (offset < 0 && symbolIndex > 0) {
      targetSymbol = section.symbols[symbolIndex - 1] ?? null;
      position = 'before';
      finalIndex = symbolIndex - 1;
    } else if (offset > 0 && symbolIndex < section.symbols.length - 1) {
      targetSymbol = section.symbols[symbolIndex + 1] ?? null;
      position = 'after';
      finalIndex = symbolIndex + 1;
    } else {
      const adjacentSection = activeWatchlistList.sections[sectionIndex + offset];
      if (!adjacentSection) {
        announceOrderChange(`${label} is already at the ${offset < 0 ? 'top' : 'bottom'} of the list.`);
        return;
      }
      targetSection = adjacentSection;
      if (offset < 0) {
        finalIndex = adjacentSection.symbols.length;
      } else {
        targetSymbol = adjacentSection.symbols[0] ?? null;
        position = targetSymbol ? 'before' : 'after';
        finalIndex = 0;
      }
    }

    if (moveWatchlistSymbol(section.id, symbol, targetSection.id, targetSymbol, position)) {
      announceOrderChange(
        `Moved ${label} to ${targetSection.name}, position ${finalIndex + 1}.`,
        symbol
      );
    }
  };
  // One draggable divider per column boundary. The last visible column has no boundary
  // of its own, only the table's edge, so it gets no handle (DESIGN.md § Column resizer).
  // It counterweights numeric dividers; Symbol instead counterweights the first numeric
  // column. Each handle hangs off its cell's right edge, tracking the grid even when the
  // columns outgrow a narrow panel and the track widths stop adding up to it.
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
          <div className="wb-watchlists-menu-anchor" ref={watchlistMenuAnchorRef}>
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
                <div
                  ref={watchlistMenuRef}
                  className="wb-wlmenu wb-wlmenu--watchlists"
                  role="menu"
                  aria-label="Watchlist actions"
                >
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
                  {recentWatchlists.length > 0 && (
                    <>
                      <div className="wb-wlmenu-divider" role="separator" />
                      <div role="group" aria-labelledby={WATCHLIST_RECENT_LABEL_ID}>
                        <span id={WATCHLIST_RECENT_LABEL_ID} className="wb-wlmenu-recent-label">
                          Recently used
                        </span>
                        {recentWatchlists.map((list) => {
                          const isCurrent = list.id === activeWatchlistList.id;
                          return (
                            <button
                              key={list.id}
                              type="button"
                              className="wb-wlmenu-row wb-wlmenu-recent-row"
                              role="menuitemradio"
                              aria-checked={isCurrent}
                              data-current={isCurrent}
                              title={list.name}
                              onClick={() => selectRecentWatchlist(list.id)}
                            >
                              <span className="wb-wlmenu-title">{list.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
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
                      checked={watchlistDisplaySettings.columns.extendedChangePercent}
                      onChange={() => toggleWatchlistColumn('extendedChangePercent')}
                    />
                    {/* Abbreviated: the full "Extended hours change %" measures 170px
                        against the 210px menu's 162px text column and would ellipsize. */}
                    <span className="wb-wlmenu-title">Ext. hours change %</span>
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
        {(!watchlistReady || watchlistSyncStatus) && (
          <div className="wb-wlmenu-section-label" role="status">
            {watchlistSyncStatus || 'Loading watchlists…'}
            {watchlistSyncStatus && (
              <button type="button" className="wb-title-button" onClick={retryWatchlistSync}>
                Retry
              </button>
            )}
          </div>
        )}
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
            {watchlistColumns.extendedChangePercent && (
              <span className="wb-col-num wb-col-extpct">
                Ext%
                {renderColumnResizer('extendedChangePercent')}
              </span>
            )}
            {watchlistColumns.volume && <span className="wb-col-num wb-col-vol">Vol</span>}
          </div>
          )}
          <span id={WATCHLIST_REORDER_INSTRUCTIONS_ID} className="sr-only">
            Drag to reorder. Keyboard users can press Alt plus Arrow Up or Arrow Down.
          </span>
          <span ref={orderAnnouncementRef} className="sr-only" aria-live="polite" aria-atomic="true" />
          <div
            className="wb-watchlist-body"
            ref={watchlistBodyRef}
            onDragOver={(event) => {
              if (event.target === event.currentTarget) clearDropIndicator();
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) clearDropIndicator();
            }}
          >
            {activeWatchlistList.sections.map((section, sectionIndex) => {
              const isRenamingSection = watchlistSectionRenamingId === section.id;
              return (
                <div className="wb-section-group" data-watchlist-section-id={section.id} key={section.id}>
                  <button
                    type="button"
                    className="wb-section-row"
                    aria-expanded={!section.collapsed}
                    aria-describedby={WATCHLIST_REORDER_INSTRUCTIONS_ID}
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                    data-watchlist-section-id={section.id}
                    draggable={!isRenamingSection}
                    title="Drag to reorder section"
                    onDragStart={(event) => beginDrag(event, { kind: 'section', sectionId: section.id })}
                    onDragOver={(event) => handleSectionDragOver(event, section.id)}
                    onDrop={(event) => handleSectionDrop(event, section.id)}
                    onDragEnd={resetDragSession}
                    onKeyDown={(event) => handleSectionReorderKeyDown(event, sectionIndex)}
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
                    section.symbols.map((symbol, symbolIndex) => (
                    <LiveWatchlistQuote
                      key={symbol}
                      store={liveQuotes}
                      symbol={symbol}
                      resolveQuote={resolveWatchlistQuote}
                    >
                    {(quote) => {
                      const option = resolveWatchlistOption(symbol);
                      const quotePending = isQuotePending(symbol);
                      const positive = (quote?.changePercent ?? 0) >= 0;
                      const toneClass = positive ? 'wb-up' : 'wb-down';
                      // The extended move can run against the regular session, so it
                      // takes its own sign — never the row's. Where there is no extended
                      // market at all it takes neither tone: unlike Last, whose dash is
                      // transient, this one is permanent for crypto and for every regular
                      // session, and full-strength ink on that many rows reads as an alarm.
                      const extendedToneClass =
                        quote?.extendedChangePercent === undefined
                          ? 'wb-none'
                          : quote.extendedChangePercent >= 0
                            ? 'wb-up'
                            : 'wb-down';
                      // Rows only carry the glyph when the exchange is *not* in its
                      // regular session — it explains a price that is standing still.
                      const rowSession = quote?.session;
                      const showRowSession = rowSession !== undefined && rowSession !== 'regular';
                      const rowDragProps = {
                        draggable: true,
                        'data-watchlist-section-id': section.id,
                        'data-watchlist-symbol': symbol,
                        title: `Drag ${option.base} to reorder`,
                        onDragStart: (event: ReactDragEvent<HTMLDivElement>) =>
                          beginDrag(event, { kind: 'symbol', sectionId: section.id, symbol }),
                        onDragOver: (event: ReactDragEvent<HTMLDivElement>) => handleSymbolDragOver(event, symbol),
                        onDrop: (event: ReactDragEvent<HTMLDivElement>) =>
                          handleSymbolDrop(event, section.id, symbol),
                        onDragEnd: resetDragSession,
                      };
                      const rowButtonReorderProps = {
                        'aria-describedby': WATCHLIST_REORDER_INSTRUCTIONS_ID,
                        'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
                        onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) =>
                          handleSymbolReorderKeyDown(
                            event,
                            sectionIndex,
                            symbolIndex,
                            symbol,
                            option.base
                          ),
                      };
                      if (!watchlistDisplaySettings.tableView) {
                        return (
                          <div className="wb-row-wrap" {...rowDragProps}>
                            <button
                              type="button"
                              className="wb-row wb-row-compact"
                              {...rowButtonReorderProps}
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
                                  <WbPrice pending={quotePending} width={62} quote={quote} symbol={symbol} />
                                </span>
                                <span className={`wb-row-compact-chgline ${toneClass}`}>
                                  <WbValue pending={quotePending} width={84}>
                                    {quote
                                      ? `${formatWbChange(quote.change, quote.last, false, symbol)} ${formatWbPercent(quote.changePercent)}`
                                      : WB_NO_VALUE}
                                  </WbValue>
                                </span>
                              </span>
                            </button>
                            <button
                              type="button"
                              className="wb-row-remove"
                              draggable={false}
                              aria-label={`Remove ${option.base} from ${activeWatchlistList.name}`}
                              onClick={() => removeSymbolFromActiveWatchlist(symbol)}
                            >
                              <WbIcon name="ot-trash" size={16} viewBox="0 0 18 18" />
                            </button>
                          </div>
                        );
                      }
                      return (
                        <div className="wb-row-wrap" {...rowDragProps}>
                          <button
                            type="button"
                            className="wb-row"
                            {...rowButtonReorderProps}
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
                                <WbPrice pending={quotePending} width={54} quote={quote} symbol={symbol} />
                              </span>
                            )}
                            {watchlistColumns.change && (
                              <span className={`wb-col-num wb-col-chg ${toneClass}`}>
                                <WbValue pending={quotePending} width={40}>
                                  {quote ? formatWbChange(quote.change, quote.last, false, symbol) : WB_NO_VALUE}
                                </WbValue>
                              </span>
                            )}
                            {watchlistColumns.changePercent && (
                              <span className={`wb-col-num wb-col-chgpct ${toneClass}`}>
                                <WbValue pending={quotePending} width={44}>
                                  {quote ? formatWbPercent(quote.changePercent) : WB_NO_VALUE}
                                </WbValue>
                              </span>
                            )}
                            {watchlistColumns.extendedChangePercent && (
                              <span className={`wb-col-num wb-col-extpct ${extendedToneClass}`}>
                                <WbValue pending={quotePending} width={44}>
                                  {quote?.extendedChangePercent !== undefined
                                    ? formatWbPercent(quote.extendedChangePercent)
                                    : WB_NO_VALUE}
                                </WbValue>
                              </span>
                            )}
                            {watchlistColumns.volume && (
                              <span className="wb-col-num wb-col-vol">
                                <WbValue pending={quotePending} width={48}>
                                  {quote ? formatWbCompact(quote.volume) : WB_NO_VALUE}
                                </WbValue>
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            className="wb-row-remove"
                            draggable={false}
                            aria-label={`Remove ${option.base} from ${activeWatchlistList.name}`}
                            onClick={() => removeSymbolFromActiveWatchlist(symbol)}
                          >
                            <WbIcon name="ot-trash" size={16} viewBox="0 0 18 18" />
                          </button>
                        </div>
                      );
                    }}
                    </LiveWatchlistQuote>
                    ))}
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
          <MetricsMenu
            key={activeSymbol}
            entry={metricsEntry}
            openViewKind={financialsViewKind}
            signedIn={isAuthenticated}
            onOpenView={openFinancialsView}
            onRequestSignIn={requestFinancialsSignIn}
          />
          <button
            type="button"
            className="wb-icon-button"
            aria-label="Customize (coming soon)"
            title="Customize — coming soon"
            disabled
          >
            <WbIcon name="dt-edit" />
          </button>
          <button
            type="button"
            className="wb-icon-button"
            aria-label="More options (coming soon)"
            title="More options — coming soon"
            disabled
          >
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
          <div className="wb-details-sector">
            {assetDetailsPending ? (
              // Skeleton rather than the fallback text: printing the per-asset-class constant first
              // and swapping it for the real sector a beat later reads as the panel correcting a
              // mistake. The width is the caller's, so the block does not reflow when it lands.
              <Skeleton variant="text" width={210} height={11} />
            ) : (
              selectedClassification ?? getSymbolMarketDescription(activeSymbol)
            )}
          </div>
          <div className="wb-details-price-row">
            <span className="wb-details-price">
              <WbPrice
                key={activeSymbol}
                pending={selectedQuotePending}
                width={116}
                quote={selectedQuote}
                symbol={activeSymbol}
              />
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
                <span className="wb-details-session-price">
                  <PriceFlash
                    key={activeSymbol}
                    value={selectedSessionQuote.extendedPrice}
                    text={formatWbPrice(selectedSessionQuote.extendedPrice, activeSymbol)}
                  />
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
            <span>
              <WbValue pending={selectedQuotePending} width={64}>
                {selectedQuote ? formatWbPrice(selectedQuote.high, activeSymbol) : WB_NO_VALUE}
              </WbValue>
            </span>
          </div>
          <div className="wb-details-stat-row">
            <span>{selectedAssetType === 'stock' || isSelectedIndex ? 'Day low' : '24h low'}</span>
            <span>
              <WbValue pending={selectedQuotePending} width={64}>
                {selectedQuote ? formatWbPrice(selectedQuote.low, activeSymbol) : WB_NO_VALUE}
              </WbValue>
            </span>
          </div>
          {selectedHasVolumeRow && (
            <div className="wb-details-stat-row">
              <span>{getBaseVolumeLabel(activeSymbol, selectedSymbolOption)}</span>
              <span>
                <WbValue pending={selectedQuotePending} width={70}>
                  {formatWbCompact(selectedQuote?.volume)}
                </WbValue>
              </span>
            </div>
          )}
          {hasKeyStats && <div className="wb-details-stats-title">{selectedAssetStandard.label}</div>}
          {hasKeyStats && selectedAssetStandard.fields.map((field) => {
            const providerValue = selectedAssetDetails?.fields[field.key];
            const fallbackValue = field.key === 'volume24h' ? selectedQuote?.quoteVolume : null;
            return (
              <div className="wb-details-stat-row" key={field.key}>
                <span>{field.label}</span>
                <span>
                  <WbValue pending={assetDetailsPending} width={78}>
                    {formatAssetDetailValue(field, providerValue ?? fallbackValue, selectedAssetDetails)}
                  </WbValue>
                </span>
              </div>
            );
          })}
          {selectedAssetDetails?.performance ? (
            // Keyed by symbol so the Price | Total choice starts on Price for every symbol.
            <SymbolPerformance key={activeSymbol} performance={selectedAssetDetails.performance} />
          ) : (
            // Only the stocks venue's details can carry performance; anywhere else a skeleton
            // would promise a block that never lands.
            assetDetailsPending &&
            getSymbolVenue(activeSymbol) === 'stocks' && <SymbolPerformancePending />
          )}
        </div>
      </div>
    </div>
  );
}

'use client';

import dynamic from 'next/dynamic';
import {
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  type TouchEvent as ReactTouchEvent,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronLeft, ChevronRight, Minus, Plus, RotateCcw, Settings } from 'lucide-react';
import { DeleteIndicatorDialog } from '@/features/indicators/components/DeleteIndicatorDialog';
import type {
  PublishIndicatorRequest,
  SharedProScriptIndicator,
} from '@/lib/sharedIndicators';
import type { ActiveIndicator } from '@/lib/indicators';
import type { TradingHours } from '@/lib/trading-hours';
import { paneCanShowExtendedHours } from '@/features/chart/lib/extended-hours';
import {
  PRICE_PANE_STACK_ID,
  getPaneStackGridTemplateRows,
  getPaneTimeScaleBottomOffset,
  orderPaneStackSizes,
  type ChartPaneStackSize,
} from '@/lib/paneStackSizes';
import { formatPriceToBarRatio, getPriceToBarRatio } from '@/features/chart/lib/price-scale';
import { formatPrice, getPriceDecimals } from '@/features/chart/lib/price-format';
import type { ChartLayoutOption, LayoutCellSpec } from '@/features/chart/lib/chart-layout-options';
import { PRICE_SCALE_MODE_OPTIONS } from '@/features/chart/data/price-scale-options';
import type { StateUpdate, CursorToolId } from '@/features/chart/state/chart-workspace-store';
import type { DrawingToolId } from '@/features/chart/types/drawing-tools';
import type { Candle, SymbolSearchOption } from '@/features/chart/types/market';
import type { FinancialsViewProps } from '@/features/financials/types';
import type {
  ChartSettingsState,
  PaneHoverState,
  PriceRange,
  PriceScaleAppearance,
  PriceScaleAppearanceToggle,
  PriceScaleMode,
  ViewRange,
} from '@/features/chart/types/rendering';
import { Skeleton } from '@/components/ui/skeleton';
import { ChartPane } from './chart-pane';
import { SessionSwitch } from './session-switch';
import { ChartContextMenu, type ChartContextMenuState } from './chart-context-menu';
import { PaneControls } from './pane-controls';

// Both overlays are interaction-only and remain gated at their render sites, so
// their chunks are fetched only when a visitor opens the corresponding surface.
// Which is also why they need a `loading` fallback: the click that opens them is
// the same click that starts the download, and without one the surface renders
// nothing until the chunk lands — the open reads as a dropped click.
const DockSkeleton = () => (
  <div className="chart-dock-skeleton" aria-busy="true">
    <Skeleton variant="text" width={132} height={11} />
    <Skeleton height="100%" />
    <span className="sr-only" role="status">
      Loading
    </span>
  </div>
);

const StrategyLab = dynamic(
  () => import('@/features/strategy/components/StrategyLab').then((module) => module.StrategyLab),
  { ssr: false, loading: DockSkeleton },
);
const IndicatorEditorDialog = dynamic(
  () =>
    import('@/features/indicators/components/IndicatorEditorDialog').then(
      (module) => module.IndicatorEditorDialog,
    ),
  { ssr: false, loading: DockSkeleton },
);

/** The gallery's loading tab bar: the round search button and six tab pills (financials-view.html). */
const FINANCIALS_FALLBACK_PILL_WIDTHS = [100, 115, 99, 104, 95, 105];

/**
 * The Financials view's frame while its chunk downloads: the view's own frame and tab bar classes
 * with skeleton pills. Every class is styled in globals.css, so it never waits on the chunk.
 */
const FinancialsViewFallback = () => (
  <section className="fin-view" aria-busy="true">
    <div className="fin-tabbar">
      <Skeleton variant="circle" width={34} height={34} />
      <span className="fin-tabbar-divider" aria-hidden="true" />
      <div className="fin-view-fallback-pills">
        {FINANCIALS_FALLBACK_PILL_WIDTHS.map((width, index) => (
          <Skeleton key={index} variant="text" width={width} height={34} />
        ))}
      </div>
    </div>
    <span className="sr-only" role="status">
      Loading financials
    </span>
  </section>
);

// Opened from the details header's Metrics menu, so most visitors never download it.
const FinancialsView = dynamic(
  () =>
    import('@/features/financials/components/financials-view').then(
      (module) => module.FinancialsView,
    ),
  { ssr: false, loading: FinancialsViewFallback },
);


const CHART_NAVIGATION_ZOOM_FACTOR = 0.8;
const TOUCH_CONTEXT_MENU_GRACE_MS = 750;
const PRICE_SCALE_LABEL_OPTIONS: ReadonlyArray<{
  key: PriceScaleAppearanceToggle | null;
  label: string;
  requiresPreviousClose?: boolean;
}> = [
  { key: 'showSymbolNameLabel', label: 'Symbol name label' },
  { key: 'showLastPriceLabel', label: 'Symbol last price label' },
  {
    key: 'showPreviousCloseLabel',
    label: 'Symbol previous day close price label',
    requiresPreviousClose: true,
  },
  { key: null, label: 'Pre/post/night market price label' },
  { key: 'showHighLowLabels', label: 'High and low price labels' },
  { key: null, label: 'Bid and ask labels' },
  { key: 'showCountdown', label: 'Countdown to bar close' },
  { key: 'avoidLabelOverlap', label: 'No overlapping labels' },
];
const PRICE_SCALE_LINE_OPTIONS: ReadonlyArray<{
  key: PriceScaleAppearanceToggle | null;
  label: string;
  requiresPreviousClose?: boolean;
}> = [
  { key: 'showLastPriceLine', label: 'Price line' },
  {
    key: 'showPreviousCloseLine',
    label: 'Previous day close price line',
    requiresPreviousClose: true,
  },
  { key: null, label: 'Pre/post/night market price line' },
  { key: 'showHighLowLines', label: 'High and low price lines' },
  { key: null, label: 'Bid and ask lines' },
];

interface ChartStagePane {
  candles: Candle[];
  dragMode: string;
  invertPriceScale: boolean;
  lockedPriceToBarRatio: number | null;
  manualPriceRange: PriceRange | null;
  priceScaleAppearance: PriceScaleAppearance;
  priceScaleMode: PriceScaleMode;
  scalePriceChartOnly: boolean;
  symbol: string;
  timeframe: string;
  tradingHours: TradingHours;
  viewRange: ViewRange;
}

interface ChartStageDrawingDragState {
  mode: string;
  paneIndex: number;
}

interface ChartStageFloatingMenuPlacement {
  paneIndex: number;
  left: number;
  top: number;
  maxHeight: number;
  compact?: boolean;
}

interface ChartStageIndicatorSurfaceTarget {
  indicatorId: string;
  isLast: boolean;
}

interface ChartStageProps<TPane extends ChartStagePane> {
  /** The signed-in account; a new account remounts the Financials view and its data chain. */
  accountId: string | null;
  activeDrawingTool: DrawingToolId | null;
  activePane: TPane;
  activePaneIndex: number;
  canvasRefs: RefObject<(HTMLCanvasElement | null)[]>;
  chartSettings: ChartSettingsState;
  closeIndicatorEditor: () => void;
  closeScaleSettingsMenu: (paneIndex: number, restoreFocus?: boolean) => void;
  closeScaleSettingsSubmenu: (paneIndex: number, submenu: 'labels' | 'lines') => void;
  cursorTool: CursorToolId;
  displayPanes: TPane[];
  drawingDragRef: Readonly<{ current: ChartStageDrawingDragState }>;
  /**
   * Set while the Financials view covers the analysis area (grid columns 1-2). The rail and the
   * panes stay mounted under it, hidden and inert, so their canvases keep their size.
   */
  financialsView: FinancialsViewProps | null;
  formatSymbol: (symbol: string, options?: readonly SymbolSearchOption[]) => string;
  getCanvasCursor: (paneIndex: number, pane: TPane) => string;
  getCollapsedPaneRowIds: (paneIndex: number) => ReadonlySet<string>;
  getCurrentPriceRange: (paneIndex: number, indicatorId?: string | null) => PriceRange | null;
  getCursorToolCanvasCursor: () => string;
  getIndicatorLegendName: (
    indicator: ActiveIndicator,
    symbol: string,
    chartTimeframe?: string,
  ) => string;
  getIndicatorPaneDrawingCount: (paneIndex: number, indicatorId: string) => number;
  getPaneDrawingCount: (paneIndex: number) => number;
  getPaneIndicatorCount: (paneIndex: number) => number;
  getPaneHoverState: (paneIndex: number) => PaneHoverState;
  getPaneStackRowOrder: (paneIndex: number) => readonly string[];
  getPaneStackSizes: (paneIndex: number) => ChartPaneStackSize[];
  getPaneTimeScaleOwnerRowId: (paneIndex: number) => string;
  /** The previous close a pane's line and label read; the menu offers them only when it exists. */
  getPanePreviousClose: (pane: TPane) => number | null;
  getSelectedDrawingStateLabel: (paneIndex: number) => string;
  getValidMaximizedPaneRowId: (paneIndex: number) => string | null;
  getVisibleOscillatorIndicatorsForPane: (paneIndex: number) => ActiveIndicator[];
  handleIndicatorPaneMouseLeave: (
    paneIndex: number,
    event: ReactMouseEvent<HTMLCanvasElement>,
  ) => void;
  handleIndicatorPaneMouseMove: (
    paneIndex: number,
    indicatorId: string,
    isLastIndicatorPane: boolean,
    event: ReactMouseEvent<HTMLCanvasElement>,
  ) => void;
  handleIndicatorPaneResizeStart: (
    paneIndex: number,
    beforeRowId: string,
    afterRowId: string,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => void;
  handleMouseDown: (
    paneIndex: number,
    event: ReactMouseEvent<HTMLCanvasElement>,
    surface?: ChartStageIndicatorSurfaceTarget | null,
  ) => void;
  handleMouseLeave: (paneIndex: number, event: ReactMouseEvent<HTMLCanvasElement>) => void;
  handleMouseMove: (
    paneIndex: number,
    event: ReactMouseEvent<HTMLCanvasElement>,
    surface?: ChartStageIndicatorSurfaceTarget | null,
  ) => void;
  handleMouseUp: () => void;
  handlePaneRowDoubleClick: (
    paneIndex: number,
    rowId: string,
    event: ReactMouseEvent<HTMLDivElement>,
  ) => void;
  handleScaleSettingsMenuKeyDown: (
    paneIndex: number,
    event: ReactKeyboardEvent<HTMLDivElement>,
  ) => void;
  handleScaleSettingsSubmenuKeyDown: (
    paneIndex: number,
    submenu: 'labels' | 'lines',
    event: ReactKeyboardEvent<HTMLDivElement>,
  ) => void;
  handleTouchCancel: (paneIndex: number, event: ReactTouchEvent<HTMLCanvasElement>) => void;
  handleTouchEnd: (paneIndex: number, event: ReactTouchEvent<HTMLCanvasElement>) => void;
  handleTouchMove: (paneIndex: number, event: ReactTouchEvent<HTMLCanvasElement>) => void;
  handleTouchStart: (paneIndex: number, event: ReactTouchEvent<HTMLCanvasElement>) => void;
  indicatorEditorOpen: boolean;
  /** The published study the editor is rewriting; null when publishing a new one. */
  editingProScriptIndicator: SharedProScriptIndicator | null;
  /** The published study awaiting its delete confirmation; null while none is. */
  deletingProScriptIndicator: SharedProScriptIndicator | null;
  cancelProScriptIndicatorDelete: () => void;
  confirmProScriptIndicatorDelete: () => Promise<void>;
  indicatorPaneRowRefs: RefObject<Record<string, HTMLDivElement | null>[]>;
  indicatorPaneStackRefs: RefObject<(HTMLDivElement | null)[]>;
  legendRenderVersion: number;
  movePaneRow: (paneIndex: number, rowId: string, direction: -1 | 1) => void;
  movePriceScale: (paneIndex: number) => void;
  openChartAlert: (paneIndex: number, price: number) => void;
  openChartObjectTree: (paneIndex: number) => void;
  openChartSettings: (paneIndex: number) => void;
  openChartTableView: (paneIndex: number) => void;
  openChartTemplateSave: (paneIndex: number) => void;
  openChartTrading: (paneIndex: number) => void;
  openMorePriceScaleSettings: (paneIndex: number) => void;
  openScaleSettingsSubmenu: (paneIndex: number, submenu: 'labels' | 'lines') => void;
  removeIndicator: (indicatorId: string) => void;
  removePaneDrawings: (paneIndex: number) => void;
  removePaneIndicators: (paneIndex: number) => void;
  renderContentToolDialog: () => ReactNode;
  renderDrawingTextEditor: (paneIndex: number, surfaceId?: string | null) => ReactNode;
  renderDrawingToolRail: () => ReactNode;
  mobileRailOpen: boolean;
  toggleMobileRail: () => void;
  renderPaneOverlays: (paneIndex: number, attachLegendRef: boolean) => ReactNode;
  renderReplayDialogs: () => ReactNode;
  renderReplayToolbar: () => ReactNode;
  renderCandleScenarioPanel: () => ReactNode;
  renderWidgetbar: () => ReactNode;
  resetView: (paneIndex?: number) => void;
  saveProScriptIndicator: (program: PublishIndicatorRequest) => Promise<void>;
  scaleSettingsMenuPlacement: ChartStageFloatingMenuPlacement | null;
  scaleSettingsMenuRefs: RefObject<(HTMLDivElement | null)[]>;
  scaleSettingsPaneIndex: number | null;
  scaleSettingsSubmenu: 'labels' | 'lines' | null;
  scaleSettingsSubmenuMenuRefs: RefObject<
    Partial<Record<'labels' | 'lines', HTMLDivElement | null>>[]
  >;
  scaleSettingsSubmenuPlacement: ChartStageFloatingMenuPlacement | null;
  scaleSettingsSubmenuTriggerRefs: RefObject<
    Partial<Record<'labels' | 'lines', HTMLButtonElement | null>>[]
  >;
  scaleSettingsTriggerRefs: RefObject<(HTMLButtonElement | null)[]>;
  scrollPaneView: (paneIndex: number, direction: -1 | 1) => void;
  selectPriceScaleMode: (paneIndex: number, priceScaleMode: PriceScaleMode) => void;
  selectedLayout: ChartLayoutOption;
  selectedLayoutCells: LayoutCellSpec[];
  setActivePaneIndex: (update: StateUpdate<number>) => void;
  setPaneTradingHours: (paneIndex: number, tradingHours: TradingHours) => void;
  setIndicatorCanvasRef: (
    paneIndex: number,
    indicatorId: string,
    node: HTMLCanvasElement | null,
  ) => void;
  setScaleSettingsMenuPlacement: Dispatch<SetStateAction<ChartStageFloatingMenuPlacement | null>>;
  setScaleSettingsPaneIndex: Dispatch<SetStateAction<number | null>>;
  setScaleSettingsSubmenu: Dispatch<SetStateAction<'labels' | 'lines' | null>>;
  setScaleSettingsSubmenuPlacement: Dispatch<
    SetStateAction<ChartStageFloatingMenuPlacement | null>
  >;
  setStrategyLabOpen: Dispatch<SetStateAction<boolean>>;
  strategyLabOpen: boolean;
  symbolSearchOptions: SymbolSearchOption[];
  toggleAutoPriceScale: (paneIndex: number) => void;
  toggleInvertPriceScale: (paneIndex: number) => void;
  togglePaneRowCollapsed: (paneIndex: number, rowId: string) => void;
  togglePaneRowMaximized: (paneIndex: number, rowId: string) => void;
  togglePriceScaleAppearance: (
    paneIndex: number,
    key: PriceScaleAppearanceToggle,
    closeMenu?: boolean,
  ) => void;
  togglePriceToBarRatioLock: (paneIndex: number) => void;
  toggleScalePriceChartOnly: (paneIndex: number) => void;
  zoomPaneView: (paneIndex: number, factor: number) => void;
}

export function ChartStage<TPane extends ChartStagePane>({
  accountId,
  activeDrawingTool,
  activePane,
  activePaneIndex,
  canvasRefs,
  chartSettings,
  closeIndicatorEditor,
  closeScaleSettingsMenu,
  closeScaleSettingsSubmenu,
  cursorTool,
  displayPanes,
  drawingDragRef,
  financialsView,
  formatSymbol,
  getCanvasCursor,
  getCollapsedPaneRowIds,
  getCurrentPriceRange,
  getCursorToolCanvasCursor,
  getIndicatorLegendName,
  getIndicatorPaneDrawingCount,
  getPaneDrawingCount,
  getPaneIndicatorCount,
  getPaneHoverState,
  getPaneStackRowOrder,
  getPaneStackSizes,
  getPaneTimeScaleOwnerRowId,
  getPanePreviousClose,
  getSelectedDrawingStateLabel,
  getValidMaximizedPaneRowId,
  getVisibleOscillatorIndicatorsForPane,
  handleIndicatorPaneMouseLeave,
  handleIndicatorPaneMouseMove,
  handleIndicatorPaneResizeStart,
  handleMouseDown,
  handleMouseLeave,
  handleMouseMove,
  handleMouseUp,
  handlePaneRowDoubleClick,
  handleScaleSettingsMenuKeyDown,
  handleScaleSettingsSubmenuKeyDown,
  handleTouchCancel,
  handleTouchEnd,
  handleTouchMove,
  handleTouchStart,
  indicatorEditorOpen,
  editingProScriptIndicator,
  deletingProScriptIndicator,
  cancelProScriptIndicatorDelete,
  confirmProScriptIndicatorDelete,
  indicatorPaneRowRefs,
  indicatorPaneStackRefs,
  legendRenderVersion,
  movePaneRow,
  movePriceScale,
  openChartAlert,
  openChartObjectTree,
  openChartSettings,
  openChartTableView,
  openChartTemplateSave,
  openChartTrading,
  openMorePriceScaleSettings,
  openScaleSettingsSubmenu,
  removeIndicator,
  removePaneDrawings,
  removePaneIndicators,
  renderContentToolDialog,
  renderDrawingTextEditor,
  renderDrawingToolRail,
  mobileRailOpen,
  toggleMobileRail,
  renderPaneOverlays,
  renderReplayDialogs,
  renderReplayToolbar,
  renderCandleScenarioPanel,
  renderWidgetbar,
  resetView,
  saveProScriptIndicator,
  scaleSettingsMenuPlacement,
  scaleSettingsMenuRefs,
  scaleSettingsPaneIndex,
  scaleSettingsSubmenu,
  scaleSettingsSubmenuMenuRefs,
  scaleSettingsSubmenuPlacement,
  scaleSettingsSubmenuTriggerRefs,
  scaleSettingsTriggerRefs,
  scrollPaneView,
  selectPriceScaleMode,
  selectedLayout,
  selectedLayoutCells,
  setActivePaneIndex,
  setPaneTradingHours,
  setIndicatorCanvasRef,
  setScaleSettingsMenuPlacement,
  setScaleSettingsPaneIndex,
  setScaleSettingsSubmenu,
  setScaleSettingsSubmenuPlacement,
  setStrategyLabOpen,
  strategyLabOpen,
  symbolSearchOptions,
  toggleAutoPriceScale,
  toggleInvertPriceScale,
  togglePaneRowCollapsed,
  togglePaneRowMaximized,
  togglePriceScaleAppearance,
  togglePriceToBarRatioLock,
  toggleScalePriceChartOnly,
  zoomPaneView,
}: ChartStageProps<TPane>) {
  const [chartContextMenu, setChartContextMenu] = useState<ChartContextMenuState | null>(null);
  const financialsViewOpen = financialsView !== null;
  // The context menu belongs to the panes the view covers: it closes when the view opens and does
  // not come back with Back.
  const [previousFinancialsViewOpen, setPreviousFinancialsViewOpen] = useState(financialsViewOpen);
  if (previousFinancialsViewOpen !== financialsViewOpen) {
    setPreviousFinancialsViewOpen(financialsViewOpen);
    if (financialsViewOpen) setChartContextMenu(null);
  }

  return (
    <>
      <section
        className="chart-stage"
        data-has-drawing-rail="true"
        data-workspace-view={financialsViewOpen ? 'financials' : 'chart'}
        data-mobile-rail={mobileRailOpen ? 'open' : 'closed'}
        data-layout-count={selectedLayout.count}
        data-layout-id={selectedLayout.id}
        data-legend-version={legendRenderVersion}
      >
        {/* `display: contents`, so the rail stays a grid item of the stage; the slot only carries
            `inert` while the Financials view covers it. */}
        <div className="chart-stage-slot" inert={financialsViewOpen}>
          {renderDrawingToolRail()}
        </div>
        {/* Phone only. All the rail leaves on screen when it is closed, which is
            every load — the chart keeps the other 44px (design/DESIGN.md). */}
        <button
          type="button"
          inert={financialsViewOpen}
          className="mobile-rail-tab"
          aria-label={mobileRailOpen ? 'Hide drawing tools' : 'Show drawing tools'}
          aria-expanded={mobileRailOpen}
          aria-controls="drawing-tool-rail"
          onClick={toggleMobileRail}
        >
          <svg viewBox="0 0 8 16" width={8} height={16} aria-hidden="true" focusable="false">
            <path
              d={mobileRailOpen ? 'M5.5 3 2 8l3.5 5' : 'M2.5 3 6 8l-3.5 5'}
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.6}
            />
          </svg>
        </button>
        <div
          className="chart-layout-grid"
          inert={financialsViewOpen}
          style={{
            gridTemplateColumns: selectedLayout.templateColumns,
            gridTemplateRows: selectedLayout.templateRows,
          }}
        >
          {selectedLayoutCells.map((cellSpec, paneIndex) => {
            const pane = displayPanes[paneIndex] ?? activePane;
            const hoverState = getPaneHoverState(paneIndex);
            const paneStackSizes = getPaneStackSizes(paneIndex);
            const visiblePaneOscillatorIndicators =
              getVisibleOscillatorIndicatorsForPane(paneIndex);
            const orderedRowIds = getPaneStackRowOrder(paneIndex);
            const orderedPaneStackSizes = orderPaneStackSizes(paneStackSizes, orderedRowIds);
            const collapsedRowIds = new Set(
              [...getCollapsedPaneRowIds(paneIndex)].filter((rowId) =>
                orderedRowIds.includes(rowId),
              ),
            );
            const maximizedRowId = getValidMaximizedPaneRowId(paneIndex);
            const timeScaleOwnerRowId = getPaneTimeScaleOwnerRowId(paneIndex);
            const timeScaleBottomOffset = getPaneTimeScaleBottomOffset(
              orderedRowIds,
              timeScaleOwnerRowId,
              collapsedRowIds,
              maximizedRowId,
            );
            const rowOrderById = new Map(
              orderedRowIds.map((rowId, visualIndex) => [rowId, visualIndex * 2]),
            );
            const indicatorById = new Map(
              visiblePaneOscillatorIndicators.map((indicator) => [indicator.id, indicator]),
            );
            const getPaneRowLabel = (rowId: string) =>
              rowId === PRICE_PANE_STACK_ID
                ? formatSymbol(pane.symbol, symbolSearchOptions)
                : getIndicatorLegendName(indicatorById.get(rowId)!, pane.symbol, pane.timeframe);
            const paneResizeHandles = orderedRowIds.slice(1).map((afterRowId, boundaryIndex) => {
              const beforeRowId = orderedRowIds[boundaryIndex]!;
              const disabled =
                maximizedRowId !== null ||
                collapsedRowIds.has(beforeRowId) ||
                collapsedRowIds.has(afterRowId);

              return (
                <button
                  key={`${paneIndex}-${beforeRowId}-${afterRowId}-resize`}
                  type="button"
                  className="chart-pane-resize-handle"
                  style={{ order: boundaryIndex * 2 + 1 }}
                  disabled={disabled}
                  aria-label={`Resize ${getPaneRowLabel(beforeRowId)} and ${getPaneRowLabel(afterRowId)} panes`}
                  onPointerDown={(event) =>
                    handleIndicatorPaneResizeStart(paneIndex, beforeRowId, afterRowId, event)
                  }
                />
              );
            });
            const indicatorPanes = (
              <>
                {paneResizeHandles}
                {visiblePaneOscillatorIndicators.map((indicator) => {
                  const visualIndex = orderedRowIds.indexOf(indicator.id);
                  const collapsed = collapsedRowIds.has(indicator.id);
                  const hiddenByMaximize =
                    maximizedRowId !== null && maximizedRowId !== indicator.id;
                  const ownsTimeScale = timeScaleOwnerRowId === indicator.id;
                  const indicatorName = getIndicatorLegendName(indicator, pane.symbol, pane.timeframe);

                  return (
                    <div
                      key={`${paneIndex}-${indicator.id}`}
                      className="chart-pane-row chart-indicator-pane-row"
                      data-pane-row={indicator.id}
                      data-indicator-id={indicator.id}
                      data-collapsed={collapsed ? 'true' : undefined}
                      data-maximized={maximizedRowId === indicator.id ? 'true' : undefined}
                      data-hidden-by-maximize={hiddenByMaximize ? 'true' : undefined}
                      data-time-scale-owner={ownsTimeScale ? 'true' : undefined}
                      style={{ order: rowOrderById.get(indicator.id) }}
                      onDoubleClick={(event) =>
                        handlePaneRowDoubleClick(paneIndex, indicator.id, event)
                      }
                      ref={(node) => {
                        const store = (indicatorPaneRowRefs.current[paneIndex] ??= {});
                        if (node) {
                          store[indicator.id] = node;
                        } else {
                          delete store[indicator.id];
                        }
                      }}
                    >
                      <canvas
                        ref={(node) => setIndicatorCanvasRef(paneIndex, indicator.id, node)}
                        className="chart-canvas chart-indicator-canvas"
                        aria-label={`${indicatorName} indicator pane`}
                        data-cursor-tool={cursorTool}
                        data-active-drawing-tool={activeDrawingTool ?? ''}
                        data-pointer-area={
                          hoverState.indicatorId === indicator.id
                            ? hoverState.pointerArea
                            : 'outside'
                        }
                        data-drawings-count={getIndicatorPaneDrawingCount(paneIndex, indicator.id)}
                        style={{ cursor: getCursorToolCanvasCursor() }}
                        onMouseDown={(event) =>
                          handleMouseDown(paneIndex, event, {
                            indicatorId: indicator.id,
                            isLast: ownsTimeScale,
                          })
                        }
                        onMouseUp={handleMouseUp}
                        onMouseMove={(event) =>
                          handleIndicatorPaneMouseMove(
                            paneIndex,
                            indicator.id,
                            ownsTimeScale,
                            event,
                          )
                        }
                        onMouseLeave={(event) => handleIndicatorPaneMouseLeave(paneIndex, event)}
                      />
                      {collapsed && (
                        <div className="chart-pane-collapsed-header">
                          <span>{indicatorName}</span>
                        </div>
                      )}
                      {!collapsed &&
                        !hiddenByMaximize &&
                        renderDrawingTextEditor(paneIndex, indicator.id)}
                      <PaneControls
                        canMoveUp={visualIndex > 0}
                        canMoveDown={visualIndex < orderedRowIds.length - 1}
                        canDelete
                        collapsed={collapsed}
                        maximized={maximizedRowId === indicator.id}
                        onMoveUp={() => movePaneRow(paneIndex, indicator.id, -1)}
                        onMoveDown={() => movePaneRow(paneIndex, indicator.id, 1)}
                        onDelete={() => removeIndicator(indicator.id)}
                        onToggleCollapse={() => togglePaneRowCollapsed(paneIndex, indicator.id)}
                        onToggleMaximize={() => togglePaneRowMaximized(paneIndex, indicator.id)}
                      />
                    </div>
                  );
                })}
              </>
            );
            const currentPriceRange = getCurrentPriceRange(paneIndex);
            const currentPriceToBarRatio =
              pane.lockedPriceToBarRatio ??
              (currentPriceRange ? getPriceToBarRatio(currentPriceRange, pane.viewRange) : null);
            const autoPriceScale =
              pane.manualPriceRange === null && pane.lockedPriceToBarRatio === null;
            const scaleSettingsOpen = scaleSettingsPaneIndex === paneIndex;
            const hasPreviousSessionClose =
              getPanePreviousClose(pane) !== null;

            return (
              <ChartPane
                key={`${selectedLayout.id}-${paneIndex + 1}`}
                cell={cellSpec}
                paneIndex={paneIndex}
                active={activePaneIndex === paneIndex}
                onActivate={() => setActivePaneIndex(paneIndex)}
                stackRef={(node) => {
                  indicatorPaneStackRefs.current[paneIndex] = node;
                }}
                canvasRef={(node) => {
                  canvasRefs.current[paneIndex] = node;
                }}
                stackStyle={{
                  gridTemplateRows: getPaneStackGridTemplateRows(orderedPaneStackSizes, {
                    collapsedRowIds,
                    maximizedRowId,
                  }),
                }}
                priceRowOrder={rowOrderById.get(PRICE_PANE_STACK_ID)}
                priceRowMaximized={maximizedRowId === PRICE_PANE_STACK_ID}
                priceOwnsTimeScale={timeScaleOwnerRowId === PRICE_PANE_STACK_ID}
                hasMaximizedRow={maximizedRowId !== null}
                onPriceRowDoubleClick={(event) =>
                  handlePaneRowDoubleClick(paneIndex, PRICE_PANE_STACK_ID, event)
                }
                // The touch form of the Reset chart view button below, with its disabled guard.
                onTwoFingerDoubleTap={() => {
                  if (pane.candles.length === 0) return;
                  setActivePaneIndex(paneIndex);
                  resetView(paneIndex);
                }}
                paneControls={
                  <PaneControls
                    canMoveUp={orderedRowIds.indexOf(PRICE_PANE_STACK_ID) > 0}
                    canMoveDown={
                      orderedRowIds.indexOf(PRICE_PANE_STACK_ID) < orderedRowIds.length - 1
                    }
                    maximized={maximizedRowId === PRICE_PANE_STACK_ID}
                    onMoveUp={() => movePaneRow(paneIndex, PRICE_PANE_STACK_ID, -1)}
                    onMoveDown={() => movePaneRow(paneIndex, PRICE_PANE_STACK_ID, 1)}
                    onToggleMaximize={() => togglePaneRowMaximized(paneIndex, PRICE_PANE_STACK_ID)}
                  />
                }
                className={`chart-price-scale-${pane.priceScaleAppearance.position}`}
                indicatorPanes={indicatorPanes}
                navigationControls={
                  <>
                    <div
                      className="chart-navigation-controls-trigger"
                      aria-hidden="true"
                      style={{ bottom: timeScaleBottomOffset }}
                    />
                    <div
                      className="chart-navigation-controls"
                      role="toolbar"
                      aria-label={`Chart navigation for pane ${paneIndex + 1}`}
                      style={{
                        bottom: `calc(var(--chart-time-scale-height, 38px) + ${32 + timeScaleBottomOffset}px)`,
                      }}
                    >
                      <div className="chart-navigation-controls-group">
                        <button
                          type="button"
                          aria-label="Zoom out"
                          title="Zoom out"
                          disabled={pane.candles.length === 0}
                          onClick={() => zoomPaneView(paneIndex, 1 / CHART_NAVIGATION_ZOOM_FACTOR)}
                        >
                          <Minus aria-hidden="true" size={15} strokeWidth={2} />
                        </button>
                        <button
                          type="button"
                          aria-label="Zoom in"
                          title="Zoom in"
                          disabled={pane.candles.length === 0}
                          onClick={() => zoomPaneView(paneIndex, CHART_NAVIGATION_ZOOM_FACTOR)}
                        >
                          <Plus aria-hidden="true" size={15} strokeWidth={2} />
                        </button>
                      </div>
                      <span className="chart-navigation-controls-divider" aria-hidden="true" />
                      <div className="chart-navigation-controls-group">
                        <button
                          type="button"
                          aria-label="Scroll to the left"
                          title="Scroll to the left"
                          disabled={pane.candles.length === 0}
                          onClick={() => scrollPaneView(paneIndex, -1)}
                        >
                          <ChevronLeft aria-hidden="true" size={16} strokeWidth={2} />
                        </button>
                        <button
                          type="button"
                          aria-label="Scroll to the right"
                          title="Scroll to the right"
                          disabled={pane.candles.length === 0}
                          onClick={() => scrollPaneView(paneIndex, 1)}
                        >
                          <ChevronRight aria-hidden="true" size={16} strokeWidth={2} />
                        </button>
                      </div>
                      <span className="chart-navigation-controls-divider" aria-hidden="true" />
                      <button
                        type="button"
                        aria-label="Reset chart view"
                        title="Reset chart view"
                        disabled={pane.candles.length === 0}
                        onClick={() => {
                          setActivePaneIndex(paneIndex);
                          resetView(paneIndex);
                        }}
                      >
                        <RotateCcw aria-hidden="true" size={15} strokeWidth={2} />
                      </button>
                    </div>
                    {(maximizedRowId === null || maximizedRowId === PRICE_PANE_STACK_ID) &&
                      paneCanShowExtendedHours(pane) && (
                        <SessionSwitch
                          paneIndex={paneIndex}
                          tradingHours={pane.tradingHours}
                          onSelect={(tradingHours) => {
                            setActivePaneIndex(paneIndex);
                            setPaneTradingHours(paneIndex, tradingHours);
                          }}
                          style={{ bottom: 4 + timeScaleBottomOffset }}
                        />
                      )}
                    {(maximizedRowId === null || maximizedRowId === PRICE_PANE_STACK_ID) && (
                      <div
                        className="chart-scale-settings"
                        data-chart-scale-settings="true"
                        data-price-scale-position={pane.priceScaleAppearance.position}
                        style={{ bottom: 4 + timeScaleBottomOffset }}
                      >
                        <button
                          ref={(node) => {
                            scaleSettingsTriggerRefs.current[paneIndex] = node;
                          }}
                          type="button"
                          className="chart-scale-settings-trigger"
                          aria-controls={`chart-scale-settings-menu-${paneIndex}`}
                          aria-expanded={scaleSettingsOpen}
                          aria-haspopup="menu"
                          aria-label="Price scale settings"
                          title="Price scale settings"
                          onClick={() => {
                            setActivePaneIndex(paneIndex);
                            if (scaleSettingsOpen) {
                              closeScaleSettingsMenu(paneIndex, false);
                            } else {
                              setScaleSettingsSubmenu(null);
                              setScaleSettingsMenuPlacement(null);
                              setScaleSettingsSubmenuPlacement(null);
                              setScaleSettingsPaneIndex(paneIndex);
                            }
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== 'ArrowDown') return;
                            event.preventDefault();
                            setActivePaneIndex(paneIndex);
                            setScaleSettingsMenuPlacement(null);
                            setScaleSettingsSubmenuPlacement(null);
                            setScaleSettingsPaneIndex(paneIndex);
                          }}
                        >
                          <Settings aria-hidden="true" size={16} strokeWidth={1.8} />
                        </button>
                        {scaleSettingsOpen &&
                          createPortal(
                            <div
                              ref={(node) => {
                                scaleSettingsMenuRefs.current[paneIndex] = node;
                              }}
                              id={`chart-scale-settings-menu-${paneIndex}`}
                              className="chart-scale-settings-menu"
                              data-chart-scale-settings-overlay="true"
                              data-price-scale-position={pane.priceScaleAppearance.position}
                              role="menu"
                              aria-label={`Price scale settings for pane ${paneIndex + 1}`}
                              style={
                                scaleSettingsMenuPlacement?.paneIndex === paneIndex
                                  ? {
                                      left: scaleSettingsMenuPlacement.left,
                                      top: scaleSettingsMenuPlacement.top,
                                      maxHeight: scaleSettingsMenuPlacement.maxHeight,
                                    }
                                  : { visibility: 'hidden' }
                              }
                              onKeyDown={(event) =>
                                handleScaleSettingsMenuKeyDown(paneIndex, event)
                              }
                            >
                              {PRICE_SCALE_MODE_OPTIONS.map((option) => (
                                <button
                                  key={option.value}
                                  type="button"
                                  className="chart-scale-settings-item"
                                  role="menuitemradio"
                                  aria-checked={pane.priceScaleMode === option.value}
                                  tabIndex={pane.priceScaleMode === option.value ? 0 : -1}
                                  onClick={() => selectPriceScaleMode(paneIndex, option.value)}
                                >
                                  <span className="chart-scale-settings-check" aria-hidden="true">
                                    {pane.priceScaleMode === option.value && (
                                      <Check size={17} strokeWidth={1.8} />
                                    )}
                                  </span>
                                  <span className="chart-scale-settings-label">{option.label}</span>
                                  {option.shortcut && (
                                    <span
                                      className="chart-scale-settings-shortcut"
                                      aria-hidden="true"
                                    >
                                      {option.shortcut}
                                    </span>
                                  )}
                                </button>
                              ))}
                              <div className="chart-scale-settings-separator" role="separator" />
                              <button
                                type="button"
                                className="chart-scale-settings-item"
                                role="menuitemcheckbox"
                                aria-checked={autoPriceScale}
                                tabIndex={-1}
                                disabled={
                                  pane.candles.length === 0 || pane.lockedPriceToBarRatio !== null
                                }
                                onClick={() => toggleAutoPriceScale(paneIndex)}
                              >
                                <span className="chart-scale-settings-check" aria-hidden="true">
                                  {autoPriceScale && <Check size={17} strokeWidth={1.8} />}
                                </span>
                                <span className="chart-scale-settings-label">
                                  Auto (fits data to screen)
                                </span>
                              </button>
                              <button
                                type="button"
                                className="chart-scale-settings-item"
                                role="menuitemcheckbox"
                                aria-checked={pane.lockedPriceToBarRatio !== null}
                                tabIndex={-1}
                                disabled={pane.candles.length === 0 || !currentPriceRange}
                                onClick={() => togglePriceToBarRatioLock(paneIndex)}
                              >
                                <span className="chart-scale-settings-check" aria-hidden="true">
                                  {pane.lockedPriceToBarRatio !== null && (
                                    <Check size={17} strokeWidth={1.8} />
                                  )}
                                </span>
                                <span className="chart-scale-settings-label">
                                  Lock price to bar ratio
                                </span>
                                <span className="chart-scale-settings-ratio" aria-hidden="true">
                                  {formatPriceToBarRatio(currentPriceToBarRatio)}
                                </span>
                              </button>
                              <button
                                type="button"
                                className="chart-scale-settings-item"
                                role="menuitemcheckbox"
                                aria-checked={pane.scalePriceChartOnly}
                                tabIndex={-1}
                                disabled={pane.candles.length === 0}
                                onClick={() => toggleScalePriceChartOnly(paneIndex)}
                              >
                                <span className="chart-scale-settings-check" aria-hidden="true">
                                  {pane.scalePriceChartOnly && (
                                    <Check size={17} strokeWidth={1.8} />
                                  )}
                                </span>
                                <span className="chart-scale-settings-label">
                                  Scale price chart only
                                </span>
                              </button>
                              <button
                                type="button"
                                className="chart-scale-settings-item"
                                role="menuitemcheckbox"
                                aria-checked={pane.invertPriceScale}
                                tabIndex={-1}
                                disabled={pane.candles.length === 0}
                                onClick={() => toggleInvertPriceScale(paneIndex)}
                              >
                                <span className="chart-scale-settings-check" aria-hidden="true">
                                  {pane.invertPriceScale && <Check size={17} strokeWidth={1.8} />}
                                </span>
                                <span className="chart-scale-settings-label">Invert scale</span>
                                <span className="chart-scale-settings-shortcut" aria-hidden="true">
                                  Alt + I
                                </span>
                              </button>
                              <div className="chart-scale-settings-separator" role="separator" />
                              <button
                                type="button"
                                className="chart-scale-settings-item"
                                role="menuitem"
                                tabIndex={-1}
                                onClick={() => movePriceScale(paneIndex)}
                              >
                                <span className="chart-scale-settings-check" aria-hidden="true" />
                                <span className="chart-scale-settings-label">
                                  Move scale to{' '}
                                  {pane.priceScaleAppearance.position === 'right'
                                    ? 'left'
                                    : 'right'}
                                </span>
                              </button>
                              <button
                                ref={(node) => {
                                  const store = (scaleSettingsSubmenuTriggerRefs.current[
                                    paneIndex
                                  ] ??= {});
                                  store.labels = node;
                                }}
                                type="button"
                                className="chart-scale-settings-item"
                                role="menuitem"
                                tabIndex={-1}
                                data-scale-settings-submenu="labels"
                                aria-expanded={scaleSettingsSubmenu === 'labels'}
                                aria-haspopup="menu"
                                onClick={() => {
                                  if (scaleSettingsSubmenu === 'labels') {
                                    closeScaleSettingsSubmenu(paneIndex, 'labels');
                                  } else {
                                    openScaleSettingsSubmenu(paneIndex, 'labels');
                                  }
                                }}
                              >
                                <span className="chart-scale-settings-check" aria-hidden="true" />
                                <span className="chart-scale-settings-label">Labels</span>
                                <ChevronRight aria-hidden="true" size={16} strokeWidth={1.8} />
                              </button>
                              {scaleSettingsSubmenu === 'labels' &&
                                createPortal(
                                  <div
                                    ref={(node) => {
                                      const store = (scaleSettingsSubmenuMenuRefs.current[
                                        paneIndex
                                      ] ??= {});
                                      store.labels = node;
                                    }}
                                    className="chart-scale-settings-submenu"
                                    data-chart-scale-settings-overlay="true"
                                    data-compact={
                                      scaleSettingsSubmenuPlacement?.paneIndex === paneIndex &&
                                      scaleSettingsSubmenuPlacement.compact
                                        ? 'true'
                                        : 'false'
                                    }
                                    data-price-scale-position={pane.priceScaleAppearance.position}
                                    data-scale-settings-submenu-menu="labels"
                                    role="menu"
                                    aria-label="Price scale labels"
                                    style={
                                      scaleSettingsSubmenuPlacement?.paneIndex === paneIndex
                                        ? {
                                            left: scaleSettingsSubmenuPlacement.left,
                                            top: scaleSettingsSubmenuPlacement.top,
                                            maxHeight: scaleSettingsSubmenuPlacement.maxHeight,
                                          }
                                        : { visibility: 'hidden' }
                                    }
                                    onKeyDown={(event) =>
                                      handleScaleSettingsSubmenuKeyDown(paneIndex, 'labels', event)
                                    }
                                  >
                                    <button
                                      type="button"
                                      className="chart-scale-settings-item chart-scale-settings-submenu-back"
                                      role="menuitem"
                                      tabIndex={-1}
                                      onClick={() => closeScaleSettingsSubmenu(paneIndex, 'labels')}
                                    >
                                      <span
                                        className="chart-scale-settings-check"
                                        aria-hidden="true"
                                      >
                                        <ChevronLeft size={16} strokeWidth={1.8} />
                                      </span>
                                      <span className="chart-scale-settings-label">
                                        Back to price scale settings
                                      </span>
                                    </button>
                                    <span
                                      id={`price-scale-labels-unavailable-${paneIndex}`}
                                      className="sr-only"
                                    >
                                      Unavailable for this feed or chart history.
                                    </span>
                                    <span
                                      id={`price-scale-current-display-disabled-${paneIndex}`}
                                      className="sr-only"
                                    >
                                      Enable Current price display in More settings to use this
                                      option.
                                    </span>
                                    <span
                                      id={`price-scale-countdown-disabled-${paneIndex}`}
                                      className="sr-only"
                                    >
                                      Enable Symbol last price label to show the countdown.
                                    </span>
                                    {PRICE_SCALE_LABEL_OPTIONS.map((option) => {
                                      const currentDisplayDisabled =
                                        !chartSettings.showCurrentPriceLine &&
                                        (option.key === 'showLastPriceLabel' ||
                                          option.key === 'showCountdown');
                                      const countdownDisabled =
                                        option.key === 'showCountdown' &&
                                        !pane.priceScaleAppearance.showLastPriceLabel;
                                      const unavailable =
                                        option.key === null ||
                                        (option.requiresPreviousClose === true &&
                                          !hasPreviousSessionClose) ||
                                        currentDisplayDisabled ||
                                        countdownDisabled;
                                      const unavailableDescriptionId = currentDisplayDisabled
                                        ? `price-scale-current-display-disabled-${paneIndex}`
                                        : countdownDisabled
                                          ? `price-scale-countdown-disabled-${paneIndex}`
                                          : `price-scale-labels-unavailable-${paneIndex}`;
                                      const unavailableTitle = currentDisplayDisabled
                                        ? 'Enable Current price display in More settings'
                                        : countdownDisabled
                                          ? 'Enable Symbol last price label first'
                                          : 'Unavailable for this feed or chart history';
                                      return (
                                        <button
                                          key={option.label}
                                          type="button"
                                          className="chart-scale-settings-item"
                                          role="menuitemcheckbox"
                                          aria-checked={
                                            option.key
                                              ? pane.priceScaleAppearance[option.key]
                                              : false
                                          }
                                          aria-disabled={unavailable}
                                          aria-describedby={
                                            unavailable ? unavailableDescriptionId : undefined
                                          }
                                          title={unavailable ? unavailableTitle : undefined}
                                          tabIndex={-1}
                                          onClick={() => {
                                            if (unavailable || option.key === null) return;
                                            togglePriceScaleAppearance(
                                              paneIndex,
                                              option.key,
                                              false,
                                            );
                                          }}
                                        >
                                          <span
                                            className="chart-scale-settings-check"
                                            aria-hidden="true"
                                          >
                                            {option.key &&
                                              pane.priceScaleAppearance[option.key] && (
                                                <Check size={17} strokeWidth={1.8} />
                                              )}
                                          </span>
                                          <span className="chart-scale-settings-label">
                                            {option.label}
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>,
                                  document.querySelector('.chart-terminal') ?? document.body,
                                )}
                              <button
                                ref={(node) => {
                                  const store = (scaleSettingsSubmenuTriggerRefs.current[
                                    paneIndex
                                  ] ??= {});
                                  store.lines = node;
                                }}
                                type="button"
                                className="chart-scale-settings-item"
                                role="menuitem"
                                tabIndex={-1}
                                data-scale-settings-submenu="lines"
                                aria-expanded={scaleSettingsSubmenu === 'lines'}
                                aria-haspopup="menu"
                                onClick={() => {
                                  if (scaleSettingsSubmenu === 'lines') {
                                    closeScaleSettingsSubmenu(paneIndex, 'lines');
                                  } else {
                                    openScaleSettingsSubmenu(paneIndex, 'lines');
                                  }
                                }}
                              >
                                <span className="chart-scale-settings-check" aria-hidden="true" />
                                <span className="chart-scale-settings-label">Lines</span>
                                <ChevronRight aria-hidden="true" size={16} strokeWidth={1.8} />
                              </button>
                              {scaleSettingsSubmenu === 'lines' &&
                                createPortal(
                                  <div
                                    ref={(node) => {
                                      const store = (scaleSettingsSubmenuMenuRefs.current[
                                        paneIndex
                                      ] ??= {});
                                      store.lines = node;
                                    }}
                                    className="chart-scale-settings-submenu chart-scale-settings-submenu-lines"
                                    data-chart-scale-settings-overlay="true"
                                    data-compact={
                                      scaleSettingsSubmenuPlacement?.paneIndex === paneIndex &&
                                      scaleSettingsSubmenuPlacement.compact
                                        ? 'true'
                                        : 'false'
                                    }
                                    data-price-scale-position={pane.priceScaleAppearance.position}
                                    data-scale-settings-submenu-menu="lines"
                                    role="menu"
                                    aria-label="Price scale lines"
                                    style={
                                      scaleSettingsSubmenuPlacement?.paneIndex === paneIndex
                                        ? {
                                            left: scaleSettingsSubmenuPlacement.left,
                                            top: scaleSettingsSubmenuPlacement.top,
                                            maxHeight: scaleSettingsSubmenuPlacement.maxHeight,
                                          }
                                        : { visibility: 'hidden' }
                                    }
                                    onKeyDown={(event) =>
                                      handleScaleSettingsSubmenuKeyDown(paneIndex, 'lines', event)
                                    }
                                  >
                                    <button
                                      type="button"
                                      className="chart-scale-settings-item chart-scale-settings-submenu-back"
                                      role="menuitem"
                                      tabIndex={-1}
                                      onClick={() => closeScaleSettingsSubmenu(paneIndex, 'lines')}
                                    >
                                      <span
                                        className="chart-scale-settings-check"
                                        aria-hidden="true"
                                      >
                                        <ChevronLeft size={16} strokeWidth={1.8} />
                                      </span>
                                      <span className="chart-scale-settings-label">
                                        Back to price scale settings
                                      </span>
                                    </button>
                                    <span
                                      id={`price-scale-lines-unavailable-${paneIndex}`}
                                      className="sr-only"
                                    >
                                      Unavailable for this feed or chart history.
                                    </span>
                                    <span
                                      id={`price-scale-current-display-disabled-${paneIndex}`}
                                      className="sr-only"
                                    >
                                      Enable Current price display in More settings to use this
                                      option.
                                    </span>
                                    {PRICE_SCALE_LINE_OPTIONS.map((option) => {
                                      const currentDisplayDisabled =
                                        !chartSettings.showCurrentPriceLine &&
                                        option.key === 'showLastPriceLine';
                                      const unavailable =
                                        option.key === null ||
                                        (option.requiresPreviousClose === true &&
                                          !hasPreviousSessionClose) ||
                                        currentDisplayDisabled;
                                      return (
                                        <button
                                          key={option.label}
                                          type="button"
                                          className="chart-scale-settings-item"
                                          role="menuitemcheckbox"
                                          aria-checked={
                                            option.key
                                              ? pane.priceScaleAppearance[option.key]
                                              : false
                                          }
                                          aria-disabled={unavailable}
                                          aria-describedby={
                                            unavailable
                                              ? currentDisplayDisabled
                                                ? `price-scale-current-display-disabled-${paneIndex}`
                                                : `price-scale-lines-unavailable-${paneIndex}`
                                              : undefined
                                          }
                                          title={
                                            unavailable
                                              ? currentDisplayDisabled
                                                ? 'Enable Current price display in More settings'
                                                : 'Unavailable for this feed or chart history'
                                              : undefined
                                          }
                                          tabIndex={-1}
                                          onClick={() => {
                                            if (unavailable || option.key === null) return;
                                            togglePriceScaleAppearance(
                                              paneIndex,
                                              option.key,
                                              false,
                                            );
                                          }}
                                        >
                                          <span
                                            className="chart-scale-settings-check"
                                            aria-hidden="true"
                                          >
                                            {option.key &&
                                              pane.priceScaleAppearance[option.key] && (
                                                <Check size={17} strokeWidth={1.8} />
                                              )}
                                          </span>
                                          <span className="chart-scale-settings-label">
                                            {option.label}
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>,
                                  document.querySelector('.chart-terminal') ?? document.body,
                                )}
                              <div className="chart-scale-settings-separator" role="separator" />
                              <button
                                type="button"
                                className="chart-scale-settings-item"
                                role="menuitem"
                                tabIndex={-1}
                                onClick={() => openMorePriceScaleSettings(paneIndex)}
                              >
                                <span className="chart-scale-settings-check" aria-hidden="true" />
                                <span className="chart-scale-settings-label">More settings…</span>
                              </button>
                            </div>,
                            document.querySelector('.chart-terminal') ?? document.body,
                          )}
                      </div>
                    )}
                  </>
                }
                canvasProps={{
                  'aria-label': `${formatSymbol(pane.symbol, symbolSearchOptions)} ${pane.timeframe} chart pane ${paneIndex + 1}`,
                  'data-active-pane': activePaneIndex === paneIndex ? 'true' : 'false',
                  'data-active-drawing-tool': activeDrawingTool ?? '',
                  'data-cursor-tool': cursorTool,
                  'data-drag-mode': pane.dragMode,
                  'data-drawing-drag-mode':
                    drawingDragRef.current.paneIndex === paneIndex
                      ? drawingDragRef.current.mode
                      : 'none',
                  'data-drawing-hover-target': hoverState.drawingHoverTarget ?? 'none',
                  'data-drawings-count': getPaneDrawingCount(paneIndex),
                  'data-price-scale-mode': pane.priceScaleMode,
                  'data-price-scale-position': pane.priceScaleAppearance.position,
                  'data-price-scale-last-label': pane.priceScaleAppearance.showLastPriceLabel
                    ? 'true'
                    : 'false',
                  'data-price-scale-last-line': pane.priceScaleAppearance.showLastPriceLine
                    ? 'true'
                    : 'false',
                  'data-price-scale-auto': autoPriceScale ? 'true' : 'false',
                  'data-price-to-bar-ratio': currentPriceToBarRatio?.toString() ?? '',
                  'data-price-to-bar-ratio-locked': pane.lockedPriceToBarRatio ? 'true' : 'false',
                  'data-manual-price-scale': pane.manualPriceRange ? 'true' : 'false',
                  'data-pointer-area': hoverState.pointerArea,
                  'data-price-max': pane.manualPriceRange
                    ? pane.manualPriceRange.maxPrice.toFixed(2)
                    : '',
                  'data-price-min': pane.manualPriceRange
                    ? pane.manualPriceRange.minPrice.toFixed(2)
                    : '',
                  'data-selected-drawing': getSelectedDrawingStateLabel(paneIndex),
                  'data-candle-count': pane.candles.length,
                  'data-view-end': pane.viewRange.endIndex.toFixed(2),
                  'data-view-start': pane.viewRange.startIndex.toFixed(2),
                  tabIndex: 0,
                  style: { cursor: getCanvasCursor(paneIndex, pane) },
                  onFocus: () => {
                    setActivePaneIndex(paneIndex);
                  },
                  onMouseMove: (event) => handleMouseMove(paneIndex, event),
                  onMouseDown: (event) => handleMouseDown(paneIndex, event),
                  onContextMenu: (event) => {
                    event.preventDefault();
                    const lastTouchAt = Number(event.currentTarget.dataset.lastTouchAt);
                    if (
                      event.currentTarget.dataset.touchActive === 'true' ||
                      (Number.isFinite(lastTouchAt) &&
                        performance.now() - lastTouchAt < TOUCH_CONTEXT_MENU_GRACE_MS)
                    ) {
                      setChartContextMenu(null);
                      return;
                    }
                    if (pane.candles.length === 0 || getCurrentPriceRange(paneIndex) === null) {
                      setChartContextMenu(null);
                      return;
                    }
                    handleMouseMove(paneIndex, event);
                    const contextHoverState = getPaneHoverState(paneIndex);
                    const price = contextHoverState.mousePos?.dataY;
                    if (
                      contextHoverState.pointerArea !== 'plot' ||
                      price === undefined ||
                      !Number.isFinite(price)
                    ) {
                      setChartContextMenu(null);
                      return;
                    }

                    if (scaleSettingsPaneIndex !== null) {
                      closeScaleSettingsMenu(scaleSettingsPaneIndex, false);
                    }
                    setActivePaneIndex(paneIndex);
                    const latestCandle = pane.candles[pane.candles.length - 1];
                    const priceDecimals = getPriceDecimals(pane.symbol, price);
                    const displayPrice = Number(price.toFixed(priceDecimals));
                    setChartContextMenu({
                      paneIndex,
                      x: event.clientX,
                      y: event.clientY,
                      symbolLabel: formatSymbol(pane.symbol, symbolSearchOptions),
                      price: displayPrice,
                      priceLabel: formatPrice(displayPrice, priceDecimals),
                      lastPrice: latestCandle?.close ?? price,
                      drawingCount: getPaneDrawingCount(paneIndex),
                      indicatorCount: getPaneIndicatorCount(paneIndex),
                    });
                  },
                  onMouseUp: handleMouseUp,
                  onMouseLeave: (event) => handleMouseLeave(paneIndex, event),
                  onTouchStart: (event) => handleTouchStart(paneIndex, event),
                  onTouchMove: (event) => handleTouchMove(paneIndex, event),
                  onTouchEnd: (event) => handleTouchEnd(paneIndex, event),
                  onTouchCancel: (event) => handleTouchCancel(paneIndex, event),
                }}
              >
                {renderPaneOverlays(paneIndex, activePaneIndex === paneIndex)}
              </ChartPane>
            );
          })}
        </div>
        {financialsView ? (
          // A new account or a Financials ↔ Profile switch starts the view over.
          <FinancialsView
            key={`${accountId ?? 'signed-out'}:${financialsView.kind}`}
            {...financialsView}
          />
        ) : null}
        {renderWidgetbar()}
        {renderContentToolDialog()}
        <div className="chart-stage-slot" inert={financialsViewOpen}>
          {renderReplayToolbar()}
          {renderCandleScenarioPanel()}
        </div>
      </section>
      <ChartContextMenu
        menu={chartContextMenu}
        onClose={() => setChartContextMenu(null)}
        onResetView={resetView}
        onCopyPrice={(priceLabel) => navigator.clipboard?.writeText(priceLabel)}
        onCreateAlert={openChartAlert}
        onOpenTrading={openChartTrading}
        onOpenTableView={openChartTableView}
        onOpenObjectTree={openChartObjectTree}
        onSaveTemplate={openChartTemplateSave}
        onRemoveDrawings={removePaneDrawings}
        onRemoveIndicators={removePaneIndicators}
        onOpenSettings={openChartSettings}
      />
      {renderReplayDialogs()}
      {/* Gated before it is lazily imported: rendering it unconditionally with an `open`
    prop would download the chunk for every visitor whether or not they ever open it. */}
      {indicatorEditorOpen && (
        <IndicatorEditorDialog
          // Remount per target: the buffers are seeded from what is being edited,
          // and a seeded initial state must not be carried across targets.
          key={editingProScriptIndicator?.id ?? 'new-indicator'}
          open={indicatorEditorOpen}
          editing={editingProScriptIndicator}
          onClose={closeIndicatorEditor}
          onSave={saveProScriptIndicator}
        />
      )}
      {/* Statically imported, unlike the editor: this is a title, a paragraph and
    two buttons, so a separate chunk would cost more round trip than it saves. */}
      {deletingProScriptIndicator && (
        <DeleteIndicatorDialog
          indicator={deletingProScriptIndicator}
          onCancel={cancelProScriptIndicatorDelete}
          onConfirm={confirmProScriptIndicatorDelete}
        />
      )}
      {strategyLabOpen && (
        <StrategyLab
          candles={activePane.candles}
          symbol={formatSymbol(activePane.symbol, symbolSearchOptions)}
          timeframe={activePane.timeframe}
          onClose={() => setStrategyLabOpen(false)}
        />
      )}
    </>
  );
}

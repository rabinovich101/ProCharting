import type { ReactNode, RefObject } from 'react';
import { Check, Magnet, Ruler } from 'lucide-react';

import { type CursorToolId } from '@/features/chart/state/chart-workspace-store';
import type {
  CursorMenuEntry,
  DrawingMenuEntry,
  DrawingMenuId,
  DrawingToolId,
  IconDrawingToolId,
} from '@/features/chart/types/drawing-tools';
import type { DrawingMagnetMode } from '@/features/chart/types/drawings';

import {
  CURSOR_MENU_ENTRIES,
  CURSOR_TOOL_ICONS,
  CURSOR_TOOL_LABELS,
  DRAWING_TOOL_LABELS,
  FIB_TOOL_ICONS,
  FIB_TOOL_MENU_ENTRIES,
  FORECAST_TOOL_ICONS,
  FORECAST_TOOL_MENU_ENTRIES,
  ICON_TOOL_ICONS,
  LINE_TOOL_MENU_ENTRIES,
  PATTERN_TOOL_ICONS,
  PATTERN_TOOL_MENU_ENTRIES,
  SHAPE_TOOL_ICONS,
  SHAPE_TOOL_MENU_ENTRIES,
  TEXT_TOOL_ICONS,
  TEXT_TOOL_MENU_ENTRIES,
} from '../data/drawing-tool-catalog';
import { CursorMenuEntryItem, DrawingMenuEntryItem } from './drawing-tool-menu-items';

const DRAWING_MAGNET_MODE_LABELS: Record<DrawingMagnetMode, string> = {
  off: 'Magnet mode off',
  weak: 'Weak magnet',
  strong: 'Strong magnet',
};
const DRAWING_MAGNET_MENU_ENTRIES: ReadonlyArray<{ mode: DrawingMagnetMode; label: string; description: string }> = [
  {
    mode: 'off',
    label: 'Off',
    description: 'Draw freely without OHLC snapping',
  },
  {
    mode: 'weak',
    label: 'Weak magnet',
    description: 'Snap when drawing near candle OHLC values',
  },
  {
    mode: 'strong',
    label: 'Strong magnet',
    description: 'Always pull anchors to candle OHLC values',
  },
];

interface DrawingToolRailProps {
  drawingToolsRef: RefObject<HTMLDivElement | null>;
  activeDrawingMenu: DrawingMenuId | null;
  toggleDrawingMenu: (menu: DrawingMenuId) => void;
  activeDrawingTool: DrawingToolId | null;
  selectDrawingTool: (tool: DrawingToolId, options?: { forceActive?: boolean }) => void;
  cursorTool: CursorToolId;
  selectCursorTool: (tool: CursorToolId) => void;
  favoriteCursorTools: Partial<Record<CursorToolId, boolean>>;
  toggleCursorToolFavorite: (tool: CursorToolId) => void;
  valuesTooltipOnLongPress: boolean;
  toggleValuesTooltipOnLongPress: () => void;
  lastDrawingTool: DrawingToolId;
  lastFibTool: DrawingToolId;
  lastPatternTool: DrawingToolId;
  lastForecastTool: DrawingToolId;
  lastShapeTool: DrawingToolId;
  lastTextTool: DrawingToolId;
  lastIconTool: IconDrawingToolId;
  /**
   * The seven tool-family predicates now live in `lib/drawing-tools.ts`, but they still come
   * down as props: the rail takes its whole vocabulary from its caller, and importing half of
   * it directly would split that. `isIconDrawingTool` has to keep its guard signature:
   * `visibleIconTool` indexes `ICON_TOOL_ICONS`, which is keyed by `IconDrawingToolId`, so a
   * plain `=> boolean` would not narrow it.
   */
  isClassicLineDrawingTool: (kind: DrawingToolId) => boolean;
  isFibDrawingTool: (kind: DrawingToolId) => boolean;
  isPatternDrawingTool: (kind: DrawingToolId) => boolean;
  isForecastDrawingTool: (kind: DrawingToolId) => boolean;
  isShapeDrawingTool: (kind: DrawingToolId) => boolean;
  isTextMenuDrawingTool: (kind: DrawingToolId) => boolean;
  isIconDrawingTool: (kind: DrawingToolId) => kind is IconDrawingToolId;
  drawingMagnetMode: DrawingMagnetMode;
  selectDrawingMagnetMode: (mode: DrawingMagnetMode) => void;
  railZoomActive: boolean;
  /** Only `.length` is read, so this never names `ViewRange` or `PriceRange`. */
  railZoomHistory: readonly unknown[];
  handleRailZoomToggle: () => void;
  handleRailZoomOut: () => void;
  /** Only `?.candles.length` is read, so this never names the still-parked `ChartPaneState`. */
  activePane: { candles: readonly unknown[] } | null;
  /** `ChartWorkspace`'s thin wrapper around `IconToolMenu`, so the call site here is unchanged. */
  renderIconToolMenu: () => ReactNode;
}

/**
 * TradingView's left drawing rail: the cursor control and its flyout, the seven tool-family
 * group buttons and their menus, Measure, the rail's own zoom in/out, and the magnet mode
 * control. Sets no state of its own — every setter arrives as a prop, so a click here still
 * re-renders `ChartWorkspace` and trips the render loop's "any render marks dirty" catch-all.
 * See docs/architecture/chart-canvas.md §"Chart Render Loop Contract".
 */
export function DrawingToolRail({
  drawingToolsRef,
  activeDrawingMenu,
  toggleDrawingMenu,
  activeDrawingTool,
  selectDrawingTool,
  cursorTool,
  selectCursorTool,
  favoriteCursorTools,
  toggleCursorToolFavorite,
  valuesTooltipOnLongPress,
  toggleValuesTooltipOnLongPress,
  lastDrawingTool,
  lastFibTool,
  lastPatternTool,
  lastForecastTool,
  lastShapeTool,
  lastTextTool,
  lastIconTool,
  isClassicLineDrawingTool,
  isFibDrawingTool,
  isPatternDrawingTool,
  isForecastDrawingTool,
  isShapeDrawingTool,
  isTextMenuDrawingTool,
  isIconDrawingTool,
  drawingMagnetMode,
  selectDrawingMagnetMode,
  railZoomActive,
  railZoomHistory,
  handleRailZoomToggle,
  handleRailZoomOut,
  activePane,
  renderIconToolMenu,
}: DrawingToolRailProps) {
  const renderDrawingMenuEntry = (entry: DrawingMenuEntry) => (
    <DrawingMenuEntryItem
      key={entry.type === 'section' ? entry.label : entry.id}
      entry={entry}
      activeDrawingTool={activeDrawingTool}
      selectDrawingTool={selectDrawingTool}
    />
  );
  const renderCursorMenuEntry = (entry: CursorMenuEntry, index: number) => (
    <CursorMenuEntryItem
      key={entry.type === 'divider' ? `divider-${index}` : entry.id}
      entry={entry}
      cursorTool={cursorTool}
      favoriteCursorTools={favoriteCursorTools}
      selectCursorTool={selectCursorTool}
      toggleCursorToolFavorite={toggleCursorToolFavorite}
    />
  );
  const handleCursorMainButtonClick = () => {
    if (activeDrawingTool !== null) {
      selectCursorTool(cursorTool);
      return;
    }

    toggleDrawingMenu('cursor');
  };
  const visibleLineTool =
    activeDrawingTool !== null && isClassicLineDrawingTool(activeDrawingTool)
      ? activeDrawingTool
      : lastDrawingTool;
  const visibleFibTool =
    activeDrawingTool !== null && isFibDrawingTool(activeDrawingTool) ? activeDrawingTool : lastFibTool;
  const visiblePatternTool =
    activeDrawingTool !== null && isPatternDrawingTool(activeDrawingTool) ? activeDrawingTool : lastPatternTool;
  const visibleForecastTool =
    activeDrawingTool !== null && isForecastDrawingTool(activeDrawingTool) ? activeDrawingTool : lastForecastTool;
  const visibleShapeTool =
    activeDrawingTool !== null && isShapeDrawingTool(activeDrawingTool) ? activeDrawingTool : lastShapeTool;
  const visibleTextTool =
    activeDrawingTool !== null && isTextMenuDrawingTool(activeDrawingTool) ? activeDrawingTool : lastTextTool;
  const visibleIconTool =
    activeDrawingTool !== null && isIconDrawingTool(activeDrawingTool) ? activeDrawingTool : lastIconTool;
  const magnetModeLabel = DRAWING_MAGNET_MODE_LABELS[drawingMagnetMode];

  return (
    <div
      className="drawing-tool-rail"
      id="drawing-tool-rail"
      role="toolbar"
      aria-label="Drawing tools"
      ref={drawingToolsRef}
    >
      <div className="drawing-tool-group">
        <div className="drawing-cursor-control">
          <button
            type="button"
            className="drawing-cursor-main"
            aria-label={`Cursor tool, ${CURSOR_TOOL_LABELS[cursorTool]}`}
            title={CURSOR_TOOL_LABELS[cursorTool]}
            aria-haspopup="menu"
            aria-expanded={activeDrawingMenu === 'cursor'}
            data-active={activeDrawingTool === null}
            onClick={handleCursorMainButtonClick}
          >
            <span className="drawing-cursor-icon" aria-hidden="true">
              {CURSOR_TOOL_ICONS[cursorTool]}
            </span>
          </button>
        </div>
        {activeDrawingMenu === 'cursor' && (
          <div className="drawing-tool-menu cursor-menu" role="menu" aria-label="Cursors">
            {CURSOR_MENU_ENTRIES.map(renderCursorMenuEntry)}
            <div className="cursor-menu-divider" role="separator">
              <div className="cursor-menu-divider-line" />
            </div>
            <div
              role="menuitemcheckbox"
              aria-checked={valuesTooltipOnLongPress}
              tabIndex={0}
              className="cursor-menu-toggle"
              onClick={toggleValuesTooltipOnLongPress}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  toggleValuesTooltipOnLongPress();
                }
              }}
            >
              <span className="cursor-menu-toggle-label">Values tooltip on long press</span>
              <span className="cursor-menu-switch" data-checked={valuesTooltipOnLongPress} aria-hidden="true">
                <span className="cursor-menu-switch-thumb" />
              </span>
            </div>
          </div>
        )}
      </div>
      <div className="drawing-tool-group">
        <button
          type="button"
          aria-label={`${DRAWING_TOOL_LABELS[visibleLineTool]} drawing tool group`}
          aria-haspopup="menu"
          aria-expanded={activeDrawingMenu === 'line-tools'}
          title={DRAWING_TOOL_LABELS[visibleLineTool]}
          data-active={
            activeDrawingMenu === 'line-tools' ||
            (activeDrawingTool !== null && isClassicLineDrawingTool(activeDrawingTool))
          }
          onClick={() => toggleDrawingMenu('line-tools')}
        >
          <span className={`drawing-tool-icon ${visibleLineTool}`} aria-hidden="true" />
        </button>
        {activeDrawingMenu === 'line-tools' && (
          <div className="drawing-tool-menu line-tools-menu" role="menu" aria-label="Trend line tools">
            {LINE_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
          </div>
        )}
      </div>
      <div className="drawing-tool-group">
        <button
          type="button"
          aria-label={`${DRAWING_TOOL_LABELS[visibleFibTool]} drawing tool group`}
          aria-haspopup="menu"
          aria-expanded={activeDrawingMenu === 'fib-tools'}
          title={DRAWING_TOOL_LABELS[visibleFibTool]}
          data-active={
            activeDrawingMenu === 'fib-tools' || (activeDrawingTool !== null && isFibDrawingTool(activeDrawingTool))
          }
          onClick={() => toggleDrawingMenu('fib-tools')}
        >
          <span className={`drawing-tool-icon ${visibleFibTool}`} aria-hidden="true">
            {FIB_TOOL_ICONS[visibleFibTool] ?? null}
          </span>
        </button>
        {activeDrawingMenu === 'fib-tools' && (
          <div className="drawing-tool-menu line-tools-menu fib-tools-menu" role="menu" aria-label="Fibonacci tools">
            {FIB_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
          </div>
        )}
      </div>
      <div className="drawing-tool-group">
        <button
          type="button"
          aria-label={`${DRAWING_TOOL_LABELS[visiblePatternTool]} drawing tool group`}
          aria-haspopup="menu"
          aria-expanded={activeDrawingMenu === 'pattern-tools'}
          title={DRAWING_TOOL_LABELS[visiblePatternTool]}
          data-active={
            activeDrawingMenu === 'pattern-tools' ||
            (activeDrawingTool !== null && isPatternDrawingTool(activeDrawingTool))
          }
          onClick={() => toggleDrawingMenu('pattern-tools')}
        >
          <span className={`drawing-tool-icon ${visiblePatternTool}`} aria-hidden="true">
            {PATTERN_TOOL_ICONS[visiblePatternTool] ?? null}
          </span>
        </button>
        {activeDrawingMenu === 'pattern-tools' && (
          <div
            className="drawing-tool-menu line-tools-menu pattern-tools-menu"
            role="menu"
            aria-label="Chart pattern tools"
          >
            {PATTERN_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
          </div>
        )}
      </div>
      <div className="drawing-tool-group">
        <button
          type="button"
          aria-label={`${DRAWING_TOOL_LABELS[visibleForecastTool]} drawing tool group`}
          aria-haspopup="menu"
          aria-expanded={activeDrawingMenu === 'forecast-tools'}
          title={DRAWING_TOOL_LABELS[visibleForecastTool]}
          data-active={
            activeDrawingMenu === 'forecast-tools' ||
            (activeDrawingTool !== null && isForecastDrawingTool(activeDrawingTool))
          }
          onClick={() => toggleDrawingMenu('forecast-tools')}
        >
          <span className={`drawing-tool-icon ${visibleForecastTool}`} aria-hidden="true">
            {FORECAST_TOOL_ICONS[visibleForecastTool] ?? null}
          </span>
        </button>
        {activeDrawingMenu === 'forecast-tools' && (
          <div
            className="drawing-tool-menu line-tools-menu forecast-tools-menu"
            role="menu"
            aria-label="Forecasting tools"
          >
            {FORECAST_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
          </div>
        )}
      </div>
      <div className="drawing-tool-group">
        <button
          type="button"
          aria-label={`${DRAWING_TOOL_LABELS[visibleShapeTool]} drawing tool group`}
          aria-haspopup="menu"
          aria-expanded={activeDrawingMenu === 'shape-tools'}
          title={DRAWING_TOOL_LABELS[visibleShapeTool]}
          data-active={
            activeDrawingMenu === 'shape-tools' ||
            (activeDrawingTool !== null && isShapeDrawingTool(activeDrawingTool))
          }
          onClick={() => toggleDrawingMenu('shape-tools')}
        >
          <span className={`drawing-tool-icon ${visibleShapeTool}`} aria-hidden="true">
            {SHAPE_TOOL_ICONS[visibleShapeTool] ?? null}
          </span>
        </button>
        {activeDrawingMenu === 'shape-tools' && (
          <div
            className="drawing-tool-menu line-tools-menu shape-tools-menu"
            role="menu"
            aria-label="Brushes, arrows, and shapes"
          >
            {SHAPE_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
          </div>
        )}
      </div>
      <div className="drawing-tool-group">
        <button
          type="button"
          aria-label={`${DRAWING_TOOL_LABELS[visibleTextTool]} drawing tool group`}
          aria-haspopup="menu"
          aria-expanded={activeDrawingMenu === 'text-tools'}
          title={DRAWING_TOOL_LABELS[visibleTextTool]}
          data-active={
            activeDrawingMenu === 'text-tools' ||
            (activeDrawingTool !== null && isTextMenuDrawingTool(activeDrawingTool))
          }
          onClick={() => toggleDrawingMenu('text-tools')}
        >
          <span className={`drawing-tool-icon ${visibleTextTool}`} aria-hidden="true">
            {TEXT_TOOL_ICONS[visibleTextTool] ?? null}
          </span>
        </button>
        {activeDrawingMenu === 'text-tools' && (
          <div
            className="drawing-tool-menu line-tools-menu text-tools-menu"
            role="menu"
            aria-label="Text and notes"
          >
            {TEXT_TOOL_MENU_ENTRIES.map(renderDrawingMenuEntry)}
          </div>
        )}
      </div>
      <div className="drawing-tool-group">
        <button
          type="button"
          aria-label="Icons drawing tool group"
          aria-haspopup="menu"
          aria-expanded={activeDrawingMenu === 'icon-tools'}
          title="Icons"
          data-active={
            activeDrawingMenu === 'icon-tools' ||
            (activeDrawingTool !== null && isIconDrawingTool(activeDrawingTool))
          }
          onClick={() => toggleDrawingMenu('icon-tools')}
        >
          <span className={`drawing-tool-icon ${visibleIconTool}`} aria-hidden="true">
            {ICON_TOOL_ICONS[visibleIconTool] ?? null}
          </span>
        </button>
        {activeDrawingMenu === 'icon-tools' && renderIconToolMenu()}
      </div>
      <div className="drawing-tool-group">
        <button
          type="button"
          aria-label="Measure"
          title={DRAWING_TOOL_LABELS.measure}
          data-active={activeDrawingTool === 'measure'}
          onClick={() => selectDrawingTool('measure')}
        >
          <span className="drawing-tool-icon measure" aria-hidden="true">
            <Ruler size={21} strokeWidth={1.8} />
          </span>
        </button>
      </div>
      <div className="drawing-tool-group drawing-tool-group--stack">
        <button
          type="button"
          aria-label="Zoom in"
          title="Zoom in"
          data-name="zoom"
          data-active={railZoomActive ? 'true' : 'false'}
          disabled={!activePane?.candles.length}
          onClick={handleRailZoomToggle}
        >
          <span className="drawing-tool-icon rail-zoom" aria-hidden="true">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width={28} height={28} fill="currentColor">
              <path d="M17.646 18.354l4 4 .708-.708-4-4z" />
              <path d="M12.5 21a8.5 8.5 0 1 1 0-17 8.5 8.5 0 0 1 0 17zm0-1a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15z" />
              <path d="M9 13h7v-1H9z" />
              <path d="M13 16V9h-1v7z" />
          </svg>
        </span>
      </button>
        {railZoomHistory.length > 0 && (
          <button type="button" aria-label="Zoom out" title="Zoom out" data-name="zoom-out" onClick={handleRailZoomOut}>
            <span className="drawing-tool-icon rail-zoom" aria-hidden="true">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width={28} height={28} fill="currentColor">
                <path d="M17.646 18.354l4 4 .708-.708-4-4z" />
                <path d="M12.5 21a8.5 8.5 0 1 1 0-17 8.5 8.5 0 0 1 0 17zm0-1a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15z" />
                <path d="M9 13h7v-1H9z" />
              </svg>
            </span>
          </button>
        )}
      </div>
      <div className="drawing-tool-group">
        <button
          type="button"
          aria-label={`${magnetModeLabel}. Snaps drawings to candle OHLC values.`}
          aria-haspopup="menu"
          aria-expanded={activeDrawingMenu === 'magnet'}
          title={`${magnetModeLabel}. Select magnet type. Ctrl/Cmd temporarily toggles while drawing.`}
          data-name="magnet"
          data-active={drawingMagnetMode !== 'off'}
          data-magnet-mode={drawingMagnetMode}
          onClick={() => toggleDrawingMenu('magnet')}
        >
          <span className="drawing-tool-icon magnet" aria-hidden="true">
            <Magnet size={21} strokeWidth={1.85} />
          </span>
        </button>
        {activeDrawingMenu === 'magnet' && (
          <div className="drawing-tool-menu magnet-menu" role="menu" aria-label="Magnet mode">
            {DRAWING_MAGNET_MENU_ENTRIES.map((entry) => (
              <button
                key={entry.mode}
                type="button"
                className="drawing-tool-menu-item magnet-menu-item"
                role="menuitemradio"
                aria-checked={drawingMagnetMode === entry.mode}
                data-active={drawingMagnetMode === entry.mode}
                onClick={() => selectDrawingMagnetMode(entry.mode)}
              >
                <span className="drawing-tool-icon magnet-menu-check" aria-hidden="true">
                  {drawingMagnetMode === entry.mode ? <Check size={15} strokeWidth={2.2} /> : null}
                </span>
                <span>{entry.label}</span>
                <span className="magnet-menu-description">{entry.description}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

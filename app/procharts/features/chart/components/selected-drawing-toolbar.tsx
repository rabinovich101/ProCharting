import {
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import {
  Bell,
  Bookmark,
  Check,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  Layers,
  Lock,
  MoreHorizontal,
  Pencil,
  Settings,
  Trash2,
  Type,
  Unlock,
  X,
} from 'lucide-react';

import { NumberInput } from '@/components/ui/number-input';
import { clamp } from '@/features/chart/lib/math';
import {
  getDrawingLineWidthOptions,
  getMaxDrawingLineWidth,
  supportsDrawingLineWidth,
} from '@/features/chart/lib/drawing-tools';
import { colorToInputValue, hexToRgba } from '@/features/chart/lib/color';
import {
  TEXT_TABLE_DEFAULT_COLS,
  TEXT_TABLE_DEFAULT_ROWS,
  TEXT_TABLE_MAX_COLS,
  TEXT_TABLE_MAX_ROWS,
} from '@/features/chart/lib/text-drawing-model';
import type { DrawingToolId } from '@/features/chart/types/drawing-tools';
import type {
  ChartDrawing,
  ChartDrawingAnchor,
  DrawingAlertCondition,
  DrawingAlertFrequency,
  DrawingArrowEnd,
  DrawingExtendMode,
  DrawingLineStyle,
  DrawingSettingsTab,
  DrawingStatsPosition,
  DrawingStatsSelectValue,
  DrawingStatsState,
  DrawingTextAlignment,
  DrawingTextVerticalAlignment,
  DrawingToolbarMenuId,
  DrawingVisibilityMode,
} from '@/features/chart/types/drawings';
import { DRAWING_TOOL_LABELS } from '../data/drawing-tool-catalog';
import type { MenuOption } from './toolbar-dropdown';

const DRAWING_COLOR_SWATCHES = ['#2962ff', '#089981', '#f23645', '#ff9800', '#9c27b0', '#ffffff', '#000000'];
const DRAWING_TEXT_SIZE_OPTIONS = [10, 12, 14, 16, 18, 20] as const;
const DRAWING_LINE_STYLE_OPTIONS: Array<{ value: DrawingLineStyle; label: string }> = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
];
const DRAWING_EXTEND_OPTIONS: Array<{ value: DrawingExtendMode; label: string }> = [
  { value: 'none', label: "Don't extend" },
  { value: 'left', label: 'Extend left' },
  { value: 'right', label: 'Extend right' },
  { value: 'both', label: 'Extend both' },
];
const DRAWING_ARROW_END_OPTIONS: Array<{ value: DrawingArrowEnd; label: string }> = [
  { value: 'none', label: 'Normal' },
  { value: 'arrow', label: 'Arrow' },
];
const DRAWING_TEXT_ALIGNMENT_OPTIONS: Array<{ value: DrawingTextAlignment; label: string }> = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
];
const DRAWING_TEXT_VERTICAL_ALIGNMENT_OPTIONS: Array<{ value: DrawingTextVerticalAlignment; label: string }> = [
  { value: 'top', label: 'Top' },
  { value: 'middle', label: 'Middle' },
  { value: 'bottom', label: 'Bottom' },
];
const DRAWING_STATS_POSITION_OPTIONS: Array<{ value: DrawingStatsPosition; label: string }> = [
  { value: 'above', label: 'Above' },
  { value: 'below', label: 'Below' },
  { value: 'right', label: 'Right' },
  { value: 'center', label: 'Center' },
];
const DRAWING_SETTINGS_TABS: Array<{ value: DrawingSettingsTab; label: string }> = [
  { value: 'style', label: 'Style' },
  { value: 'text', label: 'Text' },
  { value: 'coordinates', label: 'Coordinates' },
  { value: 'visibility', label: 'Visibility' },
];
const DRAWING_STATS_SELECT_OPTIONS: Array<{ value: DrawingStatsSelectValue; label: string }> = [
  { value: 'hidden', label: 'Hidden' },
  { value: 'priceRange', label: 'Price range' },
  { value: 'percentChange', label: 'Percent change' },
  { value: 'change', label: 'Change' },
  { value: 'barsRange', label: 'Bars range' },
  { value: 'dateTimeRange', label: 'Date/time range' },
  { value: 'distance', label: 'Distance' },
  { value: 'angle', label: 'Angle' },
  { value: 'all', label: 'All stats' },
];
const DRAWING_ALERT_CONDITION_OPTIONS: Array<{ value: DrawingAlertCondition; label: string }> = [
  { value: 'crossing', label: 'Crossing' },
  { value: 'crossing-up', label: 'Crossing up' },
  { value: 'crossing-down', label: 'Crossing down' },
  { value: 'greater-than', label: 'Greater than' },
  { value: 'less-than', label: 'Less than' },
];
const DRAWING_ALERT_FREQUENCY_OPTIONS: Array<{ value: DrawingAlertFrequency; label: string }> = [
  { value: 'only-once', label: 'Only once' },
  { value: 'once-per-bar', label: 'Once per bar' },
  { value: 'once-per-bar-close', label: 'Once per bar close' },
];
const DRAWING_VISIBILITY_OPTIONS: Array<{ value: DrawingVisibilityMode; label: string; description: string }> = [
  { value: 'all', label: 'All intervals', description: 'Visible on every chart interval' },
  { value: 'intraday', label: 'Intraday only', description: '1m through 12H intervals' },
  { value: 'daily-plus', label: 'Daily and above', description: '1D, 1W, and 1M intervals' },
];
const DRAWING_VISIBILITY_GROUPS: Array<{
  id: string;
  label: string;
  min?: number;
  max?: number;
  timeframes: string[];
}> = [
  { id: 'ticks', label: 'Ticks', timeframes: [] },
  { id: 'seconds', label: 'Seconds', min: 1, max: 59, timeframes: [] },
  { id: 'minutes', label: 'Minutes', min: 1, max: 59, timeframes: ['1m', '5m', '15m', '30m'] },
  { id: 'hours', label: 'Hours', min: 1, max: 24, timeframes: ['1h', '4h', '8h', '12h'] },
  { id: 'days', label: 'Days', min: 1, max: 366, timeframes: ['1d'] },
  { id: 'weeks', label: 'Weeks', min: 1, max: 52, timeframes: ['1w'] },
  { id: 'months', label: 'Months', min: 1, max: 12, timeframes: ['1M'] },
  { id: 'ranges', label: 'Ranges', timeframes: [] },
];

const isFibExtendableDrawingTool = (kind: DrawingToolId) =>
  kind === 'fib-retracement' || kind === 'fib-extension' || kind === 'fib-channel';


interface SelectedDrawingToolbarProps {
  paneIndex: number;
  DRAWING_DEFAULT_COLOR: string;
  DRAWING_DEFAULT_TEXT_COLOR: string;
  TIMEFRAME_OPTIONS: Array<MenuOption<string>>;
  activeDrawingSettingsTab: DrawingSettingsTab;
  activeDrawingToolbarMenu: DrawingToolbarMenuId | null;
  applyDrawingStylePreset: () => void;
  copySelectedDrawing: () => void;
  createDrawingStatsFromSelectValue: (
    currentStats: DrawingStatsState,
    value: DrawingStatsSelectValue
  ) => DrawingStatsState;
  drawingToolbarPosition: { paneIndex: number } | null;
  drawingToolbarStatus: string;
  duplicateSelectedDrawing: () => void;
  formatFibLevelValue: (value: number) => string;
  getCurrentAnchorLogicalIndex: (paneIndex: number, anchor: ChartDrawingAnchor) => number;
  getDrawingStatsSelectValue: (stats: DrawingStatsState) => DrawingStatsSelectValue;
  getFibLevelColor: (value: number) => string;
  getSelectedDrawingForPane: (paneIndex: number) => ChartDrawing | null;
  getSelectedDrawingToolbarStyle: (paneIndex: number) => CSSProperties | null;
  handleDrawingToolbarDragEnd: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  handleDrawingToolbarDragMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  handleDrawingToolbarDragStart: (paneIndex: number, event: ReactPointerEvent<HTMLButtonElement>) => void;
  hasInlineTextEditor: (kind: DrawingToolId) => boolean;
  isChannelDrawingTool: (kind: DrawingToolId) => boolean;
  isClassicLineDrawingTool: (kind: DrawingToolId) => boolean;
  isContentDrawingTool: (kind: DrawingToolId) => boolean;
  isFibDrawingTool: (kind: DrawingToolId) => boolean;
  isTextDrawingTool: (kind: DrawingToolId) => boolean;
  isTwoAnchorDrawingTool: (kind: DrawingToolId) => boolean;
  moveSelectedDrawingVisualOrder: (direction: 'front' | 'back') => void;
  patchSelectedDrawing: (updates: Partial<ChartDrawing>) => void;
  removeSelectedDrawing: () => void;
  resetSelectedDrawingStyle: () => void;
  resizeTableCells: (cells: string[][] | undefined, rows: number, cols: number) => string[][];
  saveDrawingStylePreset: (drawing: ChartDrawing) => void;
  selectedDrawingToolbarRef: RefObject<HTMLDivElement | null>;
  setActiveDrawingSettingsTab: (tab: DrawingSettingsTab) => void;
  setActiveDrawingToolbarMenu: (menu: DrawingToolbarMenuId | null) => void;
  setDrawingToolbarStatus: (status: string) => void;
  toggleDrawingToolbarMenu: (menu: DrawingToolbarMenuId) => void;
  toggleSelectedDrawingLock: () => void;
  updateSelectedDrawingAnchor: (anchorIndex: number, updates: Partial<ChartDrawingAnchor>) => void;
}

/**
 * TradingView's floating toolbar for the selected drawing: the quick row (color,
 * line style, text, visibility, templates, alert, lock, more) plus the settings
 * dialog behind it. Owns no state — the open menu, the settings tab and the
 * status line all live in `ChartWorkspace` so the chart's dirty gate still sees a
 * parent render (see docs/architecture/chart-canvas.md "Chart Render Loop Contract").
 */
export function SelectedDrawingToolbar({
  paneIndex,
  DRAWING_DEFAULT_COLOR,
  DRAWING_DEFAULT_TEXT_COLOR,
  TIMEFRAME_OPTIONS,
  activeDrawingSettingsTab,
  activeDrawingToolbarMenu,
  applyDrawingStylePreset,
  copySelectedDrawing,
  createDrawingStatsFromSelectValue,
  drawingToolbarPosition,
  drawingToolbarStatus,
  duplicateSelectedDrawing,
  formatFibLevelValue,
  getCurrentAnchorLogicalIndex,
  getDrawingStatsSelectValue,
  getFibLevelColor,
  getSelectedDrawingForPane,
  getSelectedDrawingToolbarStyle,
  handleDrawingToolbarDragEnd,
  handleDrawingToolbarDragMove,
  handleDrawingToolbarDragStart,
  hasInlineTextEditor,
  isChannelDrawingTool,
  isClassicLineDrawingTool,
  isContentDrawingTool,
  isFibDrawingTool,
  isTextDrawingTool,
  isTwoAnchorDrawingTool,
  moveSelectedDrawingVisualOrder,
  patchSelectedDrawing,
  removeSelectedDrawing,
  resetSelectedDrawingStyle,
  resizeTableCells,
  saveDrawingStylePreset,
  selectedDrawingToolbarRef,
  setActiveDrawingSettingsTab,
  setActiveDrawingToolbarMenu,
  setDrawingToolbarStatus,
  toggleDrawingToolbarMenu,
  toggleSelectedDrawingLock,
  updateSelectedDrawingAnchor,
}: SelectedDrawingToolbarProps) {
  const [visibilityRangeValues, setVisibilityRangeValues] = useState<Record<string, number>>({});
  const drawing = getSelectedDrawingForPane(paneIndex);
  const style = getSelectedDrawingToolbarStyle(paneIndex);
  if (!drawing || !style) return null;
  const isTextToolDrawing = isTextDrawingTool(drawing.kind);
  // Thickness is offered wherever the painter actually reads `lineWidth`. The drawing's own
  // width joins the presets so a restored off-preset value still selects.
  const supportsLineWidth = supportsDrawingLineWidth(drawing.kind);
  const maxLineWidth = getMaxDrawingLineWidth(drawing.kind);
  const lineWidthOptions = Array.from(
    new Set([...getDrawingLineWidthOptions(drawing.kind), drawing.lineWidth])
  ).sort((first, second) => first - second);
  // The plain Text tool has no shape fill — its toolbar color button edits the text color instead.
  const toolbarColorTargetsText = drawing.kind === 'text';
  const toolbarColorValue = toolbarColorTargetsText ? drawing.textColor : drawing.color;
  const patchToolbarColor = (value: string) =>
    patchSelectedDrawing(toolbarColorTargetsText ? { textColor: value } : { color: value });
  // TradingView's Center placement belongs to the trend-line stats card; the older stats box the
  // other tools draw has no centre rule, so they are not offered it.
  const statsPositionOptions = DRAWING_STATS_POSITION_OPTIONS.filter(
    (option) => option.value !== 'center' || drawing.kind === 'info-line' || drawing.kind === 'trend-line'
  );
  const drawingCoordinatePoints = drawing.anchors.map((anchor) => ({
    ...anchor,
    logicalIndex: getCurrentAnchorLogicalIndex(paneIndex, anchor),
  }));
  const pointOne = drawingCoordinatePoints[0];
  const pointTwo = drawingCoordinatePoints[1];
  const usesTabbedSettingsDialog = true;
  // TradingView's path has no text, alert, coordinates, price labels or stats. A path saved
  // with any of them in use keeps that control, so it can still be edited or turned off.
  const isPathDrawing = drawing.kind === 'path';
  const offersTextControls = !isPathDrawing || Boolean(drawing.showText && drawing.text);
  const offersAlertControl = !isTextToolDrawing && (!isPathDrawing || drawing.alertEnabled);
  const offersPriceLabelsControl = !isPathDrawing || drawing.showPriceLabels;
  const offersStatsControls =
    drawing.kind !== 'regression-trend' &&
    (!isPathDrawing || Object.values(drawing.stats).some((value) => value === true));
  const settingsTabs = isPathDrawing
    ? DRAWING_SETTINGS_TABS.filter(
        (tab) => tab.value === 'style' || tab.value === 'visibility' || (tab.value === 'text' && offersTextControls)
      )
    : DRAWING_SETTINGS_TABS;
  // The selected tab is shared by every drawing; one this drawing does not have shows Style.
  const activeSettingsTab = settingsTabs.some((tab) => tab.value === activeDrawingSettingsTab)
    ? activeDrawingSettingsTab
    : 'style';
  const closeDrawingSettingsDialog = () => {
    setActiveDrawingToolbarMenu(null);
    setDrawingToolbarStatus('');
  };
  const handleDrawingSettingsTemplateAction = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const action = event.target.value;
    event.target.value = '';

    if (action === 'save') {
      saveDrawingStylePreset(drawing);
    } else if (action === 'apply') {
      applyDrawingStylePreset();
    } else if (action === 'reset') {
      resetSelectedDrawingStyle();
    }
  };
  const isVisibilityGroupChecked = (group: (typeof DRAWING_VISIBILITY_GROUPS)[number]) =>
    group.timeframes.length === 0 ||
    group.timeframes.every((timeframe) => drawing.timeframeVisibility[timeframe] !== false);
  const updateVisibilityGroup = (
    group: (typeof DRAWING_VISIBILITY_GROUPS)[number],
    checked: boolean
  ) => {
    if (group.timeframes.length === 0) return;

    patchSelectedDrawing({
      timeframeVisibility: {
        ...drawing.timeframeVisibility,
        ...group.timeframes.reduce<Record<string, boolean>>((nextVisibility, timeframe) => {
          nextVisibility[timeframe] = checked;
          return nextVisibility;
        }, {}),
      },
    });
  };
  const renderDialogFooter = () => (
    <div className="drawing-settings-dialog-footer">
      <select
        aria-label="Drawing template action"
        className="drawing-settings-template-select"
        defaultValue=""
        onChange={handleDrawingSettingsTemplateAction}
      >
        <option value="">Template</option>
        <option value="save">Save current style</option>
        <option value="apply">Apply saved style</option>
        <option value="reset">Reset style</option>
      </select>
      <div className="drawing-settings-dialog-actions">
        <button type="button" onClick={closeDrawingSettingsDialog}>
          Cancel
        </button>
        <button type="button" className="drawing-settings-ok-button" onClick={closeDrawingSettingsDialog}>
          Ok
        </button>
      </div>
    </div>
  );
  const renderDrawingSettingsTabPanel = () => {
    if (activeSettingsTab === 'style' && isTextToolDrawing) {
      const tableRows = clamp(drawing.tableRows ?? TEXT_TABLE_DEFAULT_ROWS, 1, TEXT_TABLE_MAX_ROWS);
      const tableCols = clamp(drawing.tableCols ?? TEXT_TABLE_DEFAULT_COLS, 1, TEXT_TABLE_MAX_COLS);
      const updateTableSize = (rows: number, cols: number) => {
        const nextRows = clamp(Math.round(rows), 1, TEXT_TABLE_MAX_ROWS);
        const nextCols = clamp(Math.round(cols), 1, TEXT_TABLE_MAX_COLS);
        patchSelectedDrawing({
          tableRows: nextRows,
          tableCols: nextCols,
          tableCells: resizeTableCells(drawing.tableCells, nextRows, nextCols),
        });
      };

      return (
        <div className="drawing-settings-tab-panel">
          {drawing.kind === 'image' && (
            <label className="drawing-settings-row">
              <span>Opacity</span>
              <input
                type="range"
                min="10"
                max="100"
                value={Math.round(drawing.opacity * 100)}
                onChange={(event) =>
                  patchSelectedDrawing({ opacity: clamp(Number(event.target.value) / 100, 0.1, 1) })
                }
              />
            </label>
          )}
          {drawing.kind === 'post' && (
            <label className="drawing-settings-row">
              <span>Post link</span>
              <input
                type="text"
                value={drawing.contentUrl ?? ''}
                onChange={(event) => {
                  const nextUrl = event.target.value.slice(0, 300);
                  const handleMatch = nextUrl.match(/(?:x\.com|twitter\.com)\/(@?[A-Za-z0-9_]+)/i);
                  patchSelectedDrawing({
                    contentUrl: nextUrl,
                    contentMeta: handleMatch ? `@${handleMatch[1]!.replace(/^@/, '')}` : 'Post',
                  });
                }}
              />
            </label>
          )}
          {drawing.kind !== 'text' && !isContentDrawingTool(drawing.kind) && (
            <div className="drawing-settings-row">
              <span>
                {drawing.kind === 'signpost'
                  ? 'Stem color'
                  : drawing.kind === 'note'
                    ? 'Accent color'
                    : drawing.kind === 'flag-mark'
                      ? 'Flag color'
                      : 'Background color'}
              </span>
              <div className="drawing-settings-inline-controls">
                <label className="drawing-settings-color-picker" aria-label="Drawing color">
                  <input
                    type="color"
                    value={colorToInputValue(drawing.color, DRAWING_DEFAULT_COLOR)}
                    onChange={(event) => patchSelectedDrawing({ color: event.target.value })}
                  />
                  <span style={{ backgroundColor: drawing.color }} aria-hidden="true" />
                </label>
                {drawing.kind === 'callout' && (
                  <input
                    type="range"
                    aria-label="Background opacity"
                    min="10"
                    max="100"
                    value={Math.round(drawing.opacity * 100)}
                    onChange={(event) =>
                      patchSelectedDrawing({ opacity: clamp(Number(event.target.value) / 100, 0.1, 1) })
                    }
                  />
                )}
              </div>
            </div>
          )}
          {drawing.kind === 'table' && (
            <>
              <label className="drawing-settings-row">
                <span>Rows</span>
                <NumberInput
                  min={1}
                  max={TEXT_TABLE_MAX_ROWS}
                  value={tableRows}
                  onValueChange={(rows) => updateTableSize(rows, tableCols)}
                />
              </label>
              <label className="drawing-settings-row">
                <span>Columns</span>
                <NumberInput
                  min={1}
                  max={TEXT_TABLE_MAX_COLS}
                  value={tableCols}
                  onValueChange={(cols) => updateTableSize(tableRows, cols)}
                />
              </label>
            </>
          )}
          {hasInlineTextEditor(drawing.kind) && drawing.kind !== 'table' && (
            <span className="drawing-settings-section-label">
              Double-click the drawing on the chart to edit its text inline.
            </span>
          )}
          {drawing.kind === 'table' && (
            <span className="drawing-settings-section-label">
              Double-click a cell on the chart to edit its content.
            </span>
          )}
        </div>
      );
    }

    if (activeSettingsTab === 'style') {
      return (
        <div className="drawing-settings-tab-panel">
          <div className="drawing-settings-row">
            <span>Line</span>
            <div className="drawing-settings-inline-controls">
              <label className="drawing-settings-color-picker" aria-label="Line color">
                <input
                  type="color"
                  value={colorToInputValue(drawing.color, DRAWING_DEFAULT_COLOR)}
                  onChange={(event) => patchSelectedDrawing({ color: event.target.value })}
                />
                <span style={{ backgroundColor: drawing.color }} aria-hidden="true" />
              </label>
              <select
                aria-label="Line style"
                className="drawing-settings-line-select"
                value={drawing.lineStyle}
                onChange={(event) => patchSelectedDrawing({ lineStyle: event.target.value as DrawingLineStyle })}
              >
                {DRAWING_LINE_STYLE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              {/* Channels never paint arrow ends (the painter skips them), so offering the
                  toggles here would be a dead control. */}
              {((isClassicLineDrawingTool(drawing.kind) && !isChannelDrawingTool(drawing.kind)) ||
                drawing.kind === 'arrow' ||
                isPathDrawing) && (
                <>
                  <button
                    type="button"
                    className="drawing-settings-end-button"
                    aria-label="Toggle left arrow end"
                    data-active={drawing.leftEnd === 'arrow'}
                    onClick={() => patchSelectedDrawing({ leftEnd: drawing.leftEnd === 'arrow' ? 'none' : 'arrow' })}
                  >
                    <span className="drawing-settings-line-end-sample" data-end="left" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="drawing-settings-end-button"
                    aria-label="Toggle right arrow end"
                    data-active={drawing.rightEnd === 'arrow'}
                    onClick={() => patchSelectedDrawing({ rightEnd: drawing.rightEnd === 'arrow' ? 'none' : 'arrow' })}
                  >
                    <span className="drawing-settings-line-end-sample" data-end="right" aria-hidden="true" />
                  </button>
                </>
              )}
            </div>
          </div>
          {supportsLineWidth && (
            <label className="drawing-settings-row">
              <span>Thickness</span>
              <select
                value={drawing.lineWidth}
                onChange={(event) =>
                  patchSelectedDrawing({ lineWidth: clamp(Number(event.target.value), 1, maxLineWidth) })
                }
              >
                {lineWidthOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}px
                  </option>
                ))}
              </select>
            </label>
          )}
          {/* Channels honour extend too, matching TradingView's Extend Left/Right Line
              checkboxes. flat-top-bottom and disjoint-channel ignore it, so they stay out. */}
          {(drawing.kind === 'trend-line' ||
            drawing.kind === 'parallel-channel' ||
            drawing.kind === 'regression-trend' ||
            isFibExtendableDrawingTool(drawing.kind)) && (
            <label className="drawing-settings-row">
              <span>Extend</span>
              <select
                value={drawing.extend}
                onChange={(event) => patchSelectedDrawing({ extend: event.target.value as DrawingExtendMode })}
              >
                {DRAWING_EXTEND_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {isFibDrawingTool(drawing.kind) && (
            <>
              {(isFibExtendableDrawingTool(drawing.kind) || drawing.kind === 'fib-spiral') && (
                <label className="drawing-settings-checkbox-row">
                  <input
                    type="checkbox"
                    checked={drawing.fibReverse}
                    onChange={(event) => patchSelectedDrawing({ fibReverse: event.target.checked })}
                  />
                  <span>{drawing.kind === 'fib-spiral' ? 'Counterclockwise' : 'Reverse'}</span>
                </label>
              )}
              {drawing.fibLevels.length > 0 && (
                <>
                  <label className="drawing-settings-checkbox-row">
                    <input
                      type="checkbox"
                      checked={drawing.fibShowLevelLabels}
                      onChange={(event) => patchSelectedDrawing({ fibShowLevelLabels: event.target.checked })}
                    />
                    <span>Level labels</span>
                  </label>
                  {(drawing.kind === 'fib-retracement' || drawing.kind === 'fib-extension') && (
                    <label className="drawing-settings-checkbox-row">
                      <input
                        type="checkbox"
                        checked={drawing.fibShowPriceLabels}
                        onChange={(event) => patchSelectedDrawing({ fibShowPriceLabels: event.target.checked })}
                      />
                      <span>Prices in labels</span>
                    </label>
                  )}
                  {drawing.kind !== 'fib-time-zone' && drawing.kind !== 'fib-trend-time' && (
                    <label className="drawing-settings-checkbox-row">
                      <input
                        type="checkbox"
                        checked={drawing.fibBackground}
                        onChange={(event) => patchSelectedDrawing({ fibBackground: event.target.checked })}
                      />
                      <span>Background</span>
                    </label>
                  )}
                  <span className="drawing-settings-section-label">Levels</span>
                  <div className="drawing-settings-fib-levels">
                    {drawing.fibLevels.map((level, index) => (
                      <div key={index} className="drawing-settings-fib-level-row">
                        <input
                          type="checkbox"
                          aria-label={`Toggle level ${formatFibLevelValue(level.value)}`}
                          checked={level.enabled}
                          onChange={(event) =>
                            patchSelectedDrawing({
                              fibLevels: drawing.fibLevels.map((current, currentIndex) =>
                                currentIndex === index ? { ...current, enabled: event.target.checked } : current
                              ),
                            })
                          }
                        />
                        <NumberInput
                          step="0.001"
                          aria-label={`Level ${index + 1} value`}
                          value={Number(formatFibLevelValue(level.value))}
                          onValueChange={(nextValue) =>
                            patchSelectedDrawing({
                              fibLevels: drawing.fibLevels.map((current, currentIndex) =>
                                currentIndex === index ? { ...current, value: nextValue } : current
                              ),
                            })
                          }
                        />
                        <label className="drawing-settings-color-picker" aria-label={`Level ${index + 1} color`}>
                          <input
                            type="color"
                            value={colorToInputValue(level.color, DRAWING_DEFAULT_COLOR)}
                            onChange={(event) =>
                              patchSelectedDrawing({
                                fibLevels: drawing.fibLevels.map((current, currentIndex) =>
                                  currentIndex === index ? { ...current, color: event.target.value } : current
                                ),
                              })
                            }
                          />
                          <span style={{ backgroundColor: level.color }} aria-hidden="true" />
                        </label>
                        <button
                          type="button"
                          className="drawing-settings-fib-level-remove"
                          aria-label={`Remove level ${formatFibLevelValue(level.value)}`}
                          onClick={() =>
                            patchSelectedDrawing({
                              fibLevels: drawing.fibLevels.filter((_, currentIndex) => currentIndex !== index),
                            })
                          }
                        >
                          ×
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      className="drawing-settings-fib-level-add"
                      disabled={drawing.fibLevels.length >= 24}
                      onClick={() => {
                        const lastLevel = drawing.fibLevels[drawing.fibLevels.length - 1];
                        const nextValue = lastLevel ? Number((lastLevel.value + 0.5).toFixed(3)) : 0;
                        patchSelectedDrawing({
                          fibLevels: [
                            ...drawing.fibLevels,
                            { value: nextValue, enabled: true, color: getFibLevelColor(nextValue) },
                          ],
                        });
                      }}
                    >
                      + Add level
                    </button>
                  </div>
                </>
              )}
            </>
          )}
          {/* The parallel channel has its own rail-midpoint handles and the regression trend has
              none, so neither offers TradingView's trend-line Middle point option. */}
          {isClassicLineDrawingTool(drawing.kind) &&
            drawing.kind !== 'parallel-channel' &&
            drawing.kind !== 'regression-trend' && (
            <label className="drawing-settings-checkbox-row">
              <input
                type="checkbox"
                checked={drawing.showMiddlePoint}
                onChange={(event) => patchSelectedDrawing({ showMiddlePoint: event.target.checked })}
              />
              <span>Middle point</span>
            </label>
          )}
          {isChannelDrawingTool(drawing.kind) && drawing.kind !== 'regression-trend' && (
            <label className="drawing-settings-checkbox-row">
              <input
                type="checkbox"
                checked={drawing.showMidline}
                onChange={(event) => patchSelectedDrawing({ showMidline: event.target.checked })}
              />
              <span>Middle line</span>
            </label>
          )}
          {isChannelDrawingTool(drawing.kind) && (
            <>
              <label className="drawing-settings-checkbox-row">
                <input
                  type="checkbox"
                  checked={drawing.fillBackground}
                  onChange={(event) => patchSelectedDrawing({ fillBackground: event.target.checked })}
                />
                <span>Background</span>
              </label>
              {drawing.fillBackground && (
                <label className="drawing-settings-row">
                  <span>Transparency</span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    value={drawing.backgroundTransparency}
                    onChange={(event) =>
                      patchSelectedDrawing({ backgroundTransparency: clamp(Number(event.target.value), 0, 100) })
                    }
                  />
                </label>
              )}
            </>
          )}
          {offersPriceLabelsControl && (
            <label className="drawing-settings-checkbox-row">
              <input
                type="checkbox"
                checked={drawing.showPriceLabels}
                onChange={(event) => patchSelectedDrawing({ showPriceLabels: event.target.checked })}
              />
              <span>Price labels</span>
            </label>
          )}
          {/* The regression trend has no stats (TradingView's has none), and its painter draws
              no card, so these controls would do nothing there. */}
          {offersStatsControls && (
            <>
              <span className="drawing-settings-section-label">Info</span>
              <label className="drawing-settings-row">
                <span>Stats</span>
                <select
                  value={getDrawingStatsSelectValue(drawing.stats)}
                  onChange={(event) =>
                    patchSelectedDrawing({
                      stats: createDrawingStatsFromSelectValue(
                        drawing.stats,
                        event.target.value as DrawingStatsSelectValue
                      ),
                    })
                  }
                >
                  {DRAWING_STATS_SELECT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="drawing-settings-row">
                <span>Stats position</span>
                <select
                  value={drawing.stats.position}
                  onChange={(event) =>
                    patchSelectedDrawing({
                      stats: { ...drawing.stats, position: event.target.value as DrawingStatsPosition },
                    })
                  }
                >
                  {statsPositionOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="drawing-settings-checkbox-row">
                <input
                  type="checkbox"
                  checked={drawing.stats.alwaysShow}
                  onChange={(event) =>
                    patchSelectedDrawing({ stats: { ...drawing.stats, alwaysShow: event.target.checked } })
                  }
                />
                <span>Always show stats</span>
              </label>
            </>
          )}
        </div>
      );
    }

    if (activeSettingsTab === 'text') {
      return (
        <div className="drawing-settings-tab-panel">
          <div className="drawing-settings-text-toolbar">
            <label className="drawing-settings-color-picker" aria-label="Text color">
              <input
                type="color"
                value={colorToInputValue(drawing.textColor, DRAWING_DEFAULT_TEXT_COLOR)}
                onChange={(event) => patchSelectedDrawing({ textColor: event.target.value })}
              />
              <span style={{ backgroundColor: drawing.textColor }} aria-hidden="true" />
            </label>
            <select
              aria-label="Text size"
              value={drawing.textSize}
              onChange={(event) => patchSelectedDrawing({ textSize: Number(event.target.value) })}
            >
              {DRAWING_TEXT_SIZE_OPTIONS.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="Bold text"
              data-active={drawing.textBold}
              onClick={() => patchSelectedDrawing({ textBold: !drawing.textBold })}
            >
              B
            </button>
            <button
              type="button"
              aria-label="Italic text"
              data-active={drawing.textItalic}
              onClick={() => patchSelectedDrawing({ textItalic: !drawing.textItalic })}
            >
              I
            </button>
          </div>
          <textarea
            aria-label="Drawing text"
            maxLength={120}
            placeholder="Add text"
            value={drawing.text}
            onChange={(event) =>
              patchSelectedDrawing({
                text: event.target.value,
                showText: event.target.value.trim().length > 0,
              })
            }
          />
          <label className="drawing-settings-row">
            <span>Text alignment</span>
            <div className="drawing-settings-inline-controls">
              <select
                aria-label="Text vertical alignment"
                value={drawing.textVerticalAlignment}
                onChange={(event) =>
                  patchSelectedDrawing({
                    textVerticalAlignment: event.target.value as DrawingTextVerticalAlignment,
                  })
                }
              >
                {DRAWING_TEXT_VERTICAL_ALIGNMENT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Text horizontal alignment"
                value={drawing.textAlignment}
                onChange={(event) =>
                  patchSelectedDrawing({ textAlignment: event.target.value as DrawingTextAlignment })
                }
              >
                {DRAWING_TEXT_ALIGNMENT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </label>
        </div>
      );
    }

    if (activeSettingsTab === 'coordinates') {
      return (
        <div className="drawing-settings-tab-panel">
          {drawingCoordinatePoints.map((point, index) => (
            <div key={index} className="drawing-settings-coordinate-row">
              {/* A regression trend's prices come from its fit, so only its bars are editable. */}
              <span>#{index + 1} {drawing.kind === 'regression-trend' ? '(bar)' : '(price, bar)'}</span>
              {drawing.kind !== 'regression-trend' && (
                <NumberInput
                  aria-label={`Point ${index + 1} price`}
                  value={Number(point.price.toFixed(2))}
                  step="0.01"
                  onValueChange={(price) => updateSelectedDrawingAnchor(index, { price })}
                />
              )}
              <NumberInput
                aria-label={`Point ${index + 1} bar`}
                value={Number(point.logicalIndex.toFixed(2))}
                step="0.25"
                onValueChange={(logicalIndex) =>
                  updateSelectedDrawingAnchor(index, { logicalIndex })
                }
              />
            </div>
          ))}
        </div>
      );
    }

    return (
      <div className="drawing-settings-tab-panel visibility">
        {DRAWING_VISIBILITY_GROUPS.map((group) => (
          <div key={group.id} className="drawing-settings-visibility-row">
            <label>
              <input
                type="checkbox"
                checked={isVisibilityGroupChecked(group)}
                onChange={(event) => updateVisibilityGroup(group, event.target.checked)}
              />
              <span>{group.label}</span>
            </label>
            {group.min !== undefined && group.max !== undefined && (
              <>
                <NumberInput
                  aria-label={`${group.label} minimum`}
                  min={group.min}
                  max={group.max}
                  value={visibilityRangeValues[`${group.id}-min`] ?? group.min}
                  onValueChange={(value) =>
                    setVisibilityRangeValues((current) => ({
                      ...current,
                      [`${group.id}-min`]: value,
                    }))
                  }
                />
                <span className="drawing-settings-range-track" aria-hidden="true">
                  <span />
                  <span />
                </span>
                <NumberInput
                  aria-label={`${group.label} maximum`}
                  min={group.min}
                  max={group.max}
                  value={visibilityRangeValues[`${group.id}-max`] ?? group.max}
                  onValueChange={(value) =>
                    setVisibilityRangeValues((current) => ({
                      ...current,
                      [`${group.id}-max`]: value,
                    }))
                  }
                />
              </>
            )}
          </div>
        ))}
      </div>
    );
  };
  const renderDrawingSettingsDialog = () => {
    if (activeDrawingToolbarMenu !== 'settings' || !usesTabbedSettingsDialog) return null;

    return (
      <div
        className="drawing-settings-dialog"
        role="dialog"
        aria-label={`${DRAWING_TOOL_LABELS[drawing.kind]} settings`}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="drawing-settings-dialog-header">
          <div className="drawing-settings-dialog-title">
            <strong>{DRAWING_TOOL_LABELS[drawing.kind]}</strong>
            <button type="button" aria-label="Rename drawing">
              <Pencil size={17} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
          <button type="button" aria-label="Close drawing settings" onClick={closeDrawingSettingsDialog}>
            <X size={24} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
        <div className="drawing-settings-tabs" role="tablist" aria-label="Drawing settings tabs">
          {settingsTabs.map((tab) => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={activeSettingsTab === tab.value}
              data-active={activeSettingsTab === tab.value}
              onClick={() => setActiveDrawingSettingsTab(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="drawing-settings-dialog-body">{renderDrawingSettingsTabPanel()}</div>
        {renderDialogFooter()}
      </div>
    );
  };
  const renderToolbarPanel = () => {
    if (!activeDrawingToolbarMenu) return null;
    if (activeDrawingToolbarMenu === 'settings' && usesTabbedSettingsDialog) return null;

    return (
      <div
        className={`drawing-toolbar-popover${
          activeDrawingToolbarMenu === 'more' ? ' drawing-toolbar-more-popover' : ''
        }`}
        role={activeDrawingToolbarMenu === 'more' || activeDrawingToolbarMenu === 'templates' ? 'menu' : 'group'}
        aria-label={`Drawing ${activeDrawingToolbarMenu} menu`}
        onMouseDown={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {activeDrawingToolbarMenu === 'templates' && (
          <>
            <strong>Drawing template</strong>
            <button type="button" role="menuitem" onClick={() => saveDrawingStylePreset(drawing)}>
              Save current style
            </button>
            <button type="button" role="menuitem" onClick={applyDrawingStylePreset}>
              Apply saved style
            </button>
            <button type="button" role="menuitem" onClick={resetSelectedDrawingStyle}>
              Reset style
            </button>
          </>
        )}
        {activeDrawingToolbarMenu === 'color' && (
          <>
            <strong>{toolbarColorTargetsText ? 'Text color' : isTextToolDrawing ? 'Color' : 'Line color'}</strong>
            <div className="drawing-toolbar-swatch-grid" aria-label="Preset colors">
              {DRAWING_COLOR_SWATCHES.map((color) => (
                <button
                  key={color}
                  type="button"
                  className="drawing-toolbar-color-option"
                  aria-label={`Set drawing color ${color}`}
                  data-active={toolbarColorValue.toLowerCase() === color.toLowerCase()}
                  onClick={() => patchToolbarColor(color)}
                >
                  <span style={{ backgroundColor: color }} aria-hidden="true" />
                </button>
              ))}
            </div>
            <label>
              <span>Custom</span>
              <input
                type="color"
                value={colorToInputValue(toolbarColorValue, DRAWING_DEFAULT_COLOR)}
                onChange={(event) => patchToolbarColor(event.target.value)}
              />
            </label>
            {!toolbarColorTargetsText && (
              <label>
                <span>Opacity</span>
                <input
                  type="range"
                  min="10"
                  max="100"
                  value={Math.round(drawing.opacity * 100)}
                  onChange={(event) => patchSelectedDrawing({ opacity: clamp(Number(event.target.value) / 100, 0.1, 1) })}
                />
              </label>
            )}
          </>
        )}
        {activeDrawingToolbarMenu === 'text' && (
          <>
            <strong>Text</strong>
            <label>
              <span>Show text</span>
              <input
                type="checkbox"
                checked={drawing.showText}
                onChange={(event) => patchSelectedDrawing({ showText: event.target.checked })}
              />
            </label>
            <label className="drawing-toolbar-stacked-label">
              <span>Text</span>
              <input
                type="text"
                maxLength={120}
                value={drawing.text}
                placeholder="Drawing note"
                onChange={(event) =>
                  patchSelectedDrawing({
                    text: event.target.value,
                    showText: event.target.value.trim().length > 0 ? true : drawing.showText,
                  })
                }
              />
            </label>
            <label>
              <span>Color</span>
              <input
                type="color"
                value={colorToInputValue(drawing.textColor, DRAWING_DEFAULT_TEXT_COLOR)}
                onChange={(event) => patchSelectedDrawing({ textColor: event.target.value })}
              />
            </label>
            <label>
              <span>Size</span>
              <select
                value={drawing.textSize}
                onChange={(event) => patchSelectedDrawing({ textSize: Number(event.target.value) })}
              >
                {DRAWING_TEXT_SIZE_OPTIONS.map((size) => (
                  <option key={size} value={size}>
                    {size}px
                  </option>
                ))}
              </select>
            </label>
            <div className="drawing-toolbar-choice-grid" role="group" aria-label="Text emphasis">
              <button
                type="button"
                data-active={drawing.textBold}
                onClick={() => patchSelectedDrawing({ textBold: !drawing.textBold })}
              >
                B
              </button>
              <button
                type="button"
                data-active={drawing.textItalic}
                onClick={() => patchSelectedDrawing({ textItalic: !drawing.textItalic })}
              >
                I
              </button>
            </div>
            <div className="drawing-toolbar-menu-list" role="radiogroup" aria-label="Text alignment">
              {DRAWING_TEXT_ALIGNMENT_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={drawing.textAlignment === option.value}
                  data-active={drawing.textAlignment === option.value}
                  onClick={() => patchSelectedDrawing({ textAlignment: option.value })}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </>
        )}
        {activeDrawingToolbarMenu === 'width' && (
          <>
            <strong>Line width</strong>
            <div className="drawing-toolbar-choice-grid" role="radiogroup" aria-label="Line width">
              {lineWidthOptions.map((lineWidth) => (
                <button
                  key={lineWidth}
                  type="button"
                  role="radio"
                  aria-checked={drawing.lineWidth === lineWidth}
                  data-active={drawing.lineWidth === lineWidth}
                  onClick={() => patchSelectedDrawing({ lineWidth })}
                >
                  {lineWidth}px
                </button>
              ))}
            </div>
          </>
        )}
        {activeDrawingToolbarMenu === 'style' && (
          <>
            <strong>Line style</strong>
            <div className="drawing-toolbar-menu-list" role="radiogroup" aria-label="Line style">
              {DRAWING_LINE_STYLE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={drawing.lineStyle === option.value}
                  data-active={drawing.lineStyle === option.value}
                  onClick={() => patchSelectedDrawing({ lineStyle: option.value })}
                >
                  <span className="drawing-line-sample" data-style={option.value} aria-hidden="true" />
                  {option.label}
                </button>
              ))}
            </div>
            <label>
              <span>Opacity</span>
              <input
                type="range"
                min="10"
                max="100"
                value={Math.round(drawing.opacity * 100)}
                onChange={(event) => patchSelectedDrawing({ opacity: clamp(Number(event.target.value) / 100, 0.1, 1) })}
              />
            </label>
            {((isClassicLineDrawingTool(drawing.kind) && !isChannelDrawingTool(drawing.kind)) ||
              drawing.kind === 'arrow') && (
              <>
                <label>
                  <span>Left end</span>
                  <select
                    value={drawing.leftEnd}
                    onChange={(event) => patchSelectedDrawing({ leftEnd: event.target.value as DrawingArrowEnd })}
                  >
                    {DRAWING_ARROW_END_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>Right end</span>
                  <select
                    value={drawing.rightEnd}
                    onChange={(event) => patchSelectedDrawing({ rightEnd: event.target.value as DrawingArrowEnd })}
                  >
                    {DRAWING_ARROW_END_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </>
        )}
        {activeDrawingToolbarMenu === 'settings' && (
          <>
            <strong>{DRAWING_TOOL_LABELS[drawing.kind]} settings</strong>
            <label>
              <span>Line</span>
              <select
                value={drawing.lineStyle}
                onChange={(event) => patchSelectedDrawing({ lineStyle: event.target.value as DrawingLineStyle })}
              >
                {DRAWING_LINE_STYLE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Width</span>
              <NumberInput
                min="1"
                max={maxLineWidth}
                value={drawing.lineWidth}
                onValueChange={(lineWidth) =>
                  patchSelectedDrawing({ lineWidth: clamp(lineWidth, 1, maxLineWidth) })
                }
              />
            </label>
            {isClassicLineDrawingTool(drawing.kind) && (
              <label>
                <span>Middle point</span>
                <input
                  type="checkbox"
                  checked={drawing.showMiddlePoint}
                  onChange={(event) => patchSelectedDrawing({ showMiddlePoint: event.target.checked })}
                />
              </label>
            )}
            <label>
              <span>Price labels</span>
              <input
                type="checkbox"
                checked={drawing.showPriceLabels}
                onChange={(event) => patchSelectedDrawing({ showPriceLabels: event.target.checked })}
              />
            </label>
            <span className="drawing-toolbar-section-label">Stats</span>
            <label>
              <span>Price range</span>
              <input
                type="checkbox"
                checked={drawing.stats.priceRange}
                onChange={(event) =>
                  patchSelectedDrawing({ stats: { ...drawing.stats, priceRange: event.target.checked } })
                }
              />
            </label>
            <label>
              <span>Percent change</span>
              <input
                type="checkbox"
                checked={drawing.stats.percentChange}
                onChange={(event) =>
                  patchSelectedDrawing({ stats: { ...drawing.stats, percentChange: event.target.checked } })
                }
              />
            </label>
            <label>
              <span>Change</span>
              <input
                type="checkbox"
                checked={drawing.stats.change}
                onChange={(event) =>
                  patchSelectedDrawing({ stats: { ...drawing.stats, change: event.target.checked } })
                }
              />
            </label>
            <label>
              <span>Bars range</span>
              <input
                type="checkbox"
                checked={drawing.stats.barsRange}
                onChange={(event) =>
                  patchSelectedDrawing({ stats: { ...drawing.stats, barsRange: event.target.checked } })
                }
              />
            </label>
            <label>
              <span>Date/time range</span>
              <input
                type="checkbox"
                checked={drawing.stats.dateTimeRange}
                onChange={(event) =>
                  patchSelectedDrawing({ stats: { ...drawing.stats, dateTimeRange: event.target.checked } })
                }
              />
            </label>
            <label>
              <span>Distance</span>
              <input
                type="checkbox"
                checked={drawing.stats.distance}
                onChange={(event) =>
                  patchSelectedDrawing({ stats: { ...drawing.stats, distance: event.target.checked } })
                }
              />
            </label>
            <label>
              <span>Angle</span>
              <input
                type="checkbox"
                checked={drawing.stats.angle}
                onChange={(event) =>
                  patchSelectedDrawing({ stats: { ...drawing.stats, angle: event.target.checked } })
                }
              />
            </label>
            <label>
              <span>Always show stats</span>
              <input
                type="checkbox"
                checked={drawing.stats.alwaysShow}
                onChange={(event) =>
                  patchSelectedDrawing({ stats: { ...drawing.stats, alwaysShow: event.target.checked } })
                }
              />
            </label>
            <label>
              <span>Stats position</span>
              <select
                value={drawing.stats.position}
                onChange={(event) =>
                  patchSelectedDrawing({ stats: { ...drawing.stats, position: event.target.value as DrawingStatsPosition } })
                }
              >
                {statsPositionOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {pointOne && (
              <div className="drawing-toolbar-coordinate-grid">
                <span>Point 1</span>
                <NumberInput
                  aria-label="Point 1 bar"
                  value={Number(pointOne.logicalIndex.toFixed(2))}
                  step="0.25"
                  onValueChange={(logicalIndex) => updateSelectedDrawingAnchor(0, { logicalIndex })}
                />
                <NumberInput
                  aria-label="Point 1 price"
                  value={Number(pointOne.price.toFixed(2))}
                  step="0.01"
                  onValueChange={(price) => updateSelectedDrawingAnchor(0, { price })}
                />
              </div>
            )}
            {isTwoAnchorDrawingTool(drawing.kind) && pointTwo && (
              <div className="drawing-toolbar-coordinate-grid">
                <span>Point 2</span>
                <NumberInput
                  aria-label="Point 2 bar"
                  value={Number(pointTwo.logicalIndex.toFixed(2))}
                  step="0.25"
                  onValueChange={(logicalIndex) => updateSelectedDrawingAnchor(1, { logicalIndex })}
                />
                <NumberInput
                  aria-label="Point 2 price"
                  value={Number(pointTwo.price.toFixed(2))}
                  step="0.01"
                  onValueChange={(price) => updateSelectedDrawingAnchor(1, { price })}
                />
              </div>
            )}
          </>
        )}
        {activeDrawingToolbarMenu === 'alert' && (
          <>
            <strong>{DRAWING_TOOL_LABELS[drawing.kind]} alert</strong>
            <label>
              <span>Condition</span>
              <select
                value={drawing.alertCondition}
                onChange={(event) =>
                  patchSelectedDrawing({ alertCondition: event.target.value as DrawingAlertCondition })
                }
              >
                {DRAWING_ALERT_CONDITION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Frequency</span>
              <select
                value={drawing.alertFrequency}
                onChange={(event) =>
                  patchSelectedDrawing({ alertFrequency: event.target.value as DrawingAlertFrequency })
                }
              >
                {DRAWING_ALERT_FREQUENCY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="drawing-toolbar-stacked-label">
              <span>Message</span>
              <input
                type="text"
                maxLength={160}
                value={drawing.alertMessage}
                placeholder="Drawing crossed"
                onChange={(event) => patchSelectedDrawing({ alertMessage: event.target.value })}
              />
            </label>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                patchSelectedDrawing({ alertEnabled: !drawing.alertEnabled });
                setDrawingToolbarStatus(drawing.alertEnabled ? 'Alert removed' : 'Alert created');
              }}
            >
              {drawing.alertEnabled ? 'Remove alert' : 'Create alert'}
            </button>
          </>
        )}
        {activeDrawingToolbarMenu === 'more' && (
          <div className="drawing-more-menu-shell">
            <div className="drawing-more-menu-branch">
              <button type="button" className="drawing-more-menu-row" role="menuitem" aria-haspopup="menu">
                <Layers className="drawing-more-menu-icon" size={19} strokeWidth={1.8} aria-hidden="true" />
                <span>Visual order</span>
                <ChevronRight className="drawing-more-menu-chevron" size={16} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <div className="drawing-more-submenu" role="menu" aria-label="Visual order">
                <button type="button" className="drawing-more-menu-row" role="menuitem" onClick={() => moveSelectedDrawingVisualOrder('front')}>
                  <span className="drawing-more-menu-icon" aria-hidden="true" />
                  <span>Bring to front</span>
                </button>
                <button type="button" className="drawing-more-menu-row" role="menuitem" onClick={() => moveSelectedDrawingVisualOrder('back')}>
                  <span className="drawing-more-menu-icon" aria-hidden="true" />
                  <span>Send to back</span>
                </button>
              </div>
            </div>
            <div className="drawing-more-menu-branch">
              <button type="button" className="drawing-more-menu-row" role="menuitem" aria-haspopup="menu">
                <span className="drawing-more-menu-icon" aria-hidden="true" />
                <span>Visibility on intervals</span>
                <ChevronRight className="drawing-more-menu-chevron" size={16} strokeWidth={1.8} aria-hidden="true" />
              </button>
              <div className="drawing-more-submenu visibility" role="menu" aria-label="Visibility on intervals">
                {DRAWING_VISIBILITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="drawing-more-menu-row"
                    role="menuitemradio"
                    aria-checked={drawing.visibility === option.value}
                    data-active={drawing.visibility === option.value}
                    onClick={() => patchSelectedDrawing({ visibility: option.value })}
                  >
                    <span className="drawing-more-menu-icon" aria-hidden="true">
                      {drawing.visibility === option.value && <Check size={16} strokeWidth={1.8} />}
                    </span>
                    <span>{option.label}</span>
                  </button>
                ))}
                <span className="drawing-more-menu-separator" role="presentation" />
                <div className="drawing-more-timeframes" role="group" aria-label="Timeframe visibility">
                  {TIMEFRAME_OPTIONS.map((option) => (
                    <label key={option.value}>
                      <span>{option.label}</span>
                      <input
                        type="checkbox"
                        checked={drawing.timeframeVisibility[option.value] !== false}
                        onChange={(event) =>
                          patchSelectedDrawing({
                            timeframeVisibility: {
                              ...drawing.timeframeVisibility,
                              [option.value]: event.target.checked,
                            },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="drawing-more-menu-row"
              role="menuitemcheckbox"
              aria-checked={drawing.syncGlobally}
              data-active={drawing.syncGlobally}
              onClick={() => patchSelectedDrawing({ syncGlobally: !drawing.syncGlobally })}
            >
              <span className="drawing-more-menu-icon" aria-hidden="true">
                {drawing.syncGlobally && <Check size={16} strokeWidth={1.8} />}
              </span>
              <span>Show on all symbols</span>
            </button>
            <span className="drawing-more-menu-separator" role="presentation" />
            <button type="button" className="drawing-more-menu-row" role="menuitem" onClick={duplicateSelectedDrawing}>
              <Copy className="drawing-more-menu-icon" size={18} strokeWidth={1.8} aria-hidden="true" />
              <span>Clone</span>
              <kbd>⌘ + Drag</kbd>
            </button>
            <button type="button" className="drawing-more-menu-row" role="menuitem" onClick={() => void copySelectedDrawing()}>
              <span className="drawing-more-menu-icon" aria-hidden="true" />
              <span>Copy</span>
              <kbd>⌘ + C</kbd>
            </button>
            <span className="drawing-more-menu-separator" role="presentation" />
            <button
              type="button"
              className="drawing-more-menu-row"
              role="menuitemcheckbox"
              aria-checked={!drawing.visible}
              onClick={() => patchSelectedDrawing({ visible: !drawing.visible })}
            >
              {drawing.visible ? (
                <EyeOff className="drawing-more-menu-icon" size={18} strokeWidth={1.8} aria-hidden="true" />
              ) : (
                <Eye className="drawing-more-menu-icon" size={18} strokeWidth={1.8} aria-hidden="true" />
              )}
              <span>{drawing.visible ? 'Hide' : 'Show'}</span>
            </button>
          </div>
        )}
        {drawingToolbarStatus && activeDrawingToolbarMenu !== 'more' && (
          <span className="drawing-toolbar-status">{drawingToolbarStatus}</span>
        )}
      </div>
    );
  };
  const lineSampleStyle = {
    color: hexToRgba(drawing.color, drawing.opacity),
    backgroundColor: drawing.lineStyle === 'solid' ? hexToRgba(drawing.color, drawing.opacity) : undefined,
  };

  return (
    <div
      className="drawing-floating-toolbar"
      ref={selectedDrawingToolbarRef}
      role="toolbar"
      aria-label="Selected drawing actions"
      data-locked={drawing.locked}
      data-user-positioned={drawingToolbarPosition?.paneIndex === paneIndex}
      style={style}
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="drawing-toolbar-drag-handle"
        aria-label="Move drawing toolbar"
        title="Move toolbar"
        onPointerDown={(event) => handleDrawingToolbarDragStart(paneIndex, event)}
        onPointerMove={handleDrawingToolbarDragMove}
        onPointerUp={handleDrawingToolbarDragEnd}
        onPointerCancel={handleDrawingToolbarDragEnd}
      >
        <GripVertical className="drawing-toolbar-icon" size={17} strokeWidth={2} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="Drawing templates"
        title="Templates"
        aria-expanded={activeDrawingToolbarMenu === 'templates'}
        data-active={activeDrawingToolbarMenu === 'templates'}
        onClick={() => toggleDrawingToolbarMenu('templates')}
      >
        <Bookmark className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
      </button>
      <span className="drawing-toolbar-divider" aria-hidden="true" />
      <button
        type="button"
        aria-label={toolbarColorTargetsText ? 'Drawing text color' : 'Drawing line color'}
        title={toolbarColorTargetsText ? 'Text color' : isTextToolDrawing ? 'Color' : 'Line color'}
        aria-expanded={activeDrawingToolbarMenu === 'color'}
        data-active={activeDrawingToolbarMenu === 'color'}
        onClick={() => toggleDrawingToolbarMenu('color')}
        className={toolbarColorTargetsText ? undefined : 'drawing-color-button'}
      >
        {toolbarColorTargetsText ? (
          <span className="drawing-color-swatch" style={{ backgroundColor: toolbarColorValue }} aria-hidden="true" />
        ) : (
          <>
            {/* TradingView's line-colour button: a pencil over a bar in the drawing's colour. */}
            <Pencil className="drawing-toolbar-icon" size={20} aria-hidden="true" />
            <span className="drawing-color-bar" style={{ backgroundColor: toolbarColorValue }} aria-hidden="true" />
          </>
        )}
      </button>
      {offersTextControls && (
        <button
          type="button"
          aria-label="Drawing text settings"
          title="Text"
          aria-expanded={activeDrawingToolbarMenu === 'text'}
          data-active={activeDrawingToolbarMenu === 'text'}
          onClick={() => toggleDrawingToolbarMenu('text')}
        >
          <Type className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
      {supportsLineWidth && (
        <button
          type="button"
          className="drawing-toolbar-wide-button"
          aria-label="Drawing line width"
          title="Line width"
          aria-expanded={activeDrawingToolbarMenu === 'width'}
          data-active={activeDrawingToolbarMenu === 'width'}
          onClick={() => toggleDrawingToolbarMenu('width')}
        >
          <span className="drawing-line-sample" data-style={drawing.lineStyle} style={lineSampleStyle} aria-hidden="true" />
          <span className="drawing-toolbar-value">{drawing.lineWidth}px</span>
        </button>
      )}
      {!isTextToolDrawing && (
        <button
          type="button"
          aria-label="Drawing line style"
          title="Line style"
          aria-expanded={activeDrawingToolbarMenu === 'style'}
          data-active={activeDrawingToolbarMenu === 'style'}
          onClick={() => toggleDrawingToolbarMenu('style')}
        >
          <span className="drawing-line-sample" data-style={drawing.lineStyle} style={lineSampleStyle} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        aria-label="Drawing settings"
        title="Settings"
        aria-expanded={activeDrawingToolbarMenu === 'settings'}
        data-active={activeDrawingToolbarMenu === 'settings'}
        onClick={() => toggleDrawingToolbarMenu('settings')}
      >
        <Settings className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
      </button>
      {offersAlertControl && (
        <button
          type="button"
          aria-label="Add alert to drawing"
          title="Add alert"
          aria-expanded={activeDrawingToolbarMenu === 'alert'}
          data-active={activeDrawingToolbarMenu === 'alert' || drawing.alertEnabled}
          onClick={() => toggleDrawingToolbarMenu('alert')}
        >
          <Bell className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        aria-label={drawing.locked ? 'Unlock drawing' : 'Lock drawing'}
        title={drawing.locked ? 'Unlock' : 'Lock'}
        onClick={toggleSelectedDrawingLock}
      >
        {drawing.locked ? (
          <Lock className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
        ) : (
          <Unlock className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
        )}
      </button>
      <button
        type="button"
        aria-label="Delete drawing"
        title={drawing.locked ? 'Unlock to delete' : 'Delete'}
        disabled={drawing.locked}
        onClick={removeSelectedDrawing}
      >
        <Trash2 className="drawing-toolbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="More drawing actions"
        title="More"
        aria-expanded={activeDrawingToolbarMenu === 'more'}
        data-active={activeDrawingToolbarMenu === 'more'}
        onClick={() => toggleDrawingToolbarMenu('more')}
      >
        <MoreHorizontal className="drawing-toolbar-icon" size={17} strokeWidth={2} aria-hidden="true" />
      </button>
      {renderToolbarPanel()}
      {renderDrawingSettingsDialog()}
    </div>
  );
}

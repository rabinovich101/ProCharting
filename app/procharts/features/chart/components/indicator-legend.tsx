import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import { ChevronDown, ChevronUp, Eye, EyeOff, MoreHorizontal, Settings, Trash2 } from 'lucide-react';
import { createPortal } from 'react-dom';

import { followsCandleScenario } from '@/features/chart/lib/candle-scenario';
import { formatIndicatorNumber } from '@/features/chart/lib/painters/indicators';
import type { Candle } from '@/features/chart/types/market';
import type {
  ChartSettingsState,
  IndicatorLegendTarget,
  IndicatorLegendValue,
  Palette,
} from '@/features/chart/types/rendering';
import {
  getIndicatorDefinition,
  getIndicatorPane,
  type ActiveIndicator,
  type IndicatorComputedSeries,
  type IndicatorDefinition,
} from '@/lib/indicators';
import { useIndicatorLegendCollapse } from './indicator-legend-collapse-context';

interface IndicatorLegendProps {
  paneIndex: number;
  /** Guests can inspect the baseline Volume study, but cannot mutate indicator state. */
  interactive: boolean;
  /** Only the pane that owns the shared legend measurement attaches `indicatorLegendRef`. */
  attachRef: boolean;
  chartSettings: ChartSettingsState;
  palette: Palette;
  /**
   * Structural on purpose: the legend reads `symbol` and `timeframe` off the pane, so it never
   * has to name `ChartPaneState`, which still lives in `chart-workspace.tsx`.
   */
  getPaneLegendSnapshot: (paneIndex: number) => {
    pane: { symbol: string; timeframe: string } | undefined;
    legendIndex: number;
    isHoveringBar: boolean;
    legendCandle: Candle | null;
  };
  paneIndicatorSeries: Array<Record<string, IndicatorComputedSeries>>;
  getIndicatorsForPane: (paneIndex: number) => ActiveIndicator[];
  getVisibleOscillatorIndicatorsForPane: (paneIndex: number) => ActiveIndicator[];
  getCollapsedPaneRowIds: (paneIndex: number) => ReadonlySet<string>;
  getValidMaximizedPaneRowId: (paneIndex: number) => string | null;
  getIndicatorLegendParts: (
    indicator: ActiveIndicator,
    symbol: string,
    chartTimeframe?: string,
  ) => { title: string; inputs: string };
  getIndicatorLegendValues: (args: {
    indicator: ActiveIndicator;
    definition: IndicatorDefinition;
    computed: IndicatorComputedSeries | undefined;
    legendIndex: number;
    isHoveringBar: boolean;
    legendCandle: Candle | null;
    defaultColor: string;
    positiveColor: string;
    negativeColor: string;
  }) => IndicatorLegendValue[];
  indicatorLegendRef: RefObject<HTMLDivElement | null>;
  indicatorPaneStackRefs: RefObject<Array<HTMLDivElement | null>>;
  indicatorPaneRowRefs: RefObject<Array<Record<string, HTMLDivElement | null>>>;
  indicatorSettingsTriggerRefs: RefObject<Record<string, HTMLButtonElement | null>>;
  settingsTarget: IndicatorLegendTarget | null;
  setSettingsTarget: (target: IndicatorLegendTarget | null) => void;
  moreTarget: IndicatorLegendTarget | null;
  setMoreTarget: Dispatch<SetStateAction<IndicatorLegendTarget | null>>;
  favoriteIndicatorIds: string[];
  openIndicatorSettings: (indicator: ActiveIndicator, paneIndex: number) => void;
  toggleIndicatorVisibility: (indicatorId: string) => void;
  toggleIndicatorFavorite: (definitionId: string) => void;
  duplicateIndicator: (indicatorId: string) => void;
  removeIndicator: (indicatorId: string) => void;
  moveIndicator: (indicatorId: string, direction: -1 | 1, visualGroupIds?: string[]) => void;
  /** Whether this pane is drawing a what-if scenario (DESIGN.md § What-if candles). */
  isCandleScenarioActive: boolean;
  /** False while something else owns the series, so a scenario cannot start (bar replay). */
  canStartCandleScenario: boolean;
  startCandleScenario: (paneIndex: number) => void;
  closeCandleScenario: () => void;
}

interface PriceLegendStackProps {
  paneIndex: number;
  collapsed: boolean;
  /** Drives re-measurement: adding a row past the cap does not resize the stack itself. */
  rowCount: number;
  setAutoCollapsed: (collapsed: boolean) => void;
  children: ReactNode;
}

/**
 * The price-pane legend stack, which owns its own fit. CSS caps it at the height its pane
 * can spare; this measures whether the rows still overflow that cap and, when they do,
 * reports it so the stack starts minimized behind the chevron rather than clipping a row
 * in half. The measurement stays live while collapsed because the collapsed stack is
 * hidden by `visibility`, so removing indicators un-minimizes it again.
 */
function PriceLegendStack({
  paneIndex,
  collapsed,
  rowCount,
  setAutoCollapsed,
  children,
}: PriceLegendStackProps) {
  const stackRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const stack = stackRef.current;
    if (!stack) return;

    const measure = () => {
      // 1px of slack: sub-pixel row heights round the two values apart on their own.
      setAutoCollapsed(stack.scrollHeight > stack.clientHeight + 1);
    };
    measure();

    // The pane, not the stack: past the cap the stack's own box stops changing size.
    // The stack too, though: its cap moves with the instrument legend's measured height,
    // and a legend that wraps shrinks the cap without the pane changing size at all.
    const pane = stack.parentElement;
    if (!pane || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [rowCount, setAutoCollapsed]);

  // A pane that stops rendering price rows must not leave the chevron minimized.
  useEffect(() => () => setAutoCollapsed(false), [setAutoCollapsed]);

  return (
    <div
      ref={stackRef}
      id={`price-indicator-legend-${paneIndex}`}
      className="indicator-legend-overlay indicator-legend-overlay-price"
      data-visual-pane="price"
      data-collapsed={collapsed}
      aria-hidden={collapsed}
      aria-label={`Price indicators pane ${paneIndex + 1}`}
    >
      {children}
    </div>
  );
}

interface IndicatorMorePanelProps {
  /** The row the menu belongs to; it is the anchor, and the portal leaves it behind. */
  anchor: HTMLDivElement | null;
  label: string;
  placement: 'above' | 'below';
  children: ReactNode;
}

/**
 * A legend row's action menu: portalled to the chart root and positioned in viewport
 * coordinates against its row.
 *
 * It cannot live inside the row. The price stack is a scroll container, which clips an
 * absolutely positioned descendant at its own edge — so the menu of every row past the
 * middle of a stack opened into nothing. `position: fixed` escapes that clip but not the
 * stacking order: `.indicator-legend-layer` is `z-index: 12` and creates a stacking
 * context, while the pane divider beside it is `z-index: 24`, so a menu long enough to
 * reach past the price pane was sliced in half by the divider. Portalling to
 * `.chart-terminal` puts it beside `.legend-context-menu` at the floating-menu tier, which
 * is where a menu belongs; the token variables it needs are declared there too, so it must
 * not go to `document.body`.
 */
function IndicatorMorePanel({ anchor, label, placement, children }: IndicatorMorePanelProps) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!node || !anchor) return;

    const place = () => {
      const rowRect = anchor.getBoundingClientRect();
      const { offsetHeight: height, offsetWidth: width } = node;
      // The shell's own box, not `innerHeight`: the chart is `100dvh`, and a mobile
      // browser's `innerHeight` counts the strip its own chrome is sitting on.
      const shell = node.offsetParent?.getBoundingClientRect() ?? {
        top: 0,
        bottom: window.innerHeight,
        left: 0,
        right: window.innerWidth,
      };
      const above = placement === 'above' || rowRect.bottom + 6 + height > shell.bottom - 4;
      // Right-aligned with its row, which is what the absolute `right: 0` used to mean.
      const left = Math.min(Math.max(shell.left + 4, rowRect.right - width), shell.right - width - 4);
      node.style.left = `${Math.round(left)}px`;
      node.style.top = `${Math.round(
        above ? Math.max(shell.top + 4, rowRect.top - 6 - height) : rowRect.bottom + 6,
      )}px`;
      node.dataset.placed = 'true';
    };

    place();
    window.addEventListener('resize', place);
    // Capture: a scroll inside the legend stack never reaches `window` by bubbling.
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [node, anchor, placement]);

  return createPortal(
    <div ref={setNode} className="indicator-more-panel" role="menu" aria-label={label}>
      {children}
    </div>,
    document.querySelector('.chart-terminal') ?? document.body,
  );
}

/**
 * One pane's indicator legend: the price-pane stack under the OHLC line, plus a portalled
 * legend inside each visible oscillator row so it sits at that row's top-left like
 * TradingView. Each row carries the title/inputs/values TradingView shows and the four
 * hover actions (hide, settings, remove, more) — of which a touch pointer keeps only
 * `more`, the other three moving into its panel (design/DESIGN.md § Legends).
 *
 * Its pane-local collapsed state comes from `PaneOverlays`. `setMoreTarget`/`setSettingsTarget`
 * and the six indicator mutators still come down as props, so row interactions re-render
 * `ChartWorkspace` and trip the chart's dirty gate — the invariant the `paintsAfterHideSma`
 * probe pins.
 */
export function IndicatorLegend({
  paneIndex,
  interactive,
  attachRef,
  chartSettings,
  palette,
  getPaneLegendSnapshot,
  paneIndicatorSeries,
  getIndicatorsForPane,
  getVisibleOscillatorIndicatorsForPane,
  getCollapsedPaneRowIds,
  getValidMaximizedPaneRowId,
  getIndicatorLegendParts,
  getIndicatorLegendValues,
  indicatorLegendRef,
  indicatorPaneStackRefs,
  indicatorPaneRowRefs,
  indicatorSettingsTriggerRefs,
  settingsTarget,
  setSettingsTarget,
  moreTarget,
  setMoreTarget,
  favoriteIndicatorIds,
  openIndicatorSettings,
  toggleIndicatorVisibility,
  toggleIndicatorFavorite,
  duplicateIndicator,
  removeIndicator,
  moveIndicator,
  isCandleScenarioActive,
  canStartCandleScenario,
  startCandleScenario,
  closeCandleScenario,
}: IndicatorLegendProps) {
  const {
    collapsed: indicatorLegendCollapsed,
    setAutoCollapsed: setIndicatorLegendAutoCollapsed,
    toggle: toggleIndicatorLegendCollapsed,
    toggleHost: indicatorLegendToggleHost,
  } = useIndicatorLegendCollapse();
  // The row the open menu hangs off. A state-backed callback ref rather than `useRef`
  // because the menu is portalled away and has to re-position once the row is mounted.
  const [moreAnchorRow, setMoreAnchorRow] = useState<HTMLDivElement | null>(null);
  const { pane, legendIndex, isHoveringBar, legendCandle } = getPaneLegendSnapshot(paneIndex);
  const activeIndicatorSeries = paneIndicatorSeries[paneIndex] ?? {};
  const paneIndicators = getIndicatorsForPane(paneIndex);

  const showAnyIndicatorLegendPart =
    chartSettings.showIndicatorLegend ||
    chartSettings.showIndicatorLegendTitles ||
    chartSettings.showIndicatorLegendInputs;
  if (!showAnyIndicatorLegendPart || paneIndicators.length === 0 || !pane || !legendCandle) {
    return null;
  }

  // Each visible oscillator renders in its OWN pane row below the price pane.
  // Its legend is portalled into that pane's stack (see return) so it sits at
  // the pane's top-left like TradingView — not floating in the price pane.
  const visiblePaneOscillatorIndicators = getVisibleOscillatorIndicatorsForPane(paneIndex);
  const collapsedRowIds = getCollapsedPaneRowIds(paneIndex);
  const maximizedRowId = getValidMaximizedPaneRowId(paneIndex);
  const renderedPaneOscillatorIndicators = visiblePaneOscillatorIndicators.filter(
    (indicator) =>
      !collapsedRowIds.has(indicator.id) &&
      (maximizedRowId === null || maximizedRowId === indicator.id)
  );
  const oscillatorGroupIds = visiblePaneOscillatorIndicators.map((indicator) => indicator.id);
  const oscillatorIdSet = new Set(oscillatorGroupIds);
  const indicatorPaneStack = indicatorPaneStackRefs.current[paneIndex] ?? null;
  const oscillatorRowNodes = indicatorPaneRowRefs.current[paneIndex] ?? {};
  const priceIndicators = paneIndicators.filter((indicator) => {
    const indicatorPane = getIndicatorPane(indicator);

    if (indicatorPane === 'price') return true;
    if (!indicator.visible) return true;
    // Volume is overlaid on the price pane, so its legend belongs in the
    // top-left price stack (under the OHLC legend) like TradingView — not as a
    // floating label down where the volume bars are drawn.
    if (indicatorPane === 'volume') return true;
    // Visible oscillators get a legend in their own pane (portalled below).
    if (indicatorPane === 'oscillator') return !oscillatorIdSet.has(indicator.id);
    return false;
  });
  const priceIndicatorIds = priceIndicators.map((indicator) => indicator.id);

  const renderLegendRow = (
    indicator: ActiveIndicator,
    settingsPlacement: 'above' | 'below',
    visualGroupIds: string[]
  ) => {
    const definition = getIndicatorDefinition(indicator.definitionId);
    const indicatorDisplayName = indicator.proScript?.title ?? definition.name;
    const computed = activeIndicatorSeries[indicator.id];
    const indicatorValues = getIndicatorLegendValues({
      indicator,
      definition,
      computed,
      legendIndex,
      isHoveringBar,
      legendCandle,
      defaultColor: palette.text,
      positiveColor: palette.green,
      negativeColor: palette.red,
    });
    const visualGroupIndex = visualGroupIds.indexOf(indicator.id);
    const canMoveUp = visualGroupIndex > 0;
    const canMoveDown = visualGroupIndex >= 0 && visualGroupIndex < visualGroupIds.length - 1;
    const legendParts = getIndicatorLegendParts(indicator, pane.symbol, pane.timeframe);
    const showLegendTitle =
      chartSettings.showIndicatorLegendTitles ||
      (chartSettings.showIndicatorLegendInputs && legendParts.inputs !== '');
    if (!showLegendTitle && !chartSettings.showIndicatorLegend) return null;

    const moreOpen = moreTarget?.indicatorId === indicator.id && moreTarget.paneIndex === paneIndex;

    return (
      <div
        key={`${paneIndex}-${indicator.id}`}
        ref={moreOpen ? setMoreAnchorRow : undefined}
        className="indicator-legend-row"
        data-visible={indicator.visible}
        data-settings-open={settingsTarget?.indicatorId === indicator.id && settingsTarget.paneIndex === paneIndex}
        data-more-open={moreOpen}
        data-settings-placement={settingsPlacement}
      >
        <div className="indicator-legend-main">
          {/* `display: contents` on a hover pointer, so the desktop row is laid out exactly
              as it was. On a touch pointer it becomes the row's only elastic part, and the
              title/values ellipsize inside it rather than pushing the action off the plot
              (design/DESIGN.md § Legends). */}
          <span className="indicator-legend-content">
            {showLegendTitle && (
              <span
                className="indicator-legend-title"
                // Phone width drops the inputs, but not when they are the whole title:
                // a row configured for inputs only would otherwise render nameless.
                data-inputs-only={!chartSettings.showIndicatorLegendTitles}
              >
                {chartSettings.showIndicatorLegendTitles ? legendParts.title : ''}
                {chartSettings.showIndicatorLegendInputs && legendParts.inputs !== '' ? (
                  <span className="indicator-legend-inputs">
                    {`${chartSettings.showIndicatorLegendTitles ? ' ' : ''}${legendParts.inputs}`}
                  </span>
                ) : (
                  ''
                )}
              </span>
            )}
            {chartSettings.showIndicatorLegend &&
              // Keyed by position, not label: an indicator may legitimately repeat a label
              // across its plots (two S/R levels can rate the same score).
              indicatorValues.map((item, valueIndex) => (
                <span
                  key={`${paneIndex}-${indicator.id}-${valueIndex}`}
                  className="indicator-legend-value"
                  style={{ color: item.color }}
                >
                  {formatIndicatorNumber(item.value)}
                  {item.suffix && Number.isFinite(item.value) ? item.suffix : null}
                </span>
              ))}
          </span>
          {interactive && (
            <span className="indicator-legend-actions">
              <button
                type="button"
                className="legend-action-button"
                data-legend-action="visibility"
                aria-label={`${indicator.visible ? 'Hide' : 'Show'} ${indicatorDisplayName}`}
                title={indicator.visible ? 'Hide' : 'Show'}
                onClick={() => toggleIndicatorVisibility(indicator.id)}
              >
                {indicator.visible ? (
                  <Eye aria-hidden="true" />
                ) : (
                  <EyeOff aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="legend-action-button"
                data-legend-action="settings"
                ref={(node) => {
                  if (node) indicatorSettingsTriggerRefs.current[indicator.id] = node;
                  else delete indicatorSettingsTriggerRefs.current[indicator.id];
                }}
                aria-label={`Settings for ${indicatorDisplayName}`}
                title="Settings"
                onClick={() => openIndicatorSettings(indicator, paneIndex)}
              >
                <Settings aria-hidden="true" />
              </button>
              <button
                type="button"
                className="legend-action-button"
                data-legend-action="remove"
                aria-label={`Remove ${indicatorDisplayName}`}
                title="Remove"
                onClick={() => removeIndicator(indicator.id)}
              >
                <Trash2 aria-hidden="true" />
              </button>
              <button
                type="button"
                className="legend-action-button"
                data-legend-action="more"
                aria-label={`More actions for ${indicatorDisplayName}`}
                title="More"
                onClick={() => {
                  setMoreTarget((current) =>
                    current?.indicatorId === indicator.id && current.paneIndex === paneIndex
                      ? null
                      : { indicatorId: indicator.id, paneIndex }
                  );
                  setSettingsTarget(null);
                }}
              >
                <MoreHorizontal aria-hidden="true" />
              </button>
            </span>
          )}
        </div>

        {interactive && moreOpen && (
            <IndicatorMorePanel
              anchor={moreAnchorRow}
              label={`${indicatorDisplayName} actions`}
              placement={settingsPlacement}
            >
              {/* A touch pointer has no hover, so the row's inline hide/settings/remove
                  buttons are never revealed there and live here instead. `display: none`
                  on a hover pointer keeps them out of the a11y tree as well, so a mouse
                  never sees the same action twice (design/DESIGN.md § Legends). */}
              <button
                type="button"
                role="menuitem"
                data-touch-only="true"
                onClick={() => {
                  openIndicatorSettings(indicator, paneIndex);
                  setMoreTarget(null);
                }}
              >
                Settings
              </button>
              <button
                type="button"
                role="menuitem"
                data-touch-only="true"
                onClick={() => {
                  toggleIndicatorVisibility(indicator.id);
                  setMoreTarget(null);
                }}
              >
                {indicator.visible ? 'Hide' : 'Show'}
              </button>
              <button
                type="button"
                role="menuitem"
                data-touch-only="true"
                onClick={() => {
                  removeIndicator(indicator.id);
                  setMoreTarget(null);
                }}
              >
                Remove
              </button>
              {!indicator.proScript && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    toggleIndicatorFavorite(indicator.definitionId);
                    setMoreTarget(null);
                  }}
                >
                  {favoriteIndicatorIds.includes(indicator.definitionId)
                    ? 'Remove from favorites'
                    : 'Add to favorites'}
                </button>
              )}
              {!indicator.proScript && followsCandleScenario(definition.formula) && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={!isCandleScenarioActive && !canStartCandleScenario}
                  onClick={() => {
                    if (isCandleScenarioActive) closeCandleScenario();
                    else startCandleScenario(paneIndex);
                    setMoreTarget(null);
                  }}
                >
                  {isCandleScenarioActive ? 'Exit what-if candles' : 'What-if candles'}
                </button>
              )}
              <button type="button" role="menuitem" onClick={() => duplicateIndicator(indicator.id)}>
                Duplicate
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canMoveUp}
                onClick={() => moveIndicator(indicator.id, -1, visualGroupIds)}
              >
                Move up
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canMoveDown}
                onClick={() => moveIndicator(indicator.id, 1, visualGroupIds)}
              >
                Move down
              </button>
            </IndicatorMorePanel>
          )}
      </div>
    );
  };

  const priceLegendRows = priceIndicators.map((indicator) =>
    renderLegendRow(indicator, 'below', priceIndicatorIds),
  );
  const hasRenderablePriceLegend = priceLegendRows.some((row) => row !== null);
  const indicatorLegendTogglePortal =
    hasRenderablePriceLegend && indicatorLegendToggleHost
      ? createPortal(
          <button
            type="button"
            className="indicator-legend-toggle"
            aria-controls={`price-indicator-legend-${paneIndex}`}
            aria-expanded={!indicatorLegendCollapsed}
            aria-label={
              indicatorLegendCollapsed ? 'Expand indicator legend' : 'Collapse indicator legend'
            }
            title={indicatorLegendCollapsed ? 'Expand indicators' : 'Collapse indicators'}
            onClick={toggleIndicatorLegendCollapsed}
            onContextMenu={(event) => {
              event.preventDefault();
              indicatorLegendToggleHost
                .closest('.instrument-legend-overlay')
                ?.dispatchEvent(
                  new MouseEvent('contextmenu', {
                    bubbles: true,
                    cancelable: true,
                    clientX: event.clientX,
                    clientY: event.clientY,
                  }),
                );
            }}
          >
            {indicatorLegendCollapsed ? (
              <ChevronDown aria-hidden="true" />
            ) : (
              <ChevronUp aria-hidden="true" />
            )}
          </button>,
          indicatorLegendToggleHost,
          `${paneIndex}-indicator-legend-toggle`,
        )
      : null;

  // One portal for the whole oscillator legend stack: separate per-row portals keep
  // their original DOM order inside the shared container even after the panes are
  // reordered (Move up/down), leaving legends out of sync with the panes.
  const oscillatorLegendPortals = indicatorPaneStack
    ? createPortal(
        <>
          {renderedPaneOscillatorIndicators.map((indicator) => {
            const rowNode = oscillatorRowNodes[indicator.id];
            if (!rowNode) return null;

            const settingsPlacement =
              rowNode.offsetTop + 260 > indicatorPaneStack.clientHeight ? 'above' : 'below';

            return (
              <div
                key={`${paneIndex}-${indicator.id}-pane-legend`}
                className="indicator-legend-overlay indicator-legend-overlay-oscillator"
                data-visual-pane="oscillator"
                style={{ top: rowNode.offsetTop + 4 }}
                aria-label={`${indicator.proScript?.title ?? getIndicatorDefinition(indicator.definitionId).name} pane ${paneIndex + 1}`}
              >
                {renderLegendRow(indicator, settingsPlacement, oscillatorGroupIds)}
              </div>
            );
          })}
        </>,
        indicatorPaneStack,
        `${paneIndex}-pane-legends`
      )
    : null;

  // The stack sits below whatever the instrument legend occupies; `InstrumentLegend`
  // publishes that height as `--indicator-legend-top` from its own measurement.

  return (
    <div
      ref={attachRef ? indicatorLegendRef : undefined}
      className="indicator-legend-layer"
      aria-label={`Active indicators pane ${paneIndex + 1}`}
    >
      {indicatorLegendTogglePortal}
      {hasRenderablePriceLegend && (
        <PriceLegendStack
          paneIndex={paneIndex}
          collapsed={indicatorLegendCollapsed}
          rowCount={priceLegendRows.filter((row) => row !== null).length}
          setAutoCollapsed={setIndicatorLegendAutoCollapsed}
        >
          {priceLegendRows}
        </PriceLegendStack>
      )}
      {oscillatorLegendPortals}
    </div>
  );
}

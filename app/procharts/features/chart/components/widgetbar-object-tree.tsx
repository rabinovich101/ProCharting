import type { Dispatch, ReactNode, SetStateAction } from 'react';

import type { ChartDrawing } from '@/features/chart/types/drawings';
import type { ActiveIndicator } from '@/lib/indicators';
import { DRAWING_TOOL_LABELS } from '../data/drawing-tool-catalog';
import { WbIcon } from './widgetbar-icon';

/** Which half of the object-tree page is showing. */
export type WidgetbarObjectTreeTab = 'tree' | 'data';

interface WidgetbarObjectTreeRowsProps {
  activePaneIndex: number;
  activeSymbol: string;
  /** `formatSymbol(activeSymbol, symbolSearchOptions)`, resolved by the caller. */
  symbolLabel: string;
  /** `formatTimeframeLabel(activeTimeframe)`, resolved by the caller. */
  timeframeLabel: string;
  /** `selectedSymbolOption.exchange`, resolved by the caller. */
  exchangeLabel: string;
  drawings: ChartDrawing[];
  selectedDrawingId: string | null;
  setDrawings: Dispatch<SetStateAction<ChartDrawing[]>>;
  setSelectedDrawingId: Dispatch<SetStateAction<string | null>>;
  isDrawingOnPaneSymbol: (drawing: ChartDrawing, paneIndex: number) => boolean;
  getIndicatorsForPane: (paneIndex: number) => ActiveIndicator[];
  getIndicatorLegendName: (indicator: ActiveIndicator, symbol: string) => string;
  toggleIndicatorVisibility: (indicatorId: string) => void;
  removeIndicator: (indicatorId: string) => void;
}

/**
 * The object tree's row list: this pane's drawings, then the instrument itself, then this
 * pane's indicators — each with TradingView's hide and remove actions.
 *
 * It calls setters (`setDrawings`, `setSelectedDrawingId`, and the two indicator actions)
 * but **owns no state of its own**, which is the invariant the chart's dirty gate depends
 * on: `chart-workspace.tsx` marks the chart dirty on every render of *itself*, so a child
 * that updated its own state would re-render alone and the chart would silently not
 * repaint. Every setter here belongs to the workspace and is passed down.
 */
export function WidgetbarObjectTreeRows({
  activePaneIndex,
  activeSymbol,
  symbolLabel,
  timeframeLabel,
  exchangeLabel,
  drawings,
  selectedDrawingId,
  setDrawings,
  setSelectedDrawingId,
  isDrawingOnPaneSymbol,
  getIndicatorsForPane,
  getIndicatorLegendName,
  toggleIndicatorVisibility,
  removeIndicator,
}: WidgetbarObjectTreeRowsProps) {
  const paneDrawings = drawings.filter(
    (drawing) =>
      drawing.paneIndex === activePaneIndex &&
      !drawing.indicatorId &&
      isDrawingOnPaneSymbol(drawing, activePaneIndex)
  );
  const paneIndicators = getIndicatorsForPane(activePaneIndex);

  return (
    <div className="wb-tree">
      {paneDrawings.map((drawing) => (
        <div
          key={drawing.id}
          className="wb-tree-row wb-tree-drawing"
          data-selected={selectedDrawingId === drawing.id ? 'true' : 'false'}
          data-hidden={drawing.visible ? 'false' : 'true'}
          role="button"
          tabIndex={0}
          onClick={() => setSelectedDrawingId(drawing.id)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              setSelectedDrawingId(drawing.id);
            }
          }}
        >
          <span className="wb-tree-icon" aria-hidden="true">
            <WbIcon name="ot-wave" />
          </span>
          <span className="wb-tree-label">{DRAWING_TOOL_LABELS[drawing.kind] ?? drawing.kind}</span>
          <span className="wb-tree-actions">
            <button
              type="button"
              className="wb-tree-action"
              aria-label={drawing.visible ? 'Hide' : 'Show'}
              onClick={(event) => {
                event.stopPropagation();
                setDrawings((current) =>
                  current.map((item) => (item.id === drawing.id ? { ...item, visible: !item.visible } : item))
                );
              }}
            >
              <WbIcon name="ot-eye" size={18} />
            </button>
            <button
              type="button"
              className="wb-tree-action"
              aria-label="Remove"
              onClick={(event) => {
                event.stopPropagation();
                setDrawings((current) => current.filter((item) => item.id !== drawing.id));
                setSelectedDrawingId((current) => (current === drawing.id ? null : current));
              }}
            >
              <WbIcon name="ot-trash" size={18} />
            </button>
          </span>
        </div>
      ))}
      <div className="wb-tree-row wb-tree-main" role="button" tabIndex={0}>
        <span className="wb-tree-icon" aria-hidden="true">
          <WbIcon name="ot-series" />
        </span>
        <span className="wb-tree-label wb-tree-label-main">
          {symbolLabel} · {exchangeLabel},{' '}
          {timeframeLabel}
        </span>
      </div>
      {paneIndicators.map((indicator) => (
        <div
          key={indicator.id}
          className="wb-tree-row wb-tree-indicator"
          data-hidden={indicator.visible ? 'false' : 'true'}
          role="button"
          tabIndex={0}
        >
          <span className="wb-tree-icon" aria-hidden="true">
            <WbIcon name="ot-wave" />
          </span>
          <span className="wb-tree-label">{getIndicatorLegendName(indicator, activeSymbol)}</span>
          <span className="wb-tree-actions">
            <button
              type="button"
              className="wb-tree-action"
              aria-label={indicator.visible ? 'Hide' : 'Show'}
              onClick={(event) => {
                event.stopPropagation();
                toggleIndicatorVisibility(indicator.id);
              }}
            >
              <WbIcon name="ot-eye" size={18} />
            </button>
            <button
              type="button"
              className="wb-tree-action"
              aria-label="Remove"
              onClick={(event) => {
                event.stopPropagation();
                removeIndicator(indicator.id);
              }}
            >
              <WbIcon name="ot-trash" size={18} />
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}

interface WidgetbarObjectTreePageProps {
  widgetbarObjectTreeTab: WidgetbarObjectTreeTab;
  setWidgetbarObjectTreeTab: Dispatch<SetStateAction<WidgetbarObjectTreeTab>>;
  /**
   * Rendered lazily rather than taken as `ReactNode`, so the hidden half of the segmented
   * control costs nothing — the same shape the closures had in `ChartWorkspace`.
   */
  renderObjectTreeRows: () => ReactNode;
  renderDataWindow: () => ReactNode;
}

/**
 * The "Object tree" / "Data window" segmented page. Owns the tab toggle's `onClick`s but
 * not the tab state itself — see the note on `WidgetbarObjectTreeRows` for why.
 */
export function WidgetbarObjectTreePage({
  widgetbarObjectTreeTab,
  setWidgetbarObjectTreeTab,
  renderObjectTreeRows,
  renderDataWindow,
}: WidgetbarObjectTreePageProps) {
  return (
    <div className="wb-page wb-page-objecttree">
      <div className="wb-segmented" role="tablist" aria-label="Object tree sections">
        <button
          type="button"
          role="tab"
          aria-selected={widgetbarObjectTreeTab === 'tree'}
          className="wb-segment"
          data-checked={widgetbarObjectTreeTab === 'tree' ? 'true' : 'false'}
          onClick={() => setWidgetbarObjectTreeTab('tree')}
        >
          Object tree
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={widgetbarObjectTreeTab === 'data'}
          className="wb-segment"
          data-checked={widgetbarObjectTreeTab === 'data' ? 'true' : 'false'}
          onClick={() => setWidgetbarObjectTreeTab('data')}
        >
          Data window
        </button>
      </div>
      {widgetbarObjectTreeTab === 'tree' ? (
        <>
          <div className="wb-toolbar">
            <button type="button" className="wb-icon-button" aria-label="Create a group of drawings" disabled>
              <WbIcon name="ot-group" />
            </button>
            <button type="button" className="wb-icon-button" aria-label="Clone, Copy" disabled>
              <WbIcon name="ot-clone" />
            </button>
            <button type="button" className="wb-icon-button" aria-label="Move to" disabled>
              <WbIcon name="ot-move" />
            </button>
            <span className="wb-header-spacer" />
            <button type="button" className="wb-icon-button" aria-label="Manage layout drawings">
              <WbIcon name="ot-manage" />
            </button>
          </div>
          <div className="wb-scroll">{renderObjectTreeRows()}</div>
        </>
      ) : (
        <div className="wb-scroll">{renderDataWindow()}</div>
      )}
    </div>
  );
}

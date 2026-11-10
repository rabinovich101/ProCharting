import type { ReactNode } from 'react';

import { ChartFieldSkeleton } from '@/components/app-shell-skeleton';

import type { RailZoomMarquee } from '@/features/chart/types/rendering';
import { IndicatorLegendCollapseProvider } from './indicator-legend-collapse-context';

interface PaneOverlaysProps {
  paneIndex: number;
  attachLegendRef: boolean;
  /**
   * Structurally narrowed from `ChartPaneState[]`: the overlays only need the
   * three fields below, and `ChartPaneState` is still parked in `ChartWorkspace`.
   */
  displayPanes: ReadonlyArray<{ loading: boolean; error: string | null; candles: readonly unknown[] }>;
  railZoomMarquee: RailZoomMarquee | null;
  renderDrawingTextEditor: (paneIndex: number) => ReactNode;
  renderEarningsCard: (paneIndex: number) => ReactNode;
  renderIndicatorLegend: (paneIndex: number, attachLegendRef: boolean) => ReactNode;
  renderInstrumentLegend: (paneIndex: number) => ReactNode;
  renderLegendContextMenu: () => ReactNode;
  renderSelectedDrawingToolbar: (paneIndex: number) => ReactNode;
  retryPane: (paneIndex: number) => void;
}

/**
 * Everything drawn on top of one pane's canvas: the two legends and their context
 * menu, the selected-drawing toolbar, the inline text editor, the open earnings
 * card, the rail's zoom marquee, and the loading / error / empty states. The six
 * sub-surfaces arrive as render props so only the ones a pane actually needs are built.
 */
export function PaneOverlays({
  paneIndex,
  attachLegendRef,
  displayPanes,
  railZoomMarquee,
  renderDrawingTextEditor,
  renderEarningsCard,
  renderIndicatorLegend,
  renderInstrumentLegend,
  renderLegendContextMenu,
  renderSelectedDrawingToolbar,
  retryPane,
}: PaneOverlaysProps) {
  // Overlays sit on top of the drawn chart, so they read the same truncated series.
  const pane = displayPanes[paneIndex];
  if (!pane) return null;

  return (
    <IndicatorLegendCollapseProvider>
      {renderInstrumentLegend(paneIndex)}
      {renderIndicatorLegend(paneIndex, attachLegendRef)}
      {renderLegendContextMenu()}
      {renderSelectedDrawingToolbar(paneIndex)}
      {renderDrawingTextEditor(paneIndex)}
      {renderEarningsCard(paneIndex)}

      {railZoomMarquee &&
        railZoomMarquee.paneIndex === paneIndex &&
        railZoomMarquee.width > 0 &&
        railZoomMarquee.height > 0 && (
          <div
            className="chart-zoom-marquee"
            style={{
              left: railZoomMarquee.left,
              top: railZoomMarquee.top,
              width: railZoomMarquee.width,
              height: railZoomMarquee.height,
            }}
          />
        )}

      {/* Loading gets no scrim and no card. Error and empty below keep both, because
          those are messages the reader has to stop and read; this one is the pane
          arriving, so it is drawn as the pane's own chrome in place
          (design/DESIGN.md § States). */}
      {pane.loading && (
        <div className="chart-pane-loading" aria-busy="true">
          <ChartFieldSkeleton />
          <span className="sr-only" role="status">
            Loading market data
          </span>
        </div>
      )}

      {!pane.loading && pane.error && pane.candles.length === 0 && (
        <div className="chart-overlay">
          <div className="state-panel">
            <strong>Market data unavailable</strong>
            <span>{pane.error}</span>
            <button type="button" onClick={() => retryPane(paneIndex)}>
              Retry
            </button>
          </div>
        </div>
      )}

      {!pane.loading && !pane.error && pane.candles.length === 0 && (
        <div className="chart-overlay">
          <div className="state-panel">
            <strong>No candles returned</strong>
            <span>Try another symbol or timeframe.</span>
          </div>
        </div>
      )}
    </IndicatorLegendCollapseProvider>
  );
}

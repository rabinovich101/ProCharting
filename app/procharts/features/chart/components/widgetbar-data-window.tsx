import { Fragment } from 'react';

import {
  WB_INTRADAY_TIMEFRAMES,
  formatWbChange,
  formatWbCompact,
  formatWbDate,
  formatWbPercent,
  formatWbPrice,
  formatWbTime,
} from '@/features/chart/lib/widgetbar-format';
import { formatIndicatorNumber } from '@/features/chart/lib/painters/indicators';
import type { Candle } from '@/features/chart/types/market';
import type { IndicatorLegendValue, Palette } from '@/features/chart/types/rendering';
import {
  getIndicatorDefinition,
  type ActiveIndicator,
  type IndicatorComputedSeries,
  type IndicatorDefinition,
} from '@/lib/indicators';
import { WbIcon } from './widgetbar-icon';

interface WidgetbarDataWindowProps {
  activePaneIndex: number;
  activeSymbol: string;
  activeTimeframe: string;
  /** `formatSymbol(activeSymbol, symbolSearchOptions)`, resolved by the caller. */
  symbolLabel: string;
  /** `formatTimeframeLabel(activeTimeframe)`, resolved by the caller. */
  timeframeLabel: string;
  /** `selectedSymbolOption.exchange`, resolved by the caller. */
  exchangeLabel: string;
  /** Resolved IANA zone the chart's axis is labelled in, so the Date/Time rows agree. */
  timeZone: string;
  palette: Palette;
  paneIndicatorSeries: Array<Record<string, IndicatorComputedSeries>>;
  /**
   * Structural on purpose: the data window only reads `candles` off the pane, so it does
   * not need `ChartPaneState`, which still lives in `chart-workspace.tsx`.
   */
  getPaneLegendSnapshot: (paneIndex: number) => {
    pane: { candles: Candle[] } | undefined;
    legendIndex: number;
    isHoveringBar: boolean;
    legendCandle: Candle | null;
  };
  getIndicatorsForPane: (paneIndex: number) => ActiveIndicator[];
  getIndicatorLegendName: (indicator: ActiveIndicator, symbol: string) => string;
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
}

/**
 * The widget bar's "Data window" tab: TradingView's read-out of the bar under the cursor —
 * date (plus time on intraday), the OHLC/change/volume block for the active pane, the last
 * day's change, then one section per indicator on that pane.
 *
 * It owns no state and calls no setter, which is why it was the first of the widget-bar
 * chain to move: the chart's dirty gate keys off `ChartWorkspace` re-rendering, and a child
 * that cannot update itself cannot sever that. Everything it shows is derived from the
 * legend snapshot the workspace passes in.
 */
export function WidgetbarDataWindow({
  activePaneIndex,
  activeSymbol,
  activeTimeframe,
  symbolLabel,
  timeframeLabel,
  exchangeLabel,
  timeZone,
  palette,
  paneIndicatorSeries,
  getPaneLegendSnapshot,
  getIndicatorsForPane,
  getIndicatorLegendName,
  getIndicatorLegendValues,
}: WidgetbarDataWindowProps) {
  const { pane, legendIndex, isHoveringBar, legendCandle } = getPaneLegendSnapshot(activePaneIndex);
  if (!pane || !legendCandle) {
    return <div className="wb-datawindow" />;
  }
  const previousCandle = legendIndex > 0 ? pane.candles[legendIndex - 1] ?? null : null;
  const barUp = legendCandle.close >= legendCandle.open;
  const barToneClass = barUp ? 'wb-up' : 'wb-down';
  const change = previousCandle ? legendCandle.close - previousCandle.close : 0;
  const changePercent = previousCandle && previousCandle.close !== 0 ? (change / previousCandle.close) * 100 : 0;
  const latestCandle = pane.candles[pane.candles.length - 1] ?? null;
  const latestPrevious = pane.candles.length > 1 ? pane.candles[pane.candles.length - 2] : null;
  const lastChange = latestCandle && latestPrevious ? latestCandle.close - latestPrevious.close : 0;
  const lastChangePercent =
    latestPrevious && latestPrevious.close !== 0 ? (lastChange / latestPrevious.close) * 100 : 0;
  const isIntraday = WB_INTRADAY_TIMEFRAMES.has(activeTimeframe);
  const activeIndicatorSeries = paneIndicatorSeries[activePaneIndex] ?? {};
  const paneIndicators = getIndicatorsForPane(activePaneIndex);

  return (
    <div className="wb-datawindow">
      <div className="wb-dw-row">
        <span className="wb-dw-label">Date</span>
        <span className="wb-dw-value">{formatWbDate(legendCandle.time, timeZone)}</span>
      </div>
      {isIntraday && (
        <div className="wb-dw-row">
          <span className="wb-dw-label">Time</span>
          <span className="wb-dw-value">{formatWbTime(legendCandle.time, timeZone)}</span>
        </div>
      )}
      <div className="wb-dw-divider" />
      <div className="wb-dw-section-head">
        <span className="wb-tree-icon" aria-hidden="true">
          <WbIcon name="ot-series" />
        </span>
        <span className="wb-dw-section-label">
          {symbolLabel} · {timeframeLabel} ·{' '}
          {exchangeLabel}
        </span>
      </div>
      <div className="wb-dw-row">
        <span className="wb-dw-label">Open</span>
        <span className={`wb-dw-value ${barToneClass}`}>{formatWbPrice(legendCandle.open, activeSymbol)}</span>
      </div>
      <div className="wb-dw-row">
        <span className="wb-dw-label">High</span>
        <span className={`wb-dw-value ${barToneClass}`}>{formatWbPrice(legendCandle.high, activeSymbol)}</span>
      </div>
      <div className="wb-dw-row">
        <span className="wb-dw-label">Low</span>
        <span className={`wb-dw-value ${barToneClass}`}>{formatWbPrice(legendCandle.low, activeSymbol)}</span>
      </div>
      <div className="wb-dw-row">
        <span className="wb-dw-label">Close</span>
        <span className={`wb-dw-value ${barToneClass}`}>{formatWbPrice(legendCandle.close, activeSymbol)}</span>
      </div>
      <div className="wb-dw-row">
        <span className="wb-dw-label">Change</span>
        <span className={`wb-dw-value ${barToneClass}`}>
          {formatWbChange(change, legendCandle.close, false, activeSymbol)} ({formatWbPercent(changePercent)})
        </span>
      </div>
      <div className="wb-dw-row">
        <span className="wb-dw-label">Vol</span>
        <span className={`wb-dw-value ${barToneClass}`}>{formatWbCompact(legendCandle.volume)}</span>
      </div>
      <div className="wb-dw-row">
        <span className="wb-dw-label">Last day change</span>
        <span className={`wb-dw-value ${lastChange >= 0 ? 'wb-up' : 'wb-down'}`}>
          {formatWbChange(lastChange, latestCandle?.close ?? 0, true, activeSymbol)} ({formatWbPercent(lastChangePercent, true)})
        </span>
      </div>
      {paneIndicators.map((indicator) => {
        const definition = getIndicatorDefinition(indicator.definitionId);
        const computed = activeIndicatorSeries[indicator.id];
        const values = getIndicatorLegendValues({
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
        return (
          <Fragment key={indicator.id}>
            <div className="wb-dw-section-head">
              <span className="wb-tree-icon" aria-hidden="true">
                <WbIcon name="ot-wave" />
              </span>
              <span className="wb-dw-section-label">{getIndicatorLegendName(indicator, activeSymbol)}</span>
            </div>
            {values.map((entry, valueIndex) => (
              <div className="wb-dw-row" key={`${indicator.id}-${valueIndex}`}>
                <span className="wb-dw-label">{entry.label}</span>
                <span className="wb-dw-value" style={{ color: entry.color }}>
                  {typeof entry.value === 'number' ? formatIndicatorNumber(entry.value) : entry.value ?? '—'}
                  {entry.suffix && Number.isFinite(entry.value) ? entry.suffix : null}
                </span>
              </div>
            ))}
          </Fragment>
        );
      })}
    </div>
  );
}

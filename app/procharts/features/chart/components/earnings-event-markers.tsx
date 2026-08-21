'use client';

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';

import {
  EARNINGS_MARKER_SIZE_PX,
  formatEarningsEventDate,
  formatEarningsMetricValue,
  formatEarningsSurprisePercent,
  getEarningsEventState,
  getEarningsEventTimestamp,
  getEarningsMarkerX,
  getEarningsSessionLabel,
  resolveEarningsMarkerLogicalIndex,
  shouldShowEarningsMarkers,
  type StockEarningsEvent,
} from '@/features/chart/lib/earnings-events';
import { timeframeToMilliseconds } from '@/features/chart/lib/timeframes';
import type { Candle } from '@/features/chart/types/market';
import type { ChartCanvasArea, ViewRange } from '@/features/chart/types/rendering';

const TOOLTIP_WIDTH_PX = 300;
const TOOLTIP_EDGE_GAP_PX = 6;
const MARKER_BASELINE_GAP_PX = 2;

interface EarningsEventMarkersProps {
  symbol: string;
  timeframe: string;
  candles: Candle[];
  viewRange: ViewRange;
  chartArea: ChartCanvasArea;
  events: readonly StockEarningsEvent[];
  timestampToLogicalIndex: (timestamp: number, candles: Candle[], intervalMs: number) => number;
}

interface PositionedEarningsEvent {
  event: StockEarningsEvent;
  left: number;
  state: ReturnType<typeof getEarningsEventState>;
}

interface EarningsMetricProps {
  label: 'EPS' | 'Revenue';
  actual: number | null;
  estimate: number | null;
  kind: 'eps' | 'revenue';
}

function EarningsMarkerIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 22 22"
      width={EARNINGS_MARKER_SIZE_PX}
      height={EARNINGS_MARKER_SIZE_PX}
    >
      <path d="M1.5 20.5V7.2L11 1.5l9.5 5.7v13.3z" strokeLinejoin="round" />
    </svg>
  );
}

function EarningsMetric({ label, actual, estimate, kind }: EarningsMetricProps) {
  return (
    <section className="chart-earnings-tooltip-metric" aria-label={label}>
      <strong>{label}</strong>
      <dl>
        <div>
          <dt>Estimate</dt>
          <dd>{formatEarningsMetricValue(estimate, kind)}</dd>
        </div>
        <div>
          <dt>Reported</dt>
          <dd>{formatEarningsMetricValue(actual, kind)}</dd>
        </div>
        <div>
          <dt>Surprise</dt>
          <dd>{formatEarningsSurprisePercent(actual, estimate)}</dd>
        </div>
      </dl>
    </section>
  );
}

const getCandleDateKey = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);

export function EarningsEventMarkers({
  symbol,
  timeframe,
  candles,
  viewRange,
  chartArea,
  events,
  timestampToLogicalIndex,
}: EarningsEventMarkersProps) {
  const idPrefix = useId().replace(/:/g, '');
  const rootRef = useRef<HTMLDivElement>(null);
  const [focusedEventId, setFocusedEventId] = useState<string | null>(null);
  const [pinnedEventId, setPinnedEventId] = useState<string | null>(null);
  const intervalMs = timeframeToMilliseconds(timeframe);
  const barSpacing = chartArea.width / Math.max(1, viewRange.candlesPerView);
  const thresholdVisible = chartArea.width > 0 && shouldShowEarningsMarkers(intervalMs, barSpacing);

  const candleIndexByDate = useMemo(() => {
    const indexByDate = new Map<string, number>();
    candles.forEach((candle, index) => {
      const dateKey = getCandleDateKey(candle.time);
      if (!indexByDate.has(dateKey)) indexByDate.set(dateKey, index);
    });
    return indexByDate;
  }, [candles]);

  const positionedEvents = useMemo<PositionedEarningsEvent[]>(() => {
    if (!thresholdVisible || candles.length === 0) return [];

    const plotRight = chartArea.left + chartArea.width;
    return events.flatMap((event) => {
      const exactCandleIndex = candleIndexByDate.get(event.date);
      const sessionLogicalIndex = timestampToLogicalIndex(
        getEarningsEventTimestamp(event),
        candles,
        intervalMs,
      );
      const logicalIndex = resolveEarningsMarkerLogicalIndex(
        intervalMs,
        exactCandleIndex,
        sessionLogicalIndex,
      );
      const left = getEarningsMarkerX(logicalIndex, viewRange, chartArea);

      if (!Number.isFinite(left) || left < chartArea.left || left > plotRight) return [];
      return [{ event, left, state: getEarningsEventState(event) }];
    });
  }, [
    candleIndexByDate,
    candles,
    chartArea,
    events,
    intervalMs,
    thresholdVisible,
    timestampToLogicalIndex,
    viewRange,
  ]);

  const activeEventId = pinnedEventId ?? focusedEventId;
  const activePositionedEvent =
    positionedEvents.find(({ event }) => event.id === activeEventId) ?? null;
  const markerTop =
    chartArea.top + chartArea.height - EARNINGS_MARKER_SIZE_PX - MARKER_BASELINE_GAP_PX;
  const tooltipWidth = Math.max(
    0,
    Math.min(TOOLTIP_WIDTH_PX, chartArea.width - TOOLTIP_EDGE_GAP_PX * 2),
  );
  const tooltipLeft = activePositionedEvent
    ? Math.min(
        Math.max(
          activePositionedEvent.left - tooltipWidth / 2,
          chartArea.left + TOOLTIP_EDGE_GAP_PX,
        ),
        chartArea.left + chartArea.width - tooltipWidth - TOOLTIP_EDGE_GAP_PX,
      )
    : 0;

  useEffect(() => {
    setFocusedEventId(null);
    setPinnedEventId(null);
  }, [symbol, timeframe, viewRange.candlesPerView, viewRange.endIndex, viewRange.startIndex]);

  useEffect(() => {
    if (!pinnedEventId) return undefined;

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setPinnedEventId(null);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer);
  }, [pinnedEventId]);

  const handleMarkerClick = (eventId: string, mouseEvent: ReactMouseEvent<HTMLButtonElement>) => {
    mouseEvent.stopPropagation();
    setFocusedEventId(null);
    setPinnedEventId((current) => (current === eventId ? null : eventId));
  };

  const markersVisible = thresholdVisible && positionedEvents.length > 0;
  const plotBottom = chartArea.top + chartArea.height;

  return (
    <div
      ref={rootRef}
      className="chart-earnings-events"
      data-earnings-markers="true"
      data-bar-spacing={Number.isFinite(barSpacing) ? barSpacing.toFixed(4) : '0'}
      data-markers-visible={markersVisible ? 'true' : 'false'}
      data-plot-bottom={plotBottom.toFixed(2)}
    >
      {positionedEvents.map(({ event, left, state }) => {
        const tooltipId = `${idPrefix}-earnings-event-tooltip-${event.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
        const expanded = activePositionedEvent?.event.id === event.id;
        const dateLabel = formatEarningsEventDate(event.date);
        const sessionLabel = getEarningsSessionLabel(event.hour);
        const compactSymbol = symbol.replace(/^STOCK:/, '');

        return (
          <button
            key={event.id}
            type="button"
            className="chart-earnings-event-marker"
            data-earnings-marker="true"
            data-event-date={event.date}
            data-event-state={state}
            aria-describedby={expanded ? tooltipId : undefined}
            aria-expanded={expanded}
            aria-label={`${compactSymbol} Earnings & Revenue, ${dateLabel}, ${sessionLabel}`}
            style={
              {
                '--earnings-event-left': `${left}px`,
                '--earnings-event-top': `${markerTop}px`,
              } as CSSProperties
            }
            onClick={(mouseEvent) => handleMarkerClick(event.id, mouseEvent)}
            onFocus={() => setFocusedEventId(event.id)}
            onBlur={() => setFocusedEventId((current) => (current === event.id ? null : current))}
            onKeyDown={(keyboardEvent) => {
              if (keyboardEvent.key !== 'Escape') return;
              keyboardEvent.preventDefault();
              setFocusedEventId(null);
              setPinnedEventId(null);
            }}
          >
            <EarningsMarkerIcon />
            <span aria-hidden="true">E</span>
          </button>
        );
      })}

      {activePositionedEvent && (
        <>
          <span
            className="chart-earnings-event-guide"
            data-event-state={activePositionedEvent.state}
            aria-hidden="true"
            style={{
              left: activePositionedEvent.left,
              top: chartArea.top,
              height: Math.max(0, markerTop - chartArea.top),
            }}
          />
          <div
            id={`${idPrefix}-earnings-event-tooltip-${activePositionedEvent.event.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`}
            className="chart-earnings-tooltip"
            data-event-state={activePositionedEvent.state}
            role="tooltip"
            style={{
              left: tooltipLeft,
              top: markerTop,
              width: tooltipWidth,
            }}
          >
            <header>
              <strong>Earnings &amp; Revenue</strong>
              <span>{symbol.replace(/^STOCK:/, '')}</span>
            </header>
            <p>
              {activePositionedEvent.state === 'estimated' ? 'Estimated date · ' : ''}
              {formatEarningsEventDate(activePositionedEvent.event.date)}
            </p>
            <span className="chart-earnings-tooltip-session">
              {getEarningsSessionLabel(activePositionedEvent.event.hour)}
            </span>
            <div className="chart-earnings-tooltip-metrics">
              <EarningsMetric
                label="EPS"
                actual={activePositionedEvent.event.epsActual}
                estimate={activePositionedEvent.event.epsEstimate}
                kind="eps"
              />
              <EarningsMetric
                label="Revenue"
                actual={activePositionedEvent.event.revenueActual}
                estimate={activePositionedEvent.event.revenueEstimate}
                kind="revenue"
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

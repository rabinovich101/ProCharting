import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { GripVertical, Plus, RotateCcw, X } from 'lucide-react';

import { NumberInput } from '@/components/ui/number-input';
import {
  SCENARIO_PRICE_FIELDS,
  canAppendScenarioBar,
  isScenarioPriceAccepted,
  resolveScenarioBar,
  type CandleScenario,
  type ScenarioPriceField,
} from '@/features/chart/lib/candle-scenario';

const PRICE_FIELD_LABELS: Record<ScenarioPriceField, string> = {
  open: 'Open',
  high: 'High',
  low: 'Low',
  close: 'Close',
};

/** How far the panel has been dragged from its dock, in CSS pixels. */
interface PanelOffset {
  x: number;
  y: number;
}

interface PanelDrag {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startOffset: PanelOffset;
}

const DOCKED_OFFSET: PanelOffset = { x: 0, y: 0 };

/**
 * The offset nearest to `wanted` that keeps the panel inside the chart's grid cell. `applied` is
 * the offset the panel is drawn at now, which its measured rect already includes.
 */
const clampPanelOffset = (
  panel: HTMLElement,
  wanted: PanelOffset,
  applied: PanelOffset,
): PanelOffset => {
  const bounds = panel
    .closest('.chart-stage')
    ?.querySelector('.chart-layout-grid')
    ?.getBoundingClientRect();
  if (!bounds) return wanted;

  const rect = panel.getBoundingClientRect();
  const minX = applied.x + bounds.left - rect.left;
  const maxX = Math.max(minX, applied.x + bounds.right - rect.right);
  const minY = applied.y + bounds.top - rect.top;
  const maxY = Math.max(minY, applied.y + bounds.bottom - rect.bottom);

  return {
    x: Math.min(Math.max(wanted.x, minX), maxX),
    y: Math.min(Math.max(wanted.y, minY), maxY),
  };
};

interface CandleScenarioPanelProps {
  scenario: CandleScenario | null;
  /** The time-axis label of each bar's slot, by position in `scenario.bars`. */
  barTimeLabels: string[];
  onBarPriceChange: (barId: number, field: ScenarioPriceField, price: number) => void;
  /** A field's edit ended (blur or Enter). */
  onBarEditEnd: (barId: number) => void;
  onBarAdd: () => void;
  onBarRemove: (barId: number) => void;
  onScenarioReset: () => void;
  onScenarioClose: () => void;
}

/**
 * The what-if candles editor (DESIGN.md § What-if candles): one row of OHLC fields for the frozen
 * bar and one for each bar added after it. The scenario stays in `ChartWorkspace`, so every edit
 * re-renders the workspace and repaints the chart. Where the panel was dragged to is its own.
 *
 * A row shows the bar as it is drawn, so its High and Low follow a typed Open or Close.
 */
export function CandleScenarioPanel({
  scenario,
  barTimeLabels,
  onBarPriceChange,
  onBarEditEnd,
  onBarAdd,
  onBarRemove,
  onScenarioReset,
  onScenarioClose,
}: CandleScenarioPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<PanelDrag | null>(null);
  const [offset, setOffset] = useState<PanelOffset>(DOCKED_OFFSET);
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const barCount = scenario?.bars.length ?? 0;
  const isOpen = scenario !== null;

  // A bar is added below the last row, which may be scrolled out of the list.
  useEffect(() => {
    const rows = rowsRef.current;
    if (rows) rows.scrollTop = rows.scrollHeight;
  }, [barCount]);

  // A smaller window, or a taller panel, can leave a dragged panel outside the plot.
  useEffect(() => {
    if (!isOpen) return;
    const keepInsidePlot = () => {
      const panel = panelRef.current;
      if (!panel) return;
      const clamped = clampPanelOffset(panel, offsetRef.current, offsetRef.current);
      if (clamped.x !== offsetRef.current.x || clamped.y !== offsetRef.current.y) {
        setOffset(clamped);
      }
    };
    keepInsidePlot();
    window.addEventListener('resize', keepInsidePlot);
    return () => window.removeEventListener('resize', keepInsidePlot);
  }, [isOpen, barCount]);

  if (!scenario) return null;

  const handlePanelDragStart = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startOffset: offsetRef.current,
    };
  };
  const handlePanelDragMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    const panel = panelRef.current;
    if (!drag || !panel || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    setOffset(
      clampPanelOffset(
        panel,
        {
          x: drag.startOffset.x + event.clientX - drag.startClientX,
          y: drag.startOffset.y + event.clientY - drag.startClientY,
        },
        offsetRef.current,
      ),
    );
  };
  const handlePanelDragEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    dragRef.current = null;
  };

  return (
    <section
      ref={panelRef}
      className="candle-scenario-panel"
      aria-label="What-if candles"
      style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}
    >
      <header className="candle-scenario-head">
        <button
          type="button"
          className="replay-btn candle-scenario-grip"
          aria-label="Move what-if candles"
          title="Move"
          onPointerDown={handlePanelDragStart}
          onPointerMove={handlePanelDragMove}
          onPointerUp={handlePanelDragEnd}
          onPointerCancel={handlePanelDragEnd}
        >
          <GripVertical aria-hidden="true" size={16} strokeWidth={1.5} />
        </button>
        <h2 className="candle-scenario-title">What-if candles</h2>
        <button
          type="button"
          className="replay-btn"
          aria-label="Reset what-if candles"
          title="Reset"
          onClick={onScenarioReset}
        >
          <RotateCcw aria-hidden="true" size={16} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          className="replay-btn"
          aria-label="Exit what-if candles"
          title="Exit"
          onClick={onScenarioClose}
        >
          <X aria-hidden="true" size={16} strokeWidth={1.5} />
        </button>
      </header>
      <div className="candle-scenario-cols" aria-hidden="true">
        <span>Bar</span>
        {SCENARIO_PRICE_FIELDS.map((field) => (
          <span key={field}>{PRICE_FIELD_LABELS[field]}</span>
        ))}
      </div>
      <div className="candle-scenario-rows" ref={rowsRef}>
        {scenario.bars.map((storedBar, index) => {
          const bar = resolveScenarioBar(storedBar);
          const barName = index === 0 ? 'last bar' : `bar +${index}`;

          return (
            <div
              key={bar.id}
              className="candle-scenario-row"
              role="group"
              aria-label={index === 0 ? 'Last bar' : `Bar +${index}`}
            >
              <span className="candle-scenario-label" title={barTimeLabels[index]}>
                {index === 0 ? 'Last' : `+${index}`}
              </span>
              {SCENARIO_PRICE_FIELDS.map((field) => (
                <NumberInput
                  key={field}
                  className="candle-scenario-well"
                  aria-label={`${PRICE_FIELD_LABELS[field]}, ${barName}`}
                  step="any"
                  value={bar[field]}
                  isValueAccepted={(price) => isScenarioPriceAccepted(scenario, price)}
                  onValueChange={(price) => onBarPriceChange(bar.id, field, price)}
                  onBlur={() => onBarEditEnd(bar.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') onBarEditEnd(bar.id);
                  }}
                />
              ))}
              {index > 0 ? (
                <button
                  type="button"
                  className="replay-btn"
                  aria-label={`Remove bar +${index}`}
                  title="Remove"
                  onClick={() => onBarRemove(bar.id)}
                >
                  <X aria-hidden="true" size={14} strokeWidth={1.5} />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <footer className="candle-scenario-foot">
        <button
          type="button"
          className="replay-btn candle-scenario-add"
          disabled={!canAppendScenarioBar(scenario)}
          onClick={onBarAdd}
        >
          <Plus aria-hidden="true" size={16} strokeWidth={1.5} />
          <span>Add candle</span>
        </button>
      </footer>
    </section>
  );
}

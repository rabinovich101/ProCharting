import { useEffect, useRef } from 'react';
import { Plus, RotateCcw, X } from 'lucide-react';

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
 * bar and one for each bar added after it. State stays in `ChartWorkspace`, so every edit
 * re-renders the workspace and repaints the chart.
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
  const rowsRef = useRef<HTMLDivElement>(null);
  const barCount = scenario?.bars.length ?? 0;

  // A bar is added below the last row, which may be scrolled out of the list.
  useEffect(() => {
    const rows = rowsRef.current;
    if (rows) rows.scrollTop = rows.scrollHeight;
  }, [barCount]);

  if (!scenario) return null;

  return (
    <section className="whatif-panel" aria-label="What-if candles">
      <header className="whatif-head">
        <h2 className="whatif-title">What-if candles</h2>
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
      <div className="whatif-cols" aria-hidden="true">
        <span>Bar</span>
        {SCENARIO_PRICE_FIELDS.map((field) => (
          <span key={field}>{PRICE_FIELD_LABELS[field]}</span>
        ))}
      </div>
      <div className="whatif-rows" ref={rowsRef}>
        {scenario.bars.map((storedBar, index) => {
          const bar = resolveScenarioBar(storedBar);
          const barName = index === 0 ? 'last bar' : `bar +${index}`;

          return (
            <div
              key={bar.id}
              className="whatif-row"
              role="group"
              aria-label={index === 0 ? 'Last bar' : `Bar +${index}`}
            >
              <span className="whatif-label" title={barTimeLabels[index]}>
                {index === 0 ? 'Last' : `+${index}`}
              </span>
              {SCENARIO_PRICE_FIELDS.map((field) => (
                <NumberInput
                  key={field}
                  className="whatif-well"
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
              {index > 0 && (
                <button
                  type="button"
                  className="replay-btn"
                  aria-label={`Remove bar +${index}`}
                  title="Remove"
                  onClick={() => onBarRemove(bar.id)}
                >
                  <X aria-hidden="true" size={14} strokeWidth={1.5} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <footer className="whatif-foot">
        <button
          type="button"
          className="replay-btn whatif-add"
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

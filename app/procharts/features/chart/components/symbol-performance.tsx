import { useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import {
  ASSET_PERFORMANCE_PERIODS,
  type AssetPerformance,
  type AssetPerformanceKind,
} from '@/lib/assetDetails';
import { formatWbPerformance, getWbPerformanceTint } from '@/features/chart/lib/widgetbar-format';

type ReturnBasis = 'price' | 'total';

const PERFORMANCE_TITLE: Record<AssetPerformanceKind, string> = {
  performance: 'Performance',
  returns: 'Returns',
};

const RETURN_BASIS_OPTIONS = [
  { basis: 'price', label: 'Price' },
  { basis: 'total', label: 'Total' },
] as const satisfies readonly { basis: ReturnBasis; label: string }[];

/** Both kinds show six tiles, so the pending grid does not need to know which one is coming. */
const PENDING_TILE_COUNT = ASSET_PERFORMANCE_PERIODS.performance.length;

const getArrowStep = (key: string): -1 | 0 | 1 => {
  if (key === 'ArrowRight' || key === 'ArrowDown') return 1;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return -1;
  return 0;
};

/**
 * The details body's last section: TradingView's "Performance" (stocks) or "Returns" (funds)
 * tiles, design/DESIGN.md § Symbol performance.
 *
 * Owns React state for the Price | Total choice only. The choice changes nothing but these tiles --
 * no chart pixels, nothing persisted -- so rendering alone cannot leave the chart's dirty gate stale
 * (docs/architecture/chart-canvas.md "Chart Render Loop Contract"). The caller keys it by symbol,
 * which is what resets the choice to Price on every symbol change.
 */
export function SymbolPerformance({ performance }: { performance: AssetPerformance }) {
  const titleId = useId();
  const [selectedBasis, setSelectedBasis] = useState<ReturnBasis>('price');
  const optionRefs = useRef<Partial<Record<ReturnBasis, HTMLButtonElement | null>>>({});
  const { kind, price, total } = performance;
  const periods = ASSET_PERFORMANCE_PERIODS[kind];
  const hasTotal =
    kind === 'returns' &&
    total !== null &&
    periods.some((period) => Number.isFinite(total[period]));
  // A poll that drops `total` while Total is checked falls back to Price instead of six dashes.
  const basis: ReturnBasis = hasTotal ? selectedBasis : 'price';
  const values = basis === 'total' && total ? total : price;

  // Enter and Space reach `onClick` through the native button; handling them here too would
  // select twice. Modified arrows stay with the workspace's own shortcuts (Shift+Arrow replay).
  const handleBasisKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = getArrowStep(event.key);
    if (step === 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const index = RETURN_BASIS_OPTIONS.findIndex((option) => option.basis === basis);
    const count = RETURN_BASIS_OPTIONS.length;
    const next = RETURN_BASIS_OPTIONS[(index + step + count) % count].basis;
    setSelectedBasis(next);
    optionRefs.current[next]?.focus();
  };

  return (
    <div className="wb-details-perf" role="group" aria-labelledby={titleId}>
      <div className="wb-details-stats-title wb-details-perf-head">
        <span className="wb-details-perf-title" id={titleId}>
          {PERFORMANCE_TITLE[kind]}
        </span>
        {hasTotal && (
          <div
            className="wb-details-perf-toggle"
            role="radiogroup"
            aria-label="Return basis"
            onKeyDown={handleBasisKeyDown}
          >
            {RETURN_BASIS_OPTIONS.map((option) => {
              const checked = option.basis === basis;
              return (
                <button
                  key={option.basis}
                  ref={(element) => {
                    optionRefs.current[option.basis] = element;
                  }}
                  type="button"
                  role="radio"
                  className="wb-details-perf-option"
                  aria-checked={checked}
                  tabIndex={checked ? 0 : -1}
                  onClick={() => setSelectedBasis(option.basis)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <dl className="wb-details-perf-tiles">
        {periods.map((period) => {
          const value = values[period];
          const tint = getWbPerformanceTint(value);
          const printed = formatWbPerformance(value);
          return (
            <div
              className="wb-details-perf-tile"
              data-tone={tint?.tone}
              data-level={tint?.level}
              key={period}
            >
              <dt>{period}</dt>
              {printed.empty ? (
                <dd data-empty="true">
                  <span aria-hidden="true">{printed.text}</span>
                  <span className="sr-only">{printed.srText}</span>
                </dd>
              ) : (
                <dd>{printed.text}</dd>
              )}
            </div>
          );
        })}
      </dl>
    </div>
  );
}

/**
 * The block while the details are still in flight. The kind arrives with the data, so there is no
 * title, no period labels and no toggle yet: a title pill and six tile-shaped skeletons on the same
 * grid, so nothing moves when the values land. `aria-busy` rather than the loaded block's group,
 * which would have no name to announce.
 */
export function SymbolPerformancePending() {
  return (
    <div className="wb-details-perf" aria-busy="true">
      <div className="wb-details-stats-title wb-details-perf-head">
        <span className="wb-details-perf-title">
          <Skeleton variant="text" width={84} height={11} />
        </span>
      </div>
      <div className="wb-details-perf-tiles" aria-hidden="true">
        {Array.from({ length: PENDING_TILE_COUNT }, (_unused, index) => (
          <Skeleton key={index} />
        ))}
      </div>
    </div>
  );
}

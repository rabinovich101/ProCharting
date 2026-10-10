import type { CSSProperties } from 'react';

import type {
  ChartLegendItem,
  SideLegendRow,
} from '@/features/financials/components/charts/chart-types';

/**
 * A bracketed figure, "(94.85%)": only the brackets opt out of tabular figures (`.fin-paren`), so
 * the digits keep the tabular set of the value around them.
 */
export function BracketedFigure({ text }: { text: string }) {
  return (
    <>
      <span className="fin-paren">(</span>
      {text}
      <span className="fin-paren">)</span>
    </>
  );
}

/** The chip row under a chart: an 8px dot and the series label, centred and wrapping. */
export function ChartLegend({ items }: { items: readonly ChartLegendItem[] }) {
  return (
    <div className="fin-legend">
      {items.map((item) => (
        <span key={item.id} className="fin-chip">
          {item.colorVar === null ? (
            <span className="fin-dot is-ring" />
          ) : (
            <span className="fin-dot" style={{ '--s': `var(${item.colorVar})` } as CSSProperties} />
          )}
          {item.label}
        </span>
      ))}
    </div>
  );
}

/**
 * The side legend beside a donut or a split waterfall: dot · label ······ value, 24px rows. A row
 * without a colour drops the dot column (`.is-plain`); the total row carries a rule above it.
 */
export function SideLegend({ rows }: { rows: readonly SideLegendRow[] }) {
  return (
    <div className="fin-side-legend">
      {rows.map((row) => {
        const className = [
          'fin-side-row',
          row.colorVar ? null : 'is-plain',
          row.isTotal ? 'is-total' : null,
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <div key={row.id} className={className}>
            {row.colorVar ? (
              <span
                className="fin-dot"
                style={{ '--s': `var(${row.colorVar})` } as CSSProperties}
              />
            ) : null}
            <span>{row.label}</span>
            <span className="value">
              {row.valueText}
              {row.shareText ? (
                <>
                  {' '}
                  <BracketedFigure text={row.shareText} />
                </>
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

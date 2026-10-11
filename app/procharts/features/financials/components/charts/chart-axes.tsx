import type { Ref } from 'react';

import type { ChartFrame } from '@/features/financials/lib/chart-frame';
import { roundCoordinate } from '@/features/financials/lib/scale';

interface ChartGridProps {
  frame: ChartFrame;
  x1: number;
  x2: number;
  /** The zero rule, drawn as the ink baseline; `null` keeps every rule in the grid tone. */
  baselineIndex: number | null;
}

/** The five 1px rules across the plot. */
export function ChartGrid({ frame, x1, x2, baselineIndex }: ChartGridProps) {
  return (
    <>
      {frame.gridRows.map((row, index) => (
        <line
          key={row}
          className={index === baselineIndex ? 'fin-baseline' : 'fin-grid'}
          x1={roundCoordinate(x1)}
          x2={roundCoordinate(x2)}
          y1={row}
          y2={row}
        />
      ))}
    </>
  );
}

interface ValueAxisProps {
  frame: ChartFrame;
  /** Top rule first. */
  labels: readonly string[];
  /** The labels' right edge: they are right-aligned and centred on their rule. */
  x: number;
  /** The zero label, bold (`.is-zero`) on a card. */
  boldIndex: number | null;
  /** The first label, measured for the axis column width. */
  sampleRef?: Ref<SVGTextElement>;
}

/** The y labels of one axis. */
export function ValueAxis({ frame, labels, x, boldIndex, sampleRef }: ValueAxisProps) {
  return (
    <>
      {labels.map((label, index) => (
        <text
          key={frame.ruleRows[index]}
          ref={index === 0 ? sampleRef : undefined}
          className={index === boldIndex ? 'is-zero' : undefined}
          x={roundCoordinate(x)}
          y={frame.ruleRows[index] + frame.tickLabelOffset}
          textAnchor="end"
          dominantBaseline="central"
        >
          {label}
        </text>
      ))}
    </>
  );
}

export interface CategoryAxisLabel {
  id: string;
  /** One line, or a wrapped label's lines 16px apart. */
  lines: readonly string[];
  /** The column centre. */
  x: number;
}

interface CategoryAxisProps {
  frame: ChartFrame;
  labels: readonly CategoryAxisLabel[];
  /** `.is-category`: a label, not a figure, so it opts out of tabular figures. */
  isCategory?: boolean;
  /** The first label, measured to wrap the others. */
  sampleRef?: Ref<SVGTextElement>;
}

/** The x labels, centred under their columns. */
export function CategoryAxis({ frame, labels, isCategory = false, sampleRef }: CategoryAxisProps) {
  if (frame.xLabelRow === null) return null;
  const row = frame.xLabelRow;
  return (
    <>
      {labels.map((label, index) => {
        const x = roundCoordinate(label.x);
        return (
          <text
            key={label.id}
            ref={index === 0 ? sampleRef : undefined}
            className={isCategory ? 'is-category' : undefined}
            x={x}
            y={row}
            textAnchor="middle"
            dominantBaseline="central"
          >
            {label.lines.length === 1
              ? label.lines[0]
              : label.lines.map((line, lineIndex) => (
                  <tspan key={lineIndex} x={x} dy={lineIndex === 0 ? 0 : frame.xLabelLeading}>
                    {line}
                  </tspan>
                ))}
          </text>
        );
      })}
    </>
  );
}

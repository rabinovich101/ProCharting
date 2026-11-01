import type { Ref } from 'react';

import { useDevicePixelRatio } from '@/features/financials/components/charts/use-device-pixel-ratio';
import { readLabelRow, snapRuleBox, type ChartFrame } from '@/features/financials/lib/chart-frame';
import { roundCoordinate } from '@/features/financials/lib/scale';

interface ChartGridProps {
  frame: ChartFrame;
  x1: number;
  /** The plot's right edge; `null` runs the rules to the SVG's right edge (a loading chart). */
  x2: number | null;
  /** The zero rule, drawn as the ink baseline; `null` keeps every rule in the grid tone. */
  baselineIndex: number | null;
}

/**
 * The five 1px rules across the plot: rects on the device pixels TradingView's rule boxes paint
 * at the window's pixel ratio (`snapRuleBox`).
 */
export function ChartGrid({ frame, x1, x2, baselineIndex }: ChartGridProps) {
  const pixelRatio = useDevicePixelRatio();
  const left = roundCoordinate(x1);
  const width = x2 === null ? '100%' : roundCoordinate(roundCoordinate(x2) - left);
  return (
    <>
      {frame.gridRows.map((row, index) => {
        const box = snapRuleBox(row, pixelRatio);
        return (
          <rect
            key={row}
            className={index === baselineIndex ? 'fin-baseline' : 'fin-grid'}
            x={left}
            y={roundCoordinate(box.top)}
            width={width}
            height={roundCoordinate(box.height)}
          />
        );
      })}
    </>
  );
}

interface ValueAxisProps {
  frame: ChartFrame;
  /** Top rule first. */
  labels: readonly string[];
  /** The labels' right edge: they are right-aligned, each centred on its label row. */
  x: number;
  /** The zero label, bold (`.is-zero`) on a card. */
  boldIndex: number | null;
}

/** The y labels of one axis (`.is-value`: a card tracks them 0.4). */
export function ValueAxis({ frame, labels, x, boldIndex }: ValueAxisProps) {
  return (
    <>
      {labels.map((label, index) => (
        <text
          key={index}
          className={index === boldIndex ? 'is-value is-zero' : 'is-value'}
          x={roundCoordinate(x)}
          y={readLabelRow(frame, index)}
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
  /** `.is-category`: the labels name categories ("Short term", "COGS"), not periods. */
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

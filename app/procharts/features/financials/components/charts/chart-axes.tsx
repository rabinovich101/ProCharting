import { useRef, type Ref } from 'react';

import { useDevicePixelRatio } from '@/features/financials/components/charts/use-device-pixel-ratio';
import { useLabelBaseline } from '@/features/financials/components/charts/use-label-baseline';
import {
  readLabelBoxTop,
  readXLabelBoxTop,
  snapRuleBox,
  type ChartFrame,
} from '@/features/financials/lib/chart-frame';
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
  /** The labels' right edge: they are right-aligned, each in its line box (`readLabelBoxTop`). */
  x: number;
  /** The zero label, bold (`.is-zero`) on a card. */
  boldIndex: number | null;
}

/**
 * The y labels of one axis (`.is-value`: a card tracks them 0.4). Each label's baseline sits where
 * TradingView's HTML label puts it: its line box's top plus the offset an HTML line box measures
 * at the window's pixel ratio (`useLabelBaseline`).
 */
export function ValueAxis({ frame, labels, x, boldIndex }: ValueAxisProps) {
  const groupRef = useRef<SVGGElement>(null);
  const baseline = useLabelBaseline(groupRef, frame.xLabelLeading, labels.join('|'));
  return (
    <g ref={groupRef}>
      {labels.map((label, index) => (
        <text
          key={index}
          className={index === boldIndex ? 'is-value is-zero' : 'is-value'}
          x={roundCoordinate(x)}
          y={roundCoordinate(readLabelBoxTop(frame, index) + baseline)}
          textAnchor="end"
        >
          {label}
        </text>
      ))}
    </g>
  );
}

export interface CategoryAxisLabel {
  id: string;
  /** One line, or a wrapped label's lines, one line box (`xLabelLeading`) apart. */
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

/**
 * The x labels, centred under their columns, each line's baseline its line box's top plus the
 * measured offset (`useLabelBaseline`), as TradingView's HTML labels set theirs.
 */
export function CategoryAxis({ frame, labels, isCategory = false, sampleRef }: CategoryAxisProps) {
  const groupRef = useRef<SVGGElement>(null);
  const baseline = useLabelBaseline(
    groupRef,
    frame.xLabelLeading,
    labels.map((label) => label.lines.join(' ')).join('|'),
  );
  const boxTop = readXLabelBoxTop(frame);
  if (boxTop === null) return null;
  const row = roundCoordinate(boxTop + baseline);
  return (
    <g ref={groupRef}>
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
    </g>
  );
}

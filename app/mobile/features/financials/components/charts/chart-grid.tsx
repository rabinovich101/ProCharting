import { Rect } from 'react-native-svg';

import type { ChartFrame } from '../../../../../procharts/features/financials/lib/chart-frame.ts';
import { roundCoordinate } from '../../lib/financials-view-models';
import { CHART_COLORS } from './chart-style';

/**
 * The top of the 1px rule drawn for a frame row: the point row the web's crisp `<line>` at `row`
 * inks (7, 40, 72, 105, 137 on the large frame), rounded in points so the rules stay evenly spaced
 * whole device pixels at every scale (react-native-svg has no `shapeRendering`).
 */
export const readRuleTop = (row: number): number => Math.round(row - 0.5);

/**
 * The frame's grid row `index` (0 is the top rule): where a card's bars stand, a pixel under the
 * value row. An index outside 0–4 is a scale bug, so it throws, as `readRuleRow` does.
 */
export const readGridRow = (frame: ChartFrame, index: number): number => {
  const row = frame.gridRows[index];
  if (row === undefined) throw new RangeError(`No grid row ${index}: a frame has rows 0 to 4`);
  return row;
};

/**
 * The five 1px rules across the plot, inside the chart's `Svg`: `Rect`s one pixel tall on the
 * frame's grid rows, from `x1` to `x2`. The `baselineIndex` rule is the ink baseline (a card's
 * zero); `null` keeps every rule in the grid tone.
 */
export function ChartGridLines({
  frame,
  x1,
  x2,
  baselineIndex,
}: {
  frame: ChartFrame;
  x1: number;
  x2: number;
  baselineIndex: number | null;
}): React.JSX.Element {
  const left = roundCoordinate(x1);
  const width = Math.max(roundCoordinate(x2) - left, 0);
  return (
    <>
      {frame.gridRows.map((row, index) => (
        <Rect
          key={index}
          x={left}
          y={readRuleTop(row)}
          width={width}
          height={1}
          fill={index === baselineIndex ? CHART_COLORS.baseline : CHART_COLORS.grid}
        />
      ))}
    </>
  );
}

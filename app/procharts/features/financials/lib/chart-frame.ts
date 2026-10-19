/**
 * The frames the Financials charts draw in (design/gallery/components/financials-charts.html
 * § shared geometry): five value rows 32.5 apart, where the 1px rules land, the x label row, and
 * how a value maps to a row. Pure, so the specimens' numbers are unit-tested.
 */
import type { SpanScale, ValueScale } from '@/features/financials/lib/scale';

export interface ChartFrame {
  /** SVG height with one x label line. */
  height: number;
  /** Value rows, top first: values map onto these, and the y labels centre on them. */
  ruleRows: readonly number[];
  /** Where the 1px rules are drawn: the value rows, or the pixel row under each on a card. */
  gridRows: readonly number[];
  /** Distance between two value rows. */
  bandHeight: number;
  /** Centre of the first x label line; `null` draws no x labels (Capital structure). */
  xLabelRow: number | null;
  /** A wrapped x label's next line sits this far under the previous one. */
  xLabelLeading: number;
  /** The y labels sit this far under their row (Statements: 1). */
  tickLabelOffset: number;
  /** Zero is the ink baseline with a bold label (cards); large charts keep the grid tone. */
  hasBaseline: boolean;
}

/** The y label column sits this far off the plot, on either side. */
export const AXIS_GAP = 16;
/** A column tooltip's box ends this far above the top rule; its notch points at the rule. */
export const TOOLTIP_OFFSET = 4;

/** Statements and Statistics (financials-statements.html): 162 tall, x labels 12/17. */
export const LARGE_FRAME: ChartFrame = {
  height: 162,
  ruleRows: [7.5, 40, 72.5, 105, 137.5],
  gridRows: [7.5, 40, 72.5, 105, 137.5],
  bandHeight: 32.5,
  xLabelRow: 153.5,
  xLabelLeading: 17,
  tickLabelOffset: 1,
  hasBaseline: false,
};

/** Overview cards: 161 tall, axis and x labels 11/16, rules on pixel rows 7/40/72/105/137. */
export const CARD_FRAME: ChartFrame = {
  height: 161,
  ruleRows: [7.5, 40, 72.5, 105, 137.5],
  gridRows: [7.5, 40.5, 72.5, 105.5, 137.5],
  bandHeight: 32.5,
  xLabelRow: 153,
  xLabelLeading: 16,
  tickLabelOffset: 0,
  hasBaseline: true,
};

/** Capital structure: 131 tall, no labels, zero on the bottom rule at 130. */
export const SPLIT_FRAME: ChartFrame = {
  height: 131,
  ruleRows: [0, 32.5, 65, 97.5, 130],
  gridRows: [0.5, 33, 65.5, 98, 130.5],
  bandHeight: 32.5,
  xLabelRow: null,
  xLabelLeading: 16,
  tickLabelOffset: 0,
  hasBaseline: true,
};

/** The row of a value on a zero-anchored axis: P/S 6.15 on a 1.6 step, zero at 137.5 → 12.58. */
export const valueToY = (frame: ChartFrame, scale: ValueScale, value: number): number =>
  frame.ruleRows[scale.zeroIndex] - (value * frame.bandHeight) / scale.step;

/** The row of a value on a span axis: −8.39% on −8 … −76 (step 17) → 8.25. */
export const spanValueToY = (frame: ChartFrame, scale: SpanScale, value: number): number =>
  frame.ruleRows[0] + ((scale.ticks[0] - value) * frame.bandHeight) / scale.step;

export interface PlotSpan {
  /** Left edge of the plot, from the SVG's left edge. */
  left: number;
  width: number;
}

/**
 * The plot between the y label columns: a column is its widest label plus the 16 gap; a missing
 * axis (`null`) gives its side to the plot. Debt level: 711 with a 56.3 right column → 638.7;
 * Performance with a 30.2 left column → 46.2 … 638.7.
 */
export const resolvePlotSpan = (
  boxWidth: number,
  leftAxisWidth: number | null,
  rightAxisWidth: number | null,
): PlotSpan => {
  const left = leftAxisWidth === null ? 0 : leftAxisWidth + AXIS_GAP;
  const right = rightAxisWidth === null ? boxWidth : boxWidth - AXIS_GAP - rightAxisWidth;
  return { left, width: Math.max(right - left, 0) };
};

/**
 * A category label wrapped at the column width: breaks fall between words and after a slash
 * ("Non-Op income/expenses" → "Non-Op" / "income/" / "expenses" at 79.84). A word wider than the
 * column breaks inside it, as TradingView's labels do (`word-break: break-word`): "Expenses &
 * adjustments" → "Expenses" / "&" / "adjustme" / "nts" at 55.54.
 */
export const wrapAxisLabel = (
  label: string,
  maxWidth: number,
  measure: (text: string) => number,
): string[] => {
  const lines: string[] = [];
  let line = '';
  for (const word of label.split(/\s+/).filter(Boolean)) {
    word.split(/(?<=\/)/).forEach((part, index) => {
      const candidate = `${line}${index === 0 && line ? ' ' : ''}${part}`;
      if (line && measure(candidate) > maxWidth) {
        lines.push(line);
        line = part;
      } else {
        line = candidate;
      }
      // Only a part on its own can be too wide here: it gives up its widest head that fits.
      while (line.length > 1 && measure(line) > maxWidth) {
        let end = line.length - 1;
        while (end > 1 && measure(line.slice(0, end)) > maxWidth) end -= 1;
        lines.push(line.slice(0, end));
        line = line.slice(end);
      }
    });
  }
  if (line) lines.push(line);
  return lines;
};

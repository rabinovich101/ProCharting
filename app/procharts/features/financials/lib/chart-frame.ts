/**
 * The frames the Financials charts draw in (design/gallery/components/financials-charts.html
 * § shared geometry): five value rows 32.5 apart, where the 1px rules land, the x label row, and
 * how a value maps to a row. Pure, so the specimens' numbers are unit-tested.
 */
import type { SpanScale, ValueScale } from './scale.ts';

/** The five rows of a frame, top first: one per rule of the value axis. */
export type FrameRows = readonly [number, number, number, number, number];

export interface ChartFrame {
  /** SVG height with one x label line. */
  height: number;
  /** Value rows, top first: values map onto these, and the y labels centre on them. */
  ruleRows: FrameRows;
  /** Where the 1px rules are drawn: the value rows, or the pixel row under each on a card. */
  gridRows: FrameRows;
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

/**
 * The frame's value row `index` (0 is the top rule). An index outside 0–4 is a scale bug, so it
 * throws rather than drawing at `NaN`.
 */
export const readRuleRow = (frame: ChartFrame, index: number): number => {
  const row = frame.ruleRows[index];
  if (row === undefined) throw new RangeError(`No rule row ${index}: a frame has rows 0 to 4`);
  return row;
};

/** The row of a value on a zero-anchored axis: P/S 6.15 on a 1.6 step, zero at 137.5 → 12.58. */
export const valueToY = (frame: ChartFrame, scale: ValueScale, value: number): number =>
  readRuleRow(frame, scale.zeroIndex) - (value * frame.bandHeight) / scale.step;

/** The row of a value on a span axis: −8.39% on −8 … −76 (step 17) → 8.25. */
export const spanValueToY = (frame: ChartFrame, scale: SpanScale, value: number): number => {
  const top = scale.ticks[0];
  if (top === undefined) throw new RangeError('A span axis has five rules; this one has none');
  return frame.ruleRows[0] + ((top - value) * frame.bandHeight) / scale.step;
};

export interface PlotSpan {
  /** Left edge of the plot, from the SVG's left edge. */
  left: number;
  width: number;
}

/**
 * The plot between the y label columns: a column is its widest label plus the 16 gap; a missing
 * axis (`null`) gives its side to the plot. Debt level: 711 with a 60.2 right column → 634.8
 * (TradingView's 60.19 → 634.81); Performance with a 32.9 left column → 48.9 … 634.8.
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
 * A word's parts, each ending after a slash: "income/expenses" → "income/" / "expenses", "a/" →
 * "a/", "/a" → "/" / "a". What `split(/(?<=\/)/)` gives, with no regex lookbehind, so the native
 * app's engine splits it the same way.
 */
export const splitAfterSlashes = (word: string): string[] => {
  const parts: string[] = [];
  let start = 0;
  for (let index = 0; index < word.length - 1; index += 1) {
    if (word.charAt(index) !== '/') continue;
    parts.push(word.slice(start, index + 1));
    start = index + 1;
  }
  parts.push(word.slice(start));
  return parts;
};

/**
 * A card's category label keeps this much clear a side: TradingView's Revenue to profit
 * conversion labels fill their column with 2px of padding, so they wrap at the pitch − 4.
 */
export const CATEGORY_LABEL_INSET = 2;

/**
 * A category label wrapped at `maxWidth` (the column less its insets): breaks fall between words
 * and after a slash ("Non-Op income/expenses" → "Non-Op" / "income/" / "expenses" at 75.34). A
 * word wider than that breaks inside it, as TradingView's labels do (`word-break: break-word`):
 * "Expenses & adjustments" → "Expenses &" / "adjustment" / "s" at 62.95 (a 451 area).
 */
export const wrapAxisLabel = (
  label: string,
  maxWidth: number,
  measure: (text: string) => number,
): string[] => {
  const lines: string[] = [];
  let line = '';
  for (const word of label.split(/\s+/).filter(Boolean)) {
    splitAfterSlashes(word).forEach((part, index) => {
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

/** Period columns narrower than this wrap their label at its space. */
export const PERIOD_LABEL_WRAP_PITCH = 50;

/**
 * A period label's lines (design/DESIGN.md § Native app financials and fund Profile): on a column
 * under 50px TradingView wraps it at its first space, "Q4 '24" → "Q4" / "'24", and the chart grows
 * one line (`xLabelLeading`). A wider column, or a label with no space ("2025"), keeps one line.
 * The native charts follow it; the web's large charts measure it (`wrapMeasuredPeriodLabel`).
 */
export const wrapPeriodLabel = (label: string, pitch: number): string[] => {
  const space = label.indexOf(' ');
  return pitch < PERIOD_LABEL_WRAP_PITCH && space > 0
    ? [label.slice(0, space), label.slice(space + 1)]
    : [label];
};

/** A large chart's period label keeps this much clear a side (TradingView's 5px label padding). */
export const PERIOD_LABEL_INSET = 5;

/**
 * A large chart's period label as TradingView's in-chart view sets it, its column wide with 5px of
 * padding a side: it wraps at its first space once its rendered width + 10 is wider than the
 * pitch. "Q4 '24" (38.88 in the system font) wraps on a 37.41 or 42.98 pitch (areas 451 and 490)
 * and stays whole on 51.69 (551); a label with no space ("2025") keeps one line. The chart grows
 * one line (`xLabelLeading`) when any label wraps.
 */
export const wrapMeasuredPeriodLabel = (
  label: string,
  pitch: number,
  measure: (text: string) => number,
): string[] => {
  const space = label.indexOf(' ');
  return space > 0 && measure(label) + 2 * PERIOD_LABEL_INSET > pitch
    ? [label.slice(0, space), label.slice(space + 1)]
    : [label];
};

/**
 * The fund Profile's amount per distribution chart (financials-profile.html § Dividends): 162
 * tall, four 32.5 bands on crisp pixel rows (8.5 … 138.5), the x labels on 154, every rule in the
 * grid tone.
 */
export const FUND_DIVIDENDS_FRAME: ChartFrame = {
  height: 162,
  ruleRows: [8.5, 41, 73.5, 106, 138.5],
  gridRows: [8.5, 41.5, 73.5, 106.5, 138.5],
  bandHeight: 32.5,
  xLabelRow: 154,
  xLabelLeading: 17,
  tickLabelOffset: 0,
  hasBaseline: false,
};

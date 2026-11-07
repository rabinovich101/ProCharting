/**
 * The frames the Financials charts draw in (design/gallery/components/financials-charts.html,
 * section shared geometry): five 1px rules 32.5 apart, the value rows a value maps onto
 * (TradingView's 129px pane between the outer rules), the y label rows and the x label row. Pure,
 * so the specimens' numbers are unit-tested.
 */
import { snapToDevicePixel, type SpanScale, type ValueScale } from './scale.ts';

/** The five rows of a frame, top first: one per rule of the value axis. */
export type FrameRows = readonly [number, number, number, number, number];

export interface ChartFrame {
  /** SVG height with one x label line. */
  height: number;
  /** The rules' centres, top first: the hover band and the tooltip notch read them. */
  ruleRows: FrameRows;
  /**
   * The centres of TradingView's 1px rule boxes (-1 / 31.5 / 64 / 96.5 / 129 from its pane's
   * top). `snapRuleBox` gives the device pixels each rule paints, as Chromium snaps those boxes.
   */
  gridRows: FrameRows;
  /**
   * Value rows, top first: values map onto these, and bars start on the zero one. TradingView's
   * pane (its 129px `.chart`) runs from under the top rule's pixel row to the bottom rule's, so
   * the rows are 32.25 apart: 8 / 40.25 / 72.5 / 104.75 / 137 on a card and a large chart.
   */
  valueRows: FrameRows;
  /**
   * Centre of the first x label line box (`readXLabelBoxTop` is its top); `null` draws no x labels
   * (Capital structure).
   */
  xLabelRow: number | null;
  /**
   * The labels' line height, TradingView's 16 on a card and 17 on a large chart: a wrapped x
   * label's next line sits this far under the previous one.
   */
  xLabelLeading: number;
  /**
   * A y label's centre sits this far under its value row. TradingView's label box starts 8 above
   * the row and its text 1 under the box's top: 13px text on a card (-0.5), 15px on a large chart
   * (0.5).
   */
  tickLabelOffset: number;
  /** Zero is the ink baseline with a bold label (cards); large charts keep the grid tone. */
  hasBaseline: boolean;
}

/** The y label column sits this far off the plot, on either side. */
export const AXIS_GAP = 16;
/** A column tooltip's box ends this far above the top rule; its notch points at the rule. */
export const TOOLTIP_OFFSET = 4;

/** TradingView's value rows on its 129px pane, a card's and a large chart's alike. */
const PANE_VALUE_ROWS: FrameRows = [8, 40.25, 72.5, 104.75, 137];

/**
 * Statements, Statistics, Earnings, Segments and the Dividends tab (financials-statements.html):
 * 162 tall, x labels 12/17, the rules on 7.5 to 137.5 and the y labels on 8.5 to 137.5.
 */
export const LARGE_FRAME: ChartFrame = {
  height: 162,
  ruleRows: [7.5, 40, 72.5, 105, 137.5],
  gridRows: [7.5, 40, 72.5, 105, 137.5],
  valueRows: PANE_VALUE_ROWS,
  xLabelRow: 153.5,
  xLabelLeading: 17,
  tickLabelOffset: 0.5,
  hasBaseline: false,
};

/**
 * Overview cards: 161 tall, axis and x labels 11/16, the rules on 7.5 to 137.5 as a large
 * chart's, the y labels on 7.5 to 136.5.
 */
export const CARD_FRAME: ChartFrame = {
  height: 161,
  ruleRows: [7.5, 40, 72.5, 105, 137.5],
  gridRows: [7.5, 40, 72.5, 105, 137.5],
  valueRows: PANE_VALUE_ROWS,
  xLabelRow: 153,
  xLabelLeading: 16,
  tickLabelOffset: -0.5,
  hasBaseline: true,
};

/** Capital structure: 131 tall, no labels, its pane from 1 to the zero row at 130. */
export const SPLIT_FRAME: ChartFrame = {
  height: 131,
  ruleRows: [0, 32.5, 65, 97.5, 130],
  gridRows: [0.5, 33, 65.5, 98, 130.5],
  valueRows: [1, 33.25, 65.5, 97.75, 130],
  xLabelRow: null,
  xLabelLeading: 16,
  tickLabelOffset: 0,
  hasBaseline: true,
};

export interface RuleBox {
  top: number;
  height: number;
}

/**
 * The box a 1px rule centred on `row` paints: TradingView's rule is a 1px div border, and
 * Chromium snaps each edge of its box to the nearest device pixel, half up. Rows 7 / 40 / 72 /
 * 105 / 137 at a pixel ratio of 1 (40 gives 40 to 41), 39.5 to 40.5 and 104.5 to 105.5 at 2. The
 * charts draw it as a rect, which paints the same pixels with GPU and software raster; a
 * `crispEdges` line on a whole row paints two half-tone rows with GPU raster at a ratio of 1.
 */
export const snapRuleBox = (row: number, pixelRatio: number): RuleBox => {
  const top = snapToDevicePixel(row - 0.5, pixelRatio);
  return { top, height: snapToDevicePixel(row + 0.5, pixelRatio) - top };
};

/**
 * Row `index` of `rows`. An index outside 0 to 4 is a scale bug, so it throws rather than drawing
 * at `NaN`.
 */
const readRow = (rows: FrameRows, index: number, kind: string): number => {
  const row = rows[index];
  if (row === undefined) throw new RangeError(`No ${kind} row ${index}: a frame has rows 0 to 4`);
  return row;
};

/** The centre of the frame's rule `index` (0 is the top rule). */
export const readRuleRow = (frame: ChartFrame, index: number): number =>
  readRow(frame.ruleRows, index, 'rule');

/** The frame's value row `index` (0 is the top rule's value). */
export const readValueRow = (frame: ChartFrame, index: number): number =>
  readRow(frame.valueRows, index, 'value');

/** Distance between two value rows: 32.25 on TradingView's pane. */
const readValueBand = (frame: ChartFrame): number =>
  (frame.valueRows[4] - frame.valueRows[0]) / (frame.valueRows.length - 1);

/**
 * The centre of the y label of rule `index`: its value row plus the frame's offset (Statements'
 * 8.5 / 40.75 / 73 / 105.25 / 137.5, a card's 7.5 / 39.75 / 72 / 104.25 / 136.5). The native
 * charts centre their labels here; the web sets each label's baseline in its line box
 * (`readLabelBoxTop`).
 */
export const readLabelRow = (frame: ChartFrame, index: number): number =>
  readValueRow(frame, index) + frame.tickLabelOffset;

/**
 * A y label's line box starts this far above its value row, a card's 16px box and a large chart's
 * 17px one alike (TradingView's `verticalScaleValue`, live 2026-11-07).
 */
export const LABEL_BOX_RISE = 8;

/**
 * The top of y label `index`'s line box: its value row less `LABEL_BOX_RISE` (0 / 32.25 / 64.5 /
 * 96.75 / 129 on a card and a large chart). Its baseline sits the measured offset under it
 * (`useLabelBaseline`), as TradingView's HTML label's does.
 */
export const readLabelBoxTop = (frame: ChartFrame, index: number): number =>
  readValueRow(frame, index) - LABEL_BOX_RISE;

/**
 * The top of the x labels' first line box: 145 on a card and a large chart, TradingView's
 * `horizontalScaleValue` box; `null` when the frame draws no x labels.
 */
export const readXLabelBoxTop = (frame: ChartFrame): number | null =>
  frame.xLabelRow === null ? null : frame.xLabelRow - frame.xLabelLeading / 2;

/**
 * The row of a value on a zero-anchored axis: P/S 6.15 on a 1.6 step, zero at 137, gives 13.04.
 * Bars start on `valueToY(frame, scale, 0)`, the zero value row.
 */
export const valueToY = (frame: ChartFrame, scale: ValueScale, value: number): number =>
  readValueRow(frame, scale.zeroIndex) - (value * readValueBand(frame)) / scale.step;

/** The row of a value on a span axis: -8.39% on -8 to -76 (step 17) gives 8.74. */
export const spanValueToY = (frame: ChartFrame, scale: SpanScale, value: number): number => {
  const top = scale.ticks[0];
  if (top === undefined) throw new RangeError('A span axis has five rules; this one has none');
  return frame.valueRows[0] + ((top - value) * readValueBand(frame)) / scale.step;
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
 * tall, four 32.5 bands (the rules on 8.5 to 138.5), its pane from 9 to 138, the y labels 12/17
 * on 9.5 to 138.5 and the x labels on 154, every rule in the grid tone.
 */
export const FUND_DIVIDENDS_FRAME: ChartFrame = {
  height: 162,
  ruleRows: [8.5, 41, 73.5, 106, 138.5],
  gridRows: [8.5, 41, 73.5, 106, 138.5],
  valueRows: [9, 41.25, 73.5, 105.75, 138],
  xLabelRow: 154,
  xLabelLeading: 17,
  tickLabelOffset: 0.5,
  hasBaseline: false,
};

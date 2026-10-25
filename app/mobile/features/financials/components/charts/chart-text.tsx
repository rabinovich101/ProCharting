import { StyleSheet, Text } from 'react-native';

import type { ChartFrame } from '../../../../../procharts/features/financials/lib/chart-frame.ts';
import { FIN_COLORS } from '../../lib/financials-colors';
import { readRuleRow, roundCoordinate } from '../../lib/financials-view-models';
import type { ChartFont } from './chart-style';

/**
 * The box a chart label line is laid out in: wider than any axis or x label, so a line never
 * wraps; a value label's box is aligned on the axis edge (measuring never moves it), an x label's
 * centred on its column.
 */
const LABEL_BOX = 240;

/** A chart font as React Native text style: figures tabular unless the font is a label's. */
export const toChartTextStyle = (
  font: ChartFont,
): {
  fontSize: number;
  lineHeight: number;
  fontWeight: ChartFont['fontWeight'];
  fontVariant?: ['tabular-nums'];
} => ({
  fontSize: font.fontSize,
  lineHeight: font.lineHeight,
  fontWeight: font.fontWeight,
  ...(font.isTabular ? { fontVariant: ['tabular-nums'] as ['tabular-nums'] } : {}),
});

/** The top of a `lineHeight` text box whose glyphs centre on `centreY` (SVG's "central"). */
const toCentredTop = (centreY: number, lineHeight: number): number => centreY - lineHeight / 2;

/**
 * The y labels of one axis as React Native text over the chart (react-native-svg draws no tabular
 * figures on iOS): label `i` centred on rule `i` plus the frame's label offset, its right edge (or
 * left edge) on `edgeX`. The `boldIndex` label is 700 (a card's zero); `hiddenIndexes` are not
 * drawn (a fund tick under the last-value badge).
 */
export function ChartValueLabels({
  frame,
  labels,
  edgeX,
  anchor,
  boldIndex,
  font,
  hiddenIndexes,
}: {
  frame: ChartFrame;
  labels: readonly string[];
  edgeX: number;
  anchor: 'right' | 'left';
  boldIndex: number | null;
  font: ChartFont;
  hiddenIndexes?: ReadonlySet<number>;
}): React.JSX.Element {
  const textStyle = toChartTextStyle(font);
  const left = anchor === 'right' ? edgeX - LABEL_BOX : edgeX;
  return (
    <>
      {labels.map((label, index) => {
        if (hiddenIndexes?.has(index)) return null;
        const centreY = readRuleRow(frame, index) + frame.tickLabelOffset;
        return (
          <Text
            allowFontScaling={false}
            key={index}
            numberOfLines={1}
            style={[
              styles.label,
              textStyle,
              index === boldIndex && styles.bold,
              {
                top: toCentredTop(centreY, font.lineHeight),
                left: roundCoordinate(left),
                width: LABEL_BOX,
                textAlign: anchor,
              },
            ]}
          >
            {label}
          </Text>
        );
      })}
    </>
  );
}

/** One column's x label: its lines, top first, centred on `centreX`. */
export interface ChartCategoryLabel {
  id: string;
  lines: readonly string[];
  centreX: number;
}

/**
 * The x labels under the plot: each column's lines centred on it, the first line's centre on the
 * frame's label row and each next one `xLabelLeading` under it, one `Text` a line. A line is drawn
 * whole, as the web's SVG text is: the callers wrap a label to its column first (`wrapPeriodLabel`,
 * `wrapAxisLabel`). A frame with no label row draws none.
 */
export function ChartCategoryLabels({
  frame,
  columns,
  font,
}: {
  frame: ChartFrame;
  columns: readonly ChartCategoryLabel[];
  font: ChartFont;
}): React.JSX.Element | null {
  if (frame.xLabelRow === null) return null;
  const firstRow = frame.xLabelRow;
  const textStyle = toChartTextStyle(font);
  return (
    <>
      {columns.flatMap((column) =>
        column.lines.map((line, index) => (
          <Text
            allowFontScaling={false}
            key={`${column.id}:${index}`}
            numberOfLines={1}
            style={[
              styles.label,
              textStyle,
              {
                top: toCentredTop(firstRow + index * frame.xLabelLeading, font.lineHeight),
                left: roundCoordinate(column.centreX - LABEL_BOX / 2),
                width: LABEL_BOX,
                textAlign: 'center',
              },
            ]}
          >
            {line}
          </Text>
        )),
      )}
    </>
  );
}

const styles = StyleSheet.create({
  label: { position: 'absolute', color: FIN_COLORS.ink },
  bold: { fontWeight: '700' },
});

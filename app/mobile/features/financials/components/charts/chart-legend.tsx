import { StyleSheet, Text, View } from 'react-native';

import type {
  ChartLegendItem,
  SideLegendRow,
} from '../../../../../procharts/features/financials/types.ts';
import { FIN_COLORS, resolveFinancialsColor } from '../../lib/financials-colors';
import { finType } from '../../lib/financials-layout';
import { LEGEND } from './chart-style';

/** An 8px series dot; a `null` colour is the 1px muted ring of an estimate. */
function LegendDot({
  colorVar,
  isInRow = false,
}: {
  colorVar: string | null;
  /** A side legend row's dot: 5 down, its gap the row's. */
  isInRow?: boolean;
}): React.JSX.Element {
  return (
    <View
      style={[
        styles.dot,
        isInRow ? styles.rowDot : styles.chipDot,
        colorVar === null
          ? styles.ring
          : { backgroundColor: resolveFinancialsColor(colorVar) },
      ]}
    />
  );
}

/**
 * The chip row under a chart (`.pc-fin-legend`): an 8px dot 4 before each 12/16 muted label, 8 of
 * padding a side, centred and wrapping. The spacing around it is the caller's.
 */
export function ChartLegend({
  items,
  testID,
}: {
  items: readonly ChartLegendItem[];
  testID?: string;
}): React.JSX.Element {
  return (
    <View testID={testID} style={styles.legend}>
      {items.map((item) => (
        <View key={item.id} style={styles.chip}>
          <LegendDot colorVar={item.colorVar} />
          <Text style={styles.chipLabel}>{item.label}</Text>
        </View>
      ))}
    </View>
  );
}

/** "(94.85%)": the brackets keep proportional figures, the digits the value's tabular set. */
function BracketedShare({ text }: { text: string }): React.JSX.Element {
  return (
    <Text>
      <Text style={styles.paren}>(</Text>
      {text}
      <Text style={styles.paren}>)</Text>
    </Text>
  );
}

/**
 * The side legend beside a donut or a split waterfall (`.pc-fin-side-legend`): dot · label ······
 * value, 13/18 rows padded 3, 8 between the parts; the value 600 with tabular figures and its share
 * in brackets. A row without a colour, or every row when `isPlain`, drops the dot column; the total
 * row is 600 under a 1px strong rule.
 */
export function SideLegend({
  rows,
  isPlain = false,
  testID,
}: {
  rows: readonly SideLegendRow[];
  isPlain?: boolean;
  testID?: string;
}): React.JSX.Element {
  return (
    <View testID={testID} style={styles.side}>
      {rows.map((row) => {
        const hasDot = !isPlain && row.colorVar !== undefined && row.colorVar !== '';
        return (
          <View key={row.id} style={[styles.sideRow, row.isTotal === true && styles.sideTotal]}>
            {hasDot && row.colorVar !== undefined ? (
              <LegendDot colorVar={row.colorVar} isInRow={true} />
            ) : null}
            <Text style={[styles.sideLabel, row.isTotal === true && styles.strong]}>{row.label}</Text>
            <Text style={styles.sideValue} numberOfLines={1}>
              {row.valueText}
              {row.shareText ? (
                <>
                  {' '}
                  <BracketedShare text={row.shareText} />
                </>
              ) : null}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  legend: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: LEGEND.chipPaddingX,
  },
  dot: { width: LEGEND.dot, height: LEGEND.dot, borderRadius: LEGEND.dot / 2 },
  chipDot: { marginRight: LEGEND.dotGap },
  rowDot: { marginTop: 5 },
  ring: { borderWidth: 1, borderColor: FIN_COLORS.inkMuted },
  chipLabel: { color: FIN_COLORS.inkMuted, ...finType.legend },
  side: { minWidth: 0 },
  sideRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    columnGap: 8,
    paddingVertical: 3,
  },
  sideTotal: { borderTopWidth: 1, borderTopColor: FIN_COLORS.ruleStrong },
  sideLabel: { flex: 1, minWidth: 0, color: FIN_COLORS.ink, ...finType.sideLegend },
  sideValue: {
    color: FIN_COLORS.ink,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    textAlign: 'right',
    ...finType.sideLegend,
  },
  strong: { fontWeight: '600' },
  paren: { fontVariant: ['proportional-nums'] },
});

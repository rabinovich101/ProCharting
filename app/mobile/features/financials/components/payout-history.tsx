import { ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import type {
  DividendPayoutRow,
  DividendPayoutsState,
} from '../../../../procharts/features/financials/lib/dividends-view-model.ts';
import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import { FinancialsSpinner } from './financials-state';

const TITLE = 'Dividend payout history';

/**
 * The five cells' widths: three dates, Amount, then the spacer track and Frequency drawn as one
 * cell (its text 32 into its own track).
 */
const TRACK_WIDTHS = [
  finLayout.historyColumn,
  finLayout.historyColumn,
  finLayout.historyColumn,
  finLayout.historyAmountColumn,
  finLayout.historySpacerColumn + finLayout.historyColumn,
] as const;
const AMOUNT_INDEX = 3;
const FREQUENCY_INDEX = 4;

const HEADS = ['Ex-dividend date', 'Record date', 'Payment date', 'Amount', 'Frequency'] as const;

const readCells = (row: DividendPayoutRow): readonly string[] => [
  row.exDateText,
  row.recordDateText,
  row.paymentDateText,
  row.amountText,
  row.frequencyText,
];

/**
 * The payout history on TradingView's phone tracks (`.pc-native-fin-history`): the 16/600 title,
 * the source note under it (Yahoo rows), then one grid that scrolls sideways as a whole, edge to
 * edge, with no frozen column, open at its start: a 50px head and 40px rows, newest first. Loading
 * keeps the title and the head over a spinner, never skeleton rows. The fund Profile's Dividends
 * draws it, as the stock Dividends pill will.
 */
export function PayoutHistory({
  payouts,
  testID,
}: {
  payouts: Exclude<DividendPayoutsState, { status: 'absent' }>;
  testID?: string;
}): React.JSX.Element {
  const rows = payouts.status === 'ready' ? payouts.rows : [];
  return (
    <View testID={testID}>
      <Text style={styles.title} accessibilityRole="header">
        {TITLE}
      </Text>
      {payouts.status === 'ready' && payouts.note !== null ? (
        <Text style={styles.note}>{payouts.note}</Text>
      ) : null}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.scroller}
        accessibilityLabel={TITLE}
      >
        <View>
          <View style={[styles.row, styles.head]}>
            {HEADS.map((head, index) => (
              <View key={head} style={trackStyle(index)}>
                <Text
                  style={[styles.headText, index === 0 && styles.overflowingHead]}
                  numberOfLines={index === 0 ? undefined : 1}
                >
                  {head}
                </Text>
              </View>
            ))}
          </View>
          {rows.map((row, rowIndex) => (
            <View
              key={row.id}
              style={[styles.row, styles.bodyRow, rowIndex === rows.length - 1 && styles.lastRow]}
            >
              {readCells(row).map((text, index) => (
                <View key={HEADS[index]} style={trackStyle(index)}>
                  <Text
                    style={[styles.cell, index !== FREQUENCY_INDEX && styles.tabular]}
                    numberOfLines={1}
                  >
                    {text}
                  </Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
      {payouts.status === 'loading' ? (
        <View style={styles.loading} accessibilityRole="progressbar" accessibilityLabel="Loading payouts">
          <FinancialsSpinner />
        </View>
      ) : null}
    </View>
  );
}

const trackStyle = (index: number): StyleProp<ViewStyle> => [
  styles.track,
  { width: TRACK_WIDTHS[index] },
  index === AMOUNT_INDEX && styles.amountTrack,
  index === FREQUENCY_INDEX && styles.frequencyTrack,
];

const styles = StyleSheet.create({
  title: {
    paddingVertical: finLayout.historyTitlePaddingY,
    color: FIN_COLORS.ink,
    fontWeight: '600',
    ...finType.cardTitle,
  },
  note: {
    paddingBottom: finLayout.historyTitlePaddingY,
    color: FIN_COLORS.inkMuted,
    ...finType.change,
  },
  scroller: { marginHorizontal: -layout.inset },
  row: {
    flexDirection: 'row',
    paddingRight: layout.inset,
    borderBottomWidth: 1,
    borderBottomColor: FIN_COLORS.rule,
  },
  head: {
    height: finLayout.historyHeadRow,
    paddingTop: finLayout.historyHeadTop,
    alignItems: 'flex-start',
    borderTopWidth: 1,
    borderTopColor: FIN_COLORS.rule,
  },
  bodyRow: { height: finLayout.historyRow, alignItems: 'center' },
  lastRow: { borderBottomColor: 'transparent' },
  track: { paddingLeft: layout.inset },
  amountTrack: { alignItems: 'flex-end' },
  // The spacer track before Frequency, then its 32 inset.
  frequencyTrack: {
    paddingLeft: finLayout.historySpacerColumn + finLayout.historyFrequencyLeft,
  },
  headText: { color: FIN_COLORS.inkMuted, ...finType.cell },
  // TradingView lets "Ex-dividend date" run past its 100.8 of text room towards Record date: a
  // wider box with no line clamp (a clamp would cut it at the track).
  overflowingHead: { width: finLayout.historyColumn * 2 - 2 * layout.inset },
  cell: { color: FIN_COLORS.ink, ...finType.cell },
  tabular: { fontVariant: ['tabular-nums'] },
  loading: { paddingTop: finLayout.stateGap },
});

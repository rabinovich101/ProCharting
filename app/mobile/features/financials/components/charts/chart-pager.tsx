import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import type {
  ChartLegendItem,
  PageWindow,
} from '../../../../../procharts/features/financials/types.ts';
import { FIN_COLORS } from '../../lib/financials-colors';
import { finLayout } from '../../lib/financials-layout';
import { ChartLegend } from './chart-legend';
import { PAGER } from './chart-style';

/** The pager glyphs (`.pc-native-fin-pager svg`): an 18-unit chevron, stroke 1.4. */
const PAGER_GLYPHS = {
  earlier: 'M10.5 5 6.5 9l4 4',
  later: 'm7.5 5 4 4-4 4',
} as const;

/**
 * One pager: a 44 × 44 target holding the 28px `--fin-rule-strong` ring and its chevron. The
 * target overhangs its 36px column by 8 above, below and on the outer side, so the ring's outer
 * edge is the content edge. Pressed fills the ring; at the end of the periods it is 45% and does
 * nothing.
 */
function ChartPagerButton({
  side,
  isEnabled,
  onPress,
}: {
  side: 'earlier' | 'later';
  isEnabled: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      testID={`chart-pager-${side}`}
      accessibilityRole="button"
      accessibilityLabel={side === 'earlier' ? 'Earlier periods' : 'Later periods'}
      accessibilityState={{ disabled: !isEnabled }}
      aria-disabled={!isEnabled}
      disabled={!isEnabled}
      onPress={onPress}
      style={[
        styles.target,
        side === 'earlier' ? styles.targetEarlier : styles.targetLater,
        !isEnabled && styles.disabled,
      ]}
    >
      {({ pressed }) => (
        <View style={[styles.ring, pressed && isEnabled && styles.ringPressed]}>
          <Svg width={PAGER.glyph} height={PAGER.glyph} viewBox="0 0 18 18" aria-hidden={true}>
            <Path
              d={PAGER_GLYPHS[side]}
              fill="none"
              stroke={FIN_COLORS.ink}
              strokeWidth={1.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </View>
      )}
    </Pressable>
  );
}

/**
 * Under a paged chart's x labels (`.pc-native-fin-paged`, P:7900-7920): when either side can page,
 * one row of [36 | legend | 36], the ‹ pager ("Earlier periods", to page + 1) at the left edge and
 * the › pager ("Later periods", to page − 1) at the right, both centred on the legend; otherwise
 * the legend alone. The legend takes 8 above and 8 below in both forms. A chart that does not page
 * (`pageWindow` null) draws the legend alone.
 */
export function PagedChartFooter({
  pageWindow,
  onPageChange,
  legend,
}: {
  pageWindow: PageWindow | null;
  onPageChange?: (pageFromNewest: number) => void;
  legend: readonly ChartLegendItem[];
}): React.JSX.Element {
  const legendBlock = (
    <View style={styles.legend}>
      <ChartLegend items={legend} />
    </View>
  );
  if (pageWindow === null || (!pageWindow.hasEarlier && !pageWindow.hasLater)) return legendBlock;
  const { page, hasEarlier, hasLater } = pageWindow;
  return (
    <View style={styles.row}>
      <View style={styles.column}>
        <ChartPagerButton
          side="earlier"
          isEnabled={hasEarlier}
          onPress={() => onPageChange?.(page + 1)}
        />
      </View>
      <View style={styles.legendCell}>{legendBlock}</View>
      <View style={[styles.column, styles.columnLater]}>
        <ChartPagerButton
          side="later"
          isEnabled={hasLater}
          onPress={() => onPageChange?.(page - 1)}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  legend: { paddingTop: finLayout.chartLegendTop, paddingBottom: finLayout.pagedBlockBottom },
  row: { flexDirection: 'row', alignItems: 'center' },
  legendCell: { flex: 1, minWidth: 0 },
  column: { width: PAGER.column, alignItems: 'flex-start' },
  columnLater: { alignItems: 'flex-end' },
  target: {
    width: PAGER.target,
    height: PAGER.target,
    marginVertical: -PAGER.overhang,
    alignItems: 'center',
    justifyContent: 'center',
  },
  targetEarlier: { marginLeft: -PAGER.overhang },
  targetLater: { marginRight: -PAGER.overhang },
  ring: {
    width: PAGER.ring,
    height: PAGER.ring,
    borderRadius: PAGER.ring / 2,
    borderWidth: 1,
    borderColor: FIN_COLORS.ruleStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringPressed: { backgroundColor: FIN_COLORS.fillHover },
  disabled: { opacity: PAGER.disabledOpacity },
});

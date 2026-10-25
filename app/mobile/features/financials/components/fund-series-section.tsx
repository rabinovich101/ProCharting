import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { FundDocumentState } from '../../../../procharts/features/financials/lib/fund/fund-document.ts';
import type {
  FundSeriesKind,
  FundSeriesPoint,
  FundSeriesRange,
} from '../../../../procharts/features/financials/lib/fund/fund-series-chart.ts';
import type { TradingViewFundSeriesDocument } from '../../../../../packages/scanner-core/src/financials/document.ts';
import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import {
  DEFAULT_FUND_SERIES_RANGE,
  isFundRangeAvailable,
  toFundSeriesPoints,
} from '../lib/financials-view-models';
import { FundSeriesChart } from './charts/fund-series-chart';
import { FinSection } from './fin-section';
import { UnavailableLine } from './financials-state';
import { FUND_DATA_UNAVAILABLE, FundSectionSpinner } from './fund-profile-states';

/**
 * The range buttons (`.pc-native-fin-fund-range`), 18 under the chart and 12 apart: 44 tall with
 * the fill on the 40 between a 2px transparent border above and below (`background-clip:
 * padding-box`), radius 8, padding 0 17, 16/24. The chosen one is on the fill; pressed takes the
 * fill, or the hover fill when chosen. A range the series has no history for is disabled at 45%
 * once the series is ready; while it loads every range is live, and the one chosen applies when
 * the series arrives.
 */
function FundRangeRow({
  ranges,
  range,
  points,
  isReady,
  onRangeChange,
}: {
  ranges: readonly FundSeriesRange[];
  range: FundSeriesRange;
  points: readonly FundSeriesPoint[];
  isReady: boolean;
  onRangeChange: (range: FundSeriesRange) => void;
}): React.JSX.Element {
  return (
    <View style={styles.row} role="group" accessibilityLabel="Range">
      {ranges.map((option) => {
        const isSelected = option === range;
        const isDisabled = isReady && !isFundRangeAvailable(points, option);
        return (
          <Pressable
            key={option}
            accessibilityRole="button"
            accessibilityState={{ selected: isSelected, disabled: isDisabled }}
            aria-pressed={isSelected}
            disabled={isDisabled}
            onPress={() => onRangeChange(option)}
            style={[styles.button, isDisabled && styles.disabled]}
          >
            {({ pressed }) => (
              <View
                style={[
                  styles.fill,
                  isSelected && pressed
                    ? styles.fillHover
                    : (isSelected || pressed) && styles.fillRest,
                ]}
              >
                <Text style={styles.label}>{option}</Text>
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * One series section of the fund Profile (gallery `profile`, `profile-vxx`): the title over the
 * chart and its range buttons, opening on 1M. Loading is the 28px spinner under the title with the
 * range buttons live; an unavailable document, or a series TradingView does not hold, is the
 * website's line with no range buttons.
 */
export function FundSeriesSection({
  kind,
  title,
  ranges,
  series,
  testID,
}: {
  kind: FundSeriesKind;
  title: string;
  ranges: readonly FundSeriesRange[];
  series: FundDocumentState<TradingViewFundSeriesDocument>;
  testID?: string;
}): React.JSX.Element {
  const [range, setRange] = useState<FundSeriesRange>(DEFAULT_FUND_SERIES_RANGE);
  const points = useMemo(
    (): FundSeriesPoint[] =>
      series.status === 'ready'
        ? toFundSeriesPoints(kind === 'aum' ? series.document.aum : series.document.flows)
        : [],
    [series, kind],
  );
  if (series.status === 'unavailable' || (series.status === 'ready' && points.length === 0)) {
    return (
      <FinSection testID={testID} title={title} variant="fund">
        <UnavailableLine text={FUND_DATA_UNAVAILABLE} />
      </FinSection>
    );
  }
  return (
    <FinSection testID={testID} title={title} variant="fund">
      {series.status === 'loading' ? (
        <FundSectionSpinner label={title} />
      ) : (
        // Keyed on the range: a range switch remounts the chart, which drops its selection.
        <FundSeriesChart
          key={range}
          testID={testID ? `${testID}-chart` : undefined}
          kind={kind}
          title={title}
          points={points}
          range={range}
        />
      )}
      <FundRangeRow
        ranges={ranges}
        range={range}
        points={points}
        isReady={series.status === 'ready'}
        onRangeChange={setRange}
      />
    </FinSection>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: finLayout.rangeGap,
    marginTop: finLayout.rangeRowTop,
  },
  button: { height: layout.touch, paddingVertical: finLayout.rangeButtonBorder },
  fill: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: finLayout.rangeButtonPaddingX,
    borderRadius: finLayout.rangeButtonRadius,
  },
  fillRest: { backgroundColor: FIN_COLORS.fill },
  fillHover: { backgroundColor: FIN_COLORS.fillHover },
  disabled: { opacity: layout.disabledOpacity },
  label: { color: FIN_COLORS.ink, ...finType.rangeButton },
});

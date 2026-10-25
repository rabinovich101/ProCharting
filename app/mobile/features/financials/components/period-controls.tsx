import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { FinancialsPeriodMode } from '../../../../procharts/features/financials/types.ts';
import { layout } from '../../../theme/tokens';
import { FIN_COLORS, FIN_SEGMENT_SHADOW } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';

const PERIOD_OPTIONS: ReadonlyArray<{ value: FinancialsPeriodMode; label: string }> = [
  { value: 'annual', label: 'Annual' },
  { value: 'quarterly', label: 'Quarterly' },
];

interface PeriodControlProps {
  value: FinancialsPeriodMode;
  /** The modes with data; a missing one is disabled. */
  availablePeriods: readonly FinancialsPeriodMode[];
  onPeriodChange: (period: FinancialsPeriodMode) => void;
  testID?: string;
}

/**
 * The card's quiet Annual | Quarterly: 28px buttons, radius 6, the chosen one on the fill at 600.
 * Each takes 8 above and below of touch area, a 44px height.
 */
export function CardToggle({
  value,
  availablePeriods,
  onPeriodChange,
  testID,
}: PeriodControlProps): React.JSX.Element {
  return (
    <View testID={testID} style={styles.toggle} accessibilityRole="radiogroup" accessibilityLabel="Period">
      {PERIOD_OPTIONS.map((option) => {
        const isSelected = option.value === value;
        const isDisabled = !availablePeriods.includes(option.value);
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: isSelected, disabled: isDisabled }}
            aria-checked={isSelected}
            disabled={isDisabled}
            hitSlop={{ top: finLayout.toggleHitSlop, bottom: finLayout.toggleHitSlop }}
            onPress={() => onPeriodChange(option.value)}
            style={({ pressed }) => [
              styles.toggleButton,
              isSelected ? styles.toggleSelected : pressed ? styles.togglePressed : null,
              isDisabled && styles.disabled,
            ]}
          >
            <Text style={[styles.toggleLabel, isSelected && styles.toggleLabelSelected]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * The table-level Annual | Quarterly: a 185 × 34 track on the fill with a raised 88 × 28 thumb.
 * Each button takes 8 above and below of touch area.
 */
export function PeriodSegment({
  value,
  availablePeriods,
  onPeriodChange,
  testID,
}: PeriodControlProps): React.JSX.Element {
  return (
    <View testID={testID} style={styles.segment} accessibilityRole="radiogroup" accessibilityLabel="Period">
      {PERIOD_OPTIONS.map((option) => {
        const isSelected = option.value === value;
        const isDisabled = !availablePeriods.includes(option.value);
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: isSelected, disabled: isDisabled }}
            aria-checked={isSelected}
            disabled={isDisabled}
            hitSlop={{ top: finLayout.segmentHitSlop, bottom: finLayout.segmentHitSlop }}
            onPress={() => onPeriodChange(option.value)}
            style={[styles.segmentButton, isSelected && styles.segmentSelected, isDisabled && styles.disabled]}
          >
            {({ pressed }) => (
              <Text
                style={[
                  styles.segmentLabel,
                  (isSelected || pressed) && styles.segmentLabelSelected,
                ]}
              >
                {option.label}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  toggle: { flexDirection: 'row', gap: finLayout.toggleGap },
  toggleButton: {
    height: finLayout.toggleHeight,
    borderRadius: finLayout.toggleRadius,
    paddingHorizontal: finLayout.togglePaddingX,
    justifyContent: 'center',
  },
  togglePressed: { backgroundColor: FIN_COLORS.fillHover },
  toggleSelected: { backgroundColor: FIN_COLORS.fill },
  toggleLabel: { color: FIN_COLORS.ink, ...finType.control },
  toggleLabelSelected: { fontWeight: '600' },
  segment: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    gap: finLayout.segmentPadding,
    padding: finLayout.segmentPadding,
    borderRadius: finLayout.segmentRadius,
    backgroundColor: FIN_COLORS.fill,
  },
  segmentButton: {
    width: finLayout.segmentButtonWidth,
    height: finLayout.segmentButtonHeight,
    borderRadius: finLayout.segmentButtonRadius,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentSelected: {
    backgroundColor: FIN_COLORS.segmentThumb,
    shadowColor: FIN_SEGMENT_SHADOW.color,
    shadowOpacity: 1,
    shadowRadius: FIN_SEGMENT_SHADOW.radius,
    shadowOffset: { width: 0, height: 0 },
    elevation: 2,
  },
  segmentLabel: { color: FIN_COLORS.inkSoft, fontWeight: '500', ...finType.control },
  segmentLabelSelected: { color: FIN_COLORS.ink },
  disabled: { opacity: layout.disabledOpacity },
});

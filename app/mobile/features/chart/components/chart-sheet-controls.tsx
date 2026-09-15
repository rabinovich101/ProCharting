import { Pressable, StyleSheet, Text } from 'react-native';
import { Icon } from '../../../components/icon';
import type { IconName } from '../../../components/ui-types';
import { colors, layout, typography } from '../../../theme/tokens';

/** A 44px chip on the selected fill; chosen, it takes the icon fill with background ink. */
export function SheetChip({
  label,
  checked,
  onPress,
}: {
  label: string;
  checked: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked }}
      aria-checked={checked}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, pressed && styles.chipPressed, checked && styles.chipChecked]}
    >
      <Text style={[styles.chipLabel, checked && styles.checkedLabel]} maxFontSizeMultiplier={1.2}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A tile in the tools grid: glyph over label, three to a row. */
export function SheetTile({
  icon,
  label,
  checked,
  onPress,
  testID,
}: {
  icon: IconName;
  label: string;
  checked?: boolean;
  onPress: () => void;
  testID?: string;
}): React.JSX.Element {
  const radio = checked !== undefined;
  return (
    <Pressable
      testID={testID}
      accessibilityRole={radio ? 'radio' : 'button'}
      accessibilityLabel={label}
      accessibilityState={radio ? { checked } : undefined}
      aria-checked={radio ? checked : undefined}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, pressed && styles.chipPressed, checked && styles.chipChecked]}
    >
      <Icon name={icon} color={checked ? colors.background : colors.icon} />
      <Text style={[styles.tileLabel, checked && styles.checkedLabel]} maxFontSizeMultiplier={1.2}>
        {label}
      </Text>
    </Pressable>
  );
}

export function SheetCaption({ children }: { children: string }): React.JSX.Element {
  return (
    <Text style={styles.caption} accessibilityRole="header">
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: layout.touch,
    minWidth: layout.touch,
    paddingHorizontal: 14,
    borderRadius: layout.chipRadius,
    backgroundColor: colors.selected,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipPressed: { backgroundColor: colors.divider },
  chipChecked: { backgroundColor: colors.icon },
  chipLabel: { color: colors.foreground, fontSize: typography.detail, fontWeight: '600' },
  checkedLabel: { color: colors.background },
  tile: {
    flex: 1,
    minHeight: 84,
    padding: 8,
    gap: 8,
    borderRadius: layout.chipRadius,
    backgroundColor: colors.selected,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileLabel: {
    color: colors.foreground,
    fontSize: typography.caption,
    fontWeight: '500',
    textAlign: 'center',
  },
  caption: {
    color: colors.muted,
    fontSize: typography.caption,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    marginTop: 16,
    marginBottom: 8,
  },
});

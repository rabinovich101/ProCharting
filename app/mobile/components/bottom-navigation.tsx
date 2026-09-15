import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, layout, typography } from '../theme/tokens';
import { Icon } from './icon';
import type { BottomNavigationProps, IconName } from './ui-types';

const destinations: { label: string; icon: IconName }[] = [
  { label: 'Watchlist', icon: 'watchlist' },
  { label: 'Chart', icon: 'chart' },
  { label: 'Explore', icon: 'explore' },
  { label: 'Community', icon: 'community' },
  { label: 'Menu', icon: 'menu' },
];

export function BottomNavigation({
  selected,
  chartEnabled,
  onWatchlistPress,
  onChartPress,
  onMenuPress,
}: BottomNavigationProps): React.JSX.Element {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 8) }]}
      accessibilityRole="tablist"
    >
      {destinations.map(({ label, icon }) => {
        const available =
          label === 'Watchlist' || label === 'Menu' || (label === 'Chart' && chartEnabled);
        const isSelected = label === selected;
        const press =
          label === 'Menu' ? onMenuPress : label === 'Chart' ? onChartPress : onWatchlistPress;
        return (
          <Pressable
            key={label}
            accessibilityRole="tab"
            disabled={!available}
            accessibilityLabel={available ? label : `${label}, coming later`}
            accessibilityState={{ selected: isSelected, disabled: !available }}
            aria-selected={isSelected}
            aria-disabled={!available}
            onPress={press}
            style={[styles.tab, !available && styles.disabled]}
          >
            <Icon name={icon} />
            <Text style={[styles.label, isSelected && styles.selected]} maxFontSizeMultiplier={1.2}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.divider,
    backgroundColor: colors.background,
  },
  tab: {
    flex: 1,
    minHeight: layout.bottomBar,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  label: { fontSize: typography.caption, color: colors.icon },
  selected: { fontWeight: '600' },
  disabled: { opacity: layout.disabledOpacity },
});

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
  onWatchlistPress,
  onMenuPress,
}: BottomNavigationProps): React.JSX.Element {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 8) }]}
      accessibilityRole="tablist"
    >
      {destinations.map(({ label, icon }, index) => (
        <Pressable
          key={label}
          accessibilityRole="tab"
          disabled={index !== 0 && label !== 'Menu'}
          accessibilityLabel={index === 0 || label === 'Menu' ? label : `${label}, coming later`}
          accessibilityState={{ selected: index === 0, disabled: index !== 0 && label !== 'Menu' }}
          aria-selected={index === 0}
          aria-disabled={index !== 0 && label !== 'Menu'}
          onPress={label === 'Menu' ? onMenuPress : onWatchlistPress}
          style={[styles.tab, index !== 0 && label !== 'Menu' && styles.disabled]}
        >
          <Icon name={icon} />
          <Text style={[styles.label, index === 0 && styles.selected]} maxFontSizeMultiplier={1.2}>
            {label}
          </Text>
        </Pressable>
      ))}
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

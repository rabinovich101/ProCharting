import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Icon } from '../../../components/icon';
import { colors, layout, typography } from '../../../theme/tokens';
import type { WatchlistHeaderProps } from '../types/component-props';

export function WatchlistHeader({
  searching,
  query,
  onQueryChange,
  onSearchToggle,
  onOptionsOpen,
}: WatchlistHeaderProps): React.JSX.Element {
  return (
    <View>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Watchlist options"
          onPress={onOptionsOpen}
          style={styles.iconButton}
        >
          <Icon name="more" size={22} />
        </Pressable>
        <View style={styles.brand} accessibilityLabel="ProCharting, demo watchlist">
          <Icon name="brand" size={22} />
          <Text style={styles.brandName}>ProCharting</Text>
          <Text style={styles.demo}>DEMO</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={searching ? 'Cancel search' : 'Search watchlist'}
          onPress={onSearchToggle}
          style={styles.iconButton}
        >
          <Icon name={searching ? 'close' : 'search'} />
        </Pressable>
      </View>
      {searching ? (
        <View style={styles.searchBox}>
          <Icon name="search" size={18} color={colors.muted} />
          <TextInput
            autoFocus
            accessibilityLabel="Search symbol or name"
            placeholder="Search symbol or name"
            placeholderTextColor={colors.muted}
            value={query}
            onChangeText={onQueryChange}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            style={styles.input}
          />
          {query.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => onQueryChange('')}
              style={styles.clear}
            >
              <Icon name="close" size={18} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    height: layout.topbar,
    paddingHorizontal: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  iconButton: {
    width: layout.touch,
    height: layout.touch,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  brandName: { color: colors.icon, fontWeight: '600', fontSize: 16, letterSpacing: -0.4 },
  demo: { color: colors.muted, fontSize: 9, fontWeight: '600', marginLeft: 2 },
  searchBox: {
    marginHorizontal: layout.inset,
    marginVertical: 6,
    minHeight: layout.touch,
    borderRadius: 10,
    backgroundColor: colors.selected,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
  },
  input: {
    flex: 1,
    minWidth: 0,
    padding: 10,
    color: colors.foreground,
    fontSize: typography.detail,
  },
  clear: {
    width: layout.touch,
    height: layout.touch,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

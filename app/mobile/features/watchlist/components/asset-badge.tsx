import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { colors, layout } from '../../../theme/tokens';
import type { AssetBadgeProps } from '../types/component-props';

function MicrosoftMark(): React.JSX.Element {
  return (
    <Svg width={23} height={23} viewBox="0 0 23 23" aria-hidden={true}>
      <Rect width={10} height={10} fill={colors.badge.orange} />
      <Rect x={12} width={10} height={10} fill={colors.badge.green} />
      <Rect y={12} width={10} height={10} fill={colors.badge.cyan} />
      <Rect x={12} y={12} width={10} height={10} fill={colors.badge.orange} />
    </Svg>
  );
}

function AppleMark(): React.JSX.Element {
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" aria-hidden={true}>
      <Path
        fill={colors.badgeInk}
        d="M16.3 2c.2 1.9-1.3 3.9-3.2 4.1-.2-1.8 1.2-3.7 3.2-4.1ZM19.9 16.8c-.6 1.5-1 2.1-1.8 3.3-1.1 1.5-2.6 3.4-4.4 2-1.6-1.2-2.4-1.2-4 0-1.8 1.4-3.3-.5-4.4-2-3-4.3-3.2-9.4-1.3-11.5 1.4-1.5 3.4-1.7 5.3-1.1 1.4.5 2.1.5 3.6-.1 2.4-.9 4.7-.1 5.9 1.5-3.5 2-2.9 6.7 1.1 7.9Z"
      />
    </Svg>
  );
}

export function AssetBadge({ asset }: AssetBadgeProps): React.JSX.Element {
  const symbol = asset.displaySymbol ?? asset.symbol;
  return (
    <View
      style={[styles.badge, { backgroundColor: colors.badge[asset.badgeColor] }]}
      aria-hidden={true}
    >
      {asset.category === 'stock' && symbol === 'MSFT' ? (
        <MicrosoftMark />
      ) : asset.category === 'stock' && symbol === 'AAPL' ? (
        <AppleMark />
      ) : (
        <Text
          maxFontSizeMultiplier={1}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.8}
          style={[
            styles.text,
            {
              color: asset.badgeTextColor === 'dark' ? colors.foreground : colors.badgeInk,
              fontSize:
                asset.badge.length > 4
                  ? 8
                  : asset.badge.length > 3
                    ? 10
                    : asset.badge.length > 1
                      ? 14
                      : 25,
            },
          ]}
        >
          {asset.badge}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    width: layout.badge,
    height: layout.badge,
    borderRadius: layout.badge / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { fontWeight: '600' },
});

import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { FIN_COLORS } from '../lib/financials-colors';
import { finType } from '../lib/financials-layout';

const COLLAPSED_LINES = 3;
const FADE_WIDTH = 24;

/**
 * About: the text clamped to three lines with Show more over the end of the third on a fade;
 * expanded, the whole text and Show less under it. The control goes when the text fits. `fund` is
 * the fund Profile's description at 18/28, without the "About" title. The parent keys it by symbol,
 * so a new company opens collapsed.
 */
export function CompanyAbout({
  text,
  variant = 'company',
}: {
  text: string;
  variant?: 'company' | 'fund';
}): React.JSX.Element {
  const [isExpanded, setIsExpanded] = useState(false);
  // Nearly every description overflows: the control shows until a layout says the text fits.
  const [isOverflowing, setIsOverflowing] = useState(true);
  const isFund = variant === 'fund';
  const type = isFund ? finType.fundAbout : finType.about;

  // The unclamped copy's height against three lines: `onTextLayout` does not exist on the web.
  const handleMeasureLayout = (event: LayoutChangeEvent): void => {
    setIsOverflowing(event.nativeEvent.layout.height > COLLAPSED_LINES * type.lineHeight + 1);
  };

  const control = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: isExpanded }}
      aria-expanded={isExpanded}
      onPress={() => setIsExpanded((expanded) => !expanded)}
      hitSlop={10}
    >
      <Text style={[styles.more, type]}>{isExpanded ? 'Show less' : 'Show more'}</Text>
    </Pressable>
  );

  return (
    <View testID="financials-about" style={[styles.about, isFund && styles.fundAbout]}>
      {isFund ? null : (
        <Text style={styles.title} accessibilityRole="header">
          About
        </Text>
      )}
      <View>
        {/* An unclamped copy, hidden, gives the whole text's height; the clamped one stops at three lines. */}
        <Text
          style={[styles.text, type, styles.measure]}
          onLayout={handleMeasureLayout}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          aria-hidden
        >
          {text}
        </Text>
        <Text style={[styles.text, type]} numberOfLines={isExpanded ? undefined : COLLAPSED_LINES}>
          {text}
        </Text>
        {isOverflowing && !isExpanded ? (
          <View style={styles.moreOverlay} pointerEvents="box-none">
            <Svg width={FADE_WIDTH} height={type.lineHeight} aria-hidden={true}>
              <Defs>
                <LinearGradient id="about-fade" x1="0" x2="1" y1="0" y2="0">
                  <Stop offset="0" stopColor={FIN_COLORS.bg} stopOpacity={0} />
                  <Stop offset="1" stopColor={FIN_COLORS.bg} stopOpacity={1} />
                </LinearGradient>
              </Defs>
              <Rect width={FADE_WIDTH} height={type.lineHeight} fill="url(#about-fade)" />
            </Svg>
            <View style={styles.moreBackground}>{control}</View>
          </View>
        ) : null}
      </View>
      {isOverflowing && isExpanded ? <View style={styles.lessRow}>{control}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  about: { marginTop: 8 },
  fundAbout: { marginTop: 24 },
  title: { color: FIN_COLORS.ink, fontWeight: '600', ...finType.about },
  text: { color: FIN_COLORS.ink },
  measure: { position: 'absolute', left: 0, right: 0, top: 0, opacity: 0 },
  moreOverlay: { position: 'absolute', right: 0, bottom: 0, flexDirection: 'row' },
  moreBackground: { backgroundColor: FIN_COLORS.bg, paddingLeft: 8 },
  more: { color: FIN_COLORS.link, fontWeight: '600' },
  lessRow: { marginTop: 8, alignSelf: 'flex-start' },
});

import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import { FinancialsGlyph } from './financials-glyph';

export interface KeyFactItem {
  key: string;
  label: string;
  /** The value text, or a node (a link, a spinner, an unavailable line). */
  value: ReactNode;
  unit?: string | null;
  /** Opens the tab the label names (a chevron after it). */
  onLabelPress?: () => void;
  /** A word value (CEO), set in the text figures rather than tabular ones. */
  isText?: boolean;
  /** `down`: the value (and its unit) in the negative ink, a Next report date days away. */
  tone?: 'down' | null;
  /** Drawn before a text value: "≈ " before a projected date. */
  prefix?: string;
  /** A node 4 after the value, its foot 3 under the baseline: the report session glyph. */
  trailing?: ReactNode;
  /** What a screen reader hears for a text value ("approximately Nov 5, 2026"). */
  valueAccessibilityLabel?: string;
}

/**
 * Key facts: one column on a 62px pitch, the 14/600 label over the 18/400 value and its 11px
 * unit. `fund` is TradingView's ETF pairs: 16/400 over 16/600, 20 under each. A text value may
 * carry a prefix, a tone and a trailing glyph (Earnings' Next report date).
 */
export function KeyFactList({
  items,
  variant = 'stock',
  testID,
}: {
  items: readonly KeyFactItem[];
  variant?: 'stock' | 'fund';
  testID?: string;
}): React.JSX.Element {
  const isFund = variant === 'fund';
  return (
    <View testID={testID}>
      {items.map((item, index) => {
        const label = (
          <Text style={[styles.label, isFund && styles.fundLabel]}>{item.label}</Text>
        );
        return (
          <View
            key={item.key}
            style={{
              paddingBottom:
                isFund && index === items.length - 1
                  ? 0
                  : isFund
                    ? finLayout.fundFactBottom
                    : finLayout.factBottom,
            }}
          >
            {item.onLabelPress ? (
              <Pressable
                accessibilityRole="link"
                onPress={item.onLabelPress}
                hitSlop={{ top: 13, bottom: 13 }}
                style={styles.labelLink}
              >
                {label}
                <FinancialsGlyph name="chev" size={18} />
              </Pressable>
            ) : (
              label
            )}
            <View style={[styles.valueRow, isFund && styles.fundValueRow]}>
              {typeof item.value === 'string' ? (
                <Text
                  style={[
                    styles.value,
                    isFund && styles.fundValue,
                    !item.isText && styles.tabular,
                    item.tone === 'down' && styles.down,
                  ]}
                  accessibilityLabel={item.valueAccessibilityLabel}
                >
                  {item.prefix}
                  {item.value}
                </Text>
              ) : (
                item.value
              )}
              {item.trailing ? <View style={styles.trailing}>{item.trailing}</View> : null}
              {item.unit ? (
                <Text style={[styles.unit, item.tone === 'down' && styles.down]}>
                  {item.unit.toUpperCase()}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { color: FIN_COLORS.ink, fontWeight: '600', ...finType.factLabel },
  fundLabel: { fontWeight: '400', ...finType.fundFact },
  labelLink: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 2 },
  valueRow: { flexDirection: 'row', alignItems: 'baseline', gap: 4, minHeight: finType.factValue.lineHeight },
  fundValueRow: { gap: 3, marginTop: finLayout.fundFactValueTop, minHeight: finType.fundFact.lineHeight },
  value: { color: FIN_COLORS.ink, ...finType.factValue },
  fundValue: { fontWeight: '600', ...finType.fundFact },
  tabular: { fontVariant: ['tabular-nums'] },
  down: { color: FIN_COLORS.down },
  trailing: { top: finLayout.inlineGlyphDrop },
  unit: { color: FIN_COLORS.ink, ...finType.unit },
});

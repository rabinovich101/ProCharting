import { StyleSheet, Text, View } from 'react-native';

import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import { FinancialsGlyph } from './financials-glyph';

/**
 * The Overview Dividends section of a company that pays none (`.pc-native-fin-ov-quiet`):
 * TradingView's quiet card on `--fin-card-quiet` at the chip radius, padded 12 12 16, the web's
 * no-data drawing at 44px, "No dividends" at 14/600 8 under it and the message at 14/18 in muted
 * ink 4 under the title.
 */
export function DividendQuietCard({ message }: { message: string }): React.JSX.Element | null {
  return (
    <View testID="overview-dividends-quiet" style={styles.card}>
      <FinancialsGlyph name="no-data" size={finLayout.quietIcon} />
      <Text style={styles.title} accessibilityRole="header">
        No dividends
      </Text>
      <Text style={styles.copy}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignItems: 'flex-start',
    paddingTop: finLayout.quietCardPadding.top,
    paddingHorizontal: finLayout.quietCardPadding.x,
    paddingBottom: finLayout.quietCardPadding.bottom,
    borderRadius: layout.chipRadius,
    backgroundColor: FIN_COLORS.cardQuiet,
  },
  title: {
    marginTop: finLayout.quietTitleTop,
    color: FIN_COLORS.ink,
    fontWeight: '600',
    ...finType.quietTitle,
  },
  copy: {
    marginTop: finLayout.quietCopyTop,
    color: FIN_COLORS.inkMuted,
    ...finType.quietCopy,
  },
});

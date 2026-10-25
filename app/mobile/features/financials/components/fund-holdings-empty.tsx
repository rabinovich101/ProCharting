import { StyleSheet, Text, View } from 'react-native';

import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import { FinancialsGlyph } from './financials-glyph';

/**
 * A settled empty fact (`.pc-native-fin-state`; gallery `?view=holdings-vxx`, `?view=dividends`):
 * the web's no-data drawing at the gallery's 160px `.pc-native-fin-state-icon`, the 18/600 title 12
 * under its foot and the web's 16px muted copy, 48 above and below, then the body's 32 of room.
 */
export function EmptyFact({
  title,
  message,
  testID,
}: {
  title: string;
  message: string;
  testID?: string;
}): React.JSX.Element {
  return (
    <View testID={testID} role="status" style={styles.fact}>
      <View style={styles.illustration}>
        <FinancialsGlyph name="no-data" size={finLayout.holdingsEmptyIcon} />
      </View>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.copy}>{message}</Text>
    </View>
  );
}

/** The settled "No holdings" fact of a fund without holdings. */
export function FundHoldingsEmpty({
  title = 'No holdings',
  message,
  testID,
}: {
  title?: string;
  message: string;
  testID?: string;
}): React.JSX.Element {
  return <EmptyFact title={title} message={message} testID={testID} />;
}

const styles = StyleSheet.create({
  fact: {
    alignItems: 'center',
    gap: finLayout.stateGap,
    paddingTop: finLayout.statePadding,
    paddingBottom: finLayout.statePadding + finLayout.bodyBottom,
    paddingHorizontal: layout.inset,
  },
  illustration: { marginBottom: -finLayout.holdingsEmptyIconOverlap },
  title: { color: FIN_COLORS.ink, fontWeight: '600', textAlign: 'center', ...finType.stateTitle },
  copy: {
    maxWidth: finLayout.stateCopyWidth,
    color: FIN_COLORS.inkMuted,
    textAlign: 'center',
    ...finType.stateCopy,
  },
});

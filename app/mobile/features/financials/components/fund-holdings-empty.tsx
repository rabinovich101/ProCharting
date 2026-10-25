import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';

/**
 * The web's `no-dividends` drawing (financials-icons.tsx), a struck-out statement and coin, at the
 * gallery's 160px `.pc-native-fin-state-icon`.
 */
function NoHoldingsIllustration(): React.JSX.Element {
  const size = finLayout.holdingsEmptyIcon;
  const ink = FIN_COLORS.ink;
  return (
    <Svg width={size} height={size} viewBox="0 0 120 120" aria-hidden={true}>
      <Circle cx={70} cy={66} r={22} fill="none" stroke={ink} strokeWidth={2} />
      <Path
        d="M70 54v24M76 59c-1-2-3.2-3-6-3-3.6 0-6 1.8-6 4.5 0 6 12 3 12 9 0 2.8-2.6 4.5-6 4.5-3 0-5.4-1.2-6.4-3.4"
        fill="none"
        stroke={ink}
        strokeLinecap="round"
        strokeWidth={2}
      />
      <Path
        d="M30 38h40v8M30 38v44h18M38 48h18M38 58h12M38 68h10"
        fill="none"
        stroke={ink}
        strokeWidth={2}
      />
      <Path d="M24 96 96 24" stroke={ink} strokeLinecap="round" strokeWidth={2} />
    </Svg>
  );
}

/**
 * The settled "No holdings" fact (gallery `?view=holdings-vxx`, `.pc-native-fin-state`): the
 * drawing, the 18/600 title 12 under its foot and the web's 16px muted copy, 48 above and below,
 * then the body's 32 of room.
 */
export function FundHoldingsEmpty({
  message,
  testID,
}: {
  message: string;
  testID?: string;
}): React.JSX.Element {
  return (
    <View testID={testID} role="status" style={styles.fact}>
      <View style={styles.illustration}>
        <NoHoldingsIllustration />
      </View>
      <Text style={styles.title} accessibilityRole="header">
        No holdings
      </Text>
      <Text style={styles.copy}>{message}</Text>
    </View>
  );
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

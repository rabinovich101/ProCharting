import { StyleSheet, View } from 'react-native';

import { FinancialsSpinner } from './financials-state';

/** The website's line for a fund section whose document is unavailable, failed or past the poll window. */
export const FUND_DATA_UNAVAILABLE = 'TradingView data isn’t available for this fund right now.';

/**
 * A fund Profile section whose document is still loading: the 28px spinner where its content goes,
 * under the kept title. The website draws skeleton stats there; the native rule draws no skeleton
 * figures (DESIGN.md "Native app financials and fund Profile", States).
 */
export function FundSectionSpinner({ label }: { label: string }): React.JSX.Element {
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={`Loading ${label}`}
      style={styles.spinner}
    >
      <FinancialsSpinner />
    </View>
  );
}

const styles = StyleSheet.create({
  spinner: { alignSelf: 'flex-start' },
});

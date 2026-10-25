import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { FundDocumentState } from '../../../../procharts/features/financials/lib/fund/fund-document.ts';
import type { TradingViewFundDocument } from '../../../../../packages/scanner-core/src/financials/document.ts';
import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import {
  buildFundDividendColumns,
  buildFundPayoutRows,
  FUND_PAYOUTS_SHOWN,
} from '../lib/financials-view-models';
import { FundDividendsChart } from './charts/fund-dividends-chart';
import { FinSection } from './fin-section';
import { UnavailableLine } from './financials-state';
import { FUND_DATA_UNAVAILABLE } from './fund-profile-states';
import { PayoutHistory } from './payout-history';

const TITLE = 'Dividends';

/**
 * Dividends: the amount per distribution chart over its legend (the newest seven distributions),
 * the payout history's title 23 under the legend, then the history, seven rows and "Show more" for
 * every distribution (`.pc-native-fin-fund-more-btn`: 44 tall, 18 under the table, a strong rule,
 * pressed in the fill). A fund that pays none, or a fund document still loading, shows no section,
 * as on the website; an unavailable one keeps the title over the website's line.
 */
export function FundDividendsSection({
  fund,
  currency = null,
}: {
  fund: FundDocumentState<TradingViewFundDocument>;
  /** The scan document's currency, the unit of every payout in the chart's tooltip. */
  currency?: string | null;
}): React.JSX.Element | null {
  const [isExpanded, setIsExpanded] = useState(false);
  if (fund.status === 'loading') return null;
  if (fund.status === 'unavailable') {
    return (
      <FinSection testID="fund-dividends" title={TITLE} variant="fund">
        <UnavailableLine text={FUND_DATA_UNAVAILABLE} />
      </FinSection>
    );
  }
  const { payouts } = fund.document;
  if (payouts.status !== 'ok' || payouts.rows.length === 0) return null;
  const rows = buildFundPayoutRows(payouts.rows);
  const isCut = rows.length > FUND_PAYOUTS_SHOWN && !isExpanded;
  return (
    <FinSection testID="fund-dividends" title={TITLE} variant="fund">
      <FundDividendsChart
        testID="fund-dividends-chart"
        columns={buildFundDividendColumns(payouts.rows)}
        currency={currency}
      />
      <View style={styles.history}>
        <PayoutHistory
          testID="fund-payout-history"
          payouts={{
            status: 'ready',
            source: 'tradingview',
            note: null,
            rows: isCut ? rows.slice(0, FUND_PAYOUTS_SHOWN) : rows,
          }}
        />
      </View>
      {isCut ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setIsExpanded(true)}
          style={({ pressed }) => [styles.more, pressed && styles.morePressed]}
        >
          <Text style={styles.moreText}>Show more</Text>
        </Pressable>
      ) : null}
    </FinSection>
  );
}

const styles = StyleSheet.create({
  history: { marginTop: finLayout.fundPayoutTitleTop },
  more: {
    height: layout.touch,
    marginTop: finLayout.moreButtonTop,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: FIN_COLORS.ruleStrong,
    borderRadius: finLayout.moreButtonRadius,
    backgroundColor: FIN_COLORS.bg,
  },
  morePressed: { backgroundColor: FIN_COLORS.fill },
  moreText: { color: FIN_COLORS.ink, fontWeight: '500', ...finType.fundFact },
});

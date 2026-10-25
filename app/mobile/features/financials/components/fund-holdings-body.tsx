import { useMemo } from 'react';
import { View } from 'react-native';

import type { FinancialsReady } from '../../../../procharts/types/financials.ts';
import {
  describeFundHoldingsAsOf,
  isExchangeTradedNote,
  readFundDocumentState,
} from '../lib/financials-view-models';
import { FinBody, FinSection } from './fin-section';
import { FinancialsState, UnavailableLine } from './financials-state';
import { FundHoldingsEmpty } from './fund-holdings-empty';
import { FundHoldingsTable } from './fund-holdings-table';
import { FUND_DATA_UNAVAILABLE } from './fund-profile-states';

type FundDocumentState = ReturnType<typeof readFundDocumentState>;

/** A fund document that is unavailable, failed or past the poll window (the web's copy). */

/**
 * The fund Holdings tab (gallery `?view=holdings`, `?view=holdings-vxx`), the web's
 * FundHoldingsTab: "Fund composition" over its as-of date, then the holdings table. Loading keeps
 * the title over a spinner; an unavailable fund document is one muted line; an ETN, or an ETF
 * answered without holdings, is the settled "No holdings" fact.
 */
export function FundHoldingsBody({
  response,
  isPolling,
  displaySymbol,
}: {
  response: FinancialsReady;
  isPolling: boolean;
  displaySymbol: string;
}): React.JSX.Element {
  const fund = useMemo(() => readFundDocumentState(response, isPolling), [response, isPolling]);
  return <View testID="fund-holdings">{renderHoldings(fund, displaySymbol)}</View>;
}

const renderHoldings = (fund: FundDocumentState, displaySymbol: string): React.JSX.Element => {
  if (fund.status === 'loading') {
    return (
      <FinBody>
        <FinSection variant="fund" title="Fund composition">
          <FinancialsState testID="fund-holdings-loading" spinner copy="Loading financials" />
        </FinSection>
      </FinBody>
    );
  }
  if (fund.status === 'unavailable') {
    return (
      <FinBody>
        <FinSection>
          <UnavailableLine testID="fund-holdings-unavailable" text={FUND_DATA_UNAVAILABLE} />
        </FinSection>
      </FinBody>
    );
  }
  const { document } = fund;
  if (isExchangeTradedNote(document)) {
    return (
      <FundHoldingsEmpty
        testID="fund-holdings-empty"
        message={`${displaySymbol} is an exchange-traded note: a debt of its issuer that holds no securities.`}
      />
    );
  }
  if (document.holdings.status !== 'ok' || document.holdings.rows.length === 0) {
    return (
      <FundHoldingsEmpty
        testID="fund-holdings-empty"
        message={`${displaySymbol}’s holdings aren’t in its TradingView data.`}
      />
    );
  }
  const asOf = describeFundHoldingsAsOf(document.holdings);
  return (
    <FinBody>
      <FinSection variant="fund" title="Fund composition" sub={asOf ?? undefined}>
        <FundHoldingsTable key={document.ticker} holdings={document.holdings} />
      </FinSection>
    </FinBody>
  );
};

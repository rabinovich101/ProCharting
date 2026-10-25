import { StyleSheet, Text, View } from 'react-native';

import type {
  FinancialsDocumentState,
  FinancialsTabBodyProps,
  FinancialsTabId,
} from '../../../../procharts/features/financials/types.ts';
import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import { isFundScanMissing } from '../lib/financials-view-models';
import { FINANCIALS_PILLS } from '../lib/symbol-page-tabs';
import { DividendsBody } from './dividends-body';
import { EarningsBody } from './earnings-body';
import { FinBody, FinSection } from './fin-section';
import { FinancialsPills } from './financials-pills';
import { FinancialsState, UnavailableLine } from './financials-state';
import { FundHoldingsBody } from './fund-holdings-body';
import { FundProfileBody } from './fund-profile-body';
import { OverviewBody } from './overview-body';
import { SegmentsBody } from './segments-body';
import { StatementsBody } from './statements-body';
import { StatisticsBody } from './statistics-body';

interface StateHandlers {
  displaySymbol: string;
  onRetry: () => void;
  onSignIn: () => void;
}

/**
 * The Financials, Profile and Holdings tabs under the symbol page's tab row. Financials leads with
 * "Fundamentals and stats" and the six pills; every tab maps the document's state as the website's
 * view does: a spinner while loading or preparing (Retry once still preparing), the settled
 * "No financials" fact, Sign in, and the failed card's Retry.
 */
export function FinancialsPage({
  tab,
  state,
  displaySymbol,
  isDepositaryReceipt,
  pill,
  onPillSelect,
  onLinkSelect,
  onHoldingsOpen,
  onRetry,
  onSignIn,
}: {
  tab: 'financials' | 'profile' | 'holdings';
  state: FinancialsDocumentState;
  displaySymbol: string;
  isDepositaryReceipt: boolean;
  pill: FinancialsTabId;
  onPillSelect: (pill: FinancialsTabId) => void;
  /** A pill opened from the content (a key fact's label): the page starts at its top. */
  onLinkSelect: (pill: FinancialsTabId) => void;
  onHoldingsOpen: () => void;
  onRetry: () => void;
  onSignIn: () => void;
}): React.JSX.Element {
  const handlers: StateHandlers = { displaySymbol, onRetry, onSignIn };
  if (tab !== 'financials') {
    return (
      <View testID={`financials-page-${tab}`}>
        {renderFundBody(tab, state, handlers, onHoldingsOpen)}
      </View>
    );
  }
  const definition = FINANCIALS_PILLS.find((item) => item.id === pill) ?? FINANCIALS_PILLS[0];
  return (
    <View testID="financials-page-financials">
      <Text style={styles.title} accessibilityRole="header">
        Fundamentals and stats
      </Text>
      <FinancialsPills
        items={FINANCIALS_PILLS}
        selected={definition?.id ?? 'overview'}
        onPillSelect={onPillSelect}
        accessibilityLabel="Financials sections"
        testIDPrefix="financials-pill"
      />
      {definition === undefined
        ? null
        : renderFinancialsBody(definition.id, definition.label, definition.built, state, {
            ...handlers,
            isDepositaryReceipt,
            onLinkSelect,
          })}
    </View>
  );
}

/** The states every tab shares; `null` for a ready answer, which the tab draws. */
const renderSharedState = (
  state: FinancialsDocumentState,
  { displaySymbol, onRetry, onSignIn }: StateHandlers,
): React.JSX.Element | null => {
  switch (state.status) {
    case 'loading':
      return <FinancialsState testID="financials-loading" spinner copy="Loading financials" />;
    case 'preparing':
      return <PreparingState displaySymbol={displaySymbol} stillPreparing={state.stillPreparing} onRetry={onRetry} />;
    case 'unavailable':
      return (
        <FinancialsState
          testID="financials-unavailable"
          title="No financials for this symbol"
          copy="Financial statements exist for listed companies. Search for a stock or an ETF to see its financials or fund profile."
        />
      );
    case 'signed-out':
      return (
        <FinancialsState
          testID="financials-signed-out"
          copy="Sign in to see financial data."
          actions={[{ label: 'Sign in', onPress: onSignIn, primary: true }]}
        />
      );
    case 'failed':
      return (
        <FinancialsState
          testID="financials-failed"
          title="Financials unavailable"
          copy={`Couldn't load financial data for ${displaySymbol}. The data service didn't answer.`}
          actions={[{ label: 'Retry', onPress: onRetry, primary: true }]}
        />
      );
    case 'ready':
      return null;
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
};

function PreparingState({
  displaySymbol,
  stillPreparing,
  onRetry,
}: {
  displaySymbol: string;
  stillPreparing: boolean;
  onRetry: () => void;
}): React.JSX.Element {
  return (
    <FinancialsState
      testID="financials-preparing"
      spinner
      copy={
        stillPreparing
          ? `Still preparing ${displaySymbol}. Statements arrive first; you can keep this open or come back later.`
          : `Preparing financial data for ${displaySymbol}. The first open of a symbol takes a few seconds.`
      }
      actions={stillPreparing ? [{ label: 'Retry', onPress: onRetry }] : []}
    />
  );
}

const renderFinancialsBody = (
  pill: FinancialsTabId,
  label: string,
  isBuilt: boolean,
  state: FinancialsDocumentState,
  handlers: StateHandlers & {
    isDepositaryReceipt: boolean;
    onLinkSelect: (pill: FinancialsTabId) => void;
  },
): React.JSX.Element => {
  // A settled answer for the symbol, whatever the pill.
  if (state.status === 'unavailable') return renderSharedState(state, handlers) ?? <View />;
  if (!isBuilt) {
    return (
      <FinBody>
        <FinSection>
          <UnavailableLine testID="financials-pill-unbuilt" text={`${label} is not available yet.`} />
        </FinSection>
      </FinBody>
    );
  }
  if (state.status !== 'ready') return renderSharedState(state, handlers) ?? <View />;
  if (pill === 'overview') {
    return (
      <OverviewBody
        response={state.response}
        isPolling={state.isPolling}
        stillPreparing={state.stillPreparing}
        isDepositaryReceipt={handlers.isDepositaryReceipt}
        displaySymbol={handlers.displaySymbol}
        onRetry={handlers.onRetry}
        onTabSelect={handlers.onLinkSelect}
      />
    );
  }
  // The report pills draw what is stored and show their own loading per source, so a pending
  // section does not hold them on the preparing line (the website's view does the same).
  const tabProps: FinancialsTabBodyProps = {
    response: state.response,
    isPolling: state.isPolling,
    stillPreparing: state.stillPreparing,
    isDepositaryReceipt: handlers.isDepositaryReceipt,
    displaySymbol: handlers.displaySymbol,
    onRetry: handlers.onRetry,
  };
  if (pill === 'statistics') return <StatisticsBody {...tabProps} />;
  if (pill === 'dividends') return <DividendsBody {...tabProps} />;
  if (pill === 'earnings') return <EarningsBody {...tabProps} />;
  if (pill === 'segments') return <SegmentsBody {...tabProps} />;
  if (state.pending) {
    return (
      <PreparingState
        displaySymbol={handlers.displaySymbol}
        stillPreparing={state.stillPreparing}
        onRetry={handlers.onRetry}
      />
    );
  }
  if (state.response.statementSource === null) {
    return (
      <FinBody>
        <FinSection>
          <UnavailableLine text={"Financial statements aren't reported for this symbol."} />
        </FinSection>
      </FinBody>
    );
  }
  return (
    <StatementsBody response={state.response} isDepositaryReceipt={handlers.isDepositaryReceipt} />
  );
};

/** Profile or Holdings; a ready answer without its fund scan is still being prepared. */
const renderFundBody = (
  tab: 'profile' | 'holdings',
  state: FinancialsDocumentState,
  handlers: StateHandlers,
  onHoldingsOpen: () => void,
): React.JSX.Element => {
  if (state.status !== 'ready') return renderSharedState(state, handlers) ?? <View />;
  if (isFundScanMissing(state.response)) {
    return (
      <PreparingState
        displaySymbol={handlers.displaySymbol}
        stillPreparing={state.stillPreparing}
        onRetry={handlers.onRetry}
      />
    );
  }
  return tab === 'holdings' ? (
    <FundHoldingsBody
      response={state.response}
      isPolling={state.isPolling}
      displaySymbol={handlers.displaySymbol}
    />
  ) : (
    <FundProfileBody
      response={state.response}
      isPolling={state.isPolling}
      onHoldingsOpen={onHoldingsOpen}
    />
  );
};

const styles = StyleSheet.create({
  title: {
    paddingTop: finLayout.headerTitleTop,
    paddingBottom: finLayout.headerTitleBottom,
    paddingHorizontal: layout.inset,
    color: FIN_COLORS.ink,
    fontWeight: '600',
    ...finType.headerTitle,
  },
});

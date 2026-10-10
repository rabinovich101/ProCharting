'use client';

import { memo, useEffect, useId, useRef, useState } from 'react';

import {
  FailedCard,
  PreparingLine,
  SignedOutCard,
  StatementsUnavailable,
  TabUnavailable,
  UnavailableFact,
} from '@/features/financials/components/financials-states';
import {
  FinancialsTabs,
  getFinancialsPanelElementId,
  getFinancialsTabElementId,
} from '@/features/financials/components/financials-tabs';
import { StatementsSkeleton } from '@/features/financials/components/statements-skeleton';
import { StatementsTab } from '@/features/financials/components/statements-tab';
import { useFinancialsDocument } from '@/features/financials/hooks/use-financials-document';
import {
  DEFAULT_FINANCIALS_TAB,
  DEFAULT_PROFILE_TAB,
  FINANCIALS_TABS,
  PROFILE_TABS,
  type FinancialsDocumentState,
  type FinancialsTabId,
  type FinancialsViewProps,
  type MetricsEntry,
} from '@/features/financials/types';

/**
 * TradingView's in-chart Financials view (design/DESIGN.md, Financials view), lazy-loaded by
 * ChartStage over the chart canvas and the drawing rail. The header lives in the toolbar strip
 * (`FinancialsHeader`); this is the tab bar and the scroller under it.
 */
function FinancialsViewComponent({
  kind,
  chartSymbol,
  isKindPending,
  displaySymbol,
  isDepositaryReceipt,
  getAccessToken,
  onBack,
  onOpenSymbolSearch,
  onRequestSignIn,
}: FinancialsViewProps) {
  const idBase = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [selectedTab, setSelectedTab] = useState<FinancialsTabId | null>(null);
  // A fund's Profile loads nothing before Phase 6, and nothing loads before the kind is known;
  // hooks cannot be conditional, so both ask null.
  const { state, retry } = useFinancialsDocument({
    chartSymbol: kind === 'financials' && !isKindPending ? chartSymbol : null,
    getAccessToken,
  });

  const tabs = kind === 'profile' ? PROFILE_TABS : FINANCIALS_TABS;
  // The tab survives a retarget. A kind flip (a stock to an ETF) whose tabs lack it falls back to
  // the new kind's default.
  const activeTab =
    selectedTab !== null && tabs.some((tab) => tab.id === selectedTab)
      ? selectedTab
      : kind === 'profile'
        ? DEFAULT_PROFILE_TAB
        : DEFAULT_FINANCIALS_TAB;
  const activeLabel = tabs.find((tab) => tab.id === activeTab)?.label ?? '';

  // A new symbol is a new page: start it at the top.
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [chartSymbol]);

  const handleTabSelect = (tab: FinancialsTabId) => {
    if (tab === activeTab) return;
    setSelectedTab(tab);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  return (
    <section className="fin-view" aria-label={kind === 'profile' ? 'Fund profile' : 'Financials'}>
      <FinancialsTabs
        kind={kind}
        tabs={tabs}
        activeTab={activeTab}
        idBase={idBase}
        onTabSelect={handleTabSelect}
        onOpenSymbolSearch={onOpenSymbolSearch}
      />
      {/* The vertical scroller and the sticky container of the statement table's header row:
          nothing between it and the tab content may scroll. */}
      <div
        ref={scrollRef}
        className="fin-scroll"
        id={getFinancialsPanelElementId(idBase)}
        role="tabpanel"
        aria-labelledby={getFinancialsTabElementId(idBase, activeTab)}
      >
        <FinancialsBody
          kind={kind}
          activeTab={activeTab}
          activeLabel={activeLabel}
          state={state}
          displaySymbol={displaySymbol}
          isDepositaryReceipt={isDepositaryReceipt}
          onRetry={retry}
          onBack={onBack}
          onRequestSignIn={onRequestSignIn}
        />
      </div>
    </section>
  );
}

export const FinancialsView = memo(FinancialsViewComponent);
export default FinancialsView;

interface FinancialsBodyProps {
  kind: MetricsEntry;
  activeTab: FinancialsTabId;
  activeLabel: string;
  state: FinancialsDocumentState;
  displaySymbol: string;
  isDepositaryReceipt: boolean;
  onRetry: () => void;
  onBack: () => void;
  onRequestSignIn: () => void;
}

function FinancialsBody({
  kind,
  activeTab,
  activeLabel,
  state,
  displaySymbol,
  isDepositaryReceipt,
  onRetry,
  onBack,
  onRequestSignIn,
}: FinancialsBodyProps) {
  if (kind === 'profile') return <TabUnavailable label={activeLabel} />;
  // A settled answer for the symbol, whatever the tab.
  if (state.status === 'unavailable') return <UnavailableFact />;
  // Statements is the only tab Phase 2 builds.
  if (activeTab !== 'statements') return <TabUnavailable label={activeLabel} />;

  switch (state.status) {
    case 'loading':
      return <StatementsSkeleton />;
    case 'preparing':
      return (
        <PreparingStatements
          displaySymbol={displaySymbol}
          stillPreparing={state.stillPreparing}
          onRetry={onRetry}
        />
      );
    case 'ready':
      if (state.pending) {
        return (
          <PreparingStatements
            displaySymbol={displaySymbol}
            stillPreparing={state.stillPreparing}
            onRetry={onRetry}
          />
        );
      }
      return state.response.statementSource === null ? (
        <StatementsUnavailable />
      ) : (
        <StatementsTab response={state.response} isDepositaryReceipt={isDepositaryReceipt} />
      );
    case 'signed-out':
      return <SignedOutCard onSignIn={onRequestSignIn} onBack={onBack} />;
    case 'failed':
      return <FailedCard displaySymbol={displaySymbol} onRetry={onRetry} onBack={onBack} />;
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

interface PreparingStatementsProps {
  displaySymbol: string;
  stillPreparing: boolean;
  onRetry: () => void;
}

/** Preparing: the status line over the content-shaped skeleton. */
function PreparingStatements({ displaySymbol, stillPreparing, onRetry }: PreparingStatementsProps) {
  return (
    <>
      <div className="fin-status">
        <PreparingLine
          displaySymbol={displaySymbol}
          stillPreparing={stillPreparing}
          onRetry={onRetry}
        />
      </div>
      <StatementsSkeleton />
    </>
  );
}

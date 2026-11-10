'use client';

import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { DividendsTab } from '@/features/financials/components/dividends-tab';
import { DividendsTabSkeleton } from '@/features/financials/components/dividends-tab-skeleton';
import {
  DEFAULT_EARNINGS_PERIOD_SELECTION,
  type EarningsPeriodControl,
  type EarningsSegmentFocus,
} from '@/features/financials/components/earnings-metric-block';
import { EarningsTab } from '@/features/financials/components/earnings-tab';
import { EarningsTabSkeleton } from '@/features/financials/components/earnings-tab-skeleton';
import {
  FailedCard,
  PreparingLine,
  SignedOutCard,
  StatementsUnavailable,
  TabUnavailable,
  UnavailableFact,
} from '@/features/financials/components/financials-states';
import { FundHoldingsTab } from '@/features/financials/components/fund/fund-holdings-tab';
import {
  FundProfileOverview,
  FundProfileSkeleton,
} from '@/features/financials/components/fund/fund-profile-overview';
import {
  FinancialsTabs,
  getFinancialsPanelElementId,
  getFinancialsTabElementId,
} from '@/features/financials/components/financials-tabs';
import { OverviewSkeleton } from '@/features/financials/components/overview-skeleton';
import { OverviewTab } from '@/features/financials/components/overview-tab';
import { SegmentsTab } from '@/features/financials/components/segments-tab';
import { SegmentsTabSkeleton } from '@/features/financials/components/segments-tab-skeleton';
import { StatementsSkeleton } from '@/features/financials/components/statements-skeleton';
import { StatementsTab } from '@/features/financials/components/statements-tab';
import { StatisticsSkeleton } from '@/features/financials/components/statistics-skeleton';
import { StatisticsTab } from '@/features/financials/components/statistics-tab';
import { useFinancialsDocument } from '@/features/financials/hooks/use-financials-document';
import { isFundScanMissing } from '@/features/financials/lib/financials-poll';
import { readFundDocumentState } from '@/features/financials/lib/fund/fund-document';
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
  kind: entryKind,
  initialTab = null,
  chartSymbol,
  isKindPending,
  displaySymbol,
  isDepositaryReceipt,
  getAccessToken,
  onBack,
  onOpenSymbolSearch,
  onRequestSignIn,
  onAnswerKindChange,
}: FinancialsViewProps) {
  const idBase = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const isContentTabFocusPendingRef = useRef(false);
  // The view mounts each time it opens, so `initialTab` is read once, on open.
  const [selectedTab, setSelectedTab] = useState<FinancialsTabId | null>(initialTab);
  // Nothing loads before the kind is known; hooks cannot be conditional, so it asks null.
  const { state, retry } = useFinancialsDocument({
    chartSymbol: isKindPending ? null : chartSymbol,
    getAccessToken,
  });
  // The answer's view kind decides: a listing the Metrics entry read as a company (its asset
  // details failed) whose answer is a fund becomes a Profile, and the other way round.
  const answerKind: MetricsEntry | null =
    state.status === 'ready' ? (state.response.viewKind === 'fund' ? 'profile' : 'financials') : null;
  const kind = answerKind ?? entryKind;

  useEffect(() => {
    onAnswerKindChange(chartSymbol, answerKind);
  }, [chartSymbol, answerKind, onAnswerKindChange]);

  const tabs = kind === 'profile' ? PROFILE_TABS : FINANCIALS_TABS;
  // The tab survives a retarget. A kind flip (a stock to an ETF) whose tabs lack it falls back to
  // the new kind's default.
  const activeTab =
    selectedTab !== null && tabs.some((tab) => tab.id === selectedTab)
      ? selectedTab
      : kind === 'profile'
        ? DEFAULT_PROFILE_TAB
        : DEFAULT_FINANCIALS_TAB;
  const activeDefinition = tabs.find((tab) => tab.id === activeTab);
  const activeLabel = activeDefinition?.label ?? '';
  const isActiveBuilt = activeDefinition?.built ?? false;

  // A new symbol is a new page: start it at the top.
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [chartSymbol]);

  // The Earnings blocks' modes, held above the tab's loading frame so a switch made there carries
  // into the blocks. A new symbol or a tab change opens Earnings on Annual again.
  const [earningsPeriods, setEarningsPeriods] = useState(DEFAULT_EARNINGS_PERIOD_SELECTION);
  const [earningsPeriodsSymbol, setEarningsPeriodsSymbol] = useState(chartSymbol);
  if (earningsPeriodsSymbol !== chartSymbol) {
    setEarningsPeriodsSymbol(chartSymbol);
    setEarningsPeriods(DEFAULT_EARNINGS_PERIOD_SELECTION);
  }
  // The loading frame's focused segment button, named as the frame gives way. Only the head that
  // replaces it in that commit may take it: every replacement is this view's render, and its
  // layout effect runs after theirs.
  const earningsSegmentFocusRef = useRef<EarningsSegmentFocus | null>(null);
  useLayoutEffect(() => {
    earningsSegmentFocusRef.current = null;
  });
  const earningsPeriodControl: EarningsPeriodControl = {
    selectedPeriods: earningsPeriods,
    onPeriodChange: (metric, period) => {
      setEarningsPeriods((current) => ({ ...current, [metric]: period }));
    },
    handedSegmentFocusRef: earningsSegmentFocusRef,
  };

  const handleTabSelect = (tab: FinancialsTabId) => {
    if (tab === activeTab) return;
    setSelectedTab(tab);
    setEarningsPeriods(DEFAULT_EARNINGS_PERIOD_SELECTION);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  // A tab opened from the content (a key-fact label, a section chevron) unmounts the button that
  // opened it. Once the new tab renders, focus moves to its pill, or to the panel when the pill is
  // hidden in the overflow menu.
  const handleContentTabSelect = (tab: FinancialsTabId) => {
    if (tab === activeTab) return;
    isContentTabFocusPendingRef.current = true;
    handleTabSelect(tab);
  };

  useEffect(() => {
    if (!isContentTabFocusPendingRef.current) return;
    isContentTabFocusPendingRef.current = false;
    const pill = document.getElementById(getFinancialsTabElementId(idBase, activeTab));
    pill?.focus();
    if (document.activeElement !== pill) scrollRef.current?.focus({ preventScroll: true });
  }, [activeTab, idBase]);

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
        tabIndex={-1}
      >
        <FinancialsBody
          kind={kind}
          activeTab={activeTab}
          activeLabel={activeLabel}
          isActiveBuilt={isActiveBuilt}
          state={state}
          displaySymbol={displaySymbol}
          isDepositaryReceipt={isDepositaryReceipt}
          earningsPeriodControl={earningsPeriodControl}
          onRetry={retry}
          onBack={onBack}
          onRequestSignIn={onRequestSignIn}
          onTabSelect={handleContentTabSelect}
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
  isActiveBuilt: boolean;
  state: FinancialsDocumentState;
  displaySymbol: string;
  isDepositaryReceipt: boolean;
  earningsPeriodControl: EarningsPeriodControl;
  onRetry: () => void;
  onBack: () => void;
  onRequestSignIn: () => void;
  onTabSelect: (tab: FinancialsTabId) => void;
}

/** The loading shape of a built tab. */
const renderTabSkeleton = (tab: FinancialsTabId, earningsPeriodControl: EarningsPeriodControl) => {
  if (tab === 'overview') return <OverviewSkeleton />;
  if (tab === 'statistics') return <StatisticsSkeleton />;
  if (tab === 'earnings') return <EarningsTabSkeleton {...earningsPeriodControl} />;
  if (tab === 'dividends') return <DividendsTabSkeleton />;
  if (tab === 'segments') return <SegmentsTabSkeleton />;
  return <StatementsSkeleton />;
};

function FinancialsBody({
  kind,
  activeTab,
  activeLabel,
  isActiveBuilt,
  state,
  displaySymbol,
  isDepositaryReceipt,
  earningsPeriodControl,
  onRetry,
  onBack,
  onRequestSignIn,
  onTabSelect,
}: FinancialsBodyProps) {
  // A settled answer for the symbol, whatever the tab.
  if (state.status === 'unavailable') return <UnavailableFact />;
  if (!isActiveBuilt) return <TabUnavailable label={activeLabel} />;
  if (kind === 'profile') {
    return (
      <FundProfileBody
        activeTab={activeTab}
        state={state}
        displaySymbol={displaySymbol}
        onRetry={onRetry}
        onBack={onBack}
        onRequestSignIn={onRequestSignIn}
        onTabSelect={onTabSelect}
      />
    );
  }

  switch (state.status) {
    case 'loading':
      return renderTabSkeleton(activeTab, earningsPeriodControl);
    case 'preparing':
      return (
        <PreparingTab
          displaySymbol={displaySymbol}
          stillPreparing={state.stillPreparing}
          onRetry={onRetry}
          skeleton={renderTabSkeleton(activeTab, earningsPeriodControl)}
        />
      );
    case 'ready':
      // Overview, Statistics, Earnings, Dividends and Segments render what is stored and show
      // their own loading per source.
      if (activeTab === 'overview') {
        return (
          <OverviewTab
            response={state.response}
            isPolling={state.isPolling}
            stillPreparing={state.stillPreparing}
            isDepositaryReceipt={isDepositaryReceipt}
            displaySymbol={displaySymbol}
            onRetry={onRetry}
            onTabSelect={onTabSelect}
          />
        );
      }
      if (activeTab === 'statistics') {
        return (
          <StatisticsTab
            response={state.response}
            isPolling={state.isPolling}
            stillPreparing={state.stillPreparing}
            isDepositaryReceipt={isDepositaryReceipt}
            displaySymbol={displaySymbol}
            onRetry={onRetry}
          />
        );
      }
      if (activeTab === 'earnings') {
        return (
          <EarningsTab
            response={state.response}
            isPolling={state.isPolling}
            stillPreparing={state.stillPreparing}
            isDepositaryReceipt={isDepositaryReceipt}
            displaySymbol={displaySymbol}
            onRetry={onRetry}
            {...earningsPeriodControl}
          />
        );
      }
      if (activeTab === 'dividends') {
        return (
          <DividendsTab
            response={state.response}
            isPolling={state.isPolling}
            stillPreparing={state.stillPreparing}
            isDepositaryReceipt={isDepositaryReceipt}
            displaySymbol={displaySymbol}
            onRetry={onRetry}
          />
        );
      }
      if (activeTab === 'segments') {
        return (
          <SegmentsTab
            response={state.response}
            isPolling={state.isPolling}
            stillPreparing={state.stillPreparing}
            isDepositaryReceipt={isDepositaryReceipt}
            displaySymbol={displaySymbol}
            onRetry={onRetry}
          />
        );
      }
      if (state.pending) {
        return (
          <PreparingTab
            displaySymbol={displaySymbol}
            stillPreparing={state.stillPreparing}
            onRetry={onRetry}
            skeleton={<StatementsSkeleton />}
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

interface PreparingTabProps {
  displaySymbol: string;
  stillPreparing: boolean;
  onRetry: () => void;
  /** The active tab's content-shaped skeleton. */
  skeleton: ReactNode;
}

/** Preparing: the status line over the active tab's content-shaped skeleton. */
function PreparingTab({ displaySymbol, stillPreparing, onRetry, skeleton }: PreparingTabProps) {
  return (
    <>
      <div className="fin-status">
        <PreparingLine
          displaySymbol={displaySymbol}
          stillPreparing={stillPreparing}
          onRetry={onRetry}
        />
      </div>
      {skeleton}
    </>
  );
}

interface FundProfileBodyProps {
  activeTab: FinancialsTabId;
  state: Exclude<FinancialsDocumentState, { status: 'unavailable' }>;
  displaySymbol: string;
  onRetry: () => void;
  onBack: () => void;
  onRequestSignIn: () => void;
  onTabSelect: (tab: FinancialsTabId) => void;
}

/**
 * The fund Profile's body (financials-profile.html): the shell's loading, preparing, signed-out and
 * failed states, then Overview or Holdings. A ready answer without its scan document (from a
 * scanner older than Phase 6) is still being prepared.
 */
function FundProfileBody({
  activeTab,
  state,
  displaySymbol,
  onRetry,
  onBack,
  onRequestSignIn,
  onTabSelect,
}: FundProfileBodyProps) {
  switch (state.status) {
    case 'loading':
      return <FundProfileSkeleton />;
    case 'preparing':
      return (
        <PreparingTab
          displaySymbol={displaySymbol}
          stillPreparing={state.stillPreparing}
          onRetry={onRetry}
          skeleton={<FundProfileSkeleton />}
        />
      );
    case 'ready':
      if (isFundScanMissing(state.response)) {
        return (
          <PreparingTab
            displaySymbol={displaySymbol}
            stillPreparing={state.stillPreparing}
            onRetry={onRetry}
            skeleton={<FundProfileSkeleton />}
          />
        );
      }
      return activeTab === 'holdings' ? (
        <FundHoldingsTab
          fund={readFundDocumentState(state.response, state.isPolling)}
          displaySymbol={displaySymbol}
        />
      ) : (
        <FundProfileOverview
          response={state.response}
          isPolling={state.isPolling}
          onTabSelect={onTabSelect}
        />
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

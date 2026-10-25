'use client';

import { useMemo, type ReactNode } from 'react';

import { PreparingLine } from '@/features/financials/components/financials-states';
import { CapitalStructureCard } from '@/features/financials/components/overview/capital-structure-card';
import { DividendsSection } from '@/features/financials/components/overview/dividends-section';
import { EarningsCards } from '@/features/financials/components/overview/earnings-cards';
import { FinancialPositionCard } from '@/features/financials/components/overview/financial-position-card';
import { KeyFacts, KeyFactsPriceMeta } from '@/features/financials/components/overview/key-facts';
import {
  OverviewSectionHead,
  PeriodChartCard,
} from '@/features/financials/components/overview/overview-card';
import { OwnershipCard } from '@/features/financials/components/overview/ownership-card';
import { RevenueConversionCard } from '@/features/financials/components/overview/revenue-conversion-card';
import {
  SectionSkeleton,
  type SectionSkeletonCardShape,
} from '@/features/financials/components/overview/section-skeleton';
import { SegmentRevenueSection } from '@/features/financials/components/overview/segment-revenue-section';
import { ValuationSummaryCard } from '@/features/financials/components/overview/valuation-summary-card';
import { OverviewSkeleton } from '@/features/financials/components/overview-skeleton';
import { hasPendingSection } from '@/features/financials/lib/financials-poll';
import {
  listDividendCards,
  listOverviewSectionLinks,
  resolveSectionView,
  type OverviewSectionView,
} from '@/features/financials/lib/overview/overview-layout';
import { buildOverviewModel } from '@/features/financials/lib/overview-view-model';
import type { FinancialsTabId, OverviewTabProps } from '@/features/financials/types';

interface OverviewSectionProps {
  title: string;
  sub?: string;
  /** The built tab the title's chevron opens while that tab has data, else `null`. */
  linkTab: FinancialsTabId | null;
  view: OverviewSectionView;
  onTabSelect: (tab: FinancialsTabId) => void;
  /** Shown on the title row while the section renders its cards. */
  meta?: ReactNode;
  /** The loading skeleton's card shape (Segment revenue: donuts). */
  skeletonCardShape?: SectionSkeletonCardShape;
  children: ReactNode;
}

function OverviewSection({
  title,
  sub,
  linkTab,
  view,
  onTabSelect,
  meta = null,
  skeletonCardShape,
  children,
}: OverviewSectionProps) {
  if (view.kind === 'loading') {
    return <SectionSkeleton title={title} cardShape={skeletonCardShape} />;
  }
  return (
    <section className="fin-section">
      <OverviewSectionHead
        title={title}
        sub={sub}
        linkTab={linkTab}
        onTabSelect={onTabSelect}
        meta={view.kind === 'cards' ? meta : null}
      />
      {view.kind === 'line' ? <p className="fin-unavailable">{view.message}</p> : children}
    </section>
  );
}

/**
 * The Overview tab (financials-overview.html): Key facts, Valuation, Growth and Profitability,
 * Segment revenue, Earnings, Dividends and Financial health, each card on one source. Sections
 * are direct children of the view's scroller, so its first-section and status-line spacing hold.
 *
 * The model is rebuilt per answer; `Date.now()` only decides whether the latest lake close is
 * too old to price the page.
 */
export function OverviewTab({
  response,
  isPolling,
  stillPreparing,
  isDepositaryReceipt,
  displaySymbol,
  onRetry,
  onTabSelect,
}: OverviewTabProps) {
  const model = useMemo(
    () =>
      buildOverviewModel({
        response,
        isPolling,
        isDepositaryReceipt,
        displaySymbol,
        nowMs: Date.now(),
      }),
    [response, isPolling, isDepositaryReceipt, displaySymbol],
  );

  const links = listOverviewSectionLinks(response, model);
  const { dividends } = model;
  const isStillPreparing = stillPreparing && isPolling && hasPendingSection(response);

  const keyFactsView = resolveSectionView('key-facts', [
    model.keyFacts,
    model.ownership,
    model.capitalStructure,
  ]);
  const priceDateLabel =
    model.keyFacts.status === 'ready' ? model.keyFacts.model.priceDateLabel : null;

  return (
    <>
      {isStillPreparing ? (
        <div className="fin-status">
          <PreparingLine displaySymbol={displaySymbol} stillPreparing onRetry={onRetry} />
        </div>
      ) : null}
      {keyFactsView.kind === 'loading' ? (
        <OverviewSkeleton />
      ) : (
        <OverviewSection
          title="Key facts"
          linkTab={null}
          view={keyFactsView}
          onTabSelect={onTabSelect}
          meta={priceDateLabel === null ? null : <KeyFactsPriceMeta dateLabel={priceDateLabel} />}
        >
          {model.keyFacts.status === 'ready' ? (
            // A new symbol remounts it, so About opens collapsed.
            <KeyFacts
              key={response.symbol}
              model={model.keyFacts.model}
              profile={model.profile}
              onTabSelect={onTabSelect}
            />
          ) : null}
          <div className="fin-cards">
            <OwnershipCard card={model.ownership} />
            <CapitalStructureCard card={model.capitalStructure} />
          </div>
        </OverviewSection>
      )}
      <OverviewSection
        title="Valuation"
        sub="Fundamental metrics to determine fair value of the stock"
        linkTab={links.statistics}
        view={resolveSectionView('valuation', [model.valuationSummary, model.valuationRatios])}
        onTabSelect={onTabSelect}
      >
        <div className="fin-cards">
          <ValuationSummaryCard card={model.valuationSummary} />
          <PeriodChartCard title="Valuation ratios" card={model.valuationRatios} />
        </div>
      </OverviewSection>
      <OverviewSection
        title="Growth and Profitability"
        sub="Company's recent performance and margins"
        linkTab={links.statements}
        view={resolveSectionView('growth-and-profitability', [
          model.performance,
          model.revenueConversion,
        ])}
        onTabSelect={onTabSelect}
      >
        <div className="fin-cards">
          <PeriodChartCard title="Performance" card={model.performance} />
          <RevenueConversionCard card={model.revenueConversion} />
        </div>
      </OverviewSection>
      <OverviewSection
        title="Segment revenue"
        sub="Revenue streams and regions a business earns money from"
        linkTab={links.segments}
        view={resolveSectionView('segment-revenue', [
          model.segmentsBySource,
          model.segmentsByCountry,
        ])}
        onTabSelect={onTabSelect}
        skeletonCardShape="donut"
      >
        <SegmentRevenueSection
          bySource={model.segmentsBySource}
          byCountry={model.segmentsByCountry}
        />
      </OverviewSection>
      <OverviewSection
        title="Earnings"
        sub="Revenue and Earnings forecasts and estimates accuracy"
        linkTab={links.earnings}
        view={resolveSectionView('earnings', [model.earningsRevenue, model.earningsEps])}
        onTabSelect={onTabSelect}
      >
        <EarningsCards revenue={model.earningsRevenue} eps={model.earningsEps} />
      </OverviewSection>
      <OverviewSection
        title="Dividends"
        sub="Dividend yield, history and sustainability"
        linkTab={links.dividends}
        view={resolveSectionView('dividends', listDividendCards(dividends))}
        onTabSelect={onTabSelect}
      >
        {dividends.status === 'ready' ? <DividendsSection model={dividends.model} /> : null}
      </OverviewSection>
      <OverviewSection
        title="Financial health"
        sub="Financial position and solvency of the company"
        linkTab={links.statements}
        view={resolveSectionView('financial-health', [model.debtCoverage, model.financialPosition])}
        onTabSelect={onTabSelect}
      >
        <div className="fin-cards">
          <PeriodChartCard title="Debt level and coverage" card={model.debtCoverage} />
          <FinancialPositionCard card={model.financialPosition} />
        </div>
      </OverviewSection>
    </>
  );
}

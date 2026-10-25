import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type {
  CompanyProfileModel,
  FinancialsTabId,
  OverviewCard,
} from '../../../../procharts/features/financials/types.ts';
import type { FinancialsReady } from '../../../../procharts/types/financials.ts';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import {
  buildOverviewModel,
  hasPendingSection,
  listDividendCards,
  listKeyFactSlots,
  listOverviewSectionLinks,
  NO_VALUE,
  resolveSectionView,
} from '../lib/financials-view-models';
import { openExternalLink } from '../lib/open-external-link';
import { FINANCIALS_PILLS } from '../lib/symbol-page-tabs';
import { CompanyAbout } from './company-about';
import { DividendQuietCard } from './dividend-quiet-card';
import { FinBody, FinCards, type SectionMeta } from './fin-section';
import { FinancialsGlyph } from './financials-glyph';
import { FinancialsSpinner, FinancialsState, UnavailableLine } from './financials-state';
import { KeyFactList, type KeyFactItem } from './key-fact-list';
import {
  DividendSummaryCard,
  OwnershipCard,
  SegmentRevenueCards,
  ValuationSummaryCard,
} from './overview-donut-cards';
import { EarningsCards } from './overview-earnings-cards';
import { DividendHistoryCard, FinancialPositionCard, PeriodChartCard } from './overview-period-cards';
import { OverviewSection } from './overview-section';
import { CapitalStructureCard, RevenueConversionCard } from './overview-waterfall-cards';

/**
 * The Overview pill, the web's `OverviewTab` in its order: Key facts (the facts, "Price as of",
 * About, then Ownership and Capital structure 24 under About), Valuation, Growth and Profitability,
 * Segment revenue, Earnings, Dividends and Financial health, each with the web's sub and its cards
 * 32 apart. A section whose cards load keeps its head over the spinner while the others draw; one
 * whose cards all say the same thing is that one line. A title or fact label whose tab is built
 * opens it.
 */
export function OverviewBody({
  response,
  isPolling,
  stillPreparing,
  isDepositaryReceipt,
  displaySymbol,
  onRetry,
  onTabSelect,
}: {
  response: FinancialsReady;
  isPolling: boolean;
  stillPreparing: boolean;
  isDepositaryReceipt: boolean;
  displaySymbol: string;
  onRetry: () => void;
  onTabSelect: (tab: FinancialsTabId) => void;
}): React.JSX.Element {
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
  const isStillPreparing = stillPreparing && isPolling && hasPendingSection(response);
  const keyFactsView = resolveSectionView('key-facts', [
    model.keyFacts,
    model.ownership,
    model.capitalStructure,
  ]);
  const links = listOverviewSectionLinks(response, model);
  const { dividends } = model;

  const factItems: KeyFactItem[] =
    model.keyFacts.status === 'ready'
      ? listKeyFactSlots(model.keyFacts.model.facts).map((slot) => {
          if (slot.kind === 'profile') {
            return {
              key: slot.id,
              label: slot.label,
              value: renderProfileValue(slot.id, model.profile),
              isText: slot.id !== 'founded',
            };
          }
          const { fact } = slot;
          const { linkTab } = fact;
          // A chevron only for a pill the app draws (FINANCIALS_PILLS' `built`).
          const isLinked =
            linkTab !== null && FINANCIALS_PILLS.some((pill) => pill.id === linkTab && pill.built);
          return {
            key: fact.id,
            label: fact.label,
            value: fact.text,
            unit: fact.unit,
            onLabelPress: isLinked ? (): void => onTabSelect(linkTab) : undefined,
          };
        })
      : [];

  return (
    <FinBody>
      {isStillPreparing ? (
        <FinancialsState
          spinner
          copy={`Still preparing ${displaySymbol}. Statements arrive first; you can keep this open or come back later.`}
          actions={[{ label: 'Retry', onPress: onRetry }]}
        />
      ) : null}
      <OverviewSection
        testID="financials-key-facts"
        title="Key facts"
        linkTab={null}
        onTabSelect={onTabSelect}
        view={keyFactsView}
        meta={
          model.keyFacts.status === 'ready' ? priceMeta(model.keyFacts.model.priceDateLabel) : null
        }
      >
        <View>
          <KeyFactList items={factItems} />
          <ProfileAbout key={response.symbol} profile={model.profile} />
          <View style={styles.cardsAfterAbout}>
            <FinCards>
              <OwnershipCard card={model.ownership} />
              <CapitalStructureCard card={model.capitalStructure} />
            </FinCards>
          </View>
        </View>
      </OverviewSection>
      <OverviewSection
        testID="overview-section-valuation"
        title="Valuation"
        sub="Fundamental metrics to determine fair value of the stock"
        linkTab={links.statistics}
        onTabSelect={onTabSelect}
        view={resolveSectionView('valuation', [model.valuationSummary, model.valuationRatios])}
      >
        <ValuationSummaryCard card={model.valuationSummary} />
        <PeriodChartCard
          testID="overview-card-valuation-ratios"
          title="Valuation ratios"
          card={model.valuationRatios}
        />
      </OverviewSection>
      <OverviewSection
        testID="overview-section-growth"
        title="Growth and Profitability"
        sub="Company's recent performance and margins"
        linkTab={links.statements}
        onTabSelect={onTabSelect}
        view={resolveSectionView('growth-and-profitability', [
          model.performance,
          model.revenueConversion,
        ])}
      >
        <PeriodChartCard
          testID="overview-card-performance"
          title="Performance"
          card={model.performance}
        />
        <RevenueConversionCard card={model.revenueConversion} />
      </OverviewSection>
      <OverviewSection
        testID="overview-section-segments"
        title="Segment revenue"
        sub="Revenue streams and regions a business earns money from"
        linkTab={links.segments}
        onTabSelect={onTabSelect}
        view={resolveSectionView('segment-revenue', [
          model.segmentsBySource,
          model.segmentsByCountry,
        ])}
      >
        <SegmentRevenueCards bySource={model.segmentsBySource} byCountry={model.segmentsByCountry} />
      </OverviewSection>
      <OverviewSection
        testID="overview-section-earnings"
        title="Earnings"
        sub="Revenue and Earnings forecasts and estimates accuracy"
        linkTab={links.earnings}
        onTabSelect={onTabSelect}
        view={resolveSectionView('earnings', [model.earningsRevenue, model.earningsEps])}
      >
        <EarningsCards revenue={model.earningsRevenue} eps={model.earningsEps} />
      </OverviewSection>
      <OverviewSection
        testID="overview-section-dividends"
        title="Dividends"
        sub="Dividend yield, history and sustainability"
        linkTab={links.dividends}
        onTabSelect={onTabSelect}
        view={resolveSectionView('dividends', listDividendCards(dividends))}
      >
        {dividends.status !== 'ready' ? null : dividends.model.kind === 'non-payer' ? (
          <DividendQuietCard message={dividends.model.message} />
        ) : (
          <>
            <DividendSummaryCard card={dividends.model.summary} />
            <DividendHistoryCard
              testID="overview-card-dividend-history"
              card={dividends.model.history}
            />
          </>
        )}
      </OverviewSection>
      <OverviewSection
        testID="overview-section-health"
        title="Financial health"
        sub="Financial position and solvency of the company"
        linkTab={links.statements}
        onTabSelect={onTabSelect}
        view={resolveSectionView('financial-health', [model.debtCoverage, model.financialPosition])}
      >
        <PeriodChartCard
          testID="overview-card-debt-coverage"
          title="Debt level and coverage"
          card={model.debtCoverage}
        />
        <FinancialPositionCard
          testID="overview-card-financial-position"
          card={model.financialPosition}
        />
      </OverviewSection>
    </FinBody>
  );
}

const priceMeta = (dateLabel: string | null): SectionMeta | null =>
  dateLabel === null ? null : { label: 'Price as of', value: dateLabel };

/** Founded, CEO or Website: a spinner while the quote document loads, its line, the value or —. */
const renderProfileValue = (
  id: 'founded' | 'ceo' | 'website',
  profile: OverviewCard<CompanyProfileModel>,
): React.ReactNode => {
  if (profile.status === 'loading') return <FinancialsSpinner size={16} />;
  if (profile.status === 'unavailable') return <UnavailableLine text={profile.message} />;
  const { model } = profile;
  if (id === 'founded') return model.founded ?? NO_VALUE;
  if (id === 'ceo') return model.ceo ?? NO_VALUE;
  const { website } = model;
  if (website === null) return NO_VALUE;
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => openExternalLink(website.href)}
      hitSlop={{ top: 8, bottom: 8 }}
      style={styles.website}
    >
      <Text style={styles.websiteText}>{website.host}</Text>
      <FinancialsGlyph name="external" size={18} color={FIN_COLORS.inkMuted} />
    </Pressable>
  );
};

/** About under the facts: the clamped text, or its line, or —. */
function ProfileAbout({ profile }: { profile: OverviewCard<CompanyProfileModel> }): React.JSX.Element {
  if (profile.status === 'ready' && profile.model.about !== null) {
    return <CompanyAbout text={profile.model.about} />;
  }
  return (
    <>
      <Text style={styles.aboutTitle} accessibilityRole="header">
        About
      </Text>
      {profile.status === 'loading' ? (
        <FinancialsSpinner size={16} />
      ) : (
        <UnavailableLine text={profile.status === 'unavailable' ? profile.message : NO_VALUE} />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  website: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  websiteText: { color: FIN_COLORS.ink, ...finType.factValue },
  aboutTitle: { marginTop: 8, color: FIN_COLORS.ink, fontWeight: '600', ...finType.about },
  cardsAfterAbout: { marginTop: finLayout.cardsAfterAbout },
});

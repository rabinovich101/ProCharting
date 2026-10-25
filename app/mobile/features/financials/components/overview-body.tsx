import { useMemo } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import type {
  CompanyProfileModel,
  FinancialsTabId,
  OverviewCard,
} from '../../../../procharts/features/financials/types.ts';
import type { FinancialsReady } from '../../../../procharts/types/financials.ts';
import { FIN_COLORS } from '../lib/financials-colors';
import { finType } from '../lib/financials-layout';
import {
  buildOverviewModel,
  hasPendingSection,
  listKeyFactSlots,
  NO_VALUE,
  resolveSectionView,
} from '../lib/financials-view-models';
import { openExternalLink } from '../lib/open-external-link';
import { FINANCIALS_PILLS } from '../lib/symbol-page-tabs';
import { CompanyAbout } from './company-about';
import { FinBody, FinSection, type SectionMeta } from './fin-section';
import { FinancialsGlyph } from './financials-glyph';
import { FinancialsSpinner, FinancialsState, UnavailableLine } from './financials-state';
import { KeyFactList, type KeyFactItem } from './key-fact-list';

/**
 * The Overview pill. Phase 7 wave 5 draws Key facts: the facts, "Price as of" and About. The chart
 * sections (Ownership and Capital structure among them, whose rows key to their charts) come in
 * wave 6. A label whose tab is built opens it.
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
      {keyFactsView.kind === 'loading' ? (
        <FinancialsState spinner copy="Loading financials" />
      ) : (
        <FinSection
          testID="financials-key-facts"
          title="Key facts"
          meta={
            keyFactsView.kind === 'cards' && model.keyFacts.status === 'ready'
              ? priceMeta(model.keyFacts.model.priceDateLabel)
              : null
          }
        >
          {keyFactsView.kind === 'line' ? (
            <UnavailableLine text={keyFactsView.message} />
          ) : (
            <>
              <KeyFactList items={factItems} />
              <ProfileAbout key={response.symbol} profile={model.profile} />
            </>
          )}
        </FinSection>
      )}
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
});

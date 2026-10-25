import type { ReactNode } from 'react';

import type { FinancialsTabId } from '../../../../procharts/features/financials/types.ts';
import type { OverviewSectionView } from '../../../../procharts/features/financials/lib/overview/overview-layout.ts';
import { FINANCIALS_PILLS } from '../lib/symbol-page-tabs';
import { FinCards, FinSection, type SectionMeta } from './fin-section';
import { UnavailableLine } from './financials-state';
import { FundSectionSpinner } from './fund-profile-states';

/** A pill the app draws (`FINANCIALS_PILLS`' `built`): only those get a title chevron. */
const isBuiltPill = (tab: FinancialsTabId): boolean =>
  FINANCIALS_PILLS.some((pill) => pill.id === tab && pill.built);

/**
 * An Overview section (the web's `OverviewSection`): the 20/600 head, its chevron when `linkTab`
 * is a built pill, the sub and, while the cards render, the meta. Loading keeps the head over the
 * 28px spinner (D10; no skeleton figures), `line` puts the section's one line under it, and `cards`
 * draws the children 32 apart (`FinCards`). A child that is a fragment of cards (Segment revenue,
 * Earnings) spreads into the same column, so its cards take the 32 too.
 */
export function OverviewSection({
  title,
  sub,
  linkTab,
  onTabSelect,
  view,
  meta = null,
  testID,
  children,
}: {
  title: string;
  sub?: string;
  /** The tab the title opens (`listOverviewSectionLinks`), or `null` for a plain title. */
  linkTab: FinancialsTabId | null;
  onTabSelect: (tab: FinancialsTabId) => void;
  view: OverviewSectionView;
  /** Shown on the title's line while the section draws its cards ("Price as of"). */
  meta?: SectionMeta | null;
  testID?: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <FinSection
      testID={testID}
      title={title}
      sub={sub}
      meta={view.kind === 'cards' ? meta : null}
      onTitlePress={
        linkTab !== null && isBuiltPill(linkTab) ? (): void => onTabSelect(linkTab) : undefined
      }
    >
      {view.kind === 'loading' ? (
        <FundSectionSpinner label={title} />
      ) : view.kind === 'line' ? (
        <UnavailableLine text={view.message} />
      ) : (
        <FinCards>{children}</FinCards>
      )}
    </FinSection>
  );
}

'use client';

import { Skeleton } from '@/components/ui/skeleton';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import { CompanyAbout } from '@/features/financials/components/overview/company-about';
import type {
  CompanyProfileModel,
  FinancialsTabId,
  KeyFactsModel,
  OverviewCard,
} from '@/features/financials/types';
import {
  listKeyFactSlots,
  type ProfileFactId,
} from '@/features/financials/lib/overview/overview-layout';
import { NO_VALUE } from '@/lib/financial-number-format';
import { cn } from '@/lib/utils';

/**
 * About while the profile loads: three 16px lines, 664 / 640 / 420 of its 664px width at a
 * 1374–1853 area, in proportion at the others.
 */
const ABOUT_SKELETON_WIDTHS = ['100%', '96.39%', '63.25%'] as const;

/** "Price as of Oct 9, 2026": the settled close every price-dependent Overview figure uses. */
export function KeyFactsPriceMeta({ dateLabel }: { dateLabel: string }) {
  return (
    <span className="fin-meta">
      Price as of <span className="value">{dateLabel}</span>
    </span>
  );
}

interface ProfileFactValueProps {
  id: ProfileFactId;
  profile: OverviewCard<CompanyProfileModel>;
}

/**
 * A profile slot's value: the 120 × 20 skeleton while loading, the muted line when unavailable,
 * else the value or — for a field the document does not send. CEO and Website wrap in their
 * column; Website is one link to the stored URL in a new tab, the glyph inside it.
 */
function ProfileFactValue({ id, profile }: ProfileFactValueProps) {
  if (profile.status === 'loading') {
    return (
      <div className="fin-fact-value">
        <Skeleton width={120} height={20} />
      </div>
    );
  }
  if (profile.status === 'unavailable') {
    return (
      <div className="fin-fact-value">
        <span className="fin-unavailable">{profile.message}</span>
      </div>
    );
  }
  const { model } = profile;
  if (id === 'founded') return <div className="fin-fact-value">{model.founded ?? NO_VALUE}</div>;
  if (id === 'ceo') return <div className="fin-fact-value is-text">{model.ceo ?? NO_VALUE}</div>;
  return (
    <div className="fin-fact-value is-text">
      {model.website === null ? (
        NO_VALUE
      ) : (
        <a
          className="fin-ext-link"
          href={model.website.href}
          target="_blank"
          rel="noopener noreferrer"
        >
          {model.website.host}
          <FinancialsIcon name="external" className="fin-ext" />
        </a>
      )}
    </div>
  );
}

/** About under the grid: the collapsible text, or its skeleton, muted line or —. */
function ProfileAbout({ profile }: { profile: OverviewCard<CompanyProfileModel> }) {
  if (profile.status === 'ready' && profile.model.about !== null) {
    return <CompanyAbout text={profile.model.about} />;
  }
  return (
    <div className={cn('fin-about', profile.status === 'loading' && 'is-loading')}>
      <div className="fin-fact-label">About</div>
      {profile.status === 'loading' ? (
        ABOUT_SKELETON_WIDTHS.map((width) => <Skeleton key={width} width={width} height={16} />)
      ) : (
        <p className={profile.status === 'unavailable' ? 'fin-unavailable' : 'fin-about-text'}>
          {profile.status === 'unavailable' ? profile.message : NO_VALUE}
        </p>
      )}
    </div>
  );
}

interface KeyFactsProps {
  model: KeyFactsModel;
  /** Founded, CEO, Website and About: their own state, so the rest renders while they load. */
  profile: OverviewCard<CompanyProfileModel>;
  onTabSelect: (tab: FinancialsTabId) => void;
}

/**
 * The Key facts grid and About (financials-overview.html): a fact whose tab is built opens it
 * from its label; the profile facts keep their label and slot in every state.
 */
export function KeyFacts({ model, profile, onTabSelect }: KeyFactsProps) {
  return (
    <>
      <div className="fin-facts">
        {listKeyFactSlots(model.facts).map((slot) => {
          if (slot.kind === 'profile') {
            return (
              <div key={slot.id}>
                <div className="fin-fact-label">{slot.label}</div>
                <ProfileFactValue id={slot.id} profile={profile} />
              </div>
            );
          }
          const { fact } = slot;
          const { linkTab } = fact;
          return (
            <div key={fact.id}>
              {linkTab === null ? (
                <div className="fin-fact-label">{fact.label}</div>
              ) : (
                <button
                  type="button"
                  className="fin-fact-label is-link"
                  onClick={() => onTabSelect(linkTab)}
                >
                  <span className="fin-fact-label-text">{fact.label}</span>
                  <FinancialsIcon name="chev" className="fin-chev" />
                </button>
              )}
              <div className="fin-fact-value">
                {fact.text}
                {fact.unit === null ? null : <span className="fin-unit">{fact.unit}</span>}
              </div>
            </div>
          );
        })}
      </div>
      <ProfileAbout profile={profile} />
    </>
  );
}

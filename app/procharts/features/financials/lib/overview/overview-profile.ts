/**
 * Key facts Founded, CEO, Website and About (design/DESIGN.md § Financials view, Key facts profile
 * and About), from the quote document's revision-2 `profile` block. Pure.
 */
import {
  buildUnavailableCard,
  PROFILE_UNAVAILABLE_COPY,
} from '@/features/financials/lib/overview/overview-copy';
import { readWebsiteHost, type QuoteBlockState } from '@/features/financials/lib/quote-document';
import type { CompanyProfileModel, OverviewCard } from '@/features/financials/types';

import type { TradingViewQuoteProfile } from '../../../../../../packages/scanner-core/src/financials/document.ts';

/**
 * The Website fact: the stored URL the link opens and the host it prints ("ao-inc.com"); `null`
 * when the document sends none or one the app cannot print.
 */
const buildWebsite = (href: string | null): CompanyProfileModel['website'] => {
  if (href === null) return null;
  const host = readWebsiteHost(href);
  return host === null ? null : { host, href };
};

/**
 * The profile card from `readQuoteProfileState`: each field as printed, `null` where the document
 * sends none (the slot prints —); loading while the quote document is fetched or refreshed; the
 * "Not available yet" / "Not available right now" lines otherwise.
 */
export const buildCompanyProfileCard = (
  state: QuoteBlockState<TradingViewQuoteProfile>,
): OverviewCard<CompanyProfileModel> => {
  if (state.status === 'loading') return { status: 'loading' };
  if (state.status === 'unavailable') {
    return buildUnavailableCard(
      'source-unavailable',
      state.reason === 'not-stored-yet'
        ? PROFILE_UNAVAILABLE_COPY.notStoredYet
        : PROFILE_UNAVAILABLE_COPY.sourceUnavailable,
    );
  }
  const { founded, ceo, website, about } = state.block;
  return {
    status: 'ready',
    model: {
      founded: founded === null ? null : String(founded),
      ceo,
      website: buildWebsite(website),
      about,
    },
  };
};

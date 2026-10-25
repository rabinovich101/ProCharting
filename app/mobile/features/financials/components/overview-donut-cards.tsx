import type {
  DividendSummaryModel,
  OverviewCard,
  OwnershipModel,
  SegmentRevenueCardModel,
  ValuationSummaryModel,
} from '../../../../procharts/features/financials/types.ts';

// The Overview donut cards. Stubs that draw nothing until wave 6 package C6 replaces them; the
// names and props are final.

/** Key facts › Ownership: the 160 donut over its side legend. */
export function OwnershipCard(_props: {
  card: OverviewCard<OwnershipModel>;
}): React.JSX.Element | null {
  return null;
}

/** Valuation › Summary: the 160 ring donut over its chips and the P/E and P/S rows. */
export function ValuationSummaryCard(_props: {
  card: OverviewCard<ValuationSummaryModel>;
}): React.JSX.Element | null {
  return null;
}

/** Segment revenue: the By source and By country cards, a 160 donut each. */
export function SegmentRevenueCards(_props: {
  bySource: OverviewCard<SegmentRevenueCardModel>;
  byCountry: OverviewCard<SegmentRevenueCardModel>;
}): React.JSX.Element | null {
  return null;
}

/** Dividends › Dividend summary: the 120 donut over its chips and rows. */
export function DividendSummaryCard(_props: {
  card: OverviewCard<DividendSummaryModel>;
}): React.JSX.Element | null {
  return null;
}

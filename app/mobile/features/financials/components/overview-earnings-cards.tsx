import type {
  EarningsCardModel,
  OverviewCard,
  PeriodModels,
} from '../../../../procharts/features/financials/types.ts';

/**
 * The Overview Earnings section: the Revenue card, then the Earnings card, each a dot plot. A stub
 * that draws nothing until wave 6 package C6 replaces it; the name and props are final.
 */
export function EarningsCards(_props: {
  revenue: OverviewCard<PeriodModels<EarningsCardModel>>;
  eps: OverviewCard<PeriodModels<EarningsCardModel>>;
}): React.JSX.Element | null {
  return null;
}

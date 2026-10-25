import type {
  CapitalStructureModel,
  OverviewCard,
  PeriodModels,
  RevenueConversionModel,
} from '../../../../procharts/features/financials/types.ts';

// The Overview waterfall cards. Stubs that draw nothing until wave 6 package C6 replaces them; the
// names and props are final.

/** Key facts › Capital structure: the split waterfall beside its side legend. */
export function CapitalStructureCard(_props: {
  card: OverviewCard<CapitalStructureModel>;
}): React.JSX.Element | null {
  return null;
}

/** Growth and Profitability › Revenue to profit conversion: the waterfall card with its toggle. */
export function RevenueConversionCard(_props: {
  card: OverviewCard<PeriodModels<RevenueConversionModel>>;
}): React.JSX.Element | null {
  return null;
}

/**
 * Breakdown by region (design/DESIGN.md § Financials view → Fund Profile, decision 7): the seven
 * regions as a percentage list. TradingView's `etf_region_exposure` also carries Cash and, for some
 * bond funds, N/A (BND −0.22); both are dropped and the regions are rescaled to 100, as TradingView
 * rescales them (SPY: North America 97.74 of 99.72 → 98.02%). Pure.
 */
import { formatPercentFigure } from '../../../../lib/financial-number-format.ts';

import type { TradingViewFundRegions } from '../../../../../../packages/scanner-core/src/financials/document.ts';

/** TradingView's region names, in its order for regions of equal weight. */
const REGIONS = [
  'North America',
  'Latin America',
  'Europe',
  'Asia',
  'Africa',
  'Middle East',
  'Pacific',
] as const;

export type FundRegion = (typeof REGIONS)[number];

/** Our names for the list: TradingView's "Pacific" is Oceania. */
const REGION_LABELS: Readonly<Record<FundRegion, string>> = {
  'North America': 'North America',
  'Latin America': 'Latin America',
  Europe: 'Europe',
  Asia: 'Asia',
  Africa: 'Africa',
  'Middle East': 'Middle East',
  Pacific: 'Oceania',
};

export interface FundRegionRow {
  region: FundRegion;
  label: string;
  /** 0–100, of the seven regions together. */
  share: number;
  /** "98.02%". */
  text: string;
}

const isRegion = (name: string): name is FundRegion => (REGIONS as readonly string[]).includes(name);

/**
 * The seven rows, largest share first (ties in TradingView's region order), or `null` when the
 * fund published no region weights above zero. A negative weight counts as none; a region sent
 * twice keeps its first weight.
 */
export const buildFundRegionRows = (regions: TradingViewFundRegions): FundRegionRow[] | null => {
  if (regions.status !== 'ok') return null;
  const weights = new Map<FundRegion, number>();
  for (const { name, weight } of regions.regions) {
    if (isRegion(name) && !weights.has(name)) weights.set(name, Math.max(0, weight ?? 0));
  }
  const total = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return null;
  return REGIONS.map((region, order) => ({
    region,
    order,
    share: ((weights.get(region) ?? 0) / total) * 100,
  }))
    .sort((left, right) => right.share - left.share || left.order - right.order)
    .map(({ region, share }) => ({
      region,
      label: REGION_LABELS[region],
      share,
      text: formatPercentFigure(share),
    }));
};

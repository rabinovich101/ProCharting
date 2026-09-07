import type {
  WatchlistAsset,
  WatchlistSection,
  WatchlistSort,
  WatchlistTab,
} from '../types/watchlist';

const TAB_CATEGORIES: Record<WatchlistTab, readonly WatchlistAsset['category'][]> = {
  Watchlist: ['index', 'etf', 'stock'],
  Stocks: ['stock'],
  Crypto: ['crypto'],
  ETFs: ['etf'],
};

const SECTION_GROUPS = [
  { id: 'market', title: '', categories: ['index', 'etf'] },
  { id: 'stocks', title: 'Stocks', categories: ['stock'] },
  { id: 'crypto', title: 'Crypto', categories: ['crypto'] },
] as const;

const numberFormatters = new Map<number, Intl.NumberFormat>();

function formatNumber(value: number, decimals: number): string {
  let formatter = numberFormatters.get(decimals);
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    numberFormatters.set(decimals, formatter);
  }
  return formatter.format(value === 0 ? 0 : value).replace('-', '−');
}

function formatSignedNumber(value: number, decimals: number): string {
  const sign = value < 0 ? '−' : value > 0 ? '+' : '';
  return `${sign}${formatNumber(Math.abs(value), decimals)}`;
}

export function sortAssets(assets: WatchlistAsset[], sort: WatchlistSort): WatchlistAsset[] {
  switch (sort) {
    case 'default':
      return assets;
    case 'symbol':
      return assets.sort((first, second) =>
        (first.displaySymbol ?? first.symbol).localeCompare(
          second.displaySymbol ?? second.symbol,
          'en-US',
        ),
      );
    case 'change':
      return assets.sort((first, second) => {
        if (first.changePercent === null) return second.changePercent === null ? 0 : 1;
        if (second.changePercent === null) return -1;
        return second.changePercent - first.changePercent;
      });
    default: {
      const exhaustiveSort: never = sort;
      throw new Error(`Unknown watchlist sort: ${String(exhaustiveSort)}`);
    }
  }
}

/**
 * Keep market groups intact while searching or sorting, without modifying the source collection.
 * @returns Nonempty sections; the main Watchlist excludes the separate Crypto collection.
 */
export function buildWatchlistSections(
  assets: readonly WatchlistAsset[],
  tab: WatchlistTab,
  query: string,
  sort: WatchlistSort,
): WatchlistSection[] {
  const normalizedQuery = query.trim().toLocaleLowerCase('en-US');
  const matchingAssets = assets.filter(
    (asset) =>
      TAB_CATEGORIES[tab].includes(asset.category) &&
      `${asset.symbol} ${asset.name}`.toLocaleLowerCase('en-US').includes(normalizedQuery),
  );
  return SECTION_GROUPS.map((section) => ({
    id: section.id,
    title: section.title,
    data: sortAssets(
      matchingAssets.filter((asset) =>
        section.categories.some((category) => category === asset.category),
      ),
      sort,
    ),
  })).filter((section) => section.data.length > 0);
}

/** @returns A grouped quote with the asset's fixed decimal precision and no currency symbol. */
export function formatPrice(asset: WatchlistAsset): string {
  return asset.price === null ? '—' : formatNumber(asset.price, asset.decimals);
}

/** @returns The signed absolute price movement at the asset's quote precision. */
export function formatChange(asset: WatchlistAsset): string {
  return asset.change === null ? '—' : formatSignedNumber(asset.change, asset.decimals);
}

/**
 * @param value - Percentage points, so 1.5 means 1.50 percent.
 * @returns Signed percentage points to two decimals; zero has no sign.
 */
export function formatPercent(value: number | null): string {
  if (value === null) return '—';
  return `${formatSignedNumber(value, 2)}%`;
}

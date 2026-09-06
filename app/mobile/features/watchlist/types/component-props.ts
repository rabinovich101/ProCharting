import type { WatchlistAsset, WatchlistSort, WatchlistTab } from './watchlist';

export type AssetBadgeProps = { asset: WatchlistAsset };
export type QuoteRowProps = AssetBadgeProps & { onAssetPress: (asset: WatchlistAsset) => void };
export type WatchlistHeaderProps = {
  searching: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  onSearchToggle: () => void;
  onOptionsOpen: () => void;
};
export type WatchlistTabsProps = {
  selected: WatchlistTab;
  onTabSelect: (tab: WatchlistTab) => void;
};
export type WatchlistSheetsProps = {
  selectedAsset: WatchlistAsset | null;
  optionsOpen: boolean;
  sort: WatchlistSort;
  onQuoteClose: () => void;
  onOptionsClose: () => void;
  onSortChange: (sort: WatchlistSort) => void;
};

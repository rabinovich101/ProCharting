import type { WatchlistAsset, WatchlistSort } from './watchlist';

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
  tabs: readonly { id: string; name: string }[];
  selected: string | null;
  onTabSelect: (tab: string) => void;
};
export type WatchlistSheetsProps = {
  selectedAsset: WatchlistAsset | null;
  optionsOpen: boolean;
  sort: WatchlistSort;
  onQuoteClose: () => void;
  onOptionsClose: () => void;
  onSortChange: (sort: WatchlistSort) => void;
};

import type { QuoteBook } from '../lib/quote-book';
import type { WatchlistAsset, WatchlistSort } from './watchlist';

export type AssetBadgeProps = { asset: WatchlistAsset };
export type QuoteRowProps = AssetBadgeProps & {
  /** Holds the row's newest quote; `asset` names the row. */
  book: QuoteBook;
  reduceMotion: boolean;
  onAssetPress: (asset: WatchlistAsset) => void;
};
export type FlashPriceProps = {
  value: number | null;
  text: string;
  /** Keeps the changed digits coloured and drops the whole-number step. */
  reduceMotion: boolean;
};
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
  optionsOpen: boolean;
  sort: WatchlistSort;
  onOptionsClose: () => void;
  onSortChange: (sort: WatchlistSort) => void;
};

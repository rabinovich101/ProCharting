import type { ReactNode } from 'react';

export type IconName =
  | 'brand'
  | 'watchlist'
  | 'chart'
  | 'explore'
  | 'community'
  | 'menu'
  | 'back'
  | 'search'
  | 'more'
  | 'close'
  | 'check'
  | 'expand'
  | 'collapse'
  | 'candles'
  | 'line'
  | 'area'
  | 'info'
  | 'swap'
  | 'clock';

export type IconProps = {
  name: IconName;
  size?: number;
  color?: string;
};

export type SheetProps = {
  title: string;
  closeLabel: string;
  visible: boolean;
  onSheetClose: () => void;
  children: ReactNode;
  /** A full-height sheet for content that owns the keyboard, like search. */
  variant?: 'sheet' | 'full';
  /** Replaces the title row; the sheet still announces `title` as its accessible name. */
  header?: ReactNode;
  /** False when the content brings its own list; a list inside a ScrollView cannot virtualize. */
  scroll?: boolean;
  testID?: string;
};

export type BottomDestination = 'Watchlist' | 'Chart';

export type BottomNavigationProps = {
  selected: BottomDestination;
  /** Chart needs a symbol to open; a collection still loading has none. */
  chartEnabled: boolean;
  onWatchlistPress: () => void;
  onChartPress: () => void;
  onMenuPress: () => void;
};

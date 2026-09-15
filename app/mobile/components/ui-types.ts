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
  | 'check';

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
};

export type BottomDestination = 'Watchlist' | 'Chart';

export type BottomNavigationProps = {
  selected: BottomDestination;
  /** Chart stays unavailable until a symbol has been opened this session. */
  chartEnabled: boolean;
  onWatchlistPress: () => void;
  onChartPress: () => void;
  onMenuPress: () => void;
};

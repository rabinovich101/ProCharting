import type { ReactNode } from 'react';

export type IconName =
  | 'brand'
  | 'watchlist'
  | 'chart'
  | 'explore'
  | 'community'
  | 'menu'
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

export type BottomNavigationProps = {
  onWatchlistPress: () => void;
  onMenuPress: () => void;
};

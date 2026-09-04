import type { MarketSession } from '../components/market-session';

export interface WatchlistQuote {
  last: number;
  change: number;
  changePercent: number;
  high: number;
  low: number;
  volume: number;
  quoteVolume: number;
  session?: MarketSession;
  // The pre/post move against the last *regular* close, present only while the
  // "Extended hours change %" column is on and the exchange is actually in `pre` or
  // `post`. The extended *price* is not carried here: the watchlist shows the move
  // only, and the legend and details block get the price off the SSE relay.
  extendedChangePercent?: number;
}

// Live extended-hours readout for one ticker, pushed by the Yahoo relay.
export interface StockSessionQuote {
  session: MarketSession;
  extendedPrice?: number;
  extendedChange?: number;
  extendedChangePercent?: number;
  extendedTime?: number;
}

// Multiple named watchlists, each grouped into collapsible sections (TV's
// "Watchlist ⌄" menu: Create new list / Make a copy / Add section / etc).
export interface WatchlistSection {
  id: string;
  name: string;
  collapsed: boolean;
  symbols: string[];
}

export interface WatchlistList {
  id: string;
  name: string;
  shared: boolean;
  createdAt: number;
  updatedAt: number;
  sections: WatchlistSection[];
}

// "Settings" (⋯) dropdown on the Watchlist widget — table view toggle, per-column
// visibility, and symbol/name + logo display, mirroring TV's watchlist settings menu.
export interface WatchlistColumnSettings {
  last: boolean;
  change: boolean;
  changePercent: boolean;
  extendedChangePercent: boolean;
  volume: boolean;
}

// Widths (px) of the numeric columns, dragged by the dividers in the header row.
// The Symbol track stays elastic (`minmax(36px, 1fr)`) so the panel's own resizer
// keeps feeding it, which is why it has no entry here.
export interface WatchlistColumnWidths {
  last: number;
  change: number;
  changePercent: number;
  extendedChangePercent: number;
  volume: number;
}

export interface WatchlistDisplaySettings {
  tableView: boolean;
  columns: WatchlistColumnSettings;
  columnWidths: WatchlistColumnWidths;
  showLogo: boolean;
  symbolDisplay: 'symbol' | 'name';
}

// The three modal surfaces of the watchlist header: the rename/create/copy name prompt,
// and the "Advanced view" table's sort state. Split out of `chart-workspace.tsx` in 6.4a-2
// so `components/watchlist-dialogs.tsx` can name them; the state itself stays in
// `ChartWorkspace` and the setters arrive as props.
export type WatchlistSortColumn =
  | 'symbol'
  | 'last'
  | 'change'
  | 'changePercent'
  | 'extendedChangePercent'
  | 'volume';

export interface WatchlistAdvancedSort {
  column: WatchlistSortColumn;
  direction: 'asc' | 'desc';
}

export interface WatchlistNameDialogState {
  mode: 'rename' | 'create' | 'copy';
  value: string;
}

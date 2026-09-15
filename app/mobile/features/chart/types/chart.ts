export type Candle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

/** The symbol page's range row. */
export type RangeId = '1D' | '5D' | '1M' | '3M' | 'YTD' | '1Y' | '5Y' | 'All';

/** The Chart tab's interval sheet: exactly the set both history endpoints accept. */
export type IntervalId = '1m' | '5m' | '15m' | '30m' | '1H' | '4H' | '8H' | '12H' | '1D' | '1W' | '1M';

export type ChartStyle = 'candles' | 'line' | 'area';

export type AxisSide = 'left' | 'right';

/** One history request, however it was chosen. */
export type Timeframe = {
  id: string;
  /** Candle interval accepted by both the stocks and Binance history endpoints. */
  interval: string;
  limit: number;
  /** Intraday timeframes label their time axis with a clock, the rest with a date. */
  intraday: boolean;
};

export type ChartRange = {
  id: RangeId;
  interval: string;
  /** Bars per venue: a stock's session is 78 five-minute bars, a pair's day is 288. */
  bars: { stocks: number; binance: number } | 'calendar';
  intraday: boolean;
  /** Label of the range return under the quote; null where it would restate the quote. */
  suffix: string | null;
};

export type ChartInterval = { id: IntervalId; interval: string; intraday: boolean };

/** What the Chart tab is showing: an interval from the sheet, or a date range from it. */
export type ChartSelection = { kind: 'interval'; id: IntervalId } | { kind: 'range'; id: RangeId };

export type ChartStatus = 'loading' | 'ready' | 'empty' | 'error';

/** The Chart tab's window onto the loaded series: first visible index and column count. */
export type ChartViewport = { start: number; count: number };

/** How the time axis is labelled: a clock intraday, a day within a year, months beyond it. */
export type TimeLabelMode = 'clock' | 'day' | 'month';

export type CandleDirection = 'up' | 'down';

export type CandleShape = {
  direction: CandleDirection;
  /** Centre of the column; the wick sits on it. */
  centre: number;
  wickTop: number;
  wickBottom: number;
  bodyLeft: number;
  bodyWidth: number;
  bodyTop: number;
  bodyHeight: number;
};

export type PriceTick = { y: number; label: string };
export type TimeTick = { x: number; label: string; anchor: 'start' | 'middle' | 'end' };

export type ChartLayout = {
  /** Where the plot starts: the gutter's width on a left axis, zero on a right one. */
  plotLeft: number;
  plotWidth: number;
  plotHeight: number;
  topPad: number;
  pitch: number;
  /** Start-anchored x of every price label. */
  axisLabelX: number;
  /** Columns the plot is divided into; more than the drawn candles when panned past the end. */
  columns: number;
  candles: CandleShape[];
  priceTicks: PriceTick[];
  timeTicks: TimeTick[];
  /** The drawn range's direction: last close against first open. Colors line and area. */
  direction: CandleDirection;
  linePath: string;
  areaPath: string;
  /** The previous-close rule, when the quote supplies one inside the drawn range. */
  reference: { y: number } | null;
  /** The series' last close: its rule when inside the range, its tag clamped to the axis. */
  lastPrice: { y: number; label: string; direction: CandleDirection; inRange: boolean } | null;
};

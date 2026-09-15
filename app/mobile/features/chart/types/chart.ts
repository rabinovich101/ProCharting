export type Candle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

export type TimeframeId = '1D' | '1W' | '1M' | '3M' | '1Y' | '5Y';

export type Timeframe = {
  id: TimeframeId;
  /** Candle interval accepted by both the stocks and Binance history endpoints. */
  interval: string;
  limit: number;
  /** Intraday timeframes label their time axis with a clock, the rest with a date. */
  intraday: boolean;
};

export type ChartStatus = 'loading' | 'ready' | 'empty' | 'error';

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
  plotWidth: number;
  plotHeight: number;
  candles: CandleShape[];
  priceTicks: PriceTick[];
  timeTicks: TimeTick[];
};

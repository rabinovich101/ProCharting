import type { ChartStyle } from '@/features/chart/state/chart-workspace-store';

import type { MenuOption } from '../components/toolbar-dropdown';

export const CHART_STYLE_OPTIONS: Array<MenuOption<ChartStyle>> = [
  { value: 'bars', label: 'Bars', shortLabel: 'Bars', description: 'OHLC bars', group: 'Candlestick' },
  { value: 'candles', label: 'Candles', shortLabel: 'Candle', description: 'OHLC candles', group: 'Candlestick' },
{ value: 'hollow-candles', label: 'Hollow candles', shortLabel: 'Hollow', description: 'Outline candles', group: 'Candlestick' },
{ value: 'volume-candles', label: 'Volume candles', shortLabel: 'Vol candle', description: 'Width scaled by volume', group: 'Candlestick' },
  { value: 'volume-footprint', label: 'Volume footprint', shortLabel: 'Footprint', description: 'Buy/sell volume rows', group: 'Candlestick' },
  { value: 'time-price-opportunity', label: 'Time Price Opportunity', shortLabel: 'TPO', description: 'Market Profile time-at-price rows', group: 'Candlestick' },
  { value: 'session-volume-profile', label: 'Session volume profile', shortLabel: 'SVP', description: 'Volume-at-price per session', group: 'Candlestick' },
{ value: 'line', label: 'Line', shortLabel: 'Line', description: 'Close price line', group: 'Line' },
  { value: 'line-markers', label: 'Line with markers', shortLabel: 'Line+', description: 'Line with point markers', group: 'Line' },
  { value: 'step-line', label: 'Step line', shortLabel: 'Step', description: 'Stepped close price line', group: 'Line' },
  { value: 'area', label: 'Area', shortLabel: 'Area', description: 'Filled close price line', group: 'Area' },
  { value: 'hlc-area', label: 'HLC area', shortLabel: 'HLC', description: 'High/low/close bands', group: 'Area' },
  { value: 'baseline', label: 'Baseline', shortLabel: 'Baseline', description: 'Split above/below a baseline', group: 'Area' },
  { value: 'columns', label: 'Columns', shortLabel: 'Columns', description: 'Close price columns', group: 'Bars' },
  { value: 'high-low', label: 'High-low', shortLabel: 'Hi-Lo', description: 'High/low range only', group: 'Bars' },
  { value: 'heikin-ashi', label: 'Heikin Ashi', shortLabel: 'HA', description: 'Smoothed trend candles', group: 'Heikin Ashi' },
  { value: 'renko', label: 'Renko', shortLabel: 'Renko', description: 'Fixed price-box bricks', group: 'Non-standard' },
  { value: 'line-break', label: 'Line break', shortLabel: 'LineBrk', description: '3-line break bricks', group: 'Non-standard' },
  { value: 'kagi', label: 'Kagi', shortLabel: 'Kagi', description: 'Reversal-based line', group: 'Non-standard' },
  { value: 'point-figure', label: 'Point & figure', shortLabel: 'P&F', description: 'X/O box columns', group: 'Non-standard' },
  { value: 'range', label: 'Range', shortLabel: 'Range', description: 'Fixed price-range bars', group: 'Non-standard' },
];

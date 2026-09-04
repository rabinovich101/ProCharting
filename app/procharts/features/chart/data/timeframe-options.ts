/**
 * The timeframes the chart offers, in menu order. Lives in `data/` because two
 * unrelated readers need the same list: the header dropdown renders it, and a new
 * drawing seeds one visibility flag per timeframe from it.
 */
export const TIMEFRAME_OPTIONS: Array<{
  value: string;
  label: string;
  description: string;
}> = [
  { value: '1m', label: '1m', description: '1 minute' },
  { value: '5m', label: '5m', description: '5 minutes' },
  { value: '15m', label: '15m', description: '15 minutes' },
  { value: '30m', label: '30m', description: '30 minutes' },
  { value: '1h', label: '1H', description: '1 hour' },
  { value: '4h', label: '4H', description: '4 hours' },
  { value: '8h', label: '8H', description: '8 hours' },
  { value: '12h', label: '12H', description: '12 hours' },
  { value: '1d', label: '1D', description: '1 day' },
  { value: '1w', label: '1W', description: '1 week' },
  { value: '1M', label: '1M', description: '1 month' },
];
export const DRAWING_TIMEFRAME_VALUES = TIMEFRAME_OPTIONS.map((option) => option.value);

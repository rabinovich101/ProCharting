// TradingView's `change|1W` and `change|1M`: the last price against the close of the last completed
// week or month before the one the row's bar falls in. Not `Perf.W` / `Perf.1M`, which look back a
// rolling 7 or 30 days. The scanner snapshot stores that close on each daily row
// (`previous_week_close`, `previous_month_close`) and the percentage is taken when rows are read.

/** `(price / reference - 1) * 100`, or undefined when either side is missing or not positive. */
export const periodChangePercent = (price: number, reference: number | undefined): number | undefined =>
  reference !== undefined && reference > 0 && price > 0 ? (price / reference - 1) * 100 : undefined;

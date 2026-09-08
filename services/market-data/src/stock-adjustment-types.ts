export const STOCK_ADJUSTMENT_CHECK_INTERVAL_MS = 15 * 60_000;

export interface StockSplit {
  time: number;
  numerator: number;
  denominator: number;
}

export interface StockAdjustmentState {
  signature: string | null;
  epoch: number;
  checkedAt: number | null;
  pending: boolean;
}

/** An unverified basis must never be published as authoritative candle history. */
export class StockAdjustmentPendingError extends Error {
  readonly adjustmentEpoch: number;

  constructor(adjustmentEpoch = 0) {
    super('Stock history is being updated after a corporate action. Retry shortly.');
    this.name = 'StockAdjustmentPendingError';
    this.adjustmentEpoch = adjustmentEpoch;
  }
}

interface StockAdjustmentState {
  readonly epoch: number;
  readonly pending: boolean;
  readonly revision: number;
}

const initialState: StockAdjustmentState = { epoch: 0, pending: false, revision: 0 };
// Zero is implicit; retain barriers only for symbols that actually change basis.
const states = new Map<string, StockAdjustmentState>();
const symbolKey = (venue: string, symbol: string) => `${venue}:${symbol.trim().toUpperCase()}`;

export const parseStockAdjustmentEpoch = (value: string | null): number => {
  if (value === null || !/^\d+$/.test(value)) return 0;
  const epoch = Number(value);
  return Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : 0;
};

export class StockAdjustmentPendingError extends Error {
  readonly adjustmentEpoch: number;
  readonly adjustmentPending: boolean;

  constructor(adjustmentEpoch: number, adjustmentPending = true) {
    super(
      adjustmentPending
        ? 'Stock history is being adjusted. Retry shortly.'
        : 'Stock history changed during this request. Retry shortly.',
    );
    this.name = 'StockAdjustmentPendingError';
    this.adjustmentEpoch = adjustmentEpoch;
    this.adjustmentPending = adjustmentPending;
  }
}

export const getStockAdjustmentState = (venue: string, symbol: string): StockAdjustmentState =>
  states.get(symbolKey(venue, symbol)) ?? initialState;

export const markStockAdjustmentPending = (
  venue: string,
  symbol: string,
  epoch: number,
  started?: StockAdjustmentState,
): void => {
  const current = getStockAdjustmentState(venue, symbol);
  if (
    epoch < current.epoch ||
    (started && started.revision < current.revision && epoch <= current.epoch)
  ) {
    return;
  }
  states.set(symbolKey(venue, symbol), {
    epoch,
    pending: true,
    revision: current.revision + (current.pending && epoch === current.epoch ? 0 : 1),
  });
};

/** Reject responses started before a repair, even if their fetch finishes last. */
export const observeStockAdjustmentEpoch = (
  venue: string,
  symbol: string,
  epoch: number,
  started: StockAdjustmentState,
): StockAdjustmentState => {
  const current = getStockAdjustmentState(venue, symbol);
  if (epoch < current.epoch || (started.revision < current.revision && epoch <= started.epoch)) {
    throw new StockAdjustmentPendingError(current.pending ? current.epoch : epoch, current.pending);
  }
  if (epoch !== current.epoch || current.pending) {
    states.set(symbolKey(venue, symbol), {
      epoch,
      pending: false,
      revision: current.revision + 1,
    });
  }
  return getStockAdjustmentState(venue, symbol);
};

export const isStockAdjustmentCurrent = (identity: {
  venue: string;
  symbol: string;
  adjustmentEpoch?: number;
}): boolean => {
  const state = getStockAdjustmentState(identity.venue, identity.symbol);
  return !state.pending && (identity.adjustmentEpoch ?? 0) === state.epoch;
};

export const assertStockAdjustmentCurrent = (identity: {
  venue: string;
  symbol: string;
  adjustmentEpoch?: number;
}): void => {
  if (!isStockAdjustmentCurrent(identity)) {
    const state = getStockAdjustmentState(identity.venue, identity.symbol);
    throw new StockAdjustmentPendingError(
      state.pending ? state.epoch : (identity.adjustmentEpoch ?? 0),
      state.pending,
    );
  }
};

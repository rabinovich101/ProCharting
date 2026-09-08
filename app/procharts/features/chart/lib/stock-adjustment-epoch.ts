/** A stock history rewrite invalidates every interval, including retained history. */
export const parseStockAdjustmentEpoch = (value: unknown): number => {
  const epoch = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof epoch === 'number' && Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : 0;
};

const STORAGE_KEY = 'procharting.stockAdjustmentEpochs';
const MAX_TRACKED_SYMBOLS = 200;
type EpochStorage = Pick<Storage, 'getItem' | 'setItem'>;
interface StockAdjustmentChange {
  symbol: string;
  epoch: number;
  pending: boolean;
}

export const createStockAdjustmentEpochTracker = (storage?: () => EpochStorage | null) => {
  const epochs = new Map<string, number>();
  const pending = new Set<string>();
  const revisions = new Map<string, number>();
  const listeners = new Set<(change: StockAdjustmentChange) => void>();
  let loaded = false;
  const normalize = (symbol: string) => symbol.slice(symbol.lastIndexOf(':') + 1).toUpperCase();
  const load = () => {
    if (loaded) return;
    loaded = true;
    try {
      const saved: unknown = JSON.parse(storage?.()?.getItem(STORAGE_KEY) ?? 'null');
      if (!Array.isArray(saved)) return;
      for (const entry of saved.slice(-MAX_TRACKED_SYMBOLS)) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
        const epoch = parseStockAdjustmentEpoch(entry[1]);
        if (epoch > 0) epochs.set(normalize(entry[0]), epoch);
      }
    } catch {
      // Storage is optional; the next canonical response establishes the epoch.
    }
  };
  const get = (symbol: string) => {
    load();
    return epochs.get(normalize(symbol)) ?? 0;
  };
  const notify = (symbol: string, isPending: boolean) => {
    revisions.set(symbol, (revisions.get(symbol) ?? 0) + 1);
    const change = { symbol, epoch: get(symbol), pending: isPending };
    for (const listener of listeners) listener(change);
  };
  const persistEpoch = (symbol: string, epoch: number) => {
    epochs.delete(symbol);
    epochs.set(symbol, epoch);
    const oldest = epochs.keys().next().value;
    if (epochs.size > MAX_TRACKED_SYMBOLS && oldest !== undefined) epochs.delete(oldest);
    try {
      storage?.()?.setItem(STORAGE_KEY, JSON.stringify([...epochs]));
    } catch {
      // A quota failure only loses warm-cache reuse on the next page load.
    }
  };
  return {
    get,
    revision: (symbol: string) => revisions.get(normalize(symbol)) ?? 0,
    isPending: (symbol: string) => pending.has(normalize(symbol)),
    observe: (symbol: string, value: unknown) => {
      const key = normalize(symbol);
      const previous = get(key);
      const epoch = parseStockAdjustmentEpoch(value);
      if (epoch < previous) return { epoch: previous, changed: false, stale: true };
      const recovered = pending.delete(key);
      const changed = epoch > previous;
      if (changed) persistEpoch(key, epoch);
      if (changed || recovered) notify(key, false);
      return { epoch, changed: changed || recovered, stale: false };
    },
    markPending: (symbol: string, value: unknown = get(symbol)) => {
      const key = normalize(symbol);
      const previous = get(key);
      const epoch = parseStockAdjustmentEpoch(value);
      if (epoch < previous) return;
      const changed = epoch > previous;
      if (changed) persistEpoch(key, epoch);
      if (pending.has(key) && !changed) return;
      pending.add(key);
      notify(key, true);
    },
    subscribe: (listener: (change: StockAdjustmentChange) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export const stockAdjustmentEpochs = createStockAdjustmentEpochTracker(() =>
  typeof window === 'undefined' ? null : window.localStorage,
);

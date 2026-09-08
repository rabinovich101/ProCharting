import { isLakeVenue, type LakeCandleTuple, type LakeVenue } from './market-data';
import { redisJsonCache, setBoundedCacheEntry } from './redis-cache';
import { getStockAdjustmentState, isStockAdjustmentCurrent } from './stock-adjustment-state';

export const STOCK_CANDLE_SNAPSHOT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
export const STOCK_CANDLE_SNAPSHOT_SCHEMA_GENERATION = 1 as const;
export const STOCK_CANDLE_SESSION = 'regular' as const;
export const STOCK_CANDLE_ADJUSTMENT = 'split-adjusted' as const;

const STOCK_CANDLE_SNAPSHOT_VERSION = 2 as const;
const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_MAX_CANDLES = 5_000;
const DEFAULT_CACHE_DEADLINE_MS = 250;
const CLOCK_SKEW_MS = 5 * 60 * 1_000;

export interface StockCandleSnapshotIdentity {
  venue: LakeVenue;
  symbol: string;
  interval: string;
  session: typeof STOCK_CANDLE_SESSION;
  adjustment: typeof STOCK_CANDLE_ADJUSTMENT;
  schemaGeneration: typeof STOCK_CANDLE_SNAPSHOT_SCHEMA_GENERATION;
  adjustmentEpoch?: number;
}

export interface StockCandleSnapshotEnvelope {
  version: typeof STOCK_CANDLE_SNAPSHOT_VERSION;
  identity: StockCandleSnapshotIdentity;
  storedAt: number;
  confirmedAt: number | null;
  coverageLimit: number;
  candles: LakeCandleTuple[];
}

interface StockCandleSnapshotJsonCache {
  get<Value>(key: string, signal?: AbortSignal): Promise<Value | null>;
  set(key: string, value: unknown, ttlMs: number, signal?: AbortSignal): Promise<void>;
}

interface StockCandleSnapshotStoreOptions {
  cache?: StockCandleSnapshotJsonCache;
  cacheDeadlineMs?: number;
  maxCandles?: number;
  maxEntries?: number;
  now?: () => number;
  retentionMs?: number;
}

interface StoreSnapshotOptions {
  confirmed: boolean;
  coverageLimit: number;
}

interface MergeTailOptions {
  confirmed: boolean;
  coverageLimit: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const identitiesMatch = (
  left: StockCandleSnapshotIdentity,
  right: StockCandleSnapshotIdentity,
): boolean =>
  left.venue === right.venue &&
  left.symbol === right.symbol &&
  left.interval === right.interval &&
  left.session === right.session &&
  left.adjustment === right.adjustment &&
  left.schemaGeneration === right.schemaGeneration &&
  (left.adjustmentEpoch ?? 0) === (right.adjustmentEpoch ?? 0);

export const createStockCandleSnapshotIdentity = ({
  venue,
  symbol,
  interval,
  adjustmentEpoch = getStockAdjustmentState(venue, symbol).epoch,
}: Pick<
  StockCandleSnapshotIdentity,
  'venue' | 'symbol' | 'interval' | 'adjustmentEpoch'
>): StockCandleSnapshotIdentity => ({
  venue,
  symbol: symbol.trim().toUpperCase(),
  interval,
  session: STOCK_CANDLE_SESSION,
  adjustment: STOCK_CANDLE_ADJUSTMENT,
  schemaGeneration: STOCK_CANDLE_SNAPSHOT_SCHEMA_GENERATION,
  adjustmentEpoch,
});

export const stockCandleSnapshotKey = (identity: StockCandleSnapshotIdentity): string =>
  [
    'stock-candles',
    `v${STOCK_CANDLE_SNAPSHOT_VERSION}`,
    `g${identity.schemaGeneration}`,
    `e${identity.adjustmentEpoch ?? 0}`,
    identity.venue,
    encodeURIComponent(identity.symbol),
    identity.interval,
    identity.session,
    identity.adjustment,
  ].join(':');

const parseCandleTuple = (value: unknown): LakeCandleTuple | null => {
  const values = Array.isArray(value)
    ? value
    : isRecord(value)
      ? [value.time, value.open, value.high, value.low, value.close, value.volume]
      : null;
  if (!values || values.length !== 6) return null;

  const [time, open, high, low, close, volume] = values;
  if (
    !Number.isSafeInteger(time) ||
    (time as number) <= 0 ||
    typeof open !== 'number' ||
    !Number.isFinite(open) ||
    typeof high !== 'number' ||
    !Number.isFinite(high) ||
    typeof low !== 'number' ||
    !Number.isFinite(low) ||
    typeof close !== 'number' ||
    !Number.isFinite(close) ||
    typeof volume !== 'number' ||
    !Number.isFinite(volume) ||
    volume < 0 ||
    high < Math.max(open, close) ||
    low > Math.min(open, close)
  ) {
    return null;
  }

  return [time as number, open, high, low, close, volume];
};

export const parseCanonicalStockCandleTuples = (
  value: unknown,
  maxCandles = DEFAULT_MAX_CANDLES,
): LakeCandleTuple[] | null => {
  if (!Array.isArray(value) || value.length > maxCandles) return null;

  const candles: LakeCandleTuple[] = [];
  let previousTime = 0;
  for (const rawCandle of value) {
    const candle = parseCandleTuple(rawCandle);
    if (!candle || candle[0] <= previousTime) return null;
    previousTime = candle[0];
    candles.push(candle);
  }
  return candles;
};

const parseIdentity = (value: unknown): StockCandleSnapshotIdentity | null => {
  if (!isRecord(value)) return null;
  const {
    venue,
    symbol,
    interval,
    session,
    adjustment,
    schemaGeneration,
    adjustmentEpoch = 0,
  } = value;
  if (
    typeof venue !== 'string' ||
    !isLakeVenue(venue) ||
    typeof symbol !== 'string' ||
    symbol.length === 0 ||
    symbol !== symbol.trim().toUpperCase() ||
    typeof interval !== 'string' ||
    interval.length === 0 ||
    session !== STOCK_CANDLE_SESSION ||
    adjustment !== STOCK_CANDLE_ADJUSTMENT ||
    schemaGeneration !== STOCK_CANDLE_SNAPSHOT_SCHEMA_GENERATION ||
    !Number.isSafeInteger(adjustmentEpoch) ||
    (adjustmentEpoch as number) < 0
  ) {
    return null;
  }
  return {
    venue,
    symbol,
    interval,
    session,
    adjustment,
    schemaGeneration,
    adjustmentEpoch: adjustmentEpoch as number,
  };
};

export const parseStockCandleSnapshotEnvelope = (
  value: unknown,
  identity: StockCandleSnapshotIdentity,
  now: number,
  retentionMs = STOCK_CANDLE_SNAPSHOT_RETENTION_MS,
  maxCandles = DEFAULT_MAX_CANDLES,
): StockCandleSnapshotEnvelope | null => {
  if (!isRecord(value) || value.version !== STOCK_CANDLE_SNAPSHOT_VERSION) return null;
  const parsedIdentity = parseIdentity(value.identity);
  if (!parsedIdentity || !identitiesMatch(parsedIdentity, identity)) return null;

  const { storedAt, confirmedAt, coverageLimit } = value;
  if (
    !Number.isSafeInteger(storedAt) ||
    (storedAt as number) <= 0 ||
    (storedAt as number) > now + CLOCK_SKEW_MS ||
    now - (storedAt as number) > retentionMs ||
    !Number.isSafeInteger(coverageLimit) ||
    (coverageLimit as number) <= 0 ||
    (coverageLimit as number) > maxCandles ||
    (confirmedAt !== null &&
      (!Number.isSafeInteger(confirmedAt) ||
        (confirmedAt as number) <= 0 ||
        (confirmedAt as number) > (storedAt as number) + CLOCK_SKEW_MS))
  ) {
    return null;
  }

  const candles = parseCanonicalStockCandleTuples(value.candles, maxCandles);
  if (!candles) return null;
  return {
    version: STOCK_CANDLE_SNAPSHOT_VERSION,
    identity: parsedIdentity,
    storedAt: storedAt as number,
    confirmedAt: confirmedAt as number | null,
    coverageLimit: coverageLimit as number,
    candles,
  };
};

const mergeCandleTuples = (
  existing: readonly LakeCandleTuple[],
  incoming: readonly LakeCandleTuple[],
  maxCandles: number,
): LakeCandleTuple[] => {
  const merged: LakeCandleTuple[] = [];
  let existingIndex = 0;
  let incomingIndex = 0;
  while (existingIndex < existing.length || incomingIndex < incoming.length) {
    const existingCandle = existing[existingIndex];
    const incomingCandle = incoming[incomingIndex];
    if (!existingCandle) {
      merged.push(incomingCandle!);
      incomingIndex += 1;
    } else if (!incomingCandle) {
      merged.push(existingCandle);
      existingIndex += 1;
    } else if (existingCandle[0] < incomingCandle[0]) {
      merged.push(existingCandle);
      existingIndex += 1;
    } else if (existingCandle[0] > incomingCandle[0]) {
      merged.push(incomingCandle);
      incomingIndex += 1;
    } else {
      merged.push(incomingCandle);
      existingIndex += 1;
      incomingIndex += 1;
    }
  }
  return merged.length <= maxCandles ? merged : merged.slice(-maxCandles);
};

const replaceCanonicalSuffix = (
  existing: readonly LakeCandleTuple[],
  incoming: readonly LakeCandleTuple[],
  maxCandles: number,
): LakeCandleTuple[] => {
  // The market-data service returns a post-refresh latest-N database read. A
  // fresh empty read therefore proves this identity has no canonical rows and
  // must tombstone an older outage fallback. Degraded callers merge instead.
  if (incoming.length === 0) return [];

  // A latest-N response is authoritative only from its first returned row
  // forward. Fewer than N rows does not prove that the lake has complete
  // beginning-of-history coverage, so retain older canonical rows while
  // replacing the proven suffix (including deletions inside that suffix).
  const history = existing.filter((candle) => candle[0] < incoming[0]![0]);
  const replaced = [...history, ...incoming];
  return replaced.length <= maxCandles ? replaced : replaced.slice(-maxCandles);
};

export const sliceStockCandleSnapshot = (
  snapshot: StockCandleSnapshotEnvelope,
  limit: number,
): LakeCandleTuple[] =>
  snapshot.candles.slice(-Math.max(1, Math.min(limit, snapshot.candles.length)));

export const createStockCandleSnapshotStore = (options: StockCandleSnapshotStoreOptions = {}) => {
  const cache = options.cache ?? redisJsonCache;
  const cacheDeadlineMs = Math.max(1, options.cacheDeadlineMs ?? DEFAULT_CACHE_DEADLINE_MS);
  const maxCandles = options.maxCandles ?? DEFAULT_MAX_CANDLES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const now = options.now ?? Date.now;
  const retentionMs = options.retentionMs ?? STOCK_CANDLE_SNAPSHOT_RETENTION_MS;
  const memory = new Map<string, StockCandleSnapshotEnvelope>();
  const updates = new Map<string, Promise<StockCandleSnapshotEnvelope | null>>();

  const remember = (key: string, snapshot: StockCandleSnapshotEnvelope) => {
    setBoundedCacheEntry(memory, key, snapshot, maxEntries);
  };

  const beforeCacheDeadline = async <Value>(
    operation: (signal: AbortSignal) => Promise<Value>,
    fallback: Value,
  ): Promise<Value> => {
    const abortController = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const deadline = new Promise<Value>((resolve) => {
      timer = setTimeout(() => {
        abortController.abort();
        resolve(fallback);
      }, cacheDeadlineMs);
    });
    try {
      return await Promise.race([
        operation(abortController.signal).catch(() => fallback),
        deadline,
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  const get = async (
    identity: StockCandleSnapshotIdentity,
  ): Promise<StockCandleSnapshotEnvelope | null> => {
    // Epoch keys retire every interval in L1 and Redis together. Older writes
    // can finish only in their obsolete namespace, which expires normally.
    if (!isStockAdjustmentCurrent(identity)) return null;
    const key = stockCandleSnapshotKey(identity);
    const currentTime = now();
    const memorySnapshot = memory.get(key);
    if (memorySnapshot) {
      if (currentTime - memorySnapshot.storedAt <= retentionMs) {
        remember(key, memorySnapshot);
        return memorySnapshot;
      }
      memory.delete(key);
    }

    const cached = await beforeCacheDeadline((signal) => cache.get<unknown>(key, signal), null);
    if (!isStockAdjustmentCurrent(identity)) return null;
    const snapshot = parseStockCandleSnapshotEnvelope(
      cached,
      identity,
      currentTime,
      retentionMs,
      maxCandles,
    );
    if (snapshot) remember(key, snapshot);
    return snapshot;
  };

  const update = (
    identity: StockCandleSnapshotIdentity,
    operation: () => Promise<StockCandleSnapshotEnvelope | null>,
  ): Promise<StockCandleSnapshotEnvelope | null> => {
    const key = stockCandleSnapshotKey(identity);
    const previous = updates.get(key) ?? Promise.resolve(null);
    const request = previous.catch(() => null).then(operation);
    updates.set(key, request);
    const clear = () => {
      if (updates.get(key) === request) updates.delete(key);
    };
    void request.then(clear, clear);
    return request;
  };

  const persist = async (
    identity: StockCandleSnapshotIdentity,
    incoming: LakeCandleTuple[],
    coverageLimit: number,
    confirmed: boolean,
    requireExisting: boolean,
    replaceConfirmedSuffix: boolean,
  ): Promise<StockCandleSnapshotEnvelope | null> =>
    update(identity, async () => {
      if (!isStockAdjustmentCurrent(identity)) return null;
      const key = stockCandleSnapshotKey(identity);
      const existing = await get(identity);
      if (!isStockAdjustmentCurrent(identity)) return null;
      if (requireExisting && !existing) return null;

      const storedAt = now();
      const snapshot: StockCandleSnapshotEnvelope = {
        version: STOCK_CANDLE_SNAPSHOT_VERSION,
        identity,
        storedAt,
        confirmedAt: confirmed ? storedAt : (existing?.confirmedAt ?? null),
        coverageLimit: Math.min(maxCandles, Math.max(existing?.coverageLimit ?? 0, coverageLimit)),
        candles:
          confirmed && replaceConfirmedSuffix
            ? replaceCanonicalSuffix(existing?.candles ?? [], incoming, maxCandles)
            : mergeCandleTuples(existing?.candles ?? [], incoming, maxCandles),
      };
      remember(key, snapshot);
      // Keep the L2 write inside this identity's serialized update. Otherwise a
      // frozen request or a later tail update can finish before an older detached
      // Redis write, losing the newest canonical snapshot or restoring stale rows.
      await beforeCacheDeadline(
        (signal) => cache.set(key, snapshot, retentionMs, signal),
        undefined,
      );
      return isStockAdjustmentCurrent(identity) ? snapshot : null;
    });

  const storeSnapshot = (
    identity: StockCandleSnapshotIdentity,
    value: unknown,
    storeOptions: StoreSnapshotOptions,
  ): Promise<StockCandleSnapshotEnvelope | null> => {
    const incoming = parseCanonicalStockCandleTuples(value, maxCandles);
    if (
      !incoming ||
      !Number.isSafeInteger(storeOptions.coverageLimit) ||
      storeOptions.coverageLimit <= 0
    ) {
      return Promise.resolve(null);
    }
    return persist(
      identity,
      incoming,
      Math.min(storeOptions.coverageLimit, maxCandles),
      storeOptions.confirmed,
      false,
      true,
    );
  };

  const mergeTail = (
    identity: StockCandleSnapshotIdentity,
    value: unknown,
    mergeOptions: MergeTailOptions,
  ): Promise<StockCandleSnapshotEnvelope | null> => {
    const incoming = parseCanonicalStockCandleTuples(value, maxCandles);
    if (
      !incoming ||
      !Number.isSafeInteger(mergeOptions.coverageLimit) ||
      mergeOptions.coverageLimit <= 0
    ) {
      return Promise.resolve(null);
    }
    return persist(
      identity,
      incoming,
      Math.min(mergeOptions.coverageLimit, maxCandles),
      mergeOptions.confirmed,
      true,
      true,
    );
  };

  return { get, mergeTail, storeSnapshot };
};

export const stockCandleSnapshotStore = createStockCandleSnapshotStore();

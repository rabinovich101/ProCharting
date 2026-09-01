import { stripExchangePrefix, type Venue } from './symbol-venue.ts';
import { MAX_CANDLE_SERIES_LENGTH } from './candle-series.ts';
import type { Candle } from '../types/market.ts';

export const CANDLE_SNAPSHOT_CACHE_VERSION = 1 as const;
export const CANDLE_SNAPSHOT_SCHEMA_GENERATION = 1;
export const CANDLE_SNAPSHOT_SESSION = 'regular';
export const CANDLE_SNAPSHOT_ADJUSTMENT = 'split-adjusted';
export const CANDLE_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
export const CANDLE_SNAPSHOT_MAX_ENTRIES = 24;

const DATABASE_NAME = 'procharting-candle-snapshots';
const DATABASE_VERSION = 1;
const STORE_NAME = 'snapshots';
const SAVED_AT_INDEX = 'savedAt';
const CANDLE_SNAPSHOT_CLOCK_SKEW_MS = 5 * 60 * 1_000;

const CANDLE_SNAPSHOT_VENUES = new Set<Venue>([
  'binance-spot',
  'bybit-spot',
  'binance-futures',
  'binance-coinm',
  'bybit-futures',
  'bybit-inverse',
  'stocks',
  'indices',
  'forex',
  'commodities',
  'bonds',
  'expression',
]);

export interface CandleSnapshotIdentityInput {
  venue: Venue;
  symbol: string;
  interval: string;
  session?: string;
  adjustment?: string;
  schemaGeneration?: number;
}

/** Every field that can change the meaning of one timestamp is part of the key. */
export interface CandleSnapshotIdentity {
  venue: Venue;
  normalizedSymbol: string;
  interval: string;
  session: string;
  adjustment: string;
  schemaGeneration: number;
}

/**
 * The prefix of an ascending series that an authority has proved closed.
 *
 * The last row of any live response is the forming bar: a reading of an
 * interval still in progress. It is display state, not history, so it must
 * never reach persistence — a stored forming bar is repainted on the next
 * cache-first load as though it were settled, with a close that is stale by
 * however long the snapshot sat in IndexedDB, and the price scale autoscales
 * to that wrong value until the network response replaces it.
 *
 * `confirmedThrough` is the newest bar an authority proved closed. Returns the
 * input unchanged when nothing follows it, so the common case allocates nothing.
 */
export const selectSettledCandlePrefix = <T extends Candle>(
  candles: readonly T[],
  confirmedThrough: number | null,
): readonly T[] => {
  if (confirmedThrough === null) return [];

  let settledLength = candles.length;
  while (settledLength > 0 && candles[settledLength - 1]!.time > confirmedThrough) {
    settledLength -= 1;
  }
  return settledLength === candles.length ? candles : candles.slice(0, settledLength);
};

export interface CanonicalCandleSnapshotWrite {
  candles: readonly Candle[];
  /** Wall-clock time at which an authority confirmed the snapshot. */
  confirmedAt: number;
  /** Latest candle timestamp confirmed by that authority. Historical metadata only. */
  confirmedThrough: number;
  savedAt?: number;
}

/**
 * A persisted snapshot can paint a chart, but cannot authorize alerts or claim
 * a live feed. `confirmedAt` and `confirmedThrough` describe its past write.
 */
export interface CachedCandleSnapshot {
  authority: 'display-only';
  confirmed: false;
  identity: CandleSnapshotIdentity;
  candles: Candle[];
  savedAt: number;
  confirmedAt: number;
  confirmedThrough: number;
}

interface CandleSnapshotRecord {
  cacheVersion: typeof CANDLE_SNAPSHOT_CACHE_VERSION;
  key: string;
  authority: 'display-only';
  confirmed: false;
  identity: CandleSnapshotIdentity;
  candles: Candle[];
  savedAt: number;
  confirmedAt: number;
  confirmedThrough: number;
}

export interface CandleSnapshotCache {
  get(identity: CandleSnapshotIdentity): Promise<CachedCandleSnapshot | null>;
  put(identity: CandleSnapshotIdentity, snapshot: CanonicalCandleSnapshotWrite): Promise<boolean>;
  delete(identity: CandleSnapshotIdentity): Promise<void>;
}

export interface CandleSnapshotCacheOptions {
  /** `null` intentionally disables persistence while retaining the bounded L1. */
  indexedDB?: IDBFactory | null;
  maxEntries?: number;
  maxAgeMs?: number;
  now?: () => number;
}

const normalizeIdentityPart = (value: string, name: string): string => {
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > 160) {
    throw new TypeError(`${name} must be between 1 and 160 characters.`);
  }
  return normalized;
};

export const createCandleSnapshotIdentity = ({
  venue,
  symbol,
  interval,
  session = CANDLE_SNAPSHOT_SESSION,
  adjustment = CANDLE_SNAPSHOT_ADJUSTMENT,
  schemaGeneration = CANDLE_SNAPSHOT_SCHEMA_GENERATION,
}: CandleSnapshotIdentityInput): CandleSnapshotIdentity => {
  if (!CANDLE_SNAPSHOT_VENUES.has(venue)) throw new TypeError('Unknown candle snapshot venue.');
  if (!Number.isSafeInteger(schemaGeneration) || schemaGeneration <= 0) {
    throw new TypeError('schemaGeneration must be a positive safe integer.');
  }

  const normalizedSymbol = stripExchangePrefix(
    normalizeIdentityPart(symbol, 'symbol').toUpperCase(),
  );
  return {
    venue,
    normalizedSymbol: normalizeIdentityPart(normalizedSymbol, 'symbol'),
    interval: normalizeIdentityPart(interval, 'interval'),
    session: normalizeIdentityPart(session, 'session').toLowerCase(),
    adjustment: normalizeIdentityPart(adjustment, 'adjustment').toLowerCase(),
    schemaGeneration,
  };
};

export const candleSnapshotIdentityKey = (identity: CandleSnapshotIdentity): string =>
  JSON.stringify([
    CANDLE_SNAPSHOT_CACHE_VERSION,
    identity.venue,
    identity.normalizedSymbol,
    identity.interval,
    identity.session,
    identity.adjustment,
    identity.schemaGeneration,
  ]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseIdentity = (value: unknown): CandleSnapshotIdentity | null => {
  if (!isRecord(value)) return null;
  const { venue, normalizedSymbol, interval, session, adjustment, schemaGeneration } = value;
  if (
    typeof venue !== 'string' ||
    !CANDLE_SNAPSHOT_VENUES.has(venue as Venue) ||
    typeof normalizedSymbol !== 'string' ||
    typeof interval !== 'string' ||
    typeof session !== 'string' ||
    typeof adjustment !== 'string' ||
    typeof schemaGeneration !== 'number'
  ) {
    return null;
  }

  try {
    const parsed = createCandleSnapshotIdentity({
      venue: venue as Venue,
      symbol: normalizedSymbol,
      interval,
      session,
      adjustment,
      schemaGeneration,
    });
    return parsed.normalizedSymbol === normalizedSymbol &&
      parsed.interval === interval &&
      parsed.session === session &&
      parsed.adjustment === adjustment
      ? parsed
      : null;
  } catch {
    return null;
  }
};

const parseCandle = (value: unknown): Candle | null => {
  if (!isRecord(value)) return null;
  const { time, open, high, low, close, volume, takerBuyVolume } = value;
  if (
    !Number.isSafeInteger(time) ||
    (time as number) <= 0 ||
    typeof open !== 'number' ||
    !Number.isFinite(open) ||
    open <= 0 ||
    typeof high !== 'number' ||
    !Number.isFinite(high) ||
    high <= 0 ||
    typeof low !== 'number' ||
    !Number.isFinite(low) ||
    low <= 0 ||
    typeof close !== 'number' ||
    !Number.isFinite(close) ||
    close <= 0 ||
    typeof volume !== 'number' ||
    !Number.isFinite(volume) ||
    volume < 0 ||
    high < Math.max(open, close) ||
    low > Math.min(open, close) ||
    (takerBuyVolume !== undefined &&
      (typeof takerBuyVolume !== 'number' ||
        !Number.isFinite(takerBuyVolume) ||
        takerBuyVolume < 0))
  ) {
    return null;
  }
  return {
    time: time as number,
    open,
    high,
    low,
    close,
    volume,
    ...(takerBuyVolume === undefined ? {} : { takerBuyVolume }),
  };
};

const cloneIdentity = (identity: CandleSnapshotIdentity): CandleSnapshotIdentity => ({
  ...identity,
});
const cloneCandles = (candles: readonly Candle[]): Candle[] =>
  candles.map((candle) => ({ ...candle }));

const toCachedSnapshot = (record: CandleSnapshotRecord): CachedCandleSnapshot => ({
  authority: 'display-only',
  confirmed: false,
  identity: cloneIdentity(record.identity),
  candles: cloneCandles(record.candles),
  savedAt: record.savedAt,
  confirmedAt: record.confirmedAt,
  confirmedThrough: record.confirmedThrough,
});

/** Strictly parses an IndexedDB value and forcibly re-establishes display-only authority. */
export const parseCachedCandleSnapshot = (
  value: unknown,
  expectedIdentity: CandleSnapshotIdentity,
  now = Date.now(),
  maxAgeMs = CANDLE_SNAPSHOT_MAX_AGE_MS,
): CachedCandleSnapshot | null => {
  if (!isRecord(value)) return null;
  const identity = parseIdentity(value.identity);
  const expectedKey = candleSnapshotIdentityKey(expectedIdentity);
  if (
    value.cacheVersion !== CANDLE_SNAPSHOT_CACHE_VERSION ||
    value.key !== expectedKey ||
    value.authority !== 'display-only' ||
    value.confirmed !== false ||
    !identity ||
    candleSnapshotIdentityKey(identity) !== expectedKey ||
    !Number.isSafeInteger(value.savedAt) ||
    (value.savedAt as number) <= 0 ||
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    (value.savedAt as number) > now + CANDLE_SNAPSHOT_CLOCK_SKEW_MS ||
    !Number.isSafeInteger(value.confirmedAt) ||
    (value.confirmedAt as number) <= 0 ||
    (value.confirmedAt as number) > (value.savedAt as number) ||
    !Number.isSafeInteger(value.confirmedThrough) ||
    (value.confirmedThrough as number) <= 0 ||
    !Array.isArray(value.candles) ||
    value.candles.length === 0 ||
    value.candles.length > MAX_CANDLE_SERIES_LENGTH ||
    !Number.isSafeInteger(maxAgeMs) ||
    maxAgeMs <= 0 ||
    now - (value.savedAt as number) > maxAgeMs
  ) {
    return null;
  }

  const candles: Candle[] = [];
  for (const rawCandle of value.candles) {
    const candle = parseCandle(rawCandle);
    if (!candle || (candles.length > 0 && candle.time <= candles[candles.length - 1]!.time)) {
      return null;
    }
    candles.push(candle);
  }
  if ((value.confirmedThrough as number) > candles[candles.length - 1]!.time) return null;

  return {
    authority: 'display-only',
    confirmed: false,
    identity,
    candles,
    savedAt: value.savedAt as number,
    confirmedAt: value.confirmedAt as number,
    confirmedThrough: value.confirmedThrough as number,
  };
};

const createSnapshotRecord = (
  identity: CandleSnapshotIdentity,
  snapshot: CanonicalCandleSnapshotWrite,
  now: number,
): CandleSnapshotRecord | null => {
  const savedAt = snapshot.savedAt ?? now;
  const parsedCandles: Candle[] = [];
  for (const rawCandle of snapshot.candles) {
    const candle = parseCandle(rawCandle);
    if (!candle || (parsedCandles.length > 0 && candle.time <= parsedCandles.at(-1)!.time)) {
      return null;
    }
    parsedCandles.push(candle);
  }
  const retained = parsedCandles.slice(-MAX_CANDLE_SERIES_LENGTH);
  const record: CandleSnapshotRecord = {
    cacheVersion: CANDLE_SNAPSHOT_CACHE_VERSION,
    key: candleSnapshotIdentityKey(identity),
    authority: 'display-only',
    confirmed: false,
    identity: cloneIdentity(identity),
    candles: retained,
    savedAt,
    confirmedAt: snapshot.confirmedAt,
    confirmedThrough: snapshot.confirmedThrough,
  };
  return parseCachedCandleSnapshot(record, identity, now, CANDLE_SNAPSHOT_MAX_AGE_MS)
    ? record
    : null;
};

const requestResult = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });

const transactionComplete = (transaction: IDBTransaction): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction aborted.'));
  });

class IndexedDbCandleSnapshotStore {
  private databasePromise: Promise<IDBDatabase | null> | undefined;

  constructor(private readonly resolveFactory: () => IDBFactory | null) {}

  private open(): Promise<IDBDatabase | null> {
    if (this.databasePromise) return this.databasePromise;
    this.databasePromise = new Promise<IDBDatabase | null>((resolve) => {
      const factory = this.resolveFactory();
      if (!factory) {
        resolve(null);
        return;
      }

      let request: IDBOpenDBRequest;
      try {
        request = factory.open(DATABASE_NAME, DATABASE_VERSION);
      } catch {
        resolve(null);
        return;
      }
      let settled = false;
      const finish = (database: IDBDatabase | null) => {
        if (settled) {
          database?.close();
          return;
        }
        settled = true;
        resolve(database);
      };
      request.onupgradeneeded = () => {
        const database = request.result;
        const store = database.objectStoreNames.contains(STORE_NAME)
          ? request.transaction!.objectStore(STORE_NAME)
          : database.createObjectStore(STORE_NAME, { keyPath: 'key' });
        if (!store.indexNames.contains(SAVED_AT_INDEX)) {
          store.createIndex(SAVED_AT_INDEX, SAVED_AT_INDEX);
        }
      };
      request.onsuccess = () => {
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          this.databasePromise = undefined;
        };
        finish(database);
      };
      request.onerror = () => finish(null);
      request.onblocked = () => finish(null);
    });
    return this.databasePromise;
  }

  async get(key: string): Promise<unknown> {
    const database = await this.open();
    if (!database) return null;
    const transaction = database.transaction(STORE_NAME, 'readonly');
    return requestResult(transaction.objectStore(STORE_NAME).get(key));
  }

  async put(record: CandleSnapshotRecord, maxEntries: number): Promise<void> {
    const database = await this.open();
    if (!database) return;

    const write = database.transaction(STORE_NAME, 'readwrite');
    write.objectStore(STORE_NAME).put(record);
    await transactionComplete(write);

    const prune = database.transaction(STORE_NAME, 'readwrite');
    const store = prune.objectStore(STORE_NAME);
    const countRequest = store.count();
    const cursorRequest = store.index(SAVED_AT_INDEX).openCursor();
    let excess = 0;
    countRequest.onsuccess = () => {
      excess = Math.max(0, countRequest.result - maxEntries);
    };
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor || excess <= 0) return;
      cursor.delete();
      excess -= 1;
      cursor.continue();
    };
    await transactionComplete(prune);
  }

  async delete(key: string): Promise<void> {
    const database = await this.open();
    if (!database) return;
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).delete(key);
    await transactionComplete(transaction);
  }

  /** Delete only the invalid value observed inside this serialized transaction. */
  async deleteInvalid(key: string, isValid: (value: unknown) => boolean): Promise<void> {
    const database = await this.open();
    if (!database) return;
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(key);
    request.onsuccess = () => {
      if (request.result === undefined) return;
      let valid = false;
      try {
        valid = isValid(request.result);
      } catch {
        valid = false;
      }
      if (!valid) store.delete(key);
    };
    await transactionComplete(transaction);
  }
}

class BrowserCandleSnapshotCache implements CandleSnapshotCache {
  private readonly memory = new Map<string, CandleSnapshotRecord>();
  private readonly store: IndexedDbCandleSnapshotStore;

  constructor(
    resolveFactory: () => IDBFactory | null,
    private readonly maxEntries: number,
    private readonly maxAgeMs: number,
    private readonly now: () => number,
  ) {
    this.store = new IndexedDbCandleSnapshotStore(resolveFactory);
  }

  private remember(record: CandleSnapshotRecord): void {
    this.memory.delete(record.key);
    this.memory.set(record.key, record);
    while (this.memory.size > this.maxEntries) {
      const oldestKey = this.memory.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      this.memory.delete(oldestKey);
    }
  }

  async get(identity: CandleSnapshotIdentity): Promise<CachedCandleSnapshot | null> {
    const key = candleSnapshotIdentityKey(identity);
    const memoryRecord = this.memory.get(key);
    if (memoryRecord) {
      const cached = parseCachedCandleSnapshot(memoryRecord, identity, this.now(), this.maxAgeMs);
      if (cached) {
        this.remember(memoryRecord);
        return toCachedSnapshot(memoryRecord);
      }
      this.memory.delete(key);
    }

    let stored: unknown;
    try {
      stored = await this.store.get(key);
    } catch {
      return null;
    }
    const cached = parseCachedCandleSnapshot(stored, identity, this.now(), this.maxAgeMs);
    if (!cached) {
      // A parallel canonical response may have populated L1 while this earlier
      // IndexedDB miss was waiting. Prefer it and never let read-side cleanup
      // delete the newer persistent write (React Strict Mode can create two
      // overlapping cold reads during development).
      const concurrentMemoryRecord = this.memory.get(key);
      if (concurrentMemoryRecord) {
        const concurrentCached = parseCachedCandleSnapshot(
          concurrentMemoryRecord,
          identity,
          this.now(),
          this.maxAgeMs,
        );
        if (concurrentCached) {
          this.remember(concurrentMemoryRecord);
          return toCachedSnapshot(concurrentMemoryRecord);
        }
        this.memory.delete(key);
      }
      try {
        await this.store.deleteInvalid(
          key,
          (current) =>
            parseCachedCandleSnapshot(current, identity, this.now(), this.maxAgeMs) !== null,
        );
      } catch {
        // IndexedDB can become unavailable after opening (private mode/quota eviction).
      }
      const latestMemoryRecord = this.memory.get(key);
      if (latestMemoryRecord) {
        const latestCached = parseCachedCandleSnapshot(
          latestMemoryRecord,
          identity,
          this.now(),
          this.maxAgeMs,
        );
        if (latestCached) return toCachedSnapshot(latestMemoryRecord);
        this.memory.delete(key);
      }
      return null;
    }

    const record = stored as CandleSnapshotRecord;
    this.remember(record);
    return toCachedSnapshot(record);
  }

  async put(
    identity: CandleSnapshotIdentity,
    snapshot: CanonicalCandleSnapshotWrite,
  ): Promise<boolean> {
    const record = createSnapshotRecord(identity, snapshot, this.now());
    if (!record) return false;
    this.remember(record);
    try {
      await this.store.put(record, this.maxEntries);
    } catch {
      // The bounded in-memory snapshot remains useful for this page lifetime.
    }
    return true;
  }

  async delete(identity: CandleSnapshotIdentity): Promise<void> {
    const key = candleSnapshotIdentityKey(identity);
    this.memory.delete(key);
    try {
      await this.store.delete(key);
    } catch {
      // Cache deletion is best effort and must never block chart loading.
    }
  }
}

export const createCandleSnapshotCache = (
  options: CandleSnapshotCacheOptions = {},
): CandleSnapshotCache => {
  const maxEntries = options.maxEntries ?? CANDLE_SNAPSHOT_MAX_ENTRIES;
  const maxAgeMs = options.maxAgeMs ?? CANDLE_SNAPSHOT_MAX_AGE_MS;
  if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
    throw new TypeError('maxEntries must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0) {
    throw new TypeError('maxAgeMs must be a positive safe integer.');
  }

  const resolveFactory = () =>
    options.indexedDB === undefined
      ? typeof globalThis.indexedDB === 'undefined'
        ? null
        : globalThis.indexedDB
      : options.indexedDB;
  return new BrowserCandleSnapshotCache(
    resolveFactory,
    maxEntries,
    maxAgeMs,
    options.now ?? Date.now,
  );
};

/** Shared lazy browser cache; it does not touch IndexedDB until the first operation. */
export const candleSnapshotCache = createCandleSnapshotCache();

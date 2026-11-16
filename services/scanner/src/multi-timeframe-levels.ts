import {
  scannerMultiTimeframeLevelColumn,
  type ScannerMultiTimeframeLevelRequest,
} from '../../../packages/scanner-core/src/index.ts';
import { calculateSupportResistanceSnapshot } from '../../../packages/scanner-core/src/multi-timeframe-support-resistance.ts';
import {
  selectCandleRevision,
  selectSupportResistanceCandleTails,
  type DbQueryExecutor,
} from './db.ts';
import type { RefineOptions } from './refine.ts';

const MAX_CACHE_ENTRIES = 30_000;
const cache = new Map<string, Record<string, number>>();
interface PendingLevelCalculation {
  work: Promise<Map<string, Record<string, number>>>;
  pendingResponse: boolean;
  completedAt?: number;
}
const inFlight = new Map<string, PendingLevelCalculation>();
const DELIVERY_TTL_MS = 30_000;
const MAX_IN_FLIGHT_SCANS = 4;

/** A shared calculation outlived the request; the server answers 202 and the client polls. */
export class ScannerPendingError extends Error {
  constructor(
    message = 'Custom SNR levels are being calculated for the complete stock universe. Retrying shortly.',
  ) {
    super(message);
  }
}

/** Revisions invalidate same-timestamp repairs; only certified complete calculations are cached. */
export const clearScannerMultiTimeframeLevelCache = (): void => {
  cache.clear();
  inFlight.clear();
};

/**
 * Expands daily tails until each retained level has a provable event or the listing origin is read.
 * Native weekly/monthly histories are intentionally unused: they cover only a fraction of stocks.
 */
const loadScannerMultiTimeframeLevelValuesUncached = async (
  db: DbQueryExecutor,
  symbols: readonly string[],
  requests: readonly ScannerMultiTimeframeLevelRequest[],
  options: Pick<RefineOptions, 'venue' | 'concurrency'>,
  revision: number,
): Promise<Map<string, Record<string, number>>> => {
  const output = new Map<string, Record<string, number>>();
  if (symbols.length === 0 || requests.length === 0) return output;
  const signature = requests
    .map((request) => `${request.period}:${request.timeframe}`)
    .sort()
    .join(',');
  const cacheKey = (symbol: string) => `${options.venue}|${revision}|${symbol}|${signature}`;
  const pending = symbols.filter((symbol) => {
    const values = cache.get(cacheKey(symbol));
    if (!values) return true;
    output.set(symbol, values);
    return false;
  });
  let cursor = 0;
  const groups = new Map<
    ScannerMultiTimeframeLevelRequest['timeframe'],
    ScannerMultiTimeframeLevelRequest[]
  >();
  for (const request of requests) {
    const group = groups.get(request.timeframe) ?? [];
    group.push(request);
    groups.set(request.timeframe, group);
  }
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, options.concurrency), pending.length) }, async () => {
      while (cursor < pending.length) {
        const start = cursor;
        cursor += 25;
        const batch = pending.slice(start, start + 25);
        const valuesBySymbol = new Map(
          batch.map((symbol) => [symbol, {} as Record<string, number>]),
        );
        const missing = new Set<string>();
        for (const [timeframe, group] of groups) {
          let unresolved = [...batch];
          let bars = Math.max(64, ...group.map((request) => request.period * 2));
          while (unresolved.length > 0) {
            const loaded = await selectSupportResistanceCandleTails(
              db,
              options.venue,
              unresolved,
              timeframe,
              bars,
            );
            const retry: string[] = [];
            for (const entry of loaded) {
              if (entry.candles.length === 0) {
                missing.add(entry.symbol);
                continue;
              }
              const values: Record<string, number> = {};
              let complete = true;
              for (const request of group) {
                const snapshot = calculateSupportResistanceSnapshot(
                  entry.candles,
                  timeframe,
                  request.period,
                  entry.complete,
                );
                complete &&= snapshot.complete;
                if (snapshot.resistance !== null) {
                  values[
                    scannerMultiTimeframeLevelColumn(
                      'srMultiTimeframeResistanceDistance',
                      request.period,
                      timeframe,
                    )
                  ] = snapshot.resistance;
                }
                if (snapshot.support !== null) {
                  values[
                    scannerMultiTimeframeLevelColumn(
                      'srMultiTimeframeSupportDistance',
                      request.period,
                      timeframe,
                    )
                  ] = snapshot.support;
                }
              }
              if (!complete) {
                retry.push(entry.symbol);
                continue;
              }
              Object.assign(valuesBySymbol.get(entry.symbol)!, values);
            }
            unresolved = retry;
            bars *= 4;
          }
        }
        for (const [symbol, values] of valuesBySymbol) {
          if (missing.has(symbol)) continue;
          output.set(symbol, values);
          cache.set(cacheKey(symbol), values);
          while (cache.size > MAX_CACHE_ENTRIES) {
            const oldest = cache.keys().next().value;
            if (oldest === undefined) break;
            cache.delete(oldest);
          }
        }
      }
    }),
  );
  return output;
};

/** Concurrent pages and filter edits share the same revision-bound calculation. */
export const loadScannerMultiTimeframeLevelValues = async (
  db: DbQueryExecutor,
  symbols: readonly string[],
  requests: readonly ScannerMultiTimeframeLevelRequest[],
  options: Pick<RefineOptions, 'venue' | 'concurrency' | 'pendingAfterMs'>,
): Promise<Map<string, Record<string, number>>> => {
  if (symbols.length === 0 || requests.length === 0) return new Map();
  const signature = requests
    .map((request) => `${request.period}:${request.timeframe}`)
    .sort()
    .join(',');
  // Polls follow the calculation they started even if ingestion advances the global revision.
  const key = `${options.venue}|${signature}|${[...symbols].sort().join(',')}`;
  let calculation = inFlight.get(key);
  if (calculation?.completedAt && Date.now() - calculation.completedAt >= DELIVERY_TTL_MS) {
    inFlight.delete(key);
    calculation = undefined;
  }
  if (!calculation) {
    if (
      [...inFlight.values()].filter((entry) => entry.completedAt === undefined).length >=
      MAX_IN_FLIGHT_SCANS
    ) {
      throw new ScannerPendingError();
    }
    const revision = await selectCandleRevision(db, options.venue, '1d');
    // The revision read yields, so another identical caller may have registered the work meanwhile.
    calculation = inFlight.get(key);
    if (!calculation) {
      if (
        [...inFlight.values()].filter((entry) => entry.completedAt === undefined).length >=
        MAX_IN_FLIGHT_SCANS
      ) {
        throw new ScannerPendingError();
      }
      const work = loadScannerMultiTimeframeLevelValuesUncached(
        db,
        symbols,
        requests,
        options,
        revision,
      );
      calculation = { work, pendingResponse: false };
      const registered = calculation;
      inFlight.set(key, registered);
      const clearPending = () => {
        if (inFlight.get(key) === registered) inFlight.delete(key);
      };
      void work.then(() => {
        if (!registered.pendingResponse) {
          clearPending();
          return;
        }
        registered.completedAt = Date.now();
        setTimeout(clearPending, DELIVERY_TTL_MS).unref();
      }, clearPending);
    }
  }
  const work = calculation.work;
  if (options.pendingAfterMs === undefined) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      calculation.pendingResponse = true;
      reject(new ScannerPendingError());
    }, options.pendingAfterMs);
  });
  try {
    return await Promise.race([work, pending]);
  } finally {
    clearTimeout(timer);
  }
};

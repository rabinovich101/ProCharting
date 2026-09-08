import { createHash } from 'node:crypto';

import type { StockSplit } from './stock-adjustment-types.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const record = (value: unknown): Record<string, unknown> | null => (isRecord(value) ? value : null);

/** Use the event's effective date; Yahoo's map key can be an announcement date. */
export const parseStockSplits = (payload: unknown, now: number): StockSplit[] => {
  const chart = record(record(payload)?.chart);
  const result = chart?.result;
  const first = Array.isArray(result) && result.length === 1 ? record(result[0]) : null;
  if (chart?.error || !record(first?.meta) || !record(first?.indicators)) {
    throw new Error('Stock split metadata is unavailable.');
  }
  const events = first?.events === undefined ? {} : record(first.events);
  const rawSplits = events?.splits === undefined ? {} : record(events.splits);
  if (!events || !rawSplits) throw new Error('Stock split metadata is malformed.');
  const splits = new Map<number, StockSplit>();
  for (const raw of Object.values(rawSplits)) {
    const event = record(raw);
    const date = event?.date;
    const numerator = event?.numerator;
    const denominator = event?.denominator;
    if (
      typeof date !== 'number' ||
      typeof numerator !== 'number' ||
      typeof denominator !== 'number'
    ) {
      throw new Error('Stock split metadata contains an invalid event.');
    }
    const time = date * 1000;
    if (
      !Number.isSafeInteger(time) ||
      time <= 0 ||
      !Number.isFinite(numerator) ||
      !Number.isFinite(denominator) ||
      numerator <= 0 ||
      denominator <= 0
    ) {
      throw new Error('Stock split metadata contains an invalid event.');
    }
    if (time > now) continue;
    if (splits.has(time)) throw new Error('Stock split metadata contains ambiguous events.');
    splits.set(time, { time, numerator, denominator });
  }
  return [...splits.values()].sort((left, right) => left.time - right.time);
};

export const stockSplitSignature = (splits: readonly StockSplit[]): string =>
  createHash('sha256').update(JSON.stringify(splits)).digest('hex');

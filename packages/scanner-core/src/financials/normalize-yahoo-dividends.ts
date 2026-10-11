/**
 * Turns a Yahoo v8 chart body (`interval=1d`, `events=div,splits`) into the stored
 * `YahooDividendsDocument`: each dividend event's ex-date and amount, oldest first.
 *
 * Only the event values are read, never their map keys: a key is the start of the bar the event
 * was filed under, not the event day (KO's 2001-09-12 dividend sits under the 2001-09-10 bar).
 * Yahoo's amounts are already split-adjusted, so splits are ignored. The request window is not
 * stored, so the hash changes only when an event enters or leaves it.
 */
import { FINANCIALS_SCHEMA_VERSION } from './document.ts';
import type { YahooDividendsDocument } from './document.ts';

export interface NormalizeYahooDividendsOptions {
  /** The spelling that answered (`BRK-B`). */
  yahooSymbol: string;
  /** Events dated after this New York day are dropped. */
  todayMs: number;
}

type YahooPayout = YahooDividendsDocument['payouts'][number];

/** The largest epoch-ms magnitude a `Date` holds. */
const MAX_DATE_MS = 8.64e15;

const newYorkDayFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** `YYYY-MM-DD` on the New York calendar. Yahoo stamps an event at the 09:30 ET open. */
const toNewYorkDay = (milliseconds: number): string | null => {
  if (Math.abs(milliseconds) > MAX_DATE_MS) return null;
  const parts = newYorkDayFormatter.formatToParts(milliseconds);
  const readPart = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${readPart('year')}-${readPart('month')}-${readPart('day')}`;
};

const comparePayouts = (left: YahooPayout, right: YahooPayout): number =>
  left.exDate !== right.exDate ? (left.exDate < right.exDate ? -1 : 1) : left.amount - right.amount;

const readPayout = (event: unknown, today: string): YahooPayout | null => {
  if (!isRecord(event)) return null;
  const seconds = toFiniteNumber(event.date);
  const amount = toFiniteNumber(event.amount);
  if (seconds === null || amount === null || amount <= 0) return null;
  const exDate = toNewYorkDay(seconds * 1000);
  if (exDate === null || exDate > today) return null;
  return { exDate, amount: Number(amount.toFixed(6)) };
};

/**
 * @returns `null` on a chart error (`Not Found` included) or when no dividend is left.
 * @throws when the body is not a chart answer, or has neither an error nor `chart.result[0]`.
 */
export const normalizeYahooDividends = (
  body: unknown,
  options: NormalizeYahooDividendsOptions,
): YahooDividendsDocument | null => {
  const { yahooSymbol, todayMs } = options;
  const chart = isRecord(body) ? body.chart : undefined;
  if (!isRecord(chart)) throw new Error(`Yahoo chart answer for ${yahooSymbol} has no chart.`);
  if (chart.error !== null && chart.error !== undefined) return null;
  const result: unknown = Array.isArray(chart.result) ? chart.result[0] : undefined;
  if (!isRecord(result)) {
    throw new Error(`Yahoo chart answer for ${yahooSymbol} has no chart.result.`);
  }

  const today = toNewYorkDay(todayMs);
  const events = isRecord(result.events) ? result.events : null;
  const dividends = events !== null && isRecord(events.dividends) ? events.dividends : {};
  const rows = new Map<string, YahooPayout>();
  for (const event of Object.values(dividends)) {
    const payout = today === null ? null : readPayout(event, today);
    if (payout !== null) rows.set(`${payout.exDate} ${payout.amount}`, payout);
  }
  if (rows.size === 0) return null;

  const meta = isRecord(result.meta) ? result.meta : null;
  const currency = meta !== null && typeof meta.currency === 'string' ? meta.currency.trim() : '';
  return {
    schemaVersion: FINANCIALS_SCHEMA_VERSION,
    source: 'yahoo-dividends',
    yahooSymbol,
    currency: currency === '' ? null : currency,
    payouts: Array.from(rows.values()).sort(comparePayouts),
  };
};

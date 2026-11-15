import type { Db } from '../../market-data/src/db.ts';
import {
  claimQuoteAudit,
  holdNotQuotedSymbol,
  persistQuoteAssessment,
  releaseQuoteAudit,
} from './quote-store.ts';
import type {
  QuoteAssessment,
  QuoteAuditOptions,
  QuoteAuditLease,
  QuoteAuditSummary,
  QuoteReference,
  StockQuoteSnapshot,
} from './quote-audit-types.ts';

const DAY_MS = 86_400_000;
const PRICE_TOLERANCE = 0.005;
const PERCENT_TOLERANCE = 0.005;
const US_TIMEZONE = 'America/New_York';
const CALENDAR_CACHE_MS = 6 * 3_600_000;
const calendarCache = new Map<string, { expiresAt: number; dates: string[] }>();
const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: US_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const timestamp = (value: unknown): value is number =>
  finite(value) && value > 0 && Number.isFinite(new Date(value).getTime());
const dateKey = (time: number): string => dateFormatter.format(time);
const unavailable = (reason: string): QuoteAssessment => ({
  status: 'unavailable',
  details: { reason },
});

/** Parse only evidence needed for a regular US stock/ETF daily quote audit. */
export const parseStockQuote = (value: unknown): StockQuoteSnapshot | null => {
  const quote = record(value);
  if (
    !quote ||
    typeof quote.symbol !== 'string' ||
    !finite(quote.lastPrice) ||
    quote.lastPrice <= 0 ||
    !finite(quote.previousClose) ||
    quote.previousClose <= 0 ||
    !finite(quote.priceChange) ||
    !finite(quote.priceChangePercent) ||
    !timestamp(quote.quoteTime) ||
    !timestamp(quote.previousCloseTime) ||
    typeof quote.exchangeTimezoneName !== 'string' ||
    typeof quote.instrumentType !== 'string'
  ) {
    return null;
  }
  return {
    symbol: quote.symbol,
    lastPrice: quote.lastPrice,
    previousClose: quote.previousClose,
    previousCloseTime: quote.previousCloseTime,
    priceChange: quote.priceChange,
    priceChangePercent: quote.priceChangePercent,
    quoteTime: quote.quoteTime,
    exchangeTimezoneName: quote.exchangeTimezoneName,
    instrumentType: quote.instrumentType,
  };
};

/** Compare against an independently selected, exact preceding trading session. */
export const assessStockQuote = (
  quote: StockQuoteSnapshot,
  reference: QuoteReference,
): QuoteAssessment => {
  const expectedChange = quote.lastPrice - reference.previousClose;
  const expectedPercent = (expectedChange / reference.previousClose) * 100;
  const differs = (actual: number, expected: number, tolerance: number): boolean =>
    Math.abs(actual - expected) >
    tolerance + Number.EPSILON * Math.max(1, Math.abs(actual), Math.abs(expected)) * 16;
  const mismatches: string[] = [];
  if (dateKey(quote.quoteTime) !== reference.sessionDate) mismatches.push('quote_session');
  if (dateKey(quote.previousCloseTime) !== reference.previousSessionDate) {
    mismatches.push('baseline_session');
  }
  if (differs(quote.previousClose, reference.previousClose, PRICE_TOLERANCE)) {
    mismatches.push('previous_close');
  }
  if (differs(quote.priceChange, expectedChange, PRICE_TOLERANCE)) mismatches.push('price_change');
  if (differs(quote.priceChangePercent, expectedPercent, PERCENT_TOLERANCE)) {
    mismatches.push('percentage_change');
  }
  return {
    status: mismatches.length ? 'mismatch' : 'healthy',
    details: {
      reason: mismatches.length ? 'daily_quote_mismatch' : 'verified_previous_session',
      mismatches,
      quoteTime: quote.quoteTime,
      previousCloseTime: quote.previousCloseTime,
      sessionDate: reference.sessionDate,
      expectedPreviousSession: reference.previousSessionDate,
      actualPreviousClose: quote.previousClose,
      expectedPreviousClose: reference.previousClose,
      lastPrice: quote.lastPrice,
      actualChange: quote.priceChange,
      expectedChange,
      actualPercent: quote.priceChangePercent,
      expectedPercent,
      priceTolerance: PRICE_TOLERANCE,
      percentagePointTolerance: PERCENT_TOLERANCE,
      calendarSource: 'alpaca',
      closeSource: 'yahoo-daily-close',
    },
  };
};

const request = async (
  url: URL,
  options: QuoteAuditOptions,
  headers?: Record<string, string>,
): Promise<Response> => {
  const timeout = AbortSignal.timeout(options.timeoutMs);
  return fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (compatible; ProCharting/1.0)',
      'cache-control': 'no-cache',
      ...headers,
    },
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  });
};

const fetchJson = async (
  url: URL,
  options: QuoteAuditOptions,
  headers?: Record<string, string>,
): Promise<unknown> => {
  const response = await request(url, options, headers);
  if (!response.ok) throw new Error('quote_reference_request_failed');
  return response.json();
};

// The snapshot route's reasons for a symbol with no quote at all. Both are Yahoo's own answers
// (an unknown symbol, or no regular price and official previous close) and repeat on every retry.
const NOT_QUOTED_REASONS = new Set(['not_found', 'no_quote_baseline']);

/**
 * Symbols the snapshot route itself reports as having no quote: its 404 lists them under
 * `unavailable`. Any other 404 (a wrong URL, a proxy page) names none.
 */
const readNotQuotedSymbols = (payload: unknown): Set<string> => {
  const body = record(payload);
  const entries = body?.unavailable;
  if (record(body?.error)?.code !== 'NOT_FOUND' || !Array.isArray(entries)) return new Set();
  return new Set(
    entries.flatMap((value) => {
      const entry = record(value);
      return entry &&
        typeof entry.symbol === 'string' &&
        NOT_QUOTED_REASONS.has(String(entry.reason))
        ? [entry.symbol]
        : [];
    }),
  );
};

const loadCalendar = async (sessionDate: string, options: QuoteAuditOptions): Promise<string[]> => {
  const key = process.env.ALPACA_API_KEY || process.env.ALPACA_API_KEY_ID;
  const secret = process.env.ALPACA_SECRET_KEY || process.env.ALPACA_API_SECRET_KEY;
  if (!key || !secret) throw new Error('calendar_credentials_missing');
  const cached = calendarCache.get(sessionDate);
  if (cached && cached.expiresAt > Date.now()) return cached.dates;
  const url = new URL('https://api.alpaca.markets/v2/calendar');
  url.searchParams.set(
    'start',
    new Date(Date.parse(`${sessionDate}T00:00:00Z`) - 14 * DAY_MS).toISOString().slice(0, 10),
  );
  url.searchParams.set('end', sessionDate);
  const payload = await fetchJson(url, options, {
    'APCA-API-KEY-ID': key,
    'APCA-API-SECRET-KEY': secret,
  });
  if (!Array.isArray(payload)) throw new Error('calendar_invalid');
  const dates: string[] = [];
  for (const entry of payload) {
    const date = record(entry)?.date;
    if (
      typeof date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
      new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date
    ) {
      throw new Error('calendar_invalid');
    }
    dates.push(date);
  }
  const sortedDates = [...new Set(dates)].sort();
  // Only complete calendar windows are cached; transient omissions remain retryable.
  if (sortedDates.includes(sessionDate) && sortedDates.length >= 2) {
    if (calendarCache.size >= 32) calendarCache.delete(calendarCache.keys().next().value ?? '');
    calendarCache.set(sessionDate, {
      expiresAt: Date.now() + CALENDAR_CACHE_MS,
      dates: sortedDates,
    });
  }
  return sortedDates;
};

const loadReference = async (
  quote: StockQuoteSnapshot,
  options: QuoteAuditOptions,
): Promise<QuoteReference | QuoteAssessment> => {
  if (
    quote.exchangeTimezoneName !== US_TIMEZONE ||
    !['EQUITY', 'ETF'].includes(quote.instrumentType)
  ) {
    return unavailable('unsupported_market_calendar');
  }
  const sessionDate = dateKey(quote.quoteTime);
  let calendar: string[];
  try {
    calendar = await loadCalendar(sessionDate, options);
  } catch {
    return unavailable('calendar_unavailable');
  }
  const sessionIndex = calendar.indexOf(sessionDate);
  const previousSessionDate = calendar[sessionIndex - 1];
  if (sessionIndex < 1 || !previousSessionDate) return unavailable('previous_session_unverified');

  const url = new URL(
    `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(quote.symbol)}`,
  );
  url.searchParams.set('interval', '1d');
  url.searchParams.set('period1', String(Date.parse(`${previousSessionDate}T00:00:00Z`) / 1000));
  url.searchParams.set('period2', String((Date.parse(`${sessionDate}T00:00:00Z`) + DAY_MS) / 1000));
  url.searchParams.set('events', 'splits');
  const payload = record(await fetchJson(url, options));
  const results = record(payload?.chart)?.result;
  const chart = Array.isArray(results) ? record(results[0]) : null;
  const meta = record(chart?.meta);
  if (
    !chart ||
    meta?.symbol !== quote.symbol ||
    meta?.exchangeTimezoneName !== US_TIMEZONE ||
    meta?.instrumentType !== quote.instrumentType
  ) {
    return unavailable('reference_identity_unverified');
  }
  // A corporate-action transition needs a verified adjustment basis before comparison.
  const splits = record(record(chart.events)?.splits);
  if (splits && Object.keys(splits).length) return unavailable('split_basis_unverified');
  const times = chart.timestamp;
  const quoteRows = record(chart.indicators)?.quote;
  const closes = Array.isArray(quoteRows) ? record(quoteRows[0])?.close : undefined;
  if (!Array.isArray(times) || !Array.isArray(closes) || times.length !== closes.length) {
    return unavailable('reference_candles_invalid');
  }
  const previousCloses: number[] = [];
  for (let index = 0; index < times.length; index += 1) {
    const time = times[index];
    const close = closes[index];
    if (
      finite(time) &&
      timestamp(time * 1000) &&
      dateKey(time * 1000) === previousSessionDate &&
      finite(close) &&
      close > 0
    ) {
      previousCloses.push(close);
    }
  }
  if (previousCloses.length !== 1) return unavailable('previous_session_close_unavailable');
  const previousClose = previousCloses[0];
  if (previousClose === undefined) return unavailable('previous_session_close_unavailable');
  return { sessionDate, previousSessionDate, previousClose };
};

/** Audit the public response and persist incidents; unavailable evidence never resolves one. */
export const auditStockQuotes = async (
  db: Db,
  options: QuoteAuditOptions,
): Promise<QuoteAuditSummary> => {
  const symbols = [...new Set(options.symbols)];
  if (symbols.length > 50 || symbols.some((symbol) => !/^[A-Z]{1,5}(?:[.-][A-Z])?$/.test(symbol))) {
    throw new Error('Invalid stock quote audit symbols.');
  }
  const summary: QuoteAuditSummary = { checked: 0, healthy: 0, mismatched: 0, unavailable: 0 };
  if (!symbols.length) return summary;
  options.signal?.throwIfAborted();
  const url = new URL(options.snapshotUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Invalid stock snapshot URL.');
  }
  const leases: QuoteAuditLease[] = [];
  const cooldownMs = options.notQuotedCooldownMs;
  // Symbols the route says have no quote, recorded and then held for the cooldown.
  const notQuotedSymbols: string[] = [];
  // Cover the entire bounded batch, including slow provider groups and database writes.
  // Expired ownership still cannot publish a late result: every write is fenced in SQL.
  const leaseMs = options.timeoutMs * (1 + 2 * Math.ceil(symbols.length / 2)) + 120_000;
  try {
    for (const symbol of symbols) {
      options.signal?.throwIfAborted();
      const lease = await claimQuoteAudit(db, symbol, leaseMs);
      if (lease) leases.push(lease);
    }
    if (!leases.length) return summary;
    url.searchParams.set('symbols', leases.map((lease) => lease.symbol).join(','));
    url.searchParams.delete('extended');
    let tickers: unknown[] = [];
    let snapshotAvailable = false;
    let notQuoted = new Set<string>();
    try {
      const response = await request(url, options);
      if (response.status === 404) {
        notQuoted = readNotQuotedSymbols(await response.json());
      } else if (response.ok) {
        const payload = record(await response.json());
        if (Array.isArray(payload?.tickers)) {
          tickers = payload.tickers;
          snapshotAvailable = true;
        }
      }
    } catch {
      // Transport details can contain credentials or provider bodies; persist only a reason.
    }
    // Bounded provider concurrency; this lane must not fan out an entire quote batch at once.
    for (let start = 0; start < leases.length; start += 2) {
      await Promise.all(
        leases.slice(start, start + 2).map(async (lease) => {
          const { symbol } = lease;
          options.signal?.throwIfAborted();
          const entries = tickers.filter((entry) => record(entry)?.symbol === symbol);
          const quote = entries.length === 1 ? parseStockQuote(entries[0]) : null;
          let assessment: QuoteAssessment;
          if (!snapshotAvailable) {
            assessment = unavailable(
              notQuoted.has(symbol) ? 'snapshot_not_quoted' : 'snapshot_unavailable',
            );
          } else if (!quote) assessment = unavailable('snapshot_provenance_unavailable');
          else {
            try {
              const reference = await loadReference(quote, options);
              assessment = 'status' in reference ? reference : assessStockQuote(quote, reference);
            } catch {
              assessment = unavailable('reference_unavailable');
            }
          }
          options.signal?.throwIfAborted();
          assessment.details.quoteTime = quote?.quoteTime ?? null;
          if (!(await persistQuoteAssessment(db, lease, assessment))) return;
          if (cooldownMs && notQuoted.has(symbol)) notQuotedSymbols.push(symbol);
          if (assessment.status === 'healthy') summary.healthy += 1;
          else if (assessment.status === 'mismatch') summary.mismatched += 1;
          else summary.unavailable += 1;
          summary.checked += 1;
        }),
      );
    }
    return summary;
  } finally {
    // A hold that fails to write only means the next audit asks again.
    await Promise.allSettled([
      ...leases.map((lease) => releaseQuoteAudit(db, lease)),
      ...(cooldownMs
        ? notQuotedSymbols.map((symbol) => holdNotQuotedSymbol(db, symbol, cooldownMs))
        : []),
    ]);
  }
};

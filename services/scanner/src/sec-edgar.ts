import { setTimeout as delay } from 'node:timers/promises';

import {
  toFinancialsSymbol,
  toSecTicker,
} from '../../../packages/scanner-core/src/financials/identity.ts';

/**
 * The scanner's SEC EDGAR client, used only by the leader-only financials worker.
 *
 * SEC's fair-access policy asks for a User-Agent that names a contact and at most 10 requests per
 * second, and answers abuse with 403s that can turn into an IP block. So every request in the
 * process goes through one gate (2.5 requests per second by default), a 403 stops all requests for
 * 15 minutes, a 429 or 503 stops them for as long as `Retry-After` says, any other 5xx or a
 * timeout stops them for 5 minutes, and without a contact User-Agent the client never sends a
 * request at all. TradingView data does not depend on any of this: the worker keeps refreshing it
 * while SEC is unavailable.
 */
const SEC_TICKER_MAP_URL = 'https://www.sec.gov/files/company_tickers_exchange.json';
const SEC_SUBMISSIONS_BASE = 'https://data.sec.gov/submissions';
const SEC_COMPANY_FACTS_BASE = 'https://data.sec.gov/api/xbrl/companyfacts';
const SEC_ARCHIVES_BASE = 'https://www.sec.gov/Archives/edgar/data';

/** The forms the statements are built from; a new one is the signal that companyfacts changed. */
export const PERIODIC_REPORT_FORMS: ReadonlySet<string> = new Set([
  '10-K',
  '10-K/A',
  '10-Q',
  '10-Q/A',
  '10-KT',
  '10-KT/A',
  '10-QT',
  '10-QT/A',
]);

/** SEC publishes the ticker map once a day. */
const TICKER_MAP_REFRESH_MS = 24 * 3_600_000;
/** After a failed refresh the previous map keeps serving, and the next try waits this long. */
const TICKER_MAP_RETRY_MS = 3_600_000;
const FORBIDDEN_PAUSE_MS = 15 * 60_000;
const RATE_LIMITED_DEFAULT_PAUSE_MS = 2 * 60_000;
/**
 * After a 5xx (other than 503) or a timeout. Long enough that the request at the head of the queue,
 * the only one each pause charges to its symbol, still has attempts left after a 30-minute outage.
 */
export const SEC_SERVER_ERROR_PAUSE_MS = 5 * 60_000;

const CIK_PATTERN = /^\d{10}$/;
const SEC_TICKER_PATTERN = /^[A-Z0-9]{1,6}(?:-[A-Z0-9]{1,3})?$/;
/** A common share class: a bare ticker, or NYSE's single-letter dash class (`-P` is a preferred). */
const SHARE_CLASS_TICKER_PATTERN = /^[A-Z]{1,5}(?:-[A-OQ-Z])?$/;
/**
 * Nasdaq's fifth-letter codes that are never a common class: preferreds (M, N, O, P), rights (R),
 * units (U), warrants (W) and convertible bonds (G, H, I).
 */
const NASDAQ_NON_COMMON_TICKER_PATTERN = /^[A-Z]{4}[GHIMNOPRUW]$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** An inline XBRL primary document: a plain file name ending in `.htm`. */
const INLINE_DOCUMENT_PATTERN = /\.htm$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * SEC identifies automated clients by User-Agent and asks for a contact in it. A value without an
 * email address or a URL (the app's `ProCharting/1.0` default, for one) does not qualify.
 */
export const isContactUserAgent = (value: string | undefined): boolean => {
  const trimmed = value?.trim() ?? '';
  return trimmed.includes('@') || trimmed.toLowerCase().includes('http');
};

export type SecUnavailableReason = 'disabled' | 'forbidden' | 'rate-limited' | 'server-error';

/**
 * SEC cannot be asked right now, for a reason that has nothing to do with the symbol: the client
 * is disabled, or the circuit is open after a 403, 429, 5xx or timeout. A caller should not count
 * it as a failed attempt for the symbol it was refreshing.
 */
export class SecUnavailableError extends Error {
  readonly reason: SecUnavailableReason;
  /** When the circuit closes (epoch ms); `null` when the client is disabled for the process. */
  readonly retryAt: number | null;

  constructor(reason: SecUnavailableReason, retryAt: number | null, message: string) {
    super(message);
    this.name = 'SecUnavailableError';
    this.reason = reason;
    this.retryAt = retryAt;
  }
}

/**
 * A request reached SEC and failed: an HTTP error, a timeout or a body that is not JSON. After a
 * 5xx or a timeout the circuit is open as well, so only this request fails this way and the ones
 * after it fail with `SecUnavailableError`.
 */
export class SecRequestError extends Error {
  /** The HTTP status, or `null` for a timeout or an unreadable body. */
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.name = 'SecRequestError';
    this.status = status;
  }
}

/**
 * `Retry-After` as a delay in milliseconds: delta-seconds or an HTTP date.
 * @returns `null` when the header is absent or unreadable.
 */
export const parseRetryAfterMs = (header: string | null, nowMs: number): number | null => {
  const trimmed = header?.trim() ?? '';
  if (trimmed === '') return null;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1_000;
  const retryAt = Date.parse(trimmed);
  return Number.isFinite(retryAt) ? Math.max(0, retryAt - nowMs) : null;
};

export type SleepUnlessAborted = (ms: number, signal?: AbortSignal) => Promise<void>;

const sleepUnlessAborted: SleepUnlessAborted = (ms, signal) =>
  delay(ms, undefined, signal ? { signal } : undefined);

export interface SecRequestGateOptions {
  spacingMs: number;
  now?: () => number;
  sleep?: SleepUnlessAborted;
}

/**
 * Starts SEC requests at least `spacingMs` apart, in the order they asked. Each caller reserves
 * the next free slot before it waits, so concurrent callers never share one. A caller that aborts
 * while waiting gives its slot up unused.
 */
export class SecRequestGate {
  private nextSlotAt = Number.NEGATIVE_INFINITY;
  private readonly spacingMs: number;
  private readonly now: () => number;
  private readonly sleep: SleepUnlessAborted;

  constructor(options: SecRequestGateOptions) {
    this.spacingMs = options.spacingMs;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? sleepUnlessAborted;
  }

  async waitForSlot(signal?: AbortSignal): Promise<void> {
    const now = this.now();
    const slotAt = Math.max(now, this.nextSlotAt);
    this.nextSlotAt = slotAt + this.spacingMs;
    if (slotAt > now) await this.sleep(slotAt - now, signal);
  }
}

// ---------------------------------------------------------------------------------------------
// Ticker map (`company_tickers_exchange.json`)
// ---------------------------------------------------------------------------------------------

export interface SecListing {
  /** Ten digits, zero-padded. */
  cik: string;
  name: string;
  /** SEC's spelling: `BRK-B`, `BAC-PB`. */
  ticker: string;
  /** `Nasdaq`, `NYSE`, `CBOE`, `OTC`…, or `null` when SEC lists no exchange. */
  exchange: string | null;
}

export interface SecTickerMap {
  byTicker: ReadonlyMap<string, SecListing>;
  /** Every listing a filer has, in the file's order. */
  byCik: ReadonlyMap<string, readonly SecListing[]>;
}

/**
 * Reads SEC's columnar ticker file (`{fields: [...], data: [[cik, name, ticker, exchange], ...]}`),
 * locating each column by name. Rows with an unusable CIK or ticker (`NONE.`) are skipped; a ticker
 * listed twice keeps its first row, the larger company in SEC's ordering.
 * @throws When the payload is not that file.
 */
export const parseSecTickerMap = (payload: unknown): SecTickerMap => {
  const fields = isRecord(payload) && Array.isArray(payload.fields) ? payload.fields : null;
  const data = isRecord(payload) && Array.isArray(payload.data) ? payload.data : null;
  const cikColumn = fields?.indexOf('cik') ?? -1;
  const nameColumn = fields?.indexOf('name') ?? -1;
  const tickerColumn = fields?.indexOf('ticker') ?? -1;
  const exchangeColumn = fields?.indexOf('exchange') ?? -1;
  if (!data || cikColumn < 0 || tickerColumn < 0 || exchangeColumn < 0) {
    throw new Error('SEC ticker map has an unexpected shape.');
  }

  const byTicker = new Map<string, SecListing>();
  const byCik = new Map<string, SecListing[]>();
  for (const row of data) {
    if (!Array.isArray(row)) continue;
    const cikValue: unknown = row[cikColumn];
    const tickerValue: unknown = row[tickerColumn];
    const exchangeValue: unknown = row[exchangeColumn];
    const nameValue: unknown = nameColumn >= 0 ? row[nameColumn] : '';
    if (typeof cikValue !== 'number' || !Number.isInteger(cikValue) || cikValue <= 0) continue;
    if (typeof tickerValue !== 'string') continue;
    const ticker = tickerValue.trim().toUpperCase();
    if (!SEC_TICKER_PATTERN.test(ticker) || byTicker.has(ticker)) continue;

    const listing: SecListing = {
      cik: String(cikValue).padStart(10, '0'),
      name: typeof nameValue === 'string' ? nameValue : '',
      ticker,
      exchange: typeof exchangeValue === 'string' && exchangeValue !== '' ? exchangeValue : null,
    };
    byTicker.set(ticker, listing);
    const siblings = byCik.get(listing.cik);
    if (siblings) siblings.push(listing);
    else byCik.set(listing.cik, [listing]);
  }
  if (byTicker.size === 0) throw new Error('SEC ticker map has no usable rows.');
  return { byTicker, byCik };
};

/** The SEC listing for a directory symbol (`BRK.B` is SEC's `BRK-B`), or `null` for a non-filer. */
export const findSecListing = (tickerMap: SecTickerMap, symbol: string): SecListing | null =>
  tickerMap.byTicker.get(toSecTicker(symbol)) ?? null;

/**
 * The filer's exchange-listed tickers that could be a common share class, in directory form
 * (`BRK.A`, `BRK.B`). SEC's map cannot tell a class share from a note or a preferred on its own:
 * Southern Co lists its junior notes as `SOJC`…`SOJF`, AT&T a note as `TBB`, and Alphabet notes as
 * `GOOGM`/`GOOGN`. So this only drops what the ticker itself rules out (OTC and exchange-less rows,
 * preferred/warrant/unit/rights suffixes); `isMultiClassIssuer` then asks the symbol directory.
 */
export const listShareClassCandidates = (tickerMap: SecTickerMap, cik: string): string[] =>
  (tickerMap.byCik.get(cik) ?? [])
    .filter((listing) => listing.exchange !== null && listing.exchange !== 'OTC')
    .filter(
      (listing) =>
        SHARE_CLASS_TICKER_PATTERN.test(listing.ticker) &&
        !NASDAQ_NON_COMMON_TICKER_PATTERN.test(listing.ticker),
    )
    .map((listing) => toFinancialsSymbol(listing.ticker))
    .filter((symbol): symbol is string => symbol !== null);

/**
 * More than one listed common class reports under one CIK (BRK.A/BRK.B, GOOG/GOOGL), so the SEC
 * document's per-share rows belong to one class only. `isCommonStock` is the symbol directory's
 * answer (TradingView types SOJD, GOOGM and AT&T's notes as preferred, and lists no TBB).
 */
export const isMultiClassIssuer = (
  candidates: readonly string[],
  isCommonStock: (symbol: string) => boolean,
): boolean => candidates.filter(isCommonStock).length > 1;

// ---------------------------------------------------------------------------------------------
// Submissions (`data.sec.gov/submissions/CIK##########.json`)
// ---------------------------------------------------------------------------------------------

export interface SecPeriodicFiling {
  accession: string;
  form: string;
  /** ISO date the filing was accepted. */
  filed: string;
  /** ISO period end the filing reports on, or `null` when SEC left it blank. */
  reportDate: string | null;
}

/** A 10-Q filed in inline XBRL, whose instance EDGAR extracts beside its primary document. */
export interface SecQuarterlyReport {
  accession: string;
  /** ISO date the filing was accepted. */
  filed: string;
  /** ISO date of the quarter end it reports on. */
  reportDate: string;
  /** `nvda-20260726.htm`; the instance is `nvda-20260726_htm.xml`. */
  primaryDocument: string;
}

export interface SecFilerSummary {
  cik: string;
  entityName: string;
  /** The newest 10-K/10-Q (amendments and transition reports included); `null` for a 20-F filer. */
  latestPeriodicFiling: SecPeriodicFiling | null;
  /** The 10-Qs in `filings.recent` filed in inline XBRL, in the file's order (newest first). */
  quarterlyReports: SecQuarterlyReport[];
}

/**
 * The newest periodic report in `filings.recent`, which SEC keeps to at least the last year, so a
 * filer that reports quarterly always has one there. Picked by filing date rather than position,
 * with the earlier row (SEC lists newest first) winning a tie.
 * @throws When the payload has no `filings.recent` columns.
 */
export const readSecFilerSummary = (cik: string, submissions: unknown): SecFilerSummary => {
  const filings = isRecord(submissions) ? submissions.filings : undefined;
  const recent = isRecord(filings) ? filings.recent : undefined;
  const forms = isRecord(recent) ? recent.form : undefined;
  const accessions = isRecord(recent) ? recent.accessionNumber : undefined;
  const filingDates = isRecord(recent) ? recent.filingDate : undefined;
  if (!Array.isArray(forms) || !Array.isArray(accessions) || !Array.isArray(filingDates)) {
    throw new Error('SEC submissions have no filings.recent columns.');
  }
  const reportDates = isRecord(recent) && Array.isArray(recent.reportDate) ? recent.reportDate : [];
  const primaryDocuments =
    isRecord(recent) && Array.isArray(recent.primaryDocument) ? recent.primaryDocument : [];
  const inlineFlags =
    isRecord(recent) && Array.isArray(recent.isInlineXBRL) ? recent.isInlineXBRL : [];

  let latest: SecPeriodicFiling | null = null;
  const quarterlyReports: SecQuarterlyReport[] = [];
  for (let index = 0; index < forms.length; index += 1) {
    const form: unknown = forms[index];
    const accession: unknown = accessions[index];
    const filed: unknown = filingDates[index];
    const reportDate: unknown = reportDates[index];
    if (typeof form !== 'string' || !PERIODIC_REPORT_FORMS.has(form)) continue;
    if (typeof accession !== 'string' || typeof filed !== 'string' || !DATE_PATTERN.test(filed)) {
      continue;
    }
    const primaryDocument: unknown = primaryDocuments[index];
    if (
      form === '10-Q' &&
      Boolean(inlineFlags[index]) &&
      typeof primaryDocument === 'string' &&
      INLINE_DOCUMENT_PATTERN.test(primaryDocument) &&
      typeof reportDate === 'string' &&
      DATE_PATTERN.test(reportDate)
    ) {
      quarterlyReports.push({ accession, filed, reportDate, primaryDocument });
    }
    if (latest !== null && filed <= latest.filed) continue;
    latest = {
      accession,
      form,
      filed,
      reportDate:
        typeof reportDate === 'string' && DATE_PATTERN.test(reportDate) ? reportDate : null,
    };
  }

  const name = isRecord(submissions) ? submissions.name : undefined;
  return {
    cik,
    entityName: typeof name === 'string' ? name : '',
    latestPeriodicFiling: latest,
    quarterlyReports,
  };
};

/** Where EDGAR serves the XBRL instance it extracted from an inline 10-Q. */
export const toQuarterlyReportInstanceUrl = (cik: string, report: SecQuarterlyReport): string =>
  `${SEC_ARCHIVES_BASE}/${Number(cik)}/${report.accession.replaceAll('-', '')}/` +
  report.primaryDocument.replace(INLINE_DOCUMENT_PATTERN, '_htm.xml');

// ---------------------------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------------------------

export interface SecEdgarClientOptions {
  /** `SEC_EDGAR_USER_AGENT`; the client is disabled unless `isContactUserAgent` accepts it. */
  userAgent: string | undefined;
  spacingMs: number;
  timeoutMs: number;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: SleepUnlessAborted;
  warn?: (message: string) => void;
}

/**
 * One per process: the gate and the circuit only protect SEC if every request shares them.
 * Calls run one at a time in the worker, but the client does not rely on it.
 */
export class SecEdgarClient {
  /** False without a contact User-Agent; every request then fails with `SecUnavailableError`. */
  readonly enabled: boolean;
  /** Requests sent to SEC so far; a worker pass reports its own delta. */
  requestsSent = 0;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly gate: SecRequestGate;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;
  private circuitOpenUntil = 0;
  private circuitReason: SecUnavailableReason = 'forbidden';
  private tickerMap: SecTickerMap | null = null;
  private tickerMapRefreshAt = 0;
  private tickerMapRequest: Promise<SecTickerMap> | null = null;

  constructor(options: SecEdgarClientOptions) {
    this.userAgent = options.userAgent?.trim() ?? '';
    this.enabled = isContactUserAgent(this.userAgent);
    this.timeoutMs = options.timeoutMs;
    this.now = options.now ?? Date.now;
    this.gate = new SecRequestGate({
      spacingMs: options.spacingMs,
      now: this.now,
      sleep: options.sleep,
    });
    this.fetchImpl = options.fetch ?? fetch;
    this.warn = options.warn ?? ((message): void => console.warn(message));
    if (!this.enabled) {
      this.warn(
        '[scanner] SEC_EDGAR_USER_AGENT is missing or names no contact (an email address or URL); ' +
          'SEC statements are disabled and TradingView financials keep refreshing.',
      );
    }
  }

  /**
   * SEC's ticker → CIK map, fetched at most once a day and kept in memory. A failed refresh keeps
   * serving the previous map and tries again an hour later.
   * @throws When no map has ever been fetched and this fetch fails.
   */
  async getTickerMap(signal?: AbortSignal): Promise<SecTickerMap> {
    if (this.tickerMap && this.now() < this.tickerMapRefreshAt) return this.tickerMap;
    this.tickerMapRequest ??= this.refreshTickerMap(signal).finally(() => {
      this.tickerMapRequest = null;
    });
    return this.tickerMapRequest;
  }

  /** @returns `null` when SEC has no filer with this CIK (404). */
  async fetchFilerSummary(cik: string, signal?: AbortSignal): Promise<SecFilerSummary | null> {
    const submissions = await this.requestJson(
      `${SEC_SUBMISSIONS_BASE}/CIK${assertCik(cik)}.json`,
      signal,
    );
    return submissions === null ? null : readSecFilerSummary(cik, submissions);
  }

  /**
   * The raw companyfacts body (tens of MB parsed for a large filer: callers hold one at a time).
   * @returns `null` when the filer has no XBRL financial data (404).
   */
  async fetchCompanyFacts(cik: string, signal?: AbortSignal): Promise<unknown> {
    return this.requestJson(`${SEC_COMPANY_FACTS_BASE}/CIK${assertCik(cik)}.json`, signal);
  }

  /**
   * The XBRL instance of one inline 10-Q, as text (a few MB for a large filer).
   * @returns `null` when EDGAR has no such file (404).
   */
  async fetchQuarterlyReportInstance(
    cik: string,
    report: SecQuarterlyReport,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const body = await this.request(
      toQuarterlyReportInstanceUrl(assertCik(cik), report),
      'text',
      signal,
    );
    return typeof body === 'string' ? body : null;
  }

  private async refreshTickerMap(signal?: AbortSignal): Promise<SecTickerMap> {
    try {
      const payload = await this.requestJson(SEC_TICKER_MAP_URL, signal);
      if (payload === null) throw new SecRequestError('SEC ticker map returned HTTP 404.', 404);
      this.tickerMap = parseSecTickerMap(payload);
      this.tickerMapRefreshAt = this.now() + TICKER_MAP_REFRESH_MS;
      return this.tickerMap;
    } catch (error) {
      if (!this.tickerMap) throw error;
      this.tickerMapRefreshAt = this.now() + TICKER_MAP_RETRY_MS;
      return this.tickerMap;
    }
  }

  private assertAvailable(): void {
    if (!this.enabled) {
      throw new SecUnavailableError(
        'disabled',
        null,
        'SEC requests are disabled: no contact User-Agent.',
      );
    }
    if (this.now() < this.circuitOpenUntil) {
      throw new SecUnavailableError(
        this.circuitReason,
        this.circuitOpenUntil,
        `SEC requests are paused until ${new Date(this.circuitOpenUntil).toISOString()} (${this.circuitReason}).`,
      );
    }
  }

  /** `failure` completes "SEC ...": `answered HTTP 403`, `did not answer within 20000 ms`. */
  private openCircuit(reason: SecUnavailableReason, pauseMs: number, failure: string): void {
    this.circuitReason = reason;
    this.circuitOpenUntil = this.now() + pauseMs;
    // Once per opening: requests refused while it is open do not log.
    this.warn(
      `[scanner] SEC ${failure}; pausing SEC requests for ${Math.round(pauseMs / 1_000)} s.`,
    );
  }

  /** SEC asked to be left alone: this request is refused like the ones after it. */
  private refuseAfterStatus(reason: SecUnavailableReason, pauseMs: number, status: number): never {
    this.openCircuit(reason, pauseMs, `answered HTTP ${status}`);
    throw new SecUnavailableError(
      reason,
      this.circuitOpenUntil,
      `SEC answered HTTP ${status}; requests paused.`,
    );
  }

  /** @returns The parsed body, or `null` on a 404. */
  private requestJson(url: string, signal?: AbortSignal): Promise<unknown> {
    return this.request(url, 'json', signal);
  }

  /** @returns The parsed JSON or the text, or `null` on a 404. */
  private async request(
    url: string,
    body: 'json' | 'text',
    signal?: AbortSignal,
  ): Promise<unknown> {
    this.assertAvailable();
    try {
      await this.gate.waitForSlot(signal);
    } catch (error) {
      throw signal?.aborted ? signal.reason : error;
    }
    // The circuit may have opened while this request waited for its slot.
    this.assertAvailable();

    // A plain timer rather than `AbortSignal.timeout`, whose unreferenced timer lets an otherwise
    // idle process exit with the request still pending. It stays armed through `response.json()`.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    this.requestsSent += 1;
    try {
      const response = await this.fetchImpl(url, {
        headers: {
          'user-agent': this.userAgent,
          accept: body === 'json' ? 'application/json' : 'application/xml',
        },
        signal: requestSignal,
      });
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (response.status === 403) {
        await response.body?.cancel();
        this.refuseAfterStatus('forbidden', FORBIDDEN_PAUSE_MS, 403);
      }
      if (response.status === 429 || response.status === 503) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'), this.now());
        await response.body?.cancel();
        this.refuseAfterStatus(
          'rate-limited',
          retryAfterMs ?? RATE_LIMITED_DEFAULT_PAUSE_MS,
          response.status,
        );
      }
      if (response.status >= 500) {
        await response.body?.cancel();
        // SEC is failing, not this filer: the requests after this one wait. This one still fails
        // as a request, so a filer whose request always fails runs out of attempts.
        this.openCircuit(
          'server-error',
          SEC_SERVER_ERROR_PAUSE_MS,
          `answered HTTP ${response.status}`,
        );
        throw new SecRequestError(`SEC returned HTTP ${response.status}.`, response.status);
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new SecRequestError(`SEC returned HTTP ${response.status}.`, response.status);
      }
      if (body === 'text') return await response.text();
      try {
        return await response.json();
      } catch (error) {
        if (requestSignal.aborted) throw error;
        throw new SecRequestError('SEC returned a body that is not JSON.', response.status);
      }
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (timeout.signal.aborted) {
        this.openCircuit(
          'server-error',
          SEC_SERVER_ERROR_PAUSE_MS,
          `did not answer within ${this.timeoutMs} ms`,
        );
        throw new SecRequestError(`SEC request timed out after ${this.timeoutMs} ms.`, null);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

const assertCik = (cik: string): string => {
  if (!CIK_PATTERN.test(cik)) throw new Error(`Not a ten-digit CIK: ${cik}`);
  return cik;
};

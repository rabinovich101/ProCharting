import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
  TRADINGVIEW_FUND_CONTENT_REVISION,
  TRADINGVIEW_QUOTE_CONTENT_REVISION,
} from '../../../packages/scanner-core/src/financials/document.ts';
import { TRADINGVIEW_FUND_FIELDS } from '../../../packages/scanner-core/src/financials/tradingview-fund-fields.ts';
import { TRADINGVIEW_QUOTE_FIELDS } from '../../../packages/scanner-core/src/financials/tradingview-quote-fields.ts';

import {
  QuoteUnavailableError,
  type FinancialsQuoteClient,
  type GatedSource,
  type QuotePauseReason,
  type QuoteSource,
  type QuoteSymbolAnswer,
  type SourceRunCounts,
  type SourceStatusSnapshot,
} from './financials-sources.ts';
import type { SleepUnlessAborted } from './sec-edgar.ts';
import {
  decodeQuoteFrames,
  encodeQuoteFrame,
  isQuoteHeartbeat,
} from './tradingview-quote-frames.ts';

/**
 * The client of TradingView's quote websocket, used only by the leader-only financials worker. It
 * asks for the fields the scanner REST does not publish (annual estimates, per-period report
 * dates, forward ratio history, payout history, the company profile, segment revenue), one socket
 * per worker pass.
 *
 * TradingView has no documented limits here, and its answer to abuse would land on the VM's IP,
 * so the client is conservative: sockets open at least 30 s apart, at most 60 sessions and 600
 * symbols in any hour, 9 symbols per `quote_add_symbols`. A socket that never opens (a 403 or 429
 * handshake shows only that way) pauses every session for 30 minutes, doubling; a timeout or an
 * early close for 5 minutes, doubling; an answer that breaks the protocol for 6 hours. The pass
 * skips the source while it is paused; TradingView's scanner and SEC do not depend on it.
 */
export const TRADINGVIEW_QUOTE_URL = 'wss://data.tradingview.com/socket.io/websocket';
export const TRADINGVIEW_ORIGIN = 'https://www.tradingview.com';
/** Open and the greeting together; both took 0.9-1.2 s in the probes. */
export const QUOTE_CONNECT_TIMEOUT_MS = 10_000;
/** Per `quote_add_symbols`: 9 symbols answered within 1.2 s, and two server heartbeats fit. */
export const QUOTE_ANSWER_TIMEOUT_MS = 15_000;
/** The most symbols tested in one add. */
export const QUOTE_SYMBOLS_PER_ADD = 9;
/** The floor between socket opens. `fetchQuotes` waits for it; a pass never skips on it. */
export const QUOTE_SESSION_SPACING_MS = 30_000;
/** Rolling hour. One page view is one pass and one socket, so this is not set lower. */
export const QUOTE_SESSIONS_PER_HOUR = 60;
/** Rolling hour, above the earnings-season peak (about 80 symbols a day). */
export const QUOTE_SYMBOLS_PER_HOUR = 600;
/**
 * About 3 times the largest real answer (NYSE:B, 53,790 characters framed with the 129 fields of
 * content revision 3, 2026-10-31; 32,729 with the 40 fields of revision 2). A session that
 * ignored the field list (276 KB for one symbol) fails as `protocol`.
 */
export const QUOTE_MAX_CHARS_PER_SYMBOL = 170_000;
/**
 * A fund session's cap: about 3 times the largest fund answer with the fund fields (AMEX:AGG,
 * 344,361 characters with its 1,000 holdings, 2026-10-17; 386 K unfiltered). Funds have their own
 * cap and their own client, so a fund that overflows never pauses the companies' sessions.
 */
export const FUND_QUOTE_MAX_CHARS_PER_SYMBOL = 1_000_000;
/** After a socket that never opened: 30, 60, 120, 240, then 360 minutes. */
export const QUOTE_REFUSED_PAUSE_MS = 30 * 60_000;
/** After a timeout or an early close, doubling. */
export const QUOTE_FAILURE_PAUSE_MS = 5 * 60_000;
/** After a protocol failure, fixed. */
export const QUOTE_PROTOCOL_PAUSE_MS = 6 * 3_600_000;
/** The cap for every escalation. */
export const QUOTE_MAX_PAUSE_MS = 6 * 3_600_000;

const HOUR_MS = 3_600_000;
const MAX_ERROR_LENGTH = 500;
const QUOTE_PAUSE_REASONS: ReadonlySet<unknown> = new Set<QuotePauseReason>([
  'refused',
  'timeout',
  'closed',
  'protocol',
  'budget',
]);

// ---------------------------------------------------------------------------------------------
// Session profiles and the shared spacing
// ---------------------------------------------------------------------------------------------

/**
 * What a client's sessions ask for and may receive. Companies and funds each have a client of their
 * own: their own field list, size cap, pause, failure count and budget, and their own status row.
 */
export interface QuoteSessionProfile {
  /** The source whose status row and per-symbol backoff these sessions feed. */
  source: QuoteSource;
  /** The log lines' name: "TradingView quote", "TradingView fund". */
  label: string;
  /** One `quote_set_fields`, never empty. */
  fields: readonly string[];
  /** A session's answer may not pass this many characters per ticker asked (`protocol` above). */
  maxCharsPerSymbol: number;
  /** The document revision this client writes, published in its status row. */
  contentRevision: number;
}

export const COMPANY_QUOTE_SESSION: QuoteSessionProfile = {
  source: 'tradingview-quote',
  label: 'TradingView quote',
  fields: TRADINGVIEW_QUOTE_FIELDS,
  maxCharsPerSymbol: QUOTE_MAX_CHARS_PER_SYMBOL,
  contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
};

export const FUND_QUOTE_SESSION: QuoteSessionProfile = {
  source: 'tradingview-fund',
  label: 'TradingView fund',
  fields: TRADINGVIEW_FUND_FIELDS,
  maxCharsPerSymbol: FUND_QUOTE_MAX_CHARS_PER_SYMBOL,
  contentRevision: TRADINGVIEW_FUND_CONTENT_REVISION,
};

/**
 * The last socket open to data.tradingview.com. The worker gives its quote, fund and fund-series
 * clients one, so their sockets open at least `QUOTE_SESSION_SPACING_MS` apart from each other:
 * the spacing protects the VM's IP, which all three share.
 */
export interface SocketSpacing {
  lastOpenAt: number;
}

export const createSocketSpacing = (): SocketSpacing => ({
  lastOpenAt: Number.NEGATIVE_INFINITY,
});

// ---------------------------------------------------------------------------------------------
// Socket
// ---------------------------------------------------------------------------------------------

export interface QuoteSocketEvent {
  data?: unknown;
  code?: number;
}

/** The part of the WebSocket API the client uses; tests inject a fake. */
export interface QuoteSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: 'open' | 'message' | 'error' | 'close',
    listener: (event: QuoteSocketEvent) => void,
  ): void;
}

export type QuoteSocketFactory = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => QuoteSocket;

type NodeWebSocketConstructor = new (
  url: string,
  init: { headers: Readonly<Record<string, string>> },
) => QuoteSocket;

/**
 * Node 22's global WebSocket (undici) accepts the non-standard `{ headers }` init that carries the
 * `Origin`. `@types/node` 20 does not type that global, hence the one cast. `null` on a runtime
 * without it, which disables the client.
 */
export const createNodeQuoteSocket: QuoteSocketFactory | null = (() => {
  const NodeWebSocket = (globalThis as { WebSocket?: NodeWebSocketConstructor }).WebSocket;
  return NodeWebSocket === undefined
    ? null
    : (url: string, headers: Readonly<Record<string, string>>) =>
        new NodeWebSocket(url, { headers });
})();

// ---------------------------------------------------------------------------------------------
// One session
// ---------------------------------------------------------------------------------------------

export type SessionFailureReason = Exclude<QuotePauseReason, 'budget'>;

/** A session that failed as a whole, before the client turns it into its pause. */
export class QuoteSessionFailure extends Error {
  readonly reason: SessionFailureReason;
  readonly chargedTickers: readonly string[];

  constructor(reason: SessionFailureReason, message: string, chargedTickers: readonly string[]) {
    super(message);
    this.name = 'QuoteSessionFailure';
    this.reason = reason;
    this.chargedTickers = chargedTickers;
  }
}

interface QuoteSessionOptions {
  socketFactory: QuoteSocketFactory;
  sessionId: string;
  fields: readonly string[];
  maxCharsPerSymbol: number;
  tickers: readonly string[];
  connectTimeoutMs: number;
  answerTimeoutMs: number;
  signal: AbortSignal;
  beat: () => Promise<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toChunks = (tickers: readonly string[]): string[][] =>
  Array.from({ length: Math.ceil(tickers.length / QUOTE_SYMBOLS_PER_ADD) }, (_, index) =>
    tickers.slice(index * QUOTE_SYMBOLS_PER_ADD, (index + 1) * QUOTE_SYMBOLS_PER_ADD),
  );

/**
 * One socket from open to close. A failure rejects whatever the session is waiting for; one that
 * lands while it waits on `beat` is thrown when that returns. Events after `close` are ignored.
 */
class QuoteSession {
  /** Some ticker settled `ok`: the socket works, so an unanswered ticker is its own failure. */
  hasOkAnswer = false;
  private readonly options: QuoteSessionOptions;
  private readonly maxChars: number;
  private readonly answers = new Map<string, QuoteSymbolAnswer>();
  private readonly merged = new Map<string, Record<string, unknown>>();
  private readonly asked = new Set<string>();
  private readonly pending = new Set<string>();
  private socket: QuoteSocket | null = null;
  private opened = false;
  private greeted = false;
  private done = false;
  private failure: unknown = null;
  private waiter: { resolve: () => void; reject: (error: unknown) => void } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private buffer = '';
  private receivedChars = 0;

  constructor(options: QuoteSessionOptions) {
    this.options = options;
    this.maxChars = options.maxCharsPerSymbol * options.tickers.length;
  }

  async run(): Promise<Map<string, QuoteSymbolAnswer>> {
    const { signal, sessionId, tickers } = this.options;
    const abort = (): void => this.fail(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      await this.connect();
      this.send('set_auth_token', ['unauthorized_user_token']);
      this.send('quote_create_session', [sessionId]);
      this.send('quote_set_fields', [sessionId, ...this.options.fields]);
      let previous: readonly string[] = [];
      for (const chunk of toChunks(tickers)) {
        if (previous.length > 0) {
          await this.options.beat();
          if (this.failure !== null) throw this.failure;
          this.send('quote_remove_symbols', [sessionId, ...previous]);
        }
        await this.ask(chunk);
        previous = chunk;
      }
      return new Map(
        tickers.map((ticker): [string, QuoteSymbolAnswer] => [ticker, this.answers.get(ticker)!]),
      );
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  /** Clears the timer and closes the socket; every later event is a no-op. */
  close(): void {
    this.done = true;
    this.clearTimer();
    try {
      this.socket?.close(1000);
    } catch {
      // Already closed.
    }
  }

  /** One timer covers the open and the greeting. */
  private connect(): Promise<void> {
    return this.wait(() => {
      const { connectTimeoutMs } = this.options;
      this.armTimer(connectTimeoutMs, () =>
        this.failSession('timeout', `no greeting within ${connectTimeoutMs} ms`),
      );
      let socket: QuoteSocket;
      try {
        socket = this.options.socketFactory(TRADINGVIEW_QUOTE_URL, { Origin: TRADINGVIEW_ORIGIN });
      } catch (error) {
        this.failSession('refused', `the socket could not be created: ${String(error)}`);
        return;
      }
      this.socket = socket;
      socket.addEventListener('open', () => {
        this.opened = true;
      });
      socket.addEventListener('message', (event) => this.receive(event.data));
      socket.addEventListener('error', () =>
        this.opened
          ? this.failSession('closed', 'the socket failed')
          : this.failSession('refused', 'the socket failed before it opened'),
      );
      socket.addEventListener('close', (event) =>
        this.opened
          ? this.failSession('closed', `TradingView closed the socket (code ${event.code})`)
          : this.failSession('refused', `the socket closed before it opened (code ${event.code})`),
      );
    });
  }

  private ask(chunk: readonly string[]): Promise<void> {
    return this.wait(() => {
      for (const ticker of chunk) {
        this.asked.add(ticker);
        this.pending.add(ticker);
      }
      this.send('quote_add_symbols', [this.options.sessionId, ...chunk]);
      this.armTimer(this.options.answerTimeoutMs, () => this.expireChunk());
    });
  }

  /** The tickers the socket works for keep their answers; the rest of the chunk is silent. */
  private expireChunk(): void {
    if (!this.hasOkAnswer) {
      this.failSession('timeout', `no answer within ${this.options.answerTimeoutMs} ms`);
      return;
    }
    for (const ticker of this.pending) this.answers.set(ticker, { kind: 'silent' });
    this.pending.clear();
    this.resolveWait();
  }

  private receive(data: unknown): void {
    if (this.done || this.failure !== null) return;
    if (typeof data !== 'string') {
      this.failSession('protocol', 'TradingView sent a binary message');
      return;
    }
    this.receivedChars += data.length;
    if (this.receivedChars > this.maxChars) {
      this.failSession('protocol', `the answer passed ${this.maxChars} characters`);
      return;
    }
    let frames: string[];
    try {
      const decoded = decodeQuoteFrames(this.buffer + data, this.maxChars);
      frames = decoded.frames;
      this.buffer = decoded.rest;
    } catch (error) {
      this.failSession('protocol', error instanceof Error ? error.message : String(error));
      return;
    }
    for (const payload of frames) {
      if (this.failure !== null) return;
      if (isQuoteHeartbeat(payload)) {
        this.sendFrame(payload);
        continue;
      }
      let message: unknown;
      try {
        message = JSON.parse(payload);
      } catch {
        this.failSession(
          'protocol',
          `an undecodable frame: ${JSON.stringify(payload.slice(0, 80))}`,
        );
        return;
      }
      this.route(message);
    }
  }

  private route(message: unknown): void {
    if (!isRecord(message)) return;
    if (message.m === 'critical_error' || message.m === 'protocol_error') {
      this.failSession(
        'protocol',
        `TradingView sent ${message.m}: ${JSON.stringify(message.p ?? null).slice(0, 200)}`,
      );
      return;
    }
    if (!this.greeted) {
      // The greeting (`session_id`, `release`, ...) precedes everything the session asks for.
      this.greeted = true;
      this.clearTimer();
      this.resolveWait();
      return;
    }
    const params = Array.isArray(message.p) ? message.p : [];
    if (params[0] !== this.options.sessionId) return;
    const body: unknown = params[1];
    if (message.m === 'qsd' && isRecord(body)) this.receiveQuote(body);
    if (message.m === 'quote_completed' && typeof body === 'string' && this.pending.has(body)) {
      this.settle(body, { kind: 'ok', values: this.merged.get(body) ?? Object.create(null) });
    }
  }

  /** `s: 'ok'` merges `v` (two frames per symbol); `s: 'error'` is terminal, no completion follows. */
  private receiveQuote(body: Record<string, unknown>): void {
    const ticker = body.n;
    if (typeof ticker !== 'string' || !this.pending.has(ticker)) return;
    if (body.s === 'error') {
      this.settle(ticker, {
        kind: 'error',
        message: typeof body.errmsg === 'string' ? body.errmsg : 'error',
      });
      return;
    }
    if (body.s !== 'ok' || !isRecord(body.v)) return;
    // No prototype, so a `__proto__` key stays a key.
    const values: Record<string, unknown> = this.merged.get(ticker) ?? Object.create(null);
    for (const [field, value] of Object.entries(body.v)) values[field] = value;
    this.merged.set(ticker, values);
  }

  private settle(ticker: string, answer: QuoteSymbolAnswer): void {
    this.answers.set(ticker, answer);
    this.pending.delete(ticker);
    if (answer.kind === 'ok') this.hasOkAnswer = true;
    if (this.pending.size > 0) return;
    this.clearTimer();
    this.resolveWait();
  }

  private send(method: string, params: unknown[]): void {
    this.sendFrame(JSON.stringify({ m: method, p: params }));
  }

  /** Also echoes a heartbeat: its payload as received. */
  private sendFrame(payload: string): void {
    try {
      this.socket?.send(encodeQuoteFrame(payload));
    } catch (error) {
      this.failSession('closed', `a send failed: ${String(error)}`);
    }
  }

  /** `timeout` and `closed` charge the tickers asked and not settled, never those not yet asked. */
  private failSession(reason: SessionFailureReason, message: string): void {
    const charged =
      reason === 'timeout' || reason === 'closed'
        ? [...this.asked].filter((ticker) => !this.answers.has(ticker))
        : [];
    this.fail(new QuoteSessionFailure(reason, message, charged));
  }

  private fail(error: unknown): void {
    if (this.done || this.failure !== null) return;
    this.failure = error;
    this.clearTimer();
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.reject(error);
  }

  private wait(start: () => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.failure !== null) {
        reject(this.failure);
        return;
      }
      this.waiter = { resolve, reject };
      start();
    });
  }

  private resolveWait(): void {
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.resolve();
  }

  private armTimer(ms: number, onExpire: () => void): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      onExpire();
    }, ms);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

// ---------------------------------------------------------------------------------------------
// The gate every TradingView socket client shares the rules of
// ---------------------------------------------------------------------------------------------

/** Sessions and symbols counted at an instant: one session each, or one restored run. */
export interface SocketUsage {
  atMs: number;
  sessions: number;
  symbols: number;
}

interface SocketPause {
  reason: QuotePauseReason;
  until: number;
}

/** What a gate reports in its status row and its log lines. */
export interface SocketGateProfile {
  source: GatedSource;
  /** The log lines' name: "TradingView quote", "TradingView fund series". */
  label: string;
  /** The document revision the client writes, published in its status row. */
  contentRevision: number;
}

export interface TradingViewSocketGateOptions {
  profile: SocketGateProfile;
  spacing: SocketSpacing;
  now: () => number;
  sleep: SleepUnlessAborted;
  warn: (message: string) => void;
  error: (message: string) => void;
}

/**
 * One client's pause, budget and failure count, and its place in the shared socket spacing: the
 * rules every TradingView socket client keeps (the quote, fund and fund-series clients). A socket
 * that never opens pauses the client for 30 minutes, doubling; a timeout or an early close for 5
 * minutes, doubling; a protocol failure for 6 hours. At most 60 sessions and 600 symbols in any
 * hour; sockets of every client open at least 30 s apart.
 */
export class TradingViewSocketGate {
  private readonly profile: SocketGateProfile;
  private readonly spacing: SocketSpacing;
  private readonly now: () => number;
  private readonly sleep: SleepUnlessAborted;
  private readonly warn: (message: string) => void;
  private readonly error: (message: string) => void;
  private pausedUntil = 0;
  private pauseReason: QuotePauseReason | null = null;
  /** Consecutive session failures; a session with an `ok` answer resets it. */
  private failures = 0;
  private lastSuccessAt: number | null = null;
  private lastFailureAt: number | null = null;
  private lastError: string | null = null;
  private usage: SocketUsage[] = [];

  constructor(options: TradingViewSocketGateOptions) {
    this.profile = options.profile;
    this.spacing = options.spacing;
    this.now = options.now;
    this.sleep = options.sleep;
    this.warn = options.warn;
    this.error = options.error;
  }

  /** Not paused at `nowMs`, and the rolling hour has a session and symbols left. */
  isOpen(nowMs: number): boolean {
    return this.readPause(nowMs) === null;
  }

  /**
   * Admits one session of `symbolCount` symbols: refused at once while paused or when the hour
   * would be spent, otherwise it waits for its spacing slot (a beat before and after the wait) and
   * counts the open, which anchors the spacing and spends the budget whether or not the socket
   * opens.
   * @throws QuoteUnavailableError when paused or past the budget; `signal.reason` on abort.
   */
  async open(symbolCount: number, signal: AbortSignal, beat: () => Promise<void>): Promise<void> {
    this.assertSessionAllowed(symbolCount);
    const waitMs = this.spacing.lastOpenAt + QUOTE_SESSION_SPACING_MS - this.now();
    if (waitMs > 0) {
      await beat();
      try {
        await this.sleep(waitMs, signal);
      } catch (error) {
        throw signal.aborted ? signal.reason : error;
      }
      await beat();
      signal.throwIfAborted();
    }
    const openedAt = this.now();
    this.spacing.lastOpenAt = openedAt;
    this.usage.push({ atMs: openedAt, sessions: 1, symbols: symbolCount });
    const budget = this.readPause(openedAt);
    if (budget !== null) this.logPause(budget, 'this session spent the hour');
  }

  /** A session served some symbol: the escalation starts over. */
  recordSuccess(): void {
    this.failures = 0;
    this.lastSuccessAt = this.now();
  }

  /** A session that failed as a whole: its pause, and the error the client throws. */
  recordFailure(failure: QuoteSessionFailure, hadOkAnswer: boolean): QuoteUnavailableError {
    // A session that served some ticker before it failed starts the escalation over.
    this.failures = (hadOkAnswer ? 0 : this.failures) + 1;
    const basePauseMs =
      failure.reason === 'refused' ? QUOTE_REFUSED_PAUSE_MS : QUOTE_FAILURE_PAUSE_MS;
    const pauseMs =
      failure.reason === 'protocol'
        ? QUOTE_PROTOCOL_PAUSE_MS
        : Math.min(basePauseMs * 2 ** (this.failures - 1), QUOTE_MAX_PAUSE_MS);
    const until = this.now() + pauseMs;
    this.pause(failure.reason, until, failure.message);
    return new QuoteUnavailableError(
      failure.reason,
      until,
      `${this.profile.label} session failed (${failure.reason}): ${failure.message}`,
      failure.chargedTickers,
    );
  }

  /** The session canary's verdict: the fixed `protocol` pause, logged with `console.error`. */
  reportProtocolFailure(message: string): void {
    this.failures += 1;
    this.pause('protocol', this.now() + QUOTE_PROTOCOL_PAUSE_MS, message);
  }

  snapshot(enabled: boolean, nowMs: number): SourceStatusSnapshot {
    const pause = enabled ? this.readPause(nowMs) : null;
    return {
      source: this.profile.source,
      state: !enabled ? 'disabled' : pause === null ? 'enabled' : 'paused',
      reason: pause?.reason ?? null,
      pausedUntil: pause?.until ?? null,
      failures: this.failures,
      lastSuccessAt: this.lastSuccessAt,
      lastFailureAt: this.lastFailureAt,
      lastError: this.lastError,
      contentRevision: this.profile.contentRevision,
    };
  }

  /**
   * The last success and failure are facts and always come back; the pause, its reason and the
   * escalation count only while the stored pause still runs at `nowMs`. `usage` refills the hour.
   */
  restore(status: SourceStatusSnapshot | null, usage: readonly SocketUsage[], nowMs: number): void {
    if (status !== null) {
      this.lastSuccessAt = status.lastSuccessAt;
      this.lastFailureAt = status.lastFailureAt;
      this.lastError = status.lastError;
      if (
        status.state === 'paused' &&
        status.pausedUntil !== null &&
        status.pausedUntil > nowMs &&
        QUOTE_PAUSE_REASONS.has(status.reason)
      ) {
        this.pausedUntil = status.pausedUntil;
        this.pauseReason = status.reason as QuotePauseReason;
        this.failures = status.failures;
      }
    }
    for (const entry of usage) {
      if (entry.sessions <= 0 && entry.symbols <= 0) continue;
      this.usage.push(entry);
    }
  }

  /** The stored pause, else the spent rolling hour, at `nowMs`. */
  private readPause(nowMs: number): SocketPause | null {
    if (nowMs < this.pausedUntil && this.pauseReason !== null) {
      return { reason: this.pauseReason, until: this.pausedUntil };
    }
    const usage = this.readUsage(nowMs);
    if (usage.sessions < QUOTE_SESSIONS_PER_HOUR && usage.symbols < QUOTE_SYMBOLS_PER_HOUR) {
      return null;
    }
    return { reason: 'budget', until: usage.oldestAtMs + HOUR_MS };
  }

  private readUsage(nowMs: number): { sessions: number; symbols: number; oldestAtMs: number } {
    this.usage = this.usage.filter((entry) => entry.atMs > nowMs - HOUR_MS);
    let sessions = 0;
    let symbols = 0;
    let oldestAtMs = nowMs;
    for (const entry of this.usage) {
      sessions += entry.sessions;
      symbols += entry.symbols;
      oldestAtMs = Math.min(oldestAtMs, entry.atMs);
    }
    return { sessions, symbols, oldestAtMs };
  }

  /** A pause or a spent hour refuses the session at once; the budget is never waited on. */
  private assertSessionAllowed(symbolCount: number): void {
    const nowMs = this.now();
    const pause = this.readPause(nowMs);
    if (pause !== null) {
      throw new QuoteUnavailableError(
        pause.reason,
        pause.until,
        `${this.profile.label} sessions are paused until ${new Date(pause.until).toISOString()} (${pause.reason}).`,
      );
    }
    const usage = this.readUsage(nowMs);
    if (usage.symbols + symbolCount <= QUOTE_SYMBOLS_PER_HOUR) return;
    // Not an escalation: the failure count stays.
    const until = usage.oldestAtMs + HOUR_MS;
    const message = `${symbolCount} more symbols would pass ${QUOTE_SYMBOLS_PER_HOUR} in an hour`;
    this.pausedUntil = until;
    this.pauseReason = 'budget';
    this.logPause({ reason: 'budget', until }, message);
    throw new QuoteUnavailableError('budget', until, message);
  }

  /** A failure's pause. */
  private pause(reason: SessionFailureReason, until: number, message: string): void {
    this.pausedUntil = until;
    this.pauseReason = reason;
    this.lastFailureAt = this.now();
    this.lastError = message.slice(0, MAX_ERROR_LENGTH);
    this.logPause({ reason, until }, message);
  }

  /** Once per opening; sessions refused while it runs do not log. */
  private logPause(pause: SocketPause, message: string): void {
    const seconds = Math.round((pause.until - this.now()) / 1_000);
    const line = `[scanner] ${this.profile.label} ${pause.reason}; no session for ${seconds} s. ${message}`;
    if (pause.reason === 'protocol') this.error(line);
    else this.warn(line);
  }
}

export const sleepUnlessAborted: SleepUnlessAborted = (ms, signal) =>
  delay(ms, undefined, signal ? { signal } : undefined);

// ---------------------------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------------------------

export interface TradingViewQuoteClientOptions {
  /** `SCANNER_FINANCIALS_QUOTE_ENABLED`. */
  enabled: boolean;
  /** The companies' sessions by default; the fund client passes `FUND_QUOTE_SESSION`. */
  session?: QuoteSessionProfile;
  /** Shared with the worker's other socket clients; a client of its own by default. */
  spacing?: SocketSpacing;
  /** `createNodeQuoteSocket` in production; `null` (no global WebSocket) disables the client. */
  socketFactory: QuoteSocketFactory | null;
  now?: () => number;
  sleep?: SleepUnlessAborted;
  warn?: (message: string) => void;
  error?: (message: string) => void;
  /** Tests shorten the two answer timers. */
  connectTimeoutMs?: number;
  answerTimeoutMs?: number;
}

const createSessionId = (): string => `qs_${randomBytes(6).toString('hex')}`;

/**
 * One per process: the spacing, the budget and the pause only protect TradingView if every
 * session shares them. The worker runs one pass at a time, and so one session.
 */
export class TradingViewQuoteClient implements FinancialsQuoteClient {
  readonly enabled: boolean;
  readonly session: QuoteSessionProfile;
  /** Sockets opened since start, counted at the open; a pass reads its own as the difference. */
  sessionsSent = 0;
  /** Tickers asked since start. */
  symbolsSent = 0;
  private readonly socketFactory: QuoteSocketFactory | null;
  private readonly now: () => number;
  private readonly connectTimeoutMs: number;
  private readonly answerTimeoutMs: number;
  private readonly gate: TradingViewSocketGate;

  constructor(options: TradingViewQuoteClientOptions) {
    this.session = options.session ?? COMPANY_QUOTE_SESSION;
    this.socketFactory = options.socketFactory;
    this.enabled = options.enabled && options.socketFactory !== null;
    this.now = options.now ?? Date.now;
    const warn = options.warn ?? ((message: string): void => console.warn(message));
    this.connectTimeoutMs = options.connectTimeoutMs ?? QUOTE_CONNECT_TIMEOUT_MS;
    this.answerTimeoutMs = options.answerTimeoutMs ?? QUOTE_ANSWER_TIMEOUT_MS;
    this.gate = new TradingViewSocketGate({
      profile: this.session,
      spacing: options.spacing ?? createSocketSpacing(),
      now: this.now,
      sleep: options.sleep ?? sleepUnlessAborted,
      warn,
      error: options.error ?? ((message): void => console.error(message)),
    });
    if (options.enabled && options.socketFactory === null) {
      warn(`[scanner] This runtime has no global WebSocket; the ${this.session.label} source is off.`);
    }
  }

  isAvailable(nowMs: number): boolean {
    return this.enabled && this.gate.isOpen(nowMs);
  }

  async fetchQuotes(
    tickers: readonly string[],
    signal: AbortSignal,
    beat: () => Promise<void>,
  ): Promise<Map<string, QuoteSymbolAnswer>> {
    signal.throwIfAborted();
    const socketFactory = this.socketFactory;
    if (!this.enabled || socketFactory === null) {
      throw new Error(`The ${this.session.label} client is disabled.`);
    }
    const unique = [...new Set(tickers)];
    if (unique.length === 0) return new Map();
    await this.gate.open(unique.length, signal, beat);
    this.sessionsSent += 1;
    this.symbolsSent += unique.length;

    const session = new QuoteSession({
      socketFactory,
      sessionId: createSessionId(),
      fields: this.session.fields,
      maxCharsPerSymbol: this.session.maxCharsPerSymbol,
      tickers: unique,
      connectTimeoutMs: this.connectTimeoutMs,
      answerTimeoutMs: this.answerTimeoutMs,
      signal,
      beat,
    });
    try {
      const answers = await session.run();
      if (session.hasOkAnswer) this.gate.recordSuccess();
      return answers;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof QuoteSessionFailure) {
        throw this.gate.recordFailure(error, session.hasOkAnswer);
      }
      throw error;
    } finally {
      session.close();
    }
  }

  reportProtocolFailure(message: string): void {
    this.gate.reportProtocolFailure(message);
  }

  snapshot(nowMs: number): SourceStatusSnapshot {
    return this.gate.snapshot(this.enabled, nowMs);
  }

  /** Each client refills its own budget: the companies' from the quote counts, funds' from 046's. */
  restore(
    status: SourceStatusSnapshot | null,
    runs: readonly SourceRunCounts[],
    nowMs: number,
  ): void {
    const isFund = this.session.source === 'tradingview-fund';
    this.gate.restore(
      status,
      runs.map((run) => ({
        atMs: run.startedAtMs,
        sessions: isFund ? (run.fundSessions ?? 0) : run.quoteSessions,
        symbols: isFund ? (run.fundSymbols ?? 0) : run.quoteSymbols,
      })),
      nowMs,
    );
  }
}

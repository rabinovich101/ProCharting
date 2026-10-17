import { randomBytes } from 'node:crypto';

import { TRADINGVIEW_FUND_SERIES_CONTENT_REVISION } from '../../../packages/scanner-core/src/financials/document.ts';
import type { FundSeriesAnswer } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund-series.ts';
import {
  toFundSeriesSymbol,
  type FundSeriesKind,
} from '../../../packages/scanner-core/src/financials/tradingview-fund-fields.ts';

import type {
  FinancialsFundSeriesClient,
  FundSeriesSymbolAnswer,
  SourceRunCounts,
  SourceStatusSnapshot,
} from './financials-sources.ts';
import type { SleepUnlessAborted } from './sec-edgar.ts';
import {
  createSocketSpacing,
  QUOTE_CONNECT_TIMEOUT_MS,
  QuoteSessionFailure,
  sleepUnlessAborted,
  TRADINGVIEW_ORIGIN,
  TRADINGVIEW_QUOTE_URL,
  TradingViewSocketGate,
  type QuoteSocket,
  type QuoteSocketFactory,
  type SessionFailureReason,
  type SocketGateProfile,
  type SocketSpacing,
} from './tradingview-quote.ts';
import {
  decodeQuoteFrames,
  encodeQuoteFrame,
  isQuoteHeartbeat,
} from './tradingview-quote-frames.ts';

/**
 * The client of TradingView's chart websocket for a fund's daily series, `FUND:{EX};{SYM};AUM_D`
 * and `FUND_FLOWS_D` (the AUM and Fund Flows charts of its Profile), used only by the leader-only
 * financials worker. One socket per pass; an anonymous chart session takes one series, so each
 * series gets a session of its own, and a fund's two are asked together, one fund at a time.
 *
 * It keeps the quote clients' rules through its own `TradingViewSocketGate`: its own pause, budget
 * and failure count, its own `tradingview-fund-series` status row, and the spacing shared with the
 * quote and fund clients (every socket to data.tradingview.com opens at least 30 s after the last).
 */

/** Every session since SPY's January 1993 launch (8,795 on 2026-10-16), with room. */
export const FUND_SERIES_AUM_BARS = 10_000;
/** The flows window is 400 days (`FUND_FLOWS_SERIES_DAYS`): about 286 weekdays, with room. */
export const FUND_SERIES_FLOWS_BARS = 300;
/** Per fund: SPY's two series (about 2 MB) arrived within 3 s in the probes. */
export const FUND_SERIES_ANSWER_TIMEOUT_MS = 20_000;
/** About 3 times SPY's two series on the wire; more breaks the protocol (`protocol` pause). */
export const FUND_SERIES_MAX_CHARS_PER_FUND = 6_000_000;

export const FUND_SERIES_GATE: SocketGateProfile = {
  source: 'tradingview-fund-series',
  label: 'TradingView fund series',
  contentRevision: TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
};

/** How many daily bars each series asks for. */
export interface FundSeriesBarCounts {
  aum: number;
  flows: number;
}

const DEFAULT_BAR_COUNTS: FundSeriesBarCounts = {
  aum: FUND_SERIES_AUM_BARS,
  flows: FUND_SERIES_FLOWS_BARS,
};

const SERIES_KINDS: readonly { key: 'aum' | 'flows'; kind: FundSeriesKind }[] = [
  { key: 'aum', kind: 'AUM_D' },
  { key: 'flows', kind: 'FUND_FLOWS_D' },
];
const MISSING: FundSeriesAnswer = { kind: 'missing' };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

interface PendingSeries {
  ticker: string;
  key: 'aum' | 'flows';
  currency: string | null;
  bars: unknown[];
}

interface FundSeriesSessionOptions {
  socketFactory: QuoteSocketFactory;
  tickers: readonly string[];
  barCounts: FundSeriesBarCounts;
  connectTimeoutMs: number;
  answerTimeoutMs: number;
  signal: AbortSignal;
  beat: () => Promise<void>;
}

/**
 * One socket from open to close. A failure rejects whatever the session is waiting for; events
 * after `close` are ignored.
 */
class FundSeriesSession {
  /** Some series resolved (with or without bars): the socket works and serves data. */
  hasOkAnswer = false;
  /** Some series settled (bars or an error): the socket works, so a silent fund is its own. */
  private hasAnswer = false;
  private readonly options: FundSeriesSessionOptions;
  private readonly maxChars: number;
  private readonly answers = new Map<string, FundSeriesSymbolAnswer>();
  private readonly settled = new Map<string, Partial<Record<'aum' | 'flows', FundSeriesAnswer>>>();
  private readonly pending = new Map<string, PendingSeries>();
  private readonly asked = new Set<string>();
  private socket: QuoteSocket | null = null;
  private opened = false;
  private greeted = false;
  private done = false;
  private failure: unknown = null;
  private waiter: { resolve: () => void; reject: (error: unknown) => void } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private buffer = '';
  private receivedChars = 0;

  constructor(options: FundSeriesSessionOptions) {
    this.options = options;
    this.maxChars = FUND_SERIES_MAX_CHARS_PER_FUND * options.tickers.length;
  }

  async run(): Promise<Map<string, FundSeriesSymbolAnswer>> {
    const { signal, tickers } = this.options;
    const abort = (): void => this.fail(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      await this.connect();
      this.send('set_auth_token', ['unauthorized_user_token']);
      for (const [index, ticker] of tickers.entries()) {
        if (index > 0) {
          await this.options.beat();
          if (this.failure !== null) throw this.failure;
        }
        await this.askFund(ticker);
      }
      return new Map(
        tickers.map((ticker): [string, FundSeriesSymbolAnswer] => [ticker, this.answers.get(ticker)!]),
      );
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  close(): void {
    this.done = true;
    this.clearTimer();
    try {
      this.socket?.close(1000);
    } catch {
      // Already closed.
    }
  }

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

  /** A fund's two series, each in a chart session of its own; a ticker with no series is answered. */
  private askFund(ticker: string): Promise<void> {
    this.asked.add(ticker);
    const symbols = SERIES_KINDS.map((series) => ({
      ...series,
      symbol: toFundSeriesSymbol(ticker, series.kind),
    }));
    if (symbols.some((series) => series.symbol === null)) {
      this.answers.set(ticker, { kind: 'ok', aum: MISSING, flows: MISSING });
      return Promise.resolve();
    }
    return this.wait(() => {
      this.settled.set(ticker, {});
      for (const series of symbols) {
        const chartSession = `cs_${randomBytes(6).toString('hex')}`;
        this.pending.set(chartSession, { ticker, key: series.key, currency: null, bars: [] });
        this.send('chart_create_session', [chartSession, '']);
        this.send('resolve_symbol', [
          chartSession,
          'sds_sym_1',
          `=${JSON.stringify({ symbol: series.symbol, adjustment: 'splits' })}`,
        ]);
        const count = this.options.barCounts[series.key];
        this.send('create_series', [chartSession, 'sds_1', 's1', 'sds_sym_1', '1D', count, '']);
      }
      this.armTimer(this.options.answerTimeoutMs, () => this.expireFund(ticker));
    });
  }

  /** A socket that served nothing fails as a whole; otherwise this fund alone is silent. */
  private expireFund(ticker: string): void {
    if (!this.hasAnswer) {
      this.failSession('timeout', `no answer within ${this.options.answerTimeoutMs} ms`);
      return;
    }
    this.finishFund(ticker, { kind: 'silent' });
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
        this.failSession('protocol', `an undecodable frame: ${JSON.stringify(payload.slice(0, 80))}`);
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
    const chartSession = params[0];
    if (typeof chartSession !== 'string') return;
    const series = this.pending.get(chartSession);
    if (!series) return;
    switch (message.m) {
      case 'symbol_resolved': {
        const info = params[2];
        if (isRecord(info) && typeof info.currency_code === 'string') {
          series.currency = info.currency_code;
        }
        return;
      }
      case 'timescale_update':
      case 'du': {
        const body = params[1];
        const bars = isRecord(body) && isRecord(body.sds_1) ? body.sds_1.s : null;
        if (Array.isArray(bars)) series.bars.push(...bars);
        return;
      }
      case 'series_completed':
        this.settleSeries(chartSession, { kind: 'ok', currency: series.currency, bars: series.bars });
        return;
      case 'symbol_error':
      case 'series_error':
        this.settleSeries(chartSession, MISSING);
        return;
      default:
    }
  }

  private settleSeries(chartSession: string, answer: FundSeriesAnswer): void {
    const series = this.pending.get(chartSession);
    if (!series) return;
    this.pending.delete(chartSession);
    this.send('chart_delete_session', [chartSession]);
    this.hasAnswer = true;
    if (answer.kind === 'ok') this.hasOkAnswer = true;
    const settled = this.settled.get(series.ticker) ?? {};
    settled[series.key] = answer;
    this.settled.set(series.ticker, settled);
    if (settled.aum && settled.flows) {
      this.finishFund(series.ticker, { kind: 'ok', aum: settled.aum, flows: settled.flows });
    }
  }

  private finishFund(ticker: string, answer: FundSeriesSymbolAnswer): void {
    this.answers.set(ticker, answer);
    // A silent fund's sessions stay open on the socket until it closes; their late frames go.
    for (const [chartSession, series] of this.pending) {
      if (series.ticker === ticker) this.pending.delete(chartSession);
    }
    this.clearTimer();
    this.resolveWait();
  }

  private send(method: string, params: unknown[]): void {
    this.sendFrame(JSON.stringify({ m: method, p: params }));
  }

  private sendFrame(payload: string): void {
    try {
      this.socket?.send(encodeQuoteFrame(payload));
    } catch (error) {
      this.failSession('closed', `a send failed: ${String(error)}`);
    }
  }

  /** `timeout` and `closed` charge the funds asked and not answered, never those not yet asked. */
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

export interface TradingViewFundSeriesClientOptions {
  /** `SCANNER_FINANCIALS_FUND_ENABLED`. */
  enabled: boolean;
  /** Shared with the worker's quote and fund clients; a spacing of its own by default. */
  spacing?: SocketSpacing;
  /** `createNodeQuoteSocket` in production; `null` (no global WebSocket) disables the client. */
  socketFactory: QuoteSocketFactory | null;
  now?: () => number;
  sleep?: SleepUnlessAborted;
  warn?: (message: string) => void;
  error?: (message: string) => void;
  /** Tests shorten the two timers. */
  connectTimeoutMs?: number;
  answerTimeoutMs?: number;
  /** Fixture recordings ask a short window; production asks every session and 300 days. */
  barCounts?: FundSeriesBarCounts;
}

/** One per process, like the quote clients: the gate only protects TradingView if shared. */
export class TradingViewFundSeriesClient implements FinancialsFundSeriesClient {
  readonly enabled: boolean;
  sessionsSent = 0;
  symbolsSent = 0;
  private readonly socketFactory: QuoteSocketFactory | null;
  private readonly connectTimeoutMs: number;
  private readonly answerTimeoutMs: number;
  private readonly barCounts: FundSeriesBarCounts;
  private readonly gate: TradingViewSocketGate;

  constructor(options: TradingViewFundSeriesClientOptions) {
    this.socketFactory = options.socketFactory;
    this.enabled = options.enabled && options.socketFactory !== null;
    const warn = options.warn ?? ((message: string): void => console.warn(message));
    this.connectTimeoutMs = options.connectTimeoutMs ?? QUOTE_CONNECT_TIMEOUT_MS;
    this.answerTimeoutMs = options.answerTimeoutMs ?? FUND_SERIES_ANSWER_TIMEOUT_MS;
    this.barCounts = options.barCounts ?? DEFAULT_BAR_COUNTS;
    this.gate = new TradingViewSocketGate({
      profile: FUND_SERIES_GATE,
      spacing: options.spacing ?? createSocketSpacing(),
      now: options.now ?? Date.now,
      sleep: options.sleep ?? sleepUnlessAborted,
      warn,
      error: options.error ?? ((message): void => console.error(message)),
    });
    if (options.enabled && options.socketFactory === null) {
      warn(`[scanner] This runtime has no global WebSocket; the ${FUND_SERIES_GATE.label} source is off.`);
    }
  }

  isAvailable(nowMs: number): boolean {
    return this.enabled && this.gate.isOpen(nowMs);
  }

  async fetchSeries(
    tickers: readonly string[],
    signal: AbortSignal,
    beat: () => Promise<void>,
  ): Promise<Map<string, FundSeriesSymbolAnswer>> {
    signal.throwIfAborted();
    const socketFactory = this.socketFactory;
    if (!this.enabled || socketFactory === null) {
      throw new Error(`The ${FUND_SERIES_GATE.label} client is disabled.`);
    }
    const unique = [...new Set(tickers)];
    if (unique.length === 0) return new Map();
    await this.gate.open(unique.length, signal, beat);
    this.sessionsSent += 1;
    this.symbolsSent += unique.length;

    const session = new FundSeriesSession({
      socketFactory,
      tickers: unique,
      barCounts: this.barCounts,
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

  /** Refills its budget from the runs' fund series counts (046). */
  restore(
    status: SourceStatusSnapshot | null,
    runs: readonly SourceRunCounts[],
    nowMs: number,
  ): void {
    this.gate.restore(
      status,
      runs.map((run) => ({
        atMs: run.startedAtMs,
        sessions: run.fundSeriesSessions ?? 0,
        symbols: run.fundSeriesSymbols ?? 0,
      })),
      nowMs,
    );
  }
}

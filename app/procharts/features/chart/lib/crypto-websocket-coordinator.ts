import type { Candle } from '../types/market';
import { parseCanonicalCandleFields } from './candle-validation.ts';

export const CRYPTO_WEBSOCKET_VENUES = [
  'binance-spot',
  'binance-futures',
  'binance-coinm',
  'bybit-spot',
  'bybit-futures',
  'bybit-inverse',
] as const;

export type CryptoWebSocketVenue = (typeof CRYPTO_WEBSOCKET_VENUES)[number];
export type CryptoVenueState = 'connecting' | 'open' | 'offline';

export interface CryptoCandleSubscription {
  venue: CryptoWebSocketVenue;
  symbol: string;
  timeframe: string;
}

export interface CryptoCandleEvent extends CryptoCandleSubscription {
  candle: Candle;
  /** The exchange's final-bar marker. Omitted when a payload does not expose one. */
  closed?: boolean;
}

export interface CryptoWebSocketCallbacks {
  onVenueState?: (venue: CryptoWebSocketVenue, state: CryptoVenueState) => void;
  /** Called after the provider acknowledges a subscription or emits its first valid candle. */
  onVenueOpen?: (venue: CryptoWebSocketVenue) => void;
  onCandle: (event: CryptoCandleEvent) => void;
}

export interface CryptoWebSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface CryptoWebSocketTimers {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(callback: () => void, intervalMs: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface CryptoWebSocketCoordinatorOptions extends CryptoWebSocketCallbacks {
  socketFactory?: (url: string) => CryptoWebSocketLike;
  timers?: CryptoWebSocketTimers;
  random?: () => number;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  reconnectJitterRatio?: number;
  bybitHeartbeatMs?: number;
  /** Bounds TCP connect plus every initial or later subscribe acknowledgement. */
  initialAckTimeoutMs?: number;
  /** Maximum provider silence after a venue has been authorized. */
  activityTimeoutMs?: number;
  /** Injectable monotonic-enough wall clock for watchdog tests. */
  now?: () => number;
}

interface NormalizedSubscription extends CryptoCandleSubscription {
  wireKey: string;
}

interface VenueRuntime {
  venue: CryptoWebSocketVenue;
  desired: Map<string, NormalizedSubscription>;
  activeWireKeys: Set<string>;
  socket: CryptoWebSocketLike | null;
  reconnectTimer: unknown;
  heartbeatTimer: unknown;
  initialAckTimer: unknown;
  activityTimer: unknown;
  pendingSubscribeAcks: Map<string, Set<string>>;
  reconnectAttempt: number;
  authorized: boolean;
  lastActivityAt: number | null;
  state: CryptoVenueState;
}

interface VenueConfig {
  url: string;
  protocol: 'binance' | 'bybit';
  symbolPrefix: string;
}

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const DEFAULT_RECONNECT_BASE_DELAY_MS = 1_000;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 30_000;
const DEFAULT_RECONNECT_JITTER_RATIO = 0.2;
export const DEFAULT_BYBIT_HEARTBEAT_MS = 20_000;
export const DEFAULT_INITIAL_ACK_TIMEOUT_MS = 10_000;
export const DEFAULT_ACTIVITY_TIMEOUT_MS = 60_000;
const MAX_INITIAL_ACK_TIMEOUT_MS = 60_000;
const MAX_ACTIVITY_TIMEOUT_MS = 5 * 60_000;

const BYBIT_INTERVAL_BY_TIMEFRAME: Readonly<Record<string, string>> = {
  '1m': '1',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '4h': '240',
  '8h': '480',
  '12h': '720',
  '1d': 'D',
  '1w': 'W',
  '1M': 'M',
};

export const VENUE_CONFIGS: Readonly<Record<CryptoWebSocketVenue, VenueConfig>> = {
  'binance-spot': {
    url: 'wss://stream.binance.com:9443/ws',
    protocol: 'binance',
    symbolPrefix: '',
  },
  'binance-futures': {
    // Binance serves klines and tickers under `/market`. Plain `/ws` still accepts the
    // subscription and then sends nothing.
    url: 'wss://fstream.binance.com/market/ws',
    protocol: 'binance',
    symbolPrefix: 'BINANCE_FUTURES:',
  },
  'binance-coinm': {
    url: 'wss://dstream.binance.com/ws',
    protocol: 'binance',
    symbolPrefix: 'BINANCE_COINM:',
  },
  'bybit-spot': {
    url: 'wss://stream.bybit.com/v5/public/spot',
    protocol: 'bybit',
    symbolPrefix: 'BYBIT:',
  },
  'bybit-futures': {
    url: 'wss://stream.bybit.com/v5/public/linear',
    protocol: 'bybit',
    symbolPrefix: 'BYBIT_FUTURES:',
  },
  'bybit-inverse': {
    url: 'wss://stream.bybit.com/v5/public/inverse',
    protocol: 'bybit',
    symbolPrefix: 'BYBIT_INVERSE:',
  },
};

const KNOWN_SYMBOL_PREFIXES = CRYPTO_WEBSOCKET_VENUES.map(
  (venue) => VENUE_CONFIGS[venue].symbolPrefix,
).filter((prefix) => prefix.length > 0);

const defaultSocketFactory = (url: string): CryptoWebSocketLike =>
  new WebSocket(url) as unknown as CryptoWebSocketLike;

const defaultTimers: CryptoWebSocketTimers = {
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (callback, intervalMs) => globalThis.setInterval(callback, intervalMs),
  clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
};

export const isCryptoVenue = (value: string): value is CryptoWebSocketVenue =>
  (CRYPTO_WEBSOCKET_VENUES as readonly string[]).includes(value);

const stripKnownSymbolPrefix = (symbol: string) => {
  for (const prefix of KNOWN_SYMBOL_PREFIXES) {
    if (symbol.startsWith(prefix)) return symbol.slice(prefix.length);
  }
  return symbol;
};

const normalizeSubscription = (
  subscription: CryptoCandleSubscription,
): NormalizedSubscription | null => {
  if (!isCryptoVenue(subscription.venue)) return null;

  const config = VENUE_CONFIGS[subscription.venue];
  const bareSymbol = stripKnownSymbolPrefix(subscription.symbol.trim().toUpperCase());
  const timeframe = subscription.timeframe.trim();
  if (!bareSymbol || !timeframe) return null;

  const symbol = `${config.symbolPrefix}${bareSymbol}`;
  const wireKey =
    config.protocol === 'binance'
      ? `${bareSymbol.toLowerCase()}@kline_${timeframe}`
      : `kline.${BYBIT_INTERVAL_BY_TIMEFRAME[timeframe] ?? timeframe}.${bareSymbol}`;

  return { venue: subscription.venue, symbol, timeframe, wireKey };
};

const createRuntime = (venue: CryptoWebSocketVenue): VenueRuntime => ({
  venue,
  desired: new Map(),
  activeWireKeys: new Set(),
  socket: null,
  reconnectTimer: null,
  heartbeatTimer: null,
  initialAckTimer: null,
  activityTimer: null,
  pendingSubscribeAcks: new Map(),
  reconnectAttempt: 0,
  authorized: false,
  lastActivityAt: null,
  state: 'offline',
});

const parseJsonRecord = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toFiniteNumber = (value: unknown) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const parseCandle = (
  source: Record<string, unknown>,
  keys: { time: string; open: string; high: string; low: string; close: string; volume: string },
): Candle | null => {
  return parseCanonicalCandleFields({
    time: source[keys.time],
    open: source[keys.open],
    high: source[keys.high],
    low: source[keys.low],
    close: source[keys.close],
    volume: source[keys.volume],
  });
};

const optionalBoolean = (value: unknown) => (typeof value === 'boolean' ? value : undefined);

const requestIdKey = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  return value;
};

export class CryptoWebSocketCoordinator {
  private readonly callbacks: CryptoWebSocketCallbacks;
  private readonly socketFactory: (url: string) => CryptoWebSocketLike;
  private readonly timers: CryptoWebSocketTimers;
  private readonly random: () => number;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly reconnectJitterRatio: number;
  private readonly bybitHeartbeatMs: number;
  private readonly initialAckTimeoutMs: number;
  private readonly activityTimeoutMs: number;
  private readonly now: () => number;
  private readonly runtimes = new Map<CryptoWebSocketVenue, VenueRuntime>();
  private requestId = 0;
  private disposed = false;

  constructor(options: CryptoWebSocketCoordinatorOptions) {
    this.callbacks = options;
    this.socketFactory = options.socketFactory ?? defaultSocketFactory;
    this.timers = options.timers ?? defaultTimers;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? Date.now;
    this.reconnectBaseDelayMs = Math.max(
      0,
      options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS,
    );
    this.reconnectMaxDelayMs = Math.max(
      0,
      options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS,
    );
    this.reconnectJitterRatio = Math.min(
      1,
      Math.max(0, options.reconnectJitterRatio ?? DEFAULT_RECONNECT_JITTER_RATIO),
    );
    this.bybitHeartbeatMs = Math.max(1, options.bybitHeartbeatMs ?? DEFAULT_BYBIT_HEARTBEAT_MS);
    const requestedAckTimeout = options.initialAckTimeoutMs ?? DEFAULT_INITIAL_ACK_TIMEOUT_MS;
    this.initialAckTimeoutMs = Number.isFinite(requestedAckTimeout)
      ? Math.min(MAX_INITIAL_ACK_TIMEOUT_MS, Math.max(1, requestedAckTimeout))
      : DEFAULT_INITIAL_ACK_TIMEOUT_MS;
    const defaultActivityTimeoutMs = Math.min(
      MAX_ACTIVITY_TIMEOUT_MS,
      Math.max(DEFAULT_ACTIVITY_TIMEOUT_MS, this.bybitHeartbeatMs * 3),
    );
    const requestedActivityTimeout = options.activityTimeoutMs ?? defaultActivityTimeoutMs;
    this.activityTimeoutMs = Number.isFinite(requestedActivityTimeout)
      ? Math.min(MAX_ACTIVITY_TIMEOUT_MS, Math.max(1, requestedActivityTimeout))
      : defaultActivityTimeoutMs;

    for (const venue of CRYPTO_WEBSOCKET_VENUES) {
      this.runtimes.set(venue, createRuntime(venue));
    }
  }

  updateSubscriptions(subscriptions: readonly CryptoCandleSubscription[]): void {
    if (this.disposed) return;

    const nextByVenue = new Map<CryptoWebSocketVenue, Map<string, NormalizedSubscription>>();
    for (const venue of CRYPTO_WEBSOCKET_VENUES) nextByVenue.set(venue, new Map());

    for (const subscription of subscriptions) {
      const normalized = normalizeSubscription(subscription);
      if (!normalized) continue;
      nextByVenue.get(normalized.venue)?.set(normalized.wireKey, normalized);
    }

    for (const venue of CRYPTO_WEBSOCKET_VENUES) {
      const runtime = this.runtimes.get(venue)!;
      runtime.desired = nextByVenue.get(venue)!;
      this.reconcileVenue(runtime);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const runtime of this.runtimes.values()) {
      this.clearReconnectTimer(runtime);
      this.clearHeartbeat(runtime);
      this.resetSubscriptionAuthority(runtime);
      runtime.activeWireKeys.clear();
      runtime.desired.clear();
      runtime.reconnectAttempt = 0;
      runtime.state = 'offline';

      const socket = runtime.socket;
      runtime.socket = null;
      if (socket) this.detachAndClose(socket);
    }
  }

  private reconcileVenue(runtime: VenueRuntime): void {
    if (runtime.desired.size === 0) {
      this.stopVenue(runtime);
      return;
    }

    const socket = runtime.socket;
    if (!socket) {
      if (runtime.reconnectTimer === null) this.connectVenue(runtime);
      return;
    }

    if (socket.readyState === SOCKET_OPEN) {
      this.syncSubscriptions(runtime, socket);
      return;
    }

    if (socket.readyState !== SOCKET_CONNECTING && runtime.reconnectTimer === null) {
      this.failSocket(runtime, socket);
    }
  }

  private connectVenue(runtime: VenueRuntime): void {
    if (this.disposed || runtime.desired.size === 0 || runtime.socket) return;

    this.setVenueState(runtime, 'connecting');
    let socket: CryptoWebSocketLike;
    try {
      socket = this.socketFactory(VENUE_CONFIGS[runtime.venue].url);
    } catch {
      this.setVenueState(runtime, 'offline');
      this.scheduleReconnect(runtime);
      return;
    }

    runtime.socket = socket;
    socket.onopen = () => this.handleOpen(runtime, socket);
    socket.onclose = () => this.handleClose(runtime, socket);
    socket.onerror = () => this.failSocket(runtime, socket);
    socket.onmessage = (event) => this.handleMessage(runtime, socket, event.data);
    this.startInitialAckTimer(runtime, socket);
  }

  private handleOpen(runtime: VenueRuntime, socket: CryptoWebSocketLike): void {
    if (this.disposed || runtime.socket !== socket) return;
    if (runtime.desired.size === 0) {
      this.stopVenue(runtime);
      return;
    }

    this.clearInitialAckTimer(runtime);
    runtime.pendingSubscribeAcks.clear();
    runtime.authorized = false;
    runtime.activeWireKeys.clear();
    if (!this.syncSubscriptions(runtime, socket)) return;

    if (VENUE_CONFIGS[runtime.venue].protocol === 'bybit') {
      this.startBybitHeartbeat(runtime, socket);
    }
    this.startInitialAckTimer(runtime, socket);
  }

  private handleClose(runtime: VenueRuntime, socket: CryptoWebSocketLike): void {
    if (runtime.socket !== socket) return;

    runtime.socket = null;
    runtime.activeWireKeys.clear();
    this.clearHeartbeat(runtime);
    this.resetSubscriptionAuthority(runtime);
    this.setVenueState(runtime, 'offline');
    this.scheduleReconnect(runtime);
  }

  private failSocket(runtime: VenueRuntime, socket: CryptoWebSocketLike): void {
    if (runtime.socket !== socket) return;

    runtime.socket = null;
    runtime.activeWireKeys.clear();
    this.clearHeartbeat(runtime);
    this.resetSubscriptionAuthority(runtime);
    this.detachAndClose(socket);
    this.setVenueState(runtime, 'offline');
    this.scheduleReconnect(runtime);
  }

  private stopVenue(runtime: VenueRuntime): void {
    this.clearReconnectTimer(runtime);
    this.clearHeartbeat(runtime);
    this.resetSubscriptionAuthority(runtime);
    runtime.reconnectAttempt = 0;
    runtime.activeWireKeys.clear();

    const socket = runtime.socket;
    runtime.socket = null;
    if (socket) this.detachAndClose(socket);
    this.setVenueState(runtime, 'offline');
  }

  private scheduleReconnect(runtime: VenueRuntime): void {
    if (this.disposed || runtime.desired.size === 0 || runtime.reconnectTimer !== null) {
      return;
    }

    const exponentialDelay = Math.min(
      this.reconnectBaseDelayMs * 2 ** Math.min(runtime.reconnectAttempt, 30),
      this.reconnectMaxDelayMs,
    );
    const jitter = exponentialDelay * this.reconnectJitterRatio;
    const randomValue = Math.min(1, Math.max(0, this.random()));
    const delayMs = Math.round(
      Math.min(
        this.reconnectMaxDelayMs,
        Math.max(0, exponentialDelay - jitter + randomValue * jitter * 2),
      ),
    );
    runtime.reconnectAttempt += 1;
    runtime.reconnectTimer = this.timers.setTimeout(() => {
      runtime.reconnectTimer = null;
      this.connectVenue(runtime);
    }, delayMs);
  }

  private syncSubscriptions(runtime: VenueRuntime, socket: CryptoWebSocketLike): boolean {
    if (runtime.socket !== socket || socket.readyState !== SOCKET_OPEN) return false;

    const toUnsubscribe: string[] = [];
    const toSubscribe: string[] = [];
    for (const wireKey of runtime.activeWireKeys) {
      if (!runtime.desired.has(wireKey)) toUnsubscribe.push(wireKey);
    }
    for (const wireKey of runtime.desired.keys()) {
      if (!runtime.activeWireKeys.has(wireKey)) toSubscribe.push(wireKey);
    }

    try {
      if (toUnsubscribe.length > 0) {
        const request = this.createSubscriptionPayload(runtime.venue, 'unsubscribe', toUnsubscribe);
        socket.send(request.data);
        for (const wireKey of toUnsubscribe) runtime.activeWireKeys.delete(wireKey);
        for (const [requestId, wireKeys] of runtime.pendingSubscribeAcks) {
          for (const wireKey of toUnsubscribe) wireKeys.delete(wireKey);
          if (wireKeys.size === 0) runtime.pendingSubscribeAcks.delete(requestId);
        }
        if (runtime.pendingSubscribeAcks.size === 0) this.clearInitialAckTimer(runtime);
      }
      if (toSubscribe.length > 0) {
        const request = this.createSubscriptionPayload(runtime.venue, 'subscribe', toSubscribe);
        socket.send(request.data);
        for (const wireKey of toSubscribe) runtime.activeWireKeys.add(wireKey);
        runtime.pendingSubscribeAcks.set(request.requestId, new Set(toSubscribe));
        this.startInitialAckTimer(runtime, socket);
      }
      return true;
    } catch {
      this.failSocket(runtime, socket);
      return false;
    }
  }

  private createSubscriptionPayload(
    venue: CryptoWebSocketVenue,
    operation: 'subscribe' | 'unsubscribe',
    wireKeys: string[],
  ): { data: string; requestId: string } {
    this.requestId += 1;
    const requestId = String(this.requestId);
    if (VENUE_CONFIGS[venue].protocol === 'binance') {
      return {
        data: JSON.stringify({
          method: operation === 'subscribe' ? 'SUBSCRIBE' : 'UNSUBSCRIBE',
          params: wireKeys,
          id: this.requestId,
        }),
        requestId,
      };
    }

    return {
      data: JSON.stringify({
        op: operation,
        args: wireKeys,
        req_id: requestId,
      }),
      requestId,
    };
  }

  private startInitialAckTimer(runtime: VenueRuntime, socket: CryptoWebSocketLike): void {
    if (
      runtime.initialAckTimer !== null ||
      (runtime.authorized && runtime.pendingSubscribeAcks.size === 0)
    ) {
      return;
    }
    runtime.initialAckTimer = this.timers.setTimeout(() => {
      runtime.initialAckTimer = null;
      if (
        this.disposed ||
        runtime.socket !== socket ||
        (runtime.authorized && runtime.pendingSubscribeAcks.size === 0)
      ) {
        return;
      }
      this.failSocket(runtime, socket);
    }, this.initialAckTimeoutMs);
  }

  private confirmSubscriptionAuthority(runtime: VenueRuntime, socket: CryptoWebSocketLike): void {
    if (runtime.socket !== socket || runtime.authorized) return;
    runtime.authorized = true;
    runtime.reconnectAttempt = 0;
    if (runtime.pendingSubscribeAcks.size === 0) this.clearInitialAckTimer(runtime);
    this.markActivity(runtime, socket);
    this.setVenueState(runtime, 'open');
    this.callbacks.onVenueOpen?.(runtime.venue);
  }

  private acknowledgeSubscribe(
    runtime: VenueRuntime,
    socket: CryptoWebSocketLike,
    requestId: string,
  ): boolean {
    const wireKeys = runtime.pendingSubscribeAcks.get(requestId);
    if (!wireKeys) return false;
    runtime.pendingSubscribeAcks.delete(requestId);
    if (runtime.pendingSubscribeAcks.size === 0) this.clearInitialAckTimer(runtime);
    const acknowledgesCurrentSubscription = [...wireKeys].some(
      (wireKey) => runtime.desired.has(wireKey) && runtime.activeWireKeys.has(wireKey),
    );
    if (acknowledgesCurrentSubscription) {
      this.confirmSubscriptionAuthority(runtime, socket);
    }
    return true;
  }

  private acknowledgeWireActivity(runtime: VenueRuntime, wireKey: string): void {
    for (const [requestId, wireKeys] of runtime.pendingSubscribeAcks) {
      wireKeys.delete(wireKey);
      if (wireKeys.size === 0) runtime.pendingSubscribeAcks.delete(requestId);
    }
    if (runtime.pendingSubscribeAcks.size === 0) this.clearInitialAckTimer(runtime);
  }

  private handleProviderControlMessage(
    runtime: VenueRuntime,
    socket: CryptoWebSocketLike,
    payload: Record<string, unknown>,
  ): boolean {
    if (VENUE_CONFIGS[runtime.venue].protocol === 'binance') {
      const requestId = requestIdKey(payload.id);
      const hasProviderError =
        Object.prototype.hasOwnProperty.call(payload, 'code') || typeof payload.msg === 'string';
      if (hasProviderError) {
        this.failSocket(runtime, socket);
        return true;
      }
      if (!requestId || !runtime.pendingSubscribeAcks.has(requestId)) return false;
      if (payload.result === null) {
        return this.acknowledgeSubscribe(runtime, socket, requestId);
      }
      if (payload.result !== undefined) {
        this.failSocket(runtime, socket);
        return true;
      }
      return false;
    }

    const retCode = payload.retCode === undefined ? null : toFiniteNumber(payload.retCode);
    if (payload.success === false || (retCode !== null && retCode !== 0)) {
      this.failSocket(runtime, socket);
      return true;
    }

    const requestId = requestIdKey(payload.req_id);
    const subscribeOperation =
      payload.op === 'subscribe' ||
      payload.ret_msg === 'subscribe' ||
      payload.retMsg === 'subscribe';
    const positive = payload.success === true || retCode === 0;
    if (
      positive &&
      subscribeOperation &&
      requestId &&
      runtime.pendingSubscribeAcks.has(requestId)
    ) {
      return this.acknowledgeSubscribe(runtime, socket, requestId);
    }
    return false;
  }

  private startBybitHeartbeat(runtime: VenueRuntime, socket: CryptoWebSocketLike): void {
    this.clearHeartbeat(runtime);
    runtime.heartbeatTimer = this.timers.setInterval(() => {
      if (this.disposed || runtime.socket !== socket || socket.readyState !== SOCKET_OPEN) return;
      try {
        socket.send(JSON.stringify({ op: 'ping' }));
      } catch {
        this.failSocket(runtime, socket);
      }
    }, this.bybitHeartbeatMs);
  }

  private handleMessage(runtime: VenueRuntime, socket: CryptoWebSocketLike, raw: unknown): void {
    if (this.disposed || runtime.socket !== socket) return;
    const payload = parseJsonRecord(raw);
    if (!payload) return;
    if (runtime.authorized) this.markActivity(runtime, socket);
    if (this.handleProviderControlMessage(runtime, socket, payload)) return;

    if (VENUE_CONFIGS[runtime.venue].protocol === 'binance') {
      this.handleBinanceMessage(runtime, socket, payload);
    } else {
      this.handleBybitMessage(runtime, socket, payload);
    }
  }

  private handleBinanceMessage(
    runtime: VenueRuntime,
    socket: CryptoWebSocketLike,
    payload: Record<string, unknown>,
  ): void {
    const kline = isRecord(payload.k) ? payload.k : null;
    const eventSymbol = typeof payload.s === 'string' ? payload.s.toLowerCase() : '';
    const eventTimeframe = kline && typeof kline.i === 'string' ? kline.i : '';
    if (!kline || !eventSymbol || !eventTimeframe) return;

    const subscription = runtime.desired.get(`${eventSymbol}@kline_${eventTimeframe}`);
    if (!subscription) return;
    const candle = parseCandle(kline, {
      time: 't',
      open: 'o',
      high: 'h',
      low: 'l',
      close: 'c',
      volume: 'v',
    });
    if (!candle) return;

    const takerBuyVolume = toFiniteNumber(kline.V);
    if (takerBuyVolume !== null && takerBuyVolume >= 0) {
      candle.takerBuyVolume = takerBuyVolume;
    }

    this.acknowledgeWireActivity(runtime, subscription.wireKey);
    this.confirmSubscriptionAuthority(runtime, socket);
    this.callbacks.onCandle({
      venue: runtime.venue,
      symbol: subscription.symbol,
      timeframe: subscription.timeframe,
      candle,
      closed: optionalBoolean(kline.x),
    });
  }

  private handleBybitMessage(
    runtime: VenueRuntime,
    socket: CryptoWebSocketLike,
    payload: Record<string, unknown>,
  ): void {
    const topic = typeof payload.topic === 'string' ? payload.topic : '';
    const subscription = runtime.desired.get(topic);
    if (!subscription || !Array.isArray(payload.data)) return;

    for (const item of payload.data) {
      if (!isRecord(item)) continue;
      const candle = parseCandle(item, {
        time: 'start',
        open: 'open',
        high: 'high',
        low: 'low',
        close: 'close',
        volume: 'volume',
      });
      if (!candle) continue;

      this.acknowledgeWireActivity(runtime, subscription.wireKey);
      this.confirmSubscriptionAuthority(runtime, socket);
      this.callbacks.onCandle({
        venue: runtime.venue,
        symbol: subscription.symbol,
        timeframe: subscription.timeframe,
        candle,
        closed: optionalBoolean(item.confirm),
      });
    }
  }

  private setVenueState(runtime: VenueRuntime, state: CryptoVenueState): void {
    if (runtime.state === state) return;
    runtime.state = state;
    this.callbacks.onVenueState?.(runtime.venue, state);
  }

  private clearReconnectTimer(runtime: VenueRuntime): void {
    if (runtime.reconnectTimer === null) return;
    this.timers.clearTimeout(runtime.reconnectTimer);
    runtime.reconnectTimer = null;
  }

  private clearHeartbeat(runtime: VenueRuntime): void {
    if (runtime.heartbeatTimer === null) return;
    this.timers.clearInterval(runtime.heartbeatTimer);
    runtime.heartbeatTimer = null;
  }

  private clearInitialAckTimer(runtime: VenueRuntime): void {
    if (runtime.initialAckTimer === null) return;
    this.timers.clearTimeout(runtime.initialAckTimer);
    runtime.initialAckTimer = null;
  }

  private markActivity(runtime: VenueRuntime, socket: CryptoWebSocketLike): void {
    if (runtime.socket !== socket || !runtime.authorized) return;
    runtime.lastActivityAt = this.now();
    if (runtime.activityTimer === null) {
      this.startActivityTimer(runtime, socket, this.activityTimeoutMs);
    }
  }

  private startActivityTimer(
    runtime: VenueRuntime,
    socket: CryptoWebSocketLike,
    delayMs: number,
  ): void {
    runtime.activityTimer = this.timers.setTimeout(
      () => {
        runtime.activityTimer = null;
        if (this.disposed || runtime.socket !== socket || !runtime.authorized) return;

        const lastActivityAt = runtime.lastActivityAt;
        if (lastActivityAt === null) {
          this.failSocket(runtime, socket);
          return;
        }

        const remainingMs = this.activityTimeoutMs - Math.max(0, this.now() - lastActivityAt);
        if (remainingMs <= 0) {
          this.failSocket(runtime, socket);
          return;
        }
        this.startActivityTimer(runtime, socket, remainingMs);
      },
      Math.max(1, delayMs),
    );
  }

  private clearActivityTimer(runtime: VenueRuntime): void {
    if (runtime.activityTimer !== null) {
      this.timers.clearTimeout(runtime.activityTimer);
      runtime.activityTimer = null;
    }
    runtime.lastActivityAt = null;
  }

  private resetSubscriptionAuthority(runtime: VenueRuntime): void {
    this.clearInitialAckTimer(runtime);
    this.clearActivityTimer(runtime);
    runtime.pendingSubscribeAcks.clear();
    runtime.authorized = false;
  }

  private detachAndClose(socket: CryptoWebSocketLike): void {
    socket.onopen = null;
    socket.onclose = null;
    socket.onerror = null;
    socket.onmessage = null;
    try {
      socket.close();
    } catch {
      // The transport is already unusable; reconnect/teardown can continue safely.
    }
  }
}

export const createCryptoWebSocketCoordinator = (options: CryptoWebSocketCoordinatorOptions) =>
  new CryptoWebSocketCoordinator(options);

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createCryptoWebSocketCoordinator,
  type CryptoCandleEvent,
  type CryptoVenueState,
  type CryptoWebSocketLike,
  type CryptoWebSocketTimers,
  type CryptoWebSocketVenue,
} from '../features/chart/lib/crypto-websocket-coordinator.ts';

class FakeSocket implements CryptoWebSocketLike {
  readonly url: string;
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly sent: string[] = [];
  closeCalls = 0;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('socket is not open');
    this.sent.push(data);
  }

  close(): void {
    this.closeCalls += 1;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  remoteClose(): void {
    this.readyState = 3;
    this.onclose?.({});
  }

  error(): void {
    this.onerror?.({});
  }

  message(payload: unknown): void {
    this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
  }
}

class SocketHarness {
  readonly sockets: FakeSocket[] = [];

  readonly create = (url: string): CryptoWebSocketLike => {
    const socket = new FakeSocket(url);
    this.sockets.push(socket);
    return socket;
  };
}

interface FakeTimerTask {
  id: number;
  callback: () => void;
  delayMs: number;
}

class FakeTimers implements CryptoWebSocketTimers {
  private nextId = 1;
  private readonly timeouts = new Map<number, FakeTimerTask>();
  private readonly intervals = new Map<number, FakeTimerTask>();
  readonly timeoutDelayHistory: number[] = [];
  readonly intervalDelayHistory: number[] = [];

  setTimeout(callback: () => void, delayMs: number): unknown {
    const id = this.nextId++;
    this.timeouts.set(id, { id, callback, delayMs });
    this.timeoutDelayHistory.push(delayMs);
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timeouts.delete(Number(handle));
  }

  setInterval(callback: () => void, delayMs: number): unknown {
    const id = this.nextId++;
    this.intervals.set(id, { id, callback, delayMs });
    this.intervalDelayHistory.push(delayMs);
    return id;
  }

  clearInterval(handle: unknown): void {
    this.intervals.delete(Number(handle));
  }

  runNextTimeout(): void {
    const task = this.timeouts.values().next().value as FakeTimerTask | undefined;
    assert.ok(task, 'expected a pending reconnect timer');
    this.timeouts.delete(task.id);
    task.callback();
  }

  runTimeoutWithDelay(delayMs: number): void {
    const task = [...this.timeouts.values()].find((candidate) => candidate.delayMs === delayMs);
    assert.ok(task, `expected a pending ${delayMs}ms timer`);
    this.timeouts.delete(task.id);
    task.callback();
  }

  runIntervals(): void {
    for (const task of [...this.intervals.values()]) task.callback();
  }

  get pendingTimeouts(): number {
    return this.timeouts.size;
  }

  get pendingIntervals(): number {
    return this.intervals.size;
  }
}

const payloadAt = (socket: FakeSocket, index: number) =>
  JSON.parse(socket.sent[index]!) as Record<string, unknown>;

const binanceKline = (symbol: string, timeframe = '1m') => ({
  e: 'kline',
  s: symbol,
  k: {
    t: 1_777_000_000_000,
    i: timeframe,
    o: '100',
    h: '110',
    l: '90',
    c: '105',
    v: '42',
    V: '17',
    x: true,
  },
});

const bybitKline = (topic: string, confirm = false) => ({
  topic,
  type: 'snapshot',
  data: [
    {
      start: 1_777_000_000_000,
      interval: '60',
      open: '100',
      high: '110',
      low: '90',
      close: '105',
      volume: '42',
      confirm,
    },
  ],
});

test('opens only subscribed venues and diffs Binance streams on the healthy socket', () => {
  const harness = new SocketHarness();
  const timers = new FakeTimers();
  const states: Array<[CryptoWebSocketVenue, CryptoVenueState]> = [];
  const opens: CryptoWebSocketVenue[] = [];
  const coordinator = createCryptoWebSocketCoordinator({
    socketFactory: harness.create,
    timers,
    onVenueState: (venue, state) => states.push([venue, state]),
    onVenueOpen: (venue) => opens.push(venue),
    onCandle: () => {},
  });

  coordinator.updateSubscriptions([
    { venue: 'binance-spot', symbol: 'btcusdt', timeframe: '1m' },
    { venue: 'binance-spot', symbol: 'BTCUSDT', timeframe: '1m' },
    { venue: 'binance-spot', symbol: 'ethusdt', timeframe: '5m' },
  ]);

  assert.equal(harness.sockets.length, 1);
  assert.equal(harness.sockets[0]!.url, 'wss://stream.binance.com:9443/ws');
  assert.deepEqual(states, [['binance-spot', 'connecting']]);

  const socket = harness.sockets[0]!;
  socket.open();
  assert.deepEqual(payloadAt(socket, 0), {
    method: 'SUBSCRIBE',
    params: ['btcusdt@kline_1m', 'ethusdt@kline_5m'],
    id: 1,
  });
  assert.deepEqual(opens, []);
  assert.deepEqual(states, [['binance-spot', 'connecting']]);
  assert.equal(timers.pendingTimeouts, 1);

  const unsafeCandle = binanceKline('BTCUSDT');
  socket.message({
    ...unsafeCandle,
    k: { ...unsafeCandle.k, t: Number.MAX_SAFE_INTEGER + 1 },
  });
  assert.deepEqual(opens, [], 'an unsafe timestamp cannot authorize the socket');

  socket.message({ result: null, id: 1 });
  assert.deepEqual(opens, ['binance-spot']);
  assert.deepEqual(states, [
    ['binance-spot', 'connecting'],
    ['binance-spot', 'open'],
  ]);
  assert.equal(timers.pendingTimeouts, 1, 'an authorized venue keeps one activity watchdog');

  coordinator.updateSubscriptions([
    { venue: 'binance-spot', symbol: 'BTCUSDT', timeframe: '1m' },
    { venue: 'binance-spot', symbol: 'solusdt', timeframe: '15m' },
  ]);

  assert.equal(harness.sockets.length, 1, 'a healthy venue socket is reused');
  assert.deepEqual(payloadAt(socket, 1), {
    method: 'UNSUBSCRIBE',
    params: ['ethusdt@kline_5m'],
    id: 2,
  });
  assert.deepEqual(payloadAt(socket, 2), {
    method: 'SUBSCRIBE',
    params: ['solusdt@kline_15m'],
    id: 3,
  });

  coordinator.updateSubscriptions([]);
  assert.equal(socket.closeCalls, 1);
  assert.deepEqual(states.at(-1), ['binance-spot', 'offline']);
});

test('normalizes and emits valid Binance candles for spot, USD-M, and COIN-M venues', () => {
  const harness = new SocketHarness();
  const timers = new FakeTimers();
  const events: CryptoCandleEvent[] = [];
  const opens: CryptoWebSocketVenue[] = [];
  const coordinator = createCryptoWebSocketCoordinator({
    socketFactory: harness.create,
    timers,
    onVenueOpen: (venue) => opens.push(venue),
    onCandle: (event) => events.push(event),
  });

  coordinator.updateSubscriptions([
    { venue: 'binance-spot', symbol: 'BINANCE_FUTURES:btcusdt', timeframe: '1m' },
    { venue: 'binance-futures', symbol: 'ethusdt', timeframe: '1m' },
    { venue: 'binance-coinm', symbol: 'BINANCE_COINM:btcusd_perp', timeframe: '1m' },
  ]);
  assert.equal(harness.sockets.length, 3);
  for (const socket of harness.sockets) socket.open();
  assert.deepEqual(opens, []);
  assert.equal(timers.pendingTimeouts, 3);

  harness.sockets[0]!.message(binanceKline('BTCUSDT'));
  harness.sockets[1]!.message(binanceKline('ETHUSDT'));
  harness.sockets[2]!.message(binanceKline('BTCUSD_PERP'));
  assert.deepEqual(opens, ['binance-spot', 'binance-futures', 'binance-coinm']);
  assert.equal(timers.pendingTimeouts, 3, 'each authorized venue keeps one activity watchdog');

  assert.deepEqual(
    events.map(({ venue, symbol, timeframe, closed }) => ({ venue, symbol, timeframe, closed })),
    [
      { venue: 'binance-spot', symbol: 'BTCUSDT', timeframe: '1m', closed: true },
      {
        venue: 'binance-futures',
        symbol: 'BINANCE_FUTURES:ETHUSDT',
        timeframe: '1m',
        closed: true,
      },
      {
        venue: 'binance-coinm',
        symbol: 'BINANCE_COINM:BTCUSD_PERP',
        timeframe: '1m',
        closed: true,
      },
    ],
  );
  assert.deepEqual(events[0]!.candle, {
    time: 1_777_000_000_000,
    open: 100,
    high: 110,
    low: 90,
    close: 105,
    volume: 42,
    takerBuyVolume: 17,
  });

  harness.sockets[0]!.message(binanceKline('UNSUBSCRIBED'));
  harness.sockets[0]!.message({
    ...binanceKline('BTCUSDT'),
    k: { ...binanceKline('BTCUSDT').k, h: 'NaN' },
  });
  harness.sockets[0]!.message({
    ...binanceKline('BTCUSDT'),
    k: { ...binanceKline('BTCUSDT').k, t: Number.MAX_SAFE_INTEGER + 1 },
  });
  harness.sockets[0]!.message('not-json');
  assert.equal(events.length, 3, 'unsubscribed and malformed candles are ignored');
});

test('uses Bybit topics, emits each prefixed venue, and maintains a heartbeat', () => {
  const harness = new SocketHarness();
  const timers = new FakeTimers();
  const events: CryptoCandleEvent[] = [];
  const opens: CryptoWebSocketVenue[] = [];
  const coordinator = createCryptoWebSocketCoordinator({
    socketFactory: harness.create,
    timers,
    bybitHeartbeatMs: 12_345,
    onVenueOpen: (venue) => opens.push(venue),
    onCandle: (event) => events.push(event),
  });

  coordinator.updateSubscriptions([
    { venue: 'bybit-spot', symbol: 'btcusdt', timeframe: '1h' },
    { venue: 'bybit-futures', symbol: 'ethusdt', timeframe: '1h' },
    { venue: 'bybit-inverse', symbol: 'btcusd', timeframe: '1h' },
  ]);
  assert.deepEqual(
    harness.sockets.map((socket) => socket.url),
    [
      'wss://stream.bybit.com/v5/public/spot',
      'wss://stream.bybit.com/v5/public/linear',
      'wss://stream.bybit.com/v5/public/inverse',
    ],
  );
  for (const socket of harness.sockets) socket.open();

  assert.deepEqual(payloadAt(harness.sockets[0]!, 0).args, ['kline.60.BTCUSDT']);
  assert.deepEqual(payloadAt(harness.sockets[1]!, 0).args, ['kline.60.ETHUSDT']);
  assert.deepEqual(payloadAt(harness.sockets[2]!, 0).args, ['kline.60.BTCUSD']);
  assert.deepEqual(timers.intervalDelayHistory, [12_345, 12_345, 12_345]);
  assert.equal(timers.pendingTimeouts, 3);

  for (const socket of harness.sockets) {
    const subscribePayload = payloadAt(socket, 0);
    socket.message({
      success: true,
      retCode: 0,
      op: 'subscribe',
      req_id: subscribePayload.req_id,
    });
  }
  assert.deepEqual(opens, ['bybit-spot', 'bybit-futures', 'bybit-inverse']);
  assert.equal(timers.pendingTimeouts, 3, 'each authorized venue keeps one activity watchdog');

  harness.sockets[0]!.message(bybitKline('kline.60.BTCUSDT'));
  harness.sockets[1]!.message(bybitKline('kline.60.ETHUSDT', true));
  harness.sockets[2]!.message(bybitKline('kline.60.BTCUSD'));
  assert.deepEqual(
    events.map(({ venue, symbol, timeframe, closed }) => ({ venue, symbol, timeframe, closed })),
    [
      { venue: 'bybit-spot', symbol: 'BYBIT:BTCUSDT', timeframe: '1h', closed: false },
      {
        venue: 'bybit-futures',
        symbol: 'BYBIT_FUTURES:ETHUSDT',
        timeframe: '1h',
        closed: true,
      },
      {
        venue: 'bybit-inverse',
        symbol: 'BYBIT_INVERSE:BTCUSD',
        timeframe: '1h',
        closed: false,
      },
    ],
  );

  timers.runIntervals();
  for (const socket of harness.sockets) {
    assert.deepEqual(payloadAt(socket, 1), { op: 'ping' });
  }
});

test('provider subscription rejections fail initial and later healthy sockets', () => {
  const bybitHarness = new SocketHarness();
  const bybitTimers = new FakeTimers();
  const bybitStates: Array<[CryptoWebSocketVenue, CryptoVenueState]> = [];
  const bybitCoordinator = createCryptoWebSocketCoordinator({
    socketFactory: bybitHarness.create,
    timers: bybitTimers,
    reconnectBaseDelayMs: 25,
    reconnectJitterRatio: 0,
    initialAckTimeoutMs: 40,
    onVenueState: (venue, state) => bybitStates.push([venue, state]),
    onCandle: () => {},
  });
  bybitCoordinator.updateSubscriptions([
    { venue: 'bybit-spot', symbol: 'BTCUSDT', timeframe: '1m' },
    { venue: 'bybit-futures', symbol: 'ETHUSDT', timeframe: '1m' },
  ]);
  for (const socket of bybitHarness.sockets) socket.open();

  bybitHarness.sockets[0]!.message({
    success: false,
    retCode: 0,
    op: 'subscribe',
    req_id: '1',
  });
  bybitHarness.sockets[1]!.message({
    success: true,
    retCode: 10_001,
    op: 'subscribe',
    req_id: '2',
  });
  assert.deepEqual(
    bybitHarness.sockets.map((socket) => socket.closeCalls),
    [1, 1],
  );
  assert.equal(bybitTimers.pendingIntervals, 0);
  assert.equal(bybitTimers.pendingTimeouts, 2, 'only the two reconnect timers remain');
  assert.ok(bybitStates.some(([venue, state]) => venue === 'bybit-spot' && state === 'offline'));
  assert.ok(bybitStates.some(([venue, state]) => venue === 'bybit-futures' && state === 'offline'));

  const binanceHarness = new SocketHarness();
  const binanceTimers = new FakeTimers();
  const binanceStates: CryptoVenueState[] = [];
  const binanceCoordinator = createCryptoWebSocketCoordinator({
    socketFactory: binanceHarness.create,
    timers: binanceTimers,
    reconnectBaseDelayMs: 25,
    reconnectJitterRatio: 0,
    onVenueState: (_venue, state) => binanceStates.push(state),
    onCandle: () => {},
  });
  binanceCoordinator.updateSubscriptions([
    { venue: 'binance-spot', symbol: 'BTCUSDT', timeframe: '1m' },
  ]);
  const binanceSocket = binanceHarness.sockets[0]!;
  binanceSocket.open();
  binanceSocket.message({ result: null, id: 1 });
  assert.equal(binanceStates.at(-1), 'open');

  binanceCoordinator.updateSubscriptions([
    { venue: 'binance-spot', symbol: 'BTCUSDT', timeframe: '1m' },
    { venue: 'binance-spot', symbol: 'ETHUSDT', timeframe: '1m' },
  ]);
  assert.deepEqual(payloadAt(binanceSocket, 1).params, ['ethusdt@kline_1m']);
  binanceSocket.message({ code: 2, msg: 'Invalid subscribe request.', id: 2 });
  assert.equal(binanceSocket.closeCalls, 1);
  assert.equal(binanceStates.at(-1), 'offline');
  assert.equal(binanceTimers.pendingTimeouts, 1);
});

test('later subscriptions require their own bounded positive acknowledgement', () => {
  const harness = new SocketHarness();
  const timers = new FakeTimers();
  const states: CryptoVenueState[] = [];
  const coordinator = createCryptoWebSocketCoordinator({
    socketFactory: harness.create,
    timers,
    initialAckTimeoutMs: 30,
    activityTimeoutMs: 1_000,
    reconnectBaseDelayMs: 10,
    reconnectJitterRatio: 0,
    onVenueState: (_venue, state) => states.push(state),
    onCandle: () => {},
  });
  coordinator.updateSubscriptions([{ venue: 'binance-spot', symbol: 'BTCUSDT', timeframe: '1m' }]);
  const socket = harness.sockets[0]!;
  socket.open();
  socket.message({ result: null, id: 1 });
  assert.equal(states.at(-1), 'open');
  assert.equal(timers.pendingTimeouts, 1, 'only the activity watchdog remains');

  coordinator.updateSubscriptions([
    { venue: 'binance-spot', symbol: 'BTCUSDT', timeframe: '1m' },
    { venue: 'binance-spot', symbol: 'ETHUSDT', timeframe: '1m' },
  ]);
  assert.equal(timers.pendingTimeouts, 2, 'the added stream gets an ACK deadline');
  socket.message({ result: null, id: 2 });
  assert.equal(timers.pendingTimeouts, 1, 'a positive ACK clears only its deadline');

  coordinator.updateSubscriptions([
    { venue: 'binance-spot', symbol: 'BTCUSDT', timeframe: '1m' },
    { venue: 'binance-spot', symbol: 'ETHUSDT', timeframe: '1m' },
    { venue: 'binance-spot', symbol: 'SOLUSDT', timeframe: '1m' },
  ]);
  socket.message(binanceKline('BTCUSDT'));
  timers.runTimeoutWithDelay(30);
  assert.equal(socket.closeCalls, 1, 'unrelated stream activity cannot hide the missing ACK');
  assert.equal(states.at(-1), 'offline');
  assert.equal(timers.pendingTimeouts, 1, 'only the reconnect timer remains');

  coordinator.dispose();
});

test('initial ACK timeout reconnects, and bare TCP open does not reset backoff', () => {
  const harness = new SocketHarness();
  const timers = new FakeTimers();
  const opens: CryptoWebSocketVenue[] = [];
  const coordinator = createCryptoWebSocketCoordinator({
    socketFactory: harness.create,
    timers,
    reconnectBaseDelayMs: 100,
    reconnectMaxDelayMs: 400,
    reconnectJitterRatio: 0,
    initialAckTimeoutMs: 50,
    onVenueOpen: (venue) => opens.push(venue),
    onCandle: () => {},
  });
  coordinator.updateSubscriptions([{ venue: 'binance-spot', symbol: 'BTCUSDT', timeframe: '1m' }]);

  harness.sockets[0]!.open();
  assert.deepEqual(opens, []);
  assert.deepEqual(timers.timeoutDelayHistory, [50, 50]);
  timers.runNextTimeout();
  assert.equal(harness.sockets[0]!.closeCalls, 1);
  assert.deepEqual(timers.timeoutDelayHistory, [50, 50, 100]);

  timers.runNextTimeout();
  const secondSocket = harness.sockets[1]!;
  secondSocket.open();
  secondSocket.error();
  assert.deepEqual(
    timers.timeoutDelayHistory,
    [50, 50, 100, 50, 50, 200],
    'a bare open cannot reset the authorization deadline or reconnect attempt',
  );

  coordinator.updateSubscriptions([]);
  assert.equal(timers.pendingTimeouts, 0, 'stopping the venue clears ACK/reconnect timers');
});

test('initial authority timeout reconnects a socket stuck in CONNECTING', () => {
  const harness = new SocketHarness();
  const timers = new FakeTimers();
  const states: CryptoVenueState[] = [];
  const coordinator = createCryptoWebSocketCoordinator({
    socketFactory: harness.create,
    timers,
    reconnectBaseDelayMs: 10,
    reconnectJitterRatio: 0,
    initialAckTimeoutMs: 25,
    onVenueState: (_venue, state) => states.push(state),
    onCandle: () => {},
  });

  coordinator.updateSubscriptions([{ venue: 'binance-spot', symbol: 'BTCUSDT', timeframe: '1m' }]);
  const socket = harness.sockets[0]!;
  assert.equal(socket.readyState, 0);
  assert.deepEqual(timers.timeoutDelayHistory, [25]);

  timers.runNextTimeout();
  assert.equal(socket.closeCalls, 1);
  assert.equal(states.at(-1), 'offline');
  assert.deepEqual(timers.timeoutDelayHistory, [25, 10]);

  coordinator.dispose();
  assert.equal(timers.pendingTimeouts, 0);
});

test('authorized sockets reconnect after bounded provider inactivity', () => {
  const harness = new SocketHarness();
  const timers = new FakeTimers();
  const states: CryptoVenueState[] = [];
  let now = 1_000;
  const coordinator = createCryptoWebSocketCoordinator({
    socketFactory: harness.create,
    timers,
    now: () => now,
    bybitHeartbeatMs: 30,
    initialAckTimeoutMs: 40,
    activityTimeoutMs: 90,
    reconnectBaseDelayMs: 20,
    reconnectJitterRatio: 0,
    onVenueState: (_venue, state) => states.push(state),
    onCandle: () => {},
  });

  coordinator.updateSubscriptions([{ venue: 'bybit-spot', symbol: 'BTCUSDT', timeframe: '1m' }]);
  const socket = harness.sockets[0]!;
  socket.open();
  socket.message({
    success: true,
    retCode: 0,
    op: 'subscribe',
    req_id: payloadAt(socket, 0).req_id,
  });
  assert.equal(states.at(-1), 'open');
  assert.deepEqual(timers.timeoutDelayHistory, [40, 40, 90]);

  now = 1_050;
  timers.runIntervals();
  assert.deepEqual(payloadAt(socket, 1), { op: 'ping' });
  socket.message({ success: true, ret_msg: 'pong', op: 'ping' });

  now = 1_090;
  timers.runNextTimeout();
  assert.equal(socket.closeCalls, 0, 'recent pong traffic extends the activity deadline');
  assert.deepEqual(timers.timeoutDelayHistory, [40, 40, 90, 50]);

  now = 1_140;
  timers.runNextTimeout();
  assert.equal(socket.closeCalls, 1);
  assert.equal(states.at(-1), 'offline');
  assert.equal(timers.pendingIntervals, 0);
  assert.deepEqual(timers.timeoutDelayHistory, [40, 40, 90, 50, 20]);

  coordinator.dispose();
});

test('reconnects errors with capped exponential delay and deterministic jitter', () => {
  const harness = new SocketHarness();
  const timers = new FakeTimers();
  const states: CryptoVenueState[] = [];
  const randomValues = [0, 0, 1, 1];
  const coordinator = createCryptoWebSocketCoordinator({
    socketFactory: harness.create,
    timers,
    random: () => randomValues.shift() ?? 0.5,
    reconnectBaseDelayMs: 100,
    reconnectMaxDelayMs: 250,
    reconnectJitterRatio: 0.25,
    onVenueState: (_venue, state) => states.push(state),
    onCandle: () => {},
  });

  coordinator.updateSubscriptions([
    { venue: 'binance-futures', symbol: 'BTCUSDT', timeframe: '1m' },
  ]);
  harness.sockets[0]!.error();
  timers.runNextTimeout();
  harness.sockets[1]!.error();
  timers.runNextTimeout();
  harness.sockets[2]!.error();
  timers.runNextTimeout();
  harness.sockets[3]!.error();

  assert.deepEqual(
    timers.timeoutDelayHistory.filter((delayMs) => delayMs <= 250),
    [75, 150, 250, 250],
  );
  assert.equal(harness.sockets.length, 4);
  assert.equal(harness.sockets[0]!.closeCalls, 1);
  assert.deepEqual(states.slice(0, 4), ['connecting', 'offline', 'connecting', 'offline']);
});

test('unexpected close clears Bybit heartbeat, and dispose cancels every resource', () => {
  const harness = new SocketHarness();
  const timers = new FakeTimers();
  const coordinator = createCryptoWebSocketCoordinator({
    socketFactory: harness.create,
    timers,
    reconnectBaseDelayMs: 10,
    reconnectJitterRatio: 0,
    onCandle: () => {},
  });

  coordinator.updateSubscriptions([
    { venue: 'bybit-spot', symbol: 'BTCUSDT', timeframe: '1m' },
    { venue: 'binance-spot', symbol: 'ETHUSDT', timeframe: '1m' },
  ]);
  const binanceSocket = harness.sockets[0]!;
  const bybitSocket = harness.sockets[1]!;
  binanceSocket.open();
  bybitSocket.open();
  assert.equal(timers.pendingIntervals, 1);
  assert.equal(timers.pendingTimeouts, 2, 'each open venue has an initial ACK deadline');

  bybitSocket.remoteClose();
  assert.equal(timers.pendingIntervals, 0);
  assert.equal(
    timers.pendingTimeouts,
    2,
    'the Bybit ACK deadline is replaced by its reconnect timer',
  );

  binanceSocket.error();
  assert.equal(timers.pendingTimeouts, 2);
  coordinator.dispose();

  assert.equal(timers.pendingTimeouts, 0);
  assert.equal(timers.pendingIntervals, 0);
  assert.equal(binanceSocket.closeCalls, 1);
  const socketCount = harness.sockets.length;
  coordinator.updateSubscriptions([{ venue: 'bybit-inverse', symbol: 'BTCUSD', timeframe: '1m' }]);
  assert.equal(harness.sockets.length, socketCount, 'a disposed coordinator remains inert');
});

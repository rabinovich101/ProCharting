import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { startCryptoTickerStream } from '../features/chart/lib/crypto-ticker-stream.ts';
import {
  DEFAULT_ACTIVITY_TIMEOUT_MS,
  DEFAULT_BYBIT_HEARTBEAT_MS,
  VENUE_CONFIGS,
  type CryptoWebSocketLike,
  type CryptoWebSocketVenue,
} from '../features/chart/lib/crypto-websocket-coordinator.ts';
import type { WatchlistQuote } from '../features/chart/types/watchlist.ts';

class FakeSocket implements CryptoWebSocketLike {
  readyState = 1;
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly sent: Record<string, unknown>[] = [];
  closed = false;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  message(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

const start = (context: TestContext, venue: CryptoWebSocketVenue, tickers: string[]) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const sockets: FakeSocket[] = [];
  const quotes: Array<[string, WatchlistQuote]> = [];
  const stop = startCryptoTickerStream({
    venue,
    tickers,
    onQuote: (ticker, quote) => quotes.push([ticker, quote]),
    socketFactory: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    random: () => 0.5,
  });
  return { sockets, quotes, stop, tick: (ms: number) => context.mock.timers.tick(ms) };
};

// Captured from the live sockets on 2027-01-02.
const BINANCE_TICKER = {
  e: '24hrTicker', E: 1798878186017, s: 'BTCUSDT', p: '-2518.14000000', P: '-5.096',
  c: '46892.87000000', o: '49411.01000000', h: '49657.06000000', l: '46411.19000000',
  v: '20391.17184000', q: '975749126.74801700',
};

test('binance: one subscription, and its 24h ticker becomes a quote', (context) => {
  const { sockets, quotes } = start(context, 'binance-spot', ['BTCUSDT', 'ETHUSDT']);
  const socket = sockets[0]!;
  assert.equal(socket.url, 'wss://stream.binance.com:9443/ws');
  socket.onopen?.({});
  assert.deepEqual(socket.sent, [
    { method: 'SUBSCRIBE', params: ['btcusdt@ticker', 'ethusdt@ticker'], id: 1 },
  ]);

  socket.message({ result: null, id: 1 });
  socket.message(BINANCE_TICKER);
  socket.message({ ...BINANCE_TICKER, s: 'SOLUSDT' });
  socket.message({ ...BINANCE_TICKER, c: 'x' });
  assert.deepEqual(quotes, [
    ['BTCUSDT', {
      last: 46892.87, change: -2518.14, changePercent: -5.096, high: 49657.06, low: 46411.19,
      volume: 20391.17184, quoteVolume: 975749126.748017,
    }],
  ]);
});

test('binance USD-M futures use the routed address; plain /ws sends nothing', () => {
  assert.equal(VENUE_CONFIGS['binance-futures'].url, 'wss://fstream.binance.com/market/ws');
});

test('binance: a long list is split into at most four messages of 250 streams', (context) => {
  const tickers = Array.from({ length: 1_200 }, (_, index) => `C${index}USDT`);
  const socket = start(context, 'binance-spot', tickers).sockets[0]!;
  socket.onopen?.({});
  assert.deepEqual(socket.sent.map((message) => (message.params as string[]).length), [250, 250, 250, 250]);
});

test('bybit: one request per symbol, and a delta keeps the fields it leaves out', (context) => {
  const { sockets, quotes } = start(context, 'bybit-futures', ['BTCUSDT', 'NOSUCHUSDT']);
  const socket = sockets[0]!;
  socket.onopen?.({});
  assert.deepEqual(socket.sent, [
    { op: 'subscribe', args: ['tickers.BTCUSDT'] },
    { op: 'subscribe', args: ['tickers.NOSUCHUSDT'] },
  ]);

  socket.message({ success: false, ret_msg: 'error:handler not found,topic:tickers.NOSUCHUSDT' });
  socket.message({
    topic: 'tickers.BTCUSDT', type: 'snapshot',
    data: {
      symbol: 'BTCUSDT', lastPrice: '110', prevPrice24h: '100', price24hPcnt: '0.1',
      highPrice24h: '120', lowPrice24h: '90', volume24h: '5', turnover24h: '500',
    },
  });
  socket.message({ topic: 'tickers.BTCUSDT', type: 'delta', data: { symbol: 'BTCUSDT', lastPrice: '105', price24hPcnt: '0.05' } });
  assert.equal(sockets.length, 1, 'a refused symbol does not drop the connection');
  assert.deepEqual(quotes.map(([, quote]) => [quote.last, quote.change, quote.changePercent, quote.high]), [
    [110, 10, 10, 120],
    [105, 5, 5, 120],
  ]);
});

test('bybit: a delta before any snapshot is not a quote', (context) => {
  const { sockets, quotes } = start(context, 'bybit-futures', ['BTCUSDT']);
  sockets[0]!.message({ type: 'delta', data: { symbol: 'BTCUSDT', lastPrice: '105' } });
  assert.deepEqual(quotes, []);
});

test('bybit: pings on the heartbeat', (context) => {
  const { sockets, tick } = start(context, 'bybit-spot', ['BTCUSDT']);
  sockets[0]!.onopen?.({});
  tick(DEFAULT_BYBIT_HEARTBEAT_MS);
  assert.deepEqual(sockets[0]!.sent.at(-1), { op: 'ping' });
});

test('a closed socket reconnects with a growing delay, reset by the next quote', (context) => {
  const { sockets, tick } = start(context, 'binance-spot', ['BTCUSDT']);
  sockets[0]!.onclose?.({});
  tick(999);
  assert.equal(sockets.length, 1);
  tick(1);
  assert.equal(sockets.length, 2);

  sockets[1]!.onerror?.({});
  tick(1_999);
  assert.equal(sockets.length, 2);
  tick(1);
  assert.equal(sockets.length, 3);

  sockets[2]!.message(BINANCE_TICKER);
  sockets[2]!.onclose?.({});
  tick(1_000);
  assert.equal(sockets.length, 4);
});

test('a silent socket is replaced', (context) => {
  const { sockets, tick } = start(context, 'binance-spot', ['BTCUSDT']);
  sockets[0]!.onopen?.({});
  tick(DEFAULT_ACTIVITY_TIMEOUT_MS);
  assert.equal(sockets[0]!.closed, true);
  tick(1_000);
  assert.equal(sockets.length, 2);
});

test('stop closes the socket and cancels a pending reconnect', (context) => {
  const { sockets, stop, tick } = start(context, 'bybit-spot', ['BTCUSDT']);
  sockets[0]!.onopen?.({});
  stop();
  assert.equal(sockets[0]!.closed, true);
  tick(120_000);
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0]!.sent.length, 1);
});

test('a price that overflows to infinity is dropped, and the next good one counts', (context) => {
  const binance = start(context, 'binance-spot', ['BTCUSDT']);
  binance.sockets[0]!.onopen?.({});
  for (const c of ['1e999', '-1e999']) {
    binance.sockets[0]!.message({ ...BINANCE_TICKER, c, p: '0', P: '0' });
  }
  assert.deepEqual(binance.quotes, []);
  binance.sockets[0]!.message({ ...BINANCE_TICKER, h: '1e999' });
  assert.equal(binance.quotes.length, 1);
  assert.equal(binance.quotes[0]![1].last, 46892.87);
  assert.ok(Number.isNaN(binance.quotes[0]![1].high));
});

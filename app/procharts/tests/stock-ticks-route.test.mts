import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  YAHOO_LINGER_MS,
  YAHOO_RESUBSCRIBE_MS,
  YAHOO_SILENCE_MS,
  createYahooTickHub,
  decodeYahooTick,
  toYahooTickId,
} from '../app/api/stocks/ticks/yahoo-ticks.ts';
import type { StockTick } from '../lib/stock-ticks.ts';

// Captured from Yahoo's socket on 2027-01-02.
const BTC_MESSAGE =
  'CgdCVEMtVVNEFZoTN0cYoLrq2dpoIgNVU0QqA0NDQzApOAFF/s6fwEiAgOeLlwFVcek4R11o7jVHZcD5GcV9cek4R7ABgIDni5cB2AEE4AGAgOeLlwHoAYCA54uXAfIBA0JUQ4ECAAAAoGozc0GJAgAAwL+hcmtC9QLA+RnF/QL+zp/A';

const varint = (value: number) => {
  const bytes: number[] = [];
  let rest = value;
  while (rest >= 128) {
    bytes.push((rest % 128) + 128);
    rest = Math.floor(rest / 128);
  }
  return [...bytes, rest];
};

/** Encodes like Yahoo: market hours 0 (pre-market) is left out. */
const encode = (id: string, price: number, time: number, marketHours: number) => {
  const float = Buffer.alloc(4);
  float.writeFloatLE(price);
  return Buffer.from([
    0x0a, id.length, ...Buffer.from(id),
    0x15, ...float,
    0x18, ...varint(time * 2),
    ...(marketHours === 0 ? [] : [0x38, marketHours]),
  ]).toString('base64');
};

const TIME = Date.parse('2027-01-04T15:00:00.250Z');

class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: unknown[] = [];
  closed = false;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  trade(id: string, price: number, marketHours = 1) {
    const message = encode(id, price, TIME, marketHours);
    this.onmessage?.({ data: JSON.stringify({ type: 'pricing', message }) });
  }
}

const createHub = (context: TestContext) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const sockets: FakeSocket[] = [];
  const hub = createYahooTickHub({
    socketFactory: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    random: () => 0.5,
  });
  return { hub, sockets, tick: (ms: number) => context.mock.timers.tick(ms) };
};

test('reads a captured Yahoo message', () => {
  assert.deepEqual(decodeYahooTick(BTC_MESSAGE), {
    id: 'BTC-USD',
    price: 46867.6,
    time: Date.parse('2027-01-02T08:56:26Z'),
    session: 'regular',
  });
});

test('reads the session, and ignores overnight trades and broken messages', () => {
  const decode = (marketHours: number) => decodeYahooTick(encode('AAPL', 187.42, TIME, marketHours));
  assert.deepEqual(decode(0), { id: 'AAPL', price: 187.42, time: TIME, session: 'pre' });
  assert.equal(decode(1)?.session, 'regular');
  assert.equal(decode(2)?.session, 'post');
  assert.equal(decode(3), null);
  assert.equal(decode(4), null);
  assert.equal(decodeYahooTick(''), null);
  assert.equal(decodeYahooTick(BTC_MESSAGE.slice(0, 20)), null);
});

test("spells class shares and units Yahoo's way and leaves exchange suffixes alone", () => {
  const symbols = ['AAPL', 'BRK.B', 'AAC.U', 'VOD.L', 'LI.V', 'F5SIE.DE', '^GSPC', 'EURUSD=X'];
  assert.deepEqual(symbols.map(toYahooTickId), [
    'AAPL', 'BRK-B', 'AAC-UN', 'VOD.L', 'LI.V', 'F5SIE.DE', '^GSPC', 'EURUSD=X',
  ]);
});

test('viewers share one socket, and each hears its own symbols', (context) => {
  const { hub, sockets } = createHub(context);
  const first: StockTick[] = [];
  const second: StockTick[] = [];
  hub.subscribe(['AAPL', 'BRK.B'], (tick) => first.push(tick));
  sockets[0]!.onopen!();
  const leaveSecond = hub.subscribe(['AAPL', 'MSFT'], (tick) => second.push(tick));

  assert.equal(sockets.length, 1);
  assert.deepEqual(sockets[0]!.sent, [
    { subscribe: ['BTC-USD', 'AAPL', 'BRK-B'] },
    { subscribe: ['MSFT'] },
  ]);

  sockets[0]!.trade('AAPL', 187.42);
  sockets[0]!.trade('BRK-B', 501.5);
  sockets[0]!.trade('BTC-USD', 46_867);
  const aapl = { symbol: 'AAPL', price: 187.42, time: TIME, session: 'regular' };
  assert.deepEqual(first, [aapl, { ...aapl, symbol: 'BRK.B', price: 501.5 }]);
  assert.deepEqual(second, [aapl]);

  leaveSecond();
  leaveSecond();
  assert.deepEqual(sockets[0]!.sent.at(-1), { unsubscribe: ['MSFT'] });
  sockets[0]!.trade('AAPL', 188);
  assert.equal(first.length, 3);
  assert.equal(second.length, 1);
});

test('the socket outlives a reload and closes when nobody comes back', (context) => {
  const { hub, sockets, tick } = createHub(context);
  hub.subscribe(['AAPL'], () => {})();
  tick(YAHOO_LINGER_MS - 1);
  const leave = hub.subscribe(['AAPL'], () => {});
  tick(YAHOO_LINGER_MS);
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0]!.closed, false);
  leave();
  tick(YAHOO_LINGER_MS);
  assert.equal(sockets[0]!.closed, true);
  tick(10 * YAHOO_SILENCE_MS);
  assert.equal(sockets.length, 1);
});

test('a closed or silent socket is replaced and asked for the same symbols', (context) => {
  const { hub, sockets, tick } = createHub(context);
  hub.subscribe(['AAPL'], () => {});
  sockets[0]!.onopen!();
  tick(YAHOO_RESUBSCRIBE_MS);
  assert.equal(sockets[0]!.sent.length, 2);
  sockets[0]!.onclose!();
  tick(1_000);
  sockets[1]!.onopen!();
  assert.deepEqual(sockets[1]!.sent, [{ subscribe: ['BTC-USD', 'AAPL'] }]);

  // Bitcoin alone keeps a socket alive while the stock market is closed.
  tick(YAHOO_SILENCE_MS - 1);
  sockets[1]!.trade('BTC-USD', 46_867);
  tick(YAHOO_SILENCE_MS - 1);
  assert.equal(sockets.length, 2);
  tick(1);
  assert.equal(sockets[1]!.closed, true);
  tick(1_000);
  assert.equal(sockets.length, 3);
});

test('failed connections back off to one a minute and are reported once', (context) => {
  const { hub, sockets, tick } = createHub(context);
  const stderr = context.mock.method(process.stderr, 'write', () => true);
  hub.subscribe(['AAPL'], () => {});
  for (let attempt = 0; attempt < 12; attempt += 1) {
    sockets.at(-1)!.onerror!();
    tick(60_000);
  }
  assert.equal(sockets.length, 13);
  sockets.at(-1)!.onerror!();
  tick(59_999);
  assert.equal(sockets.length, 13);
  const reports = stderr.mock.calls.filter(({ arguments: [line] }) =>
    String(line).includes('stock_ticks_unavailable'),
  );
  assert.equal(reports.length, 1);
});

test('the route sends the newest trade of each symbol in batches and stops asking on cancel', async (context) => {
  const sockets: FakeSocket[] = [];
  const originalWebSocket = globalThis.WebSocket;
  context.after(() => {
    globalThis.WebSocket = originalWebSocket;
  });
  globalThis.WebSocket = class extends FakeSocket {
    constructor() {
      super();
      sockets.push(this);
    }
  } as unknown as typeof WebSocket;
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { GET } = await import('../app/api/stocks/ticks/route.ts');

  const refused = await GET(new Request('http://localhost/api/stocks/ticks?symbols=%20,a%20b'));
  assert.equal(refused.status, 400);
  assert.equal(sockets.length, 0);

  const response = await GET(
    new Request('http://localhost/api/stocks/ticks?symbols=aapl,AAPL,BRK.B,a%20b'),
  );
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const [socket] = sockets;
  assert.ok(socket);
  socket.onopen!();
  assert.deepEqual(socket.sent, [{ subscribe: ['BTC-USD', 'AAPL', 'BRK-B'] }]);

  const reader = response.body!.getReader();
  const read = async () => {
    const { value } = await reader.read();
    return JSON.parse(new TextDecoder().decode(value).replace('data: ', '')) as unknown;
  };
  assert.deepEqual(await read(), { ticks: [] });
  socket.trade('AAPL', 187.42);
  socket.trade('AAPL', 187.5);
  socket.trade('BRK-B', 501.5);
  context.mock.timers.tick(250);
  const aapl = { symbol: 'AAPL', price: 187.5, time: TIME, session: 'regular' };
  assert.deepEqual(await read(), { ticks: [aapl, { ...aapl, symbol: 'BRK.B', price: 501.5 }] });

  await reader.cancel();
  assert.deepEqual(socket.sent.at(-1), { unsubscribe: ['AAPL', 'BRK-B'] });
  context.mock.timers.tick(YAHOO_LINGER_MS);
  assert.equal(socket.closed, true);
});

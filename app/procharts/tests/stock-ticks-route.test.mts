import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  MAX_SYMBOLS_PER_VIEWER,
  MAX_UPSTREAM_SYMBOLS,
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

const TIME = Date.parse('2026-12-31T15:00:00.250Z');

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
  trade(id: string, price: number, marketHours = 1, time = TIME) {
    const message = encode(id, price, time, marketHours);
    this.onmessage?.({ data: JSON.stringify({ type: 'pricing', message }) });
  }
}

const createHub = (context: TestContext) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: TIME });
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
  hub.subscribe('user', ['AAPL', 'BRK.B'], (tick) => first.push(tick));
  sockets[0]!.onopen!();
  const leaveSecond = hub.subscribe('user', ['AAPL', 'MSFT'], (tick) => second.push(tick));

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
  hub.subscribe('user', ['AAPL'], () => {})();
  tick(YAHOO_LINGER_MS - 1);
  const leave = hub.subscribe('user', ['AAPL'], () => {});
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
  hub.subscribe('user', ['AAPL'], () => {});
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

test('a provider that answers once and hangs up each time is backed off and reported too', (context) => {
  const { hub, sockets, tick } = createHub(context);
  const stderr = context.mock.method(process.stderr, 'write', () => true);
  hub.subscribe('user', ['AAPL'], () => {});
  for (let second = 0; second < 600; second += 1) {
    const socket = sockets.at(-1)!;
    if (!socket.closed) {
      socket.onopen!();
      socket.trade('BTC-USD', 46_867);
      socket.onclose!();
    }
    tick(1_000);
  }
  assert.ok(sockets.length < 20, `${sockets.length} connections in 10 minutes`);
  const reports = stderr.mock.calls.filter(({ arguments: [line] }) =>
    String(line).includes('stock_ticks_unavailable'),
  );
  assert.equal(reports.length, 1);
});

const createIds = (prefix: string, length: number) =>
  Array.from({ length }, (_, index) => `${prefix}${index}`);

test('one account cannot take the symbols of the others', (context) => {
  const { hub, sockets } = createHub(context);
  const leaves = [0, 1, 2, 3, 4].map((stream) =>
    hub.subscribe('greedy', createIds(`A${stream}X`, 200), () => {}),
  );
  const ticks: StockTick[] = [];
  hub.subscribe('other', ['AAPL'], (tick) => ticks.push(tick));
  sockets[0]!.onopen!();
  const [{ subscribe: asked }] = sockets[0]!.sent as [{ subscribe: string[] }];
  assert.equal(asked.length, 1 + MAX_SYMBOLS_PER_VIEWER + 1);
  sockets[0]!.trade('AAPL', 187.42);
  assert.equal(ticks.length, 1);

  // The same list in several tabs counts once, and a closed stream gives its share back.
  for (const leave of leaves) leave();
  hub.subscribe('greedy', createIds('B', 200), () => {});
  hub.subscribe('greedy', createIds('B', 200), () => {});
  hub.subscribe('greedy', createIds('C', 100), () => {});
  const added = sockets[0]!.sent.slice(1) as Array<{ subscribe?: string[] }>;
  assert.equal(added.flatMap(({ subscribe }) => subscribe ?? []).length, 300);
});

test("a symbol past the account's allowance waits for another of its streams to close", (context) => {
  const { hub, sockets, tick } = createHub(context);
  const leaveFirst = hub.subscribe('user', createIds('A', 200), () => {});
  const leaveSecond = hub.subscribe('user', createIds('B', 100), () => {});
  const ticks: string[] = [];
  const third = createIds('C', 200);
  const leaveThird = hub.subscribe('user', third, ({ symbol }) => ticks.push(symbol));
  const leaveFourth = hub.subscribe('user', ['D0'], () => {});
  sockets[0]!.onopen!();
  const readLastRequest = () => (sockets[0]!.sent.at(-1) as { subscribe: string[] }).subscribe;
  assert.equal(readLastRequest().some((id) => id.startsWith('C') || id === 'D0'), false);

  // A waiting stream that closes leaves the queue.
  leaveFourth();
  leaveFirst();
  leaveSecond();
  tick(YAHOO_RESUBSCRIBE_MS);
  assert.deepEqual(readLastRequest(), ['BTC-USD', ...third]);
  tick(YAHOO_LINGER_MS);
  assert.equal(sockets[0]!.closed, false);
  sockets[0]!.trade('C199', 1);
  assert.deepEqual(ticks, ['C199']);

  leaveThird();
  assert.deepEqual(sockets[0]!.sent.at(-1), { unsubscribe: third });
  tick(YAHOO_LINGER_MS);
  assert.equal(sockets[0]!.closed, true);
});

test('a symbol past the ceiling waits for room and keeps the socket open', (context) => {
  const { hub, sockets, tick } = createHub(context);
  const stderr = context.mock.method(process.stderr, 'write', () => true);
  const leaves = [0, 1, 2, 3].map((viewer) =>
    hub.subscribe(`viewer-${viewer}`, createIds(`A${viewer}X`, 250), () => {}),
  );
  const ticks: StockTick[] = [];
  const leave = hub.subscribe('late', ['AAPL'], (received) => ticks.push(received));
  sockets[0]!.onopen!();
  const readLastRequest = () => (sockets.at(-1)!.sent.at(-1) as { subscribe: string[] }).subscribe;
  assert.equal(readLastRequest().length, 1 + MAX_UPSTREAM_SYMBOLS);
  assert.equal(readLastRequest().includes('AAPL'), false);
  assert.equal(
    stderr.mock.calls.filter(({ arguments: [line] }) => String(line).includes('stock_ticks_full'))
      .length,
    1,
  );

  for (const leaveEarly of leaves) leaveEarly();
  tick(YAHOO_RESUBSCRIBE_MS);
  assert.deepEqual(readLastRequest(), ['BTC-USD', 'AAPL']);
  sockets[0]!.trade('AAPL', 187.42);
  tick(YAHOO_LINGER_MS);
  assert.equal(sockets[0]!.closed, false);
  assert.equal(ticks.length, 1);
  leave();
  tick(YAHOO_LINGER_MS);
  assert.equal(sockets[0]!.closed, true);
});

test('failed connections back off to one a minute and are reported once', (context) => {
  const { hub, sockets, tick } = createHub(context);
  const stderr = context.mock.method(process.stderr, 'write', () => true);
  hub.subscribe('user', ['AAPL'], () => {});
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

let lastSocket: FakeSocket | undefined;
const ROUTE_URL = 'http://localhost/api/stocks/ticks?symbols=';

/** The real route over a fake Yahoo socket and a fake GoTrue that knows one token per account. */
const openRoute = async (context: TestContext, { enabled = true } = {}) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const originals = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
  const environment = { ...process.env };
  context.after(() => {
    Object.assign(globalThis, originals);
    process.env = environment;
  });
  delete process.env.REDIS_URL;
  process.env.SUPABASE_URL = 'http://auth.example.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable';
  if (enabled) process.env.STOCK_TICKS_ENABLED = '1';
  else delete process.env.STOCK_TICKS_ENABLED;

  let authRequests = 0;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    authRequests += 1;
    const token = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? '';
    return token.startsWith('user-')
      ? Response.json({ id: token, aud: 'authenticated', email: `${token}@example.test` })
      : Response.json({ code: 401, msg: 'invalid JWT' }, { status: 401 });
  }) as typeof fetch;
  const sockets: FakeSocket[] = [];
  globalThis.WebSocket = class extends FakeSocket {
    constructor() {
      super();
      sockets.push(this);
      lastSocket = this;
    }
  } as unknown as typeof WebSocket;

  const { GET } = await import('../app/api/stocks/ticks/route.ts');
  return {
    sockets,
    authRequests: () => authRequests,
    get: (symbols: string, token?: string) =>
      GET(
        new Request(`${ROUTE_URL}${symbols}`, {
          headers: token ? { authorization: `Bearer ${token}` } : {},
        }),
      ),
  };
};

const createReader = (response: Response) => {
  const reader = response.body!.getReader();
  return {
    read: async () => {
      const { value } = await reader.read();
      return (
        JSON.parse(new TextDecoder().decode(value).replace('data: ', '')) as { ticks: StockTick[] }
      ).ticks;
    },
    cancel: () => reader.cancel(),
  };
};

test('the feed is off unless the deployment turns it on', async (context) => {
  const { get, sockets, authRequests } = await openRoute(context, { enabled: false });
  assert.equal((await get('AAPL', 'user-1')).status, 404);
  process.env.STOCK_TICKS_ENABLED = 'true';
  assert.equal((await get('AAPL', 'user-1')).status, 404, 'only 1 turns it on');
  assert.equal(authRequests(), 0);
  assert.equal(sockets.length, 0);
});

test('only a signed-in account gets a stream', async (context) => {
  const { get, sockets } = await openRoute(context);
  assert.equal((await get('%20,a%20b', 'user-1')).status, 400);
  assert.equal((await get('AAPL')).status, 401);
  assert.equal((await get('AAPL', 'forged')).status, 401);
  assert.equal(sockets.length, 0);
});

test('streams are limited per account without a client address, and per process', async (context) => {
  const { get } = await openRoute(context);
  const open: Response[] = [];
  for (let stream = 0; stream < 6; stream += 1) open.push(await get('AAPL', 'user-limit'));
  assert.ok(open.every(({ status }) => status === 200));
  assert.equal((await get('AAPL', 'user-limit')).status, 429);
  await open.shift()!.body!.cancel();
  open.push(await get('AAPL', 'user-limit'));
  assert.equal(open.at(-1)!.status, 200, 'a closed stream gives its slot back at once');

  for (let stream = 6; stream < 500; stream += 1) {
    open.push(await get('AAPL', `user-${Math.floor(stream / 5)}`));
  }
  assert.ok(open.every(({ status }) => status === 200));
  const refused = await get('AAPL', 'user-late');
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.get('retry-after'), '60');

  await open.pop()!.body!.cancel();
  const admitted = await get('AAPL', 'user-late');
  assert.equal(admitted.status, 200);
  await Promise.all([...open, admitted].map(({ body }) => body!.cancel()));
});

// Review finding 1: 102 at 10:00:02 reported before 101 at 10:00:01.
test('the route sends the newest trade by its own time, per symbol and session', async (context) => {
  const { get, sockets } = await openRoute(context);
  const response = await get('aapl,AAPL,BRK.B,a%20b', 'user-order');
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  // The process keeps its socket between viewers.
  const socket = sockets.at(-1) ?? lastSocket!;
  socket.onopen!();
  const { read, cancel } = createReader(response);
  const flush = () => context.mock.timers.tick(250);
  assert.deepEqual(await read(), []);

  socket.trade('AAPL', 102, 1, TIME + 2_000);
  socket.trade('AAPL', 101, 1, TIME + 1_000);
  socket.trade('AAPL', 103, 2, TIME + 4_000);
  socket.trade('AAPL', 101, 2, TIME + 3_000);
  socket.trade('BRK-B', 501.5, 1, TIME);
  flush();
  assert.deepEqual(await read(), [
    { symbol: 'AAPL', price: 102, time: TIME + 2_000, session: 'regular' },
    { symbol: 'AAPL', price: 103, time: TIME + 4_000, session: 'post' },
    { symbol: 'BRK.B', price: 501.5, time: TIME, session: 'regular' },
  ]);

  // Older than what an earlier batch sent: nothing to send.
  socket.trade('AAPL', 99, 1, TIME + 1_500);
  flush();
  // Nor is a repeat of it, which Yahoo sends with every subscription.
  socket.trade('AAPL', 102, 1, TIME + 2_000);
  socket.trade('AAPL', 103, 2, TIME + 4_000);
  flush();
  // The reader takes nothing now: one batch waits for it, and the rest collapse into the newest.
  socket.trade('AAPL', 104, 1, TIME + 6_000);
  flush();
  socket.trade('AAPL', 106, 1, TIME + 8_000);
  socket.trade('AAPL', 105, 1, TIME + 7_000);
  flush();
  socket.trade('AAPL', 107, 1, TIME + 9_000);
  flush();
  assert.deepEqual((await read()).map(({ price }) => price), [104]);
  flush();
  assert.deepEqual((await read()).map(({ price }) => price), [107]);
  await cancel();
  assert.deepEqual(socket.sent.at(-1), { unsubscribe: ['AAPL', 'BRK-B'] });
});

test('a trade dated in the future is dropped', (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: TIME });
  const socket = new FakeSocket();
  const hub = createYahooTickHub({ socketFactory: () => socket });
  const ticks: StockTick[] = [];
  const leave = hub.subscribe('user', ['AAPL'], (tick) => ticks.push(tick));
  socket.trade('AAPL', 200, 1, TIME + 3_600_000);
  socket.trade('AAPL', 101, 1, TIME + 1_000);
  assert.deepEqual(ticks.map(({ price }) => price), [101]);
  leave();
});

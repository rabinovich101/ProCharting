import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { TRADINGVIEW_QUOTE_CONTENT_REVISION } from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeTradingViewQuote } from '../../../packages/scanner-core/src/financials/normalize-tradingview-quote.ts';
import { TRADINGVIEW_QUOTE_FIELDS } from '../../../packages/scanner-core/src/financials/tradingview-quote-fields.ts';
import { QuoteUnavailableError } from '../src/financials-sources.ts';
import type { QuoteSymbolAnswer } from '../src/financials-sources.ts';
import {
  createNodeQuoteSocket,
  QUOTE_MAX_CHARS_PER_SYMBOL,
  TRADINGVIEW_QUOTE_URL,
  TradingViewQuoteClient,
} from '../src/tradingview-quote.ts';
import type {
  QuoteSocket,
  QuoteSocketEvent,
  TradingViewQuoteClientOptions,
} from '../src/tradingview-quote.ts';
import { decodeQuoteFrames, encodeQuoteFrame } from '../src/tradingview-quote-frames.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** One recorded live session, decoded with the scanner's frame codec. */
interface QuoteCapture {
  request: { url: string; headers: Record<string, string>; adds: string[][] };
  /** Every payload the client sent. */
  sent: string[];
  session: string;
  greeting: string;
  /** Each ticker's frames as TradingView sent them: two `qsd` and `quote_completed`, or one error. */
  framesByTicker: Map<string, string[]>;
  tickers: string[];
}

const loadCapture = (name: string): QuoteCapture => {
  const { request, timeline } = JSON.parse(
    readFileSync(new URL(`./fixtures/financials/${name}`, import.meta.url), 'utf8'),
  ) as {
    request: QuoteCapture['request'];
    timeline: { dir: 'in' | 'out'; text: string }[];
  };
  const readPayloads = (dir: 'in' | 'out'): string[] =>
    timeline
      .filter((entry) => entry.dir === dir)
      .flatMap((entry) => decodeQuoteFrames(entry.text).frames);
  const sent = readPayloads('out');
  const [greeting, ...answers] = readPayloads('in');
  const framesByTicker = new Map<string, string[]>();
  for (const payload of answers) {
    const message = JSON.parse(payload) as { m: string; p: [string, { n: string } | string] };
    const ticker = typeof message.p[1] === 'string' ? message.p[1] : message.p[1].n;
    framesByTicker.set(ticker, [...(framesByTicker.get(ticker) ?? []), payload]);
  }
  return {
    request,
    sent,
    session: (JSON.parse(sent[1]) as { p: [string] }).p[0],
    greeting,
    framesByTicker,
    tickers: request.adds.flat(),
  };
};

/** One live session of 2026-10-11 with the 34 Phase 4 fields (`provenance` in the file). */
const phase4Capture = loadCapture('tradingview-quote-frames.json');
/**
 * One live session of 2026-10-12 with all 40 `TRADINGVIEW_QUOTE_FIELDS` (content revision 2). Its
 * business descriptions are length-preserving stand-ins (`provenance` in the file).
 */
const revisionTwoCapture = loadCapture('tradingview-quote-frames-revision-2.json');
/**
 * One live session of 2026-10-31 with all 129 `TRADINGVIEW_QUOTE_FIELDS` (content revision 3), its
 * business descriptions stand-ins too.
 */
const revisionThreeCapture = loadCapture('tradingview-quote-frames-revision-3.json');

const {
  session: capturedSession,
  greeting,
  framesByTicker,
  tickers: capturedTickers,
} = phase4Capture;

// ---------------------------------------------------------------------------------------------
// A fake socket and a fake TradingView
// ---------------------------------------------------------------------------------------------

interface FakeServer {
  connect(socket: FakeSocket): void;
  /** Each payload the client sends, decoded. */
  receive?(socket: FakeSocket, payload: string): void;
}

class FakeSocket implements QuoteSocket {
  /** Every payload the client sent, decoded. */
  readonly sent: string[] = [];
  closeCode: number | null = null;
  private readonly server: FakeServer;
  private readonly listeners = new Map<string, ((event: QuoteSocketEvent) => void)[]>();

  constructor(server: FakeServer) {
    this.server = server;
  }

  addEventListener(type: string, listener: (event: QuoteSocketEvent) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(data: string): void {
    for (const payload of decodeQuoteFrames(data).frames) {
      this.sent.push(payload);
      this.server.receive?.(this, payload);
    }
  }

  close(code?: number): void {
    this.closeCode = code ?? null;
  }

  emit(type: 'open' | 'message' | 'error' | 'close', event: QuoteSocketEvent = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  emitFrames(payloads: readonly string[]): void {
    this.emit('message', { data: payloads.map(encodeQuoteFrame).join('') });
  }

  /** The `m` and `p` of each payload sent, heartbeat echoes as `~h~` strings. */
  sentMessages(): ({ m: string; p: unknown[] } | string)[] {
    return this.sent.map((payload) => (payload.startsWith('~h~') ? payload : JSON.parse(payload)));
  }
}

/** Network latency: after whatever the client does synchronously. */
const later = (action: () => void): void => {
  setImmediate(action);
};

const parseAdd = (payload: string): { session: string; tickers: string[] } | null => {
  if (payload.startsWith('~h~')) return null;
  const message = JSON.parse(payload) as { m: string; p: string[] };
  if (message.m !== 'quote_add_symbols') return null;
  const [session, ...tickers] = message.p;
  return { session, tickers };
};

const completion = (session: string, ticker: string): string =>
  JSON.stringify({ m: 'quote_completed', p: [session, ticker] });

interface TradingViewOptions {
  /** The session whose frames answer; the 2026-10-11 capture by default. */
  capture?: QuoteCapture;
  /** Tickers answered with nothing. */
  silent?: readonly string[];
  /** Tickers answered with `quote_completed` and no `qsd`. */
  withoutValues?: readonly string[];
  /** Answers a ticker the capture does not have with a minimal `qsd` instead of nothing. */
  answerUnknown?: boolean;
}

/** Opens, greets with the captured greeting, and answers each add with the captured frames. */
const createTradingView = (options: TradingViewOptions = {}): FakeServer => {
  const source = options.capture ?? phase4Capture;
  return {
    connect(socket) {
      later(() => {
        socket.emit('open');
        socket.emitFrames([source.greeting]);
      });
    },
    receive(socket, payload) {
      const add = parseAdd(payload);
      if (add === null) return;
      const frames = add.tickers.flatMap((ticker): string[] => {
        if (options.silent?.includes(ticker)) return [];
        if (options.withoutValues?.includes(ticker)) return [completion(add.session, ticker)];
        const captured = source.framesByTicker.get(ticker);
        if (captured) return captured.map((frame) => frame.replace(source.session, add.session));
        if (!options.answerUnknown) return [];
        const qsd = {
          m: 'qsd',
          p: [add.session, { n: ticker, s: 'ok', v: { fundamental_currency_code: 'USD' } }],
        };
        return [JSON.stringify(qsd), completion(add.session, ticker)];
      });
      if (frames.length > 0) later(() => socket.emitFrames(frames));
    },
  };
};

/** A clock that moves only when the client sleeps or the test moves it. */
const createFakeClock = (startMs = Date.parse('2026-10-11T12:00:00Z')) => {
  let nowMs = startMs;
  const sleeps: number[] = [];
  return {
    now: () => nowMs,
    advance: (ms: number) => {
      nowMs += ms;
    },
    sleeps,
    sleep: async (ms: number, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      sleeps.push(ms);
      nowMs += ms;
    },
  };
};

const neverAborted = new AbortController().signal;

const createHarness = (
  server: FakeServer,
  overrides: Partial<TradingViewQuoteClientOptions> = {},
) => {
  const clock = createFakeClock();
  const sockets: FakeSocket[] = [];
  const opened: { url: string; headers: Readonly<Record<string, string>>; at: number }[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const beats: number[] = [];
  const client = new TradingViewQuoteClient({
    enabled: true,
    socketFactory: (url, headers) => {
      opened.push({ url, headers, at: clock.now() });
      const socket = new FakeSocket(server);
      sockets.push(socket);
      server.connect(socket);
      return socket;
    },
    now: clock.now,
    sleep: clock.sleep,
    warn: (message) => warnings.push(message),
    error: (message) => errors.push(message),
    connectTimeoutMs: 40,
    answerTimeoutMs: 40,
    ...overrides,
  });
  const beat = async (): Promise<void> => {
    beats.push(clock.now());
  };
  const fetch = (tickers: readonly string[], signal: AbortSignal = neverAborted) =>
    client.fetchQuotes(tickers, signal, beat);
  /** Moves past the spacing slot so the next session opens at once. */
  const skipSpacing = (): void => clock.advance(30_000);
  return { client, clock, sockets, opened, warnings, errors, beats, fetch, skipSpacing };
};

const assertUnavailable =
  (reason: string, check: (error: QuoteUnavailableError) => void = () => {}) =>
  (error: unknown) => {
    assert.ok(error instanceof QuoteUnavailableError, String(error));
    assert.equal(error.reason, reason);
    check(error);
    return true;
  };

/** Never opens: a refused handshake (403, 429) shows only as an error and a 1006 close. */
const refusingServer: FakeServer = {
  connect(socket) {
    later(() => {
      socket.emit('error');
      socket.emit('close', { code: 1006 });
    });
  },
};

const valuesOf = (answer: QuoteSymbolAnswer | undefined): Record<string, unknown> => {
  assert.equal(answer?.kind, 'ok');
  return { ...(answer as { values: Record<string, unknown> }).values };
};

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

test('one session sends the captured sequence: the field list once, 9 then 9 with a remove', async () => {
  const capture = revisionThreeCapture;
  const { client, sockets, opened, beats, fetch } = createHarness(createTradingView({ capture }));
  const answers = await fetch(capture.tickers);

  assert.deepEqual(
    opened.map(({ url, headers }) => ({ url, headers })),
    [{ url: TRADINGVIEW_QUOTE_URL, headers: { Origin: 'https://www.tradingview.com' } }],
  );
  assert.equal(capture.request.url, TRADINGVIEW_QUOTE_URL);
  assert.deepEqual(capture.request.headers, { Origin: 'https://www.tradingview.com' });
  const [socket] = sockets;
  const [, create] = socket.sentMessages() as { m: string; p: string[] }[];
  const session = create.p[0];
  assert.match(session, /^qs_[0-9a-f]{12}$/);
  assert.deepEqual(socket.sentMessages(), [
    { m: 'set_auth_token', p: ['unauthorized_user_token'] },
    { m: 'quote_create_session', p: [session] },
    { m: 'quote_set_fields', p: [session, ...TRADINGVIEW_QUOTE_FIELDS] },
    { m: 'quote_add_symbols', p: [session, ...capture.request.adds[0]] },
    { m: 'quote_remove_symbols', p: [session, ...capture.request.adds[0]] },
    { m: 'quote_add_symbols', p: [session, ...capture.request.adds[1]] },
  ]);
  // Byte for byte what the capture sent, but for the session id.
  assert.deepEqual(
    socket.sent,
    capture.sent.map((payload) => payload.replace(capture.session, session)),
  );
  assert.equal(socket.closeCode, 1000);
  assert.equal(beats.length, 1, 'between the two adds; no spacing wait for a first session');

  assert.deepEqual([...answers.keys()], capture.tickers);
  assert.equal([...answers.values()].filter((answer) => answer.kind === 'ok').length, 18);
  assert.equal(client.sessionsSent, 1);
  assert.equal(client.symbolsSent, 18);
  // An unknown ticker answers an error (the revision-2 capture's NASDAQ:ZZZZQX).
  const revisionTwo = createHarness(createTradingView({ capture: revisionTwoCapture }));
  const revisionTwoAnswers = await revisionTwo.fetch(revisionTwoCapture.tickers);
  assert.deepEqual(revisionTwoAnswers.get('NASDAQ:ZZZZQX'), {
    kind: 'error',
    message: 'no_such_symbol',
  });
  const snapshot = client.snapshot(Date.parse('2026-10-11T12:00:00Z'));
  assert.equal(snapshot.state, 'enabled');
  assert.equal(snapshot.failures, 0);
  assert.equal(snapshot.lastSuccessAt, Date.parse('2026-10-11T12:00:00Z'));
});

test("a ticker's two qsd frames merge into one answer, the document the normalizer expects", async () => {
  const { fetch } = createHarness(createTradingView());
  const answers = await fetch(['NASDAQ:AAPL', 'NASDAQ:AAOI']);
  const aapl = valuesOf(answers.get('NASDAQ:AAPL'));
  // The first frame carries the quick scalars, the second the arrays.
  assert.equal(aapl.earnings_release_next_date, 1_793_655_000);
  assert.ok(Array.isArray(aapl.dividend_ex_date_h));
  const expected: Record<string, unknown> = {};
  for (const frame of framesByTicker.get('NASDAQ:AAPL')!) {
    const message = JSON.parse(frame) as { m: string; p: [string, { v?: object }] };
    if (message.m === 'qsd') Object.assign(expected, message.p[1].v);
  }
  assert.deepEqual(aapl, expected);
  const document = normalizeTradingViewQuote('NASDAQ:AAPL', aapl).document;
  assert.equal(document?.forward.ntm['book-value-per-share'], 37.210823);
});

test('no_such_symbol is terminal: no quote_completed is awaited', async () => {
  const { fetch } = createHarness(createTradingView(), { answerTimeoutMs: 10_000 });
  const startedAt = performance.now();
  const answers = await fetch(['NASDAQ:ZZZZQX', 'NASDAQ:AAPL']);
  assert.ok(performance.now() - startedAt < 2_000, 'the chunk did not wait for its timer');
  assert.deepEqual(answers.get('NASDAQ:ZZZZQX'), { kind: 'error', message: 'no_such_symbol' });
  assert.equal(answers.get('NASDAQ:AAPL')?.kind, 'ok');
});

test('quote_completed without any qsd (AMEX:SPY) is ok with empty values', async () => {
  const { fetch } = createHarness(createTradingView({ withoutValues: ['AMEX:SPY'] }));
  const answers = await fetch(['AMEX:SPY']);
  assert.deepEqual(valuesOf(answers.get('AMEX:SPY')), {});
  assert.deepEqual(normalizeTradingViewQuote('AMEX:SPY', {}).document, null);
});

test('a socket that never opens is refused: 30 minutes, then 60, nobody charged', async () => {
  const { client, clock, opened, warnings, fetch } = createHarness(refusingServer);
  const first = clock.now();
  await assert.rejects(
    fetch(['NASDAQ:AAPL']),
    assertUnavailable('refused', (error) => {
      assert.equal(error.retryAt, first + 30 * MINUTE_MS);
      assert.deepEqual(error.chargedTickers, []);
    }),
  );
  assert.match(warnings[0], /^\[scanner\] TradingView quote refused; no session for 1800 s\./);
  // Paused: refused at once, no socket.
  await assert.rejects(fetch(['NASDAQ:AAPL']), assertUnavailable('refused'));
  assert.equal(opened.length, 1);
  assert.equal(client.isAvailable(clock.now()), false);

  clock.advance(30 * MINUTE_MS);
  const second = clock.now();
  await assert.rejects(
    fetch(['NASDAQ:AAPL']),
    assertUnavailable('refused', (error) => assert.equal(error.retryAt, second + HOUR_MS)),
  );
  const snapshot = client.snapshot(second);
  assert.deepEqual(
    [
      snapshot.state,
      snapshot.reason,
      snapshot.pausedUntil,
      snapshot.failures,
      snapshot.lastFailureAt,
    ],
    ['paused', 'refused', second + HOUR_MS, 2, second],
  );
  assert.match(snapshot.lastError!, /before it opened/);
  assert.equal(warnings.length, 2, 'one warning per opening, none per refused session');
});

test('no greeting within the connect timer is a timeout that charges nobody', async () => {
  const { clock, sockets, fetch } = createHarness({
    connect: (socket) => later(() => socket.emit('open')),
  });
  await assert.rejects(
    fetch(['NASDAQ:AAPL']),
    assertUnavailable('timeout', (error) => {
      assert.equal(error.retryAt, clock.now() + 5 * MINUTE_MS);
      assert.deepEqual(error.chargedTickers, [], 'nothing was asked');
    }),
  );
  assert.equal(sockets[0].closeCode, 1000);
});

test('no answer within the chunk timer is a timeout charging the asked tickers only', async () => {
  const tickers = capturedTickers.slice(0, 12);
  const { sockets, fetch } = createHarness(createTradingView({ silent: tickers }));
  await assert.rejects(
    fetch(tickers),
    assertUnavailable('timeout', (error) => {
      assert.deepEqual(
        error.chargedTickers,
        tickers.slice(0, 9),
        'the second chunk was never asked',
      );
    }),
  );
  assert.equal(sockets[0].closeCode, 1000);
});

test('a close before every ticker settled is closed, charging the unsettled', async () => {
  const { client, clock, fetch } = createHarness({
    connect: createTradingView().connect,
    receive(socket, payload) {
      const add = parseAdd(payload);
      if (add === null) return;
      later(() => {
        socket.emitFrames(
          framesByTicker
            .get('NASDAQ:AAPL')!
            .map((frame) => frame.replace(capturedSession, add.session)),
        );
        socket.emit('close', { code: 1011 });
      });
    },
  });
  await assert.rejects(
    fetch(['NASDAQ:AAPL', 'NYSE:KO']),
    assertUnavailable('closed', (error) => {
      assert.deepEqual(error.chargedTickers, ['NYSE:KO']);
      assert.equal(error.retryAt, clock.now() + 5 * MINUTE_MS);
      assert.match(error.message, /code 1011/);
    }),
  );
  assert.equal(client.snapshot(clock.now()).failures, 1);
});

test('a silent ticker among answered ones is its own failure; the session succeeds', async () => {
  const { client, clock, fetch } = createHarness(createTradingView({ silent: ['NYSE:KO'] }));
  const answers = await fetch(['NASDAQ:AAPL', 'NYSE:KO']);
  assert.equal(answers.get('NASDAQ:AAPL')?.kind, 'ok');
  assert.deepEqual(answers.get('NYSE:KO'), { kind: 'silent' });
  assert.equal(client.isAvailable(clock.now() + 30_000), true);
  assert.equal(client.snapshot(clock.now()).lastFailureAt, null);
});

test('critical_error is a protocol failure: 6 hours, logged as an error, nobody charged', async () => {
  const { client, clock, errors, warnings, fetch } = createHarness({
    connect: createTradingView().connect,
    receive(socket, payload) {
      if (parseAdd(payload) === null) return;
      later(() =>
        socket.emitFrames([JSON.stringify({ m: 'critical_error', p: ['qs_x', 'bad request'] })]),
      );
    },
  });
  await assert.rejects(
    fetch(['NASDAQ:AAPL']),
    assertUnavailable('protocol', (error) => {
      assert.equal(error.retryAt, clock.now() + 6 * HOUR_MS);
      assert.deepEqual(error.chargedTickers, []);
    }),
  );
  assert.equal(errors.length, 1);
  assert.match(
    errors[0],
    /TradingView quote protocol; no session for 21600 s\. TradingView sent critical_error/,
  );
  assert.equal(warnings.length, 0);
  assert.equal(client.snapshot(clock.now()).reason, 'protocol');
});

test("the session canary's verdict pauses 6 hours", () => {
  const { client, clock, errors } = createHarness(createTradingView());
  client.reportProtocolFailure('earnings fields absent');
  const snapshot = client.snapshot(clock.now());
  assert.deepEqual(
    [snapshot.state, snapshot.reason, snapshot.pausedUntil, snapshot.failures, snapshot.lastError],
    ['paused', 'protocol', clock.now() + 6 * HOUR_MS, 1, 'earnings fields absent'],
  );
  assert.equal(errors.length, 1);
});

test('the size cap keeps about 3 times the largest real answer with the 129 fields (NYSE:B)', async () => {
  const capture = revisionThreeCapture;
  const charsByTicker = new Map(
    [...capture.framesByTicker].map(([ticker, frames]) => [
      ticker,
      frames.reduce((total, frame) => total + encodeQuoteFrame(frame).length, 0),
    ]),
  );
  const [largest, largestChars] = [...charsByTicker].reduce((left, right) =>
    right[1] > left[1] ? right : left,
  );
  assert.equal(largest, 'NYSE:B');
  assert.ok(
    largestChars > 53_000 && largestChars * 3 < QUOTE_MAX_CHARS_PER_SYMBOL,
    `${largestChars}`,
  );
  // A session of that one symbol is served whole, under its own cap. TradingView leaves out the
  // fields it has nothing for (NYSE:B has no bank or insurance series).
  const { fetch } = createHarness(createTradingView({ capture }));
  const answers = await fetch(['NYSE:B']);
  assert.equal(Object.keys(valuesOf(answers.get('NYSE:B'))).length, 93);
});

test('an answer over the size cap, or an undecodable frame, is a protocol failure', async () => {
  const oversized = (session: string, ticker: string): string =>
    JSON.stringify({
      m: 'qsd',
      p: [session, { n: ticker, s: 'ok', v: { pad: 'x'.repeat(QUOTE_MAX_CHARS_PER_SYMBOL) } }],
    });
  // In one frame: the declared length alone fails it.
  const declared = createHarness({
    connect: createTradingView().connect,
    receive(socket, payload) {
      const add = parseAdd(payload);
      if (add !== null) later(() => socket.emitFrames([oversized(add.session, add.tickers[0])]));
    },
  });
  await assert.rejects(declared.fetch(['NASDAQ:AAPL']), assertUnavailable('protocol'));
  // Across messages: frames under the cap each, over it together.
  const streamed = createHarness({
    connect: createTradingView().connect,
    receive(socket, payload) {
      const add = parseAdd(payload);
      if (add === null) return;
      const v = { pad: 'x'.repeat(QUOTE_MAX_CHARS_PER_SYMBOL * 0.6) };
      const qsd = JSON.stringify({ m: 'qsd', p: [add.session, { n: add.tickers[0], s: 'ok', v }] });
      later(() => {
        socket.emitFrames([qsd]);
        socket.emitFrames([qsd]);
      });
    },
  });
  await assert.rejects(
    streamed.fetch(['NASDAQ:AAPL']),
    assertUnavailable('protocol', (error) =>
      assert.match(error.message, /passed 170000 characters/),
    ),
  );
  const undecodable = createHarness({
    connect: createTradingView().connect,
    receive(socket, payload) {
      if (parseAdd(payload) !== null) later(() => socket.emit('message', { data: '~m~5~m~{nope' }));
    },
  });
  await assert.rejects(undecodable.fetch(['NASDAQ:AAPL']), assertUnavailable('protocol'));
});

test('nine tickers per add, the previous chunk removed first, with a beat between chunks', async () => {
  const tickers = [
    ...capturedTickers.slice(0, 13),
    ...['A', 'B', 'C', 'D', 'E', 'F'].map((name) => `NYSE:${name}`),
  ];
  const { sockets, beats, fetch } = createHarness(createTradingView({ answerUnknown: true }));
  const answers = await fetch(tickers);
  assert.equal(answers.size, 19);
  const adds = sockets[0]
    .sentMessages()
    .filter((message): message is { m: string; p: string[] } => typeof message !== 'string')
    .filter((message) => message.m.startsWith('quote_') && message.m.endsWith('_symbols'))
    .map((message) => [message.m, message.p.length - 1]);
  assert.deepEqual(adds, [
    ['quote_add_symbols', 9],
    ['quote_remove_symbols', 9],
    ['quote_add_symbols', 9],
    ['quote_remove_symbols', 9],
    ['quote_add_symbols', 1],
  ]);
  assert.equal(beats.length, 2);
});

test('a server heartbeat is echoed as received', async () => {
  const { sockets, fetch } = createHarness({
    connect: createTradingView().connect,
    receive(socket, payload) {
      const add = parseAdd(payload);
      if (add === null) return;
      later(() => {
        socket.emitFrames(['~h~1']);
        socket.emitFrames([completion(add.session, add.tickers[0])]);
      });
    },
  });
  await fetch(['NASDAQ:AAPL']);
  assert.ok(sockets[0].sent.includes('~h~1'));
});

test('the 30 s spacing is waited for, never skipped, with a beat on each side', async () => {
  const { clock, opened, beats, fetch } = createHarness(createTradingView());
  await fetch(['NASDAQ:AAPL']);
  const firstOpen = opened[0].at;
  clock.advance(5_000);
  const answers = await fetch(['NYSE:KO']);
  assert.equal(answers.get('NYSE:KO')?.kind, 'ok', 'the second view is served, not skipped');
  assert.deepEqual(clock.sleeps, [25_000]);
  assert.equal(opened[1].at - firstOpen, 30_000);
  assert.deepEqual(beats, [firstOpen + 5_000, firstOpen + 30_000]);

  // An abort during the wait opens nothing.
  const controller = new AbortController();
  const reason = new Error('worker stopping');
  controller.abort(reason);
  await assert.rejects(fetch(['NYSE:O'], controller.signal), (error: unknown) => error === reason);
  assert.equal(opened.length, 2);
});

test('60 sessions in a rolling hour pause for the budget without escalating', async () => {
  const { client, clock, opened, warnings, fetch } = createHarness(createTradingView());
  const firstAt = clock.now();
  for (let session = 0; session < 60; session += 1) await fetch(['NASDAQ:AAPL']);
  assert.equal(opened.length, 60);
  assert.equal(client.isAvailable(clock.now()), false);
  const snapshot = client.snapshot(clock.now());
  assert.deepEqual(
    [
      snapshot.state,
      snapshot.reason,
      snapshot.pausedUntil,
      snapshot.failures,
      snapshot.lastFailureAt,
    ],
    ['paused', 'budget', firstAt + HOUR_MS, 0, null],
  );
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /TradingView quote budget/);
  await assert.rejects(
    fetch(['NASDAQ:AAPL']),
    assertUnavailable('budget', (error) => assert.equal(error.retryAt, firstAt + HOUR_MS)),
  );
  assert.equal(opened.length, 60, 'never waited on, never opened');
  clock.advance(firstAt + HOUR_MS - clock.now());
  assert.equal(client.isAvailable(clock.now()), true, 'the oldest session left the hour');
});

test('600 symbols in a rolling hour, seeded from the last runs, refuse the session for the budget', async () => {
  const { client, clock, opened, fetch } = createHarness(createTradingView());
  const runAt = clock.now() - 20 * MINUTE_MS;
  client.restore(
    null,
    [{ startedAtMs: runAt, quoteSessions: 5, quoteSymbols: 595, yahooRequests: 7 }],
    clock.now(),
  );
  assert.equal(client.isAvailable(clock.now()), true, '595 symbols leave room');
  await assert.rejects(
    fetch(capturedTickers.slice(0, 9)),
    assertUnavailable('budget', (error) => assert.equal(error.retryAt, runAt + HOUR_MS)),
  );
  assert.equal(opened.length, 0);
  const snapshot = client.snapshot(clock.now());
  assert.deepEqual(
    [
      snapshot.state,
      snapshot.reason,
      snapshot.pausedUntil,
      snapshot.failures,
      snapshot.lastFailureAt,
    ],
    ['paused', 'budget', runAt + HOUR_MS, 0, null],
  );
  clock.advance(runAt + HOUR_MS - clock.now());
  assert.equal((await fetch(capturedTickers.slice(0, 9))).size, 9);

  const sessions = createHarness(createTradingView());
  sessions.client.restore(
    null,
    [
      {
        startedAtMs: sessions.clock.now() - MINUTE_MS,
        quoteSessions: 60,
        quoteSymbols: 60,
        yahooRequests: 0,
      },
    ],
    sessions.clock.now(),
  );
  assert.equal(sessions.client.isAvailable(sessions.clock.now()), false);
});

test('a session with an ok answer resets the escalation', async () => {
  let refuse = true;
  const tradingView = createTradingView();
  const { client, clock, fetch } = createHarness({
    connect: (socket) => (refuse ? refusingServer : tradingView).connect(socket),
    receive: (socket, payload) => tradingView.receive!(socket, payload),
  });
  await assert.rejects(fetch(['NASDAQ:AAPL']), assertUnavailable('refused'));
  clock.advance(30 * MINUTE_MS);
  refuse = false;
  await fetch(['NASDAQ:AAPL']);
  assert.equal(client.snapshot(clock.now()).failures, 0);
  assert.equal(client.snapshot(clock.now()).lastSuccessAt, clock.now());
  clock.advance(30_000);
  refuse = true;
  const startMs = clock.now();
  await assert.rejects(
    fetch(['NASDAQ:AAPL']),
    assertUnavailable('refused', (error) => assert.equal(error.retryAt, startMs + 30 * MINUTE_MS)),
  );
});

test('restore() takes over a running pause with its escalation, and the facts always', async () => {
  const { client, clock, fetch } = createHarness(refusingServer);
  const nowMs = clock.now();
  const stored = {
    source: 'tradingview-quote' as const,
    state: 'paused' as const,
    reason: 'refused' as const,
    pausedUntil: nowMs + 10 * MINUTE_MS,
    failures: 3,
    lastSuccessAt: nowMs - 2 * HOUR_MS,
    lastFailureAt: nowMs - 110 * MINUTE_MS,
    lastError: 'the socket failed before it opened',
    contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
  };
  client.restore(stored, [], nowMs);
  assert.deepEqual(client.snapshot(nowMs), stored);
  assert.equal(client.isAvailable(nowMs), false);
  await assert.rejects(fetch(['NASDAQ:AAPL']), assertUnavailable('refused'));
  clock.advance(10 * MINUTE_MS);
  const startMs = clock.now();
  await assert.rejects(
    fetch(['NASDAQ:AAPL']),
    assertUnavailable('refused', (error) => assert.equal(error.retryAt, startMs + 4 * HOUR_MS)),
  );

  // A pause that already ran out is not taken over; the last success and failure are.
  const fresh = createHarness(refusingServer);
  fresh.client.restore({ ...stored, pausedUntil: nowMs - 1 }, [], nowMs);
  const snapshot = fresh.client.snapshot(nowMs);
  assert.deepEqual(
    [snapshot.state, snapshot.failures, snapshot.lastSuccessAt, snapshot.lastFailureAt],
    ['enabled', 0, stored.lastSuccessAt, stored.lastFailureAt],
  );
});

test('an abort closes the socket at once and records no failure', async () => {
  const { client, clock, sockets, fetch } = createHarness(
    createTradingView({ silent: ['NASDAQ:AAPL'] }),
    {
      answerTimeoutMs: 10_000,
    },
  );
  const controller = new AbortController();
  const reason = new Error('worker stopping');
  const pending = fetch(['NASDAQ:AAPL'], controller.signal);
  setTimeout(() => controller.abort(reason), 20);
  await assert.rejects(pending, (error: unknown) => error === reason);
  assert.equal(sockets[0].closeCode, 1000);
  const snapshot = client.snapshot(clock.now() + 30_000);
  assert.deepEqual(
    [snapshot.state, snapshot.failures, snapshot.lastFailureAt],
    ['enabled', 0, null],
  );
  assert.equal(client.sessionsSent, 1, 'the socket was opened');
});

test('without a socket factory, or switched off, the client is disabled', async () => {
  const warnings: string[] = [];
  const noRuntime = new TradingViewQuoteClient({
    enabled: true,
    socketFactory: null,
    warn: (message) => warnings.push(message),
  });
  assert.equal(noRuntime.enabled, false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /no global WebSocket/);
  assert.deepEqual(noRuntime.snapshot(0), {
    source: 'tradingview-quote',
    state: 'disabled',
    reason: null,
    pausedUntil: null,
    failures: 0,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null,
    contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
  });
  await assert.rejects(
    noRuntime.fetchQuotes(['NASDAQ:AAPL'], neverAborted, async () => {}),
    /disabled/,
  );
  const off = createHarness(createTradingView(), { enabled: false });
  assert.equal(off.client.enabled, false);
  assert.equal(off.client.isAvailable(0), false);
  assert.equal(off.warnings.length, 0);
  // Node 22 has the global WebSocket the production factory wraps.
  assert.equal(typeof createNodeQuoteSocket, 'function');
});

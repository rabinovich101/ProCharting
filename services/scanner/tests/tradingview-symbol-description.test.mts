import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { TradingViewQuoteProfile } from '../../../packages/scanner-core/src/financials/document.ts';
import {
  readTradingViewSymbolDescription,
  readTradingViewSymbolDescriptionAnswer,
  withSymbolDescription,
} from '../../../packages/scanner-core/src/financials/read-tradingview-symbol-description.ts';
import {
  buildSymbolDescriptionUrl,
  SYMBOL_DESCRIPTION_MAX_BODY_CHARS,
  SYMBOL_DESCRIPTION_SPACING_MS,
  TradingViewSymbolDescriptionClient,
} from '../src/tradingview-symbol-description.ts';

/**
 * TradingView's symbol description: the flattener over the captured answers and hostile shapes,
 * the profile merge, and the client's request, spacing, timeout and failures.
 */

interface CapturedAnswer {
  ticker: string;
  status: number;
  body: unknown;
  flattenedLength: number | null;
}

const capture = JSON.parse(
  readFileSync(
    new URL('./fixtures/financials/tradingview-symbol-descriptions.json', import.meta.url),
    'utf8',
  ),
) as { request: { headers: Record<string, string> }; answers: CapturedAnswer[] };

const readCaptured = (ticker: string): CapturedAnswer => {
  const answer = capture.answers.find((entry) => entry.ticker === ticker);
  assert.ok(answer, ticker);
  return answer;
};

const root = (...children: unknown[]) => ({ type: 'root', children });

// ---------------------------------------------------------------------------------------------
// The flattener
// ---------------------------------------------------------------------------------------------

test('every captured answer flattens to the text length its page shows', () => {
  assert.equal(capture.answers.length, 18);
  for (const answer of capture.answers) {
    const text = readTradingViewSymbolDescription(answer.body);
    assert.equal(text?.length ?? null, answer.flattenedLength, answer.ticker);
  }
  // The chart's About measured 793 (KO) and 1540 (JPM) characters.
  assert.equal(readCaptured('NYSE:KO').flattenedLength, 793);
  assert.equal(readCaptured('NYSE:JPM').flattenedLength, 1540);
  // An unknown symbol answers 404 `{code, detail}`: no text.
  assert.equal(readCaptured('NASDAQ:ZZZZQX').status, 404);
  assert.equal(readTradingViewSymbolDescription(readCaptured('NASDAQ:ZZZZQX').body), null);
});

test('nested nodes: bold text inline, a link as its text, line breaks as \\n', () => {
  assert.equal(
    readTradingViewSymbolDescription(
      root(
        'Coca',
        { type: 'b', children: ['-Cola'] },
        ' sells drinks.\r\n\r\nSee ',
        {
          type: 'url',
          params: { url: 'https://www.tradingview.com/symbols/NYSE-KO/', linkText: 'KO' },
        },
        ' and\rmore ',
        { type: 'b', children: [{ type: 'url', params: { linkText: 'nested' } }] },
        '.',
      ),
    ),
    'Coca-Cola sells drinks.\n\nSee KO and\nmore nested.',
  );
  // TVC:DXY, the one captured answer with nested nodes: 7 line breaks, 6 links, one bold run.
  const dxy = readCaptured('TVC:DXY').body as { children: unknown[] };
  const text = readTradingViewSymbolDescription(dxy);
  assert.equal(text?.split('\n').length, 8);
  const links = dxy.children.filter(
    (child): child is { params: { linkText: string } } =>
      typeof child === 'object' && child !== null && 'params' in child,
  );
  assert.equal(links.length, 6);
  for (const link of links) assert.ok(text?.includes(link.params.linkText));
  assert.ok(!text?.includes('\r'));
});

test('no text: an empty root, blank strings, or leaves that carry none', () => {
  for (const body of [
    root(),
    root('   ', '\r\n', { type: 'b', children: [' '] }),
    root({ type: 'url', params: { url: 'https://example.com/' } }),
    root({ type: 'image' }, 42, null, true),
  ]) {
    assert.equal(readTradingViewSymbolDescription(body), null, JSON.stringify(body));
    // A well-formed root: no text, never unreadable.
    assert.deepEqual(readTradingViewSymbolDescriptionAnswer(body), { text: null });
  }
  assert.equal(readTradingViewSymbolDescription(root('  Text.  ')), 'Text.');
  assert.deepEqual(readTradingViewSymbolDescriptionAnswer(root('  Text.  ')), { text: 'Text.' });
});

test('hostile shapes return null and never throw', () => {
  const nested = (depth: number): unknown =>
    depth === 0 ? 'deep' : { type: 'b', children: [nested(depth - 1)] };
  const cyclic: { type: string; children: unknown[] } = { type: 'b', children: [] };
  cyclic.children.push(cyclic);
  const throwing = {
    type: 'root',
    get children(): unknown[] {
      throw new Error('getter');
    },
  };
  const inherited = Object.assign(Object.create({ children: ['inherited'] }), { type: 'root' });
  const cases: Array<[string, unknown]> = [
    ['null', null],
    ['an array', ['text']],
    ['a string', 'text'],
    ['a number', 7],
    ['a root of another type', { type: 'paragraph', children: ['text'] }],
    ['children that are not an array', { type: 'root', children: 'text' }],
    ['the 404 body', { code: 'not_found', detail: 'Symbol not found' }],
    ['nesting past the depth bound', root(nested(20))],
    ['a cycle', root(cyclic)],
    ['more nodes than the bound', root(...Array.from({ length: 10_001 }, () => 'x'))],
    ['more text than the bound', root('x'.repeat(20_001))],
    ['a children getter that throws', throwing],
    ['children only on the prototype', inherited],
  ];
  for (const [label, body] of cases) {
    assert.equal(readTradingViewSymbolDescription(body), null, label);
    assert.equal(readTradingViewSymbolDescriptionAnswer(body), 'unreadable', label);
  }
  // Inside the bounds the same shapes are read.
  assert.equal(readTradingViewSymbolDescription(root(nested(10))), 'deep');
  assert.equal(readTradingViewSymbolDescription(root('x'.repeat(20_000)))?.length, 20_000);
  // A link text that is not a string, or a linkText inherited from the prototype, is skipped.
  assert.equal(
    readTradingViewSymbolDescription(
      root(
        'A',
        { type: 'url', params: { linkText: 7 } },
        { type: 'url', params: Object.create({ linkText: 'proto' }) },
        'B',
      ),
    ),
    'AB',
  );
});

// ---------------------------------------------------------------------------------------------
// The profile merge
// ---------------------------------------------------------------------------------------------

const quoteProfile = (
  overrides: Partial<TradingViewQuoteProfile> = {},
): TradingViewQuoteProfile => ({
  status: 'ok',
  ceo: 'Jane Doe',
  founded: 1886,
  website: 'https://www.example.com/',
  about: 'The quote text.',
  ...overrides,
});

test('the symbol description becomes the About; the quote text stays when there is none', () => {
  const described = withSymbolDescription(quoteProfile(), 'The chart text.');
  assert.deepEqual(described, {
    ...quoteProfile(),
    about: 'The chart text.',
    aboutSource: 'symbol-description',
  });
  // The interface's key order, so the change-only hash depends only on the values.
  assert.deepEqual(Object.keys(described), [
    'status',
    'ceo',
    'founded',
    'website',
    'about',
    'aboutSource',
  ]);
  assert.deepEqual(withSymbolDescription(quoteProfile(), null), {
    ...quoteProfile(),
    aboutSource: 'quote',
  });
  // The status is judged on the text kept.
  const noQuoteText = quoteProfile({ status: 'none', about: null });
  assert.deepEqual(withSymbolDescription(noQuoteText, 'The chart text.'), {
    ...noQuoteText,
    status: 'ok',
    about: 'The chart text.',
    aboutSource: 'symbol-description',
  });
  const absent = quoteProfile({
    status: 'absent',
    ceo: null,
    founded: null,
    website: null,
    about: null,
  });
  assert.equal(withSymbolDescription(absent, null), absent);
});

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

interface RecordedCall {
  url: string;
  headers: Headers;
}

const createClient = (
  respond: (url: string, signal: AbortSignal) => Response | Promise<Response>,
  options: { timeoutMs?: number } = {},
) => {
  let nowMs = Date.parse('2026-10-12T12:00:00Z');
  const sleeps: number[] = [];
  const calls: RecordedCall[] = [];
  const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers) });
    return respond(String(input), init!.signal!);
  }) as typeof fetch;
  const client = new TradingViewSymbolDescriptionClient({
    fetch: fetchStub,
    now: () => nowMs,
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      sleeps.push(ms);
      nowMs += ms;
    },
    timeoutMs: options.timeoutMs,
  });
  return { client, calls, sleeps };
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Resolves only when `signal` aborts, then rejects as fetch does. */
const hang = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

test('the request: one GET per ticker with a User-Agent and nothing else of the browser', async () => {
  assert.equal(
    buildSymbolDescriptionUrl('NYSE:BRK.B'),
    'https://www.tradingview.com/api/v1/symbol-ast-description/?symbol=NYSE%3ABRK.B',
  );
  const answers = new Map(capture.answers.map((answer) => [answer.ticker, answer]));
  const { client, calls } = createClient((url) => {
    const ticker = new URL(url).searchParams.get('symbol')!;
    const answer = answers.get(ticker)!;
    return jsonResponse(answer.body, answer.status);
  });
  const signal = new AbortController().signal;
  for (const answer of capture.answers) {
    const text = await client.fetchDescription(answer.ticker, signal);
    assert.equal(text?.length ?? null, answer.flattenedLength, answer.ticker);
  }
  assert.equal(calls.length, capture.answers.length);
  for (const call of calls) {
    assert.equal(call.headers.get('user-agent'), capture.request.headers['user-agent']);
    assert.equal(call.headers.get('accept'), 'application/json');
    for (const header of ['origin', 'referer', 'cookie'])
      assert.equal(call.headers.get(header), null);
  }
});

test('calls start 250 ms apart', async () => {
  const { client, sleeps } = createClient(() => jsonResponse(root('Text.')));
  const signal = new AbortController().signal;
  await client.fetchDescription('NYSE:KO', signal);
  await client.fetchDescription('NYSE:JPM', signal);
  await client.fetchDescription('NYSE:XOM', signal);
  assert.deepEqual(sleeps, [SYMBOL_DESCRIPTION_SPACING_MS, SYMBOL_DESCRIPTION_SPACING_MS]);
});

test('a request or a body that outlasts the timeout fails', async () => {
  const signal = new AbortController().signal;
  const silent = createClient((_url, requestSignal) => hang(requestSignal), { timeoutMs: 20 });
  await assert.rejects(silent.client.fetchDescription('NYSE:KO', signal), /timed out after 20 ms/);
  // The timer stays armed through the body read.
  const slowBody = createClient(
    (_url, requestSignal) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"type":"root",'));
            requestSignal.addEventListener('abort', () => controller.error(requestSignal.reason));
          },
        }),
        { status: 200 },
      ),
    { timeoutMs: 20 },
  );
  await assert.rejects(
    slowBody.client.fetchDescription('NYSE:KO', signal),
    /timed out after 20 ms/,
  );
});

test('a status other than 200 or 404, and an unreadable body, fail; a 404 or an empty root is no text', async () => {
  const signal = new AbortController().signal;
  for (const status of [403, 429, 500, 503, 204]) {
    const { client } = createClient(() => new Response(null, { status }));
    await assert.rejects(client.fetchDescription('NYSE:KO', signal), new RegExp(`HTTP ${status}`));
  }
  const notFound = createClient(() => jsonResponse({ code: 'not_found' }, 404));
  assert.equal(await notFound.client.fetchDescription('NASDAQ:ZZZZQX', signal), null);
  const html = createClient(() => new Response('<html></html>', { status: 200 }));
  await assert.rejects(html.client.fetchDescription('NYSE:KO', signal), /not JSON/);
  const oversized = createClient(
    () => new Response(`"${'x'.repeat(SYMBOL_DESCRIPTION_MAX_BODY_CHARS)}"`, { status: 200 }),
  );
  await assert.rejects(oversized.client.fetchDescription('NYSE:KO', signal), /over 64000/);
  const network = createClient(() => Promise.reject(new TypeError('fetch failed')));
  await assert.rejects(network.client.fetchDescription('NYSE:KO', signal), /fetch failed/);
  // A body that is JSON but not a root, or a root past a bound, is a failure, not no text: the
  // quote step then keeps a stored symbol description.
  const other = createClient(() => jsonResponse({ type: 'paragraph' }));
  await assert.rejects(other.client.fetchDescription('NYSE:KO', signal), /not a readable root/);
  const overlong = createClient(() => jsonResponse(root('x'.repeat(20_001))));
  await assert.rejects(overlong.client.fetchDescription('NYSE:KO', signal), /not a readable root/);
  // Only a root with no text is no text.
  const empty = createClient(() => jsonResponse(root()));
  assert.equal(await empty.client.fetchDescription('NYSE:KO', signal), null);
});

test('an abort rejects with its reason, before or during the request', async () => {
  const before = new AbortController();
  before.abort(new Error('stopped before'));
  const unused = createClient(() => assert.fail('nothing is fetched after an abort'));
  await assert.rejects(unused.client.fetchDescription('NYSE:KO', before.signal), /stopped before/);
  const during = new AbortController();
  const { client } = createClient((_url, requestSignal) => {
    setImmediate(() => during.abort(new Error('stopped during')));
    return hang(requestSignal);
  });
  await assert.rejects(client.fetchDescription('NYSE:KO', during.signal), /stopped during/);
});

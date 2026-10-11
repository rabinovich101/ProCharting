import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  decodeQuoteFrames,
  encodeQuoteFrame,
  isQuoteHeartbeat,
  QuoteFrameError,
} from '../src/tradingview-quote-frames.ts';

/** The live session of 2026-10-11 (`provenance` in the file). */
const capture = JSON.parse(
  readFileSync(
    new URL('./fixtures/financials/tradingview-quote-frames.json', import.meta.url),
    'utf8',
  ),
) as { timeline: { dir: 'in' | 'out'; text: string }[] };

const received = capture.timeline.filter((entry) => entry.dir === 'in').map((entry) => entry.text);
/** The message carrying most frames: several symbols' `qsd` and `quote_completed`. */
const largestMessage = received.reduce((largest, text) =>
  text.length > largest.length ? text : largest,
);

test('a frame declares its payload length and carries the payload untouched', () => {
  assert.equal(encodeQuoteFrame('~h~1'), '~m~4~m~~h~1');
  const payload = JSON.stringify({ m: 'set_auth_token', p: ['unauthorized_user_token'] });
  assert.equal(encodeQuoteFrame(payload), `~m~${payload.length}~m~${payload}`);
  assert.deepEqual(decodeQuoteFrames(encodeQuoteFrame(payload)), { frames: [payload], rest: '' });
});

test('one message holds several frames; decoding then re-encoding gives the message back', () => {
  const { frames, rest } = decodeQuoteFrames(largestMessage);
  assert.equal(rest, '');
  assert.ok(frames.length >= 10, `only ${frames.length} frames`);
  assert.equal(frames.map(encodeQuoteFrame).join(''), largestMessage);
  for (const frame of frames) {
    const message = JSON.parse(frame) as { m: string };
    assert.ok(['qsd', 'quote_completed'].includes(message.m), message.m);
  }
});

test('every received message of the capture decodes completely', () => {
  let frameCount = 0;
  for (const text of received) {
    const { frames, rest } = decodeQuoteFrames(text);
    assert.equal(rest, '');
    frameCount += frames.length;
  }
  // Greeting, 14 tickers: 13 with two `qsd` and a completion, ZZZZQX with one error `qsd`.
  assert.equal(frameCount, 1 + 13 * 3 + 1);
});

test('the declared length counts UTF-16 code units, not UTF-8 bytes', () => {
  // TWSE:2330's `local_description` 台積電: TradingView declared 471 for a 471-character, 477-byte frame.
  const payload = JSON.stringify({ m: 'qsd', p: ['qs_x', { n: 'TWSE:2330', v: { d: '台積電' } }] });
  assert.equal(Buffer.byteLength(payload) - payload.length, 6);
  const astral = JSON.stringify({ d: '𝔸' });
  assert.equal(encodeQuoteFrame(astral), `~m~${astral.length}~m~${astral}`);
  assert.equal(astral.length, 10, 'a surrogate pair counts two');
  const text = encodeQuoteFrame(payload) + encodeQuoteFrame(astral) + encodeQuoteFrame('~h~3');
  assert.deepEqual(decodeQuoteFrames(text), { frames: [payload, astral, '~h~3'], rest: '' });
});

test('a frame split across messages is completed by the next one, wherever the cut falls', () => {
  const whole = decodeQuoteFrames(largestMessage).frames;
  const firstFrameLength = encodeQuoteFrame(whole[0]).length;
  // Inside the first header's marker, inside its digits, right after the header, mid-payload,
  // on a frame boundary, inside a later header.
  for (const cut of [1, 2, 4, 6, 9, 500, firstFrameLength, firstFrameLength + 3]) {
    const first = decodeQuoteFrames(largestMessage.slice(0, cut));
    const second = decodeQuoteFrames(first.rest + largestMessage.slice(cut));
    assert.equal(second.rest, '', `cut at ${cut}`);
    assert.deepEqual([...first.frames, ...second.frames], whole, `cut at ${cut}`);
  }
  for (const partial of ['~', '~m', '~m~', '~m~12', '~m~12~', '~m~12~m', '~m~12~m~{"m"']) {
    assert.deepEqual(decodeQuoteFrames(partial), { frames: [], rest: partial }, partial);
  }
});

test('the heartbeat is recognised and echoed framed', () => {
  assert.equal(isQuoteHeartbeat('~h~1'), true);
  assert.equal(isQuoteHeartbeat('~h~124'), true);
  assert.equal(isQuoteHeartbeat('~h~'), false);
  assert.equal(isQuoteHeartbeat('{"m":"qsd"}'), false);
  const { frames } = decodeQuoteFrames('~m~4~m~~h~7');
  assert.deepEqual(frames, ['~h~7']);
  assert.equal(encodeQuoteFrame(frames[0]), '~m~4~m~~h~7');
});

test('an oversize declared length fails at once, before its payload arrives', () => {
  assert.throws(
    () => decodeQuoteFrames('~m~2000001~m~{"m":"qsd"', 2_000_000),
    (error: unknown) => error instanceof QuoteFrameError && /2000001/.test(error.message),
  );
  // Under the limit the same header is just an unfinished frame.
  assert.equal(decodeQuoteFrames('~m~2000000~m~{"m":"qsd"', 2_000_000).frames.length, 0);
});

test('text that is not framing fails', () => {
  for (const text of ['hello', '{"m":"qsd"}', '~m~x~m~', '~h~1', '~m~4~m~~h~1garbage']) {
    assert.throws(() => decodeQuoteFrames(text), QuoteFrameError, text);
  }
});

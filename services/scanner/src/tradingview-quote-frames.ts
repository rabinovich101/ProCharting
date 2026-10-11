/**
 * The framing of TradingView's quote websocket (`data.tradingview.com/socket.io/websocket`): every
 * payload travels as `~m~<length>~m~<payload>`, several to one websocket message, and the length
 * counts UTF-16 code units, which is JavaScript's `string.length` (the frame carrying 台積電 declares
 * 471: 471 characters, 477 UTF-8 bytes). The server's heartbeat is the payload `~h~<n>`, which the
 * client echoes framed. Pure functions; `tradingview-quote.ts` owns the socket.
 */

const FRAME_HEADER = /~m~(\d+)~m~/y;
/** What a header cut short by the end of a message can look like: `~`, `~m~12`, `~m~12~m`. */
const PARTIAL_FRAME_HEADER = /^~(?:m(?:~(?:\d+(?:~m?)?)?)?)?$/;
const HEARTBEAT = /^~h~\d+$/;

/** The text is not TradingView's framing, or declares a frame over the caller's limit. */
export class QuoteFrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuoteFrameError';
  }
}

export interface DecodedQuoteFrames {
  /** Complete payloads, in order. */
  frames: string[];
  /** An unfinished frame at the end, to prepend to the next message. */
  rest: string;
}

export const encodeQuoteFrame = (payload: string): string => `~m~${payload.length}~m~${payload}`;

/** A server heartbeat payload (`~h~12`), echoed back as `encodeQuoteFrame(payload)`. */
export const isQuoteHeartbeat = (payload: string): boolean => HEARTBEAT.test(payload);

/**
 * Splits `buffer` (the previous `rest` plus a new message) into payloads.
 * @throws QuoteFrameError when the text is not frames, or a frame declares more than
 *   `maxFrameLength` characters: an oversized answer fails before the rest of it arrives.
 */
export const decodeQuoteFrames = (
  buffer: string,
  maxFrameLength = Number.POSITIVE_INFINITY,
): DecodedQuoteFrames => {
  const frames: string[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    FRAME_HEADER.lastIndex = offset;
    const header = buffer.match(FRAME_HEADER);
    if (header === null) {
      const tail = buffer.slice(offset);
      if (PARTIAL_FRAME_HEADER.test(tail)) return { frames, rest: tail };
      throw new QuoteFrameError(`Not a TradingView frame: ${JSON.stringify(tail.slice(0, 40))}.`);
    }
    const length = Number(header[1]);
    if (length > maxFrameLength) {
      throw new QuoteFrameError(
        `A TradingView frame declares ${length} characters, over the ${maxFrameLength} limit.`,
      );
    }
    const start = offset + header[0].length;
    if (start + length > buffer.length) return { frames, rest: buffer.slice(offset) };
    frames.push(buffer.slice(start, start + length));
    offset = start + length;
  }
  return { frames, rest: '' };
};

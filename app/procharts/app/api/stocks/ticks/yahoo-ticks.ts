import { logProjectEvent } from '@/lib/project-logger';
import type { StockTick } from '@/lib/stock-ticks';

// Undocumented, and no right to redistribute it is verified: nothing opens it while the switch in
// ./enabled.ts is off.
const YAHOO_SOCKET_URL = 'wss://streamer.finance.yahoo.com/?version=2';
// Trades around the clock, about every 5s. Stocks are silent for whole nights and weekends, so
// only this symbol can tell a dead socket from a closed market.
const KEEPALIVE_ID = 'BTC-USD';
export const YAHOO_SILENCE_MS = 60_000;
// Undocumented socket: the yfinance client repeats its subscription every 15s, so this one does.
export const YAHOO_RESUBSCRIBE_MS = 15_000;
/** Keeps the socket over a page reload instead of closing and opening it. */
export const YAHOO_LINGER_MS = 30_000;
const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 60_000;
/** A dead provider is reported once per outage, at this failed attempt in a row. */
const REPORTED_ATTEMPT = 4;
/** A connection that lasted this long was a good one; a shorter one keeps the backoff growing. */
export const YAHOO_STABLE_MS = 30_000;
/** Ceiling for the whole process; a symbol past it waits for room and keeps its poll. */
export const MAX_UPSTREAM_SYMBOLS = 1_000;
/** What one account may take of it, over all its streams: a full list and some of another. */
export const MAX_SYMBOLS_PER_VIEWER = 300;
/** A trade dated further ahead than this would outrank every real one after it. */
const MAX_TRADE_LEAD_MS = 60_000;

// Yahoo's MarketHoursType. 3 and up are overnight venues, which no column shows.
const SESSIONS: readonly StockTick['session'][] = ['pre', 'regular', 'post'];

// The app keeps class shares as `BRK.B` and units as `AAC.U`; Yahoo streams `BRK-B` and `AAC-UN`.
// The other single letters are its exchange suffixes (`VOD.L`, `LI.V`), spelled the same here.
const CLASS_SHARE_PATTERN = /^([A-Z]{1,5})\.([A-EG-KM-SUW-Z])$/;
export const toYahooTickId = (symbol: string): string => {
  const match = symbol.match(CLASS_SHARE_PATTERN);
  if (!match) return symbol;
  return `${match[1]}-${match[2] === 'U' ? 'UN' : match[2]}`;
};

interface YahooTick extends Omit<StockTick, 'symbol'> {
  id: string;
}

/**
 * Reads the four fields a tick needs (1 id, 2 price, 3 time, 7 market hours) out of Yahoo's
 * protobuf `PricingData`. Returns null for a message without a usable price.
 */
export const decodeYahooTick = (base64: string): YahooTick | null => {
  const bytes = Buffer.from(base64, 'base64');
  let offset = 0;
  // Multiplies instead of shifting: the time is a 42-bit integer.
  const readVarint = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = bytes.readUInt8(offset);
      offset += 1;
      value += (byte & 127) * scale;
      if (byte < 128) return value;
      scale *= 128;
    }
  };

  let id = '';
  let price = Number.NaN;
  let time = Number.NaN;
  // Protobuf leaves a zero out, and zero is the pre-market.
  let marketHours = 0;
  try {
    while (offset < bytes.length) {
      const key = readVarint();
      const field = Math.floor(key / 8);
      const wireType = key % 8;
      if (wireType === 0) {
        const value = readVarint();
        // Zigzag encoding; a trade time is never negative.
        if (field === 3) time = value / 2;
        if (field === 7) marketHours = value;
      } else if (wireType === 1) {
        offset += 8;
      } else if (wireType === 2) {
        const length = readVarint();
        if (field === 1) id = bytes.toString('utf8', offset, offset + length);
        offset += length;
      } else if (wireType === 5) {
        // A float32 holds seven digits; the rest is conversion noise (46867.6015625).
        if (field === 2) price = Number(bytes.readFloatLE(offset).toPrecision(7));
        offset += 4;
      } else {
        return null;
      }
    }
  } catch {
    return null;
  }

  const session = SESSIONS[marketHours];
  return id && session && Number.isFinite(price) && price !== 0 && Number.isInteger(time)
    ? { id, price, time, session }
    : null;
};

interface YahooSocket {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

interface Subscriber {
  symbol: string;
  onTick: (tick: StockTick) => void;
}

/** One account's streams in this process. */
interface Viewer {
  /** How many of its streams ask for each id. */
  idCounts: Map<string, number>;
  /** Past the account's allowance: admitted when another of its streams closes. */
  waiting: Set<Subscriber>;
}

const readPricing = (raw: unknown): YahooTick | null => {
  if (typeof raw !== 'string') return null;
  try {
    const message: unknown = JSON.parse(raw);
    return typeof message === 'object' &&
      message !== null &&
      'message' in message &&
      typeof message.message === 'string'
      ? decodeYahooTick(message.message)
      : null;
  } catch {
    return null;
  }
};

/**
 * One Yahoo quote socket for every viewer in this process: it asks for the union of their
 * symbols, and is open only while somebody is watching.
 */
export const createYahooTickHub = ({
  socketFactory = () => new WebSocket(YAHOO_SOCKET_URL) as unknown as YahooSocket,
  random = Math.random,
}: { socketFactory?: () => YahooSocket; random?: () => number } = {}) => {
  // In order of arrival: the first MAX_UPSTREAM_SYMBOLS are asked for, the rest wait.
  const subscribersById = new Map<string, Set<Subscriber>>();
  const viewers = new Map<string, Viewer>();
  let openedAt = 0;
  let isFullReported = false;
  let socket: YahooSocket | null = null;
  let isOpen = false;
  let attempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let lingerTimer: ReturnType<typeof setTimeout> | undefined;
  let resubscribeTimer: ReturnType<typeof setInterval> | undefined;

  const send = (action: 'subscribe' | 'unsubscribe', ids: string[]) => {
    if (socket && isOpen && ids.length > 0) socket.send(JSON.stringify({ [action]: ids }));
  };
  const subscribeAll = () =>
    send('subscribe', [
      KEEPALIVE_ID,
      ...Array.from(subscribersById.keys()).slice(0, MAX_UPSTREAM_SYMBOLS),
    ]);

  const closeSocket = () => {
    clearTimeout(reconnectTimer);
    clearTimeout(silenceTimer);
    clearInterval(resubscribeTimer);
    reconnectTimer = undefined;
    isOpen = false;
    const closing = socket;
    socket = null;
    if (!closing) return;
    closing.onopen = closing.onmessage = closing.onclose = null;
    // A socket closed while connecting still reports an error; nobody is left to hear it.
    closing.onerror = () => {};
    closing.close();
  };

  const reconnect = () => {
    closeSocket();
    attempt += 1;
    if (attempt === REPORTED_ATTEMPT) {
      logProjectEvent('warn', 'stock_ticks_unavailable', 'Yahoo quote socket keeps failing.', {
        attempts: attempt,
        symbols: subscribersById.size,
      });
    }
    const delay = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** (attempt - 1));
    reconnectTimer = setTimeout(connect, delay * (0.8 + random() * 0.4));
  };

  const watchSilence = () => {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(reconnect, YAHOO_SILENCE_MS);
  };

  function connect() {
    reconnectTimer = undefined;
    let opened: YahooSocket;
    try {
      opened = socketFactory();
    } catch {
      reconnect();
      return;
    }
    socket = opened;
    opened.onopen = () => {
      isOpen = true;
      openedAt = Date.now();
      subscribeAll();
      resubscribeTimer = setInterval(subscribeAll, YAHOO_RESUBSCRIBE_MS);
    };
    opened.onmessage = ({ data }) => {
      const tick = readPricing(data);
      if (!tick) return;
      if (Date.now() - openedAt >= YAHOO_STABLE_MS) attempt = 0;
      watchSilence();
      const { id, ...trade } = tick;
      if (trade.time > Date.now() + MAX_TRADE_LEAD_MS) return;
      for (const { symbol, onTick } of subscribersById.get(id) ?? []) onTick({ symbol, ...trade });
    };
    opened.onclose = reconnect;
    opened.onerror = reconnect;
    watchSilence();
  }

  /** Registers the waiting subscribers the allowance has room for; returns the ids new to us. */
  const admit = ({ idCounts, waiting }: Viewer): string[] => {
    const added: string[] = [];
    for (const subscriber of waiting) {
      const id = toYahooTickId(subscriber.symbol);
      const idCount = idCounts.get(id) ?? 0;
      if (idCount === 0 && idCounts.size >= MAX_SYMBOLS_PER_VIEWER) continue;
      waiting.delete(subscriber);
      idCounts.set(id, idCount + 1);
      const subscribers = subscribersById.get(id);
      if (subscribers) {
        subscribers.add(subscriber);
        continue;
      }
      subscribersById.set(id, new Set([subscriber]));
      if (subscribersById.size <= MAX_UPSTREAM_SYMBOLS) added.push(id);
    }
    if (subscribersById.size > MAX_UPSTREAM_SYMBOLS && !isFullReported) {
      isFullReported = true;
      logProjectEvent('warn', 'stock_ticks_full', 'More symbols are watched than are streamed.', {
        limit: MAX_UPSTREAM_SYMBOLS,
      });
    }
    return added;
  };

  /**
   * Calls `onTick` for every trade in `symbols` until the returned function is called.
   *
   * @param account Its streams share one allowance of symbols.
   */
  const subscribe = (
    account: string,
    symbols: readonly string[],
    onTick: (tick: StockTick) => void,
  ) => {
    clearTimeout(lingerTimer);
    const viewer = viewers.get(account) ?? { idCounts: new Map(), waiting: new Set() };
    viewers.set(account, viewer);
    const { idCounts, waiting } = viewer;
    const own = symbols.map((symbol): Subscriber => ({ symbol, onTick }));
    for (const subscriber of own) waiting.add(subscriber);
    const added = admit(viewer);
    if (!socket && reconnectTimer === undefined) connect();
    else send('subscribe', added);

    return () => {
      const removed: string[] = [];
      for (const subscriber of own.splice(0)) {
        if (waiting.delete(subscriber)) continue;
        const id = toYahooTickId(subscriber.symbol);
        const idCount = idCounts.get(id) ?? 0;
        if (idCount > 1) idCounts.set(id, idCount - 1);
        else idCounts.delete(id);
        const subscribers = subscribersById.get(id);
        subscribers?.delete(subscriber);
        if (subscribers?.size !== 0) continue;
        subscribersById.delete(id);
        if (id !== KEEPALIVE_ID) removed.push(id);
      }
      send('unsubscribe', removed);
      // The next repeat of the subscription asks for what this lets in.
      admit(viewer);
      if (idCounts.size === 0 && viewers.get(account) === viewer) viewers.delete(account);
      if (subscribersById.size > 0) return;
      isFullReported = false;
      clearTimeout(lingerTimer);
      lingerTimer = setTimeout(() => {
        attempt = 0;
        closeSocket();
      }, YAHOO_LINGER_MS);
    };
  };

  return { subscribe };
};

export const yahooTickHub = createYahooTickHub();

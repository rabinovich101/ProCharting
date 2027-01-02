import type { WatchlistQuote } from '../types/watchlist';
import {
  DEFAULT_ACTIVITY_TIMEOUT_MS,
  DEFAULT_BYBIT_HEARTBEAT_MS,
  VENUE_CONFIGS,
  type CryptoWebSocketLike,
  type CryptoWebSocketVenue,
} from './crypto-websocket-coordinator.ts';

const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 30_000;
/** Binance closes a connection that sends more than 5 messages a second or holds 1024 streams. */
const BINANCE_STREAMS_PER_MESSAGE = 250;
const BINANCE_MAX_STREAMS = 1_000;

export interface CryptoTickerStreamOptions {
  venue: CryptoWebSocketVenue;
  /** Bare venue symbols, such as `BTCUSDT`. */
  tickers: readonly string[];
  onQuote: (ticker: string, quote: WatchlistQuote) => void;
  socketFactory?: (url: string) => CryptoWebSocketLike;
  random?: () => number;
}

type Payload = Record<string, unknown>;

const isRecord = (value: unknown): value is Payload =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseRecord = (raw: unknown): Payload | null => {
  if (typeof raw !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/** NaN for anything but a finite number: `1e999` parses to Infinity. */
const toNumber = (value: unknown) => {
  const parsed = typeof value === 'string' && value !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NaN;
};

/** A quote needs a price and its 24h change; the other figures print as a dash when missing. */
const checkQuote = (quote: WatchlistQuote): WatchlistQuote | null =>
  quote.last > 0 && Number.isFinite(quote.change) && Number.isFinite(quote.changePercent)
    ? quote
    : null;

const readBinanceQuote = (data: Payload) =>
  checkQuote({
    last: toNumber(data.c),
    change: toNumber(data.p),
    changePercent: toNumber(data.P),
    high: toNumber(data.h),
    low: toNumber(data.l),
    volume: toNumber(data.v),
    quoteVolume: toNumber(data.q),
  });

// Bybit gives the price 24h ago and a fraction, as in /api/crypto/quotes.
const readBybitQuote = (data: Payload) =>
  checkQuote({
    last: toNumber(data.lastPrice),
    change: toNumber(data.lastPrice) - toNumber(data.prevPrice24h),
    changePercent: toNumber(data.price24hPcnt) * 100,
    high: toNumber(data.highPrice24h),
    low: toNumber(data.lowPrice24h),
    volume: toNumber(data.volume24h),
    quoteVolume: toNumber(data.turnover24h),
  });

/** Keeps one venue's 24h tickers streaming until the returned function is called. */
export const startCryptoTickerStream = ({
  venue,
  tickers,
  onQuote,
  socketFactory = (url) => new WebSocket(url) as unknown as CryptoWebSocketLike,
  random = Math.random,
}: CryptoTickerStreamOptions): (() => void) => {
  const { url, protocol } = VENUE_CONFIGS[venue];
  const wanted = new Set(tickers);
  // A Bybit delta carries only the fields that changed.
  const bybitTickers = new Map<string, Payload>();
  let socket: CryptoWebSocketLike | null = null;
  let attempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const closeSocket = () => {
    clearTimeout(silenceTimer);
    clearInterval(heartbeat);
    bybitTickers.clear();
    const closing = socket;
    socket = null;
    if (!closing) return;
    closing.onopen = closing.onclose = closing.onerror = closing.onmessage = null;
    closing.close();
  };

  const reconnect = () => {
    closeSocket();
    const delay = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** attempt);
    attempt = Math.min(attempt + 1, 5);
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, delay * (0.8 + random() * 0.4));
  };

  const watchSilence = () => {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(reconnect, DEFAULT_ACTIVITY_TIMEOUT_MS);
  };

  const subscribe = (target: CryptoWebSocketLike) => {
    if (protocol === 'bybit') {
      // One request per symbol: Bybit refuses a whole request over one symbol it does not list.
      for (const ticker of tickers) {
        target.send(JSON.stringify({ op: 'subscribe', args: [`tickers.${ticker}`] }));
      }
      heartbeat = setInterval(
        () => target.send(JSON.stringify({ op: 'ping' })),
        DEFAULT_BYBIT_HEARTBEAT_MS,
      );
      return;
    }
    const streams = tickers
      .slice(0, BINANCE_MAX_STREAMS)
      .map((ticker) => `${ticker.toLowerCase()}@ticker`);
    for (let start = 0; start < streams.length; start += BINANCE_STREAMS_PER_MESSAGE) {
      const params = streams.slice(start, start + BINANCE_STREAMS_PER_MESSAGE);
      target.send(JSON.stringify({ method: 'SUBSCRIBE', params, id: start + 1 }));
    }
  };

  const handleMessage = (raw: unknown) => {
    watchSilence();
    const message = parseRecord(raw);
    if (!message) return;

    let ticker: unknown;
    let quote: WatchlistQuote | null;
    if (protocol === 'binance') {
      if (message.e !== '24hrTicker') return;
      ticker = message.s;
      quote = readBinanceQuote(message);
    } else {
      if (!isRecord(message.data)) return;
      ticker = message.data.symbol;
      if (typeof ticker !== 'string') return;
      const merged =
        message.type === 'delta'
          ? { ...bybitTickers.get(ticker), ...message.data }
          : message.data;
      bybitTickers.set(ticker, merged);
      quote = readBybitQuote(merged);
    }
    if (typeof ticker !== 'string' || !wanted.has(ticker) || !quote) return;
    attempt = 0;
    onQuote(ticker, quote);
  };

  function connect() {
    let opened: CryptoWebSocketLike;
    try {
      opened = socketFactory(url);
    } catch {
      reconnect();
      return;
    }
    socket = opened;
    opened.onopen = () => subscribe(opened);
    opened.onmessage = (event) => handleMessage(event.data);
    opened.onclose = reconnect;
    opened.onerror = reconnect;
    watchSilence();
  }

  connect();
  return () => {
    clearTimeout(reconnectTimer);
    closeSocket();
  };
};

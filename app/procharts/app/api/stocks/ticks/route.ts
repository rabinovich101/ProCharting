import { readBearerToken, verifyAccountBearerToken } from '@/lib/account-bearer-auth';
import { apiErrorResponse } from '@/lib/api-error';
import { distributedAdmission } from '@/lib/distributed-admission';
import { createTradeSequence, MAX_TICK_SYMBOLS, type StockTick } from '@/lib/stock-ticks';
import { isValidStockSymbol, normalizeStockSymbol } from '../_lib';
import { areStockTicksEnabled } from './enabled';
import { yahooTickHub } from './yahoo-ticks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 20_000;
// Limits are per account, not per address: only signed-in watchlists stream, and a deployment
// without a trusted proxy header knows no client address to count by.
const MAX_CONCURRENT_STREAMS_PER_USER = 6;
const MAX_STREAM_OPENS_PER_WINDOW = 60;
const STREAM_RATE_WINDOW_MS = 60_000;
// Survives two missed heartbeats, so a process that dies frees its callers' slots in a minute.
const STREAM_LEASE_TTL_MS = 3 * HEARTBEAT_MS;
const MAX_STREAM_DURATION_MS = 14 * 60_000;
/** Ceiling for the whole process, whoever asks; the poll serves a viewer past it. */
const MAX_STREAMS_PER_PROCESS = 500;
/** A busy stock trades many times a second; the list repaints at most four. */
const FLUSH_MS = 250;

let openStreams = 0;

const refuse = (message: string, status: number, retryAfterSeconds?: number) =>
  apiErrorResponse(message, status, {
    headers: {
      'Cache-Control': 'private, no-store',
      ...(retryAfterSeconds === undefined ? {} : { 'Retry-After': String(retryAfterSeconds) }),
    },
  });

export async function GET(request: Request) {
  if (!areStockTicksEnabled()) return refuse('Live stock prices are not available.', 404);

  const symbols = Array.from(
    new Set(
      (new URL(request.url).searchParams.get('symbols') ?? '')
        .split(',')
        .map(normalizeStockSymbol)
        .filter(isValidStockSymbol),
    ),
  ).slice(0, MAX_TICK_SYMBOLS);
  if (symbols.length === 0) return refuse('Provide symbols as a comma separated list.', 400);

  const token = readBearerToken(request);
  if (!token) return refuse('Log in to stream stock prices.', 401);
  const account = await verifyAccountBearerToken(request, token, 'procharting-stock-ticks');
  if (account.status === 'unauthenticated') {
    return refuse('Your session expired. Log in again to stream stock prices.', 401);
  }
  if (account.status !== 'authenticated') {
    return refuse('Account verification is temporarily unavailable.', 503, 60);
  }

  const admission = await distributedAdmission.acquire({
    group: 'stocks-ticks',
    leaseTtlMs: STREAM_LEASE_TTL_MS,
    rates: [
      {
        identity: account.userId,
        limit: MAX_STREAM_OPENS_PER_WINDOW,
        scope: 'user',
        windowMs: STREAM_RATE_WINDOW_MS,
      },
    ],
    concurrency: [
      { identity: account.userId, limit: MAX_CONCURRENT_STREAMS_PER_USER, scope: 'user' },
    ],
  });
  if (admission.status !== 'acquired') {
    return admission.status === 'denied'
      ? refuse('Too many open price streams. Wait a moment and try again.', 429, 60)
      : refuse('Request protection is temporarily unavailable.', 503, 60);
  }
  // Nothing awaits between this check and the count below, so the ceiling cannot be overrun.
  if (openStreams >= MAX_STREAMS_PER_PROCESS) {
    void admission.release();
    return refuse('Live stock prices are at capacity.', 503, 60);
  }
  openStreams += 1;

  const encoder = new TextEncoder();
  // Regular and extended trades are kept apart: both can fall in one batch around the close, and
  // the first post-market trade must not swallow the last regular one.
  const pending = new Map<string, StockTick>();
  const sequences = new Map<string, ReturnType<typeof createTradeSequence>>();
  let stop = () => {};

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let flushTimer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;

      const flush = () => {
        flushTimer = undefined;
        // A reader that has not taken the last batch gets the newest prices later, not a backlog.
        if ((controller.desiredSize ?? 0) <= 0) {
          flushTimer = setTimeout(flush, FLUSH_MS);
          return;
        }
        const ticks = Array.from(pending.values());
        pending.clear();
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ ticks })}\n\n`));
      };
      const unsubscribe = yahooTickHub.subscribe(account.userId, symbols, (tick) => {
        const key = `${tick.symbol} ${tick.session === 'regular' ? 'regular' : 'extended'}`;
        const sequence = sequences.get(key) ?? createTradeSequence();
        sequences.set(key, sequence);
        if (!sequence.accept(tick)) return;
        pending.set(key, tick);
        flushTimer ??= setTimeout(flush, FLUSH_MS);
      });
      const heartbeatTimer = setInterval(() => {
        // Queueing heartbeats for a reader that stopped reading would grow without end.
        if ((controller.desiredSize ?? 0) > 0) {
          controller.enqueue(encoder.encode(': heartbeat\n\n'));
        }
        void admission.renew();
      }, HEARTBEAT_MS);

      stop = () => {
        if (stopped) return;
        stopped = true;
        openStreams -= 1;
        unsubscribe();
        clearTimeout(flushTimer);
        clearInterval(heartbeatTimer);
        clearTimeout(lifetimeTimer);
        request.signal.removeEventListener('abort', stop);
        try {
          controller.close();
        } catch {
          // A cancelled stream is already closed by the consumer.
        }
        void admission.release();
      };
      const lifetimeTimer = setTimeout(stop, MAX_STREAM_DURATION_MS);
      request.signal.addEventListener('abort', stop, { once: true });
      // Tells the browser the stream works, which a closed market would leave open.
      controller.enqueue(encoder.encode('data: {"ticks":[]}\n\n'));
      if (request.signal.aborted) stop();
    },
    cancel() {
      stop();
    },
  });

  return new Response(body, {
    headers: {
      'Cache-Control': 'private, no-cache, no-transform',
      Connection: 'keep-alive',
      'Content-Type': 'text/event-stream',
      'X-Accel-Buffering': 'no',
    },
  });
}

import { admitAnonymousRequest } from '@/lib/anonymous-rate-limit';
import { apiErrorResponse } from '@/lib/api-error';
import { MAX_TICK_SYMBOLS, type StockTick } from '@/lib/stock-ticks';
import { isValidStockSymbol, normalizeStockSymbol } from '../_lib';
import { yahooTickHub } from './yahoo-ticks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The limits and their reasons are those of the candle relay (../stream/route.ts).
const HEARTBEAT_MS = 20_000;
const MAX_CONCURRENT_STREAMS_PER_IP = 6;
const MAX_STREAM_OPENS_PER_WINDOW = 60;
const STREAM_RATE_WINDOW_MS = 60_000;
const STREAM_LEASE_TTL_MS = 3 * HEARTBEAT_MS;
const MAX_STREAM_DURATION_MS = 14 * 60_000;
/** A busy stock trades many times a second; the list repaints at most four. */
const FLUSH_MS = 250;

export async function GET(request: Request) {
  const symbols = Array.from(
    new Set(
      (new URL(request.url).searchParams.get('symbols') ?? '')
        .split(',')
        .map(normalizeStockSymbol)
        .filter(isValidStockSymbol),
    ),
  ).slice(0, MAX_TICK_SYMBOLS);
  if (symbols.length === 0) {
    return apiErrorResponse('Provide symbols as a comma separated list.', 400);
  }

  const admission = await admitAnonymousRequest(request, {
    concurrencyPerIp: MAX_CONCURRENT_STREAMS_PER_IP,
    group: 'stocks-ticks',
    whenAddressUnknown: 'admit',
    leaseTtlMs: STREAM_LEASE_TTL_MS,
    limit: MAX_STREAM_OPENS_PER_WINDOW,
    windowMs: STREAM_RATE_WINDOW_MS,
  });
  if (admission.status === 'rejected') return admission.response;

  const encoder = new TextEncoder();
  const pending = new Map<string, StockTick>();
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
      const unsubscribe = yahooTickHub.subscribe(symbols, (tick) => {
        pending.set(tick.symbol, tick);
        flushTimer ??= setTimeout(flush, FLUSH_MS);
      });
      const heartbeatTimer = setInterval(() => {
        controller.enqueue(encoder.encode(': heartbeat\n\n'));
        void admission.renew();
      }, HEARTBEAT_MS);

      stop = () => {
        if (stopped) return;
        stopped = true;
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
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Content-Type': 'text/event-stream',
      'X-Accel-Buffering': 'no',
    },
  });
}

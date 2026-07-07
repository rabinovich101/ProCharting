import { NextResponse } from 'next/server';
import { STOCK_SYMBOL_PATTERN, missingAlpacaCredentialsResponseBody } from '../_lib';

// Alpaca's market-data WebSocket requires the account secret key in an auth frame sent
// over the socket itself — that secret must never reach the browser. This route holds the
// authenticated connection server-side (Node's native global WebSocket, no extra
// dependency) and relays parsed bar events down to the browser as Server-Sent Events.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_SYMBOLS = 30;
const HEARTBEAT_MS = 20000;

interface AlpacaWsMessage {
  T?: string;
  msg?: string;
  S?: string;
  o?: number;
  h?: number;
  l?: number;
  c?: number;
  v?: number;
  t?: string;
}

export async function GET(request: Request) {
  const keyId = process.env.ALPACA_API_KEY_ID;
  const secretKey = process.env.ALPACA_API_SECRET_KEY;

  if (!keyId || !secretKey) {
    return NextResponse.json(missingAlpacaCredentialsResponseBody(), { status: 500 });
  }

  const { searchParams } = new URL(request.url);
  const symbols = Array.from(
    new Set(
      (searchParams.get('symbols') ?? '')
        .split(',')
        .map((symbol) => symbol.trim().toUpperCase())
        .filter((symbol) => STOCK_SYMBOL_PATTERN.test(symbol))
    )
  ).slice(0, MAX_SYMBOLS);

  if (symbols.length === 0) {
    return NextResponse.json({ error: 'Provide symbols as a comma separated list.' }, { status: 400 });
  }

  const encoder = new TextEncoder();
  let upstream: WebSocket | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const teardown = () => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    upstream?.close();
    upstream = null;
  };

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (payload: unknown) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          // Controller already closed (client disconnected); nothing to do.
        }
      };

      heartbeatTimer = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': heartbeat\n\n'));
        } catch {
          // Controller already closed; the abort listener will run teardown.
        }
      }, HEARTBEAT_MS);

      upstream = new WebSocket('wss://stream.data.alpaca.markets/v2/iex');

      upstream.onmessage = (event) => {
        let messages: AlpacaWsMessage[];
        try {
          const parsed = JSON.parse(String(event.data));
          messages = Array.isArray(parsed) ? parsed : [parsed];
        } catch {
          return;
        }

        for (const message of messages) {
          if (message.T === 'success' && message.msg === 'connected') {
            upstream?.send(JSON.stringify({ action: 'auth', key: keyId, secret: secretKey }));
          } else if (message.T === 'success' && message.msg === 'authenticated') {
            upstream?.send(JSON.stringify({ action: 'subscribe', bars: symbols }));
            send({ type: 'subscribed', symbols });
          } else if (message.T === 'error') {
            send({ type: 'error', message: message.msg ?? 'Alpaca stream error.' });
          } else if (message.T === 'b') {
            send({
              type: 'bar',
              symbol: message.S,
              time: Date.parse(message.t ?? ''),
              open: message.o,
              high: message.h,
              low: message.l,
              close: message.c,
              volume: message.v,
            });
          }
        }
      };

      upstream.onerror = () => {
        send({ type: 'error', message: 'Alpaca stream connection error.' });
      };

      upstream.onclose = () => {
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      };
    },
    cancel() {
      teardown();
    },
  });

  request.signal.addEventListener('abort', teardown);

  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

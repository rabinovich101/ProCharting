import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

import { verifyBacktesterToken } from '@/lib/backtester-auth';
import { admitAnonymousRequest } from '@/lib/anonymous-rate-limit';
import { createTelemetryBudget, parseTelemetryEvent } from '@/lib/telemetry-event';
import { forwardTelemetryEvent } from '@/lib/telemetry-forwarder';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const trustedBudgets = {
  mobile: createTelemetryBudget(300),
  'mcp-client': createTelemetryBudget(120),
  ci: createTelemetryBudget(60),
};
const MAX_BODY_BYTES = 4_096;

function isIngestToken(value: string): boolean {
  const expected =
    process.env.OBSERVABILITY_INGEST_TOKEN?.trim() ||
    (process.env.PROCHARTS_ADMIN_PASSWORD
      ? createHash('sha256')
          .update(`procharts-telemetry:${process.env.PROCHARTS_ADMIN_PASSWORD.trim()}`)
          .digest('hex')
      : '');
  const supplied = Buffer.from(value);
  const configured = Buffer.from(expected);
  return (
    configured.length >= 32 &&
    supplied.length === configured.length &&
    timingSafeEqual(supplied, configured)
  );
}

/** Streaming size enforcement also covers requests without Content-Length. */
async function readEvent(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  const timeout = setTimeout(() => {
    void reader.cancel();
  }, 2_000);
  try {
    while (!request.signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk.value);
    }
    return parseTelemetryEvent(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function POST(request: Request): Promise<Response> {
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    return new Response(null, { status: 415 });
  const event = await readEvent(request);
  if (!event) return new Response(null, { status: 400 });
  let release: (() => Promise<void>) | undefined;
  try {
    if (event.source === 'web-client') {
      const expectedOrigin = process.env.PROCHARTS_PUBLIC_ORIGIN || new URL(request.url).origin;
      if (
        request.headers.get('origin') !== new URL(expectedOrigin).origin ||
        request.headers.get('sec-fetch-site') === 'cross-site'
      ) {
        return new Response(null, { status: 403 });
      }
      const admission = await admitAnonymousRequest(request, {
        group: 'browser-telemetry',
        concurrencyPerIp: 2,
        leaseTtlMs: 5_000,
        limit: 30,
        windowMs: 60_000,
        whenAddressUnknown: 'share-bucket',
      });
      if (admission.status === 'rejected') return admission.response;
      release = admission.release;
    } else if (event.source === 'mobile') {
      const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/iu)?.[1];
      if (!bearer || bearer.length > 8_192) return new Response(null, { status: 401 });
      const admission = await admitAnonymousRequest(request, {
        group: 'mobile-telemetry-auth',
        concurrencyPerIp: 2,
        leaseTtlMs: 10_000,
        limit: 30,
        windowMs: 60_000,
        whenAddressUnknown: 'share-bucket',
      });
      if (admission.status === 'rejected') return admission.response;
      release = admission.release;
      const auth = await verifyBacktesterToken(request, bearer, 'procharts-telemetry');
      if (auth.response) return new Response(null, { status: auth.response.status });
    } else {
      const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/iu)?.[1] ?? '';
      if (!isIngestToken(bearer)) return new Response(null, { status: 401 });
    }
    if (event.source !== 'web-client' && !trustedBudgets[event.source]())
      return new Response(null, { status: 429, headers: { 'retry-after': '60' } });
    const forwarded = await forwardTelemetryEvent(event, randomUUID());
    return new Response(null, {
      status: forwarded ? 204 : 503,
      headers: { 'cache-control': 'no-store' },
    });
  } finally {
    await release?.();
  }
}

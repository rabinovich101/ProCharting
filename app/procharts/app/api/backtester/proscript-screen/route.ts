import { admitAnonymousRequest } from '@/lib/anonymous-rate-limit';
import { PROSCRIPT_SCREEN_MAX_BODY_BYTES, proxyBacktesterService } from '@/lib/backtester-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Anonymous callers forward ProScript here for execution by the backtester service, so the
// per-IP bucket is the only thing bounding how much work one caller can queue. Two in flight
// at a time keeps an interactive MCP client responsive without letting a script loop the
// backend (rate-limiting.md 1).
const SCREEN_RATE_LIMIT = 30;
const SCREEN_RATE_WINDOW_MS = 60_000;
const SCREEN_CONCURRENCY_PER_IP = 2;
const SCREEN_LEASE_TTL_MS = 120_000;

/** Public, read-only proxy used by the hosted MCP scanner. */
export async function POST(request: Request) {
  const admission = await admitAnonymousRequest(request, {
    concurrencyPerIp: SCREEN_CONCURRENCY_PER_IP,
    group: 'proscript-screen',
    whenAddressUnknown: 'share-bucket',
    leaseTtlMs: SCREEN_LEASE_TTL_MS,
    limit: SCREEN_RATE_LIMIT,
    windowMs: SCREEN_RATE_WINDOW_MS,
  });
  if (admission.status === 'rejected') return admission.response;

  try {
    return await proxyBacktesterService({
      bodyLabel: 'ProScript screen',
      maxBodyBytes: PROSCRIPT_SCREEN_MAX_BODY_BYTES,
      method: 'POST',
      path: '/screens/proscript',
      request,
    });
  } finally {
    await admission.release();
  }
}

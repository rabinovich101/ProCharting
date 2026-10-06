import { apiErrorResponse } from '@/lib/api-error';
import { distributedAdmission } from '@/lib/distributed-admission';
import { trustedClientAddress } from '@/lib/trusted-client-address';

/**
 * Per-IP admission for the routes that authenticate nobody.
 *
 * `/api/backtester/proscript-screen`, `/api/mcp` and `/api/stocks/stream` are all anonymous
 * and all reach an execution or streaming backend, so an IP bucket is the only identity
 * available to bound them (rate-limiting.md 1). Authenticated routes should keep using
 * `distributedAdmission` directly with a user-scoped rate as well -- see
 * `app/api/scanner/export/[format]/route.ts` for that shape.
 *
 * Backed by Redis via `distributedAdmission`, so the bucket is shared across app instances,
 * and it fails closed: an unavailable limiter returns 503 rather than admitting the request.
 *
 * IMPORTANT -- the `unknown` address case. `trustedClientAddress` returns `unknown` unless the
 * deployment sets `BACKTESTER_TRUSTED_CLIENT_IP_HEADER`, which the compose/VM path does not by
 * default. Every caller then lands in ONE bucket, so a per-IP ceiling silently becomes a global
 * one. That is the documented, acceptable posture for a small surface like admin login, but on
 * a high-traffic public endpoint it would deny service to everyone. Each call site therefore has
 * to state which it wants via `whenAddressUnknown`.
 */
export interface AnonymousRateLimitOptions {
  /** Admission group name. Distinct per route so buckets never collide. */
  readonly group: string;
  /** Maximum concurrent in-flight requests per IP. Omit for request-rate-only limiting. */
  readonly concurrencyPerIp?: number;
  /** How long a single admission may be held before it is reclaimed. */
  readonly leaseTtlMs: number;
  /** Requests allowed per IP per window. */
  readonly limit: number;
  /** Sliding window length in milliseconds. */
  readonly windowMs: number;
  /**
   * What to do when no trusted client address is available.
   *
   * `'share-bucket'`: put every caller in the `unknown` bucket, turning the ceilings into
   * global ones. Correct for abuse-shaped compute endpoints, where bounding total load is the
   * point and legitimate traffic is low-volume.
   *
   * `'admit'`: skip limiting entirely. Correct for endpoints every browser tab opens, where a
   * shared bucket would be a self-inflicted outage rather than a protection. Configuring the
   * trusted-header contract is what activates the limit for these.
   */
  readonly whenAddressUnknown: 'admit' | 'share-bucket';
}

export type AnonymousRateLimitOutcome =
  | {
      readonly status: 'admitted';
      readonly release: () => Promise<void>;
      readonly renew: () => Promise<void>;
    }
  | { readonly status: 'rejected'; readonly response: Response };

/**
 * Standard rate-limit headers (rate-limiting.md 4.1).
 *
 * `X-RateLimit-Remaining` is deliberately absent: `AdmissionResult` reports only
 * acquired/denied/unavailable, so a remaining count would have to be invented. An absent
 * header is better than a wrong one. Emitting it would mean extending `distributedAdmission`,
 * which admin login and scanner export also depend on.
 */
const rateLimitHeaders = (options: AnonymousRateLimitOptions): Record<string, string> => {
  const resetSeconds = Math.ceil(options.windowMs / 1000);
  return {
    'Cache-Control': 'no-store',
    'Retry-After': String(resetSeconds),
    'X-RateLimit-Limit': String(options.limit),
    'X-RateLimit-Reset': String(Math.ceil(Date.now() / 1000) + resetSeconds),
  };
};

/**
 * Admit or reject an anonymous request. On `admitted` the caller MUST invoke `release()` once
 * the work finishes, otherwise the concurrency slot stays held until the lease expires. A
 * long-lived caller can hold a short lease and call `renew()` while it is still working.
 */
export const admitAnonymousRequest = async (
  request: Request,
  options: AnonymousRateLimitOptions,
): Promise<AnonymousRateLimitOutcome> => {
  const ip = trustedClientAddress(request.headers);
  if (ip === 'unknown' && options.whenAddressUnknown === 'admit') {
    return { status: 'admitted', release: async () => {}, renew: async () => {} };
  }

  const admission = await distributedAdmission.acquire({
    group: options.group,
    leaseTtlMs: options.leaseTtlMs,
    rates: [{ identity: ip, limit: options.limit, scope: 'ip', windowMs: options.windowMs }],
    concurrency:
      options.concurrencyPerIp === undefined
        ? []
        : [{ identity: ip, limit: options.concurrencyPerIp, scope: 'ip' }],
  });

  if (admission.status === 'acquired') {
    return { status: 'admitted', release: admission.release, renew: admission.renew };
  }

  const headers = rateLimitHeaders(options);
  return admission.status === 'unavailable'
    ? {
        status: 'rejected',
        response: apiErrorResponse('Request protection is temporarily unavailable.', 503, {
          headers,
        }),
      }
    : {
        status: 'rejected',
        response: apiErrorResponse('Rate limit reached. Wait a moment and try again.', 429, {
          headers,
        }),
      };
};

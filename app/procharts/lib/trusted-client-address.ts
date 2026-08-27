import { isIP } from 'node:net';

const HEADER_NAME_PATTERN = /^[a-z0-9-]{1,64}$/u;
const MAX_CLIENT_ADDRESS_LENGTH = 64;

/**
 * Read one client address from a header that the deployment's trusted proxy overwrites.
 *
 * `BACKTESTER_TRUSTED_CLIENT_IP_HEADER` is the historical name of the shared deployment contract;
 * admin login, backtester admission, and scanner export all use it. An unset contract trusts no
 * request header and deliberately collapses callers into the `unknown` bucket.
 *
 * Forwarding chains are deliberately unsupported: accepting the first value from a client-
 * supplied `X-Forwarded-For` header would let callers select their own rate-limit bucket.
 */
export const trustedClientAddress = (
  headers: Headers,
  headerName = process.env.BACKTESTER_TRUSTED_CLIENT_IP_HEADER,
): string => {
  const normalizedHeader = headerName?.trim().toLowerCase() ?? '';
  if (!HEADER_NAME_PATTERN.test(normalizedHeader)) return 'unknown';

  const rawAddress = headers.get(normalizedHeader) ?? '';
  if (rawAddress.length > MAX_CLIENT_ADDRESS_LENGTH) return 'unknown';

  const address = rawAddress.trim();
  return isIP(address) ? address.toLowerCase() : 'unknown';
};

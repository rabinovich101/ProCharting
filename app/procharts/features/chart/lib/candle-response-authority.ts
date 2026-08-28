import type { Venue } from './symbol-venue';

/**
 * Stock/index authority fails closed because older or stripped responses may
 * contain a canonical-but-stale lake snapshot. Crypto routes are authoritative
 * unless they explicitly opt out in a future response contract.
 */
export const isCandleResponseConfirmed = (venue: Venue, headerValue: string | null): boolean =>
  venue === 'stocks' || venue === 'indices' ? headerValue === 'true' : headerValue !== 'false';

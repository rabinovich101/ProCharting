import { isYahooFinanceVenue, type Venue } from './symbol-venue';

/**
 * Lake-served authority fails closed because older or stripped responses may
 * contain a canonical-but-stale lake snapshot. Every Yahoo venue shares those
 * staleness semantics. Crypto routes are authoritative unless they explicitly
 * opt out in a future response contract.
 */
export const isCandleResponseConfirmed = (venue: Venue, headerValue: string | null): boolean =>
  isYahooFinanceVenue(venue) ? headerValue === 'true' : headerValue !== 'false';

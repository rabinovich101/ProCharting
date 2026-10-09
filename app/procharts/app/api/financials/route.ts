import { createFinancialsHandler } from '@/lib/financials-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * `?symbol=<chart key>` (`STOCK:BRK-B`) → the scanner's `FinancialsResponse` for a signed-in
 * account (`Authorization: Bearer <access token>`). Auth, limits and caching are in
 * `lib/financials-service.ts`.
 */
export const GET = createFinancialsHandler();

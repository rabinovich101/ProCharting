import { Skeleton } from '@/components/ui/skeleton';
import { formatWbPrice, WB_NO_VALUE } from '@/features/chart/lib/widgetbar-format';
import type { WatchlistQuote } from '@/features/chart/types/watchlist';
import { PriceFlash } from './market-session';

/**
 * One widget-bar value cell.
 *
 * A cell whose number has not arrived yet is a skeleton; a cell whose number
 * arrived as nothing stays an em dash. Before this the panel printed the dash for
 * both, so a slow venue and an empty one looked identical.
 *
 * The formatters in `widgetbar-format.ts` only ever see a non-finite number and
 * cannot make that distinction, so the fork happens here — at the call site, which
 * knows whether the poll that owns this symbol has settled. `width` is the cell's
 * own, so the row does not reflow when the value lands
 * (design/DESIGN.md § States).
 */
export const WbValue = ({
  children,
  pending,
  width,
}: {
  children: string;
  pending: boolean;
  width: number;
}) =>
  pending && children === WB_NO_VALUE ? (
    <Skeleton variant="text" width={width} height={11} />
  ) : (
    <>{children}</>
  );

/** A Last price cell: the same fork, and the price shows its last move (`PriceFlash`). */
export const WbPrice = ({
  pending,
  quote,
  symbol,
  width,
}: {
  pending: boolean;
  quote: WatchlistQuote | null;
  symbol: string;
  width: number;
}) => {
  const text = quote ? formatWbPrice(quote.last, symbol) : WB_NO_VALUE;
  return pending && text === WB_NO_VALUE ? (
    <Skeleton variant="text" width={width} height={11} />
  ) : (
    <PriceFlash value={quote?.last ?? null} text={text} />
  );
};

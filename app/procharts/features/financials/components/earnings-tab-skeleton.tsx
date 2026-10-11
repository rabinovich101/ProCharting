/**
 * The Earnings tab while TradingView is loading (financials-earnings-dividends.html, tv-21): the
 * four fact labels over skeleton values, then two metric blocks in their loading shape.
 * Placeholder until the Earnings tab lands.
 */
export function EarningsTabSkeleton() {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">Loading earnings</span>
    </div>
  );
}

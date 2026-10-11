/**
 * The Dividends tab while TradingView is loading (financials-earnings-dividends.html, D1): real
 * labels, legend and row labels, skeleton values, a grid-only chart and three history rows.
 * Placeholder until the Dividends tab lands.
 */
export function DividendsTabSkeleton() {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">Loading dividends</span>
    </div>
  );
}

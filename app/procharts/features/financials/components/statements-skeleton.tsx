import { Skeleton } from '@/components/ui/skeleton';

// The "loading — Statements skeleton" specimen (financials-statements.html, frame tv-09): a title,
// a five-bar chart with its tick column, the pills and the period controls, then eight rows.
const BAR_HEIGHTS = [37, 49, 96, 37, 49] as const;
const TICK_COUNT = 5;
const ROW_COUNT = 8;
const VALUE_COUNT = 5;
const LEFT_CONTROL_WIDTHS = [100, 100, 80] as const;
const RIGHT_CONTROL_WIDTHS = [80, 80, 160] as const;

/**
 * The Statements tab while its document is loading or being prepared. Content-shaped and fluid:
 * the specimen's 1566px coordinates become flex columns, so the blocks keep their sizes and
 * spread with the analysis area. The view re-points the skeleton pair to the --fin-fill tones.
 */
export function StatementsSkeleton() {
  return (
    <div className="fin-statements-skeleton" role="status" aria-busy="true">
      <span className="sr-only">Loading financial statements</span>
      <div aria-hidden="true">
        <Skeleton width={140} height={20} />
        <div className="fin-skel-plot">
          <div className="fin-skel-bars">
            {BAR_HEIGHTS.map((height, index) => (
              <div key={index} className="fin-skel-bar">
                <Skeleton width={60} height={height} />
                <Skeleton width={40} height={12} />
              </div>
            ))}
          </div>
          <div className="fin-skel-ticks">
            {Array.from({ length: TICK_COUNT }, (_, index) => (
              <Skeleton key={index} width={40} height={12} />
            ))}
          </div>
        </div>
        <div className="fin-skel-controls">
          {LEFT_CONTROL_WIDTHS.map((width, index) => (
            <Skeleton key={`pill-${index}`} variant="text" width={width} height={28} />
          ))}
          <span className="fin-skel-spacer" />
          {RIGHT_CONTROL_WIDTHS.map((width, index) => (
            <Skeleton key={`control-${index}`} width={width} height={28} />
          ))}
        </div>
        <div className="fin-skel-rows">
          {Array.from({ length: ROW_COUNT }, (_, rowIndex) => (
            <div key={rowIndex} className="fin-skel-row">
              <Skeleton width={200} height={24} />
              {Array.from({ length: VALUE_COUNT }, (_, valueIndex) => (
                <div key={valueIndex} className="fin-skel-value">
                  <Skeleton width={80} height={24} />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

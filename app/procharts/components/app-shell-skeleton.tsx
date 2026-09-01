import { Skeleton } from '@/components/ui/skeleton';

/**
 * The loading screens for the two auth gates — design/DESIGN.md § States,
 * "The app shell".
 *
 * `EmailConfirmationGuard` and `AuthGate` both block their whole page while
 * `getSession()` is in flight. Neither is a new surface: each is its page's own
 * frame with skeletons in the slots, so the shape is already right when the real
 * chrome mounts and nothing reflows. They live here rather than in `features/`
 * because `features/auth` consumes them and must not reach into `features/chart`.
 */

const RAIL_TOOLS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const WIDGETBAR_ROWS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
const PRICE_TICKS = [0, 1, 2, 3, 4, 5, 6, 7];
const TIME_TICKS = [0, 1, 2, 3, 4, 5];

/**
 * One chart pane's worth of chrome — used both by the shell above and by a pane
 * that is still fetching candles (`pane-overlays.tsx`), so the two never drift.
 *
 * The plot itself is deliberately NOT a skeleton. A canvas's shape is not a
 * rectangle of fill, and a slab that size reads as a broken image. What the reader
 * can expect to see arrive is the chart's chrome, so that is what is drawn: the
 * legend line where `.instrument-legend-overlay` sits, the price-axis badge column
 * down the right edge, and the time axis along the bottom.
 */
export function ChartFieldSkeleton() {
  return (
    <div className="shell-skeleton-plot">
      <Skeleton variant="text" width={190} height={11} />
      <div className="shell-skeleton-axis">
        {PRICE_TICKS.map((tick) => (
          <Skeleton key={tick} variant="text" width={52} height={11} />
        ))}
      </div>
      <div className="shell-skeleton-timeaxis">
        {TIME_TICKS.map((tick) => (
          <Skeleton key={tick} variant="text" width={44} height={11} />
        ))}
      </div>
    </div>
  );
}

/** The chart terminal at `/` — topbar, drawing rail, plot, widget bar. */
export function ChartShellSkeleton() {
  return (
    <div className="shell-skeleton" aria-hidden="true">
      <div className="shell-skeleton-topbar">
        <Skeleton width={104} height={22} />
        <Skeleton width={44} height={22} />
        <Skeleton width={30} height={22} />
        <Skeleton width={30} height={22} />
        <Skeleton width={68} height={22} />
        <span className="shell-skeleton-spacer" />
        <Skeleton width={76} height={22} />
      </div>
      <div className="shell-skeleton-stage">
        <div className="shell-skeleton-rail">
          {RAIL_TOOLS.map((tool) => (
            <Skeleton key={tool} width={26} height={26} />
          ))}
        </div>
        <ChartFieldSkeleton />
        <div className="shell-skeleton-widgetbar">
          <Skeleton variant="text" width={84} height={11} />
          {WIDGETBAR_ROWS.map((row) => (
            <Skeleton key={row} height={24} />
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * The full-page workbench at `/scanner` and `/backtester`. A different frame from
 * the terminal — taller bar, a filter rail, and a results table rather than a
 * canvas — so it gets its own composition instead of a resized chart shell.
 */
const WORKBENCH_FILTERS = [0, 1, 2, 3, 4];
const WORKBENCH_ROWS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const WORKBENCH_CELLS = [0, 1, 2, 3, 4];

export function WorkbenchShellSkeleton() {
  return (
    <div className="shell-skeleton shell-skeleton-workbench" aria-hidden="true">
      <div className="shell-skeleton-topbar">
        <Skeleton width={132} height={24} />
        <span className="shell-skeleton-spacer" />
        <Skeleton width={96} height={24} />
      </div>
      <div className="shell-skeleton-stage">
        <div className="shell-skeleton-filters">
          {WORKBENCH_FILTERS.map((filter) => (
            <Skeleton key={filter} width={112} height={28} />
          ))}
        </div>
        <div className="shell-skeleton-rows">
          {WORKBENCH_ROWS.map((row) => (
            <div className="shell-skeleton-row" key={row}>
              {WORKBENCH_CELLS.map((cell) => (
                <Skeleton key={cell} variant="text" height={11} />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

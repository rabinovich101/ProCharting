import { Skeleton } from '@/components/ui/skeleton';

// The "loading — Statistics skeleton" specimen (financials-statistics.html), every block on a rect
// of the populated Annual table: the title and the segment, seven columns of two bars over their
// period ticks beside five scale ticks, two legend chips, the header row, then two groups.
const BAR_HEIGHTS: ReadonlyArray<readonly [number, number]> = [
  [37, 49],
  [49, 37],
  [61, 72],
  [37, 61],
  [72, 49],
  [96, 85],
  [85, 96],
];
const TICK_COUNT = 5;
const LEGEND_WIDTHS = [135, 139] as const;
/** Eleven fiscal years, then Current. */
const PERIOD_COUNT = 11;
/** Current's price date ("Oct 9, 2026") under its name. */
const CURRENT_DATE_WIDTH = 64;
/** Value bar widths, one cycle; a row starts at `(group + 5 × row) mod 12`, as the specimen does. */
const VALUE_WIDTHS = [36, 52, 44, 56, 40, 48, 52, 44, 52, 40, 56, 48] as const;
const GROUPS = [
  { captionWidth: 74, labelWidths: [222, 62, 142, 157] },
  { captionWidth: 126, labelWidths: [143, 120, 148, 118, 105] },
] as const;

const readValueWidth = (groupIndex: number, rowIndex: number, valueIndex: number) =>
  VALUE_WIDTHS[(groupIndex + 5 * rowIndex + valueIndex) % VALUE_WIDTHS.length];

/**
 * The Statistics tab while a source it needs is loading. Content-shaped and fluid, in the
 * Statements skeleton's grammar: the specimen's 1566px coordinates become flex boxes, so the blocks
 * keep their sizes and the value columns stay right-aligned to the newest as the area narrows.
 */
export function StatisticsSkeleton() {
  return (
    <div className="fin-stat-skel" role="status" aria-busy="true">
      <span className="sr-only">Loading statistics</span>
      <div aria-hidden="true">
        <div className="fin-stat-skel-head">
          <Skeleton width={76} height={20} />
          <Skeleton className="fin-stat-skel-segment" width={185} height={34} />
        </div>
        <div className="fin-stat-skel-chart">
          <div className="fin-stat-skel-plot">
            <div className="fin-stat-skel-columns">
              {BAR_HEIGHTS.map(([first, second], index) => (
                <div key={index} className="fin-stat-skel-column">
                  <div className="fin-stat-skel-pair">
                    <Skeleton width={60} height={first} />
                    <Skeleton width={60} height={second} />
                  </div>
                  <Skeleton width={40} height={12} />
                </div>
              ))}
            </div>
            <div className="fin-stat-skel-axis">
              {Array.from({ length: TICK_COUNT }, (_, index) => (
                <Skeleton key={index} width={40} height={12} />
              ))}
            </div>
          </div>
          <div className="fin-stat-skel-legend">
            {LEGEND_WIDTHS.map((width) => (
              <Skeleton key={width} variant="text" width={width} height={12} />
            ))}
          </div>
        </div>
        <div className="fin-stat-skel-line is-head">
          <div className="fin-stat-skel-lead">
            <Skeleton variant="text" width={48} height={12} />
            <Skeleton variant="text" width={95} height={12} />
          </div>
          <div className="fin-stat-skel-cells">
            {Array.from({ length: PERIOD_COUNT }, (_, index) => (
              <div key={index} className="fin-stat-skel-cell">
                <Skeleton variant="text" width={36} height={12} />
                <Skeleton variant="text" width={54} height={10} />
              </div>
            ))}
            <div className="fin-stat-skel-cell">
              <Skeleton variant="text" width={50} height={12} />
              <Skeleton variant="text" width={CURRENT_DATE_WIDTH} height={10} />
            </div>
          </div>
        </div>
        {GROUPS.map((group, groupIndex) => (
          <div key={groupIndex} className="fin-stat-skel-group">
            <div className="fin-stat-skel-line is-caption">
              <Skeleton variant="text" width={group.captionWidth} height={16} />
            </div>
            {group.labelWidths.map((labelWidth, rowIndex) => (
              <div key={rowIndex} className="fin-stat-skel-line">
                <div className="fin-stat-skel-lead">
                  <Skeleton variant="text" width={labelWidth} height={14} />
                </div>
                <div className="fin-stat-skel-cells">
                  {Array.from({ length: PERIOD_COUNT + 1 }, (_, valueIndex) => (
                    <div key={valueIndex} className="fin-stat-skel-cell">
                      <Skeleton
                        variant="text"
                        width={readValueWidth(groupIndex, rowIndex, valueIndex)}
                        height={14}
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

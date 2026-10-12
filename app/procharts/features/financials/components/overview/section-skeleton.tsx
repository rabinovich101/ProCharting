import { Skeleton } from '@/components/ui/skeleton';

// The "one section still loading (partial)" specimen (financials-overview.html), TradingView's
// measured shapes for a dot-chart card: the title 140 × 20, five value ticks 40 × 12 on a 38.5
// pitch down the right edge, five 16px dots and five period ticks centred on the five columns of
// the plot (the card less its 40px tick column).
const TICK_TOPS = [28, 66.5, 105, 143.5, 182] as const;
const DOT_TOPS = [96, 130, 66, 96, 82] as const;
const PERIOD_TICK_TOP = 180;
const CARD_COUNT = 2;
// The Segment revenue card (financials-overview.html, loading): the title, the 160 donut and
// three chips under it.
const DONUT_CHIP_WIDTHS = [96, 72, 64] as const;

/** `left` of a block `width` wide centred on column `index` of the five. */
const centerOnColumn = (index: number, width: number) =>
  `calc((100% - 40px) * ${(index + 0.5) / DOT_TOPS.length} - ${width / 2}px)`;

function CardSkeleton() {
  return (
    <div className="fin-card fin-overview-skel-card">
      <Skeleton width={140} height={20} style={{ left: 0, top: 0 }} />
      {TICK_TOPS.map((top) => (
        <Skeleton key={`tick-${top}`} width={40} height={12} style={{ right: 0, top }} />
      ))}
      {DOT_TOPS.map((top, index) => (
        <Skeleton
          key={`dot-${index}`}
          variant="circle"
          width={16}
          height={16}
          style={{ left: centerOnColumn(index, 16), top }}
        />
      ))}
      {DOT_TOPS.map((_top, index) => (
        <Skeleton
          key={`period-${index}`}
          width={40}
          height={12}
          style={{ left: centerOnColumn(index, 40), top: PERIOD_TICK_TOP }}
        />
      ))}
    </div>
  );
}

function DonutCardSkeleton() {
  return (
    <div className="fin-card fin-overview-skel-donut">
      <Skeleton width={140} height={20} />
      <Skeleton variant="circle" width={160} height={160} />
      <span className="fin-overview-skel-chips">
        {DONUT_CHIP_WIDTHS.map((width) => (
          <Skeleton key={width} width={width} height={12} />
        ))}
      </span>
    </div>
  );
}

export type SectionSkeletonCardShape = 'dot-plot' | 'donut';

interface SectionSkeletonProps {
  title: string;
  /** The cards' shape: the dot chart (default) or the Segment revenue donut. */
  cardShape?: SectionSkeletonCardShape;
}

/**
 * A section whose cards are still loading while the sections around it render (DESIGN § States,
 * Partial): the head as a 180 × 28 title over a 450 × 20 sub line, then two card skeletons. No
 * legend line.
 */
export function SectionSkeleton({ title, cardShape = 'dot-plot' }: SectionSkeletonProps) {
  return (
    <section className="fin-section" aria-busy="true" aria-label={`${title}, loading`}>
      <div className="fin-overview-skel-head" aria-hidden="true">
        <Skeleton width={180} height={28} />
        <Skeleton width={450} height={20} />
      </div>
      <div className="fin-cards" aria-hidden="true">
        {Array.from({ length: CARD_COUNT }, (_unused, index) =>
          cardShape === 'donut' ? <DonutCardSkeleton key={index} /> : <CardSkeleton key={index} />,
        )}
      </div>
    </section>
  );
}

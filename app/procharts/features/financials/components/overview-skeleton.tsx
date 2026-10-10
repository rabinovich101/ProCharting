import { Skeleton } from '@/components/ui/skeleton';

// The "loading" specimen (financials-view.html, data states): the Key facts title, one row of four
// facts (label over value) and three lines of About.
const FACT_SIZES = [
  { label: 200, value: 120 },
  { label: 170, value: 90 },
  { label: 210, value: 60 },
  { label: 140, value: 110 },
] as const;
const ABOUT_LINE_WIDTHS = [743, 700, 520] as const;

/**
 * The Overview page skeleton, while the document loads or is being prepared, and the Key facts
 * section's while TradingView is still being fetched. The view re-points the skeleton pair to the
 * --fin-fill tones.
 */
export function OverviewSkeleton() {
  return (
    <section className="fin-section fin-overview-skeleton" role="status" aria-busy="true">
      <span className="sr-only">Loading key facts</span>
      <div aria-hidden="true">
        <Skeleton width={180} height={28} />
        <div className="fin-facts">
          {FACT_SIZES.map((size, index) => (
            <div key={index}>
              <Skeleton width={size.label} height={16} />
              <Skeleton width={size.value} height={20} />
            </div>
          ))}
        </div>
        <div className="fin-overview-skel-lines">
          {ABOUT_LINE_WIDTHS.map((width) => (
            <Skeleton key={width} width={width} height={22} />
          ))}
        </div>
      </div>
    </section>
  );
}

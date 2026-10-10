import { OverviewSectionHead } from '@/features/financials/components/overview/overview-card';

/**
 * Segment revenue (10-K segment data) arrives in Phase 5: one line for the section, since both
 * cards share one source, and no chevron, since the Segments tab is not built either.
 */
export function SegmentRevenueSection() {
  return (
    <section className="fin-section">
      <OverviewSectionHead
        title="Segment revenue"
        sub="Revenue streams and regions a business earns money from"
      />
      <p className="fin-unavailable">Segment revenue is not available yet.</p>
    </section>
  );
}

import type { ReactNode } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import type { FundStat } from '@/features/financials/lib/fund/fund-key-stats';
import { cn } from '@/lib/utils';

/** A section whose document is unavailable, failed or past the poll window keeps its title. */
export const FUND_DATA_UNAVAILABLE = 'TradingView data isn’t available for this fund right now.';

interface FundSectionProps {
  title: string;
  /** Under the title: the holdings date ("As of October 7, 2026"), or its skeleton. */
  meta?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** One Profile section (financials-profile.html): the 24/600 title, then its content 16 under. */
export function FundSection({ title, meta = null, className, children }: FundSectionProps) {
  return (
    <section className={cn('fin-section', className)}>
      <div className="fin-section-head">
        <h2 className="fin-h2">{title}</h2>
        {meta}
      </div>
      {children}
    </section>
  );
}

/** The holdings date line under a section title. */
export function FundAsOf({ text }: { text: string | null }) {
  return text === null ? null : <p className="fin-asof">{text}</p>;
}

export function FundUnavailableLine() {
  return <p className="fin-unavailable">{FUND_DATA_UNAVAILABLE}</p>;
}

/** A stat grid (Key stats, Fund info, Classification): label over value, the unit after it. */
export function FundStatGrid({ stats }: { stats: readonly FundStat[] }) {
  return (
    <div className="fin-stats">
      {stats.map((stat) => (
        <div key={stat.id} className="fin-stat">
          <div className="fin-stat-label">{stat.label}</div>
          <div className="fin-stat-value">
            {stat.text}
            {stat.unit === null ? null : <span className="fin-stat-unit">{stat.unit}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Loading: each stat a 16px label bar over an 18px value bar, sized as the values they hold. */
export function FundStatGridSkeleton({
  widths,
}: {
  widths: readonly (readonly [label: number, value: number])[];
}) {
  return (
    <div className="fin-stats" aria-hidden="true">
      {widths.map(([label, value], index) => (
        <div key={index} className="fin-stat is-loading">
          <Skeleton width={label} height={16} />
          <Skeleton width={value} height={18} />
        </div>
      ))}
    </div>
  );
}

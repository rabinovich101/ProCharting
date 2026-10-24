'use client';

import type { ReactNode, Ref } from 'react';

import { BarLineChart } from '@/features/financials/components/charts/bar-line-chart';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import { CardToggle, useCardPeriod } from '@/features/financials/components/overview/card-toggle';
import type {
  CardChartModel,
  FinancialsTabId,
  OverviewCard,
  PeriodModels,
} from '@/features/financials/types';

/** The line an unavailable card shows under its head, or `null` while it renders. */
export const readCardMessage = (card: OverviewCard<unknown>): string | null =>
  card.status === 'unavailable' ? card.message : null;

interface OverviewSectionHeadProps {
  title: string;
  /** The line under the title; Key facts has none. */
  sub?: string;
  /** The built tab the title's chevron opens; without one the title is plain. */
  linkTab?: FinancialsTabId | null;
  onTabSelect?: (tab: FinancialsTabId) => void;
  /** The muted key and ink value at the head's right edge (Key facts: "Price as of Oct 9, 2026"). */
  meta?: ReactNode;
}

/**
 * A section's head (financials-overview.html): the 20/600 title, its chevron link, the sub line,
 * and a meta on the title row.
 */
export function OverviewSectionHead({
  title,
  sub,
  linkTab = null,
  onTabSelect,
  meta = null,
}: OverviewSectionHeadProps) {
  return (
    <div className={meta === null ? 'fin-section-head' : 'fin-section-head has-meta'}>
      <h2 className="fin-h2">
        {linkTab === null || !onTabSelect ? (
          title
        ) : (
          <button type="button" className="fin-h2-link" onClick={() => onTabSelect(linkTab)}>
            {title}
            <FinancialsIcon name="chev" className="fin-chev" />
          </button>
        )}
      </h2>
      {sub ? <p className="fin-sub">{sub}</p> : null}
      {meta}
    </div>
  );
}

interface OverviewCardFrameProps {
  title: string;
  /** The help glyph after the title; Capital structure is drawn without one. */
  hasHelp?: boolean;
  /** The muted key and ink value ("Next: Nov 5, 2026"), after the title. */
  meta?: ReactNode;
  /** The Annual | Quarterly toggle. An unavailable card has nothing to switch, so it drops it. */
  toggle?: ReactNode;
  /** The card-unavailable line, 8 under the head in place of the body. */
  unavailableMessage?: string | null;
  children?: ReactNode;
  /** The `.fin-card` element, for a card whose drawing follows the analysis area. */
  ref?: Ref<HTMLDivElement>;
}

/**
 * One card: the head (16/600 title, help glyph, meta, toggle) and the body 8 under it, or the
 * plain muted line when the card has no source for this company.
 */
export function OverviewCardFrame({
  title,
  hasHelp = true,
  meta,
  toggle,
  unavailableMessage = null,
  children,
  ref,
}: OverviewCardFrameProps) {
  const isUnavailable = unavailableMessage !== null;
  return (
    <div ref={ref} className="fin-card">
      <div className="fin-card-head">
        <h3 className="fin-h3">
          {title}
          {hasHelp ? <FinancialsIcon name="help" className="fin-help" /> : null}
        </h3>
        {meta}
        {isUnavailable ? null : toggle}
      </div>
      {isUnavailable ? <p className="fin-unavailable">{unavailableMessage}</p> : children}
    </div>
  );
}

interface PeriodChartCardProps {
  title: string;
  card: OverviewCard<PeriodModels<CardChartModel>>;
}

/**
 * A bar/line card with the Annual | Quarterly toggle: Valuation ratios, Performance, Debt level
 * and coverage. The chart draws its own legend.
 */
export function PeriodChartCard({ title, card }: PeriodChartCardProps) {
  const { period, availablePeriods, model, handlePeriodChange } = useCardPeriod(
    card.status === 'ready' ? card.model : null,
  );
  return (
    <OverviewCardFrame
      title={title}
      unavailableMessage={readCardMessage(card)}
      toggle={
        <CardToggle
          value={period}
          availablePeriods={availablePeriods}
          onPeriodChange={handlePeriodChange}
        />
      }
    >
      {model ? (
        <BarLineChart
          title={`${title}, ${period}`}
          columns={model.columns}
          series={model.series}
          currency={model.currency}
        />
      ) : null}
    </OverviewCardFrame>
  );
}

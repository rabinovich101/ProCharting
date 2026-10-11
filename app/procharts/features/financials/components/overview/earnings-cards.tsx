'use client';

import type { DotPlotPointInput } from '@/features/financials/components/charts/chart-types';
import { DotPlotChart } from '@/features/financials/components/charts/dot-plot-chart';
import { CardToggle } from '@/features/financials/components/overview/card-toggle';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import type {
  EarningsCardModel,
  EarningsPoint,
  FinancialsPeriodMode,
  OverviewCard,
  PeriodModels,
} from '@/features/financials/types';

/** Annual needs per-year consensus estimates (TradingView's quote websocket, Phase 4). */
const EARNINGS_PERIODS: readonly FinancialsPeriodMode[] = ['quarterly'];

/** "Next: Nov 5, 2026" → the muted key "Next:" and the ink value "Nov 5, 2026". */
export const splitMetaText = (text: string): { key: string; value: string } => {
  const index = text.indexOf(': ');
  return index < 0
    ? { key: '', value: text }
    : { key: text.slice(0, index + 1), value: text.slice(index + 2) };
};

/** An earnings point as the dot plot draws it and its tooltip prints it. */
export const toDotPoint = (point: EarningsPoint): DotPlotPointInput => ({
  id: point.period,
  label: point.label,
  actual: point.actual,
  estimate: point.estimate,
  isReported: point.isReported,
  tooltip: {
    dateText: point.dateText,
    actualText: point.actualText,
    estimateText: point.estimateText,
    surpriseText: point.surprise?.text ?? null,
    surprisePercentText: point.surprisePercent?.text ?? null,
    isBeat: point.isBeat,
  },
});

function CardMeta({ text }: { text: string }) {
  const { key, value } = splitMetaText(text);
  return (
    <span className="fin-meta">
      {key ? `${key} ` : null}
      <span className="value">{value}</span>
    </span>
  );
}

interface EarningsCardProps {
  title: string;
  card: OverviewCard<PeriodModels<EarningsCardModel>>;
}

/**
 * One Earnings card (TradingView): the last four reported quarters and the next one as actual dots
 * over hollow estimate rings. Quarterly only, its Annual button disabled.
 */
function EarningsCard({ title, card }: EarningsCardProps) {
  const model = card.status === 'ready' ? card.model.quarterly : null;
  return (
    <OverviewCardFrame
      title={title}
      unavailableMessage={readCardMessage(card)}
      meta={model?.nextReleaseText ? <CardMeta text={model.nextReleaseText} /> : null}
      toggle={<CardToggle value="quarterly" availablePeriods={EARNINGS_PERIODS} />}
    >
      {model ? (
        <DotPlotChart
          title={`${title}, quarterly, actual against estimate`}
          points={model.points.map(toDotPoint)}
          unit={model.currency}
        />
      ) : null}
    </OverviewCardFrame>
  );
}

interface EarningsCardsProps {
  revenue: OverviewCard<PeriodModels<EarningsCardModel>>;
  eps: OverviewCard<PeriodModels<EarningsCardModel>>;
}

/** The Earnings section's two cards: Revenue, then Earnings (EPS) with its next report date. */
export function EarningsCards({ revenue, eps }: EarningsCardsProps) {
  return (
    <div className="fin-cards">
      <EarningsCard title="Revenue" card={revenue} />
      <EarningsCard title="Earnings" card={eps} />
    </div>
  );
}

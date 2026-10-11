'use client';

import {
  describeWaterfallFigures,
  labelChartWithFigures,
} from '@/features/financials/components/charts/chart-figure-text';
import { SideLegend } from '@/features/financials/components/charts/chart-legend';
import type { WaterfallChartStep } from '@/features/financials/components/charts/chart-types';
import { WaterfallChart } from '@/features/financials/components/charts/waterfall-chart';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import { WATERFALL_ROLE_COLORS } from '@/features/financials/lib/waterfall';
import type { CapitalStructureModel, OverviewCard } from '@/features/financials/types';

/** Market cap with Debt stacked on it, Cash hanging from that total, then Enterprise value. */
const buildSteps = (model: CapitalStructureModel): WaterfallChartStep[] => [
  {
    id: 'market-cap',
    label: 'Market cap',
    tooltipLabel: 'Market cap',
    kind: 'start',
    value: model.marketCap.value,
  },
  {
    id: 'debt',
    label: 'Debt',
    tooltipLabel: 'Debt',
    kind: 'increase',
    value: model.debt.value,
    stacksOnPrevious: true,
  },
  {
    id: 'cash',
    label: 'Cash & equivalents',
    tooltipLabel: 'Cash & equivalents',
    kind: 'decrease',
    value: model.cash.value === null ? null : -model.cash.value,
  },
  {
    id: 'enterprise-value',
    label: 'Enterprise value',
    tooltipLabel: 'Enterprise value',
    kind: 'subtotal',
    value: model.enterpriseValue.value,
  },
];

/**
 * Capital structure (TradingView): the split waterfall from market cap to enterprise value beside
 * its side legend, the amounts unsigned and Enterprise value as the total row. Drawn without a
 * help glyph. The chart's name carries every step as its tooltip prints it.
 */
export function CapitalStructureCard({ card }: { card: OverviewCard<CapitalStructureModel> }) {
  const model = card.status === 'ready' ? card.model : null;
  const steps = model ? buildSteps(model) : [];
  return (
    <OverviewCardFrame
      title="Capital structure"
      hasHelp={false}
      unavailableMessage={readCardMessage(card)}
    >
      {model ? (
        <div className="fin-chart-split">
          <WaterfallChart
            title={labelChartWithFigures(
              'Capital structure',
              describeWaterfallFigures(steps, 'split', model.currency),
            )}
            variant="split"
            steps={steps}
            currency={model.currency}
          />
          <SideLegend
            rows={[
              {
                id: 'market-cap',
                label: 'Market cap',
                valueText: model.marketCap.text,
                colorVar: WATERFALL_ROLE_COLORS.start,
              },
              {
                id: 'debt',
                label: 'Debt',
                valueText: model.debt.text,
                colorVar: WATERFALL_ROLE_COLORS.add,
              },
              {
                id: 'cash',
                label: 'Cash & equivalents',
                valueText: model.cash.text,
                colorVar: WATERFALL_ROLE_COLORS.subtract,
              },
              {
                id: 'enterprise-value',
                label: 'Enterprise value',
                valueText: model.enterpriseValue.text,
                colorVar: WATERFALL_ROLE_COLORS.total,
                isTotal: true,
              },
            ]}
          />
        </div>
      ) : null}
    </OverviewCardFrame>
  );
}

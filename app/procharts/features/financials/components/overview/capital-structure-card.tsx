'use client';

import {
  describeWaterfallFigures,
  labelChartWithFigures,
} from '@/features/financials/lib/chart-figure-text';
import { SideLegend } from '@/features/financials/components/charts/chart-legend';
import { WaterfallChart } from '@/features/financials/components/charts/waterfall-chart';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import {
  buildCapitalStructureLegendRows,
  buildCapitalStructureSteps,
} from '@/features/financials/lib/overview/overview-chart-inputs';
import type { CapitalStructureModel, OverviewCard } from '@/features/financials/types';

/**
 * Capital structure (TradingView): the split waterfall from market cap to enterprise value beside
 * its side legend, the amounts unsigned and Enterprise value as the total row. Drawn without a
 * help glyph. The chart's name carries every step as its tooltip prints it.
 */
export function CapitalStructureCard({ card }: { card: OverviewCard<CapitalStructureModel> }) {
  const model = card.status === 'ready' ? card.model : null;
  const steps = model ? buildCapitalStructureSteps(model) : [];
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
          <SideLegend rows={buildCapitalStructureLegendRows(model)} />
        </div>
      ) : null}
    </OverviewCardFrame>
  );
}

import { useState } from 'react';

import type {
  EarningsCardModel,
  FinancialsPeriodMode,
  OverviewCard,
  PeriodModels,
} from '../../../../procharts/features/financials/types.ts';
import {
  listCardPeriods,
  readCardMessage,
  resolveCardPeriod,
  splitMetaText,
  toDotPoint,
} from '../lib/financials-view-models';
import { DotPlotChart } from './charts/dot-plot-chart';
import { FinCard, type SectionMeta } from './fin-section';
import { CardToggle } from './period-controls';

/** "Next: Nov 5, 2026" as a card meta: the muted "Next:" and the ink date. */
const toCardMeta = (text: string | null): SectionMeta | null => {
  if (text === null) return null;
  const { key, value } = splitMetaText(text);
  return { label: key, value };
};

/**
 * One Earnings card (the web's `EarningsCard`): the last four reported periods and the next one
 * as actual dots over hollow estimate rings, the next report date ("Next: Nov 5, 2026") on the
 * head. It opens on Quarterly; Annual is disabled until the quote document gives it a reported
 * year. The chart is keyed on the mode, so a switch draws it afresh with nothing selected.
 */
function EarningsCard({
  title,
  card,
  testID,
}: {
  title: string;
  card: OverviewCard<PeriodModels<EarningsCardModel>>;
  testID: string;
}): React.JSX.Element {
  const [selectedPeriod, setSelectedPeriod] = useState<FinancialsPeriodMode>('quarterly');
  const models = card.status === 'ready' ? card.model : null;
  const availablePeriods = listCardPeriods(models);
  const period = resolveCardPeriod(selectedPeriod, availablePeriods);
  const model = models?.[period] ?? null;
  return (
    <FinCard
      testID={testID}
      title={title}
      meta={toCardMeta(model?.nextReleaseText ?? null)}
      unavailableMessage={readCardMessage(card)}
      controlKind="toggle"
      control={
        <CardToggle
          testID={`${testID}-period`}
          value={period}
          availablePeriods={availablePeriods}
          onPeriodChange={setSelectedPeriod}
        />
      }
    >
      {model === null ? null : (
        <DotPlotChart
          key={period}
          testID={`${testID}-chart`}
          title={`${title}, ${period}, actual against estimate`}
          points={model.points.map(toDotPoint)}
          unit={model.currency}
        />
      )}
    </FinCard>
  );
}

/**
 * The Overview Earnings section: the Revenue card, then the Earnings card with its next report
 * date, each a dot plot. A fragment, so the section's column spaces the two 32 apart.
 */
export function EarningsCards({
  revenue,
  eps,
}: {
  revenue: OverviewCard<PeriodModels<EarningsCardModel>>;
  eps: OverviewCard<PeriodModels<EarningsCardModel>>;
}): React.JSX.Element | null {
  return (
    <>
      <EarningsCard testID="overview-card-earnings-revenue" title="Revenue" card={revenue} />
      <EarningsCard testID="overview-card-earnings-eps" title="Earnings" card={eps} />
    </>
  );
}

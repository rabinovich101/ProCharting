import { useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import type {
  CapitalStructureModel,
  FinancialsPeriodMode,
  OverviewCard,
  PeriodModels,
  RevenueConversionModel,
} from '../../../../procharts/features/financials/types.ts';
import { finLayout } from '../lib/financials-layout';
import {
  buildCapitalStructureLegendRows,
  buildCapitalStructureSteps,
  describeWaterfallFigures,
  isRevenueConversionFolded,
  labelChartWithFigures,
  listCardPeriods,
  PHONE_WINDOW_MAX_WIDTH,
  readCardMessage,
  resolveCardPeriod,
  toRevenueConversionSteps,
} from '../lib/financials-view-models';
import { SideLegend } from './charts/chart-legend';
import { WaterfallChart } from './charts/waterfall-chart';
import { FinCard } from './fin-section';
import { CardToggle } from './period-controls';

/**
 * Key facts › Capital structure (the web's `CapitalStructureCard`, `.pc-native-fin-ov-split`): the
 * split waterfall from market cap to enterprise value and its side legend in two equal columns 20
 * apart, the legend centred on the plot, the amounts unsigned and Enterprise value the total row.
 * No help glyph. The chart's name carries every step as its tooltip prints it. The chart's column
 * stacks over the legend's, so its tooltip draws over the legend's text on iOS too.
 */
export function CapitalStructureCard({
  card,
}: {
  card: OverviewCard<CapitalStructureModel>;
}): React.JSX.Element | null {
  const model = card.status === 'ready' ? card.model : null;
  const steps = model === null ? [] : buildCapitalStructureSteps(model);
  return (
    <FinCard
      testID="overview-card-capital-structure"
      title="Capital structure"
      hasHelp={false}
      unavailableMessage={readCardMessage(card)}
    >
      {model === null ? null : (
        <View style={styles.split}>
          <View style={styles.chartColumn}>
            <WaterfallChart
              testID="overview-card-capital-structure-chart"
              title={labelChartWithFigures(
                'Capital structure',
                describeWaterfallFigures(steps, 'split', model.currency),
              )}
              variant="split"
              steps={steps}
              currency={model.currency}
            />
          </View>
          <View style={styles.legendColumn}>
            <SideLegend rows={buildCapitalStructureLegendRows(model)} />
          </View>
        </View>
      )}
    </FinCard>
  );
}

const REVENUE_CONVERSION_TITLE = 'Revenue to profit conversion';

/**
 * Growth and Profitability › Revenue to profit conversion (the web's `RevenueConversionCard`): the
 * latest fiscal year's (or quarter's) waterfall from revenue to net income with a right value axis
 * and no legend, under the Annual | Quarterly toggle (Annual until the reader picks; a mode whose
 * latest period lacks the cost lines is disabled). On a phone window of 567 or less, and in
 * TradingView's area bands on a tablet (D7), Gross profit to Net income fold into Expenses &
 * adjustments. The chart is keyed on the mode, so a switch draws it afresh with nothing selected.
 */
export function RevenueConversionCard({
  card,
}: {
  card: OverviewCard<PeriodModels<RevenueConversionModel>>;
}): React.JSX.Element | null {
  const [selectedPeriod, setSelectedPeriod] = useState<FinancialsPeriodMode>('annual');
  const { width } = useWindowDimensions();
  const models = card.status === 'ready' ? card.model : null;
  const availablePeriods = listCardPeriods(models);
  const period = resolveCardPeriod(selectedPeriod, availablePeriods);
  const model = models?.[period] ?? null;
  const isFolded = isRevenueConversionFolded({
    isPhoneWindow: width <= PHONE_WINDOW_MAX_WIDTH,
    windowWidth: width,
    areaWidth: width,
  });
  return (
    <FinCard
      testID="overview-card-revenue-conversion"
      title={REVENUE_CONVERSION_TITLE}
      unavailableMessage={readCardMessage(card)}
      controlKind="toggle"
      control={
        <CardToggle
          testID="overview-card-revenue-conversion-period"
          value={period}
          availablePeriods={availablePeriods}
          onPeriodChange={setSelectedPeriod}
        />
      }
    >
      {model === null ? null : (
        <WaterfallChart
          key={period}
          testID="overview-card-revenue-conversion-chart"
          title={`${REVENUE_CONVERSION_TITLE}, ${model.periodLabel}`}
          variant="card"
          steps={toRevenueConversionSteps(model, isFolded)}
          currency={model.currency}
        />
      )}
    </FinCard>
  );
}

const styles = StyleSheet.create({
  split: { flexDirection: 'row', alignItems: 'center', columnGap: finLayout.splitGap },
  chartColumn: { flex: 1, minWidth: 0, zIndex: 1 },
  legendColumn: { flex: 1, minWidth: 0 },
});

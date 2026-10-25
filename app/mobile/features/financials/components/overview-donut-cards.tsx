import { StyleSheet, View } from 'react-native';

import type {
  DividendSummaryModel,
  OverviewCard,
  OwnershipModel,
  SegmentRevenueCardModel,
  ValuationSummaryModel,
} from '../../../../procharts/features/financials/types.ts';
import { finLayout } from '../lib/financials-layout';
import {
  buildDividendSummaryArcs,
  buildDividendSummaryRows,
  buildOwnershipArcs,
  buildOwnershipLegendRows,
  buildValuationSummaryArcs,
  buildValuationSummaryRows,
  buildValuationSummaryTrack,
  describeDonutFigures,
  describeOwnership,
  DIVIDEND_SUMMARY_COLOR_VARS,
  DIVIDEND_SUMMARY_LEGEND,
  labelChartWithFigures,
  readCardMessage,
  splitMetaText,
  VALUATION_SUMMARY_LEGEND,
} from '../lib/financials-view-models';
import { DonutChart } from './charts/donut-chart';
import { ChartLegend, SideLegend } from './charts/chart-legend';
import { FinCard, type SectionMeta } from './fin-section';

// The Overview donut cards (`.pc-native-fin-ov-donut`, `.pc-native-fin-ov-rows`): the donut centred
// 8 under the card head, its chips 8 under it, its rows at the card's width 12 under those.

/**
 * Key facts › Ownership (the web's `OwnershipCard`): free float against closely held shares on a
 * 160 donut, the total in the centre, the side legend 12 under it. Without both counts every value
 * is —.
 */
export function OwnershipCard({
  card,
}: {
  card: OverviewCard<OwnershipModel>;
}): React.JSX.Element | null {
  const model = card.status === 'ready' ? card.model : null;
  return (
    <FinCard
      testID="overview-card-ownership"
      title="Ownership"
      unavailableMessage={readCardMessage(card)}
    >
      {model === null ? null : (
        <>
          <DonutChart
            testID="overview-card-ownership-chart"
            title={describeOwnership(model)}
            layout="segments"
            size={160}
            arcs={buildOwnershipArcs(model)}
            centerText={model.totalText}
          />
          <View style={styles.rows}>
            <SideLegend
              testID="overview-card-ownership-rows"
              rows={buildOwnershipLegendRows(model)}
            />
          </View>
        </>
      )}
    </FinCard>
  );
}

/**
 * Valuation › Summary (the web's `ValuationSummaryCard`): market cap in the centre of a wide
 * track, TTM revenue and net income as percent-of-market-cap arcs on two rings, the chips 8 under
 * the donut, then P/E and P/S as plain rows 12 under the chips (the native order: TradingView's
 * phone page stacks them). The donut's name carries the figures its tooltips print.
 */
export function ValuationSummaryCard({
  card,
}: {
  card: OverviewCard<ValuationSummaryModel>;
}): React.JSX.Element | null {
  const model = card.status === 'ready' ? card.model : null;
  const arcs = model === null ? [] : buildValuationSummaryArcs(model);
  const track = model === null ? undefined : buildValuationSummaryTrack(model);
  return (
    <FinCard
      testID="overview-card-valuation-summary"
      title="Summary"
      unavailableMessage={readCardMessage(card)}
    >
      {model === null ? null : (
        <>
          <DonutChart
            testID="overview-card-valuation-summary-chart"
            title={labelChartWithFigures('Summary', describeDonutFigures(arcs, track))}
            layout="rings"
            size={160}
            arcs={arcs}
            centerText={model.marketCap.text}
            track={track}
          />
          <View style={styles.chips}>
            <ChartLegend
              testID="overview-card-valuation-summary-chips"
              items={VALUATION_SUMMARY_LEGEND}
            />
          </View>
          <View style={styles.rows}>
            <SideLegend
              testID="overview-card-valuation-summary-rows"
              rows={buildValuationSummaryRows(model)}
              isPlain={true}
            />
          </View>
        </>
      )}
    </FinCard>
  );
}

/**
 * One Segment revenue card (the web's `SegmentRevenueCard`): "Period: <year>" on the head while
 * it has data, the newest period's 160 donut 26 under the head (exact shares, no track, no centre
 * text) and its chips 8 under it, in donut order. A card without data keeps its head over its
 * line.
 */
function SegmentRevenueCard({
  title,
  card,
  testID,
}: {
  title: string;
  card: OverviewCard<SegmentRevenueCardModel>;
  testID: string;
}): React.JSX.Element {
  const model = card.status === 'ready' ? card.model : null;
  const period = model === null ? null : splitMetaText(`Period: ${model.periodLabel}`);
  const meta: SectionMeta | null =
    period === null ? null : { label: period.key, value: period.value };
  return (
    <FinCard
      testID={testID}
      title={title}
      meta={meta}
      headBottom={finLayout.segmentDonutTop}
      unavailableMessage={readCardMessage(card)}
    >
      {model === null ? null : (
        <>
          <DonutChart
            testID={`${testID}-chart`}
            title={model.ariaLabel}
            layout="segments"
            size={160}
            arcs={model.arcs}
            hasTrack={false}
            minArcShare={0}
          />
          <View style={styles.chips}>
            <ChartLegend testID={`${testID}-chips`} items={model.legend} />
          </View>
        </>
      )}
    </FinCard>
  );
}

/**
 * Segment revenue: the By source/business card, then the By country card. A fragment, so the
 * section's column spaces the two 32 apart.
 */
export function SegmentRevenueCards({
  bySource,
  byCountry,
}: {
  bySource: OverviewCard<SegmentRevenueCardModel>;
  byCountry: OverviewCard<SegmentRevenueCardModel>;
}): React.JSX.Element | null {
  return (
    <>
      <SegmentRevenueCard
        testID="overview-card-segments-source"
        title="By source/business"
        card={bySource}
      />
      <SegmentRevenueCard
        testID="overview-card-segments-country"
        title="By country"
        card={byCountry}
      />
    </>
  );
}

/**
 * Dividends › Dividend summary (the web's `DividendSummaryCard`): the payout ratio against the
 * earnings retained on a 120 donut, the payout in the centre at 600 in the beat colour, the chips
 * 8 under it, then the yield, last payment and its two dates as plain rows 12 under the chips.
 */
export function DividendSummaryCard({
  card,
}: {
  card: OverviewCard<DividendSummaryModel>;
}): React.JSX.Element | null {
  const model = card.status === 'ready' ? card.model : null;
  return (
    <FinCard
      testID="overview-card-dividend-summary"
      title="Dividend summary"
      unavailableMessage={readCardMessage(card)}
    >
      {model === null ? null : (
        <>
          <DonutChart
            testID="overview-card-dividend-summary-chart"
            title={`Payout ratio (TTM) ${model.payoutText}`}
            layout="segments"
            size={120}
            arcs={buildDividendSummaryArcs(model)}
            centerText={model.payoutText}
            centerColorVar={DIVIDEND_SUMMARY_COLOR_VARS.payout}
          />
          <View style={styles.chips}>
            <ChartLegend
              testID="overview-card-dividend-summary-chips"
              items={DIVIDEND_SUMMARY_LEGEND}
            />
          </View>
          <View style={styles.rows}>
            <SideLegend
              testID="overview-card-dividend-summary-rows"
              rows={buildDividendSummaryRows(model)}
              isPlain={true}
            />
          </View>
        </>
      )}
    </FinCard>
  );
}

const styles = StyleSheet.create({
  chips: { paddingTop: finLayout.donutLegendTop },
  rows: { paddingTop: finLayout.donutRowsTop },
});

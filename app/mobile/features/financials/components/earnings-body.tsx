import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type {
  EarningsBlockModel,
  EarningsColumnTooltip,
  EarningsMetric,
  EarningsMetricModel,
} from '../../../../procharts/features/financials/lib/earnings-view-model.ts';
import type {
  FinancialsPeriodMode,
  FinancialsTabBodyProps,
  TabFact,
} from '../../../../procharts/features/financials/types.ts';
import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout } from '../lib/financials-layout';
import {
  buildEarningsTabModel,
  hasPendingSection,
  listEarningsPeriods,
  NO_VALUE,
  resolveEarningsPeriod,
} from '../lib/financials-view-models';
import { toPeriodMetricsTable } from '../lib/period-metrics-rows';
import { GroupedBarChart } from './charts/grouped-bar-chart';
import { TooltipSeriesRow } from './charts/chart-tooltip';
import { FinBody, FinCard, FinCards, FinSection } from './fin-section';
import { FinancialsGlyph } from './financials-glyph';
import { FinancialsState, UnavailableLine } from './financials-state';
import { KeyFactList, type KeyFactItem } from './key-fact-list';
import { PeriodSegment } from './period-controls';
import { PeriodTable } from './period-table';

const HOUR_MS = 3_600_000;

/** The still-preparing line after the symbol, as on Overview. */
const STILL_PREPARING_COPY = 'Statements arrive first; you can keep this open or come back later.';

/** Each metric's chosen mode; the pill opens both on Annual. */
type EarningsPeriodSelection = Readonly<Record<EarningsMetric, FinancialsPeriodMode>>;

const DEFAULT_PERIOD_SELECTION: EarningsPeriodSelection = { eps: 'annual', revenue: 'annual' };

/** Drawn before a projected Next report date, spoken as the fact's `srPrefix`. */
const PROJECTED_MARK = '≈ ';

/** The report session glyph after a confirmed Next report date. */
const SESSION_GLYPH_SIZE = 18;

/** What a screen reader hears after a Next report date with a confirmed session. */
const SESSION_SPOKEN_SUFFIX: Record<NonNullable<TabFact['session']>, string> = {
  'before-open': ', before market open',
  'after-close': ', after market close',
};

/**
 * The Earnings pill (design/gallery/components/native-financials.html `?view=earnings`): the four
 * key facts, then the EPS (adjusted) and Revenue cards 40 apart, the first 24 under the last fact.
 * Each card is its title and Annual | Quarterly segment, the reported-and-estimate chart 16 under
 * them, and the table 16 under the chart's legend. The chosen modes live above the loading branch,
 * so a switch survives the figures arriving. TradingView loading: the "Loading earnings" spinner,
 * the still-preparing state above it; no TradingView document: one line.
 */
export function EarningsBody({
  response,
  isPolling,
  stillPreparing,
  displaySymbol,
  onRetry,
}: FinancialsTabBodyProps): React.JSX.Element {
  const [selectedPeriods, setSelectedPeriods] =
    useState<EarningsPeriodSelection>(DEFAULT_PERIOD_SELECTION);
  // Hour precision: the model counts New York calendar days to the next report date, and New
  // York's midnight falls on the hour.
  const nowHour = Math.floor(Date.now() / HOUR_MS);
  const model = useMemo(
    () => buildEarningsTabModel({ response, isPolling, nowMs: nowHour * HOUR_MS }),
    [response, isPolling, nowHour],
  );
  const factItems = useMemo(
    () => (model.kind === 'ready' ? model.facts.map(toFactItem) : []),
    [model],
  );

  if (model.kind === 'loading') {
    return (
      <View testID="financials-earnings">
        <FinBody>
          {stillPreparing && isPolling && hasPendingSection(response) ? (
            <FinancialsState
              spinner
              copy={`Still preparing ${displaySymbol}. ${STILL_PREPARING_COPY}`}
              actions={[{ label: 'Retry', onPress: onRetry }]}
            />
          ) : null}
          <FinancialsState spinner copy="Loading earnings" />
        </FinBody>
      </View>
    );
  }

  if (model.kind === 'unavailable') {
    return (
      <View testID="financials-earnings">
        <FinBody>
          <FinSection>
            <UnavailableLine text={model.message} />
          </FinSection>
        </FinBody>
      </View>
    );
  }

  return (
    <View testID="financials-earnings">
      <FinBody>
        <FinSection>
          <KeyFactList testID="earnings-facts" items={factItems} />
          <View style={styles.cards}>
            <FinCards gap={finLayout.earningsCardGap}>
              {model.blocks.map((block) => (
                <EarningsMetricCard
                  key={block.metric}
                  block={block}
                  selectedPeriod={selectedPeriods[block.metric]}
                  onPeriodChange={(period) =>
                    setSelectedPeriods((current) => ({ ...current, [block.metric]: period }))
                  }
                />
              ))}
            </FinCards>
          </View>
        </FinSection>
      </FinBody>
    </View>
  );
}

/**
 * A key fact as the web's `TabKeyFacts` prints it: "≈ " before a projected value (spoken
 * "approximately"), the negative ink fewer than 7 days out, the session glyph after a confirmed
 * report date (spoken ", before market open" / ", after market close"), then the unit.
 */
const toFactItem = (fact: TabFact): KeyFactItem => {
  const session = fact.session ?? null;
  const hasSpokenText = fact.srPrefix !== null || session !== null;
  return {
    key: fact.id,
    label: fact.label,
    value: fact.text,
    unit: fact.unit,
    tone: fact.isSoon ? 'down' : null,
    prefix: fact.srPrefix === null ? undefined : PROJECTED_MARK,
    trailing:
      session === null ? undefined : (
        <FinancialsGlyph name={session} size={SESSION_GLYPH_SIZE} color={FIN_COLORS.inkMuted} />
      ),
    valueAccessibilityLabel: hasSpokenText
      ? `${fact.srPrefix ?? ''}${fact.text}${session === null ? '' : SESSION_SPOKEN_SUFFIX[session]}`
      : undefined,
  };
};

/**
 * One metric's card (the web's `EarningsMetricBlock`): the title and its Annual | Quarterly
 * segment, then the chart and table of the mode shown. The chosen mode is shown while it is
 * available; an unavailable one is disabled and the card shows the other. A mode still loading
 * stays selectable and shows a spinner in place of the chart and table. With neither mode, the
 * title over one muted line.
 */
function EarningsMetricCard({
  block,
  selectedPeriod,
  onPeriodChange,
}: {
  block: EarningsBlockModel;
  selectedPeriod: FinancialsPeriodMode;
  onPeriodChange: (period: FinancialsPeriodMode) => void;
}): React.JSX.Element {
  const periods = listEarningsPeriods(block);
  const testID = `earnings-${block.metric}`;
  if (periods.length === 0) {
    return (
      <FinCard
        testID={testID}
        title={block.title}
        hasHelp={false}
        unavailableMessage={block.unavailableMessage}
      />
    );
  }

  const mode = resolveEarningsPeriod(selectedPeriod, block);
  const state = block[mode];
  return (
    <FinCard
      testID={testID}
      title={block.title}
      hasHelp={false}
      controlKind="segment"
      headBottom={finLayout.earningsHeadToChart}
      control={
        <PeriodSegment
          testID={`${testID}-period`}
          value={mode}
          availablePeriods={periods}
          onPeriodChange={onPeriodChange}
        />
      }
    >
      {state.status === 'ready' ? (
        // Keyed on the mode shown, chosen or resolved: any change opens the chart on its newest
        // page with nothing selected (the web's `pagedMode` reset).
        <EarningsMetricContent
          key={mode}
          testID={testID}
          title={block.title}
          model={state.model}
        />
      ) : state.status === 'loading' ? (
        <FinancialsState spinner copy={`Loading ${mode} ${block.title}`} />
      ) : null}
    </FinCard>
  );
}

/**
 * The paged reported-and-estimate chart under the forecast hatch (the y labels centred on their
 * rules), then the table 8 under the chart's block (16 under its legend), run to the screen's
 * edges. The chart keeps its own page.
 */
function EarningsMetricContent({
  title,
  model,
  testID,
}: {
  title: string;
  model: EarningsMetricModel;
  testID: string;
}): React.JSX.Element {
  const [chartPage, setChartPage] = useState(0);
  const table = useMemo(() => toPeriodMetricsTable(model.table), [model.table]);
  return (
    <>
      <GroupedBarChart
        testID={`${testID}-chart`}
        title={`${title}, ${model.mode}, reported and estimate`}
        columns={model.columns}
        series={model.series}
        currency={model.currency}
        pageFromNewest={chartPage}
        onPageChange={setChartPage}
        forecastFromIndex={model.forecastFromIndex}
        centreAxisLabels
        renderTooltip={(columnIndex) => {
          const tooltip = model.tooltips[columnIndex];
          return tooltip ? <EarningsTooltipRows tooltip={tooltip} model={model} /> : null;
        }}
      />
      <View style={styles.table}>
        <PeriodTable
          testID={`${testID}-table`}
          name={title}
          leadHead={table.leadHead}
          columns={table.columns}
          rows={table.rows}
          resetKey={`${model.mode}|${model.columns.length}`}
        />
      </View>
    </>
  );
}

/**
 * The selected column's tooltip rows (the web's `EarningsTooltipRows`): Date with no dot, only
 * when a report date is known; Reported and Estimate with their series dots; then Surprise in the
 * beat or miss colour with its percent in brackets. A missing figure prints — with no unit.
 */
function EarningsTooltipRows({
  tooltip,
  model,
}: {
  tooltip: EarningsColumnTooltip;
  model: EarningsMetricModel;
}): React.JSX.Element {
  const [reported, estimate] = model.series;
  if (reported === undefined || estimate === undefined) {
    throw new RangeError('An earnings model carries a Reported and an Estimate series.');
  }
  const { currency } = model;
  return (
    <>
      {tooltip.dateText === null ? null : (
        <TooltipSeriesRow label="Date" colorVar={null} text={tooltip.dateText} unit={null} />
      )}
      <TooltipSeriesRow
        label={reported.label}
        colorVar={reported.colorVar}
        text={tooltip.reportedText ?? NO_VALUE}
        unit={tooltip.reportedText === null ? null : currency}
      />
      <TooltipSeriesRow
        label={estimate.label}
        colorVar={estimate.colorVar}
        text={tooltip.estimateText ?? NO_VALUE}
        unit={tooltip.estimateText === null ? null : currency}
      />
      {tooltip.surprise === null ? null : (
        <TooltipSeriesRow
          label="Surprise"
          colorVar={null}
          text={tooltip.surprise.text}
          unit={currency}
          shareText={tooltip.surprise.percentText}
          tone={tooltip.surprise.tone}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  cards: { marginTop: finLayout.earningsFactsToCard },
  table: { marginTop: finLayout.earningsPagedToTable, marginHorizontal: -layout.inset },
});

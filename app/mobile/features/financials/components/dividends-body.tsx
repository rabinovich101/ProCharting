import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { DividendsHistoryState } from '../../../../procharts/features/financials/lib/dividends-view-model.ts';
import type {
  FinancialsTabBodyProps,
  TabFact,
} from '../../../../procharts/features/financials/types.ts';
import { layout } from '../../../theme/tokens';
import { finLayout } from '../lib/financials-layout';
import { buildDividendsTabModel, hasPendingSection } from '../lib/financials-view-models';
import { toPeriodMetricsTable } from '../lib/period-metrics-rows';
import { BarLineChart } from './charts/bar-line-chart';
import { FinBody, FinSection } from './fin-section';
import { FinancialsState, UnavailableLine } from './financials-state';
import { EmptyFact } from './fund-holdings-empty';
import { KeyFactList, type KeyFactItem } from './key-fact-list';
import { PayoutHistory } from './payout-history';
import { PeriodTable } from './period-table';

const MINUTE_MS = 60_000;

/** TradingView's top stats as key facts: the label over the value and its unit ("0.27 USD"). */
const toKeyFactItems = (facts: readonly TabFact[]): KeyFactItem[] =>
  facts.map((fact) => ({ key: fact.id, label: fact.label, value: fact.text, unit: fact.unit }));

/**
 * The Dividends pill (gallery `?view=dividends-aapl`, `?view=dividends`), the web's DividendsTab.
 * A payer: TradingView's four top stats, the annual dividend history 24 under them (the large
 * bar/line chart, paged seven fiscal years from the newest, the pagers only when it has more),
 * its Metrics table 16 under the chart's block and run to the screen's edges, then the payout
 * history 48 under that section, every distribution with no "Show more". The history takes a
 * "Loading dividend history" spinner or its one line in place of the chart and the table; a
 * missing payout source omits the second section. A non-payer is the settled "No dividends" fact;
 * a missing TradingView document is one line; a loading one is the "Loading dividends" spinner,
 * under the still preparing state when the document keeps preparing.
 */
export function DividendsBody({
  response,
  isPolling,
  stillPreparing,
  isDepositaryReceipt,
  displaySymbol,
  onRetry,
}: FinancialsTabBodyProps): React.JSX.Element {
  const [chartPage, setChartPage] = useState(0);

  // Minute precision is enough: `nowMs` dates only the Statistics Current price, which the
  // history does not read (the web tab's bucket).
  const nowMinute = Math.floor(Date.now() / MINUTE_MS);
  const model = useMemo(
    () =>
      buildDividendsTabModel({
        response,
        isPolling,
        isDepositaryReceipt,
        displaySymbol,
        nowMs: nowMinute * MINUTE_MS,
      }),
    [response, isPolling, isDepositaryReceipt, displaySymbol, nowMinute],
  );

  if (model.kind === 'loading') {
    return (
      <View testID="financials-dividends">
        <FinBody>
          {stillPreparing && isPolling && hasPendingSection(response) ? (
            <FinancialsState
              spinner
              copy={`Still preparing ${displaySymbol}. Statements arrive first; you can keep this open or come back later.`}
              actions={[{ label: 'Retry', onPress: onRetry }]}
            />
          ) : null}
          <FinancialsState testID="dividends-loading" spinner copy="Loading dividends" />
        </FinBody>
      </View>
    );
  }
  if (model.kind === 'unavailable') {
    return (
      <View testID="financials-dividends">
        <FinBody>
          <FinSection>
            <UnavailableLine testID="dividends-unavailable" text={model.message} />
          </FinSection>
        </FinBody>
      </View>
    );
  }
  if (model.kind === 'non-payer') {
    return (
      <View testID="financials-dividends">
        <EmptyFact testID="dividends-empty" title="No dividends" message={model.message} />
      </View>
    );
  }
  const { payouts } = model;
  return (
    <View testID="financials-dividends">
      <FinBody>
        <FinSection testID="dividends-history">
          <KeyFactList testID="dividends-facts" items={toKeyFactItems(model.facts)} />
          <DividendHistoryBlock
            history={model.history}
            chartPage={chartPage}
            onChartPageChange={setChartPage}
          />
        </FinSection>
        {payouts.status === 'absent' ? null : (
          <FinSection>
            <PayoutHistory testID="dividends-payout-history" payouts={payouts} />
          </FinSection>
        )}
      </FinBody>
    </View>
  );
}

/**
 * The annual history 24 under the key facts: the paged chart and its Metrics table, a spinner
 * while its sources load, or one line in their place.
 */
function DividendHistoryBlock({
  history,
  chartPage,
  onChartPageChange,
}: {
  history: DividendsHistoryState;
  chartPage: number;
  onChartPageChange: (pageFromNewest: number) => void;
}): React.JSX.Element {
  return (
    <View style={styles.block}>
      {history.status === 'loading' ? (
        <FinancialsState testID="dividend-history-loading" spinner copy="Loading dividend history" />
      ) : history.status === 'unavailable' ? (
        <UnavailableLine testID="dividend-history-unavailable" text={history.message} />
      ) : (
        <DividendHistoryChart
          history={history}
          chartPage={chartPage}
          onChartPageChange={onChartPageChange}
        />
      )}
    </View>
  );
}

/**
 * The large bar/line chart (dividends per share bars on the right axis, the FY yield line on the
 * left), then its Metrics table 16 under the chart's block, run to the screen's edges and opened
 * on its newest years.
 */
function DividendHistoryChart({
  history,
  chartPage,
  onChartPageChange,
}: {
  history: Extract<DividendsHistoryState, { status: 'ready' }>;
  chartPage: number;
  onChartPageChange: (pageFromNewest: number) => void;
}): React.JSX.Element {
  const { columns, series, table } = history;
  const tableInput = useMemo(() => toPeriodMetricsTable(table), [table]);
  return (
    <>
      <BarLineChart
        testID="dividend-history-chart"
        variant="large"
        title="Dividend history, annual"
        columns={columns}
        series={series}
        currency={table.currency}
        pageFromNewest={chartPage}
        onPageChange={onChartPageChange}
      />
      <View style={styles.table}>
        <PeriodTable
          testID="dividend-metrics-table"
          name={table.ariaLabel}
          leadHead={tableInput.leadHead}
          columns={tableInput.columns}
          rows={tableInput.rows}
          resetKey={String(columns.length)}
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: finLayout.factsToChart },
  table: { marginTop: finLayout.pagedToTable, marginHorizontal: -layout.inset },
});

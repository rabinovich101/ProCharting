import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import type { FundDocumentState } from '../../../../procharts/features/financials/lib/fund/fund-document.ts';
import type { FinancialsReady } from '../../../../procharts/types/financials.ts';
import type {
  TradingViewFundDocument,
  TradingViewFundScanDocument,
} from '../../../../../packages/scanner-core/src/financials/document.ts';
import { layout } from '../../../theme/tokens';
import { finLayout } from '../lib/financials-layout';
import {
  buildFundClassificationRows,
  buildFundKeyStats,
  buildFundReturnsRows,
  FUND_AUM_RANGES,
  FUND_FLOWS_RANGES,
  FUND_RETURN_COLUMNS,
  isExchangeTradedNote,
  readFundDocumentState,
  readFundScanState,
  readFundSeriesState,
} from '../lib/financials-view-models';
import { FinBody, FinSection } from './fin-section';
import { UnavailableLine } from './financials-state';
import { FundDividendsSection } from './fund-profile-dividends';
import { FundExposureSection } from './fund-profile-exposure';
import { FundInfoSection } from './fund-profile-info';
import { FUND_DATA_UNAVAILABLE, FundSectionSpinner } from './fund-profile-states';
import { FundSeriesSection } from './fund-series-section';
import { KeyFactList } from './key-fact-list';
import { PeriodTable, type PeriodTableColumn, type PeriodTableRow } from './period-table';

/** Returns has no lead head: TradingView leaves the label column's head empty. */
const RETURNS_LEAD_HEAD = { title: '' } as const;

const RETURN_COLUMNS: readonly PeriodTableColumn[] = FUND_RETURN_COLUMNS.map((column) => ({
  id: column.period,
  label: column.label,
}));

/** Key stats: the scan document's six pairs, or the website's line when it is not ready. */
function KeyStatsSection({
  scan,
}: {
  scan: FundDocumentState<TradingViewFundScanDocument>;
}): React.JSX.Element {
  return (
    <FinSection testID="fund-key-stats" title="Key stats" variant="fund">
      {scan.status === 'ready' ? (
        <KeyFactList
          variant="fund"
          items={buildFundKeyStats(scan.document).map((stat) => ({
            key: stat.id,
            label: stat.label,
            value: stat.text,
            unit: stat.unit,
          }))}
        />
      ) : (
        <UnavailableLine text={FUND_DATA_UNAVAILABLE} />
      )}
    </FinSection>
  );
}

/** Classification: the codes we have words for; with none the section goes. */
function ClassificationSection({
  fund,
}: {
  fund: FundDocumentState<TradingViewFundDocument>;
}): React.JSX.Element | null {
  const title = 'Classification';
  if (fund.status !== 'ready') {
    return (
      <FinSection testID="fund-classification" title={title} variant="fund">
        {fund.status === 'loading' ? (
          <FundSectionSpinner label={title} />
        ) : (
          <UnavailableLine text={FUND_DATA_UNAVAILABLE} />
        )}
      </FinSection>
    );
  }
  const rows = buildFundClassificationRows(fund.document.classification);
  if (rows.length === 0) return null;
  return (
    <FinSection testID="fund-classification" title={title} variant="fund">
      <KeyFactList
        variant="fund"
        items={rows.map((row) => ({ key: row.id, label: row.label, value: row.value }))}
      />
    </FinSection>
  );
}

/**
 * Returns (`.pc-native-fin-table.is-returns`): price performance and NAV total return in the
 * period table's frozen 200 column beside six 144 periods, edge to edge, open at the first period;
 * each figure in its up or down tone.
 */
function ReturnsSection({
  scan,
}: {
  scan: FundDocumentState<TradingViewFundScanDocument>;
}): React.JSX.Element {
  const rows = useMemo(
    (): PeriodTableRow[] =>
      scan.status === 'ready'
        ? buildFundReturnsRows(scan.document).map((row) => ({
            id: row.id,
            label: row.label,
            height: finLayout.returnsRow,
            cells: row.cells.map((cell) => ({ text: cell.text, tone: cell.tone })),
          }))
        : [],
    [scan],
  );
  return (
    <FinSection testID="fund-returns" title="Returns" variant="fund">
      {scan.status === 'ready' ? (
        <View style={styles.bleed}>
          <PeriodTable
            testID="fund-returns-table"
            name="Returns"
            leadHead={RETURNS_LEAD_HEAD}
            columns={RETURN_COLUMNS}
            rows={rows}
            columnWidth={finLayout.returnsColumn}
            lastColumnWidth={finLayout.returnsColumn}
            opensAt="start"
            variant="returns"
          />
        </View>
      ) : (
        <UnavailableLine text={FUND_DATA_UNAVAILABLE} />
      )}
    </FinSection>
  );
}

/**
 * The fund Profile tab: TradingView's ETF page (gallery `?view=profile`, `?view=profile-vxx`) in the
 * website's order: Key stats, Fund info, Classification, Returns, What's in the fund, Dividends,
 * Assets under management (AUM), Fund Flows. Key stats and Returns read the scan document, AUM and
 * Fund Flows the series document, the rest the fund document, each section with its own spinner or
 * the website's line. An exchange-traded note draws no Classification, What's in the fund or
 * Dividends; it keeps AUM and Fund Flows.
 */
export function FundProfileBody({
  response,
  isPolling,
  onHoldingsOpen,
}: {
  response: FinancialsReady;
  isPolling: boolean;
  onHoldingsOpen: () => void;
}): React.JSX.Element {
  // The documents are validated once per answer, not on every render.
  const scan = useMemo(() => readFundScanState(response, isPolling), [response, isPolling]);
  const fund = useMemo(() => readFundDocumentState(response, isPolling), [response, isPolling]);
  const series = useMemo(() => readFundSeriesState(response, isPolling), [response, isPolling]);
  const isNote = fund.status === 'ready' && isExchangeTradedNote(fund.document);
  // Sections with state are keyed on the symbol (each key its own), so a new symbol opens them
  // afresh: the series on 1M, Dividends cut to seven rows.
  return (
    <View testID="fund-profile">
      <FinBody>
        <KeyStatsSection scan={scan} />
        <FundInfoSection key={`info:${response.ticker}`} fund={fund} />
        {isNote ? null : <ClassificationSection fund={fund} />}
        <ReturnsSection scan={scan} />
        {isNote ? null : <FundExposureSection fund={fund} onHoldingsOpen={onHoldingsOpen} />}
        {isNote ? null : (
          <FundDividendsSection
            key={`dividends:${response.ticker}`}
            fund={fund}
            currency={scan.status === 'ready' ? scan.document.currency : null}
          />
        )}
        <FundSeriesSection
          key={`aum:${response.ticker}`}
          testID="fund-aum"
          kind="aum"
          title="Assets under management (AUM)"
          ranges={FUND_AUM_RANGES}
          series={series}
        />
        <FundSeriesSection
          key={`flows:${response.ticker}`}
          testID="fund-flows"
          kind="flows"
          title="Fund Flows"
          ranges={FUND_FLOWS_RANGES}
          series={series}
        />
      </FinBody>
    </View>
  );
}

const styles = StyleSheet.create({
  bleed: { marginHorizontal: -layout.inset },
});

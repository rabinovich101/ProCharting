import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type {
  FinancialsPeriodMode,
  FinancialsTabBodyProps,
  StatisticsTableModel,
} from '../../../../procharts/features/financials/types.ts';
import { layout } from '../../../theme/tokens';
import { resolveFinancialsColor } from '../lib/financials-colors';
import { finLayout } from '../lib/financials-layout';
import {
  buildStatisticsTabModel,
  hasPendingSection,
  NO_STATEMENTS_COPY,
  STATISTICS_BADGE_TITLES,
} from '../lib/financials-view-models';
import { GroupedBarChart } from './charts/grouped-bar-chart';
import { FinBody, FinCard, FinSection } from './fin-section';
import { FinancialsState } from './financials-state';
import { PeriodSegment } from './period-controls';
import { PeriodTable, type PeriodTableColumn, type PeriodTableRow } from './period-table';

/** `nowMs` only decides whether the latest close is too old to price Current: minute precision. */
const MINUTE_MS = 60_000;

/**
 * Table rows drawn with the pill or a period: more than a phone shows under the chart. The rest
 * mount the next frame. AAOI's Quarterly is 51 columns, about 2,200 cells: drawn at once, the
 * switch blocked about 100 ms on Expo web (580 ms at 4x CPU slowdown); staged, the first rows
 * paint after 63 ms (353 ms).
 */
const FIRST_PAINT_ROWS = 20;

/**
 * The Statistics pill (design/gallery/components/native-financials.html `statistics`): the
 * "Statistics" head with the Annual | Quarterly segment, 40 over the paged P/E and P/CF chart
 * (none charted: no chart), then the grouped table 16 under the chart's block, run to the screen's
 * edges. The table opens on Current; its first rows come with the pill or period, the rest a frame
 * later. A period switch opens the chart on its newest page with nothing selected. While a source
 * the table needs loads, a spinner over "Loading statistics"; with neither SEC statements nor
 * TradingView history, the title over the web's line.
 */
export function StatisticsBody({
  response,
  isPolling,
  stillPreparing,
  isDepositaryReceipt,
  displaySymbol,
  onRetry,
}: FinancialsTabBodyProps): React.JSX.Element {
  const [selectedPeriod, setSelectedPeriod] = useState<FinancialsPeriodMode>('annual');
  const [chartPage, setChartPage] = useState(0);

  const nowMinute = Math.floor(Date.now() / MINUTE_MS);
  const model = useMemo(
    () =>
      buildStatisticsTabModel({
        response,
        period: selectedPeriod,
        isPolling,
        isDepositaryReceipt,
        nowMs: nowMinute * MINUTE_MS,
      }),
    [response, selectedPeriod, isPolling, isDepositaryReceipt, nowMinute],
  );
  const table = model.kind === 'ready' ? model.table : null;
  const columns = useMemo(() => (table === null ? [] : listStatisticsColumns(table)), [table]);
  const rows = useMemo(() => (table === null ? [] : listStatisticsRows(table)), [table]);
  const leadHead = useMemo(
    () => ({ title: 'Metrics', sub: table === null ? null : `Currency: ${table.currency}` }),
    [table],
  );
  // The table opens on its newest columns once per period and column set; so does its staging.
  const resetKey = table === null ? '' : `${table.period}|${columns.length}`;
  const [completeKey, setCompleteKey] = useState<string | null>(null);
  const isComplete = completeKey === resetKey || rows.length <= FIRST_PAINT_ROWS;
  useEffect(() => {
    if (isComplete) return undefined;
    const frame = requestAnimationFrame(() => setCompleteKey(resetKey));
    return (): void => cancelAnimationFrame(frame);
  }, [isComplete, resetKey]);
  const shownRows = useMemo(
    () => (isComplete ? rows : rows.slice(0, FIRST_PAINT_ROWS)),
    [isComplete, rows],
  );

  if (model.kind === 'loading') {
    return (
      <View testID="financials-statistics">
        <FinBody>
          {stillPreparing && isPolling && hasPendingSection(response) ? (
            <FinancialsState
              spinner
              copy={`Still preparing ${displaySymbol}. Statements arrive first; you can keep this open or come back later.`}
              actions={[{ label: 'Retry', onPress: onRetry }]}
            />
          ) : null}
          <FinancialsState spinner copy="Loading statistics" />
        </FinBody>
      </View>
    );
  }

  if (table === null) {
    return (
      <View testID="financials-statistics">
        <FinBody>
          <FinSection>
            <FinCard title="Statistics" hasHelp={false} unavailableMessage={NO_STATEMENTS_COPY} />
          </FinSection>
        </FinBody>
      </View>
    );
  }

  const handlePeriodChange = (next: FinancialsPeriodMode): void => {
    if (next === table.period) return;
    setSelectedPeriod(next);
    setChartPage(0);
  };

  const hasChart = table.chartSeries.length > 0;
  return (
    <View testID="financials-statistics">
      <FinBody>
        <FinSection>
          <FinCard
            title="Statistics"
            hasHelp={false}
            controlKind="segment"
            headBottom={finLayout.statisticsHeadBottom}
            control={
              <PeriodSegment
                testID="statistics-period"
                value={table.period}
                availablePeriods={table.availablePeriods}
                onPeriodChange={handlePeriodChange}
              />
            }
          >
            {hasChart ? (
              <GroupedBarChart
                key={table.period}
                testID="statistics-chart"
                title={`Price to earnings and price to cash flow, ${table.period}`}
                columns={table.chartColumns}
                series={table.chartSeries}
                currency={table.currency}
                unit={null}
                pageFromNewest={chartPage}
                onPageChange={setChartPage}
              />
            ) : null}
            <View style={[styles.table, hasChart && styles.tableUnderChart]}>
              <PeriodTable
                testID="statistics-table"
                name="Statistics"
                leadHead={leadHead}
                columns={columns}
                rows={shownRows}
                resetKey={resetKey}
              />
            </View>
          </FinCard>
        </FinSection>
      </FinBody>
    </View>
  );
}

/**
 * The table's columns: each period's name over its period-end month, then Current over its
 * price's date, which a screen reader hears as "Price as of Oct 9, 2026". Never a link.
 */
const listStatisticsColumns = (table: StatisticsTableModel): PeriodTableColumn[] =>
  table.columns.map((column) => ({
    id: column.id,
    label: column.label,
    dateLabel: column.dateLabel,
    dateAccessibilityLabel:
      column.kind === 'current' && column.dateLabel !== null
        ? `Price as of ${column.dateLabel}`
        : undefined,
  }));

/**
 * The table's rows as the period table draws them (the web's `StatisticsTable`): the unit note or
 * the guard notes first, then each group's 16/700 title row (40 tall, 88 after the first, so 48
 * sits above it) over its rows. A charted row takes its series' accent; the row above it draws
 * its rule in the page tone; a row from another source carries the "TV" badge named for its kind.
 */
const listStatisticsRows = (table: StatisticsTableModel): PeriodTableRow[] => {
  const colorByRowId = new Map(table.chartSeries.map((series) => [series.rowId, series.colorVar]));
  const notes = table.unitNote === null ? table.guardNotes : [table.unitNote, ...table.guardNotes];
  const noteRows = notes.map(
    (note, index): PeriodTableRow => ({
      id: `note-${index}`,
      label: note,
      height: finLayout.row,
      kind: 'note',
      cells: [],
    }),
  );
  const groupRows = table.groups.flatMap((group, groupIndex): PeriodTableRow[] => [
    {
      id: `group-${group.id}`,
      label: group.label,
      height: groupIndex === 0 ? finLayout.row : finLayout.groupRowAfterFirst,
      kind: 'group',
      cells: [],
    },
    ...group.rows.map((row): PeriodTableRow => {
      const colorVar = colorByRowId.get(row.id) ?? null;
      return {
        id: row.id,
        label: row.label,
        height: finLayout.row,
        hasSourceBadge: row.badge !== null,
        sourceBadgeLabel: row.badge === null ? undefined : STATISTICS_BADGE_TITLES[row.badge],
        accentColor: colorVar === null ? null : resolveFinancialsColor(colorVar),
        isBeforeCharted: row.isBeforeCharted,
        cells: row.cells.map((cell) => ({ text: cell.text })),
      };
    }),
  ]);
  return noteRows.concat(groupRows);
};

const styles = StyleSheet.create({
  table: { marginHorizontal: -layout.inset },
  tableUnderChart: { marginTop: finLayout.pagedToTable },
});

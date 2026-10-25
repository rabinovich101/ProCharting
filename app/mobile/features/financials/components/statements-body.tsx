import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type {
  FinancialsPeriodMode,
  StatementKind,
  StatementTableModel,
} from '../../../../procharts/features/financials/types.ts';
import type { FinancialsReady } from '../../../../procharts/types/financials.ts';
import { layout } from '../../../theme/tokens';
import { resolveFinancialsColor } from '../lib/financials-colors';
import { finLayout } from '../lib/financials-layout';
import {
  buildStatementTableModel,
  listDisplayedRows,
  listPeriodModes,
  listStatementKinds,
  STATEMENT_LABELS,
} from '../lib/financials-view-models';
import { FinancialsPills } from './financials-pills';
import { PeriodSegment } from './period-controls';
import { PeriodTable, type PeriodTableRow } from './period-table';

const EMPTY_ROW_IDS: ReadonlySet<string> = new Set();

/**
 * The Statements pill: the statement pills (one table from a TradingView source: no pills), the
 * Annual | Quarterly segment 16 under them, then the statement table 14 under it, run to the
 * screen's edges. Expanded rows belong to a statement and survive a period switch, as on the web.
 * The paged chart above the pills comes in Phase 7 wave 6.
 */
export function StatementsBody({
  response,
  isDepositaryReceipt,
}: {
  response: FinancialsReady;
  isDepositaryReceipt: boolean;
}): React.JSX.Element {
  const [selectedStatement, setSelectedStatement] = useState<StatementKind>('income');
  const [selectedPeriod, setSelectedPeriod] = useState<FinancialsPeriodMode>('annual');
  const [expandedRowIds, setExpandedRowIds] = useState<ReadonlySet<string>>(EMPTY_ROW_IDS);

  const statements = listStatementKinds(response);
  const statement = statements.includes(selectedStatement) ? selectedStatement : statements[0];
  const periods = listPeriodModes(response);
  const period = periods.includes(selectedPeriod) ? selectedPeriod : periods[0];

  const model = useMemo(
    () =>
      statement === undefined || period === undefined
        ? null
        : buildStatementTableModel({ response, statement, period, isDepositaryReceipt }),
    [response, statement, period, isDepositaryReceipt],
  );

  const handleRowToggle = useCallback((rowId: string) => {
    setExpandedRowIds((current) => {
      const next = new Set(current);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }, []);

  const handleStatementSelect = (next: StatementKind): void => {
    if (next === statement) return;
    setSelectedStatement(next);
    setExpandedRowIds(EMPTY_ROW_IDS);
  };

  const leadHead = useMemo(
    () => (model === null ? { title: 'Metrics' } : { title: 'Metrics', sub: `Currency: ${model.currency}` }),
    [model],
  );
  const columns = useMemo(
    () =>
      model === null
        ? []
        : model.columns.map((column) => ({
            id: column.id,
            label: column.label,
            dateLabel: column.dateLabel,
            hasDocument: column.filingUrl !== null,
          })),
    [model],
  );
  const rows = useMemo(
    () =>
      model === null || period === undefined
        ? []
        : listTableRows(model, expandedRowIds, period, handleRowToggle),
    [model, expandedRowIds, period, handleRowToggle],
  );

  if (model === null || statement === undefined || period === undefined) return <View />;

  return (
    <View testID="financials-statements" style={styles.body}>
      <View style={styles.controls}>
        {statements.length > 1 ? (
          <FinancialsPills
            items={statements.map((kind) => ({ id: kind, label: STATEMENT_LABELS[kind] }))}
            selected={statement}
            onPillSelect={handleStatementSelect}
            accessibilityLabel="Statement"
            testIDPrefix="statement-pill"
          />
        ) : null}
        <View style={styles.segment}>
          <PeriodSegment
            testID="statement-period"
            value={period}
            availablePeriods={periods}
            onPeriodChange={setSelectedPeriod}
          />
        </View>
      </View>
      <PeriodTable
        testID="statement-table"
        name={model.source === 'tradingview' ? 'Headline financials' : STATEMENT_LABELS[statement]}
        leadHead={leadHead}
        columns={columns}
        rows={rows}
        resetKey={`${statement}|${period}`}
      />
    </View>
  );
}

/** The model's rows as the period table draws them: the unit note, then the displayed rows. */
const listTableRows = (
  model: StatementTableModel,
  expandedRowIds: ReadonlySet<string>,
  period: FinancialsPeriodMode,
  onRowToggle: (rowId: string) => void,
): PeriodTableRow[] => {
  const colorByRowId = new Map(model.chartSeries.map((series) => [series.rowId, series.colorVar]));
  const note: PeriodTableRow[] =
    model.unitNote === null
      ? []
      : [{ id: 'unit-note', label: model.unitNote, height: finLayout.row, kind: 'note', cells: [] }];
  return note.concat(
    listDisplayedRows(model.rows, expandedRowIds).map(({ row, isExpanded, isBeforeCharted }) => {
      const colorVar = colorByRowId.get(row.id) ?? null;
      return {
        id: row.id,
        label: row.label,
        height: row.hasYoy ? finLayout.rowWithChange : finLayout.row,
        depth: row.depth,
        expansion: row.hasChildren
          ? { isExpanded, onToggle: () => onRowToggle(row.id) }
          : null,
        hasSourceBadge: row.badgeSource === 'tradingview',
        accentColor: colorVar === null ? null : resolveFinancialsColor(colorVar),
        isBeforeCharted,
        showsYoyLabel: colorVar !== null && row.hasYoy && period === 'quarterly',
        cells: row.cells.map((cell) => ({ text: cell.text, change: cell.yoy })),
      };
    }),
  );
};

const styles = StyleSheet.create({
  body: { paddingTop: finLayout.firstSectionTop, paddingBottom: finLayout.bodyBottom },
  controls: { gap: 16, paddingBottom: 14 },
  segment: { paddingHorizontal: layout.inset },
});

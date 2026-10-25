import type { PeriodMetricsTableModel } from '../../../../procharts/features/financials/types.ts';
import type { PeriodTableColumn, PeriodTableRow } from '../components/period-table';
import { resolveFinancialsColor } from './financials-colors.ts';
import { finLayout } from './financials-layout.ts';

/** A period metrics table as `PeriodTable` draws it. */
export interface PeriodMetricsTableInput {
  leadHead: { title: 'Metrics'; sub: `Currency: ${string}` };
  columns: PeriodTableColumn[];
  rows: PeriodTableRow[];
}

/**
 * The table under an Earnings or Dividends chart (the website's `PeriodMetricsTable`): "Metrics"
 * over "Currency: USD", static period heads with no date line, the unit note first, then the
 * charted rows with their accent and the plain rows. A plain row right above a charted one draws
 * its rule in the page tone; each cell keeps its tone (Earnings' Surprise in up or down).
 */
export const toPeriodMetricsTable = (table: PeriodMetricsTableModel): PeriodMetricsTableInput => {
  const unitNote: PeriodTableRow[] =
    table.unitNote === null
      ? []
      : [
          { id: 'unit-note', label: table.unitNote, height: finLayout.row, kind: 'note', cells: [] },
        ];
  const rows = table.rows.map(
    (row, index): PeriodTableRow => ({
      id: row.id,
      label: row.label,
      height: finLayout.row,
      accentColor: row.colorVar === null ? null : resolveFinancialsColor(row.colorVar),
      isBeforeCharted: row.colorVar === null && (table.rows[index + 1]?.colorVar ?? null) !== null,
      cells: row.cells.map((cell) => ({ text: cell.text, tone: cell.tone })),
    }),
  );
  return {
    leadHead: { title: 'Metrics', sub: `Currency: ${table.currency}` },
    columns: table.columns.map((column) => ({ id: column.id, label: column.label })),
    rows: unitNote.concat(rows),
  };
};

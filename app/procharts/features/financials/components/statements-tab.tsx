'use client';

import { useCallback, useId, useMemo, useState, type KeyboardEvent } from 'react';

import { GroupedBarChart } from '@/features/financials/components/charts/grouped-bar-chart';
import { PeriodToggle } from '@/features/financials/components/period-toggle';
import { StatementTable } from '@/features/financials/components/statement-table';
import {
  buildStatementTableModel,
  listPeriodModes,
  listStatementKinds,
  STATEMENT_LABELS,
} from '@/features/financials/lib/statement-view-model';
import type {
  FinancialsPeriodMode,
  StatementKind,
  StatementsTabProps,
} from '@/features/financials/types';

const ROVING_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

const EMPTY_ROW_IDS: ReadonlySet<string> = new Set();

/**
 * The Statements tab (financials-statements.html): the paged chart of the statement's headline
 * rows, the statement pills with the Annual | Quarterly segment, then the statement table.
 *
 * Expanded rows belong to a statement: they reset when the statement changes and survive a period
 * switch, because Annual and Quarterly show the same rows (a row with no quarterly value is
 * hidden, and comes back expanded as it was). The chart returns to its newest page on either.
 */
export function StatementsTab({ response, isDepositaryReceipt }: StatementsTabProps) {
  const idBase = useId();
  const [selectedStatement, setSelectedStatement] = useState<StatementKind>('income');
  const [selectedPeriod, setSelectedPeriod] = useState<FinancialsPeriodMode>('annual');
  const [chartPage, setChartPage] = useState(0);
  const [expandedRowIds, setExpandedRowIds] = useState<ReadonlySet<string>>(EMPTY_ROW_IDS);

  const statements = listStatementKinds(response);
  // A TradingView-sourced answer has one headline table, whatever was selected before.
  const statement = statements.includes(selectedStatement) ? selectedStatement : statements[0];
  const hasStatementPills = statements.length > 1;
  // A filer with quarters and no fiscal year yet opens on Quarterly.
  const periods = listPeriodModes(response);
  const period = periods.includes(selectedPeriod) ? selectedPeriod : periods[0];

  const model = useMemo(
    () => buildStatementTableModel({ response, statement, period, isDepositaryReceipt }),
    [response, statement, period, isDepositaryReceipt],
  );
  const chartColumns = useMemo(() => {
    const labelById = new Map(model.columns.map((column) => [column.id, column.label]));
    return model.chartColumns.map((id) => ({ id, label: labelById.get(id) ?? id }));
  }, [model]);

  const handleStatementSelect = (next: StatementKind) => {
    if (next === statement) return;
    setSelectedStatement(next);
    setExpandedRowIds(EMPTY_ROW_IDS);
    setChartPage(0);
  };

  const handlePeriodChange = (next: FinancialsPeriodMode) => {
    if (next === period) return;
    setSelectedPeriod(next);
    setChartPage(0);
  };

  // Stable, so the memoized table and rows re-render only for what changed.
  const handleRowToggle = useCallback((rowId: string) => {
    setExpandedRowIds((current) => {
      const next = new Set(current);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }, []);

  // Selection follows focus, as on the view's own tab bar: switching fetches nothing.
  const handlePillKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!ROVING_KEYS.has(event.key)) return;
    event.preventDefault();
    const index = statements.indexOf(statement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? statements.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + statements.length) % statements.length;
    const next = statements[nextIndex];
    handleStatementSelect(next);
    const pill = document.getElementById(`${idBase}-statement-${next}`);
    pill?.focus();
    // At phone width the pills scroll sideways, and Chromium's focus scroll leaves a partly
    // visible pill where it is: bring it in whole (globals.css keeps it 20 inside the edge).
    pill?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const panelId = `${idBase}-statement-panel`;

  return (
    <div className="fin-statements">
      {model.chartSeries.length > 0 ? (
        <div className="fin-paged-chart">
          <GroupedBarChart
            title={`${STATEMENT_LABELS[statement]}, ${period}`}
            columns={chartColumns}
            series={model.chartSeries}
            currency={model.currency}
            pageFromNewest={chartPage}
            onPageChange={setChartPage}
          />
        </div>
      ) : null}
      <div className="fin-subtabs">
        {hasStatementPills ? (
          <div className="fin-pills" role="tablist" aria-label="Statement">
            {statements.map((kind) => (
              <button
                key={kind}
                id={`${idBase}-statement-${kind}`}
                type="button"
                role="tab"
                className="fin-pill"
                aria-selected={kind === statement}
                aria-controls={panelId}
                tabIndex={kind === statement ? 0 : -1}
                onClick={() => handleStatementSelect(kind)}
                onKeyDown={handlePillKeyDown}
              >
                {STATEMENT_LABELS[kind]}
              </button>
            ))}
          </div>
        ) : null}
        <PeriodToggle
          value={period}
          availablePeriods={periods}
          onPeriodChange={handlePeriodChange}
        />
      </div>
      <div
        className="fin-statement-panel"
        id={panelId}
        role={hasStatementPills ? 'tabpanel' : undefined}
        aria-labelledby={hasStatementPills ? `${idBase}-statement-${statement}` : undefined}
      >
        <StatementTable
          model={model}
          statement={statement}
          period={period}
          expandedRowIds={expandedRowIds}
          onRowToggle={handleRowToggle}
        />
      </div>
    </div>
  );
}

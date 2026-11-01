'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';

import { GroupedBarChart } from '@/features/financials/components/charts/grouped-bar-chart';
import { PeriodToggle } from '@/features/financials/components/period-toggle';
import {
  measureHiddenPillIds,
  PillOverflowMenu,
} from '@/features/financials/components/pill-overflow-menu';
import { StatementTable } from '@/features/financials/components/statement-table';
import { usePhoneWindow } from '@/features/financials/hooks/use-phone-window';
import {
  buildStatementTableModel,
  listPeriodModes,
  listStatementChartColumns,
  listStatementKinds,
  readStatementTemplate,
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
 * rows, the statement pills with the Annual | Quarterly segment, then the statement table. On a
 * desktop window a statement pill that does not fit the row joins a ••• pill, as on the tab bar;
 * at phone width (≤767) the pills scroll sideways instead (globals.css), so nothing is measured.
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
  const statementKey = statements.join(' ');
  const subtabsRef = useRef<HTMLDivElement>(null);
  const pillRowRef = useRef<HTMLDivElement>(null);
  const isPhoneWindow = usePhoneWindow();
  const [hiddenStatementKey, setHiddenStatementKey] = useState('');
  const hiddenStatements = new Set(
    isPhoneWindow || hiddenStatementKey === '' ? [] : hiddenStatementKey.split(' '),
  );
  const visibleStatements = statements.filter((kind) => !hiddenStatements.has(kind));
  const overflowStatements = statements
    .filter((kind) => hiddenStatements.has(kind))
    .map((kind) => ({ id: kind, label: STATEMENT_LABELS[kind] }));
  // A filer with quarters and no fiscal year yet opens on Quarterly.
  const periods = listPeriodModes(response);
  const period = periods.includes(selectedPeriod) ? selectedPeriod : periods[0];

  // TradingView's banking template once the quote says so; industrial until then.
  const template = readStatementTemplate(response);
  const model = useMemo(
    () => buildStatementTableModel({ response, statement, period, isDepositaryReceipt, template }),
    [response, statement, period, isDepositaryReceipt, template],
  );
  const chartColumns = useMemo(() => listStatementChartColumns(model), [model]);

  // Which pills do not fit. The pill row wraps and clips its second line, so a pill is either
  // shown whole or moved into the overflow menu, never cut; showing the overflow pill or moving the
  // segment narrows the row, which the observer measures again.
  useEffect(() => {
    const subtabs = subtabsRef.current;
    const pillRow = pillRowRef.current;
    if (isPhoneWindow || !subtabs || !pillRow) return undefined;
    const observer = new ResizeObserver(() =>
      setHiddenStatementKey(measureHiddenPillIds(pillRow).join(' ')),
    );
    observer.observe(subtabs);
    observer.observe(pillRow);
    return () => observer.disconnect();
  }, [statementKey, isPhoneWindow]);

  // The tablist keeps one tab stop: when the open statement's pill is in the overflow menu, the
  // first visible pill takes it.
  const tabStopStatement = hiddenStatements.has(statement)
    ? (visibleStatements[0] ?? statement)
    : statement;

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

  // Selection follows focus, as on the view's own tab bar: switching fetches nothing. A pill in the
  // overflow menu is skipped.
  const handlePillKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!ROVING_KEYS.has(event.key)) return;
    const index = visibleStatements.indexOf(event.currentTarget.dataset.tabId as StatementKind);
    if (index < 0) return;
    event.preventDefault();
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? visibleStatements.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + visibleStatements.length) %
            visibleStatements.length;
    const next = visibleStatements[nextIndex];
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
      <div ref={subtabsRef} className="fin-subtabs">
        {hasStatementPills ? (
          <div className="fin-subtabs-pills">
            <div ref={pillRowRef} className="fin-pills" role="tablist" aria-label="Statement">
              {statements.map((kind) => (
                <button
                  key={kind}
                  id={`${idBase}-statement-${kind}`}
                  type="button"
                  role="tab"
                  className="fin-pill"
                  aria-selected={kind === statement}
                  aria-controls={panelId}
                  tabIndex={kind === tabStopStatement ? 0 : -1}
                  data-tab-id={kind}
                  data-clipped={hiddenStatements.has(kind) ? 'true' : undefined}
                  onClick={() => handleStatementSelect(kind)}
                  onKeyDown={handlePillKeyDown}
                >
                  {STATEMENT_LABELS[kind]}
                </button>
              ))}
            </div>
            {overflowStatements.length > 0 ? (
              <PillOverflowMenu
                label="More statements"
                items={overflowStatements}
                activeId={statement}
                onSelect={handleStatementSelect}
              />
            ) : null}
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

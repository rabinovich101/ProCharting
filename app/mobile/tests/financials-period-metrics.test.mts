import assert from 'node:assert/strict';
import test from 'node:test';

import type { PeriodMetricsTableModel } from '../../procharts/features/financials/types.ts';
import { loadReadyFixture } from '../../procharts/tests/fixtures/financials/financials-fixtures.mts';
import { resolveFinancialsColor } from '../features/financials/lib/financials-colors.ts';
import {
  buildDividendsTabModel,
  buildEarningsTabModel,
} from '../features/financials/lib/financials-view-models.ts';
import { toPeriodMetricsTable } from '../features/financials/lib/period-metrics-rows.ts';

// The Earnings and Dividends tables as the native period table draws them
// (design/gallery/components/native-financials.html `?view=earnings`, `?view=dividends-aapl`).

const cellsOf = (texts: readonly string[]): { text: string; tone: null }[] =>
  texts.map((text) => ({ text, tone: null }));

const years = (first: number, count: number): { id: string; label: string }[] =>
  Array.from({ length: count }, (_entry, index) => ({
    id: `FY${first + index}`,
    label: String(first + index),
  }));

/** AAOI's annual EPS table as the gallery prints it: Reported, Estimate, the toned Surprise. */
const AAOI_EPS_TABLE: PeriodMetricsTableModel = {
  ariaLabel: 'EPS (adjusted), annual',
  currency: 'USD',
  columns: years(2017, 12),
  unitNote: null,
  rows: [
    {
      id: 'reported',
      label: 'Reported',
      colorVar: '--viz-reported-eps',
      cells: cellsOf(
        ['4.62', '1.04', '−0.86', '−0.92', '−0.76', '−1.01', '−0.42', '−0.79', '−0.26'].concat(
          ['—', '—', '—'],
        ),
      ),
    },
    {
      id: 'estimate',
      label: 'Estimate',
      colorVar: '--viz-estimate-mark',
      cells: cellsOf(
        ['4.53', '1.03', '−0.89', '−0.95', '−0.77', '−1.12', '−0.49', '−0.81', '−0.33'].concat(
          ['0.74', '5.55', '10.67'],
        ),
      ),
    },
    {
      id: 'surprise',
      label: 'Surprise',
      colorVar: null,
      cells: [
        ...['+2.05%', '+1.07%', '+3.86%', '+3.50%', '+1.66%', '+9.52%', '+13.52%', '+2.45%']
          .concat(['+20.15%'])
          .map((text) => ({ text, tone: 'up' as const, isFigureLine: true })),
        ...['—', '—', '—'].map((text) => ({ text, tone: null, isFigureLine: true })),
      ],
    },
  ],
};

test('an Earnings table: Metrics over the currency, plain heads, accents, toned Surprise', () => {
  const table = toPeriodMetricsTable(AAOI_EPS_TABLE);
  assert.deepEqual(table.leadHead, { title: 'Metrics', sub: 'Currency: USD' });
  assert.deepEqual(table.columns, years(2017, 12));
  assert.deepEqual(
    table.rows.map((row) => [
      row.label,
      row.accentColor,
      row.isBeforeCharted,
      row.height,
      row.kind,
    ]),
    [
      ['Reported', resolveFinancialsColor('--viz-reported-eps'), false, 40, undefined],
      ['Estimate', resolveFinancialsColor('--viz-estimate-mark'), false, 40, undefined],
      ['Surprise', null, false, 40, undefined],
    ],
  );
  assert.equal(table.rows[0]?.accentColor, '#3179f5');
  assert.equal(table.rows[1]?.accentColor, '#a8a8a8');
  const surprise = table.rows[2];
  assert.deepEqual(surprise?.cells[0], { text: '+2.05%', tone: 'up' });
  assert.deepEqual(surprise?.cells.at(-1), { text: '—', tone: null });
  assert.equal(surprise?.cells.length, 12);
});

test('the unit note leads; a plain row right above a charted one has a page-coloured rule', () => {
  const table = toPeriodMetricsTable({
    ariaLabel: 'Dividend history, annual',
    currency: 'USD',
    columns: years(2020, 2),
    unitNote: 'USD · per ADR',
    rows: [
      { id: 'payout', label: 'Payout ratio (FY) %', colorVar: null, cells: [] },
      { id: 'dps', label: 'Dividends per share (FY)', colorVar: '--viz-series-1', cells: [] },
      { id: 'yield', label: 'Dividend yield (FY) %', colorVar: '--viz-series-2', cells: [] },
      { id: 'other', label: 'Other', colorVar: null, cells: [] },
    ],
  });
  assert.deepEqual(table.rows[0], {
    id: 'unit-note',
    label: 'USD · per ADR',
    height: 40,
    kind: 'note',
    cells: [],
  });
  assert.deepEqual(
    table.rows.slice(1).map((row) => [row.id, row.isBeforeCharted]),
    [
      ['payout', true],
      ['dps', false],
      ['yield', false],
      ['other', false],
    ],
  );
});

// The fixtures' own tables, through the shared view models.

test("AAPL's Dividends table from its fixture", () => {
  const model = buildDividendsTabModel({
    response: loadReadyFixture('aapl'),
    isPolling: false,
    isDepositaryReceipt: false,
    displaySymbol: 'AAPL',
    nowMs: Date.parse('2026-10-15T20:00:00Z'),
  });
  assert.equal(model.kind, 'payer');
  const history = model.kind === 'payer' ? model.history : null;
  const source = history?.status === 'ready' ? history.table : null;
  assert.ok(source, 'AAPL has a ready dividend history');
  const table = toPeriodMetricsTable(source);
  assert.equal(table.leadHead.sub, 'Currency: USD');
  assert.deepEqual(
    table.rows.map((row) => row.label),
    ['Dividends per share (FY)', 'Dividend yield (FY) %', 'Payout ratio (FY) %'],
  );
  assert.deepEqual(
    table.rows.map((row) => row.accentColor),
    source.rows.map((row) => (row.colorVar === null ? null : resolveFinancialsColor(row.colorVar))),
  );
  assert.equal(table.rows.at(-1)?.accentColor, null);
  for (const row of table.rows) assert.equal(row.cells.length, table.columns.length);
});

test("AAOI's annual EPS table from its fixture", () => {
  const model = buildEarningsTabModel({
    response: loadReadyFixture('aaoi'),
    isPolling: false,
    nowMs: Date.parse('2026-10-15T20:00:00Z'),
  });
  assert.equal(model.kind, 'ready');
  const eps = model.kind === 'ready' ? model.blocks[0] : null;
  assert.equal(eps?.title, 'EPS (adjusted)');
  const source = eps?.annual.status === 'ready' ? eps.annual.model.table : null;
  assert.ok(source, 'AAOI has a ready annual EPS table');
  const table = toPeriodMetricsTable(source);
  assert.deepEqual(
    table.rows.map((row) => row.label),
    ['Reported', 'Estimate', 'Surprise'],
  );
  assert.equal(table.rows[0]?.accentColor, resolveFinancialsColor('--viz-reported-eps'));
  const surprise = table.rows[2];
  assert.deepEqual(
    surprise?.cells.map((cell) => cell.tone),
    source.rows[2]?.cells.map((cell) => cell.tone),
  );
  assert.ok(surprise?.cells.some((cell) => cell.tone !== null), 'some Surprise cells are toned');
});

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  buildEarningsMetricModel,
  buildEarningsTabModel,
  listEarningsPeriods,
  resolveEarningsPeriod,
  selectAnnualWindow,
  selectQuarterlyWindow,
  type EarningsBlockModel,
  type EarningsMetricModel,
  type EarningsMetricState,
  type EarningsTabModel,
} from '../features/financials/lib/earnings-view-model.ts';
import { TRADINGVIEW_UNAVAILABLE_COPY } from '../features/financials/lib/overview/overview-copy.ts';
import type { FinancialsPeriodMode } from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import {
  FIXTURE_NOW_MS,
  loadPrePhase4Fixture,
  loadReadyFixture,
} from './fixtures/financials/financials-fixtures.mts';

// The axis test reads the labels the block's chart draws. A server render never measures the plot
// box (`usePlotBoxWidth` sets its width in a layout effect), so the chart would draw no axis: the
// module is replaced by a measured box before the components load.
const PLOT_BOX_WIDTH = 640;
const require = createRequire(import.meta.url);
const plotBoxPath = require.resolve('../features/financials/components/charts/use-plot-box.ts');
require.cache[plotBoxPath] = {
  id: plotBoxPath,
  filename: plotBoxPath,
  loaded: true,
  exports: { usePlotBoxWidth: () => PLOT_BOX_WIDTH },
} as NodeJS.Module;
// The components build JSX when they load. tsx compiles JSX to `React.createElement`, so React is
// global before they are imported.
Object.assign(globalThis, { React });
const { EarningsMetricBlock } = await import(
  '../features/financials/components/earnings-metric-block.tsx'
);

/**
 * The Earnings tab's view model (design/DESIGN.md § Financials view: Charts, Next report date, Row
 * sources; design/gallery/components/financials-earnings-dividends.html) on the committed
 * fixtures, at the fixtures' "now" (2026-10-10 12:00 UTC) unless a test injects another clock.
 *
 * TradingView oracles: the AAOI table cells (Reported, Estimate, Surprise %, Annual and
 * Quarterly) and the key facts' texts. The gallery drew them from TradingView's rendered Earnings
 * page before the Phase 4 fixtures existed (the logged-out capture; 2017–2020 Surprise from the
 * logged-in recording tv-22); the fixtures carry the same figures from TradingView's quote
 * websocket and scanner. Fixture-derived: tooltip Dates and Surprise amounts (TradingView's
 * tooltip was never captured), the NVDA window, the key-fact marks and distances (the documents'
 * epochs and publication types at the injected clock).
 */

const MINUS = '−';
const DASH = '—';

/** U+202F (the gap before a magnitude suffix) as a plain space, so the pins read as printed. */
const legible = (text: string) => text.replaceAll(' ', ' ');

const buildTab = (
  response: FinancialsReady,
  { isPolling = false, nowMs = FIXTURE_NOW_MS }: { isPolling?: boolean; nowMs?: number } = {},
): EarningsTabModel => buildEarningsTabModel({ response, isPolling, nowMs });

const readyTab = (model: EarningsTabModel) => {
  assert.equal(model.kind, 'ready');
  if (model.kind !== 'ready') throw new Error('not ready');
  return model;
};

const readyMetric = (state: EarningsMetricState): EarningsMetricModel => {
  assert.equal(state.status, 'ready');
  if (state.status !== 'ready') throw new Error('not ready');
  return state.model;
};

const blocksOf = (response: FinancialsReady, options?: { isPolling?: boolean }) => {
  const [eps, revenue] = readyTab(buildTab(response, options)).blocks;
  return { eps, revenue };
};

const rowTexts = (model: EarningsMetricModel, rowId: string) =>
  model.table.rows.find((row) => row.id === rowId)?.cells.map((cell) => legible(cell.text));

const surpriseTones = (model: EarningsMetricModel) =>
  model.table.rows.find((row) => row.id === 'surprise')?.cells.map((cell) => cell.tone);

const tooltipAt = (model: EarningsMetricModel, label: string) => {
  const index = model.columns.findIndex((column) => column.label === label);
  assert.notEqual(index, -1, label);
  const tooltip = model.tooltips[index];
  return {
    ...tooltip,
    reportedText: tooltip.reportedText === null ? null : legible(tooltip.reportedText),
    estimateText: tooltip.estimateText === null ? null : legible(tooltip.estimateText),
    surprise:
      tooltip.surprise === null
        ? null
        : { ...tooltip.surprise, text: legible(tooltip.surprise.text) },
  };
};

const factTexts = (model: EarningsTabModel) =>
  readyTab(model).facts.map((fact) => [
    fact.label,
    `${fact.srPrefix === null ? '' : '≈ '}${legible(fact.text)}`,
    fact.unit,
  ]);

const nextReportFact = (model: EarningsTabModel) => readyTab(model).facts[0];

const AAOI_YEARS = [
  '2017',
  '2018',
  '2019',
  '2020',
  '2021',
  '2022',
  '2023',
  '2024',
  '2025',
  '2026',
  '2027',
  '2028',
];
/** AAOI Quarterly: every reported quarter (Q1 '21 to Q2 '26, 22) and the next 4. */
const AAOI_QUARTERS = ['21', '22', '23', '24', '25', '26', '27']
  .flatMap((year) => ['Q1', 'Q2', 'Q3', 'Q4'].map((quarter) => `${quarter} '${year}`))
  .slice(0, 26);
/** The gallery's TradingView cells are the newest 12 columns (Q3 '24 to Q2 '27). */
const GALLERY_QUARTER_COUNT = 12;

test('AAOI Annual EPS: every reported year and three forecast years, the gallery table', () => {
  const eps = readyMetric(blocksOf(loadReadyFixture('aaoi')).eps.annual);
  assert.equal(eps.mode, 'annual');
  assert.equal(eps.currency, 'USD');
  assert.deepEqual(
    eps.columns.map((column) => column.label),
    AAOI_YEARS,
  );
  assert.equal(eps.columns[8].id, 'FY2025');
  assert.equal(eps.forecastFromIndex, 9);
  assert.deepEqual(rowTexts(eps, 'reported'), [
    '4.62',
    '1.04',
    `${MINUS}0.86`,
    `${MINUS}0.92`,
    `${MINUS}0.76`,
    `${MINUS}1.01`,
    `${MINUS}0.42`,
    `${MINUS}0.79`,
    `${MINUS}0.26`,
    DASH,
    DASH,
    DASH,
  ]);
  assert.deepEqual(rowTexts(eps, 'estimate'), [
    '4.53',
    '1.03',
    `${MINUS}0.89`,
    `${MINUS}0.95`,
    `${MINUS}0.77`,
    `${MINUS}1.12`,
    `${MINUS}0.49`,
    `${MINUS}0.81`,
    `${MINUS}0.33`,
    '0.74',
    '5.55',
    '10.67',
  ]);
  assert.deepEqual(rowTexts(eps, 'surprise'), [
    '+2.05%',
    '+1.07%',
    '+3.86%',
    '+3.50%',
    '+1.66%',
    '+9.52%',
    '+13.52%',
    '+2.45%',
    '+20.15%',
    DASH,
    DASH,
    DASH,
  ]);
  assert.deepEqual(surpriseTones(eps), [...Array(9).fill('up'), null, null, null]);
  // The table's accents and the chart's series.
  assert.deepEqual(
    eps.table.rows.map((row) => [row.label, row.colorVar]),
    [
      ['Reported', '--viz-reported-eps'],
      ['Estimate', '--viz-estimate-mark'],
      ['Surprise', null],
    ],
  );
  assert.ok(eps.table.rows[2].cells.every((cell) => cell.isFigureLine === true));
  assert.deepEqual(
    eps.series.map((series) => [series.label, series.colorVar, series.barColorVar]),
    [
      ['Reported', '--viz-reported-eps', undefined],
      ['Estimate', '--viz-estimate-mark', '--viz-estimate'],
    ],
  );
  assert.equal(eps.table.ariaLabel, 'EPS (adjusted)');
  assert.equal(eps.table.unitNote, null);
});

test('AAOI Annual Revenue: the gallery table', () => {
  const revenue = readyMetric(blocksOf(loadReadyFixture('aaoi')).revenue.annual);
  assert.deepEqual(
    revenue.columns.map((column) => column.label),
    AAOI_YEARS,
  );
  assert.equal(revenue.forecastFromIndex, 9);
  assert.deepEqual(rowTexts(revenue, 'reported'), [
    '382.33 M',
    '267.46 M',
    '190.87 M',
    '234.62 M',
    '211.56 M',
    '222.82 M',
    '217.65 M',
    '249.37 M',
    '455.71 M',
    DASH,
    DASH,
    DASH,
  ]);
  assert.deepEqual(rowTexts(revenue, 'estimate'), [
    '388.69 M',
    '269.67 M',
    '190.00 M',
    '234.57 M',
    '211.36 M',
    '222.51 M',
    '227.34 M',
    '249.24 M',
    '452.67 M',
    '1.05 B',
    '2.96 B',
    '5.11 B',
  ]);
  assert.deepEqual(rowTexts(revenue, 'surprise'), [
    `${MINUS}1.64%`,
    `${MINUS}0.82%`,
    '+0.46%',
    '+0.02%',
    '+0.10%',
    '+0.14%',
    `${MINUS}4.27%`,
    '+0.05%',
    '+0.67%',
    DASH,
    DASH,
    DASH,
  ]);
  assert.deepEqual(surpriseTones(revenue), [
    'down',
    'down',
    'up',
    'up',
    'up',
    'up',
    'down',
    'up',
    'up',
    null,
    null,
    null,
  ]);
  assert.equal(revenue.table.rows[0].colorVar, '--viz-reported-revenue');
});

test('AAOI Quarterly: every reported quarter and the next 4; the newest 12 are the gallery tables', () => {
  const { eps: epsBlock, revenue: revenueBlock } = blocksOf(loadReadyFixture('aaoi'));
  const eps = readyMetric(epsBlock.quarterly);
  const revenue = readyMetric(revenueBlock.quarterly);
  for (const model of [eps, revenue]) {
    assert.equal(model.mode, 'quarterly');
    assert.deepEqual(
      model.columns.map((column) => column.label),
      AAOI_QUARTERS,
    );
    assert.equal(model.columns[0].id, '2021-Q1');
    assert.equal(model.columns.length, 22 + 4);
    assert.equal(model.forecastFromIndex, 22);
    assert.ok(model.table.rows.every((row) => row.cells.length === model.columns.length));
  }
  const newestRowTexts = (model: EarningsMetricModel, rowId: string) =>
    rowTexts(model, rowId)?.slice(-GALLERY_QUARTER_COUNT);
  assert.deepEqual(newestRowTexts(eps, 'reported'), [
    `${MINUS}0.21`,
    `${MINUS}0.02`,
    `${MINUS}0.02`,
    `${MINUS}0.16`,
    `${MINUS}0.09`,
    `${MINUS}0.01`,
    `${MINUS}0.07`,
    '0.06',
    DASH,
    DASH,
    DASH,
    DASH,
  ]);
  assert.deepEqual(newestRowTexts(eps, 'estimate'), [
    `${MINUS}0.17`,
    `${MINUS}0.02`,
    `${MINUS}0.04`,
    `${MINUS}0.07`,
    `${MINUS}0.09`,
    `${MINUS}0.11`,
    `${MINUS}0.05`,
    '0.02',
    '0.14',
    '0.56',
    '0.77',
    '1.00',
  ]);
  assert.deepEqual(newestRowTexts(eps, 'surprise'), [
    `${MINUS}24.91%`,
    `${MINUS}10.50%`,
    '+49.20%',
    `${MINUS}123.99%`,
    '+2.16%',
    '+90.83%',
    `${MINUS}42.85%`,
    '+296.48%',
    DASH,
    DASH,
    DASH,
    DASH,
  ]);
  assert.deepEqual(newestRowTexts(revenue, 'reported'), [
    '65.15 M',
    '100.27 M',
    '99.86 M',
    '102.95 M',
    '118.63 M',
    '134.27 M',
    '151.14 M',
    '191.92 M',
    DASH,
    DASH,
    DASH,
    DASH,
  ]);
  assert.deepEqual(newestRowTexts(revenue, 'estimate'), [
    '62.60 M',
    '99.98 M',
    '99.36 M',
    '105.87 M',
    '119.77 M',
    '132.28 M',
    '156.98 M',
    '190.48 M',
    '268.11 M',
    '427.26 M',
    '520.15 M',
    '614.57 M',
  ]);
  assert.deepEqual(newestRowTexts(revenue, 'surprise'), [
    '+4.08%',
    '+0.29%',
    '+0.50%',
    `${MINUS}2.76%`,
    `${MINUS}0.95%`,
    '+1.50%',
    `${MINUS}3.72%`,
    '+0.76%',
    DASH,
    DASH,
    DASH,
    DASH,
  ]);
});

test('AAOI tooltips: a Date for every stored report date and the first forecast, Surprise unrounded', () => {
  const { eps: epsBlock, revenue: revenueBlock } = blocksOf(loadReadyFixture('aaoi'));
  const eps = readyMetric(epsBlock.annual);
  const revenue = readyMetric(revenueBlock.annual);

  assert.deepEqual(tooltipAt(eps, '2025'), {
    dateText: 'Feb 26, 2026',
    reportedText: `${MINUS}0.26`,
    estimateText: `${MINUS}0.33`,
    // −0.26 − −0.325629 = 0.065629 over 0.325629: a positive amount and percent unsigned.
    surprise: { text: '0.07', percentText: '20.15%', tone: 'up' },
  });
  // A miss. The rounded cells' difference is −9.69 M; the unrounded
  // figures (217,646,000 − 227,343,420) give −9,697,420.
  assert.deepEqual(tooltipAt(revenue, '2023'), {
    dateText: 'Feb 22, 2024',
    reportedText: '217.65 M',
    estimateText: '227.34 M',
    surprise: { text: `${MINUS}9.70 M`, percentText: `${MINUS}4.27%`, tone: 'down' },
  });
  // The first forecast year takes the quote document's next fiscal-year date (2027-02-25 00:00Z).
  assert.deepEqual(tooltipAt(eps, '2026'), {
    dateText: 'Feb 25, 2027',
    reportedText: null,
    estimateText: '0.74',
    surprise: null,
  });
  assert.equal(tooltipAt(eps, '2027').dateText, null);
  assert.equal(tooltipAt(eps, '2027').estimateText, '5.55');
  // 2017 is older than the 8 stored annual report dates (2018–2025).
  assert.deepEqual(tooltipAt(eps, '2017'), {
    dateText: null,
    reportedText: '4.62',
    estimateText: '4.53',
    surprise: { text: '0.09', percentText: '2.05%', tone: 'up' },
  });
  assert.equal(tooltipAt(revenue, '2025').surprise?.text, '3.05 M');
  assert.equal(tooltipAt(revenue, '2025').surprise?.percentText, '0.67%');

  // The quote document stores 8 quarterly report dates: the 14 older quarters have no Date.
  const quarterly = readyMetric(epsBlock.quarterly);
  assert.deepEqual(
    quarterly.tooltips.map((tooltip) => tooltip.dateText),
    [
      ...Array(14).fill(null),
      'Nov 7, 2024',
      'Feb 26, 2025',
      'May 8, 2025',
      'Aug 7, 2025',
      'Nov 6, 2025',
      'Feb 26, 2026',
      'May 7, 2026',
      'Aug 6, 2026',
      // The first forecast quarter: the scanner document's next report date.
      'Nov 5, 2026',
      null,
      null,
      null,
    ],
  );
});

test('without the quote document Quarterly dates the newest reported quarter and the next only', () => {
  const quarterly = readyMetric(blocksOf(loadPrePhase4Fixture('aaoi')).eps.quarterly);
  assert.deepEqual(
    quarterly.tooltips.map((tooltip) => tooltip.dateText),
    [...Array(21).fill(null), 'Aug 6, 2026', 'Nov 5, 2026', null, null, null],
  );
});

test("NVDA: TradingView's fiscal labels, the annual window cut at four forecast years", () => {
  const response = loadReadyFixture('nvda');
  assert.equal(
    response.quote?.annualEarnings.filter((point) => !point.reported).length,
    5,
    'the fixture publishes five forecast years',
  );
  const { eps, revenue } = blocksOf(response);
  const annual = readyMetric(eps.annual);
  // TradingView's "2025" is SEC fiscal 2026 (Statements and Statistics read one year ahead).
  assert.deepEqual(
    annual.columns.map((column) => column.label),
    [
      '2016',
      '2017',
      '2018',
      '2019',
      '2020',
      '2021',
      '2022',
      '2023',
      '2024',
      '2025',
      '2026',
      '2027',
      '2028',
      '2029',
    ],
  );
  assert.equal(annual.forecastFromIndex, 10);
  assert.equal(readyMetric(revenue.annual).columns.at(-1)?.label, '2029');
  // Every reported quarter (Q4 '20 to Q2 '26, 23) and the next 4.
  const quarterly = readyMetric(eps.quarterly);
  assert.equal(quarterly.columns.length, 23 + 4);
  assert.equal(quarterly.columns[0].label, "Q4 '20");
  assert.equal(quarterly.columns.at(-1)?.label, "Q2 '27");
});

test('windows: reported periods, then forecasts after the newest reported one', () => {
  const point = (period: string, reported: boolean, estimate: number | null = 1) => ({
    period,
    actual: reported ? 1 : null,
    estimate,
    reported,
  });
  const years = [
    point('2020', true),
    point('2021', true),
    point('2022', true),
    point('2023', false),
    point('2024', false),
    point('2025', false),
    point('2026', false),
    point('2027', false),
  ];
  assert.deepEqual(
    selectAnnualWindow(years).map((entry) => entry.period),
    ['2020', '2021', '2022', '2023', '2024', '2025', '2026'],
  );
  // An unreported year without an estimate is no forecast.
  const uncovered = [point('2022', true), point('2023', false, null), point('2024', false, null)];
  assert.deepEqual(
    selectAnnualWindow(uncovered).map((entry) => entry.period),
    ['2022'],
  );
  const aaoi = loadReadyFixture('aaoi').tradingview;
  assert.ok(aaoi);
  assert.equal(aaoi.earnings.length, 32);
  const quarters = selectQuarterlyWindow(aaoi.earnings);
  assert.equal(quarters.length, 22 + 4);
  assert.equal(quarters[0].period, '2021-Q1');
  assert.deepEqual(
    quarters.slice(-6).map((entry) => entry.period),
    ['2026-Q1', '2026-Q2', '2026-Q3', '2026-Q4', '2027-Q1', '2027-Q2'],
  );
  // A shorter history: every reported quarter still.
  assert.equal(selectQuarterlyWindow(aaoi.earnings.slice(18)).length, 4 + 4);
  // AAPL: Q2 '21 to Q3 '26 reported (22), then Q4 '26 to Q3 '27.
  const aapl = loadReadyFixture('aapl').tradingview;
  assert.ok(aapl);
  const aaplQuarters = selectQuarterlyWindow(aapl.earnings);
  assert.deepEqual(
    [aaplQuarters.length, aaplQuarters[0].period, aaplQuarters.at(-1)?.period],
    [22 + 4, '2021-Q2', '2027-Q3'],
  );
});

test('Annual: every reported year and at most four forecast years (AAPL, NVDA and KO hold five)', () => {
  for (const [symbol, first] of [
    ['aapl', '2017'],
    ['nvda', '2016'],
    ['ko', '2017'],
  ] as const) {
    const response = loadReadyFixture(symbol);
    assert.equal(
      response.quote?.annualEarnings.filter((point) => !point.reported).length,
      5,
      `${symbol} publishes five forecast years`,
    );
    for (const block of Object.values(blocksOf(response))) {
      const annual = readyMetric(block.annual);
      assert.equal(annual.columns[0].label, first, symbol);
      assert.equal(annual.columns.at(-1)?.label, '2029', symbol);
      assert.equal(annual.columns.length - (annual.forecastFromIndex ?? 0), 4, symbol);
    }
  }
  // AAOI holds three and shows them.
  const aaoi = readyMetric(blocksOf(loadReadyFixture('aaoi')).eps.annual);
  assert.equal(aaoi.columns.at(-1)?.label, '2028');
});

test("the axis over every column the chart holds: TradingView's measured Earnings axes", () => {
  // The y labels the block's chart draws (right-aligned at the plot box's edge), top rule first:
  // the charted series (Reported, Estimate) over the whole window, so paging never moves them.
  const axisOf = (block: EarningsBlockModel, mode: FinancialsPeriodMode) => {
    readyMetric(block[mode]);
    const html = renderToStaticMarkup(
      React.createElement(EarningsMetricBlock, {
        block,
        selectedPeriod: mode,
        onPeriodChange: () => {},
      }),
    );
    assert.match(html, new RegExp(`<svg class="fin-chart is-large" width="${PLOT_BOX_WIDTH}"`));
    assert.match(html, new RegExp(`aria-label="[^"]*, ${mode}, reported and estimate`));
    return [
      ...html.matchAll(
        /<text(?: class="[^"]*")? x="([\d.]+)" y="[\d.]+" text-anchor="end"[^>]*>([^<]*)<\/text>/g,
      ),
    ]
      .filter(([, x]) => Number(x) === PLOT_BOX_WIDTH)
      .map(([, , label]) => legible(label));
  };
  const expected = {
    aaoi: {
      eps: {
        annual: ['12.00', '8.00', '4.00', '0.00', `${MINUS}4.00`],
        quarterly: ['1.05', '0.70', '0.35', '0.00', `${MINUS}0.35`],
      },
      revenue: {
        annual: ['6.00 B', '4.50 B', '3.00 B', '1.50 B', '0.00'],
        quarterly: ['640.00 M', '480.00 M', '320.00 M', '160.00 M', '0.00'],
      },
    },
    aapl: {
      eps: {
        annual: ['14.00', '10.50', '7.00', '3.50', '0.00'],
        quarterly: ['3.20', '2.40', '1.60', '0.80', '0.00'],
      },
      revenue: {
        annual: ['640.00 B', '480.00 B', '320.00 B', '160.00 B', '0.00'],
        quarterly: ['160.00 B', '120.00 B', '80.00 B', '40.00 B', '0.00'],
      },
    },
    nvda: {
      eps: { annual: ['28.00', '21.00', '14.00', '7.00', '0.00'] },
      revenue: { annual: ['1.20 T', '900.00 B', '600.00 B', '300.00 B', '0.00'] },
    },
    ko: {
      eps: { annual: ['4.40', '3.30', '2.20', '1.10', '0.00'] },
      revenue: { annual: ['60.00 B', '45.00 B', '30.00 B', '15.00 B', '0.00'] },
    },
  } as const;
  for (const [symbol, metrics] of Object.entries(expected)) {
    const blocks = blocksOf(loadReadyFixture(symbol as keyof typeof expected));
    for (const [metric, modes] of Object.entries(metrics)) {
      for (const [mode, ticks] of Object.entries(modes)) {
        const block = blocks[metric as 'eps' | 'revenue'];
        assert.deepEqual(
          axisOf(block, mode as FinancialsPeriodMode),
          ticks,
          `${symbol} ${metric} ${mode}`,
        );
      }
    }
  }
});

test('key facts: AAOI projected (≈), the first forecast quarter and its estimates', () => {
  assert.deepEqual(factTexts(buildTab(loadReadyFixture('aaoi'))), [
    ['Next report date', '≈ Nov 5, 2026', null],
    ['Report period', 'Q3 2026', null],
    ['EPS estimate', '0.14', 'USD'],
    ['Revenue estimate', '268.11 M', 'USD'],
  ]);
  const fact = nextReportFact(buildTab(loadReadyFixture('aaoi')));
  assert.equal(fact.srPrefix, 'approximately ');
  assert.equal(fact.isSoon, false);
  assert.equal(fact.session, null);
});

test('key facts: confirmed dates carry the session, near dates read relative', () => {
  // JPM, type 11, 2026-10-13 11:00Z: three New York days after the fixtures' Oct 10.
  const jpm = nextReportFact(buildTab(loadReadyFixture('jpm')));
  assert.deepEqual(
    [jpm.text, jpm.srPrefix, jpm.isSoon, jpm.session],
    ['In 3 days', null, true, 'before-open'],
  );
  // KO, type 11, Oct 27.
  const ko = nextReportFact(buildTab(loadReadyFixture('ko')));
  assert.deepEqual(
    [ko.text, ko.srPrefix, ko.isSoon, ko.session],
    ['Oct 27, 2026', null, false, 'before-open'],
  );
  // AAPL, type 12, Nov 2 21:30Z.
  const aapl = nextReportFact(buildTab(loadReadyFixture('aapl')));
  assert.deepEqual(
    [aapl.text, aapl.srPrefix, aapl.isSoon, aapl.session],
    ['Nov 2, 2026', null, false, 'after-close'],
  );
  // TSM, type 13 (confirmed, no time): no mark.
  const tsm = nextReportFact(buildTab(loadReadyFixture('tsm')));
  assert.deepEqual(
    [tsm.text, tsm.srPrefix, tsm.isSoon, tsm.session],
    ['In 5 days', null, true, null],
  );
});

test('key facts: no mark without the quote document, while it is pending, or at another instant', () => {
  const bare = (response: FinancialsReady, isPolling = false) => {
    const fact = nextReportFact(buildTab(response, { isPolling }));
    return [fact.text, fact.srPrefix, fact.session ?? null];
  };
  assert.deepEqual(bare(loadPrePhase4Fixture('aaoi')), ['Nov 5, 2026', null, null]);
  assert.deepEqual(bare(loadPrePhase4Fixture('jpm')), ['In 3 days', null, null]);

  const pending = loadReadyFixture('aaoi');
  pending.sections.quote = 'pending';
  pending.quote = null;
  assert.deepEqual(bare(pending, true), ['Nov 5, 2026', null, null]);

  // The quote document names another instant than the scanner's: its type is not this date's.
  const moved = loadReadyFixture('jpm');
  assert.ok(moved.quote);
  moved.quote.nextReport.releasedAt = Date.UTC(2026, 9, 14, 11);
  assert.deepEqual(bare(moved), ['In 3 days', null, null]);

  const untyped = loadReadyFixture('aaoi');
  assert.ok(untyped.quote);
  untyped.quote.nextReport.publicationType = null;
  assert.deepEqual(bare(untyped), ['Nov 5, 2026', null, null]);

  const noDate = loadReadyFixture('aaoi');
  assert.ok(noDate.tradingview);
  noDate.tradingview.earningsReleaseNextDate = null;
  assert.deepEqual(bare(noDate), [DASH, null, null]);
});

test('key facts: the distance counts New York calendar days to the printed date', () => {
  // AAOI's next report: 2026-11-05 12:00Z (type 10).
  const at = (iso: string) => {
    const fact = nextReportFact(buildTab(loadReadyFixture('aaoi'), { nowMs: Date.parse(iso) }));
    return `${fact.srPrefix === null ? '' : '≈ '}${fact.text}${fact.isSoon ? ' (soon)' : ''}`;
  };
  assert.equal(at('2026-11-05T15:00:00Z'), '≈ Today (soon)');
  assert.equal(at('2026-11-04T15:00:00Z'), '≈ Tomorrow (soon)');
  // 22:00 in New York on Nov 4 is already Nov 5 in UTC: still Tomorrow.
  assert.equal(at('2026-11-05T02:00:00Z'), '≈ Tomorrow (soon)');
  assert.equal(at('2026-11-03T15:00:00Z'), '≈ In 2 days (soon)');
  assert.equal(at('2026-10-30T15:00:00Z'), '≈ In 6 days (soon)');
  assert.equal(at('2026-10-29T15:00:00Z'), '≈ Nov 5, 2026');
  // A date that has passed (the scanner document not yet rolled): the date, not a distance.
  assert.equal(at('2026-11-06T15:00:00Z'), '≈ Nov 5, 2026');
});

test('Annual: loading while the quote document is pending and polled, else Quarterly', () => {
  const pending = loadReadyFixture('aaoi');
  pending.sections.quote = 'pending';
  pending.quote = null;

  const polling = blocksOf(pending, { isPolling: true }).eps;
  assert.deepEqual(polling.annual, { status: 'loading' });
  assert.equal(polling.quarterly.status, 'ready');
  assert.deepEqual(listEarningsPeriods(polling), ['annual', 'quarterly']);
  assert.equal(resolveEarningsPeriod('annual', polling), 'annual');

  // Past the poll cap, failed, or absent (an older scanner): Annual is disabled, Quarterly shown.
  const settledPending = blocksOf(pending, { isPolling: false }).eps;
  const failed = loadReadyFixture('aaoi');
  failed.sections.quote = 'failed';
  failed.quote = null;
  for (const block of [
    settledPending,
    blocksOf(failed).eps,
    blocksOf(loadPrePhase4Fixture('aaoi')).revenue,
  ]) {
    assert.deepEqual(block.annual, { status: 'unavailable' });
    assert.deepEqual(listEarningsPeriods(block), ['quarterly']);
    assert.equal(resolveEarningsPeriod('annual', block), 'quarterly');
    assert.equal(resolveEarningsPeriod('quarterly', block), 'quarterly');
  }
});

test('Annual: disabled in another currency than the scanner document, or without a reported year', () => {
  const converted = loadReadyFixture('aaoi');
  assert.ok(converted.quote);
  converted.quote.currency = 'EUR';
  assert.deepEqual(blocksOf(converted).eps.annual, { status: 'unavailable' });

  const unknownCurrency = loadReadyFixture('aaoi');
  assert.ok(unknownCurrency.quote);
  unknownCurrency.quote.currency = null;
  assert.deepEqual(blocksOf(unknownCurrency).revenue.annual, { status: 'unavailable' });

  // A stale quote document (BH): ready, but no reported year for this metric.
  const stale = loadReadyFixture('aaoi');
  assert.ok(stale.quote);
  stale.quote.annualEarnings = stale.quote.annualEarnings.filter((point) => !point.reported);
  const { eps, revenue } = blocksOf(stale);
  assert.deepEqual(eps.annual, { status: 'unavailable' });
  assert.equal(revenue.annual.status, 'ready');
});

test('TradingView loading → the tab skeleton; absent → one line, even with the quote ready', () => {
  const loading = loadReadyFixture('aaoi');
  loading.sections.tradingview = 'pending';
  loading.tradingview = null;
  assert.deepEqual(buildTab(loading, { isPolling: true }), { kind: 'loading' });
  assert.deepEqual(buildTab(loading, { isPolling: false }), {
    kind: 'unavailable',
    message: TRADINGVIEW_UNAVAILABLE_COPY,
  });

  const absent = loadReadyFixture('aaoi');
  absent.sections.tradingview = 'unavailable';
  absent.tradingview = null;
  assert.equal(absent.sections.quote, 'ready');
  assert.deepEqual(buildTab(absent), {
    kind: 'unavailable',
    message: TRADINGVIEW_UNAVAILABLE_COPY,
  });
});

test('no analyst coverage: no forecast columns, Estimate and Surprise —, facts —', () => {
  const uncovered = loadReadyFixture('aaoi');
  assert.ok(uncovered.tradingview && uncovered.quote);
  const dropEstimates = <Point extends { estimate: number | null }>(points: Point[]) =>
    points.map((point) => ({ ...point, estimate: null }));
  uncovered.tradingview.earnings = dropEstimates(uncovered.tradingview.earnings);
  uncovered.tradingview.revenues = dropEstimates(uncovered.tradingview.revenues);
  uncovered.quote.annualEarnings = dropEstimates(uncovered.quote.annualEarnings);
  uncovered.quote.annualRevenues = dropEstimates(uncovered.quote.annualRevenues);

  const model = buildTab(uncovered);
  const annual = readyMetric(readyTab(model).blocks[0].annual);
  assert.deepEqual(
    annual.columns.map((column) => column.label),
    AAOI_YEARS.slice(0, 9),
  );
  assert.equal(annual.forecastFromIndex, null);
  assert.deepEqual(rowTexts(annual, 'estimate'), Array(9).fill(DASH));
  assert.deepEqual(rowTexts(annual, 'surprise'), Array(9).fill(DASH));
  assert.deepEqual(surpriseTones(annual), Array(9).fill(null));
  assert.ok(annual.tooltips.every((tooltip) => tooltip.surprise === null));
  assert.equal(readyMetric(readyTab(model).blocks[1].quarterly).forecastFromIndex, null);
  // The next report date stays: it is the scanner's, not an estimate.
  assert.deepEqual(factTexts(model), [
    ['Next report date', '≈ Nov 5, 2026', null],
    ['Report period', DASH, null],
    ['EPS estimate', DASH, null],
    ['Revenue estimate', DASH, null],
  ]);
});

test('an unreported quarter before the newest reported one is no forecast, in the chart or the facts', () => {
  // 2025-Q2 left unreported with its estimate: a gap in the reported history, not the next report.
  const gap = loadReadyFixture('aaoi');
  assert.ok(gap.tradingview);
  for (const series of [gap.tradingview.earnings, gap.tradingview.revenues]) {
    const point = series.find((entry) => entry.period === '2025-Q2');
    assert.ok(point);
    point.reported = false;
    point.actual = null;
  }
  const model = buildTab(gap);
  const quarterly = readyMetric(readyTab(model).blocks[0].quarterly);
  assert.equal(quarterly.columns.length, 21 + 4);
  assert.ok(!quarterly.columns.some((column) => column.label === "Q2 '25"));
  assert.equal(quarterly.columns[quarterly.forecastFromIndex ?? -1]?.label, "Q3 '26");
  assert.deepEqual(factTexts(model).slice(1), [
    ['Report period', 'Q3 2026', null],
    ['EPS estimate', '0.14', 'USD'],
    ['Revenue estimate', '268.11 M', 'USD'],
  ]);
});

test('one metric missing: both modes unavailable, the copy for that metric', () => {
  const noRevenue = loadReadyFixture('aaoi');
  assert.ok(noRevenue.tradingview && noRevenue.quote);
  noRevenue.tradingview.revenues = [];
  noRevenue.quote.annualRevenues = [];
  const { eps, revenue } = blocksOf(noRevenue);
  assert.deepEqual(listEarningsPeriods(revenue), []);
  assert.equal(revenue.title, 'Revenue');
  assert.equal(revenue.unavailableMessage, "Revenue isn't in this company's TradingView figures.");
  assert.deepEqual(listEarningsPeriods(eps), ['annual', 'quarterly']);

  // Without the quote document, a scanner series with no figures leaves the block nothing to show.
  const noEps = loadPrePhase4Fixture('aaoi');
  assert.ok(noEps.tradingview);
  noEps.tradingview.earnings = noEps.tradingview.earnings.map((point) => ({
    ...point,
    actual: null,
    estimate: null,
  }));
  const epsBlock: EarningsBlockModel = blocksOf(noEps).eps;
  assert.deepEqual(listEarningsPeriods(epsBlock), []);
  assert.equal(
    epsBlock.unavailableMessage,
    "Adjusted earnings per share aren't in this company's TradingView figures.",
  );
  // The facts read the other series' first forecast quarter.
  assert.deepEqual(factTexts(buildTab(noEps)).slice(1), [
    ['Report period', 'Q3 2026', null],
    ['EPS estimate', DASH, null],
    ['Revenue estimate', '268.11 M', 'USD'],
  ]);
});

test('Surprise: a zero is plain in the table and a beat in the tooltip; no percent at a zero estimate', () => {
  const model = buildEarningsMetricModel({
    metric: 'eps',
    mode: 'quarterly',
    points: [
      { period: '2026-Q1', actual: 0.5, estimate: 0.5, reported: true },
      { period: '2026-Q2', actual: 0.100001, estimate: 0.1, reported: true },
      { period: '2026-Q3', actual: 0.02, estimate: 0, reported: true },
      { period: '2026-Q4', actual: null, estimate: 0.3, reported: false },
    ],
    reportDates: new Map([['2026-Q2', Date.UTC(2026, 7, 6, 20, 25)]]),
    nextReportDate: Date.UTC(2026, 10, 5, 12),
    currency: 'USD',
  });
  assert.deepEqual(rowTexts(model, 'surprise'), ['0.00%', '0.00%', DASH, DASH]);
  assert.deepEqual(surpriseTones(model), [null, null, null, null]);
  assert.deepEqual(model.tooltips[0].surprise, { text: '0.00', percentText: '0.00%', tone: 'up' });
  assert.deepEqual(model.tooltips[2].surprise, { text: '0.02', percentText: null, tone: 'up' });
  assert.deepEqual(
    model.tooltips.map((tooltip) => tooltip.dateText),
    [null, 'Aug 6, 2026', null, 'Nov 5, 2026'],
  );
  assert.equal(model.forecastFromIndex, 3);
});

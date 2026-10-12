import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  FINANCIAL_HEALTH_NOT_REPORTED_COPY,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '../features/financials/lib/overview/overview-copy.ts';
import { buildOverviewModel } from '../features/financials/lib/overview-view-model.ts';
import type {
  KeyFact,
  OverviewCard,
  OverviewModel,
  PeriodModels,
} from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import {
  FIXTURE_NOW_MS,
  loadPrePhase4Fixture,
  loadReadyFixture,
} from './fixtures/financials/financials-fixtures.mts';

// The helpers live beside their components, whose modules build JSX when they load (the icon
// map). tsx compiles JSX to `React.createElement`, so React is global before they are imported.
Object.assign(globalThis, { React });
const { resolveSectionView } = await import('../features/financials/components/overview-tab.tsx');
const { listCardPeriods, resolveCardPeriod } = await import(
  '../features/financials/components/overview/card-toggle.tsx'
);
const { listDividendCards } = await import(
  '../features/financials/components/overview/dividends-section.tsx'
);
const { EarningsCards, splitMetaText, toDotPoint } = await import(
  '../features/financials/components/overview/earnings-cards.tsx'
);
const { BarLineChart } = await import(
  '../features/financials/components/charts/bar-line-chart.tsx'
);
const { DotPlotChart } = await import(
  '../features/financials/components/charts/dot-plot-chart.tsx'
);
const { WaterfallChart } = await import(
  '../features/financials/components/charts/waterfall-chart.tsx'
);
const { SideLegend } = await import('../features/financials/components/charts/chart-legend.tsx');
const { EarningsTooltipList, SeriesTooltipRow } = await import(
  '../features/financials/components/charts/chart-tooltip.tsx'
);
const { listKeyFactSlots } = await import(
  '../features/financials/components/overview/key-facts.tsx'
);
const { ValuationSummaryCard } = await import(
  '../features/financials/components/overview/valuation-summary-card.tsx'
);
const { CapitalStructureCard } = await import(
  '../features/financials/components/overview/capital-structure-card.tsx'
);

const buildModel = (response: FinancialsReady, isPolling = false): OverviewModel =>
  buildOverviewModel({
    response,
    isPolling,
    isDepositaryReceipt: false,
    displaySymbol: response.symbol,
    nowMs: FIXTURE_NOW_MS,
  });

const readyCard = <Model,>(model: Model): OverviewCard<Model> => ({ status: 'ready', model });

test('card periods: Annual first, a mode without a model is left out', () => {
  assert.deepEqual(listCardPeriods(null), []);
  assert.deepEqual(listCardPeriods({ annual: 1, quarterly: 2 }), ['annual', 'quarterly']);
  assert.deepEqual(listCardPeriods({ annual: null, quarterly: 2 }), ['quarterly']);
  const models: PeriodModels<number> = { annual: 1, quarterly: null };
  assert.deepEqual(listCardPeriods(models), ['annual']);
});

test('a card keeps its mode while it has it, else falls back to the one it has', () => {
  assert.equal(resolveCardPeriod('annual', ['annual', 'quarterly']), 'annual');
  assert.equal(resolveCardPeriod('quarterly', ['annual', 'quarterly']), 'quarterly');
  assert.equal(resolveCardPeriod('annual', ['quarterly']), 'quarterly');
  assert.equal(resolveCardPeriod('quarterly', ['annual']), 'annual');
  assert.equal(resolveCardPeriod('annual', []), 'annual');
  // The Earnings cards start on Quarterly, and keep it when Annual arrives with the quote.
  assert.equal(resolveCardPeriod('quarterly', ['quarterly']), 'quarterly');
  assert.equal(resolveCardPeriod('quarterly', ['annual', 'quarterly']), 'quarterly');
});

/** Each Earnings card's toggle buttons and chart name, as rendered. */
const readEarningsCards = (model: OverviewModel) => {
  const markup = renderToStaticMarkup(
    React.createElement(EarningsCards, { revenue: model.earningsRevenue, eps: model.earningsEps }),
  );
  return {
    buttons: [...markup.matchAll(/<button[^>]*class="fin-toggle-btn"[^>]*>(\w+)<\/button>/g)].map(
      ([button, label]) =>
        [
          label,
          button.includes('disabled=""') && 'disabled',
          button.includes('aria-pressed="true"') && 'pressed',
        ]
          .filter(Boolean)
          .join(' '),
    ),
    chartNames: [...markup.matchAll(/role="img" aria-label="([^".]*)/g)].map(([, name]) => name),
  };
};

test('Earnings cards open on Quarterly; Annual is live only with the quote document', () => {
  assert.deepEqual(readEarningsCards(buildModel(loadReadyFixture('aaoi'))), {
    buttons: ['Annual', 'Quarterly pressed', 'Annual', 'Quarterly pressed'],
    chartNames: [
      'Revenue, quarterly, actual against estimate',
      'Earnings, quarterly, actual against estimate',
    ],
  });
  assert.deepEqual(readEarningsCards(buildModel(loadPrePhase4Fixture('aaoi'))).buttons, [
    'Annual disabled',
    'Quarterly pressed',
    'Annual disabled',
    'Quarterly pressed',
  ]);
  // Still being fetched: the cards do not wait for it, and Annual stays disabled.
  const pending: FinancialsReady = {
    ...loadReadyFixture('aaoi'),
    sections: { ...loadReadyFixture('aaoi').sections, quote: 'pending' },
    quote: null,
  };
  const polling = buildModel(pending, true);
  assert.equal(polling.earningsRevenue.status, 'ready');
  assert.equal(readEarningsCards(polling).buttons[0], 'Annual disabled');
});

test("key facts: the profile slots sit at TradingView's places in the grid", () => {
  const aaoi = buildModel(loadReadyFixture('aaoi'));
  assert.equal(aaoi.keyFacts.status, 'ready');
  if (aaoi.keyFacts.status !== 'ready') return;
  const labels = listKeyFactSlots(aaoi.keyFacts.model.facts).map((slot) =>
    slot.kind === 'fact' ? slot.fact.label : `${slot.label} (profile)`,
  );
  assert.deepEqual(labels, [
    'Market capitalization',
    'Dividend yield (indicated)',
    'Price to earnings Ratio (TTM)',
    'Basic EPS (TTM)',
    'Founded (profile)',
    'Employees (FY)',
    'CEO (profile)',
    'Website (profile)',
  ]);
  const fewer: KeyFact[] = aaoi.keyFacts.model.facts.slice(0, 2);
  assert.deepEqual(
    listKeyFactSlots(fewer).map((slot) => (slot.kind === 'fact' ? slot.kind : slot.id)),
    ['fact', 'fact', 'founded', 'ceo', 'website'],
  );
});

test('the card meta splits into its muted key and its value', () => {
  assert.deepEqual(splitMetaText('Next: Nov 5, 2026'), { key: 'Next:', value: 'Nov 5, 2026' });
  assert.deepEqual(splitMetaText('Nov 5, 2026'), { key: '', value: 'Nov 5, 2026' });
});

test('the non-payer quiet card names the years TradingView covers', () => {
  const dividends = buildModel(loadReadyFixture('aaoi')).dividends;
  assert.deepEqual(dividends, {
    status: 'ready',
    model: {
      kind: 'non-payer',
      message: 'AAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.',
    },
  });
});

test("a payer's Dividends section is judged on its summary and history cards", () => {
  const loading: OverviewCard<never> = { status: 'loading' };
  assert.deepEqual(listDividendCards(loading), [loading]);
  const nonPayer = readyCard({ kind: 'non-payer' as const, message: 'AAOI has never paid.' });
  assert.deepEqual(listDividendCards(nonPayer), [nonPayer]);
  const summary = readyCard({
    payoutShare: 12.04,
    payoutText: '12.04%',
    retainedText: '87.96%',
    yieldTtmText: '0.31%',
    lastPaymentText: '0.27',
    lastExDateText: 'Aug 10, 2026',
    lastPaymentDateText: 'Aug 13, 2026',
  });
  const payer = readyCard({ kind: 'payer' as const, summary, history: loading });
  assert.deepEqual(listDividendCards(payer), [summary, loading]);
  assert.deepEqual(resolveSectionView('dividends', listDividendCards(payer)), { kind: 'loading' });
});

test('AAOI: every section renders its cards', () => {
  const model = buildModel(loadReadyFixture('aaoi'));
  assert.deepEqual(
    resolveSectionView('key-facts', [model.keyFacts, model.ownership, model.capitalStructure]),
    { kind: 'cards' },
  );
  assert.deepEqual(
    resolveSectionView('financial-health', [model.debtCoverage, model.financialPosition]),
    { kind: 'cards' },
  );
  assert.deepEqual(resolveSectionView('dividends', listDividendCards(model.dividends)), {
    kind: 'cards',
  });
});

test('JPM: Financial health is one line, Growth and Profitability keeps its cards', () => {
  const model = buildModel(loadReadyFixture('jpm'));
  assert.deepEqual(
    resolveSectionView('financial-health', [model.debtCoverage, model.financialPosition]),
    { kind: 'line', message: FINANCIAL_HEALTH_NOT_REPORTED_COPY },
  );
  assert.deepEqual(
    resolveSectionView('growth-and-profitability', [model.performance, model.revenueConversion]),
    { kind: 'cards' },
  );
});

test('TradingView pending: its sections load while polling, and say so once settled', () => {
  const pending: FinancialsReady = {
    ...loadReadyFixture('aaoi'),
    sections: { statements: 'ready', tradingview: 'pending', prices: 'ready' },
    tradingview: null,
  };
  const polling = buildModel(pending, true);
  assert.deepEqual(resolveSectionView('earnings', [polling.earningsRevenue, polling.earningsEps]), {
    kind: 'loading',
  });
  // The SEC cards around it render.
  assert.deepEqual(
    resolveSectionView('growth-and-profitability', [
      polling.performance,
      polling.revenueConversion,
    ]),
    { kind: 'cards' },
  );
  const settled = buildModel(pending, false);
  assert.deepEqual(resolveSectionView('earnings', [settled.earningsRevenue, settled.earningsEps]), {
    kind: 'line',
    message: TRADINGVIEW_UNAVAILABLE_COPY,
  });
});

const readyModelOf = <Model,>(card: OverviewCard<Model>): Model => {
  assert.equal(card.status, 'ready');
  return (card as { status: 'ready'; model: Model }).model;
};

/** The chart SVG's accessible name, its narrow spaces read as spaces. */
const readChartName = (element: React.ReactElement): string => {
  const name = renderToStaticMarkup(element).match(/role="img" aria-label="([^"]*)"/)?.[1];
  assert.ok(name !== undefined, 'no role="img" chart');
  return name.replaceAll('\u202f', ' ').replaceAll('&#x27;', "'").replaceAll('&amp;', '&');
};

test("card charts name every period's figures as their tooltips print them", () => {
  // Dividend history and Earnings first: their figures are on no other tab.
  const dividends = readyModelOf(buildModel(loadReadyFixture('aapl')).dividends);
  assert.ok(dividends.kind === 'payer');
  const history = readyModelOf(dividends.history);
  const historyName = readChartName(
    React.createElement(BarLineChart, {
      title: 'Dividend history, annual',
      columns: history.columns,
      series: history.series,
      currency: history.currency,
    }),
  );
  assert.ok(
    historyName.startsWith(
      'Dividend history, annual. 2021: Dividends per share (FY) 0.85 USD, Dividend yield (FY) 0.58%; ',
    ),
    historyName,
  );
  assert.ok(
    historyName.endsWith('2025: Dividends per share (FY) 1.02 USD, Dividend yield (FY) 0.40%'),
    historyName,
  );

  const aaoi = buildModel(loadReadyFixture('aaoi'));
  const eps = readyModelOf(aaoi.earningsEps).quarterly!;
  const epsName = readChartName(
    React.createElement(DotPlotChart, {
      title: 'Earnings, quarterly, actual against estimate',
      points: eps.points.map(toDotPoint),
      unit: eps.currency,
    }),
  );
  assert.ok(
    epsName.startsWith(
      "Earnings, quarterly, actual against estimate. Q3 '25: Date Nov 6, 2025, Actual −0.09 USD, Estimate −0.09 USD, Surprise 0.00 USD (2.16%); ",
    ),
    epsName,
  );
  // A line the tooltip leaves out is left out: the upcoming quarter has its date and estimate.
  assert.ok(
    epsName.endsWith(
      "Q2 '26: Date Aug 6, 2026, Actual 0.06 USD, Estimate 0.02 USD, Surprise 0.04 USD (296.48%); Q3 '26: Date Nov 5, 2026, Estimate 0.14 USD",
    ),
    epsName,
  );
  // Annual: the gallery's tooltips for 2025 and the 2026 estimate.
  const revenue = readyModelOf(aaoi.earningsRevenue).annual!;
  const revenueName = readChartName(
    React.createElement(DotPlotChart, {
      title: 'Revenue, annual, actual against estimate',
      points: revenue.points.map(toDotPoint),
      unit: revenue.currency,
    }),
  );
  assert.ok(
    revenueName.endsWith(
      '2025: Date Feb 26, 2026, Actual 455.71 M USD, Estimate 452.67 M USD, Surprise 3.05 M USD (0.67%); 2026: Date Feb 25, 2027, Estimate 1.05 B USD',
    ),
    revenueName,
  );

  const conversion = readyModelOf(aaoi.revenueConversion).annual;
  assert.ok(conversion);
  const steps = conversion.steps.map((step) => ({ ...step, tooltipLabel: step.label }));
  assert.equal(
    readChartName(
      React.createElement(WaterfallChart, {
        title: 'Revenue to profit conversion, 2025',
        variant: 'card',
        steps,
        currency: conversion.currency,
      }),
    ),
    'Revenue to profit conversion, 2025. Revenue 455.71 M USD, COGS −318.80 M USD, Gross profit 136.91 M USD, Op expenses −191.51 M USD, Op income −54.60 M USD, Non-Op income/expenses 7.90 M USD, Taxes & Other 8.48 M USD, Net income −38.23 M USD',
  );
  // Capital structure's caller already names its figures.
  assert.equal(
    readChartName(
      React.createElement(WaterfallChart, {
        title: 'Capital structure: market cap 8.99 B',
        variant: 'split',
        steps,
        currency: 'USD',
      }),
    ),
    'Capital structure: market cap 8.99 B',
  );
});

test('the Summary and Capital structure charts name their figures as their tooltips print them', () => {
  // The Summary's TTM revenue and net income are printed nowhere else on the Overview.
  const aaoi = buildModel(loadReadyFixture('aaoi'));
  assert.equal(
    readChartName(React.createElement(ValuationSummaryCard, { card: aaoi.valuationSummary })),
    'Summary. Market Cap 8.99 B USD, Revenue (TTM) 595.97 M USD, Net income (TTM) −57.02 M USD',
  );
  // A figure with no value prints "—" and no unit.
  const summary = readyModelOf(aaoi.valuationSummary);
  assert.equal(
    readChartName(
      React.createElement(ValuationSummaryCard, {
        card: readyCard({
          ...summary,
          netIncomeTtm: { value: null, text: '—' },
          netIncomeShare: null,
        }),
      }),
    ),
    'Summary. Market Cap 8.99 B USD, Revenue (TTM) 595.97 M USD, Net income (TTM) —',
  );
  assert.equal(
    readChartName(React.createElement(CapitalStructureCard, { card: aaoi.capitalStructure })),
    'Capital structure. Market cap 8.99 B USD, Debt 300.14 M USD, Cash & equivalents 508.76 M USD, Enterprise value 8.78 B USD',
  );
  // JPM's cash step has no value.
  assert.equal(
    readChartName(
      React.createElement(CapitalStructureCard, {
        card: buildModel(loadReadyFixture('jpm')).capitalStructure,
      }),
    ),
    'Capital structure. Market cap 885.15 B USD, Debt 1.28 T USD, Cash & equivalents —, Enterprise value 2.14 T USD',
  );
});

test('a bracketed share keeps tabular digits: only the brackets opt out', () => {
  const paren = (text: string) =>
    `<span class="fin-paren">(</span>${text}<span class="fin-paren">)</span>`;
  assert.ok(
    renderToStaticMarkup(
      React.createElement(SideLegend, {
        rows: [
          {
            id: 'free-float',
            label: 'Free Float shares',
            valueText: '80.53 M',
            shareText: '94.85%',
          },
        ],
      }),
    ).includes(`<span class="value">80.53 M ${paren('94.85%')}</span>`),
  );
  // A donut segment's tooltip: the value, its unit styled as a unit, then the bracketed share.
  assert.equal(
    renderToStaticMarkup(
      React.createElement(SeriesTooltipRow, {
        label: 'Free Float shares',
        colorVar: '--viz-series-12',
        text: '80.53 M',
        unit: 'USD',
        shareText: '94.85%',
      }),
    ),
    '<span class="label"><span class="fin-dot" style="--s:var(--viz-series-12)"></span>Free Float shares</span>' +
      `<span class="value">80.53 M<span class="fin-unit">USD</span> ${paren('94.85%')}</span>`,
  );
  assert.ok(
    renderToStaticMarkup(
      React.createElement(EarningsTooltipList, {
        tooltip: {
          dateText: null,
          actualText: '455.71 M',
          estimateText: '452.67 M',
          surpriseText: '3.05 M',
          surprisePercentText: '0.67%',
          isBeat: true,
        },
        unit: 'USD',
      }),
    ).includes(`<span class="fin-unit">USD</span> <span class="num">${paren('0.67%')}</span>`),
  );
});

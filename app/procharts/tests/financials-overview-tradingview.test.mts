import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { TRADINGVIEW_UNAVAILABLE_COPY } from '../features/financials/lib/overview/overview-copy.ts';
import {
  PRICE_BASIS_RATIO_RANGE,
  buildCapitalStructure,
  buildDividendSummary,
  buildEarningsCards,
  buildKeyFacts,
  buildOwnership,
  buildValuationSummary,
  describeDividendNonPayer,
  inferDividendFrequency,
  isDividendNonPayer,
  readTradingViewShareBasis,
  type TradingViewCardContext,
} from '../features/financials/lib/overview/overview-tradingview.ts';
import { readQuoteDocument } from '../features/financials/lib/quote-document.ts';
import { resolveOverviewPrice } from '../features/financials/lib/statistics/price-closes.ts';
import type {
  EarningsCardModel,
  OverviewCard,
  PeriodModels,
  PriceBasis,
} from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import {
  FIXTURE_NOW_MS,
  loadPrePhase4Fixture,
  loadReadyFixture,
} from './fixtures/financials/financials-fixtures.mts';

// The Earnings cards' axis pins read the labels the dot plot draws. A server render never measures
// the plot box (`usePlotBoxWidth` sets its width in a layout effect), so the chart would draw no
// axis: the module is replaced by a measured box before the components load.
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
const { DotPlotChart } = await import(
  '../features/financials/components/charts/dot-plot-chart.tsx'
);
const { toDotPoint } = await import(
  '../features/financials/components/overview/earnings-cards.tsx'
);

// Oracles: TradingView's scanner columns captured 2026-10-10 (tv-formulas §8), whose values use
// the latest close (2026-10-09), and the AAOI Overview frames (gallery, 2026-10-09). The Earnings
// cards' report dates and Annual mode are fixture-derived: the gallery drew them from the same
// quote capture (financials-overview.html, "Earnings cards · Annual").

const aaoi = loadReadyFixture('aaoi');
const aapl = loadReadyFixture('aapl');
const jpm = loadReadyFixture('jpm');
const tsm = loadReadyFixture('tsm');

const lakePrice = (close: number): PriceBasis => ({
  source: 'lake-settled',
  close,
  date: '2026-10-09',
});

const contextFor = (
  response: FinancialsReady,
  price?: PriceBasis | null,
): TradingViewCardContext => ({
  price: price === undefined ? resolveOverviewPrice(response, FIXTURE_NOW_MS) : price,
  tradingview: 'ready',
  prices: 'ready',
});

const readyModel = <Model,>(card: OverviewCard<Model>): Model => {
  assert.equal(card.status, 'ready');
  return (card as { status: 'ready'; model: Model }).model;
};

const legible = (text: string) => text.replaceAll(' ', ' ');

const assertRelative = (
  actual: number | null,
  expected: number,
  tolerance: number,
  label: string,
) => {
  assert.ok(actual !== null, `${label} is null`);
  assert.ok(
    Math.abs(actual / expected - 1) <= tolerance,
    `${label}: ${actual} against ${expected}`,
  );
};

test('market cap is re-priced on TradingView share basis (market_cap_basic / close)', () => {
  assert.ok(aapl.tradingview);
  assertRelative(readTradingViewShareBasis(aapl.tradingview), 14_594_180_263, 1e-9, 'AAPL basis');
  const capital = readyModel(buildCapitalStructure(aapl, contextFor(aapl)));
  // At 336.64 (the lake's settled close, equal to the capture close).
  assertRelative(capital.marketCap.value, 4_912_984_843_791, 1e-6, 'AAPL market cap');
  assert.equal(legible(capital.marketCap.text), '4.91 T');
  // EV = market cap + sum_for_enterprise_value = `enterprise_value_current`.
  assertRelative(capital.enterpriseValue.value, 4_934_930_000_000, 1e-5, 'AAPL EV');
  const bank = readyModel(buildCapitalStructure(jpm, contextFor(jpm)));
  assertRelative(bank.enterpriseValue.value, 2_135_788_000_000, 1e-5, 'JPM EV');
  // AAOI at 109.64 (TradingView's latest close): `enterprise_value_current` 9.101 B.
  const aaoiAtClose = readyModel(buildCapitalStructure(aaoi, contextFor(aaoi, lakePrice(109.64))));
  assertRelative(aaoiAtClose.enterpriseValue.value, 9_100_507_566, 1e-6, 'AAOI EV at 109.64');
});

test('AAOI Capital structure at the settled 105.90: 8.99 B, 300.14 M, 508.76 M, EV 8.78 B', () => {
  const capital = readyModel(buildCapitalStructure(aaoi, contextFor(aaoi)));
  assert.equal(capital.currency, 'USD');
  assert.deepEqual(
    [capital.marketCap, capital.debt, capital.cash, capital.enterpriseValue].map((figure) =>
      legible(figure.text),
    ),
    ['8.99 B', '300.14 M', '508.76 M', '8.78 B'],
  );
});

test('AAOI Key facts: TradingView labels verbatim, re-priced values, links to built tabs', () => {
  const facts = readyModel(buildKeyFacts(aaoi, contextFor(aaoi)));
  assert.deepEqual(
    facts.facts.map(({ id, label, text, unit, linkTab }) => ({
      id,
      label,
      text: legible(text),
      unit,
      linkTab,
    })),
    [
      {
        id: 'market-cap',
        label: 'Market capitalization',
        text: '8.99 B',
        unit: 'USD',
        linkTab: null,
      },
      {
        id: 'dividend-yield-indicated',
        label: 'Dividend yield (indicated)',
        text: '—',
        unit: null,
        linkTab: 'dividends',
      },
      {
        id: 'price-to-earnings-ttm',
        label: 'Price to earnings Ratio (TTM)',
        text: '—',
        unit: null,
        linkTab: 'statistics',
      },
      {
        id: 'basic-eps-ttm',
        label: 'Basic EPS (TTM)',
        text: '−0.78',
        unit: 'USD',
        linkTab: 'statements',
      },
      {
        id: 'employees',
        label: 'Employees (FY)',
        text: '4.69 K',
        unit: null,
        linkTab: 'statistics',
      },
    ],
  );
  assert.deepEqual(facts.price, { source: 'lake-settled', close: 105.9, date: '2026-10-08' });
});

test('AAPL P/E, P/S and the indicated yield at the settled close', () => {
  const summary = readyModel(buildValuationSummary(aapl, contextFor(aapl)));
  assertRelative(summary.priceToEarnings.value, 38.5909, 1e-5, 'AAPL P/E');
  assert.equal(summary.priceToEarnings.text, '38.59x');
  assertRelative(summary.priceToSales.value, 10.6112, 1e-5, 'AAPL P/S');
  assert.equal(summary.priceToSales.text, '10.61x');
  const facts = readyModel(buildKeyFacts(aapl, contextFor(aapl)));
  assert.equal(facts.facts.find((fact) => fact.id === 'dividend-yield-indicated')?.text, '0.32%');
  assert.equal(facts.facts.find((fact) => fact.id === 'price-to-earnings-ttm')?.text, '38.59');
  // TradingView prints 166,000 as "166 K", not "166.00 K".
  assert.equal(
    legible(facts.facts.find((fact) => fact.id === 'employees')?.text ?? ''),
    '166 K',
  );
});

test('the dividend frequency snaps TradingView indicated yield to 1, 2, 4 or 12 payments', () => {
  assert.ok(aapl.tradingview && jpm.tradingview && aaoi.tradingview);
  // AAPL 4 × 0.27 / 336.64 = 0.3208%; JPM 4 × 1.65 / 332.99 = 1.9820%.
  assert.equal(inferDividendFrequency(aapl.tradingview.scalars), 4);
  assert.equal(inferDividendFrequency(jpm.tradingview.scalars), 4);
  assert.equal(inferDividendFrequency(aaoi.tradingview.scalars), null);
  const jpmFacts = readyModel(buildKeyFacts(jpm, contextFor(jpm)));
  assert.equal(
    jpmFacts.facts.find((fact) => fact.id === 'dividend-yield-indicated')?.text,
    '1.98%',
  );
  // A yield that fits no frequency within 10% (3.4 payments) is no indicated yield.
  assert.equal(
    inferDividendFrequency({ ...aapl.tradingview.scalars, dividends_yield: 0.2727 }),
    null,
  );
});

test('a price a split away from the capture price leaves the re-priced values —', () => {
  assert.deepEqual(PRICE_BASIS_RATIO_RANGE, [0.6, 1.67]);
  const halved = contextFor(aapl, lakePrice(336.64 / 2));
  const capital = readyModel(buildCapitalStructure(aapl, halved));
  assert.equal(capital.marketCap.value, null);
  assert.equal(capital.enterpriseValue.value, null);
  // Debt and cash are not price figures.
  assert.notEqual(capital.debt.value, null);
  const summary = readyModel(buildValuationSummary(aapl, halved));
  assert.equal(summary.priceToEarnings.text, '—');
  assert.equal(summary.revenueShare, null);
  const facts = readyModel(buildKeyFacts(aapl, halved));
  assert.equal(facts.facts[0].text, '—');
  assert.equal(facts.facts[0].unit, null);
  assert.equal(facts.facts[1].text, '—');
});

test('without a lake close the capture close prices the page; an old document has no price', () => {
  const withoutPrices = {
    ...aapl,
    sections: { ...aapl.sections, prices: 'failed' as const },
    prices: null,
  };
  const price = resolveOverviewPrice(withoutPrices, FIXTURE_NOW_MS);
  assert.equal(price?.source, 'tradingview-close');
  const capital = readyModel(
    buildCapitalStructure(withoutPrices, contextFor(withoutPrices, price)),
  );
  assertRelative(capital.marketCap.value, 4_912_984_843_791, 1e-9, 'fallback market cap');

  assert.ok(aapl.tradingview);
  const oldDocument: FinancialsReady = {
    ...withoutPrices,
    tradingview: {
      ...aapl.tradingview,
      scalars: { ...aapl.tradingview.scalars, close: null, market_cap_basic: null },
    },
  };
  const oldCapital = readyModel(buildCapitalStructure(oldDocument, contextFor(oldDocument)));
  assert.equal(oldCapital.marketCap.text, '—');
  assert.equal(oldCapital.enterpriseValue.text, '—');
});

test('AAOI Ownership: 80.53 M (94.85%) free float, 4.38 M (5.15%) closely held, 84.91 M', () => {
  const ownership = readyModel(buildOwnership(aaoi, contextFor(aaoi)));
  assert.equal(legible(ownership.totalText), '84.91 M');
  assert.deepEqual(
    ownership.segments.map(({ id, label, colorVar, valueText, shareText, share }) => ({
      id,
      label,
      colorVar,
      valueText: legible(valueText),
      shareText,
      share,
    })),
    [
      {
        id: 'free-float',
        label: 'Free Float shares',
        colorVar: '--viz-series-12',
        valueText: '80.53 M',
        shareText: '94.85%',
        share: 94.85,
      },
      {
        id: 'closely-held',
        label: 'Closely held shares',
        colorVar: '--viz-series-6',
        valueText: '4.38 M',
        shareText: '5.15%',
        share: 5.15,
      },
    ],
  );
  // BRK.B has no float: the card keeps its grammar with every value —.
  const brk = loadReadyFixture('brk-b');
  const empty = readyModel(buildOwnership(brk, contextFor(brk)));
  assert.equal(empty.totalText, '—');
  assert.ok(empty.segments.every((segment) => segment.valueText === '—' && segment.share === null));
});

test('AAOI Valuation summary: revenue and net income shares of market cap, signed', () => {
  const summary = readyModel(buildValuationSummary(aaoi, contextFor(aaoi)));
  assert.equal(legible(summary.marketCap.text), '8.99 B');
  assert.equal(legible(summary.revenueTtm.text), '595.97 M');
  assert.equal(legible(summary.netIncomeTtm.text), '−57.02 M');
  // 595.97 M / 8.99 B = 6.63% and −57.02 M / 8.99 B = −0.63% (drawn as a 1% sliver).
  assert.equal(Math.round((summary.revenueShare ?? 0) * 100) / 100, 6.63);
  assert.equal(Math.round((summary.netIncomeShare ?? 0) * 100) / 100, -0.63);
  assert.equal(summary.priceToEarnings.text, '—');
  // 105.90 / 7.3064 (`revenue_per_share_ttm`).
  assert.equal(summary.priceToSales.text, '14.49x');
});

/** Both cards, the quote document read as the Overview reads it. */
const buildCards = (response: FinancialsReady) =>
  buildEarningsCards(
    response,
    contextFor(response),
    readQuoteDocument(response, response.sections.quote === 'ready' ? 'ready' : 'unavailable'),
  );

const modeOf = (
  card: OverviewCard<PeriodModels<EarningsCardModel>>,
  mode: 'annual' | 'quarterly',
): EarningsCardModel => {
  const model = readyModel(card)[mode];
  assert.ok(model, `no ${mode} model`);
  return model;
};

test('Earnings: the last four reported quarters and the next one, surprise from unrounded inputs', () => {
  // Without the quote document: only the latest reported quarter and the next one are dated.
  const { revenue, eps } = buildCards(loadPrePhase4Fixture('aaoi'));
  assert.equal(readyModel(revenue).annual, null);
  const revenueCard = modeOf(revenue, 'quarterly');
  assert.deepEqual(
    revenueCard.points.map((point) => point.label),
    ["Q3 '25", "Q4 '25", "Q1 '26", "Q2 '26", "Q3 '26"],
  );
  const latest = revenueCard.points[3];
  assert.equal(latest.dateText, 'Aug 6, 2026');
  assert.equal(legible(latest.actualText ?? ''), '191.92 M');
  assert.equal(legible(latest.surprise?.text ?? ''), '1.44 M');
  assert.equal(latest.surprisePercent?.text, '0.76%');
  assert.equal(latest.isBeat, true);
  const miss = revenueCard.points[2];
  assert.equal(miss.dateText, null);
  assert.equal(miss.surprisePercent?.text, '−3.72%');
  assert.equal(miss.isBeat, false);
  const upcoming = revenueCard.points[4];
  assert.equal(upcoming.isReported, false);
  assert.equal(upcoming.actual, null);
  assert.equal(upcoming.dateText, 'Nov 5, 2026');
  assert.equal(legible(upcoming.estimateText ?? ''), '268.11 M');
  assert.equal(upcoming.surprise, null);
  assert.equal(revenueCard.nextReleaseText, null);

  const epsCard = modeOf(eps, 'quarterly');
  assert.equal(epsCard.nextReleaseText, 'Next: Nov 5, 2026');
  assert.equal(epsCard.points[3].actualText, '0.06');
  // 0.06 − 0.015133 over |0.015133|.
  assert.equal(epsCard.points[3].surprisePercent?.text, '296.48%');
  assert.equal(epsCard.points[2].surprisePercent?.text, '−42.85%');
});

test('Earnings Quarterly with the quote document: a Date on every quarter', () => {
  const { revenue, eps } = buildCards(aaoi);
  for (const card of [revenue, eps]) {
    assert.deepEqual(
      modeOf(card, 'quarterly').points.map((point) => [point.label, point.dateText]),
      [
        ["Q3 '25", 'Nov 6, 2025'],
        ["Q4 '25", 'Feb 26, 2026'],
        ["Q1 '26", 'May 7, 2026'],
        ["Q2 '26", 'Aug 6, 2026'],
        // The upcoming quarter: the scan document's next report date.
        ["Q3 '26", 'Nov 5, 2026'],
      ],
    );
  }
  // The gallery's older-quarter tooltip (Q4 '25 EPS).
  const olderQuarter = modeOf(eps, 'quarterly').points[1];
  assert.deepEqual(
    [
      olderQuarter.actualText,
      olderQuarter.estimateText,
      olderQuarter.surprise?.text,
      olderQuarter.surprisePercent?.text,
      olderQuarter.isBeat,
    ],
    ['−0.01', '−0.11', '0.10', '90.83%', true],
  );
});

test('Earnings Annual (AAOI): 2022–2025 and the 2026 estimate, dated, as the gallery draws them', () => {
  const { revenue, eps } = buildCards(aaoi);
  const annualRevenue = modeOf(revenue, 'annual');
  assert.equal(annualRevenue.currency, 'USD');
  assert.equal(annualRevenue.nextReleaseText, null);
  assert.deepEqual(
    annualRevenue.points.map((point) => ({
      label: point.label,
      dateText: point.dateText,
      actualText: legible(point.actualText ?? '—'),
      estimateText: legible(point.estimateText ?? '—'),
      surprise: point.surprise === null ? null : legible(point.surprise.text),
      surprisePercent: point.surprisePercent?.text ?? null,
      isBeat: point.isBeat,
    })),
    [
      {
        label: '2022',
        dateText: 'Feb 23, 2023',
        actualText: '222.82 M',
        estimateText: '222.51 M',
        surprise: '312.70 K',
        surprisePercent: '0.14%',
        isBeat: true,
      },
      {
        label: '2023',
        dateText: 'Feb 22, 2024',
        actualText: '217.65 M',
        estimateText: '227.34 M',
        // The rounded figures' difference is −9.69 M; the rule is the
        // unrounded difference, −9,697,420 (as 2025's 3.05 M, not 3.04 M).
        surprise: '−9.70 M',
        surprisePercent: '−4.27%',
        isBeat: false,
      },
      {
        label: '2024',
        dateText: 'Feb 26, 2025',
        actualText: '249.37 M',
        estimateText: '249.24 M',
        surprise: '126.43 K',
        surprisePercent: '0.05%',
        isBeat: true,
      },
      {
        label: '2025',
        dateText: 'Feb 26, 2026',
        actualText: '455.71 M',
        estimateText: '452.67 M',
        surprise: '3.05 M',
        surprisePercent: '0.67%',
        isBeat: true,
      },
      {
        // The first forecast year: the expected release of fiscal 2026.
        label: '2026',
        dateText: 'Feb 25, 2027',
        actualText: '—',
        estimateText: '1.05 B',
        surprise: null,
        surprisePercent: null,
        isBeat: null,
      },
    ],
  );
  const annualEps = modeOf(eps, 'annual');
  // The EPS card keeps its meta in both modes.
  assert.equal(annualEps.nextReleaseText, 'Next: Nov 5, 2026');
  assert.deepEqual(
    annualEps.points.map((point) => [point.label, point.actualText, point.estimateText]),
    [
      ['2022', '−1.01', '−1.12'],
      ['2023', '−0.42', '−0.49'],
      ['2024', '−0.79', '−0.81'],
      ['2025', '−0.26', '−0.33'],
      ['2026', null, '0.74'],
    ],
  );
  assert.ok(annualEps.points.slice(0, 4).every((point) => point.isBeat === true));
  // The value axes, TradingView's rule over every point (DESIGN § Financials view, Value axes).
  // EPS is the drawn 1.20 … −1.20 and revenue the gallery's 1.20 B … 0.00 (the Phase 3 rule took
  // 270 M for 1.05 B); Quarterly is tv-08's 280 M … 0.00 and 0.16 … −0.16 (the Phase 3 rule took
  // 0.07 for EPS). Read as the card's dot plot draws them (right-aligned at the plot box's edge),
  // top rule first.
  const ticksOf = (model: EarningsCardModel) => {
    const html = renderToStaticMarkup(
      React.createElement(DotPlotChart, {
        title: 'Earnings',
        points: model.points.map(toDotPoint),
        unit: model.currency,
      }),
    );
    assert.match(html, new RegExp(`<svg class="fin-chart" width="${PLOT_BOX_WIDTH}"`));
    return [
      ...html.matchAll(
        /<text(?: class="[^"]*")? x="([\d.]+)" y="[\d.]+" text-anchor="end"[^>]*>([^<]*)<\/text>/g,
      ),
    ]
      .filter(([, x]) => Number(x) === PLOT_BOX_WIDTH)
      .map(([, , label]) => legible(label));
  };
  assert.deepEqual(ticksOf(annualEps), ['1.20', '0.60', '0.00', '−0.60', '−1.20']);
  assert.deepEqual(ticksOf(annualRevenue), ['1.20 B', '900.00 M', '600.00 M', '300.00 M', '0.00']);
  assert.deepEqual(ticksOf(modeOf(revenue, 'quarterly')), [
    '280.00 M',
    '210.00 M',
    '140.00 M',
    '70.00 M',
    '0.00',
  ]);
  assert.deepEqual(ticksOf(modeOf(eps, 'quarterly')), ['0.16', '0.08', '0.00', '−0.08', '−0.16']);
});

test("a dot plot draws its zero as the bold ink baseline where TradingView's arithmetic lands it on 0", () => {
  // TradingView (its DetailsChart bundle and AAOI, KO, RIVN, INTC and LCID at 1916, 2026-11-06)
  // bolds a rule whose value is exactly 0, adding the rule values up in floating point. AAOI's
  // Annual EPS (−1.20 … 1.20, a step of 6 × 0.1 = 0.6000000000000001) leaves its middle rule at
  // 2.2e−16: five plain rules and a regular 0.00. Its Quarterly EPS (−0.16 … 0.16, 8 × 0.01 =
  // 0.08) lands it on 0, and its Revenue card's zero is the bottom rule: the bold rule and 0.00.
  const { revenue, eps } = buildCards(aaoi);
  const zeroOf = (model: EarningsCardModel) => {
    const html = renderToStaticMarkup(
      React.createElement(DotPlotChart, {
        title: 'Earnings',
        points: model.points.map(toDotPoint),
        unit: model.currency,
      }),
    );
    return {
      baselines: [...html.matchAll(/<rect class="fin-baseline"[^>]*y="([\d.]+)"/g)].map(([, y]) =>
        Number(y),
      ),
      boldLabels: [...html.matchAll(/<text class="is-value is-zero"[^>]*>([^<]*)<\/text>/g)].map(
        ([, label]) => label,
      ),
    };
  };
  assert.deepEqual(zeroOf(modeOf(eps, 'annual')), { baselines: [], boldLabels: [] });
  assert.deepEqual(zeroOf(modeOf(eps, 'quarterly')), { baselines: [72], boldLabels: ['0.00'] });
  assert.deepEqual(zeroOf(modeOf(revenue, 'annual')), { baselines: [137], boldLabels: ['0.00'] });
});

test('Earnings Annual is disabled without the quote document, a reported year or one currency', () => {
  // A scanner older than Phase 4, or a body cached before its deploy.
  for (const card of Object.values(buildCards(loadPrePhase4Fixture('aaoi')))) {
    assert.equal(readyModel(card).annual, null);
    assert.notEqual(readyModel(card).quarterly, null);
  }
  // Pending (even while polling), failed or unavailable: the reader passes nothing.
  for (const state of ['pending', 'failed', 'unavailable'] as const) {
    const response = { ...aaoi, sections: { ...aaoi.sections, quote: state } };
    assert.equal(readyModel(buildCards(response).revenue).annual, null, state);
  }
  // Ready, but no reported year (BH stores an empty series).
  const unreported = structuredClone(aaoi);
  assert.ok(unreported.quote);
  unreported.quote.annualRevenues = unreported.quote.annualRevenues.map((point) => ({
    ...point,
    reported: false,
  }));
  const { revenue, eps } = buildCards(unreported);
  assert.equal(readyModel(revenue).annual, null);
  assert.notEqual(readyModel(eps).annual, null);
  // Ready, but in another currency than the scan document's.
  const otherCurrency = structuredClone(aaoi);
  assert.ok(otherCurrency.quote);
  otherCurrency.quote.currency = 'TWD';
  assert.ok(Object.values(buildCards(otherCurrency)).every((card) => !readyModel(card).annual));
});

test('the non-payer sentence is bounded by TradingView annual history', () => {
  assert.ok(aaoi.tradingview);
  assert.equal(
    describeDividendNonPayer('AAOI', aaoi.tradingview),
    'AAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.',
  );
  const noHistory = {
    ...aaoi.tradingview,
    annual: { ...aaoi.tradingview.annual, 'dividends-per-share': undefined },
  };
  assert.equal(describeDividendNonPayer('AAOI', noHistory), 'AAOI has not announced a dividend.');
});

test('dividends: AAOI never paid; AAPL and TSM are payers; the AAPL summary texts', () => {
  assert.ok(aaoi.tradingview && aapl.tradingview && tsm.tradingview);
  assert.equal(isDividendNonPayer(aaoi.tradingview), true);
  assert.equal(isDividendNonPayer(aapl.tradingview), false);
  assert.equal(isDividendNonPayer(tsm.tradingview), false);
  assert.deepEqual(buildDividendSummary(aapl.tradingview), {
    payoutShare: aapl.tradingview.scalars.dividend_payout_ratio_ttm,
    payoutText: '12.04%',
    retainedText: '87.96%',
    yieldTtmText: '0.31%',
    lastPaymentText: '0.27',
    lastExDateText: 'Aug 10, 2026',
    lastPaymentDateText: 'Aug 13, 2026',
  });
});

test('TradingView cards load while TradingView loads and say so when it is not there', () => {
  const loading: TradingViewCardContext = { ...contextFor(aaoi), tradingview: 'loading' };
  assert.deepEqual(buildOwnership(aaoi, loading), { status: 'loading' });
  // Price-dependent cards also wait for the lake price; the others do not.
  const pricesLoading: TradingViewCardContext = { ...contextFor(aaoi), prices: 'loading' };
  assert.deepEqual(buildKeyFacts(aaoi, pricesLoading), { status: 'loading' });
  assert.equal(buildOwnership(aaoi, pricesLoading).status, 'ready');
  const unavailable: TradingViewCardContext = { ...contextFor(aaoi), tradingview: 'unavailable' };
  assert.deepEqual(buildCapitalStructure(aaoi, unavailable), {
    status: 'unavailable',
    reason: 'source-unavailable',
    message: TRADINGVIEW_UNAVAILABLE_COPY,
  });
});

test('KO and NVDA: quarterly payers, indicated yields 2.4077% and 0.4361%', () => {
  for (const [name, expected] of [
    ['ko', 2.4077],
    ['nvda', 0.4361],
  ] as const) {
    const response = loadReadyFixture(name);
    assert.ok(response.tradingview);
    assert.equal(inferDividendFrequency(response.tradingview.scalars), 4, name);
    const facts = readyModel(buildKeyFacts(response, contextFor(response)));
    const text = facts.facts.find((fact) => fact.id === 'dividend-yield-indicated')?.text;
    assert.equal(text, `${expected.toFixed(2)}%`, name);
  }
});

test('a multi-class issuer market cap is company-wide on TradingView basis (GOOGL 4.28 T)', () => {
  const googl = loadReadyFixture('googl');
  const capital = readyModel(buildCapitalStructure(googl, contextFor(googl)));
  assert.equal(legible(capital.marketCap.text), '4.28 T');
});

test('Key facts carry the settled close\'s date for "Price as of"; a capture close has none', () => {
  const facts = readyModel(buildKeyFacts(aaoi, contextFor(aaoi)));
  assert.deepEqual(facts.price, { source: 'lake-settled', close: 105.9, date: '2026-10-08' });
  assert.equal(facts.priceDateLabel, 'Oct 8, 2026');
  const withoutPrices = {
    ...aapl,
    sections: { ...aapl.sections, prices: 'failed' as const },
    prices: null,
  };
  const fallback = readyModel(buildKeyFacts(withoutPrices, contextFor(withoutPrices)));
  assert.equal(fallback.price?.source, 'tradingview-close');
  assert.equal(fallback.priceDateLabel, null);
  assert.equal(readyModel(buildKeyFacts(aaoi, contextFor(aaoi, null))).priceDateLabel, null);
});

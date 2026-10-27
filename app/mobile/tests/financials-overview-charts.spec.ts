import { expect, test, type Locator, type Page } from '@playwright/test';

import type { FinancialsReady } from '../../procharts/types/financials.ts';
import aaoiReady from '../../procharts/tests/fixtures/financials/aaoi-ready.json';
import mnstReady from '../../procharts/tests/fixtures/financials/mnst-ready.json';
import {
  buildOverviewModel,
  CARD_FRAME,
  describeBarLineFigures,
  labelChartWithFigures,
  wrapPeriodLabel,
} from '../features/financials/lib/financials-view-models.ts';
import { installMocks, openSymbol } from './financials-route';

// The Overview pill's sections and its bar/line period cards (design/gallery/components/
// native-financials.html `?view=financials`, `financials-aapl`). The chart names are the gallery's
// aria-labels word for word; the card heights are the card frame's 161 plus a line per wrapped
// period label, the wrap decided by the measured pitch (D1, D4). The donut, waterfall and dot-plot
// cards are another package's, so nothing here reads them.

const AAOI = aaoiReady as unknown as FinancialsReady;
const CONTENT_WIDTH = 370;
const BAND_FILL = '#f8f8f8';

const AAOI_NAMES = {
  valuationRatios:
    'Valuation ratios, annual. 2021: P/S 0.65x; 2022: P/S 0.24x; 2023: P/S 2.84x; 2024: P/S 6.14x; 2025: P/S 4.60x',
  performance:
    'Performance, annual. 2021: Revenue 211.56 M USD, Net income −54.16 M USD, Net margin −25.60%; 2022: Revenue 222.82 M USD, Net income −66.40 M USD, Net margin −29.80%; 2023: Revenue 217.65 M USD, Net income −56.05 M USD, Net margin −25.75%; 2024: Revenue 249.37 M USD, Net income −186.73 M USD, Net margin −74.88%; 2025: Revenue 455.71 M USD, Net income −38.23 M USD, Net margin −8.39%',
  debtCoverage:
    'Debt level and coverage, annual. 2021: Debt 141.70 M USD, Free cash flow −19.63 M USD, Cash & equivalents 34.66 M USD; 2022: Debt 143.19 M USD, Free cash flow −17.23 M USD, Cash & equivalents 24.68 M USD; 2023: Debt 105.31 M USD, Free cash flow −17.01 M USD, Cash & equivalents 45.37 M USD; 2024: Debt 171.60 M USD, Free cash flow −112.93 M USD, Cash & equivalents 67.43 M USD; 2025: Debt 214.72 M USD, Free cash flow −353.58 M USD, Cash & equivalents 206.14 M USD',
  financialPosition:
    'Financial position analysis, 2025. Short term: Assets 675.73 M USD, Liabilities 257.28 M USD; Long term: Assets 492.70 M USD, Liabilities 177.22 M USD',
};

const AAPL_DIVIDEND_HISTORY =
  'Dividend history, annual. 2021: Dividends per share (FY) 0.85 USD, Dividend yield (FY) 0.58%; 2022: Dividends per share (FY) 0.90 USD, Dividend yield (FY) 0.60%; 2023: Dividends per share (FY) 0.94 USD, Dividend yield (FY) 0.55%; 2024: Dividends per share (FY) 0.98 USD, Dividend yield (FY) 0.43%; 2025: Dividends per share (FY) 1.02 USD, Dividend yield (FY) 0.40%';

/** The seven sections in the web's order, each with the pill its title opens (`null`: none). */
const SECTIONS = [
  { testID: 'financials-key-facts', title: 'Key facts', pill: null },
  { testID: 'overview-section-valuation', title: 'Valuation', pill: 'statistics' },
  { testID: 'overview-section-growth', title: 'Growth and Profitability', pill: 'statements' },
  { testID: 'overview-section-segments', title: 'Segment revenue', pill: 'segments' },
  { testID: 'overview-section-earnings', title: 'Earnings', pill: 'earnings' },
  { testID: 'overview-section-dividends', title: 'Dividends', pill: 'dividends' },
  { testID: 'overview-section-health', title: 'Financial health', pill: 'statements' },
] as const;

const openOverview = async (page: Page, symbol = 'AAOI'): Promise<void> => {
  await openSymbol(page, symbol);
  await page.getByTestId('symbol-tab-financials').click();
  await expect(page.getByTestId('financials-pill-overview')).toHaveAttribute('aria-selected', 'true');
};

/** A card chart by its name, once laid out: its five rules drawn (the axis column measured). */
const findChart = async (page: Page, name: string): Promise<Locator> => {
  const chart = page.getByRole('img', { name, exact: true });
  await expect(chart.locator('svg rect[height="1"]')).toHaveCount(5);
  return chart;
};

/** The plot's left edge and width: the rules run across it. */
const readPlot = (chart: Locator): Promise<{ left: number; width: number }> =>
  chart
    .locator('svg rect[height="1"]')
    .first()
    .evaluate((rect) => ({
      left: Number(rect.getAttribute('x')),
      width: Number(rect.getAttribute('width')),
    }));

/** A card chart's height: 161, and 16 more when a period label wraps at the measured pitch. */
const expectCardHeight = async (chart: Locator, labels: readonly string[]): Promise<void> => {
  const plot = await readPlot(chart);
  const pitch = plot.width / labels.length;
  const lineCount = Math.max(...labels.map((label) => wrapPeriodLabel(label, pitch).length));
  await expect
    .poll(async () => (await chart.boundingBox())?.height)
    .toBe(CARD_FRAME.height + (lineCount - 1) * CARD_FRAME.xLabelLeading);
  expect((await chart.boundingBox())?.width).toBe(CONTENT_WIDTH);
};

test('the Overview draws its seven sections in the web order; a title chevron opens its pill', async ({
  page,
}) => {
  await installMocks(page);
  await openOverview(page);

  const tops: number[] = [];
  for (const { testID, title } of SECTIONS) {
    const section = page.getByTestId(testID);
    await expect(section.getByRole('heading', { name: title, exact: true }).first()).toBeVisible();
    tops.push((await section.boundingBox())?.y ?? Number.NaN);
  }
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  await expect(
    page.getByTestId('financials-key-facts').getByRole('link', { name: 'Key facts', exact: true }),
  ).toHaveCount(0);

  for (const { testID, title, pill } of SECTIONS) {
    if (pill === null) continue;
    await page.getByTestId(testID).getByRole('link', { name: title, exact: true }).click();
    await expect(page.getByTestId(`financials-pill-${pill}`)).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('financials-pill-overview').click();
  }
});

test('the period cards name every figure as the gallery does, 161 tall on the card frame', async ({
  page,
}) => {
  await installMocks(page);
  await openOverview(page);
  for (const name of Object.values(AAOI_NAMES)) {
    const chart = await findChart(page, name);
    expect(await chart.boundingBox()).toMatchObject({ width: CONTENT_WIDTH, height: 161 });
  }
  // Each card's toggle opens on Annual; its chips sit under the chart.
  const performance = page.getByTestId('overview-card-performance');
  await expect(performance.getByRole('radio', { name: 'Annual', exact: true })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  for (const chip of ['Revenue', 'Net income', 'Net margin %']) {
    await expect(performance.getByText(chip, { exact: true })).toBeVisible();
  }
});

test('the toggle switches a card to Quarterly, and its name and labels with it', async ({ page }) => {
  await installMocks(page);
  await openOverview(page);
  const model = buildOverviewModel({
    response: AAOI,
    isPolling: false,
    isDepositaryReceipt: false,
    displaySymbol: 'AAOI',
    nowMs: Date.now(),
  });

  for (const [testID, title, card] of [
    ['overview-card-valuation-ratios', 'Valuation ratios', model.valuationRatios],
    ['overview-card-performance', 'Performance', model.performance],
  ] as const) {
    const quarterly = card.status === 'ready' ? card.model.quarterly : null;
    if (quarterly === null) throw new Error(`${title} has no quarterly model`);
    const name = labelChartWithFigures(
      `${title}, quarterly`,
      describeBarLineFigures(quarterly.columns, quarterly.series, quarterly.currency),
    );
    const toggle = page.getByTestId(`${testID}-period`);
    await toggle.getByRole('radio', { name: 'Quarterly', exact: true }).click();
    await expect(toggle.getByRole('radio', { name: 'Quarterly', exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    const chart = await findChart(page, name);
    await expectCardHeight(
      chart,
      quarterly.columns.map((column) => column.label),
    );
  }
});

test('one selection across two charts: a tap on Performance drops the Valuation ratios one', async ({
  page,
}) => {
  await installMocks(page);
  await openOverview(page);
  const valuation = await findChart(page, AAOI_NAMES.valuationRatios);
  const performance = await findChart(page, AAOI_NAMES.performance);
  const valuationPitch = (await readPlot(valuation)).width / 5;
  const performancePitch = (await readPlot(performance)).width / 5;

  await valuation
    .getByTestId('chart-press-layer')
    .tap({ position: { x: 4.5 * valuationPitch, y: 80 } });
  await expect(valuation.getByTestId('chart-tooltip')).toBeVisible();
  await expect(valuation.locator(`svg rect[fill="${BAND_FILL}"]`)).toHaveCount(1);

  await performance
    .getByTestId('chart-press-layer')
    .tap({ position: { x: 1.5 * performancePitch, y: 80 } });
  await expect(performance.getByTestId('chart-tooltip')).toBeVisible();
  for (const row of ['Revenue', 'Net income', 'Net margin']) {
    await expect(performance.getByTestId('chart-tooltip').getByText(row, { exact: true })).toBeVisible();
  }
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(1);
  await expect(valuation.locator(`svg rect[fill="${BAND_FILL}"]`)).toHaveCount(0);
  await expect(performance.locator(`svg rect[fill="${BAND_FILL}"]`)).toHaveCount(1);

  // A switch to Quarterly draws the card afresh, with nothing selected.
  await page
    .getByTestId('overview-card-performance-period')
    .getByRole('radio', { name: 'Quarterly', exact: true })
    .click();
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(0);
});

test('JPM: Financial health draws its free cash flow beside the position line', async ({
  page,
}) => {
  await installMocks(page);
  await openOverview(page, 'JPM');
  const health = page.getByTestId('overview-section-health');
  // JPM tags no capex, so its free cash flow is its operating cash flow (SEC content revision 5).
  await findChart(
    page,
    'Debt level and coverage, annual. 2024: Debt —, Free cash flow −42.01 B USD, Cash & equivalents 469.32 B USD; 2025: Debt —, Free cash flow −147.78 B USD, Cash & equivalents 343.34 B USD',
  );
  await expect(health).toContainText("This company's balance sheet has no current/non-current split.");
  await expect(health.getByRole('img', { name: /^Financial position analysis/ })).toHaveCount(0);
});

test('a split window keeps the Valuation ratios title over its line, without the toggle', async ({
  page,
}) => {
  // MNST's filings predate its split; its answer is served for AAOI (the route world's stock).
  await installMocks(page, { financials: () => ({ status: 200, json: mnstReady }) });
  await openOverview(page);
  const card = page.getByTestId('overview-card-valuation-ratios');
  await expect(card.getByRole('heading', { name: 'Valuation ratios', exact: true })).toBeVisible();
  await expect(card).toContainText(
    "SEC filings through Q2 '26 predate a 2-for-1 split. Ratios return with the next filing.",
  );
  await expect(card.getByRole('radio')).toHaveCount(0);
  await expect(card.getByRole('img')).toHaveCount(0);
});

test('AAPL: Dividend history is a 161 card chart with no toggle', async ({ page }) => {
  await installMocks(page);
  await openOverview(page, 'AAPL');
  const chart = await findChart(page, AAPL_DIVIDEND_HISTORY);
  expect(await chart.boundingBox()).toMatchObject({ width: CONTENT_WIDTH, height: 161 });
  const card = page.getByTestId('overview-card-dividend-history');
  await expect(card.getByRole('heading', { name: 'Dividend history', exact: true })).toBeVisible();
  await expect(card.getByRole('radio')).toHaveCount(0);
  for (const chip of ['Dividends per share (FY)', 'Dividend yield (FY) %']) {
    await expect(card.getByText(chip, { exact: true })).toBeVisible();
  }
});

test('Key facts loading keeps its head over the spinner while the later sections draw', async ({
  page,
}) => {
  // TradingView still being fetched: Key facts, Valuation, Earnings and Dividends load; the SEC
  // sections draw. The poller keeps asking, so the sections stay loading.
  const pending = {
    ...AAOI,
    sections: { ...AAOI.sections, tradingview: 'pending' },
    tradingview: null,
  };
  await installMocks(page, { financials: () => ({ status: 200, json: pending }) });
  await openOverview(page);
  const keyFacts = page.getByTestId('financials-key-facts');
  await expect(keyFacts.getByRole('heading', { name: 'Key facts', exact: true })).toBeVisible();
  await expect(keyFacts.getByRole('progressbar', { name: 'Loading Key facts' })).toBeVisible();
  await expect(
    page.getByTestId('overview-section-valuation').getByRole('progressbar', { name: 'Loading Valuation' }),
  ).toBeVisible();
  await expect(page.getByTestId('overview-section-growth')).toBeVisible();
  await findChart(page, AAOI_NAMES.performance);
  await findChart(page, AAOI_NAMES.debtCoverage);
});

import { expect, test, type Locator, type Page } from '@playwright/test';

import type { OverviewModel } from '../../procharts/features/financials/types.ts';
import type { FinancialsReady } from '../../procharts/types/financials.ts';
import aaoiReady from '../../procharts/tests/fixtures/financials/aaoi-ready.json';
import brkReady from '../../procharts/tests/fixtures/financials/brk-b-ready.json';
import {
  buildOverviewModel,
  CARD_FRAME,
  describeDotPlotFigures,
  describeOwnership,
  describeWaterfallFigures,
  labelChartWithFigures,
  toDotPoint,
  toRevenueConversionSteps,
} from '../features/financials/lib/financials-view-models.ts';
import { installMocks, openSymbol } from './financials-route';

// The Overview's donut, waterfall and dot-plot cards (design/gallery/components/
// native-financials.html `?view=financials`, `financials-aapl`). The names are the gallery's
// aria-labels word for word (U+202F before a magnitude); the donut, split and card boxes, the rule
// rows and the gaps are hard targets. The waterfall's height follows its wrapped labels, which the
// system font decides, so it is asserted as 161 plus 16 a line over the lines drawn (D1). The page
// clock is the website specs' (`FINANCIALS_FIXTURE_NOW`), so "Next: Nov 5, 2026" and the reported
// quarters hold.

const FIXTURE_NOW = '2026-10-10T12:00:00Z';
const CONTENT_WIDTH = 370;
const INSET = 16;
const BAND_FILL = '#f8f8f8';
const AAOI = aaoiReady as unknown as FinancialsReady;
const BRK = brkReady as unknown as FinancialsReady;

const AAOI_NAMES = {
  ownership: 'Ownership: Free Float shares 80.53 M (94.85%), Closely held shares 4.38 M (5.15%)',
  capitalStructure:
    'Capital structure. Market cap 8.99 B USD, Debt 300.14 M USD, Cash & equivalents 508.76 M USD, Enterprise value 8.78 B USD',
  summary:
    'Summary. Market Cap 8.99 B USD, Revenue (TTM) 595.97 M USD, Net income (TTM) −57.02 M USD',
  revenueConversion:
    'Revenue to profit conversion, 2025. Revenue 455.71 M USD, COGS −318.80 M USD, Gross profit 136.91 M USD, Expenses & adjustments −175.14 M USD, Net income −38.23 M USD',
  bySource:
    'Revenue by source, 2025: Cable Television 53.79%, Data Center 42.93%, Telecom 3.01%, Fiber-to-the-Home and Other 0.27%',
  byCountry: 'Revenue by country, 2025: China 57.52%, Taiwan 38.22%, United States 4.25%',
  revenue:
    "Revenue, quarterly, actual against estimate. Q3 '25: Date Nov 6, 2025, Actual 118.63 M USD, Estimate 119.77 M USD, Surprise −1.14 M USD (−0.95%); Q4 '25: Date Feb 26, 2026, Actual 134.27 M USD, Estimate 132.28 M USD, Surprise 1.99 M USD (1.50%); Q1 '26: Date May 7, 2026, Actual 151.14 M USD, Estimate 156.98 M USD, Surprise −5.83 M USD (−3.72%); Q2 '26: Date Aug 6, 2026, Actual 191.92 M USD, Estimate 190.48 M USD, Surprise 1.44 M USD (0.76%); Q3 '26: Date Nov 5, 2026, Estimate 268.11 M USD",
  earnings:
    "Earnings, quarterly, actual against estimate. Q3 '25: Date Nov 6, 2025, Actual −0.09 USD, Estimate −0.09 USD, Surprise 0.00 USD (2.16%); Q4 '25: Date Feb 26, 2026, Actual −0.01 USD, Estimate −0.11 USD, Surprise 0.10 USD (90.83%); Q1 '26: Date May 7, 2026, Actual −0.07 USD, Estimate −0.05 USD, Surprise −0.02 USD (−42.85%); Q2 '26: Date Aug 6, 2026, Actual 0.06 USD, Estimate 0.02 USD, Surprise 0.04 USD (296.48%); Q3 '26: Date Nov 5, 2026, Estimate 0.14 USD",
};

const AAPL_NAMES = {
  dividendSummary: 'Payout ratio (TTM) 12.04%',
  bySource:
    'Revenue by source, 2025: iPhone 50.36%, Services 26.23%, Wearables, Home and Accessories 8.58%, Mac 8.1%, iPad 6.73%',
  byCountry:
    'Revenue by country, 2025: United States 36.47%, Europe 26.68%, Greater China 15.47%, Rest of Asia Pacific 8.1%, Japan 6.9%, Americas 6.38%',
};

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The Overview model the page draws, at the pinned clock. */
const readModel = (response: FinancialsReady, symbol: string): OverviewModel =>
  buildOverviewModel({
    response,
    isPolling: false,
    isDepositaryReceipt: false,
    displaySymbol: symbol,
    nowMs: Date.parse(FIXTURE_NOW),
  });

const openOverview = async (page: Page, symbol = 'AAOI'): Promise<void> => {
  await installMocks(page);
  await page.clock.setFixedTime(new Date(FIXTURE_NOW));
  await openSymbol(page, symbol);
  await page.getByTestId('symbol-tab-financials').click();
  await expect(page.getByTestId('financials-pill-overview')).toHaveAttribute(
    'aria-selected',
    'true',
  );
};

const readBox = async (locator: Locator): Promise<Box> => {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('no box: the element is not drawn');
  return box;
};

/**
 * The boxes of several elements read in one frame, in page px. A waterfall above them grows once
 * its labels are measured (161 to 161 + 16 a wrapped line), so boxes read one by one can straddle
 * that move.
 */
const readBoxes = <Name extends string>(
  page: Page,
  selectors: Record<Name, string>,
): Promise<Record<Name, Box>> =>
  page.evaluate((entries) => {
    const boxes: Record<string, Box> = {};
    for (const [name, selector] of entries) {
      const element = document.querySelector(selector);
      if (element === null) throw new Error(`nothing matches ${selector}`);
      const { left, top, width, height } = element.getBoundingClientRect();
      boxes[name] = { x: left, y: top, width, height };
    }
    return boxes;
  }, Object.entries<string>(selectors));

/** A card's element by testID, or its chart's role image. */
const byTestID = (testID: string, inner = ''): string => `[data-testid="${testID}"]${inner}`;
const IMAGE = ' [role="img"]';

/** An axis chart by its name, once laid out: its five rules drawn (the axis column measured). */
const findAxisChart = async (scope: Page | Locator, name: string): Promise<Locator> => {
  const chart = scope.getByRole('img', { name, exact: true });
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

/** The x labels under a waterfall's plot, each column's lines grouped by their centre. */
const readLabelColumns = (chart: Locator): Promise<{ centre: number; lines: string[] }[]> =>
  chart.evaluate((root, labelRow) => {
    const rootBox = root.getBoundingClientRect();
    const columns = new Map<number, string[]>();
    for (const text of root.querySelectorAll('div[dir="auto"]')) {
      const box = text.getBoundingClientRect();
      if (box.top + box.height / 2 - rootBox.top < labelRow - 1) continue;
      const centre = Math.round(box.left + box.width / 2 - rootBox.left);
      columns.set(centre, [...(columns.get(centre) ?? []), text.textContent ?? '']);
    }
    return [...columns.entries()].map(([centre, lines]) => ({ centre, lines }));
  }, CARD_FRAME.xLabelRow ?? 0);

test('Key facts: Ownership 24 under About and Capital structure 32 under it, named as the gallery', async ({
  page,
}) => {
  await openOverview(page);
  const ownership = page.getByTestId('overview-card-ownership');
  const donut = ownership.getByRole('img', { name: AAOI_NAMES.ownership, exact: true });
  await expect(donut).toBeVisible();
  const model = readModel(AAOI, 'AAOI');
  if (model.ownership.status !== 'ready') throw new Error('AAOI has no ownership');
  expect(describeOwnership(model.ownership.model)).toBe(AAOI_NAMES.ownership);

  // The 160 donut centred under the 24px head, 8 under it; the rows 12 under the donut.
  const boxes = await readBoxes(page, {
    about: byTestID('financials-about'),
    card: byTestID('overview-card-ownership'),
    donut: byTestID('overview-card-ownership', IMAGE),
    rows: byTestID('overview-card-ownership-rows'),
    capital: byTestID('overview-card-capital-structure'),
    split: byTestID('overview-card-capital-structure', IMAGE),
  });
  const { card } = boxes;
  expect(boxes.donut).toEqual({
    x: INSET + (CONTENT_WIDTH - 160) / 2,
    y: card.y + 32,
    width: 160,
    height: 160,
  });
  await expect(donut.getByText('84.91 M', { exact: true })).toBeVisible();
  expect(boxes.rows.y).toBe(card.y + 32 + 160 + 12);
  for (const text of ['Free Float shares', '80.53 M (94.85%)', 'Closely held shares']) {
    await expect(ownership.getByText(text, { exact: true })).toBeVisible();
  }
  // Two arcs: free float from 12 o'clock, closely held after it.
  await expect(donut.locator('svg path')).toHaveCount(2);

  expect(card.y - (boxes.about.y + boxes.about.height)).toBe(24);

  // Capital structure: the 175 × 131 split beside its rows, 32 under Ownership.
  const capital = page.getByTestId('overview-card-capital-structure');
  const split = capital.getByRole('img', { name: AAOI_NAMES.capitalStructure, exact: true });
  expect(boxes.capital.y - (card.y + card.height)).toBe(32);
  expect(boxes.split).toEqual({ x: INSET, y: boxes.capital.y + 32, width: 175, height: 131 });
  await expect(split.locator('svg rect[height="1"]')).toHaveCount(5);
  await expect(split.locator('svg line[stroke-dasharray]')).toHaveCount(2);
  for (const text of ['Market cap', '8.99 B', 'Debt', 'Cash & equivalents', 'Enterprise value']) {
    await expect(capital.getByText(text, { exact: true })).toBeVisible();
  }
  // No help glyph after "Capital structure".
  const heading = capital.getByRole('heading', { name: 'Capital structure', exact: true });
  await expect(heading).toBeVisible();
  await expect(heading.locator('svg')).toHaveCount(0);
});

test('Summary: two rings on the track, the chips 8 under the donut and the rows 12 under the chips', async ({
  page,
}) => {
  await openOverview(page);
  const summary = page.getByTestId('overview-card-valuation-summary');
  const donut = summary.getByRole('img', { name: AAOI_NAMES.summary, exact: true });
  await expect(donut).toBeVisible();
  const boxes = await readBoxes(page, {
    card: byTestID('overview-card-valuation-summary'),
    donut: byTestID('overview-card-valuation-summary', IMAGE),
    chips: byTestID('overview-card-valuation-summary-chips'),
    rows: byTestID('overview-card-valuation-summary-rows'),
  });
  expect(boxes.donut).toMatchObject({ width: 160, height: 160, y: boxes.card.y + 32 });
  await expect(donut.getByText('8.99 B', { exact: true })).toBeVisible();
  // The track and the two percent-of-market-cap arcs (net income −0.63% draws 1%).
  await expect(donut.locator('svg circle')).toHaveCount(1);
  await expect(donut.locator('svg path')).toHaveCount(2);

  expect(boxes.chips.y).toBe(boxes.donut.y + 160 + 8);
  expect(boxes.rows.y).toBe(boxes.chips.y + boxes.chips.height + 12);
  for (const text of [
    'Market Cap',
    'Net income',
    'Revenue',
    'Price to sales ratio (P/S)',
    '14.49x',
  ]) {
    await expect(summary.getByText(text, { exact: true })).toBeVisible();
  }
});

test('Revenue to profit conversion: five folded columns, the hatched net income, a line per wrap', async ({
  page,
}) => {
  await openOverview(page);
  const card = page.getByTestId('overview-card-revenue-conversion');
  const chart = await findAxisChart(card, AAOI_NAMES.revenueConversion);
  await expect(
    card.getByTestId('overview-card-revenue-conversion-period').getByRole('radio', {
      name: 'Annual',
      exact: true,
    }),
  ).toHaveAttribute('aria-checked', 'true');

  // Five bars, four connectors, Net income (−38.23 M) crossed by the hatch inside its clip.
  await expect(chart.locator('svg path:not(clipPath path)')).toHaveCount(5);
  await expect(chart.locator('svg line[stroke-dasharray]')).toHaveCount(4);
  await expect(chart.locator('svg clipPath')).toHaveCount(1);
  await expect(chart.locator('svg g[clip-path] line')).not.toHaveCount(0);

  const columns = await readLabelColumns(chart);
  expect(columns).toHaveLength(5);
  const lineCount = Math.max(...columns.map((column) => column.lines.length));
  expect((await readBox(chart)).height).toBe(
    CARD_FRAME.height + (lineCount - 1) * CARD_FRAME.xLabelLeading,
  );
  expect((await readBox(chart)).width).toBe(CONTENT_WIDTH);

  // Quarterly names the latest quarter's folded steps.
  const model = readModel(AAOI, 'AAOI');
  const quarterly =
    model.revenueConversion.status === 'ready' ? model.revenueConversion.model.quarterly : null;
  if (quarterly === null) throw new Error('AAOI has no quarterly conversion');
  const quarterlyName = labelChartWithFigures(
    `Revenue to profit conversion, ${quarterly.periodLabel}`,
    describeWaterfallFigures(toRevenueConversionSteps(quarterly, true), 'card', quarterly.currency),
  );
  await card.getByRole('radio', { name: 'Quarterly', exact: true }).click();
  await findAxisChart(card, quarterlyName);
});

// The wrap measures each glyph once (`useGlyphMeasure`), spaces included: every wrapped line fits
// its column, as `wrapAxisLabel` promises.
test(
  'Revenue to profit conversion: every wrapped label line fits its column',
  async ({ page }) => {
    await openOverview(page);
    const chart = await findAxisChart(page, AAOI_NAMES.revenueConversion);
    const pitch = (await readPlot(chart)).width / 5;
    const widths = await chart.evaluate((root, labelRow) => {
      const rootTop = root.getBoundingClientRect().top;
      return [...root.querySelectorAll('div[dir="auto"]')].flatMap((text) => {
        const box = text.getBoundingClientRect();
        if (box.top + box.height / 2 - rootTop < labelRow - 1) return [];
        const range = document.createRange();
        range.selectNodeContents(text);
        return [range.getBoundingClientRect().width];
      });
    }, CARD_FRAME.xLabelRow ?? 0);
    for (const width of widths) expect(width).toBeLessThanOrEqual(pitch);
  },
);

test('Segment revenue: two 160 donuts 26 under their heads, the chips 8 under each', async ({
  page,
}) => {
  await openOverview(page);
  for (const [testID, name, chips] of [
    [
      'overview-card-segments-source',
      AAOI_NAMES.bySource,
      ['Cable Television', 'Data Center', 'Telecom', 'Fiber-to-the-Home and Other'],
    ],
    ['overview-card-segments-country', AAOI_NAMES.byCountry, ['China', 'Taiwan', 'United States']],
  ] as const) {
    const card = page.getByTestId(testID);
    const donut = card.getByRole('img', { name, exact: true });
    await expect(donut).toBeVisible();
    const boxes = await readBoxes(page, {
      card: byTestID(testID),
      donut: byTestID(testID, IMAGE),
      chips: byTestID(`${testID}-chips`),
    });
    // The 24px head, then 26 to the donut (TradingView's), no track and no centre text.
    expect(boxes.donut).toMatchObject({ y: boxes.card.y + 24 + 26, width: 160, height: 160 });
    await expect(donut.locator('svg circle')).toHaveCount(0);
    await expect(donut.locator('svg path')).toHaveCount(chips.length);
    await expect(card.getByText('Period: 2025', { exact: true })).toBeVisible();
    expect(boxes.chips.y).toBe(boxes.donut.y + 160 + 8);
    for (const chip of chips) await expect(card.getByText(chip, { exact: true })).toBeVisible();
  }
  const { source, country } = await readBoxes(page, {
    source: byTestID('overview-card-segments-source'),
    country: byTestID('overview-card-segments-country'),
  });
  expect(country.y - (source.y + source.height)).toBe(32);
});

test('Earnings: two dot plots open on Quarterly, the Earnings card under its next report date', async ({
  page,
}) => {
  await openOverview(page);
  for (const [testID, name] of [
    ['overview-card-earnings-revenue', AAOI_NAMES.revenue],
    ['overview-card-earnings-eps', AAOI_NAMES.earnings],
  ] as const) {
    const card = page.getByTestId(testID);
    const chart = await findAxisChart(card, name);
    expect(await readBox(chart)).toMatchObject({ width: CONTENT_WIDTH, height: CARD_FRAME.height });
    await expect(card.getByRole('radio', { name: 'Quarterly', exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    // Five estimate rings, four reported actuals over them.
    await expect(chart.locator('svg circle[fill="none"]')).toHaveCount(5);
    await expect(chart.locator('svg circle:not([fill="none"])')).toHaveCount(4);
    for (const chip of ['Actual', 'Estimate']) {
      await expect(card.getByText(chip, { exact: true })).toBeVisible();
    }
  }
  const eps = page.getByTestId('overview-card-earnings-eps');
  await expect(eps.getByText('Next: Nov 5, 2026', { exact: true })).toBeVisible();
  const cards = await readBoxes(page, {
    revenue: byTestID('overview-card-earnings-revenue'),
    eps: byTestID('overview-card-earnings-eps'),
  });
  expect(cards.eps.y - (cards.revenue.y + cards.revenue.height)).toBe(32);

  // Annual names the reported years.
  const model = readModel(AAOI, 'AAOI');
  const annual = model.earningsEps.status === 'ready' ? model.earningsEps.model.annual : null;
  if (annual === null) throw new Error('AAOI has no annual earnings');
  const points = annual.points.map(toDotPoint);
  await eps.getByRole('radio', { name: 'Annual', exact: true }).click();
  await findAxisChart(
    eps,
    labelChartWithFigures(
      'Earnings, annual, actual against estimate',
      describeDotPlotFigures(points, annual.currency),
    ),
  );
});

test('No dividends: the quiet card with the drawing, the title and the message', async ({
  page,
}) => {
  await openOverview(page);
  const quiet = page.getByTestId('overview-dividends-quiet');
  const title = quiet.getByRole('heading', { name: 'No dividends', exact: true });
  const message = quiet.getByText(
    'AAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.',
    {
      exact: true,
    },
  );
  await expect(title).toBeVisible();
  await expect(message).toBeVisible();
  // The title and the message span the card inside its 12 padding: iOS draws a message left at its
  // one-line width on one clipped line.
  expect((await readBox(title)).width).toBe(CONTENT_WIDTH - 24);
  expect((await readBox(message)).width).toBe(CONTENT_WIDTH - 24);
  const { box, drawing } = await readBoxes(page, {
    box: byTestID('overview-dividends-quiet'),
    drawing: byTestID('overview-dividends-quiet', ' svg'),
  });
  expect(box).toMatchObject({ x: INSET, width: CONTENT_WIDTH });
  expect(drawing).toMatchObject({ x: INSET + 12, y: box.y + 12, width: 44, height: 44 });
  const style = await quiet.evaluate((element) => {
    const computed = getComputedStyle(element);
    return { background: computed.backgroundColor, radius: computed.borderTopLeftRadius };
  });
  expect(style).toEqual({ background: 'rgb(249, 249, 249)', radius: '12px' });
});

test('AAPL: the payer Dividend summary on a 120 donut and both Segment revenue donuts', async ({
  page,
}) => {
  await openOverview(page, 'AAPL');
  const summary = page.getByTestId('overview-card-dividend-summary');
  const donut = summary.getByRole('img', { name: AAPL_NAMES.dividendSummary, exact: true });
  await expect(donut).toBeVisible();
  const boxes = await readBoxes(page, {
    card: byTestID('overview-card-dividend-summary'),
    donut: byTestID('overview-card-dividend-summary', IMAGE),
    chips: byTestID('overview-card-dividend-summary-chips'),
    rows: byTestID('overview-card-dividend-summary-rows'),
  });
  expect(boxes.donut).toMatchObject({
    x: INSET + (CONTENT_WIDTH - 120) / 2,
    y: boxes.card.y + 32,
    width: 120,
    height: 120,
  });
  await expect(donut.getByText('12.04%', { exact: true })).toBeVisible();
  expect(boxes.chips.y).toBe(boxes.donut.y + 120 + 8);
  expect(boxes.rows.y).toBe(boxes.chips.y + boxes.chips.height + 12);
  for (const text of [
    'Earnings retained',
    'Payout ratio (TTM)',
    'Dividend yield TTM',
    '0.31%',
    'Last payment',
    '0.27',
    'Last ex-dividend date',
    'Aug 10, 2026',
    'Last payment date',
    'Aug 13, 2026',
  ]) {
    await expect(summary.getByText(text, { exact: true })).toBeVisible();
  }
  for (const name of [AAPL_NAMES.bySource, AAPL_NAMES.byCountry]) {
    expect(await readBox(page.getByRole('img', { name, exact: true }))).toMatchObject({
      width: 160,
      height: 160,
    });
  }
  await expect(page.getByTestId('overview-dividends-quiet')).toHaveCount(0);
});

test('BRK.B: Ownership shows every value as — and Revenue to profit conversion its line', async ({
  page,
}) => {
  await openOverview(page, 'BRK.B');
  const model = readModel(BRK, 'BRK.B');
  if (model.ownership.status !== 'ready') throw new Error('BRK.B has no ownership card');
  const ownership = page.getByTestId('overview-card-ownership');
  const donut = ownership.getByRole('img', {
    name: describeOwnership(model.ownership.model),
    exact: true,
  });
  // Only the track: no share to draw.
  await expect(donut.locator('svg circle')).toHaveCount(1);
  await expect(donut.locator('svg path')).toHaveCount(0);
  await expect(donut.getByText('—', { exact: true })).toBeVisible();
  await expect(
    ownership.getByTestId('overview-card-ownership-rows').getByText('—', { exact: true }),
  ).toHaveCount(2);

  const conversion = page.getByTestId('overview-card-revenue-conversion');
  await expect(
    conversion.getByText(
      "Cost of goods sold and operating income aren't reported for this company.",
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  await expect(conversion.getByRole('radio')).toHaveCount(0);
  await expect(conversion.getByRole('img')).toHaveCount(0);
});

test('a tap selects a donut arc or the track, a waterfall column or a dot-plot period; one at a time', async ({
  page,
}) => {
  await openOverview(page);
  const ownership = page.getByTestId('overview-card-ownership');
  const donut = ownership.getByRole('img', { name: AAOI_NAMES.ownership, exact: true });
  const donutLayer = donut.getByTestId('chart-press-layer');

  // On the free float arc at 12 o'clock: its row, figure and share, clamped inside the card.
  await donutLayer.tap({ position: { x: 80, y: 12 } });
  const tooltip = ownership.getByTestId('chart-tooltip');
  await expect(tooltip).toBeVisible();
  for (const text of ['Free Float shares', '80.53 M', '(94.85%)']) {
    await expect(tooltip.getByText(text, { exact: true })).toBeVisible();
  }
  const tip = await readBox(tooltip);
  expect(tip.x).toBeGreaterThanOrEqual(INSET);
  expect(tip.x + tip.width).toBeLessThanOrEqual(INSET + CONTENT_WIDTH);
  // A second tap on it drops it; the hole selects nothing.
  await donutLayer.tap({ position: { x: 80, y: 12 } });
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(0);
  await donutLayer.tap({ position: { x: 80, y: 80 } });
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(0);

  // A tap that hits nothing on another chart drops the selection too: the Summary's hole.
  await donutLayer.tap({ position: { x: 80, y: 12 } });
  await expect(ownership.getByTestId('chart-tooltip')).toBeVisible();
  await page
    .getByTestId('overview-card-valuation-summary')
    .getByRole('img', { name: AAOI_NAMES.summary, exact: true })
    .getByTestId('chart-press-layer')
    .tap({ position: { x: 80, y: 80 } });
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(0);

  // The Summary's track under no arc: Market Cap.
  const summary = page.getByTestId('overview-card-valuation-summary');
  await summary
    .getByRole('img', { name: AAOI_NAMES.summary, exact: true })
    .getByTestId('chart-press-layer')
    .tap({ position: { x: 80, y: 152 } });
  const trackTip = summary.getByTestId('chart-tooltip');
  for (const text of ['Market Cap', '8.99 B', 'USD']) {
    await expect(trackTip.getByText(text, { exact: true })).toBeVisible();
  }

  // Capital structure's first column: Market cap and the Debt stacked on it. The Summary drops.
  const split = page.getByRole('img', { name: AAOI_NAMES.capitalStructure, exact: true });
  await split.getByTestId('chart-press-layer').tap({ position: { x: 20, y: 60 } });
  const splitTip = split.getByTestId('chart-tooltip');
  for (const text of ['Market cap', 'Debt', '300.14 M']) {
    await expect(splitTip.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(split.locator(`svg rect[fill="${BAND_FILL}"]`)).toHaveCount(1);
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(1);

  // The conversion's Net income column.
  const conversion = await findAxisChart(page, AAOI_NAMES.revenueConversion);
  const plot = await readPlot(conversion);
  await conversion
    .getByTestId('chart-press-layer')
    .tap({ position: { x: 4.5 * (plot.width / 5), y: 80 } });
  await expect(
    conversion.getByTestId('chart-tooltip').getByText('Net income', { exact: true }),
  ).toBeVisible();
  await expect(
    conversion.getByTestId('chart-tooltip').getByText('−38.23 M', { exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(1);

  // A reported quarter lists all four lines; the next one its date and estimate.
  const earnings = await findAxisChart(page, AAOI_NAMES.earnings);
  const pitch = (await readPlot(earnings)).width / 5;
  const layer = earnings.getByTestId('chart-press-layer');
  await layer.tap({ position: { x: 0.5 * pitch, y: 80 } });
  const list = earnings.getByTestId('chart-tooltip');
  for (const line of [
    'Date Nov 6, 2025',
    'Actual −0.09 USD',
    'Estimate −0.09 USD',
    'Surprise 0.00 USD (2.16%)',
  ]) {
    await expect(list.getByText(line, { exact: true })).toBeVisible();
  }
  await layer.tap({ position: { x: 4.5 * pitch, y: 80 } });
  await expect(list.getByText('Date Nov 5, 2026', { exact: true })).toBeVisible();
  await expect(list.getByText('Estimate 0.14 USD', { exact: true })).toBeVisible();
  await expect(list.getByText(/^Actual/)).toHaveCount(0);
  await expect(page.getByTestId('chart-tooltip')).toHaveCount(1);
});

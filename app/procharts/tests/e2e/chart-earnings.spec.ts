import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  createFinancialsSequence,
  installFinancialsMocks,
  readFinancialsFixture,
} from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * TradingView's earnings markers on a stock's price pane and their card (design/DESIGN.md § Chart
 * earnings markers). `/api/financials` answers AAPL's committed fixture: TradingView's quarterly
 * EPS and revenue and the quote document's eight report dates. `/api/stocks` serves weekday daily
 * bars to Oct 30 2026, so the reports of Apr 30 and Jul 30 sit on bars and the next one (Nov 2) in
 * the empty area past the last bar. The markers do not read the clock, so it is not pinned: the
 * Financials suite's fixed `Date` stalls the stock candle load.
 */

interface PaintedMarker {
  key: string;
  tone: 'beat' | 'miss' | 'neutral' | 'upcoming';
  x: number;
  y: number;
}

const priceCanvas = (page: Page) =>
  page.locator('[data-pane-row="price"] canvas.chart-canvas').first();

const readMarkers = async (page: Page): Promise<PaintedMarker[]> =>
  JSON.parse((await priceCanvas(page).getAttribute('data-earnings-markers')) ?? '[]');

const findMarker = async (page: Page, key: string) => {
  const marker = (await readMarkers(page)).find((entry) => entry.key.startsWith(key));
  expect(marker, `marker ${key}`).toBeTruthy();
  return marker as PaintedMarker;
};

/** Weekday daily bars at the 9:30 New York open (13:30 UTC), Jan 2 to Oct 30 2026. */
const createWeekdayBars = () => {
  const bars: number[][] = [];
  for (let time = Date.UTC(2026, 0, 2, 13, 30); time < Date.UTC(2026, 9, 31); time += 86_400_000) {
    const weekday = new Date(time).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const open = 240 + bars.length * 0.4;
    bars.push([time, open, open + 3, open - 3, open + 1, 40_000_000]);
  }
  return bars;
};

/** Serves the weekday bars; installed after `installFinancialsMocks`, so it wins over its candles. */
const installWeekdayBars = (page: Page) =>
  page.route(
    (url) => url.pathname === '/api/stocks',
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'x-candle-confirmed': 'true' },
        body: JSON.stringify(createWeekdayBars()),
      }),
  );

const installEarningsChart = async (page: Page) => {
  const log = await installFinancialsMocks(page);
  await installWeekdayBars(page);
  return log;
};

const clickMarker = async (page: Page, marker: PaintedMarker) =>
  priceCanvas(page).click({ position: { x: marker.x, y: marker.y } });

const CHART_BULL = 'rgb(8, 153, 129)';

/** A pixel inside a house marker's body, clear of its ring and its "E". */
const readMarkerBody = (page: Page, marker: PaintedMarker) =>
  priceCanvas(page).evaluate(
    (node: HTMLCanvasElement, [x, y]) => {
      const ratio = node.width / node.getBoundingClientRect().width;
      const [red, green, blue] = node
        .getContext('2d')!
        .getImageData(Math.round(x * ratio), Math.round(y * ratio), 1, 1).data;
      return `rgb(${red}, ${green}, ${blue})`;
    },
    [marker.x - 7, marker.y + 4],
  );

const expectRow = async (scope: Locator, label: string, value: string) =>
  expect(scope.locator('.earnings-card-row').filter({ hasText: label }).locator('dd')).toHaveText(
    value,
  );

test('signed in, a stock shows its reports and its next report, each opening its card', async ({
  page,
}) => {
  await signInAsTestUser(page);
  const log = await installEarningsChart(page);
  await page.goto('/?symbol=STOCK:AAPL');

  await expect.poll(async () => (await readMarkers(page)).length).toBeGreaterThanOrEqual(2);
  // The markers' request names its reader; the Financials view has asked nothing.
  expect(log.chartEarningsRequests).toHaveLength(1);
  expect(log.chartEarningsRequests[0]).toMatchObject({ symbol: 'STOCK:AAPL' });
  expect(log.chartEarningsRequests[0]?.authorization).toMatch(/^Bearer /);
  expect(log.financialsRequests).toEqual([]);

  const july = await findMarker(page, 'reported:2026-Q3');
  const next = await findMarker(page, 'next:2026-Q4');
  expect(july.tone).toBe('beat');
  expect(next.tone).toBe('upcoming');
  // Markers sit on the plot's bottom edge, the next report right of the last bar.
  expect(next.y).toBe(july.y);
  expect(next.x).toBeGreaterThan(july.x);

  // Over a marker the cursor is the arrow.
  await page.mouse.move(0, 0);
  const box = await priceCanvas(page).boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + july.x, box!.y + july.y);
  await expect.poll(() => priceCanvas(page).evaluate((node) => node.style.cursor)).toBe('default');

  await clickMarker(page, july);
  const card = page.getByRole('dialog', { name: 'Earnings & Revenue' });
  await expect(card).toBeVisible();
  await expectRow(card.locator('.earnings-card-facts'), 'Date', "Thu 30 Jul '26");
  await expect(card.getByRole('img', { name: 'After market close' })).toBeVisible();
  await expectRow(card.locator('.earnings-card-facts'), 'Period Ending', "Jun '26");
  const earnings = card.getByRole('region', { name: 'Earnings' });
  await expectRow(earnings, 'Reported', '2.02');
  await expectRow(earnings, 'Estimate', '1.892');
  await expectRow(earnings, 'Surprise', '0.128 (6.77%)');
  const revenue = card.getByRole('region', { name: 'Revenue' });
  await expectRow(revenue, 'Reported', '109.42\u202fB');
  await expectRow(revenue, 'Surprise', '378.1\u202fM (0.35%)');
  // The card sits above its marker, centred on it, 11px clear of it.
  const cardBox = await card.boundingBox();
  expect(cardBox).toBeTruthy();
  expect(Math.abs(cardBox!.x + cardBox!.width / 2 - (box!.x + july.x))).toBeLessThan(1);
  expect(box!.y + july.y - 12 - (cardBox!.y + cardBox!.height)).toBeCloseTo(11, 0);
  // The selected marker fills with its colour; closed, its body is the plot's colour again.
  await expect.poll(() => readMarkerBody(page, july)).toBe(CHART_BULL);

  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect.poll(() => readMarkerBody(page, july)).not.toBe(CHART_BULL);

  await clickMarker(page, await findMarker(page, 'next:2026-Q4'));
  await expect(card).toBeVisible();
  await expectRow(card.locator('.earnings-card-facts'), 'Date', "Mon 02 Nov '26");
  await expectRow(card.locator('.earnings-card-facts'), 'Period Ending', "Sep '26");
  await expectRow(card.getByRole('region', { name: 'Earnings' }), 'Estimate', '1.986');
  await expect(card.locator('.earnings-card-row').filter({ hasText: 'Reported' })).toHaveCount(0);

  // A click elsewhere on the chart closes it.
  await priceCanvas(page).click({ position: { x: 300, y: 120 } });
  await expect(card).toBeHidden();
});

test('See all opens the Financials view on its Earnings tab', async ({ page }) => {
  await signInAsTestUser(page);
  const log = await installEarningsChart(page);
  await page.goto('/?symbol=STOCK:AAPL');
  await expect.poll(async () => (await readMarkers(page)).length).toBeGreaterThanOrEqual(2);

  await clickMarker(page, await findMarker(page, 'reported:2026-Q3'));
  await page
    .getByRole('dialog', { name: 'Earnings & Revenue' })
    .getByRole('button', { name: 'See all AAPL earnings' })
    .click();
  const view = page.locator('section.fin-view');
  await expect(view).toBeVisible();
  await expect(
    view
      .getByRole('navigation', { name: 'Financials sections' })
      .getByRole('tab', { name: 'Earnings' }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('dialog', { name: 'Earnings & Revenue' })).toHaveCount(0);
  // The view asks for itself, apart from the markers.
  await expect.poll(() => log.financialsRequests.map((request) => request.symbol)).toEqual([
    'STOCK:AAPL',
  ]);
});

test('a refused token is asked once more with a refreshed session', async ({ page }) => {
  await signInAsTestUser(page);
  const log = await installFinancialsMocks(page, {
    chartEarnings: createFinancialsSequence([
      { body: { error: 'unauthorized' }, status: 401 },
      { body: readFinancialsFixture('aapl') },
    ]),
  });
  await installWeekdayBars(page);
  await page.goto('/?symbol=STOCK:AAPL');

  await expect.poll(async () => (await readMarkers(page)).length).toBeGreaterThanOrEqual(2);
  expect(log.chartEarningsRequests).toHaveLength(2);
});

test('Settings, Events, Earnings turns the markers off and on', async ({ page }) => {
  await signInAsTestUser(page);
  await installEarningsChart(page);
  await page.goto('/?symbol=STOCK:AAPL');
  await expect.poll(async () => (await readMarkers(page)).length).toBeGreaterThanOrEqual(2);

  await page
    .locator('[aria-label="TradingView desktop header controls"]')
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.getByRole('tab', { name: 'Events', exact: true }).click();
  const earnings = dialog.getByRole('checkbox', { name: 'Earnings' });
  await expect(earnings).toBeChecked();
  await earnings.uncheck();
  await expect.poll(async () => (await readMarkers(page)).length).toBe(0);
  await earnings.check();
  await expect.poll(async () => (await readMarkers(page)).length).toBeGreaterThanOrEqual(2);
});

test('signed out, nothing is asked and nothing is drawn', async ({ page }) => {
  const log = await installEarningsChart(page);
  await page.goto('/?symbol=STOCK:AAPL');
  await expect(priceCanvas(page)).toHaveAttribute('data-earnings-markers', '[]');
  expect(log.chartEarningsRequests).toEqual([]);
  expect(log.financialsRequests).toEqual([]);
});

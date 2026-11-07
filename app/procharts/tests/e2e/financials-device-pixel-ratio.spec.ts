import { expect, test, type Locator, type Page } from '@playwright/test';

import { ceilToLayoutUnit } from '../../features/financials/lib/column-layout';
import {
  installFinancialsFixtureClock,
  installFinancialsMocks,
  openMetricsRow,
  readLabelBoxTops,
} from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The Financials bar charts at a real device pixel ratio of 2 (DESIGN.md section Financials view,
 * Bar edges). `useDevicePixelRatio` reads 2, so every bar edge and rule box snaps to a half pixel
 * and a y label column rounds up to a 128th of a CSS pixel, as Chromium lays out and paints TradingView's boxes
 * on a Retina screen. Chromium starts with `--force-device-scale-factor=2` and no emulated
 * viewport: Playwright's `deviceScaleFactor` emulation lays CSS boxes out on CSS pixels while the
 * SVG rasterizes on device pixels, so it does not behave as a real ratio of 2 (todo.md, Review of
 * G2b-chart-frame, verification fixes).
 */

const WINDOW = { width: 1916, height: 1038 };
const PIXEL_RATIO = 2;

test.use({
  launchOptions: {
    args: [
      `--force-device-scale-factor=${PIXEL_RATIO}`,
      `--window-size=${WINDOW.width},${WINDOW.height}`,
    ],
  },
});

const financialsView = (page: Page) => page.locator('section.fin-view');
const overviewChart = (page: Page, title: string) =>
  financialsView(page)
    .locator('.fin-card')
    .filter({ has: page.getByRole('heading', { level: 3, name: title, exact: true }) })
    .locator('svg')
    .filter({ has: page.locator('.fin-mark') });

interface BarBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Every bar's painted box in its SVG: a rounded bar's clip rect (BarMark), a waterfall step's
 * path box.
 */
const readBarBoxes = (chart: Locator): Promise<BarBox[]> =>
  chart.evaluate((svg) =>
    Array.from(svg.querySelectorAll<SVGGraphicsElement>('.fin-mark'), (mark) => {
      const clipId = mark.getAttribute('clip-path')?.slice(5, -1);
      const clip = clipId && svg.querySelector<SVGRectElement>(`[id="${clipId}"] rect`);
      const box = clip
        ? {
            x: clip.x.baseVal.value,
            y: clip.y.baseVal.value,
            width: clip.width.baseVal.value,
            height: clip.height.baseVal.value,
          }
        : mark.getBBox();
      return { left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height };
    }),
  );

/** Whether a coordinate sits on a device pixel: a whole number of half pixels. */
const isOnDevicePixel = (value: number) =>
  Math.abs(value * PIXEL_RATIO - Math.round(value * PIXEL_RATIO)) < 1e-3;

const listOffPixelEdges = (boxes: readonly BarBox[]) =>
  boxes.flatMap((box) => Object.values(box)).filter((edge) => !isOnDevicePixel(edge));

test.describe('signed in', () => {
  test('bars snap to half pixels and the y label column to a 128th at a ratio of 2', async ({
    browser,
    baseURL,
  }) => {
    // A context of its own: the project's Desktop Chrome device sets `deviceScaleFactor`, which
    // Playwright refuses beside a null viewport. `test.use` cannot unset it; a key given here,
    // even as `undefined`, keeps the project's value out.
    const context = await browser.newContext({
      baseURL,
      viewport: null,
      deviceScaleFactor: undefined,
    });
    const page = await context.newPage();
    await signInAsTestUser(page);
    await installFinancialsFixtureClock(page);
    await installFinancialsMocks(page);
    await page.goto('/?symbol=STOCK:AAOI');
    // The real window: no emulated viewport, the device scale factor forced to 2.
    expect(
      await page.evaluate(() => ({ ratio: window.devicePixelRatio, width: window.innerWidth })),
    ).toEqual({ ratio: PIXEL_RATIO, width: WINDOW.width });
    await expect(page.locator('.wb-details')).toBeVisible();
    await openMetricsRow(page, 'Financials');
    await expect(financialsView(page)).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    // Performance: TradingView's painted rows at a real ratio of 2 (AAOI, G2b's verification
    // fixes): 70.5 / 105, 105 / 113.5, 69 / 105, 105 / 115.5, 69.5 / 105. At a ratio of 1 the
    // same bars end on 71, 113, 69, 115 and 70.
    const performance = overviewChart(page, 'Performance');
    await performance.scrollIntoViewIfNeeded();
    await expect(performance.locator('rect.fin-mark').first()).toBeVisible();
    const performanceBars = await readBarBoxes(performance);
    expect(performanceBars.slice(0, 5).map(({ top, bottom }) => [top, bottom])).toEqual([
      [70.5, 105],
      [105, 113.5],
      [69, 105],
      [105, 115.5],
      [69.5, 105],
    ]);

    // Its rules: TradingView's 1px rule boxes, each edge on a device pixel, 39.5 and 104.5 at 2.
    expect(
      await performance.evaluate((svg) =>
        Array.from(svg.querySelectorAll('rect.fin-grid, rect.fin-baseline'), (rule) => [
          Number(rule.getAttribute('y')),
          Number(rule.getAttribute('height')),
        ]),
      ),
    ).toEqual([
      [7, 1],
      [39.5, 1],
      [72, 1],
      [104.5, 1],
      [137, 1],
    ]);

    // The y label column: its widest label rounded up to a layout unit, a 128th of a CSS pixel.
    const axis = await performance.evaluate((svg) => {
      const width = (svg as SVGSVGElement).viewBox.baseVal.width;
      const plotRight = Math.max(
        ...Array.from(
          svg.querySelectorAll('rect.fin-grid, rect.fin-baseline'),
          (rule) => Number(rule.getAttribute('x')) + Number(rule.getAttribute('width')),
        ),
      );
      const values = Array.from(svg.querySelectorAll<SVGTextElement>('text.is-value')).filter(
        (text) => Number(text.getAttribute('x')) === width,
      );
      return {
        column: width - 16 - plotRight,
        widest: Math.max(...values.map((text) => text.getComputedTextLength())),
      };
    });
    // The grid's end is written to two decimals.
    expect(Math.abs(axis.column - ceilToLayoutUnit(axis.widest, PIXEL_RATIO))).toBeLessThanOrEqual(
      0.005,
    );

    // Each label's baseline is its HTML line box's top plus the offset this window's line box puts
    // the baseline at, read at a ratio of 2 (TradingView's labels, re-measured 2026-11-07: 16px
    // boxes from 8 above each value row, the x labels' from 145).
    const valueBoxTops = await readLabelBoxTops(performance, 'text.is-value', 16);
    expect([...new Set(valueBoxTops)].sort((a, b) => a - b)).toEqual([0, 32.25, 64.5, 96.75, 129]);
    expect(await readLabelBoxTops(performance, 'text[text-anchor="middle"]', 16)).toEqual(
      Array.from({ length: 5 }, () => 145),
    );

    // Every bar of the grouped cards and the waterfalls, x and y, on a device pixel.
    for (const title of [
      'Performance',
      'Debt level and coverage',
      'Financial position analysis',
      'Revenue to profit conversion',
      'Capital structure',
    ]) {
      const chart = overviewChart(page, title);
      await chart.scrollIntoViewIfNeeded();
      const boxes = await readBarBoxes(chart);
      expect(boxes.length, title).toBeGreaterThan(0);
      expect(listOffPixelEdges(boxes), title).toEqual([]);
    }

    // The Statements chart (GroupedBarChart) reads the same ratio.
    await financialsView(page)
      .getByRole('navigation', { name: 'Financials sections' })
      .getByRole('tab')
      .filter({ hasText: 'Statements' })
      .click();
    const statements = financialsView(page).locator('.fin-paged-chart svg.fin-chart');
    await expect(statements.locator('rect.fin-mark').first()).toBeVisible();
    const statementBars = await readBarBoxes(statements);
    expect(statementBars.length).toBeGreaterThan(0);
    expect(listOffPixelEdges(statementBars)).toEqual([]);
    // Its 17px label boxes, the baselines measured at a ratio of 2 too.
    expect(await readLabelBoxTops(statements, 'text.is-value', 17)).toEqual([
      0, 32.25, 64.5, 96.75, 129,
    ]);
    await context.close();
  });
});

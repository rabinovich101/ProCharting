import { expect, test, type Page } from '@playwright/test';
import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';
import { signInAsTestUser } from './support/session';

/**
 * What-if candles freeze the newest bar, let the user redraw it and add bars after it, and
 * recalculate Bollinger Bands, SMA and EMA over the result. The properties that matter:
 *
 * - the frozen bar stays the newest bar on screen while the feed moves on behind it;
 * - Bollinger Bands, SMA and EMA on every hypothetical bar are computed from the bars on screen,
 *   checked here against the definitions (Bollinger: 20-bar SMA, two population deviations; EMA:
 *   seeded with the SMA of its first bars), not against the app;
 * - a study that does not follow the scenario stops at the frozen bar;
 * - leaving returns the live series.
 *
 * The fixture is a deterministic daily series ending on yesterday's bar. The mock feed then opens
 * today's bar: a live price, so it reaches the browser tab title, while the chart stays frozen.
 */

const DAY_MS = 86_400_000;
const BAR_COUNT = 120;
const LAST_INDEX = BAR_COUNT - 1;
const TODAY = Math.floor(Date.now() / DAY_MS) * DAY_MS;
const START = TODAY - BAR_COUNT * DAY_MS;

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

const round2 = (value: number) => Number(value.toFixed(2));

const barAt = (index: number): Bar => {
  const open = round2(100 + Math.sin(index / 11) * 8 + index * 0.05);
  const close = round2(open + Math.cos(index / 6) * 2.5);

  return {
    time: START + index * DAY_MS,
    open,
    high: round2(Math.max(open, close) + 1.5),
    low: round2(Math.min(open, close) - 1.5),
    close,
  };
};

const BARS = Array.from({ length: BAR_COUNT }, (_unused, index) => barAt(index));

const KLINES = BARS.map((bar, index) => [
  bar.time,
  bar.open.toFixed(2),
  bar.high.toFixed(2),
  bar.low.toFixed(2),
  bar.close.toFixed(2),
  (18_000 + index * 30).toFixed(2),
]);

const formatPrice = (value: number) =>
  value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Basis, upper and lower band on the last of `closes`, straight from the definition. */
const bollingerBands = (closes: number[]) => {
  const window = closes.slice(-20);
  const basis = window.reduce((sum, close) => sum + close, 0) / 20;
  const deviation = Math.sqrt(window.reduce((sum, close) => sum + (close - basis) ** 2, 0) / 20);

  return [basis, basis + 2 * deviation, basis - 2 * deviation].map((value) => value.toFixed(2));
};

/** SMA of the last `period` of `closes`, as the legend prints it. */
const simpleMovingAverage = (closes: number[], period: number) =>
  (closes.slice(-period).reduce((sum, close) => sum + close, 0) / period).toFixed(2);

/** EMA on the last of `closes`: an SMA seed over the first `period`, then 2 / (period + 1). */
const exponentialMovingAverage = (closes: number[], period: number) => {
  const alpha = 2 / (period + 1);
  let value = closes.slice(0, period).reduce((sum, close) => sum + close, 0) / period;
  for (const close of closes.slice(period)) value = alpha * close + (1 - alpha) * value;
  return value.toFixed(2);
};

const installMarketMocks = async (page: Page) => {
  await page.addInitScript(() => {
    const sockets: MockWebSocket[] = [];
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readyState = MockWebSocket.CONNECTING;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {
        sockets.push(this);
        window.setTimeout(() => {
          this.readyState = MockWebSocket.OPEN;
          this.onopen?.(new Event('open'));
        }, 0);
      }

      addEventListener() {}
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
      removeEventListener() {}

      send(serialized: string) {
        const payload = JSON.parse(serialized) as { id?: number; method?: string };
        if (payload.method !== 'SUBSCRIBE' || payload.id === undefined) return;
        window.setTimeout(() => {
          this.onmessage?.(
            new MessageEvent('message', { data: JSON.stringify({ id: payload.id, result: null }) }),
          );
        }, 0);
      }
    }

    Object.assign(window, {
      WebSocket: MockWebSocket,
      /** The feed delivers one daily bar on every open socket. */
      __emitDailyBar: (bar: {
        time: number;
        open: number;
        high: number;
        low: number;
        close: number;
      }) => {
        for (const socket of sockets) {
          if (socket.readyState !== MockWebSocket.OPEN) continue;
          socket.onmessage?.(
            new MessageEvent('message', {
              data: JSON.stringify({
                s: 'BTCUSDT',
                k: {
                  t: bar.time,
                  i: '1d',
                  o: String(bar.open),
                  h: String(bar.high),
                  l: String(bar.low),
                  c: String(bar.close),
                  v: '1200',
                  V: '600',
                  x: false,
                },
              }),
            }),
          );
        }
      },
    });
  });

  await page.route(
    (url) => url.pathname === '/api/binance/tickers',
    (route) =>
      route.fulfill({ json: { tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] } }),
  );
  await page.route(
    (url) => url.pathname === '/api/binance',
    (route) => {
      const url = new URL(route.request().url());
      return route.fulfill({ json: url.searchParams.get('interval') === '1d' ? KLINES : [] });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/crypto/quotes',
    (route) => route.fulfill({ json: { tickers: [] } }),
  );
  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ body: '', contentType: 'application/javascript', status: 200 }),
  );
};

const openChart = async (page: Page) => {
  await installMarketMocks(page);
  await signInAsTestUser(page);
  await page.addInitScript(
    (storageKey) => window.localStorage.removeItem(storageKey),
    TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
  );
  await page.goto('/');
  await expect(page.locator('canvas.chart-canvas').first()).toBeVisible();
};

const priceCanvas = (page: Page) => page.locator('canvas.chart-canvas').first();
const panel = (page: Page) => page.getByRole('region', { name: 'What-if candles' });

const legendRow = (page: Page, name: string) =>
  page.locator('.indicator-legend-row').filter({
    has: page.getByRole('button', { name: `Settings for ${name}`, exact: true }),
  });

const addIndicator = async (page: Page, query: string, option: RegExp, name: string) => {
  await page.getByRole('button', { name: /^Indicators, \d+ active$/ }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill(query);
  await picker.getByRole('menuitemcheckbox', { name: option }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  await expect(legendRow(page, name)).toBeVisible();
};

/** Park the pointer off the plot so the legends read the newest bar, not a hovered one. */
const clearChartHover = async (page: Page) => {
  await page.mouse.move(5, 5);
};

const readLegendOhlc = async (page: Page) => {
  const text = (await page.locator('.instrument-legend-overlay').innerText()).replace(/\n/g, ' ');
  const match = text.match(/O\s*([\d,.]+)\s*H\s*([\d,.]+)\s*L\s*([\d,.]+)\s*C\s*([\d,.]+)/);
  expect(match, `legend should expose OHLC, got: ${text}`).toBeTruthy();

  return match!.slice(1, 5);
};

const readBollingerLegend = (page: Page) =>
  legendRow(page, 'Bollinger Bands').locator('.indicator-legend-value').allInnerTexts();

const readCandleCount = (page: Page) =>
  priceCanvas(page).evaluate((node) => Number(node.dataset.candleCount));

const readView = (page: Page) =>
  priceCanvas(page).evaluate((node) => ({
    start: Number(node.dataset.viewStart),
    end: Number(node.dataset.viewEnd),
  }));

/** The signed-in default layout carries a 20-bar SMA on close. */
const DEFAULT_SMA = 'Moving Average Simple';
const EMA = 'Moving Average Exponential';

const readLegendValues = (page: Page, name: string) =>
  legendRow(page, name).locator('.indicator-legend-value').allInnerTexts();

const openStudyMenu = async (page: Page, name: string) => {
  const more = page.getByRole('button', { name: `More actions for ${name}` });
  await more.focus();
  await more.press('Enter');
};

const openBollingerMenu = (page: Page) => openStudyMenu(page, 'Bollinger Bands');

const removeStudy = async (page: Page, name: string) => {
  const remove = page.getByRole('button', { name: `Remove ${name}` });
  await remove.focus();
  await remove.press('Enter');
  await expect(legendRow(page, name)).toBeHidden();
};

const startScenario = async (page: Page, studyName = 'Bollinger Bands') => {
  await openStudyMenu(page, studyName);
  await page.getByRole('menuitem', { name: 'What-if candles', exact: true }).click();
  await expect(panel(page)).toBeVisible();
};

const fillPrice = async (page: Page, label: string, price: number) => {
  const field = panel(page).getByRole('spinbutton', { name: label, exact: true });
  await field.fill(String(price));
  await field.press('Enter');
};

test.describe('what-if candles', () => {
  test('freezes the newest bar, recalculates Bollinger Bands and returns to live', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await openChart(page);
    await addIndicator(page, 'Bollinger Bands', /^Bollinger Bands SMA envelope/, 'Bollinger Bands');
    await addIndicator(
      page,
      'Relative Strength Index',
      /^Relative Strength Index/,
      'Relative Strength Index',
    );
    await clearChartHover(page);

    const lastBar = BARS[LAST_INDEX]!;
    const closes = BARS.map((bar) => bar.close);
    await expect.poll(() => readBollingerLegend(page)).toEqual(bollingerBands(closes));
    const liveRsi = await legendRow(page, 'Relative Strength Index')
      .locator('.indicator-legend-value')
      .allInnerTexts();
    expect(liveRsi.join(' ')).toMatch(/\d/);

    await startScenario(page);
    await expect(panel(page).getByRole('group')).toHaveCount(1);
    await expect(priceCanvas(page)).toHaveAttribute(
      'data-candle-scenario-band',
      `${LAST_INDEX}:${LAST_INDEX}`,
    );
    // Starting changes nothing on the chart: the frozen bar is the bar that was there.
    await expect(panel(page).getByRole('spinbutton', { name: 'Close, last bar' })).toHaveValue(
      String(lastBar.close),
    );
    expect(await readBollingerLegend(page)).toEqual(bollingerBands(closes));

    // The feed opens today's bar behind the frozen one. The tab title is a live price and
    // follows it; the chart keeps its bars and its view.
    const todayBar = { time: TODAY, open: lastBar.close, high: 190.5, low: 97.2, close: 188.75 };
    const frozenView = await readView(page);
    await page.evaluate(
      (bar) =>
        (window as unknown as { __emitDailyBar: (bar: unknown) => void }).__emitDailyBar(bar),
      todayBar,
    );
    await expect.poll(() => page.title()).toContain('188.75');
    await clearChartHover(page);
    expect(await readLegendOhlc(page)).toEqual(
      [lastBar.open, lastBar.high, lastBar.low, lastBar.close].map(formatPrice),
    );
    expect(await readCandleCount(page)).toBe(BAR_COUNT);
    expect(await readView(page)).toEqual(frozenView);

    // Typing in a field is typing: no chart hotkey sees it. E would arm the Extended line tool
    // and Ctrl/Cmd+Z would undo adding RSI.
    const closeField = panel(page).getByRole('spinbutton', { name: 'Close, last bar' });
    await closeField.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('101.5');
    await page.keyboard.press('e');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Delete');
    await page.keyboard.press('ControlOrMeta+z');
    expect((await priceCanvas(page).getAttribute('data-active-drawing-tool')) ?? '').toBe('');
    await expect(legendRow(page, 'Relative Strength Index')).toBeVisible();
    await expect(panel(page)).toBeVisible();

    // Redraw the frozen bar: a close above its high carries the high with it.
    const frozenClose = round2(lastBar.high + 6);
    await fillPrice(page, 'Close, last bar', frozenClose);
    await expect(panel(page).getByRole('spinbutton', { name: 'High, last bar' })).toHaveValue(
      String(frozenClose),
    );
    await clearChartHover(page);
    await expect
      .poll(() => readLegendOhlc(page))
      .toEqual([lastBar.open, frozenClose, lastBar.low, frozenClose].map(formatPrice));
    const frozenCloses = [...closes.slice(0, LAST_INDEX), frozenClose];
    await expect.poll(() => readBollingerLegend(page)).toEqual(bollingerBands(frozenCloses));

    // Two bars after it. Each opens flat at the previous close.
    const addedCloses = [round2(frozenClose + 9.4), round2(frozenClose - 3.15)];
    for (const [offset, close] of addedCloses.entries()) {
      await panel(page).getByRole('button', { name: 'Add candle' }).click();
      const barName = `bar +${offset + 1}`;
      await expect(panel(page).getByRole('spinbutton', { name: `Open, ${barName}` })).toHaveValue(
        String(offset === 0 ? frozenClose : addedCloses[offset - 1]),
      );
      await fillPrice(page, `Close, ${barName}`, close);
    }
    await expect(panel(page).getByRole('group')).toHaveCount(3);
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT + 2);
    await expect(priceCanvas(page)).toHaveAttribute(
      'data-candle-scenario-band',
      `${LAST_INDEX}:${LAST_INDEX + 2}`,
    );
    await clearChartHover(page);
    await expect
      .poll(() => readLegendOhlc(page))
      .toEqual(
        [
          addedCloses[0]!,
          Math.max(addedCloses[0]!, addedCloses[1]!),
          Math.min(addedCloses[0]!, addedCloses[1]!),
          addedCloses[1]!,
        ].map(formatPrice),
      );
    await expect
      .poll(() => readBollingerLegend(page))
      .toEqual(bollingerBands([...frozenCloses, ...addedCloses]));

    // RSI does not follow the scenario: it has no value on the added bars, and never NaN.
    const scenarioRsi = await legendRow(page, 'Relative Strength Index')
      .locator('.indicator-legend-value')
      .allInnerTexts();
    expect(scenarioRsi.join(' ')).not.toMatch(/NaN|undefined/);
    expect(scenarioRsi.join(' ')).not.toMatch(/\d/);

    // Removing a bar and resetting.
    await panel(page).getByRole('button', { name: 'Remove bar +2' }).click();
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT + 1);
    await panel(page).getByRole('button', { name: 'Reset what-if candles' }).click();
    await expect(panel(page).getByRole('group')).toHaveCount(1);
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT);
    await clearChartHover(page);
    await expect
      .poll(() => readLegendOhlc(page))
      .toEqual([lastBar.open, lastBar.high, lastBar.low, lastBar.close].map(formatPrice));

    // Leaving returns the live series: today's bar is there, and in frame.
    await panel(page).getByRole('button', { name: 'Exit what-if candles' }).click();
    await expect(panel(page)).toBeHidden();
    await expect(priceCanvas(page)).not.toHaveAttribute('data-candle-scenario-band');
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT + 1);
    const liveView = await readView(page);
    expect(liveView.start).toBeLessThan(BAR_COUNT);
    expect(liveView.end).toBeGreaterThanOrEqual(BAR_COUNT + 1);
    await clearChartHover(page);
    await expect
      .poll(() => readLegendOhlc(page))
      .toEqual([todayBar.open, todayBar.high, todayBar.low, todayBar.close].map(formatPrice));
    await expect
      .poll(() => readBollingerLegend(page))
      .toEqual(bollingerBands([...closes, todayBar.close]));
    expect(pageErrors).toEqual([]);
  });

  test('the panel moves inside the plot, and a reload keeps no hypothetical bar', async ({
    page,
  }) => {
    await openChart(page);
    await addIndicator(page, 'Bollinger Bands', /^Bollinger Bands SMA envelope/, 'Bollinger Bands');
    await startScenario(page);
    await panel(page).getByRole('button', { name: 'Add candle' }).click();
    await panel(page).getByRole('button', { name: 'Add candle' }).click();
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT + 2);

    const readBoxes = () =>
      page.evaluate(() => {
        const box = (selector: string) => {
          const rect = document.querySelector(selector)!.getBoundingClientRect();
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        };
        return { panel: box('.candle-scenario-panel'), plot: box('.chart-layout-grid') };
      });
    const dragGrip = async (deltaX: number, deltaY: number) => {
      const grip = await panel(page)
        .getByRole('button', { name: 'Move what-if candles' })
        .boundingBox();
      const startX = grip!.x + grip!.width / 2;
      const startY = grip!.y + grip!.height / 2;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + deltaX, startY + deltaY, { steps: 8 });
      await page.mouse.up();
    };

    const docked = await readBoxes();
    await dragGrip(260, -180);
    const moved = await readBoxes();
    expect(moved.panel.left - docked.panel.left).toBeCloseTo(260, 0);
    expect(moved.panel.top - docked.panel.top).toBeCloseTo(-180, 0);

    // Dragged past every edge, it stops at the plot's.
    await dragGrip(4000, -4000);
    const topRight = await readBoxes();
    expect(topRight.panel.right).toBeCloseTo(topRight.plot.right, 0);
    expect(topRight.panel.top).toBeCloseTo(topRight.plot.top, 0);
    await dragGrip(-4000, 4000);
    const bottomLeft = await readBoxes();
    expect(bottomLeft.panel.left).toBeCloseTo(bottomLeft.plot.left, 0);
    expect(bottomLeft.panel.bottom).toBeCloseTo(bottomLeft.plot.bottom, 0);
    // The fields still work where it was dropped.
    await fillPrice(page, 'Close, bar +2', 140.5);
    await expect(panel(page).getByRole('spinbutton', { name: 'High, bar +2' })).toHaveValue(
      '140.5',
    );

    // Nothing of a scenario is stored.
    await page.reload();
    await expect(priceCanvas(page)).toBeVisible();
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT);
    await expect(panel(page)).toBeHidden();
    await expect(priceCanvas(page)).not.toHaveAttribute('data-candle-scenario-band');
  });

  test('a replay, a timeframe switch or removing the last study that follows ends the scenario', async ({
    page,
  }) => {
    await openChart(page);
    await addIndicator(page, 'Bollinger Bands', /^Bollinger Bands SMA envelope/, 'Bollinger Bands');

    // The menu item toggles.
    await startScenario(page);
    await openBollingerMenu(page);
    await page.getByRole('menuitem', { name: 'Exit what-if candles' }).click();
    await expect(panel(page)).toBeHidden();

    // Bar replay owns the series while it is open. Opening it ends the scenario as Exit does: while
    // the start bar is picked, the live bars sit where Exit puts them.
    await startScenario(page);
    for (let added = 0; added < 2; added += 1) {
      await panel(page).getByRole('button', { name: 'Add candle' }).click();
    }
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT + 2);
    const viewBeforeReplay = await readView(page);
    await page.getByRole('button', { name: 'Bar replay' }).click();
    await expect(page.locator('.replay-bar')).toBeVisible();
    await expect(panel(page)).toBeHidden();
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT);
    await expect
      .poll(async () => {
        const view = await readView(page);
        return [view.start - viewBeforeReplay.start, view.end - viewBeforeReplay.end];
      })
      .toEqual([-2, -2]);
    await openBollingerMenu(page);
    await expect(
      page.getByRole('menuitem', { name: 'What-if candles', exact: true }),
    ).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.locator('.replay-bar').getByRole('button', { name: 'Close replay' }).click();
    await expect(page.locator('.replay-bar')).toBeHidden();

    // The scenario belongs to the series it froze: another timeframe does not carry it, and
    // coming back does not bring it back.
    await startScenario(page);
    for (const interval of ['4h', '1d']) {
      await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
      await page.locator(`#timeframe-menu [data-menu-value="${interval}"]`).click();
      await expect(priceCanvas(page)).toHaveAttribute(
        'aria-label',
        `BTC/USDT ${interval} chart pane 1`,
      );
      await expect(panel(page)).toBeHidden();
    }
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT);

    // The scenario lasts while one study that follows it is left: removing Bollinger Bands
    // leaves the default SMA. Removing that ends it as Exit does: the live bars come back and the
    // view moves back by the bars that went away.
    await startScenario(page);
    const addedBars = 2;
    for (let added = 0; added < addedBars; added += 1) {
      await panel(page).getByRole('button', { name: 'Add candle' }).click();
    }
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT + addedBars);
    await removeStudy(page, 'Bollinger Bands');
    await expect(panel(page)).toBeVisible();
    const scenarioView = await readView(page);
    await removeStudy(page, DEFAULT_SMA);
    await expect(panel(page)).toBeHidden();
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT);
    await expect
      .poll(async () => {
        const view = await readView(page);
        return [view.start - scenarioView.start, view.end - scenarioView.end];
      })
      .toEqual([-addedBars, -addedBars]);
  });

  test('starting on another pane ends the running scenario the way Exit does', async ({ page }) => {
    await openChart(page);
    await page.getByRole('button', { name: 'Layout setup' }).click();
    await page.getByRole('menuitemradio', { name: '2 charts vertical split' }).click();
    await expect(page.locator('.chart-layout-cell')).toHaveCount(2);

    // `data-pane-index` counts from 1, the legend ids from 0. The default SMA is on both panes.
    const paneCanvas = (pane: 1 | 2) =>
      page.locator(`.chart-layout-cell[data-pane-index="${pane}"] canvas.chart-canvas`).first();
    const readPaneView = (pane: 1 | 2) =>
      paneCanvas(pane).evaluate((node) => ({
        start: Number(node.dataset.viewStart),
        end: Number(node.dataset.viewEnd),
      }));
    const startFromPane = async (pane: 1 | 2) => {
      const more = page
        .locator(`#price-indicator-legend-${pane - 1}`)
        .getByRole('button', { name: `More actions for ${DEFAULT_SMA}` });
      await more.focus();
      await more.press('Enter');
      await page.getByRole('menuitem', { name: 'What-if candles', exact: true }).click();
      await expect(panel(page)).toBeVisible();
    };

    await startFromPane(1);
    const addedBars = 3;
    for (let added = 0; added < addedBars; added += 1) {
      await panel(page).getByRole('button', { name: 'Add candle' }).click();
    }
    await expect(paneCanvas(1)).toHaveAttribute(
      'data-candle-scenario-band',
      `${LAST_INDEX}:${LAST_INDEX + addedBars}`,
    );
    const scenarioView = await readPaneView(1);

    // The panel moves to pane 2's new scenario. Pane 1 is back on its live bars, with the newest
    // one where the scenario's newest bar sat: the view moves back by the bars that went away.
    await startFromPane(2);
    await expect(paneCanvas(2)).toHaveAttribute(
      'data-candle-scenario-band',
      `${LAST_INDEX}:${LAST_INDEX}`,
    );
    await expect(panel(page).getByRole('group')).toHaveCount(1);
    await expect(paneCanvas(1)).not.toHaveAttribute('data-candle-scenario-band');
    await expect
      .poll(() => paneCanvas(1).evaluate((node) => Number(node.dataset.candleCount)))
      .toBe(BAR_COUNT);
    await expect
      .poll(async () => {
        const view = await readPaneView(1);
        return [view.start - scenarioView.start, view.end - scenarioView.end];
      })
      .toEqual([-addedBars, -addedBars]);
  });

  test('SMA and EMA are recalculated over the scenario', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await openChart(page);
    await addIndicator(page, EMA, /^Moving Average Exponential Exponential moving average/, EMA);
    await clearChartHover(page);

    const closes = BARS.map((bar) => bar.close);
    await expect
      .poll(() => readLegendValues(page, DEFAULT_SMA))
      .toEqual([simpleMovingAverage(closes, 20)]);
    await expect
      .poll(() => readLegendValues(page, EMA))
      .toEqual([exponentialMovingAverage(closes, 9)]);

    // Started from the SMA's own menu, with no Bollinger Bands on the chart.
    await expect(legendRow(page, 'Bollinger Bands')).toHaveCount(0);
    await startScenario(page, DEFAULT_SMA);

    const frozenClose = round2(BARS[LAST_INDEX]!.close - 7.5);
    await fillPrice(page, 'Close, last bar', frozenClose);
    const addedCloses = [
      round2(frozenClose - 4.2),
      round2(frozenClose + 11.35),
      round2(frozenClose + 2),
    ];
    for (const [offset, close] of addedCloses.entries()) {
      await panel(page).getByRole('button', { name: 'Add candle' }).click();
      await fillPrice(page, `Close, bar +${offset + 1}`, close);
    }
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT + addedCloses.length);

    const scenarioCloses = [...closes.slice(0, LAST_INDEX), frozenClose, ...addedCloses];
    await clearChartHover(page);
    await expect
      .poll(() => readLegendValues(page, DEFAULT_SMA))
      .toEqual([simpleMovingAverage(scenarioCloses, 20)]);
    await expect
      .poll(() => readLegendValues(page, EMA))
      .toEqual([exponentialMovingAverage(scenarioCloses, 9)]);

    // Both rows offer the exit; either one ends it, and the lines return to the live closes.
    await openStudyMenu(page, EMA);
    await page.getByRole('menuitem', { name: 'Exit what-if candles' }).click();
    await expect(panel(page)).toBeHidden();
    await expect.poll(() => readCandleCount(page)).toBe(BAR_COUNT);
    await clearChartHover(page);
    await expect
      .poll(() => readLegendValues(page, DEFAULT_SMA))
      .toEqual([simpleMovingAverage(closes, 20)]);
    await expect
      .poll(() => readLegendValues(page, EMA))
      .toEqual([exponentialMovingAverage(closes, 9)]);
    expect(pageErrors).toEqual([]);
  });
});

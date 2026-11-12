import { expect, test, type Page, type Request } from '@playwright/test';

import { signInAsTestUser } from './support/session';

// Tuesday 2026-11-10, 18:40 New York (EST): post-market, the 18:00 hourly bar forming.
const NOW = Date.parse('2026-11-10T23:40:00Z');
const DATES = ['2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10'];
const REGULAR_PRICE = 249.5;
const EXTENDED_PRICE = 252.25;
const SYMBOL = 'AAPL';

const newYork = (date: string, hour: number, minute = 0) =>
  Date.parse(
    `${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-05:00`,
  );
const row = (time: number, close: number) => [time, close - 0.5, close + 1, close - 1, close, 1_000];

/** Regular hourly bars count from the 09:30 open. */
const REGULAR_ROWS = DATES.flatMap((date) =>
  [9, 10, 11, 12, 13, 14, 15].map((hour) => row(newYork(date, hour, 30), REGULAR_PRICE)),
);
/** Extended hourly bars count from 04:00, through the post-market's 19:00 bar (18:00 forming today). */
const EXTENDED_ROWS = DATES.flatMap((date) =>
  Array.from({ length: 16 }, (_, index) => newYork(date, 4 + index))
    .filter((time) => time <= NOW)
    .map((time) => row(time, EXTENDED_PRICE)),
);

const isExtendedRead = (request: Request) => {
  const url = new URL(request.url());
  return url.pathname === '/api/stocks' && url.searchParams.get('session') === 'extended';
};

const installMarketMocks = async (page: Page, options: { echoSession: boolean }) => {
  await page.clock.install({ time: new Date(NOW) });
  await page.addInitScript(() => {
    class MockTransport extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = MockTransport.CONNECTING;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        super();
        window.setTimeout(() => {
          this.readyState = MockTransport.OPEN;
          const event = new Event('open');
          this.onopen?.(event);
          this.dispatchEvent(event);
        }, 0);
      }
      send() {}
      close() {
        this.readyState = MockTransport.CLOSED;
        this.onclose?.(new Event('close'));
      }
    }
    Object.assign(window, { EventSource: MockTransport, WebSocket: MockTransport });
  });
  await page.route('**/rest/v1/chart_layouts**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/stocks') {
      const extended = url.searchParams.get('session') === 'extended';
      const interval = url.searchParams.get('interval');
      const rows = url.searchParams.has('endTime')
        ? []
        : interval === '1h'
          ? extended
            ? EXTENDED_ROWS
            : REGULAR_ROWS
          : DATES.map((date) => row(newYork(date, 9, 30), REGULAR_PRICE));
      return route.fulfill({
        json: rows,
        headers: {
          'x-candle-confirmed': 'true',
          // An older server ignores `session` and says nothing about it.
          ...(options.echoSession ? { 'x-candle-session': extended ? 'extended' : 'regular' } : {}),
        },
      });
    }
    if (url.pathname === '/api/stocks/snapshots') {
      return route.fulfill({
        json: {
          tickers: [
            {
              symbol: SYMBOL,
              lastPrice: REGULAR_PRICE,
              priceChange: 0,
              priceChangePercent: 0,
              highPrice: REGULAR_PRICE + 1,
              lowPrice: REGULAR_PRICE - 1,
              volume: 1_000,
              quoteVolume: REGULAR_PRICE * 1_000,
            },
          ],
        },
      });
    }
    if (url.pathname.endsWith('/search')) {
      // A London listing has no extended hours, so it has no switch.
      const results = url.searchParams.get('q')?.toLowerCase().startsWith('vod')
        ? [{ symbol: 'VOD.L', name: 'Vodafone Group Plc', exchange: 'LSE' }]
        : [{ symbol: SYMBOL, name: 'Apple Inc.', exchange: 'NASDAQ' }];
      return route.fulfill({ json: { results } });
    }
    if (url.pathname === '/api/indicators') return route.fulfill({ json: { indicators: [] } });
    return route.fulfill({ json: { tickers: [] } });
  });
  for (const origin of [
    'https://www.googletagmanager.com/**',
    'https://static.cloudflareinsights.com/**',
  ]) {
    await page.route(origin, (route) =>
      route.fulfill({ body: '', contentType: 'application/javascript' }),
    );
  }
};

const openHourlyChart = async (page: Page) => {
  await page.goto(`/?symbol=STOCK:${SYMBOL}`);
  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText(SYMBOL);
  await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
  await page.locator('#timeframe-menu [data-menu-value="1h"]').click();
  const canvas = page.locator('canvas.chart-canvas');
  await expect(canvas).toHaveAttribute('aria-label', `${SYMBOL} 1h chart pane 1`);
  await expect(canvas).toHaveAttribute('data-candle-count', String(REGULAR_ROWS.length));
  return canvas;
};

test('the RTH/ETH switch reads extended hours, shades pre- and post-market, and keeps the choice', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signInAsTestUser(page);
  await installMarketMocks(page, { echoSession: true });
  const canvas = await openHourlyChart(page);

  // Regular hours: no bands.
  await expect(canvas).not.toHaveAttribute('data-session-bands', /.*/);
  const regularSwitch = page.getByRole('button', { name: 'RTH: Regular trading hours, pane 1' });
  await expect(regularSwitch).toHaveText('RTH');

  const extendedRead = page.waitForRequest(isExtendedRead);
  await regularSwitch.click();
  const menu = page.getByRole('menu', { name: 'Session' });
  await expect(menu.getByRole('menuitemradio', { name: 'Regular' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await menu.getByRole('menuitemradio', { name: 'Extended' }).click();
  expect(new URL((await extendedRead).url()).searchParams.get('interval')).toBe('1h');
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ETH: Extended trading hours, pane 1' })).toHaveText(
    'ETH',
  );
  await expect(canvas).toHaveAttribute('data-candle-count', String(EXTENDED_ROWS.length));
  await expect(canvas).toHaveAttribute('data-session-bands', /^pre:[1-9]\d* post:[1-9]\d*$/);
  // The watchlist's Last stays the regular price while the chart shows the post-market print.
  await expect(page.locator('.wb-details-price')).toHaveText(REGULAR_PRICE.toFixed(2));

  // 1D has no extended hours: the switch goes away, and the choice is kept for 1h.
  await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
  await page.locator('#timeframe-menu [data-menu-value="1d"]').click();
  await expect(canvas).toHaveAttribute('aria-label', `${SYMBOL} 1d chart pane 1`);
  await expect(page.getByRole('button', { name: /trading hours, pane 1$/ })).toHaveCount(0);
  await expect(canvas).not.toHaveAttribute('data-session-bands', /.*/);
  const extendedAgain = page.waitForRequest(isExtendedRead);
  await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
  await page.locator('#timeframe-menu [data-menu-value="1h"]').click();
  await extendedAgain;
  await expect(canvas).toHaveAttribute('data-candle-count', String(EXTENDED_ROWS.length));
  await expect(page.getByRole('button', { name: 'ETH: Extended trading hours, pane 1' })).toBeVisible();

  // Settings › Symbol › Session shows the pane's session.
  await page.locator('button[title="Settings"][aria-label="Settings"]').click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(settings.getByLabel('Session')).toHaveValue('extended');
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();

  // Alt+Shift+E toggles it back.
  await canvas.click({ position: { x: 200, y: 150 } });
  await page.keyboard.press('Alt+Shift+E');
  await expect(page.getByRole('button', { name: 'RTH: Regular trading hours, pane 1' })).toBeVisible();
  await expect(canvas).toHaveAttribute('data-candle-count', String(REGULAR_ROWS.length));
  await expect(canvas).not.toHaveAttribute('data-session-bands', /.*/);
  expect(errors).toEqual([]);
});

test('the session menu closes on a chart click, on Escape without disarming a drawing tool, and on Tab from the switch', async ({
  page,
}) => {
  await signInAsTestUser(page);
  await installMarketMocks(page, { echoSession: true });
  const canvas = await openHourlyChart(page);
  const sessionSwitch = page.getByRole('button', { name: 'RTH: Regular trading hours, pane 1' });
  const menu = page.getByRole('menu', { name: 'Session' });
  const checkedItem = menu.getByRole('menuitemradio', { name: 'Regular' });

  await sessionSwitch.click();
  await expect(checkedItem).toBeFocused();
  await canvas.click({ position: { x: 200, y: 150 } });
  await expect(menu).toHaveCount(0);

  // The menu is a popup layer of the dismiss stack: Escape stops there, with focus on its rows or
  // on the page, and the workspace's sweep (which disarms the tool) does not run.
  await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
  await page
    .getByRole('menu', { name: 'Trend line tools' })
    .getByRole('menuitemradio', { name: 'Trendline' })
    .click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  await sessionSwitch.click();
  await expect(checkedItem).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(sessionSwitch).toBeFocused();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  await sessionSwitch.click();
  await expect(checkedItem).toBeFocused();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');

  // Shift+Tab leaves the menu from the switch's place in the tab order, so Tab returns to it.
  await sessionSwitch.focus();
  await page.keyboard.press('ArrowDown');
  await expect(checkedItem).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(menu).toHaveCount(0);
  await expect(sessionSwitch).not.toBeFocused();
  await page.keyboard.press('Tab');
  await expect(sessionSwitch).toBeFocused();
});

test('the session menu keeps its keys, stays on its switch, and hands focus on when the switch goes', async ({
  page,
}) => {
  await signInAsTestUser(page);
  await installMarketMocks(page, { echoSession: true });
  const canvas = await openHourlyChart(page);
  const sessionSwitch = page.getByRole('button', { name: 'RTH: Regular trading hours, pane 1' });
  const anySwitch = page.getByRole('button', { name: /trading hours, pane 1$/ });
  const menu = page.getByRole('menu', { name: 'Session' });
  const checkedItem = menu.getByRole('menuitemradio', { name: 'Regular' });

  // E is the chart's Extended line hotkey; pressed in the menu it stays there.
  await sessionSwitch.focus();
  await page.keyboard.press('ArrowDown');
  await expect(checkedItem).toBeFocused();
  await page.keyboard.press('e');
  await expect(menu).toBeVisible();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', '');

  // A click on the eyebrow keeps focus in the menu, so Shift+Tab still closes it.
  await menu.locator('.chart-session-menu-eyebrow').click();
  expect(
    await page.evaluate(() => document.activeElement?.closest('.chart-session-menu') !== null),
  ).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect(menu).toHaveCount(0);

  // With focus back on the open menu's switch, ArrowDown enters the menu and Tab away closes it.
  await sessionSwitch.click();
  await expect(checkedItem).toBeFocused();
  await sessionSwitch.focus();
  await page.keyboard.press('ArrowDown');
  await expect(checkedItem).toBeFocused();
  await sessionSwitch.focus();
  await page.keyboard.press('Tab');
  await expect(menu).toHaveCount(0);
  await expect(sessionSwitch).not.toBeFocused();

  // The open menu follows its switch when the pane moves with no resize or scroll event, as it
  // does when the price scale's width changes (the chart rewrites that width on its next draw, so
  // a stylesheet rule stands in for it here).
  await sessionSwitch.click();
  await expect(menu).toBeVisible();
  const before = await sessionSwitch.boundingBox();
  const mover = await page.addStyleTag({ content: '.chart-layout-cell { margin-right: 120px; }' });
  await expect
    .poll(async () => {
      const [switchBox, menuBox] = await Promise.all([sessionSwitch.boundingBox(), menu.boundingBox()]);
      return Boolean(
        before &&
          switchBox &&
          menuBox &&
          Math.abs(switchBox.x - before.x) > 50 &&
          Math.abs(switchBox.x + switchBox.width - (menuBox.x + menuBox.width)) < 0.01,
      );
    })
    .toBe(true);
  await mover.evaluate((node) => node.parentNode?.removeChild(node));
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // An undo back to a symbol without extended hours removes the focused switch; focus goes to
  // the pane's chart rather than the page.
  const selectStock = async (query: string, option: RegExp) => {
    await page.getByRole('button', { name: 'Symbol search' }).click();
    await page.getByRole('tab', { name: 'Stocks' }).click();
    await page.getByLabel('Search symbols').fill(query);
    await page.getByRole('option', { name: option }).click();
  };
  await selectStock('VOD', /VOD\.L.*Vodafone/i);
  await expect(anySwitch).toHaveCount(0);
  await selectStock('AAPL', /AAPL.*Apple Inc/i);
  await expect(sessionSwitch).toBeVisible();
  await sessionSwitch.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(anySwitch).toHaveCount(0);
  await expect(page.locator('[data-pane-row="price"] canvas.chart-canvas')).toBeFocused();
});

test('a modal backdrop covers the session switch', async ({ page }) => {
  await signInAsTestUser(page);
  await installMarketMocks(page, { echoSession: true });
  await openHourlyChart(page);
  const sessionSwitch = page.getByRole('button', { name: 'RTH: Regular trading hours, pane 1' });
  await page.getByRole('button', { name: 'Bar replay' }).click();
  await page.getByRole('button', { name: 'Select starting point' }).click();
  await page.getByRole('menuitemradio', { name: 'Date…' }).click();
  await expect(page.getByRole('dialog', { name: 'Select date' })).toBeVisible();
  const box = await sessionSwitch.boundingBox();
  if (!box) throw new Error('The session switch has no box.');
  const topmost = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x, y)?.className ?? '',
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(topmost).toContain('header-modal-backdrop');
});

test('a server that does not echo the extended session fails the read instead of painting regular bars', async ({
  page,
}) => {
  await signInAsTestUser(page);
  await installMarketMocks(page, { echoSession: false });
  const canvas = await openHourlyChart(page);
  await page.getByRole('button', { name: 'RTH: Regular trading hours, pane 1' }).click();
  await page.getByRole('menu', { name: 'Session' }).getByRole('menuitemradio', { name: 'Extended' }).click();
  await expect(page.getByText('Extended trading hours are not available right now.')).toBeVisible();
  await expect(canvas).toHaveAttribute('data-candle-count', '0');
  await expect(canvas).not.toHaveAttribute('data-session-bands', /.*/);
});

import { expect, test, type Locator, type Page } from '@playwright/test';

import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';
import {
  E2E_SUPABASE_PUBLISHABLE_KEY,
  E2E_SUPABASE_URL,
  signInAsTestUser,
} from './support/session';

// TradingView's built-in VWAP (STD;VWAP), as recorded in design/qa/2026-09-26-vwap/.
const INPUT_ROWS = [
  'Hide VWAP on 1D or Above',
  'Anchor Period',
  'Source',
  'Offset',
  'Bands Calculation Mode',
  'Bands Multiplier #1',
  'Bands Multiplier #2',
  'Bands Multiplier #3',
  'Timeframe',
  'Wait for timeframe closes',
];
const ANCHORS = [
  'Session',
  'Week',
  'Month',
  'Quarter',
  'Year',
  'Decade',
  'Century',
  'Earnings',
  'Dividends',
  'Splits',
];
const SOURCES = [
  'Open',
  'High',
  'Low',
  'Close',
  '(H + L)/2',
  '(H + L + C)/3',
  '(O + H + L + C)/4',
  '(H + L + C + C)/4',
];
const TIMEFRAMES = [
  'Chart',
  '1 minute',
  '5 minutes',
  '15 minutes',
  '30 minutes',
  '1 hour',
  '4 hours',
  '8 hours',
  '12 hours',
  '1 day',
  '1 week',
  '1 month',
];
const TIMEFRAME_TOOLTIP =
  "Calculates on this timeframe's bars and places each value on the chart bar where that bar closes.";
const BANDS_MODE_TOOLTIP =
  "Determines the units used to calculate the distance of the bands. When 'Percentage' is selected, a multiplier of 1 means 1%.";
const ALL_BANDS_STYLE_ROWS = [
  'VWAP',
  'Upper Band #1',
  'Lower Band #1',
  'Upper Band #2',
  'Lower Band #2',
  'Upper Band #3',
  'Lower Band #3',
  'Bands Fill #1',
  'Bands Fill #2',
  'Bands Fill #3',
];

// NVDA-like daily bars keyed at New York midnight (04:00 UTC in summer), as the lake keys them.
const STOCK_BARS = Array.from({ length: 90 }, (_, index) => {
  const time = Date.UTC(2026, 4, 1, 4) + index * 86_400_000;
  const close = 180 + index / 3 + Math.sin(index / 4) * 5;
  return [time, close - 1, close + 2.5, close - 2, close, 1_000_000 + (index % 7) * 150_000];
});
const EARNINGS_DATE = '2026-07-15';
/** The chart's first retry of a failed or partial events answer (VWAP_EVENT_DATES_RETRY_DELAYS_MS). */
const EVENTS_RETRY_DELAY_MS = 90_000;

/**
 * Pine's VWAP of hlc3 from the first bar on or after the earnings date to the last bar; with no
 * date, from the first bar, as an Earnings VWAP without events accumulates.
 */
const expectedEarningsVwap = (earningsDate: string | null = EARNINGS_DATE) => {
  const eventTime = earningsDate === null ? -Infinity : Date.parse(`${earningsDate}T04:00:00Z`);
  let sumPriceVolume = 0;
  let sumVolume = 0;
  for (const [time, , high, low, close, volume] of STOCK_BARS) {
    if (time < eventTime) continue;
    sumPriceVolume += ((high + low + close) / 3) * volume;
    sumVolume += volume;
  }
  return sumPriceVolume / sumVolume;
};

type StockEventsAnswer = { status: number; json: Record<string, unknown> };

const completeStockEvents = (symbol: string | null): StockEventsAnswer => ({
  status: 200,
  json: {
    symbol,
    timeZone: 'America/New_York',
    earnings: ['2026-02-25', EARNINGS_DATE],
    dividends: [],
    splits: [],
  },
});

const installMocks = async (
  page: Page,
  answerStockEvents: (symbol: string | null, requestIndex: number) => StockEventsAnswer = (
    symbol,
  ) => completeStockEvents(symbol),
) => {
  const errors: string[] = [];
  const eventRequests: string[] = [];
  const devtools = await page.context().newCDPSession(page);
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    errors.push(
      `DevTools runtime: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`,
    );
  });
  devtools.on('Log.entryAdded', ({ entry }) => {
    if (entry.level === 'error' && entry.source === 'javascript') {
      errors.push(`DevTools log: ${entry.text}`);
    }
  });
  await Promise.all([devtools.send('Runtime.enable'), devtools.send('Log.enable')]);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await signInAsTestUser(page);
  await page.addInitScript(() => {
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = MockWebSocket.OPEN;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        window.setTimeout(() => this.onopen?.(new Event('open')), 0);
      }
      addEventListener() {}
      removeEventListener() {}
      send() {}
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
    }
    // Stock panes subscribe to the relay over SSE; keep it open and silent.
    class MockEventSource extends EventTarget {
      readyState = 1;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        super();
      }
      close() {
        this.readyState = 2;
      }
    }
    Object.assign(window, { WebSocket: MockWebSocket, EventSource: MockEventSource });
  });
  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ status: 200, body: '' }),
  );
  await page.route('**/rest/v1/chart_layouts**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/config') {
      await route.fulfill({
        json: { url: E2E_SUPABASE_URL, publishableKey: E2E_SUPABASE_PUBLISHABLE_KEY },
      });
    } else if (url.pathname === '/api/stocks/events') {
      eventRequests.push(url.search);
      const answer = answerStockEvents(url.searchParams.get('symbol'), eventRequests.length - 1);
      await route.fulfill({ status: answer.status, json: answer.json });
    } else if (url.pathname === '/api/stocks') {
      const endTime = Number(url.searchParams.get('endTime') ?? Infinity);
      await route.fulfill({
        headers: { 'x-candle-confirmed': 'true' },
        json: STOCK_BARS.filter(([time]) => time <= endTime),
      });
    } else if (url.pathname === '/api/stocks/snapshots') {
      await route.fulfill({ json: { tickers: [] } });
    } else if (url.pathname === '/api/binance') {
      const interval = url.searchParams.get('interval') ?? '1d';
      const duration = interval === '1d' ? 86_400_000 : 3_600_000;
      const end = Date.UTC(2026, 8, 25);
      const endTime = Number(url.searchParams.get('endTime') ?? Infinity);
      const limit = Number(url.searchParams.get('limit') ?? 1000);
      const candles = Array.from({ length: 600 }, (_, index) => {
        const open = 100 + index / 4 + Math.sin(index / 5) * 6;
        return [
          end - (599 - index) * duration,
          String(open),
          String(open + 3),
          String(open - 2.5),
          String(open + 1),
          String(10_000 + (index % 17) * 500),
        ];
      })
        .filter((candle) => Number(candle[0]) <= endTime)
        .slice(-limit);
      await route.fulfill({
        headers: { 'x-candle-confirmed': url.searchParams.has('endTime') ? 'false' : 'true' },
        json: candles,
      });
    } else if (url.pathname.includes('tickers')) {
      await route.fulfill({
        json: { tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] },
      });
    } else if (url.pathname === '/api/indicators') {
      await route.fulfill({ json: { indicators: [] } });
    } else {
      await route.fulfill({ json: {} });
    }
  });
  return { errors, eventRequests };
};

const storedVwapIndicators = (page: Page) =>
  page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) ?? '{}');
    const active = state.layouts?.find((layout: { id: string }) => layout.id === state.activeId);
    return (
      active?.indicators?.filter(
        (indicator: { definitionId: string }) => indicator.definitionId === 'vwap',
      ) ?? []
    );
  }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY);

const addVwap = async (page: Page, activeBefore: number) => {
  await page
    .getByRole('button', { name: `Indicators, ${activeBefore} active`, exact: true })
    .click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('VWAP');
  await picker.getByRole('menuitemcheckbox', { name: /^VWAP Anchored volume weighted/ }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  await expect(
    page.getByRole('button', { name: `Indicators, ${activeBefore + 1} active`, exact: true }),
  ).toBeVisible();
};

const vwapLegendRows = (page: Page) =>
  page.locator('.indicator-legend-row').filter({
    has: page.getByRole('button', { name: 'Settings for VWAP', exact: true }),
  });

const openVwapSettings = async (page: Page, legendRow: Locator) => {
  await legendRow.hover();
  await legendRow.getByRole('button', { name: 'Settings for VWAP', exact: true }).click();
  const settings = page.getByRole('dialog').filter({
    has: page.getByRole('button', { name: 'Close VWAP settings', exact: true }),
  });
  await expect(settings).toBeVisible();
  return settings;
};

const optionTexts = (select: Locator) => select.locator('option').allTextContents();
const styleRowLabels = (settings: Locator) =>
  settings.locator('.indicator-style-row-label > span').allTextContents();

test('VWAP settings match TradingView and persist across a reload', async ({ page }) => {
  test.setTimeout(90_000);
  const { errors, eventRequests } = await installMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Timeframe' })).toContainText('1D');
  await addVwap(page, 2);

  const legend = vwapLegendRows(page).first();
  await expect(legend.locator('.indicator-legend-title')).toHaveText('VWAP Session');
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(3);
  await expect
    .poll(async () => (await storedVwapIndicators(page))[0]?.settings?.vwapAnchor)
    .toBe('session');

  let settings = await openVwapSettings(page, legend);
  await expect(settings.locator('.indicator-settings-section-title')).toHaveText([
    'VWAP Settings',
    'Bands Settings',
    'Calculation',
  ]);
  await expect(settings.locator('.indicator-settings-section-title').first()).toHaveCSS(
    'text-transform',
    'uppercase',
  );
  const rowLabels = await settings
    .locator(
      '.indicator-settings-section > .indicator-settings-checkbox-row > span, .indicator-settings-row > label',
    )
    .allTextContents();
  expect(rowLabels).toEqual(INPUT_ROWS);

  // Defaults, options and their order.
  await expect(
    settings.getByRole('checkbox', { name: 'Hide VWAP on 1D or Above' }),
  ).not.toBeChecked();
  const anchor = settings.getByLabel('Anchor Period', { exact: true });
  expect(await optionTexts(anchor)).toEqual(ANCHORS);
  await expect(anchor).toHaveValue('session');
  const source = settings.getByLabel('Source', { exact: true });
  expect(await optionTexts(source)).toEqual(SOURCES);
  await expect(source.locator('option:checked')).toHaveText('(H + L + C)/3');
  await expect(settings.getByLabel('Offset', { exact: true })).toHaveValue('0');
  const bandsMode = settings.getByLabel('Bands Calculation Mode', { exact: true });
  expect(await optionTexts(bandsMode)).toEqual(['Standard Deviation', 'Percentage']);
  await expect(bandsMode.locator('option:checked')).toHaveText('Standard Deviation');
  for (const [index, isEnabled] of [true, false, false].entries()) {
    const label = `Bands Multiplier #${index + 1}`;
    const toggle = settings.getByRole('checkbox', { name: label, exact: true });
    const multiplier = settings.getByRole('spinbutton', { name: `${label} value`, exact: true });
    await expect(toggle).toBeChecked({ checked: isEnabled });
    await expect(multiplier).toHaveValue(String(index + 1));
    await expect(multiplier).toHaveAttribute('step', '0.5');
    if (isEnabled) {
      await expect(multiplier).toBeEnabled();
    } else {
      await expect(multiplier).toBeDisabled();
      await expect(multiplier).toHaveAccessibleDescription(`Turn on ${label} to edit this value.`);
    }
  }
  const timeframe = settings.getByLabel('Timeframe', { exact: true });
  expect(await optionTexts(timeframe)).toEqual(TIMEFRAMES);
  await expect(timeframe.locator('option:checked')).toHaveText('Chart');
  // On the 1D chart the intraday choices stay listed, disabled under the reason.
  await expect(timeframe.locator('optgroup')).toHaveAttribute(
    'label',
    "Below the chart's 1D timeframe",
  );
  expect(await timeframe.locator('option:disabled').allTextContents()).toEqual(
    TIMEFRAMES.slice(1, 9),
  );
  await expect(settings.getByRole('checkbox', { name: 'Wait for timeframe closes' })).toBeChecked();

  // The info tooltip: TradingView's text, announced from the select, opened by keyboard focus,
  // closed by Escape without closing the dialog.
  await expect(bandsMode).toHaveAccessibleDescription(BANDS_MODE_TOOLTIP);
  const info = settings.getByRole('button', { name: 'About Bands Calculation Mode', exact: true });
  await info.focus();
  await expect(page.getByRole('tooltip')).toHaveText(BANDS_MODE_TOOLTIP);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(settings).toBeVisible();
  // A click focuses the button and opens it in the same gesture, then pins it past the pointer
  // leaving (a tap does the same); a second click unpins it.
  const timeframeInfo = settings.getByRole('button', { name: 'About Timeframe', exact: true });
  await timeframeInfo.click();
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toHaveText(TIMEFRAME_TOOLTIP);
  await timeframeInfo.click();
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  // Style lists only what the Inputs produce.
  await settings.getByRole('tab', { name: 'Style', exact: true }).click();
  expect(await styleRowLabels(settings)).toEqual([
    'VWAP',
    'Upper Band #1',
    'Lower Band #1',
    'Bands Fill #1',
  ]);
  await expect(settings.getByLabel('VWAP color', { exact: true })).toHaveValue('#2962ff');
  await expect(settings.getByLabel('Upper Band #1 color', { exact: true })).toHaveValue('#4caf50');
  await expect(
    settings.getByRole('button', { name: 'VWAP line style', exact: true }),
  ).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Bands Fill #1 line style' })).toHaveCount(0);

  // Anchor Period Year: the status line reads "VWAP Year" with VWAP and band #1.
  await settings.getByRole('tab', { name: 'Inputs', exact: true }).click();
  await anchor.selectOption('year');
  await expect(legend.locator('.indicator-legend-title')).toHaveText('VWAP Year');
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(3);

  // Bands #2 and #3 on: their multipliers enable and their Style rows appear in TradingView order.
  await settings.getByRole('checkbox', { name: 'Bands Multiplier #2', exact: true }).check();
  await settings.getByRole('checkbox', { name: 'Bands Multiplier #3', exact: true }).check();
  const secondMultiplier = settings.getByRole('spinbutton', { name: 'Bands Multiplier #2 value' });
  await expect(secondMultiplier).toBeEnabled();
  // 0.5 is only the stepper's increment; any value from 0 applies.
  await secondMultiplier.fill('0.3');
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(7);
  await settings.getByRole('tab', { name: 'Style', exact: true }).click();
  expect(await styleRowLabels(settings)).toEqual(ALL_BANDS_STYLE_ROWS);
  await expect(settings.getByLabel('Bands Fill #3 color', { exact: true })).toHaveValue('#089981');
  await settings.getByRole('checkbox', { name: 'Lower Band #2', exact: true }).uncheck();
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(6);

  // Band #3 off again removes its rows and plots.
  await settings.getByRole('tab', { name: 'Inputs', exact: true }).click();
  await settings.getByRole('checkbox', { name: 'Bands Multiplier #3', exact: true }).uncheck();
  await expect(
    settings.getByRole('spinbutton', { name: 'Bands Multiplier #3 value' }),
  ).toBeDisabled();
  await settings.getByRole('tab', { name: 'Style', exact: true }).click();
  expect(await styleRowLabels(settings)).toEqual([
    'VWAP',
    'Upper Band #1',
    'Lower Band #1',
    'Upper Band #2',
    'Lower Band #2',
    'Bands Fill #1',
    'Bands Fill #2',
  ]);
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(4);
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await expect(settings).toHaveCount(0);

  await expect
    .poll(async () => {
      const stored = (await storedVwapIndicators(page))[0]?.settings;
      return {
        vwapAnchor: stored?.vwapAnchor,
        isVwapBand2Enabled: stored?.isVwapBand2Enabled,
        vwapBand2Multiplier: stored?.vwapBand2Multiplier,
        isVwapBand3Enabled: stored?.isVwapBand3Enabled,
        lineVisibility: stored?.lineVisibility,
      };
    })
    .toEqual({
      vwapAnchor: 'year',
      isVwapBand2Enabled: true,
      vwapBand2Multiplier: 0.3,
      isVwapBand3Enabled: false,
      lineVisibility: { lowerBand2: false },
    });

  await page.reload();
  await expect(
    page.getByRole('button', { name: 'Indicators, 3 active', exact: true }),
  ).toBeVisible();
  await expect(legend.locator('.indicator-legend-title')).toHaveText('VWAP Year');
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(4);
  settings = await openVwapSettings(page, legend);
  await expect(settings.getByLabel('Anchor Period', { exact: true })).toHaveValue('year');
  await expect(settings.getByRole('spinbutton', { name: 'Bands Multiplier #2 value' })).toHaveValue(
    '0.3',
  );
  await settings.getByRole('tab', { name: 'Style', exact: true }).click();
  await expect(
    settings.getByRole('checkbox', { name: 'Lower Band #2', exact: true }),
  ).not.toBeChecked();
  await expect(
    settings.getByRole('checkbox', { name: 'Upper Band #2', exact: true }),
  ).toBeChecked();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();

  // A crypto chart has no corporate events, so no event anchor asks for them.
  expect(eventRequests).toEqual([]);
  expect(errors).toEqual([]);
});

test('VWAP is not a singleton, and an event anchor on a crypto chart fetches nothing', async ({
  page,
}) => {
  const { errors, eventRequests } = await installMocks(page);
  await page.goto('/');
  await addVwap(page, 2);
  await addVwap(page, 3);
  await expect(vwapLegendRows(page)).toHaveCount(2);
  await expect.poll(async () => (await storedVwapIndicators(page)).length).toBe(2);

  const settings = await openVwapSettings(page, vwapLegendRows(page).nth(1));
  await settings.getByLabel('Anchor Period', { exact: true }).selectOption('earnings');
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await expect(vwapLegendRows(page).nth(1).locator('.indicator-legend-title')).toHaveText(
    'VWAP Earnings',
  );
  // Without events the VWAP accumulates from the first bar, as Pine does: still three values.
  await expect(vwapLegendRows(page).nth(1).locator('.indicator-legend-value')).toHaveCount(3);
  await expect(vwapLegendRows(page).first().locator('.indicator-legend-title')).toHaveText(
    'VWAP Session',
  );
  expect(eventRequests).toEqual([]);
  expect(errors).toEqual([]);
});

test('VWAP Hide on 1D or Above blanks the values on a 1D chart', async ({ page }) => {
  const { errors } = await installMocks(page);
  await page.goto('/');
  await addVwap(page, 2);
  const legend = vwapLegendRows(page).first();
  await expect(legend.locator('.indicator-legend-value').first()).not.toHaveText('-');
  const settings = await openVwapSettings(page, legend);
  await settings.getByRole('checkbox', { name: 'Hide VWAP on 1D or Above' }).check();
  await expect(legend.locator('.indicator-legend-value')).toHaveText(['-', '-', '-']);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  // Cancel restores the settings from when the dialog opened.
  await expect(legend.locator('.indicator-legend-value').first()).not.toHaveText('-');
  expect(errors).toEqual([]);
});

test('VWAP on a stock with the Earnings anchor fetches its events once and restarts on them', async ({
  page,
}) => {
  const { errors, eventRequests } = await installMocks(page);
  await page.goto('/?symbol=STOCK%3ANVDA');
  await expect(page.getByLabel(/ OHLC legend pane /)).toBeVisible();
  await addVwap(page, 2);
  const legend = vwapLegendRows(page).first();
  await expect(legend.locator('.indicator-legend-value')).toHaveCount(3);
  // Session is a calendar anchor: no events are requested for it.
  expect(eventRequests).toEqual([]);

  const settings = await openVwapSettings(page, legend);
  await settings.getByLabel('Anchor Period', { exact: true }).selectOption('earnings');
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await expect(legend.locator('.indicator-legend-title')).toHaveText('VWAP Earnings');
  const latestVwap = expectedEarningsVwap().toFixed(2);
  await expect(legend.locator('.indicator-legend-value').first()).toHaveText(latestVwap);
  expect(eventRequests).toEqual(['?symbol=STOCK%3ANVDA']);

  // Offset moves where values are drawn. With no crosshair the legend still shows the latest
  // computed value, as TradingView's does, not the one drawn on the last bar.
  for (const offset of ['5', '-5']) {
    const offsetSettings = await openVwapSettings(page, legend);
    await offsetSettings.getByLabel('Offset', { exact: true }).fill(offset);
    await offsetSettings.getByRole('button', { name: 'Ok', exact: true }).click();
    await page.mouse.move(0, 0);
    await expect(legend.locator('.indicator-legend-value').first()).toHaveText(latestVwap);
  }
  expect(errors).toEqual([]);
});

for (const [firstAnswer, answerLabel] of [
  [
    {
      status: 200,
      json: {
        symbol: 'STOCK:NVDA',
        timeZone: 'America/New_York',
        earnings: [],
        dividends: [],
        splits: [],
        unavailable: ['earnings'],
      },
    },
    'a partial answer',
  ],
  [{ status: 502, json: { error: 'Corporate events are temporarily unavailable.' } }, 'a 502'],
] as const) {
  test(`VWAP events after ${answerLabel} are asked again and then anchor the VWAP`, async ({
    page,
  }) => {
    await page.clock.install();
    const { errors, eventRequests } = await installMocks(page, (symbol, requestIndex) =>
      requestIndex === 0 ? firstAnswer : completeStockEvents(symbol),
    );
    // A 502 is the route answering; the browser still logs it as a failed resource.
    const isExpectedFailure = (message: string) =>
      firstAnswer.status !== 200 && message.includes('502');
    await page.goto('/?symbol=STOCK%3ANVDA');
    await expect(page.getByLabel(/ OHLC legend pane /)).toBeVisible();
    await addVwap(page, 2);
    const legend = vwapLegendRows(page).first();
    const settings = await openVwapSettings(page, legend);
    await settings.getByLabel('Anchor Period', { exact: true }).selectOption('earnings');
    await settings.getByRole('button', { name: 'Ok', exact: true }).click();
    await page.mouse.move(0, 0);

    // No confirmed earnings yet: the VWAP accumulates from the first bar.
    await expect.poll(() => eventRequests.length).toBe(1);
    await expect(legend.locator('.indicator-legend-value').first()).toHaveText(
      expectedEarningsVwap(null).toFixed(2),
    );

    await page.clock.fastForward(EVENTS_RETRY_DELAY_MS + 1_000);
    await expect.poll(() => eventRequests.length).toBe(2);
    await expect(legend.locator('.indicator-legend-value').first()).toHaveText(
      expectedEarningsVwap().toFixed(2),
    );
    // Complete now: no third request.
    await page.clock.fastForward(EVENTS_RETRY_DELAY_MS * 20);
    expect(eventRequests).toEqual(['?symbol=STOCK%3ANVDA', '?symbol=STOCK%3ANVDA']);
    expect(errors.filter((message) => !isExpectedFailure(message))).toEqual([]);
  });
}

test('a pinned info tooltip stays 6px from its button while the dialog body scrolls', async ({
  page,
}) => {
  // Short enough that the Inputs tab scrolls under the dialog's height cap.
  await page.setViewportSize({ width: 1280, height: 600 });
  const { errors } = await installMocks(page);
  await page.goto('/');
  await addVwap(page, 2);
  const settings = await openVwapSettings(page, vwapLegendRows(page).first());
  const body = settings.locator('.indicator-settings-dialog-body');
  await expect(settings.getByLabel('Wait for timeframe closes')).toBeAttached();
  expect(
    await body.evaluate((element) => element.scrollHeight - element.clientHeight),
  ).toBeGreaterThan(80);

  const info = settings.getByRole('button', { name: 'About Bands Calculation Mode', exact: true });
  await info.click();
  await page.mouse.move(0, 0);
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeVisible();
  const gapToButton = async () => {
    const [buttonBox, tooltipBox] = await Promise.all([info.boundingBox(), tooltip.boundingBox()]);
    if (!buttonBox || !tooltipBox) return Number.NaN;
    const buttonBottom = buttonBox.y + buttonBox.height;
    // Below the button, or above it when the viewport has no room below.
    return tooltipBox.y >= buttonBottom
      ? tooltipBox.y - buttonBottom
      : buttonBox.y - (tooltipBox.y + tooltipBox.height);
  };
  expect(await gapToButton()).toBeCloseTo(6, 0);
  const tooltipTopBefore = (await tooltip.boundingBox())?.y ?? 0;

  await body.evaluate((element) => {
    element.scrollTop += 80;
  });
  await expect
    .poll(async () => (await tooltip.boundingBox())?.y ?? 0)
    .toBeLessThan(tooltipTopBefore - 40);
  await expect(tooltip).toBeVisible();
  expect(await gapToButton()).toBeCloseTo(6, 0);
  expect(errors).toEqual([]);
});

import { expect, test, type Locator, type Page } from '@playwright/test';
import { GUEST_LAYOUT_STORAGE_KEY, TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';
import { buildTestSession, E2E_BASE_URL, signInAsTestUser } from './support/session';

const createMockKlines = (count = 180) => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: count }, (_unused, index) => {
    const open = 100 + Math.sin(index / 8) * 6 + index * 0.08;
    const close = open + Math.cos(index / 5) * 2;
    const high = Math.max(open, close) + 1.25;
    const low = Math.min(open, close) - 1.1;
    const volume = 15_000 + index * 35;

    return [
      start + index * 60_000,
      open.toFixed(2),
      high.toFixed(2),
      low.toFixed(2),
      close.toFixed(2),
      volume.toFixed(2),
    ];
  });
};

const createMockDailyHistory = () => {
  const start = Date.UTC(2020, 0, 1, 0, 0, 0);

  return Array.from({ length: 2400 }, (_unused, index) => {
    const open = 100 + Math.sin(index / 30) * 12 + index * 0.04;
    const close = open + Math.cos(index / 17) * 3;
    const high = Math.max(open, close) + 2;
    const low = Math.min(open, close) - 2;
    const volume = 20_000 + index * 20;

    return [
      start + index * 86_400_000,
      open.toFixed(2),
      high.toFixed(2),
      low.toFixed(2),
      close.toFixed(2),
      volume.toFixed(2),
    ];
  });
};

const createMockTickers = () => ({
  tickers: [
    { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
    { symbol: 'SOLUSDT', base: 'SOL', quote: 'USDT' },
    { symbol: 'ETHBTC', base: 'ETH', quote: 'BTC' },
  ],
});

const installMarketMocks = async (page: Page, getKlines = (_requestUrl: URL) => createMockKlines()) => {
  await page.addInitScript(() => {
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
        window.setTimeout(() => {
          this.readyState = MockWebSocket.OPEN;
          this.onopen?.(new Event('open'));
        }, 0);
      }

      addEventListener() {}

      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.(new Event('close'));
      }

      removeEventListener() {}

      send() {}
    }

    Object.assign(window, { WebSocket: MockWebSocket });
  });

  await page.route((url) => url.pathname === '/api/binance/tickers', async (route) => {
    await route.fulfill({
      body: JSON.stringify(createMockTickers()),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route((url) => url.pathname === '/api/binance', async (route) => {
    await route.fulfill({
      body: JSON.stringify(getKlines(new URL(route.request().url()))),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({
      body: '',
      contentType: 'application/javascript',
      status: 200,
    });
  });
};

const openApp = async (page: Page) => {
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
};

const getReadyCanvasBox = async (page: Page) => {
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await expect
    .poll(async () => canvas.evaluate((node: HTMLCanvasElement) => node.width > 0 && node.height > 0))
    .toBe(true);

  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  return { box: box!, canvas };
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactAccessibleName = (value: string) => new RegExp(`^${escapeRegExp(value)}$`);

interface IndicatorSettingsAuditItem {
  menuName?: string;
  settingsName: string;
  expectedLabels: readonly string[];
  defaultActive?: boolean;
}

const setColorInputValue = async (locator: Locator, value: string) => {
  await locator.evaluate((input, nextValue) => {
    const colorInput = input as HTMLInputElement;
    // Assign through the prototype setter: React installs a value tracker on the
    // element instance, and writing `.value` directly marks the new value as
    // already-seen, which suppresses the synthetic change event.
    const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (nativeValueSetter) {
      nativeValueSetter.call(colorInput, nextValue);
    } else {
      colorInput.value = nextValue;
    }
    colorInput.dispatchEvent(new Event('input', { bubbles: true }));
    colorInput.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
};

// Most rows nest their control in the label; VWAP's rows pair a `for` label with a sibling
// control, as its three-column Inputs grid needs.
const settingControlByLabel = (settings: Locator, label: string) =>
  settings
    .locator('label', { hasText: label })
    .locator('input, select')
    .or(settings.getByLabel(label, { exact: true }))
    .first();

const INDICATOR_SETTINGS_AUDIT: readonly IndicatorSettingsAuditItem[] = [
  {
    settingsName: 'Volume',
    expectedLabels: ['Up color', 'Down color'],
    defaultActive: true,
  },
  {
    settingsName: 'Moving Average Simple',
    expectedLabels: ['Color', 'Length', 'Source'],
    defaultActive: true,
  },
  {
    menuName: 'Moving Average Exponential Exponential moving average EMA',
    settingsName: 'Moving Average Exponential',
    expectedLabels: ['Color', 'Length', 'Source'],
  },
  {
    menuName: 'Moving Average Weighted Weighted moving average WMA',
    settingsName: 'Moving Average Weighted',
    expectedLabels: ['Color', 'Length', 'Source'],
  },
  {
    menuName: 'Bollinger Bands SMA envelope with standard deviation bands BB',
    settingsName: 'Bollinger Bands',
    expectedLabels: ['Basis color', 'Upper color', 'Lower color', 'Fill color', 'Length', 'Source', 'StdDev'],
  },
  {
    menuName: 'VWAP Anchored volume weighted average price with bands VWAP',
    settingsName: 'VWAP',
    expectedLabels: [
      'Hide VWAP on 1D or Above',
      'Anchor Period',
      'Source',
      'Offset',
      'Bands Calculation Mode',
      'Bands Multiplier #1',
      'Timeframe',
      'Wait for timeframe closes',
    ],
  },
  {
    menuName: 'Donchian Channels High and low price channels DC',
    settingsName: 'Donchian Channels',
    expectedLabels: ['Upper color', 'Lower color', 'Basis color', 'Fill color', 'Length'],
  },
  {
    menuName: 'Relative Strength Index Momentum oscillator RSI',
    settingsName: 'Relative Strength Index',
    expectedLabels: ['Color', 'Length', 'Source'],
  },
  {
    menuName: 'MACD Moving average convergence divergence MACD',
    settingsName: 'MACD',
    expectedLabels: [
      'MACD color',
      'Signal color',
      'Histogram positive',
      'Histogram negative',
      'Source',
      'Fast length',
      'Slow length',
      'Signal smoothing',
      'Oscillator MA type',
      'Signal line MA type',
    ],
  },
  {
    menuName: 'Stochastic Stochastic oscillator Stoch',
    settingsName: 'Stochastic',
    expectedLabels: ['%K color', '%D color', '%K length', '%K smoothing', '%D smoothing'],
  },
  {
    menuName: 'Momentum Close price momentum Mom',
    settingsName: 'Momentum',
    expectedLabels: ['Color', 'Length', 'Source'],
  },
  {
    menuName: 'Average True Range Average true range volatility ATR',
    settingsName: 'Average True Range',
    expectedLabels: ['Color', 'Length', 'Smoothing'],
  },
  {
    menuName: 'Supertrend ATR trailing stop trend line Supertrend',
    settingsName: 'Supertrend',
    expectedLabels: ['Up Trend', 'Down Trend', 'ATR Length', 'Factor'],
  },
  {
    menuName: 'Ichimoku Cloud Cloud with conversion, base, and spans Ichimoku',
    settingsName: 'Ichimoku Cloud',
    expectedLabels: [
      'Conversion line',
      'Base line',
      'Lagging span',
      'Lead 1',
      'Lead 2',
      'Conversion line length',
      'Base line length',
      'Leading span B length',
      'Displacement',
    ],
  },
  {
    menuName: 'Average Directional Index Trend strength from directional movement ADX',
    settingsName: 'Average Directional Index',
    expectedLabels: ['Color', 'ADX smoothing', 'DI length'],
  },
  {
    menuName: 'Commodity Channel Index Deviation from typical price average CCI',
    settingsName: 'Commodity Channel Index',
    expectedLabels: ['Color', 'Length', 'Source'],
  },
  {
    menuName: 'Parabolic SAR Stop and reverse trailing dots SAR',
    settingsName: 'Parabolic SAR',
    expectedLabels: ['Color', 'Start', 'Increment', 'Max value'],
  },
  {
    menuName: 'Stochastic RSI Stochastic applied to RSI values Stoch RSI',
    settingsName: 'Stochastic RSI',
    expectedLabels: ['%K color', '%D color', 'Stochastic length', 'RSI length', '%K smoothing', '%D smoothing'],
  },
];

const addAllMissingAuditIndicators = async (page: Page) => {
  await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
  const indicatorsMenu = page.locator('#indicators-menu');
  await expect(indicatorsMenu).toBeVisible();

  let added = 0;
  for (const indicator of INDICATOR_SETTINGS_AUDIT) {
    if (indicator.defaultActive || !indicator.menuName) continue;

    await indicatorsMenu.getByRole('menuitemcheckbox', { name: indicator.menuName }).click();
    added += 1;
  }

  await expect(page.getByRole('button', { name: `Indicators, ${2 + added} active` })).toBeVisible();
  await page.keyboard.press('Escape');
};

test.describe('signed-out chart access', () => {
  test('renders the Google Analytics page tag', async ({ page }) => {
    await openApp(page);

    await expect
      .poll(async () =>
        page.evaluate(() =>
          Boolean(
            document.querySelector('script[src="https://www.googletagmanager.com/gtag/js?id=G-HW6ZYLMS7C"]') &&
              document.querySelector('script#google-analytics')
          )
        )
      )
      .toBe(true);

    const analyticsState = await page.evaluate(() => {
      const gtagScript = document.querySelector<HTMLScriptElement>(
        'script[src="https://www.googletagmanager.com/gtag/js?id=G-HW6ZYLMS7C"]'
      );
      const initScript = document.querySelector<HTMLScriptElement>('script#google-analytics');
      const analyticsWindow = window as Window & {
        dataLayer?: unknown[];
        gtag?: unknown;
      };

      return {
        gtagScriptStrategy: gtagScript?.dataset.nscript,
        initScriptStrategy: initScript?.dataset.nscript,
        initScriptText: initScript?.textContent ?? '',
        dataLayerEvents: analyticsWindow.dataLayer?.length ?? 0,
        hasGtagFunction: typeof analyticsWindow.gtag === 'function',
      };
    });

    expect(analyticsState.gtagScriptStrategy).toBe('afterInteractive');
    expect(analyticsState.initScriptStrategy).toBe('afterInteractive');
    expect(analyticsState.initScriptText).toContain("gtag('config', 'G-HW6ZYLMS7C')");
    expect(analyticsState.dataLayerEvents).toBeGreaterThanOrEqual(2);
    expect(analyticsState.hasGtagFunction).toBe(true);
  });

  test('seeds the first-run Default chart layout', async ({ page }) => {
    await openApp(page);

    await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByRole('button', { name: 'Timeframe' })).toContainText('1D');
    await expect(page.locator('canvas.chart-canvas')).toHaveAttribute('aria-label', 'BTC/USDT 1d chart pane 1');
    await expect
      .poll(() =>
        page.evaluate((storageKey) => {
          const snapshot = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
          const layouts = snapshot.layouts ?? [];
          const firstLayout = Array.isArray(layouts) ? layouts[0] : null;

          return {
            layoutCount: Array.isArray(layouts) ? layouts.length : -1,
            firstLayout: firstLayout
              ? {
                  chartStyle: firstLayout.chartStyle,
                  id: firstLayout.id,
                  name: firstLayout.name,
                  paneSymbol: firstLayout.panes?.[0]?.symbol ?? null,
                  paneTimeframe: firstLayout.panes?.[0]?.timeframe ?? null,
                  selectedLayoutId: firstLayout.selectedLayoutId,
                  theme: firstLayout.theme,
                }
              : null,
          };
        }, GUEST_LAYOUT_STORAGE_KEY),
      )
      .toEqual({
        layoutCount: 1,
        firstLayout: {
          chartStyle: 'candles',
          id: 'layout-default',
          name: 'Default',
          paneSymbol: 'BTCUSDT',
          paneTimeframe: '1d',
          selectedLayoutId: '1-single',
          theme: 'light',
        },
      });
  });

  test('opens small and full candle sets at four-fifths of the chart', async ({ page }) => {
    let mockedCandleCount = 1;
    await installMarketMocks(page, () => createMockKlines(mockedCandleCount));

    for (const candleCount of [1, 10, 1000]) {
      mockedCandleCount = candleCount;
      await page.goto('/');

      const canvas = page.locator('canvas.chart-canvas').first();
      await expect
        .poll(() =>
          canvas.evaluate((node, expectedCandleCount) => {
            const renderedCandleCount = Number(node.dataset.candleCount);
            const viewStart = Number(node.dataset.viewStart);
            const viewEnd = Number(node.dataset.viewEnd);
            const visibleBars = viewEnd - viewStart;

            if (
              renderedCandleCount !== expectedCandleCount ||
              !Number.isFinite(visibleBars) ||
              visibleBars <= 0
            ) {
              return null;
            }

            return (renderedCandleCount - 0.5 - viewStart) / visibleBars;
          }, candleCount)
        )
        .toBeCloseTo(0.8, 2);
    }
  });

  test('keeps a visible latest candle fixed while wheel zooming', async ({ page }) => {
    const candleCount = 180;
    await installMarketMocks(page, () => createMockKlines(candleCount));
    await page.goto('/');

    const canvas = page.locator('canvas.chart-canvas').first();
    const readTimeScale = () =>
      canvas.evaluate((node, expectedCandleCount) => {
        const renderedCandleCount = Number(node.dataset.candleCount);
        const viewStart = Number(node.dataset.viewStart);
        const viewEnd = Number(node.dataset.viewEnd);
        const visibleBars = viewEnd - viewStart;

        if (
          renderedCandleCount !== expectedCandleCount ||
          !Number.isFinite(visibleBars) ||
          visibleBars <= 0
        ) {
          return null;
        }

        return {
          latestPosition: (renderedCandleCount - 0.5 - viewStart) / visibleBars,
          visibleBars,
        };
      }, candleCount);

    await expect.poll(readTimeScale).not.toBeNull();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;
    const latestPositionDriftPx = async (expectedPosition: number) => {
      const timeScale = await readTimeScale();
      return timeScale
        ? Math.abs(timeScale.latestPosition - expectedPosition) * box.width
        : Number.POSITIVE_INFINITY;
    };

    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.wheel(box.width * 0.25, 0);
    await expect.poll(async () => (await readTimeScale())?.latestPosition ?? 1).toBeLessThan(0.65);

    const panned = await readTimeScale();
    expect(panned).not.toBeNull();
    if (!panned) return;

    await page.mouse.wheel(0, -300);
    await expect
      .poll(async () => (await readTimeScale())?.visibleBars ?? panned.visibleBars)
      .toBeLessThan(panned.visibleBars);
    await expect.poll(() => latestPositionDriftPx(panned.latestPosition)).toBeLessThan(0.5);

    const zoomedIn = await readTimeScale();
    expect(zoomedIn).not.toBeNull();
    if (!zoomedIn) return;

    await page.mouse.wheel(0, 300);
    await expect
      .poll(async () => (await readTimeScale())?.visibleBars ?? zoomedIn.visibleBars)
      .toBeGreaterThan(zoomedIn.visibleBars);
    await expect.poll(() => latestPositionDriftPx(panned.latestPosition)).toBeLessThan(0.5);
  });

  test('matches TradingView right-axis color and regular weight in both themes', async ({ page }) => {
    await openApp(page);

    const canvas = page.locator('canvas.chart-canvas').first();
    const readPriceScaleTypography = () =>
      canvas.evaluate((node) => ({
        lastPriceFillColor: node.dataset.priceScaleLastPriceFillColor,
        lastPriceFontWeight: node.dataset.priceScaleLastPriceFontWeight,
        lastPriceTextColor: node.dataset.priceScaleLastPriceTextColor,
        tickFontWeight: node.dataset.priceScaleTickFontWeight,
        tickTextColor: node.dataset.priceScaleTickTextColor,
      }));

    await expect.poll(readPriceScaleTypography).toMatchObject({
      lastPriceFontWeight: '400',
      lastPriceTextColor: '#FFFFFF',
      tickFontWeight: '400',
      tickTextColor: '#0F0F0F',
    });
    const lightTypography = await readPriceScaleTypography();
    expect(['#089981', '#f23645']).toContain(lightTypography.lastPriceFillColor);

    await page.evaluate((storageKey) => {
      const snapshot = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
      const layouts = snapshot.layouts ?? [];
      const activeLayoutId = snapshot.activeId;
      const layout = Array.isArray(layouts)
        ? (layouts.find((item: { id?: string }) => item.id === activeLayoutId) ?? layouts[0])
        : null;
      if (!layout) throw new Error('Expected a seeded chart layout.');

      layout.theme = 'dark';
      window.localStorage.setItem(storageKey, JSON.stringify({ layouts, activeId: layout.id }));
    }, GUEST_LAYOUT_STORAGE_KEY);

    await page.reload();
    await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', 'dark');
    await expect.poll(readPriceScaleTypography).toEqual({
      lastPriceFillColor: lightTypography.lastPriceFillColor,
      lastPriceFontWeight: '400',
      lastPriceTextColor: '#FFFFFF',
      tickFontWeight: '400',
      tickTextColor: '#B8B8B8',
    });
  });

  test('navigates the active chart pane with TradingView-style controls', async ({ page }) => {
    await openApp(page);

    const { box, canvas } = await getReadyCanvasBox(page);
    const controls = page.getByRole('toolbar', { name: 'Chart navigation for pane 1' });
    const controlsTrigger = page.locator('.chart-navigation-controls-trigger');
    const readViewRange = async () =>
      canvas.evaluate((node) => ({
        endIndex: Number(node.dataset.viewEnd),
        startIndex: Number(node.dataset.viewStart),
      }));
    const readScaleState = async () =>
      canvas.evaluate((node) => ({
        auto: node.dataset.priceScaleAuto === 'true',
        locked: node.dataset.priceToBarRatioLocked === 'true',
        manual: node.dataset.manualPriceScale === 'true',
        maxPrice: Number(node.dataset.priceMax),
        minPrice: Number(node.dataset.priceMin),
        ratio: Number(node.dataset.priceToBarRatio),
      }));
    const readControlsBottomOffset = async () =>
      controls.evaluate((node) => {
        const stack = node.closest<HTMLElement>('.chart-pane-stack');
        if (!stack) throw new Error('Chart navigation controls must be inside the pane stack.');

        return Math.round(stack.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom);
      });

    await expect(controls).toHaveCSS('opacity', '0');
    await expect(controlsTrigger).toHaveCount(1);
    await canvas.hover();
    await expect(controls).toHaveCSS('opacity', '0');
    await controlsTrigger.hover({ force: true });
    await expect(controls).toHaveCSS('opacity', '1');
    // 32px above the 38px time scale: TradingView's spot, clear of the earnings markers.
    await expect.poll(readControlsBottomOffset).toBe(70);

    // The trigger band is layered over the pane canvas. While it was hit-testable it swallowed
    // every mousemove inside it, so the crosshair and the time-scale drag both died in the bottom
    // strip of the pane -- a quarter of the plot on a short oscillator pane like MACD. Revealing
    // the controls must never cost the canvas underneath its pointer.
    const readCrosshairIndex = () => canvas.getAttribute('data-crosshair-index');
    const bandY = box.y + box.height - 50;
    await page.mouse.move(box.x + box.width * 0.4, bandY);
    await expect(controls).toHaveCSS('opacity', '1');
    await expect(canvas).toHaveAttribute('data-pointer-area', 'plot');
    const bandCrosshairIndex = await readCrosshairIndex();
    expect(bandCrosshairIndex).not.toBeNull();
    await page.mouse.move(box.x + box.width * 0.7, bandY);
    await expect.poll(readCrosshairIndex).not.toBe(bandCrosshairIndex);

    const initialRange = await readViewRange();
    const initialVisibleBars = initialRange.endIndex - initialRange.startIndex;

    await controls.getByRole('button', { name: 'Zoom in' }).click();
    await expect
      .poll(async () => {
        const range = await readViewRange();
        return range.endIndex - range.startIndex;
      })
      .toBeLessThan(initialVisibleBars);

    const zoomedRange = await readViewRange();
    await controls.getByRole('button', { name: 'Scroll to the left' }).click();
    await expect.poll(async () => (await readViewRange()).startIndex).toBeLessThan(zoomedRange.startIndex);

    const scrolledLeftRange = await readViewRange();
    await controls.getByRole('button', { name: 'Scroll to the right' }).click();
    await expect.poll(async () => (await readViewRange()).startIndex).toBeGreaterThan(scrolledLeftRange.startIndex);

    await controls.getByRole('button', { name: 'Reset chart view' }).click();
    await expect.poll(readViewRange).toEqual(initialRange);

    const dragTimeline = async (fromRatio: number, toRatio: number) => {
      const y = box.y + box.height * 0.45;
      const startX = box.x + box.width * fromRatio;
      const endX = box.x + box.width * toRatio;
      await canvas.dispatchEvent('mousedown', { button: 0, buttons: 1, clientX: startX, clientY: y });
      await canvas.dispatchEvent('mousemove', { button: 0, buttons: 1, clientX: endX, clientY: y });
      await canvas.dispatchEvent('mouseup', { button: 0, buttons: 0, clientX: endX, clientY: y });
    };

    const mockCandleCount = 180;
    const formerMaxFutureBars = 120;
    const formerFutureBoundary = mockCandleCount + formerMaxFutureBars - initialVisibleBars;
    await dragTimeline(0.86, 0.08);
    await expect.poll(async () => (await readViewRange()).startIndex).toBeGreaterThan(formerFutureBoundary);

    await controls.getByRole('button', { name: 'Reset chart view' }).click();
    await expect.poll(readViewRange).toEqual(initialRange);
    await dragTimeline(0.08, 0.86);
    await expect.poll(async () => (await readViewRange()).startIndex).toBeLessThan(0);

    await controls.getByRole('button', { name: 'Reset chart view' }).click();
    await expect.poll(readViewRange).toEqual(initialRange);

    const scaleSettingsTrigger = page.getByRole('button', { name: 'Price scale settings' });
    const scaleSettingsMenu = page.getByRole('menu', { name: 'Price scale settings for pane 1' });
    const autoScaleItem = page.getByRole('menuitemcheckbox', { name: 'Auto (fits data to screen)' });
    const ratioLockItem = page.getByRole('menuitemcheckbox', { name: 'Lock price to bar ratio' });

    await expect.poll(readScaleState).toMatchObject({ auto: true, locked: false, manual: false });
    await scaleSettingsTrigger.click();
    await expect(scaleSettingsMenu).toBeVisible();
    await expect(autoScaleItem).toHaveAttribute('aria-checked', 'true');
    await expect(ratioLockItem).toHaveAttribute('aria-checked', 'false');

    await ratioLockItem.click();
    await expect(scaleSettingsMenu).toBeHidden();
    await expect.poll(readScaleState).toMatchObject({ auto: false, locked: true, manual: true });
    const lockedScale = await readScaleState();
    expect(lockedScale.ratio).toBeGreaterThan(0);

    await controlsTrigger.hover({ force: true });
    await controls.getByRole('button', { name: 'Zoom in' }).click();
    await expect
      .poll(async () => {
        const range = await readViewRange();
        const scale = await readScaleState();
        return (scale.maxPrice - scale.minPrice) / (range.endIndex - range.startIndex);
      })
      .toBeCloseTo(lockedScale.ratio, 2);

    await scaleSettingsTrigger.click();
    await expect(autoScaleItem).toBeDisabled();
    await expect(autoScaleItem).toHaveAttribute('aria-checked', 'false');
    await expect(ratioLockItem).toHaveAttribute('aria-checked', 'true');

    await ratioLockItem.click();
    await expect.poll(readScaleState).toMatchObject({ auto: false, locked: false, manual: true });
    await scaleSettingsTrigger.click();
    await expect(autoScaleItem).toBeEnabled();
    await expect(autoScaleItem).toHaveAttribute('aria-checked', 'false');
    await autoScaleItem.click();
    await expect.poll(readScaleState).toMatchObject({ auto: true, locked: false, manual: false });

    await scaleSettingsTrigger.click();
    await page.keyboard.press('Escape');
    await expect(scaleSettingsMenu).toBeHidden();
  });

  test('switches between TradingView-style price scale modes', async ({ page }) => {
    await openApp(page);

    const { box, canvas } = await getReadyCanvasBox(page);
    const scaleSettings = page.locator('[data-chart-scale-settings="true"]');
    const scaleSettingsTrigger = page.getByRole('button', { name: 'Price scale settings' });
    const scaleSettingsMenu = page.getByRole('menu', { name: 'Price scale settings for pane 1' });
    const widgetPanel = page.locator('.wb-container');
    const ratioLockItem = scaleSettingsMenu.getByRole('menuitemcheckbox', {
      name: 'Lock price to bar ratio',
    });
    const modeNames = ['Regular', 'Percent', 'Indexed to 100', 'Logarithmic'] as const;
    const modeItem = (name: (typeof modeNames)[number]) =>
      scaleSettingsMenu.getByRole('menuitemradio', { name, exact: true });
    const readScaleState = async () =>
      canvas.evaluate((node) => ({
        auto: node.dataset.priceScaleAuto === 'true',
        base: Number(node.dataset.priceScaleBase),
        currentLabel: node.dataset.priceScaleCurrentLabel ?? '',
        currentPriceY: Number(node.dataset.currentPriceY),
        currentValue: Number(node.dataset.priceScaleCurrentValue),
        locked: node.dataset.priceToBarRatioLocked === 'true',
        manual: node.dataset.manualPriceScale === 'true',
        max: Number(node.dataset.priceScaleMax),
        min: Number(node.dataset.priceScaleMin),
        mode: node.dataset.priceScaleMode,
        viewStart: Number(node.dataset.viewStart),
      }));
    const waitForMode = async (mode: string) => {
      await expect.poll(async () => (await readScaleState()).mode).toBe(mode);
      await expect
        .poll(async () => {
          const state = await readScaleState();
          return (
            [state.base, state.currentPriceY, state.currentValue, state.min, state.max, state.viewStart].every(
              Number.isFinite
            ) &&
            state.max > state.min
          );
        })
        .toBe(true);
      return readScaleState();
    };
    const openScaleSettings = async () => {
      await scaleSettingsTrigger.click();
      await expect(scaleSettingsMenu).toBeVisible();
    };
    const expectSelectedMode = async (selectedMode: (typeof modeNames)[number]) => {
      for (const modeName of modeNames) {
        await expect(modeItem(modeName)).toHaveAttribute(
          'aria-checked',
          modeName === selectedMode ? 'true' : 'false'
        );
      }
    };

    await page.mouse.move(box.x + box.width * 0.37, box.y + box.height * 0.5);
    // Pan a fraction of a bar so the left edge cuts a candle (wheel zoom keeps integer slots).
    await page.mouse.wheel(37, 0);
    await expect
      .poll(async () => {
        const { viewStart } = await readScaleState();
        return Math.abs(viewStart - Math.round(viewStart)) > 0.01;
      })
      .toBe(true);

    const initialRegularState = await waitForMode('regular');
    await expect
      .poll(async () => {
        const state = await readScaleState();
        const baselineClose = createMockKlines()[Math.floor(state.viewStart)]?.[4];
        return baselineClose === undefined ? Number.NaN : state.base - Number(baselineClose);
      })
      .toBe(0);
    await openScaleSettings();
    await expectSelectedMode('Regular');
    const [settingsZIndex, menuZIndex, widgetZIndex] = await Promise.all([
      scaleSettings.evaluate((node) => Number(window.getComputedStyle(node).zIndex)),
      scaleSettingsMenu.evaluate((node) => Number(window.getComputedStyle(node).zIndex)),
      widgetPanel.evaluate((node) => Number(window.getComputedStyle(node).zIndex)),
    ]);
    // The menu is portalled into the terminal, so it alone has to clear the widget bar; the gear
    // stays under the bar and the overlays (DESIGN.md § Elevation & Depth).
    expect(menuZIndex).toBeGreaterThan(widgetZIndex);
    expect(settingsZIndex).toBeLessThan(widgetZIndex);
    await expect(modeItem('Regular')).toBeFocused();
    await expect(modeItem('Regular')).toHaveAttribute('tabindex', '0');
    await expect(modeItem('Percent')).toHaveAttribute('tabindex', '-1');
    await expect(ratioLockItem).toHaveAttribute('tabindex', '-1');
    await page.keyboard.press('ArrowDown');
    await expect(modeItem('Percent')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(scaleSettingsMenu).toBeHidden();
    await expect(scaleSettingsTrigger).toBeFocused();

    await openScaleSettings();
    await expectSelectedMode('Regular');

    await ratioLockItem.click();
    await expect(scaleSettingsMenu).toBeHidden();
    await expect.poll(readScaleState).toMatchObject({ auto: false, locked: true, manual: true });

    await openScaleSettings();
    await modeItem('Percent').click();
    await expect(scaleSettingsMenu).toBeHidden();
    await expect.poll(readScaleState).toMatchObject({
      auto: true,
      locked: false,
      manual: false,
      mode: 'percent',
    });
    const percentState = await waitForMode('percent');
    expect(percentState.currentLabel).toMatch(/%$/);

    await openScaleSettings();
    await expectSelectedMode('Percent');
    await modeItem('Indexed to 100').click();
    await expect(scaleSettingsMenu).toBeHidden();
    const indexedState = await waitForMode('indexed-to-100');
    expect(indexedState.base).toBe(percentState.base);
    expect(indexedState.currentPriceY).toBeCloseTo(percentState.currentPriceY, 4);
    expect(indexedState.currentValue - percentState.currentValue).toBeCloseTo(100, 10);

    await openScaleSettings();
    await expectSelectedMode('Indexed to 100');
    await modeItem('Logarithmic').click();
    await expect(scaleSettingsMenu).toBeHidden();
    const logarithmicState = await waitForMode('logarithmic');
    expect(logarithmicState.max - logarithmicState.min).not.toBeCloseTo(indexedState.max - indexedState.min, 6);
    expect(logarithmicState.currentLabel).toBe(initialRegularState.currentLabel);
    expect(logarithmicState.currentLabel).not.toContain('%');

    await openScaleSettings();
    await expectSelectedMode('Logarithmic');
    await modeItem('Regular').click();
    await expect(scaleSettingsMenu).toBeHidden();
    await waitForMode('regular');

    await openScaleSettings();
    await expectSelectedMode('Regular');
    await page.keyboard.press('Escape');
    await expect(scaleSettingsMenu).toBeHidden();
    await expect(scaleSettingsTrigger).toBeFocused();
  });

  test('matches TradingView price-scale spacing for short and long prices', async ({ browser }) => {
    const readPriceAxisMetrics = async (
      priceMultiplier: number,
      position: 'left' | 'right' = 'right'
    ) => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await installMarketMocks(page, () =>
        createMockKlines().map(([time, open, high, low, close, volume]) => [
          time,
          (Number(open) * priceMultiplier).toFixed(2),
          (Number(high) * priceMultiplier).toFixed(2),
          (Number(low) * priceMultiplier).toFixed(2),
          (Number(close) * priceMultiplier).toFixed(2),
          volume,
        ])
      );
      await page.goto('/');
      const { canvas } = await getReadyCanvasBox(page);
      if (position === 'left') {
        await page.getByRole('button', { name: 'Price scale settings' }).click();
        await page
          .getByRole('menu', { name: 'Price scale settings for pane 1' })
          .getByRole('menuitem', { name: 'Move scale to left', exact: true })
          .click();
        await expect(canvas).toHaveAttribute('data-price-scale-position', 'left');
      }
      if (priceMultiplier === 0.001) {
        await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
        await page
          .locator('#indicators-menu')
          .getByRole('menuitemcheckbox', {
            name: 'Relative Strength Index Momentum oscillator RSI',
          })
          .click();
        await page.keyboard.press('Escape');
      }
      await expect
        .poll(async () => Number(await canvas.getAttribute('data-price-scale-width')))
        .toBeGreaterThan(0);
      const alignedAxisWidths = await page
        .locator('canvas[data-price-scale-width]')
        .evaluateAll((canvases) =>
          canvases.map((node) => Number((node as HTMLCanvasElement).dataset.priceScaleWidth))
        );
      const alignedTickMetrics = await page
        .locator('canvas[data-price-scale-tick-gap]')
        .evaluateAll((canvases) =>
          canvases.map((node) => ({
            align: (node as HTMLCanvasElement).dataset.priceScaleTickAlign,
            badgeOuterGap: Number((node as HTMLCanvasElement).dataset.priceScaleBadgeOuterGap),
            gap: Number((node as HTMLCanvasElement).dataset.priceScaleTickGap),
            outerInset: Number((node as HTMLCanvasElement).dataset.priceScaleTickOuterInset),
          }))
        );
      const metrics = await canvas.evaluate((node) => ({
        badgeOuterGap: Number(node.dataset.priceScaleBadgeOuterGap),
        position: node.dataset.priceScalePosition,
        textInset: Number(node.dataset.priceScaleTextInset),
        tickAlign: node.dataset.priceScaleTickAlign,
        tickGap: Number(node.dataset.priceScaleTickGap),
        tickOuterInset: Number(node.dataset.priceScaleTickOuterInset),
        width: Number(node.dataset.priceScaleWidth),
      }));
      await page.close();
      return { ...metrics, alignedAxisWidths, alignedTickMetrics };
    };

    const shortPriceAxis = await readPriceAxisMetrics(0.001);
    const longPriceAxis = await readPriceAxisMetrics(100_000);
    const leftPriceAxis = await readPriceAxisMetrics(0.001, 'left');

    expect(shortPriceAxis.textInset).toBe(8);
    expect(shortPriceAxis.tickGap).toBe(shortPriceAxis.width - 8);
    expect(shortPriceAxis.tickOuterInset).toBe(8);
    expect(shortPriceAxis.tickAlign).toBe('right');
    expect(shortPriceAxis.badgeOuterGap).toBe(0);
    expect(shortPriceAxis.width).toBe(52);
    expect(shortPriceAxis.alignedAxisWidths.length).toBeGreaterThan(1);
    expect(new Set(shortPriceAxis.alignedAxisWidths)).toEqual(new Set([shortPriceAxis.width]));
    expect(new Set(shortPriceAxis.alignedTickMetrics.map(({ outerInset }) => outerInset))).toEqual(
      new Set([8])
    );
    expect(
      new Set(shortPriceAxis.alignedTickMetrics.map(({ badgeOuterGap }) => badgeOuterGap))
    ).toEqual(new Set([0]));
    expect(new Set(shortPriceAxis.alignedTickMetrics.map(({ align }) => align))).toEqual(
      new Set(['right'])
    );
    expect(longPriceAxis.width).toBeGreaterThan(shortPriceAxis.width);
    expect(longPriceAxis.width).toBeLessThanOrEqual(136);
    expect(longPriceAxis.tickGap).toBe(longPriceAxis.width - 8);
    expect(longPriceAxis.tickOuterInset).toBe(8);
    expect(longPriceAxis.tickAlign).toBe('right');
    expect(longPriceAxis.badgeOuterGap).toBe(0);
    expect(leftPriceAxis.position).toBe('left');
    expect(leftPriceAxis.tickGap).toBe(leftPriceAxis.width - 8);
    expect(leftPriceAxis.tickOuterInset).toBe(8);
    expect(leftPriceAxis.tickAlign).toBe('left');
    expect(leftPriceAxis.badgeOuterGap).toBe(0);
    expect(new Set(leftPriceAxis.alignedTickMetrics.map(({ outerInset }) => outerInset))).toEqual(
      new Set([8])
    );
    expect(
      new Set(leftPriceAxis.alignedTickMetrics.map(({ badgeOuterGap }) => badgeOuterGap))
    ).toEqual(new Set([0]));
    expect(new Set(leftPriceAxis.alignedTickMetrics.map(({ align }) => align))).toEqual(
      new Set(['left'])
    );
  });

  test('keeps all indicator values off the price scale while scaling and inverting the chart', async ({ page }) => {
    await openApp(page);

    const { canvas } = await getReadyCanvasBox(page);
    await expect
      .poll(async () => Number(await canvas.getAttribute('data-price-scale-label-count')))
      .toBeGreaterThan(0);
    const movingAverageSettingsButton = page.getByRole('button', {
      name: 'Settings for Moving Average Simple',
    });
    await movingAverageSettingsButton.focus();
    await movingAverageSettingsButton.press('Enter');
    const movingAverageSettings = page.getByRole('group', {
      name: 'Moving Average Simple settings',
    });
    await settingControlByLabel(movingAverageSettings, 'Length').fill('200');
    await movingAverageSettingsButton.press('Enter');
    await expect(page.getByText('SMA 200', { exact: false }).first()).toBeVisible();
    const priceScaleLabelCountWithMovingAverage = Number(
      await canvas.getAttribute('data-price-scale-label-count')
    );
    const hideMovingAverageButton = page.getByRole('button', {
      name: 'Hide Moving Average Simple',
    });
    await hideMovingAverageButton.focus();
    await hideMovingAverageButton.press('Enter');
    const showMovingAverageButton = page.getByRole('button', {
      name: 'Show Moving Average Simple',
    });
    await expect(showMovingAverageButton).toBeVisible();
    await expect
      .poll(async () => Number(await canvas.getAttribute('data-price-scale-label-count')))
      .toBe(priceScaleLabelCountWithMovingAverage);
    await showMovingAverageButton.focus();
    await showMovingAverageButton.press('Enter');
    await expect(hideMovingAverageButton).toBeVisible();
    await expect
      .poll(async () => Number(await canvas.getAttribute('data-price-scale-label-count')))
      .toBe(priceScaleLabelCountWithMovingAverage);

    await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
    await page
      .locator('#indicators-menu')
      .getByRole('menuitemcheckbox', {
        name: 'Bollinger Bands SMA envelope with standard deviation bands BB',
      })
      .click();
    await page.keyboard.press('Escape');
    await expect
      .poll(async () => Number(await canvas.getAttribute('data-price-scale-label-count')))
      .toBe(priceScaleLabelCountWithMovingAverage);

    const bollingerSettingsButton = page.getByRole('button', { name: 'Settings for Bollinger Bands' });
    await bollingerSettingsButton.focus();
    await bollingerSettingsButton.press('Enter');
    const bollingerSettings = page.getByRole('group', { name: 'Bollinger Bands settings' });
    await settingControlByLabel(bollingerSettings, 'StdDev').fill('100');
    await bollingerSettingsButton.press('Enter');

    const readRenderedScale = async () =>
      canvas.evaluate((node) => ({
        chartOnly: node.dataset.priceChartOnly === 'true',
        currentPriceY: Number(node.dataset.currentPriceY),
        inverted: node.dataset.priceScaleInverted === 'true',
        maxPrice: Number(node.dataset.priceScaleMax),
        minPrice: Number(node.dataset.priceScaleMin),
      }));

    await expect.poll(readRenderedScale).toMatchObject({ chartOnly: false, inverted: false });
    const scaleWithOverlay = await readRenderedScale();

    const scaleSettingsTrigger = page.getByRole('button', { name: 'Price scale settings' });
    const priceOnlySetting = page.getByRole('menuitemcheckbox', { name: 'Scale price chart only' });
    const invertSetting = page.getByRole('menuitemcheckbox', { name: 'Invert scale' });
    await scaleSettingsTrigger.click();
    await expect(priceOnlySetting).toHaveAttribute('aria-checked', 'false');
    await expect(invertSetting).toHaveAttribute('aria-checked', 'false');

    await priceOnlySetting.click();
    await expect.poll(readRenderedScale).toMatchObject({ chartOnly: true, inverted: false });
    const priceOnlyScale = await readRenderedScale();
    expect(priceOnlyScale.maxPrice - priceOnlyScale.minPrice).toBeLessThan(
      (scaleWithOverlay.maxPrice - scaleWithOverlay.minPrice) * 0.35
    );

    await scaleSettingsTrigger.click();
    await expect(priceOnlySetting).toHaveAttribute('aria-checked', 'true');
    await invertSetting.click();
    await expect.poll(readRenderedScale).toMatchObject({ chartOnly: true, inverted: true });
    const invertedScale = await readRenderedScale();
    expect(invertedScale.currentPriceY).not.toBeCloseTo(priceOnlyScale.currentPriceY, 1);

    await page.setViewportSize({ width: 390, height: 844 });
    await scaleSettingsTrigger.click();
    const mobileMenuBounds = await page
      .getByRole('menu', { name: 'Price scale settings for pane 1' })
      .evaluate((menu) => {
        const bounds = menu.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom };
      });
    expect(mobileMenuBounds.left).toBeGreaterThanOrEqual(0);
    expect(mobileMenuBounds.right).toBeLessThanOrEqual(390);
    expect(mobileMenuBounds.top).toBeGreaterThanOrEqual(0);
    expect(mobileMenuBounds.bottom).toBeLessThanOrEqual(844);
  });

  test('configures TradingView-style price scale appearance from the pane gear', async ({ page }) => {
    await openApp(page);

    const { box, canvas } = await getReadyCanvasBox(page);
    const scaleSettings = page.locator('[data-chart-scale-settings="true"]');
    const scaleSettingsTrigger = page.getByRole('button', { name: 'Price scale settings' });
    const scaleSettingsMenu = page.getByRole('menu', { name: 'Price scale settings for pane 1' });
    const labelsItem = scaleSettingsMenu.getByRole('menuitem', { name: 'Labels', exact: true });
    const linesItem = scaleSettingsMenu.getByRole('menuitem', { name: 'Lines', exact: true });
    const openScaleSettings = async () => {
      await scaleSettingsTrigger.click();
      await expect(scaleSettingsMenu).toBeVisible();
    };
    const expectFocusableAriaDisabled = async (item: Locator) => {
      await expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(await item.evaluate((node: HTMLButtonElement) => node.disabled)).toBe(false);
      await item.focus();
      await expect(item).toBeFocused();
    };

    await expect(canvas).toHaveAttribute('data-price-scale-position', 'right');
    await expect(scaleSettings).toHaveAttribute('data-price-scale-position', 'right');
    const rightGearBox = await scaleSettings.boundingBox();
    expect(rightGearBox).not.toBeNull();
    expect(rightGearBox!.x + rightGearBox!.width / 2).toBeGreaterThan(box.x + box.width / 2);

    await openScaleSettings();
    await expect(
      scaleSettingsMenu.getByRole('menuitem', { name: 'Move scale to left', exact: true })
    ).toBeVisible();
    await expect(labelsItem).toBeVisible();
    await expect(linesItem).toBeVisible();
    await expect(
      scaleSettingsMenu.getByRole('menuitem', { name: 'More settings…', exact: true })
    ).toBeVisible();

    const labelsMenu = page.getByRole('menu', { name: 'Price scale labels' });
    const firstLabelItem = labelsMenu.getByRole('menuitemcheckbox', {
      name: 'Symbol name label',
      exact: true,
    });
    await labelsItem.focus();
    await expect(labelsMenu).toBeHidden();
    await labelsItem.press('ArrowRight');
    await expect(labelsMenu).toBeVisible();
    await expect(firstLabelItem).toBeFocused();
    await firstLabelItem.press('ArrowUp');
    await expect(
      labelsMenu.getByRole('menuitemcheckbox', {
        name: 'No overlapping labels',
        exact: true,
      })
    ).toBeFocused();
    await page.keyboard.press('Home');
    await expect(firstLabelItem).toBeFocused();
    await firstLabelItem.press('ArrowLeft');
    await expect(labelsMenu).toBeHidden();
    await expect(labelsItem).toBeFocused();

    await labelsItem.click();
    await expect(labelsMenu).toBeVisible();
    await expect(firstLabelItem).toBeFocused();
    await expect(labelsMenu.getByRole('menuitemcheckbox')).toHaveCount(8);
    for (const label of [
      'Symbol name label',
      'Symbol last price label',
      'Symbol previous day close price label',
      'Pre/post/night market price label',
      'High and low price labels',
      'Bid and ask labels',
      'Countdown to bar close',
      'No overlapping labels',
    ]) {
      await expect(
        labelsMenu.getByRole('menuitemcheckbox', { name: label, exact: true })
      ).toBeVisible();
    }
    const lastPriceLabel = labelsMenu.getByRole('menuitemcheckbox', {
      name: 'Symbol last price label',
      exact: true,
    });
    await expect(lastPriceLabel).toHaveAttribute('aria-checked', 'true');
    await expectFocusableAriaDisabled(
      labelsMenu.getByRole('menuitemcheckbox', {
        name: 'Symbol previous day close price label',
        exact: true,
      })
    );
    await expectFocusableAriaDisabled(
      labelsMenu.getByRole('menuitemcheckbox', {
        name: 'Pre/post/night market price label',
        exact: true,
      })
    );
    await expectFocusableAriaDisabled(
      labelsMenu.getByRole('menuitemcheckbox', { name: 'Bid and ask labels', exact: true })
    );

    await lastPriceLabel.click();
    await expect(scaleSettingsMenu).toBeVisible();
    await expect(labelsMenu).toBeVisible();
    await expect(lastPriceLabel).toHaveAttribute('aria-checked', 'false');
    await expect(canvas).toHaveAttribute('data-price-scale-last-label', 'false');
    await lastPriceLabel.press('ArrowLeft');
    await expect(labelsMenu).toBeHidden();
    await expect(labelsItem).toBeFocused();

    const linesMenu = page.getByRole('menu', { name: 'Price scale lines' });
    const firstLineItem = linesMenu.getByRole('menuitemcheckbox', {
      name: 'Price line',
      exact: true,
    });
    await linesItem.focus();
    await expect(linesMenu).toBeHidden();
    await linesItem.press('Enter');
    await expect(linesMenu).toBeVisible();
    await expect(firstLineItem).toBeFocused();
    await expect(linesMenu.getByRole('menuitemcheckbox')).toHaveCount(5);
    for (const label of [
      'Price line',
      'Previous day close price line',
      'Pre/post/night market price line',
      'High and low price lines',
      'Bid and ask lines',
    ]) {
      await expect(
        linesMenu.getByRole('menuitemcheckbox', { name: label, exact: true })
      ).toBeVisible();
    }
    const lastPriceLine = linesMenu.getByRole('menuitemcheckbox', {
      name: 'Price line',
      exact: true,
    });
    await expect(lastPriceLine).toHaveAttribute('aria-checked', 'true');
    await expectFocusableAriaDisabled(
      linesMenu.getByRole('menuitemcheckbox', {
        name: 'Previous day close price line',
        exact: true,
      })
    );
    await expectFocusableAriaDisabled(
      linesMenu.getByRole('menuitemcheckbox', {
        name: 'Pre/post/night market price line',
        exact: true,
      })
    );
    await expectFocusableAriaDisabled(
      linesMenu.getByRole('menuitemcheckbox', { name: 'Bid and ask lines', exact: true })
    );

    await lastPriceLine.click();
    await expect(scaleSettingsMenu).toBeVisible();
    await expect(linesMenu).toBeVisible();
    await expect(lastPriceLine).toHaveAttribute('aria-checked', 'false');
    await expect(canvas).toHaveAttribute('data-price-scale-last-line', 'false');
    await lastPriceLine.press('ArrowLeft');
    await expect(linesMenu).toBeHidden();
    await expect(linesItem).toBeFocused();
    await linesItem.press('Tab');
    await expect(scaleSettingsMenu).toBeHidden();
    await openScaleSettings();

    await scaleSettingsMenu
      .getByRole('menuitem', { name: 'Move scale to left', exact: true })
      .click();
    await expect(scaleSettingsMenu).toBeHidden();
    await expect(canvas).toHaveAttribute('data-price-scale-position', 'left');
    await expect(scaleSettings).toHaveAttribute('data-price-scale-position', 'left');
    const leftGearBox = await scaleSettings.boundingBox();
    expect(leftGearBox).not.toBeNull();
    expect(leftGearBox!.x + leftGearBox!.width / 2).toBeLessThan(box.x + box.width / 2);
    expect(leftGearBox!.x).toBeLessThan(rightGearBox!.x);

    await openScaleSettings();
    await expect(
      scaleSettingsMenu.getByRole('menuitem', { name: 'Move scale to right', exact: true })
    ).toBeVisible();
    await scaleSettingsMenu.getByRole('menuitem', { name: 'More settings…', exact: true }).click();

    const settingsDialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(settingsDialog).toBeVisible();
    await expect(
      settingsDialog.getByRole('tab', { name: 'Scales and lines', exact: true })
    ).toHaveAttribute('aria-selected', 'true');
    await expect(settingsDialog.locator('.settings-content > strong')).toHaveText('Scales and lines');

    const currentPriceMaster = settingsDialog.getByRole('checkbox', {
      name: 'Current price display (all panes)',
      exact: true,
    });
    const dialogLastPriceLabel = settingsDialog.getByRole('checkbox', {
      name: 'Symbol last price label',
      exact: true,
    });
    const dialogLastPriceLine = settingsDialog.getByRole('checkbox', {
      name: 'Price line',
      exact: true,
    });
    await dialogLastPriceLabel.check();
    await dialogLastPriceLine.check();
    await currentPriceMaster.uncheck();
    await expect(dialogLastPriceLabel).toBeChecked();
    await expect(dialogLastPriceLabel).toBeDisabled();
    await expect(dialogLastPriceLine).toBeChecked();
    await expect(dialogLastPriceLine).toBeDisabled();

    await settingsDialog.getByRole('button', { name: 'Close menu' }).click();
    await page.setViewportSize({ width: 390, height: 480 });
    await openScaleSettings();
    const compactMenuBounds = await scaleSettingsMenu.boundingBox();
    expect(compactMenuBounds).not.toBeNull();
    expect(compactMenuBounds!.x).toBeGreaterThanOrEqual(0);
    expect(compactMenuBounds!.y).toBeGreaterThanOrEqual(0);
    expect(compactMenuBounds!.x + compactMenuBounds!.width).toBeLessThanOrEqual(390);
    expect(compactMenuBounds!.y + compactMenuBounds!.height).toBeLessThanOrEqual(480);
    await labelsItem.click();
    await expect(lastPriceLabel).toHaveAttribute('aria-checked', 'true');
    await expect(lastPriceLabel).toHaveAttribute('aria-disabled', 'true');
    const mobileLabelsBounds = await labelsMenu.boundingBox();
    expect(mobileLabelsBounds).not.toBeNull();
    expect(mobileLabelsBounds!.x).toBeGreaterThanOrEqual(0);
    expect(mobileLabelsBounds!.y).toBeGreaterThanOrEqual(0);
    expect(mobileLabelsBounds!.x + mobileLabelsBounds!.width).toBeLessThanOrEqual(390);
    expect(mobileLabelsBounds!.y + mobileLabelsBounds!.height).toBeLessThanOrEqual(480);
    const backToScaleSettings = labelsMenu.getByRole('menuitem', {
      name: 'Back to price scale settings',
      exact: true,
    });
    await expect(backToScaleSettings).toBeVisible();
    await backToScaleSettings.click();
    await expect(labelsMenu).toBeHidden();
    await expect(scaleSettingsMenu).toBeVisible();
  });

  test('restores pane price-scale appearance from a saved layout snapshot', async ({ page }) => {
    await openApp(page);

    await page.evaluate((storageKey) => {
      const snapshot = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
      const layouts = snapshot.layouts ?? [];
      const activeLayoutId = snapshot.activeId;
      const layout = Array.isArray(layouts)
        ? (layouts.find((item: { id?: string }) => item.id === activeLayoutId) ?? layouts[0])
        : null;
      if (!layout?.panes?.[0]) throw new Error('Expected a seeded chart layout.');

      layout.panes[0].priceScaleAppearance = {
        ...layout.panes[0].priceScaleAppearance,
        position: 'left',
        showLastPriceLabel: false,
        showLastPriceLine: false,
      };
      window.localStorage.setItem(storageKey, JSON.stringify({ layouts, activeId: layout.id }));
    }, GUEST_LAYOUT_STORAGE_KEY);

    await page.reload();
    const { canvas } = await getReadyCanvasBox(page);
    await expect(canvas).toHaveAttribute('data-price-scale-position', 'left');
    await expect(canvas).toHaveAttribute('data-price-scale-last-label', 'false');
    await expect(canvas).toHaveAttribute('data-price-scale-last-line', 'false');

    const scaleSettingsTrigger = page.getByRole('button', { name: 'Price scale settings' });
    await scaleSettingsTrigger.click();
    const scaleSettingsMenu = page.getByRole('menu', { name: 'Price scale settings for pane 1' });
    await expect(
      scaleSettingsMenu.getByRole('menuitem', { name: 'Move scale to right', exact: true })
    ).toBeVisible();
  });

  test('does not show a price action plus control on chart hover or focus', async ({ page }) => {
    await openApp(page);

    const { box, canvas } = await getReadyCanvasBox(page);
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await expect(page.locator('[data-price-scale-plus-actions="true"]')).toHaveCount(0);
    await canvas.focus();
    await expect(page.getByRole('button', { name: /^Open price actions at / })).toHaveCount(0);

    const scaleSettingsTrigger = page.getByRole('button', { name: 'Price scale settings' });
    await scaleSettingsTrigger.click();
    const scaleSettingsMenu = page.getByRole('menu', { name: 'Price scale settings for pane 1' });
    await expect(
      scaleSettingsMenu.getByRole('menuitemcheckbox', { name: 'Plus button', exact: true })
    ).toHaveCount(0);
  });

  test('loads and fits complete paginated history by default', async ({ page }) => {
    const completeHistory = createMockDailyHistory();
    const historyRequests: Array<{ count: number; endTime: string | null }> = [];

    await installMarketMocks(page, (requestUrl) => {
      const limit = Number(requestUrl.searchParams.get('limit') ?? '1000');
      const endTime = requestUrl.searchParams.get('endTime');
      const endTimestamp = endTime ? Number(endTime) : Number.POSITIVE_INFINITY;
      const candles = completeHistory.filter((candle) => Number(candle[0]) <= endTimestamp).slice(-limit);
      historyRequests.push({ count: candles.length, endTime });
      return candles;
    });
    await page.addInitScript(() => {
      const trackedWindow = window as Window & { __prochartingTimelineYears?: string[] };
      trackedWindow.__prochartingTimelineYears = [];
      const originalFillText = CanvasRenderingContext2D.prototype.fillText;

      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
        const label = String(text);
        if (/^\d{4}$/.test(label) && y >= this.canvas.height - 16) {
          trackedWindow.__prochartingTimelineYears?.push(label);
        }

        return typeof maxWidth === 'number'
          ? originalFillText.call(this, text, x, y, maxWidth)
          : originalFillText.call(this, text, x, y);
      };
    });

    await page.goto('/');
    await expect(page.locator('canvas.chart-canvas')).toHaveAttribute('aria-label', 'BTC/USDT 1d chart pane 1');
    await expect.poll(() => historyRequests.at(-1)?.count).toBe(0);

    expect(historyRequests.map((request) => request.count)).toEqual([1000, 1000, 400, 0]);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const trackedWindow = window as Window & { __prochartingTimelineYears?: string[] };
          return [...new Set(trackedWindow.__prochartingTimelineYears ?? [])];
        })
      )
      .toEqual(expect.arrayContaining(['2021', '2026']));
  });

  test('keeps lowercase minute timeframe labels in the OHLC legend', async ({ page }) => {
    await openApp(page);

    await page.getByRole('button', { name: 'Timeframe' }).click();
    await page.locator('#timeframe-menu [data-menu-value="1m"]').click();

    await expect(page.locator('.instrument-legend-overlay')).toHaveAttribute(
      'aria-label',
      'BTC/USDT 1m OHLC legend pane 1'
    );
    await expect(page.locator('.instrument-legend-title')).toHaveText('BTC/USDT· 1m');
  });

  test('keeps workspace UI state synchronized across pane, chart, cursor, and widget controls', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await installMarketMocks(page);
    await page.route(
      (url) => url.pathname.startsWith('/rest/v1/'),
      async (route) => {
        const isRead = route.request().method() === 'GET';
        await route.fulfill({
          body: isRead ? '[]' : '',
          contentType: 'application/json',
          status: isRead ? 200 : 204,
        });
      },
    );
    await signInAsTestUser(page);
    await page.addInitScript((storageKey) => {
      window.localStorage.removeItem(storageKey);
    }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY);
    await page.goto('/');

    await expect(page.getByRole('button', { name: 'Layout setup' })).toBeVisible();
    await page.getByRole('button', { name: 'Layout setup' }).click();
    await page.getByRole('menuitemradio', { name: '2 charts vertical split' }).click();

    const paneCells = page.locator('.chart-layout-cell');
    const secondPane = page.locator('.chart-layout-cell[data-pane-index="2"]');
    const secondCanvas = secondPane.locator('canvas.chart-canvas');

    await expect(paneCells).toHaveCount(2);
    await secondCanvas.focus();
    await expect(secondPane).toHaveAttribute('data-active', 'true');
    await expect(secondPane).toHaveAttribute('aria-current', 'true');
    await expect(secondCanvas).toHaveAttribute('data-active-pane', 'true');

    const chartTypeButton = page.getByRole('button', { name: 'Chart type', exact: true });
    await chartTypeButton.click();
    await page.locator('#chartStyle-menu [data-menu-value="line"]').click();
    await expect(chartTypeButton.locator('.trigger-label')).toHaveText('Line');
    await chartTypeButton.click();
    await expect(page.locator('#chartStyle-menu [data-menu-value="line"]')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Cursor tool, Cross' }).click();
    await page
      .getByRole('menu', { name: 'Cursors' })
      .getByRole('menuitemradio', { name: 'Arrow' })
      .click();
    await expect(page.getByRole('button', { name: 'Cursor tool, Arrow' })).toBeVisible();
    await expect(secondCanvas).toHaveAttribute('data-cursor-tool', 'arrow');

    const widgetbar = page.getByRole('toolbar', { name: 'Widget bar' });
    const alertsButton = widgetbar.getByRole('button', { name: 'Alerts' });
    const widgetbarContainer = page.locator('.wb-container');

    await alertsButton.click();
    await expect(alertsButton).toHaveAttribute('data-active', 'true');
    await expect(page.locator('.wb-page-alerts')).toBeVisible();
    await expect(widgetbarContainer).toHaveAttribute('data-wb-open', 'true');

    await page.getByRole('button', { name: 'Hide widget bar' }).click();
    await expect(widgetbarContainer).toHaveAttribute('data-wb-open', 'false');
    await expect(page.getByRole('button', { name: 'Show widget bar' })).toBeVisible();
    await expect(secondPane).toHaveAttribute('data-active', 'true');
    expect(pageErrors).toEqual([]);
  });

  test('adds stable candle timestamps to persisted drawing anchors across timeframe changes', async ({ page }) => {
    await installMarketMocks(page);
    // Drawing is free for guests but the timeframe menu is not — `updateActiveTimeframe`
    // sends a signed-out visitor to the signup panel for anything but GUEST_TIMEFRAME, so
    // the switch this test depends on needs a session.
    await signInAsTestUser(page);
    await page.addInitScript(() => {
      if (window.localStorage.getItem('procharting.drawings') !== null) return;
      window.localStorage.setItem(
        'procharting.drawings',
        JSON.stringify([
          {
            id: 'legacy-timeframe-line',
            kind: 'trend-line',
            paneIndex: 0,
            anchors: [
              { logicalIndex: 10, price: 102.25 },
              { logicalIndex: 40, price: 106.75 },
            ],
            createdAt: Date.UTC(2026, 0, 1, 0, 0, 0),
            updatedAt: Date.UTC(2026, 0, 1, 0, 0, 0),
          },
        ])
      );
    });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Signed in as e2e-tester@example.com. Sign out' })).toBeVisible();

    const expectedAnchors = [
      { logicalIndex: 10, price: 102.25, time: Date.UTC(2026, 0, 1, 0, 10, 0) },
      { logicalIndex: 40, price: 106.75, time: Date.UTC(2026, 0, 1, 0, 40, 0) },
    ];

    // The chart works the times out once and keeps them apart: the drawings are not written again
    // until there is an edit.
    const readSaved = () =>
      page.evaluate(() => ({
        drawings: JSON.parse(window.localStorage.getItem('procharting.drawings') ?? '[]'),
        metadata: JSON.parse(
          window.localStorage.getItem('procharting.drawings.metadata.v1') ?? '{}',
        ),
      }));
    const expectTimesKeptApart = async () => {
      await expect
        .poll(async () => (await readSaved()).metadata['legacy-timeframe-line'])
        .toEqual({
          symbol: 'BTCUSDT',
          anchorTimes: expectedAnchors.map(({ logicalIndex, time }) => ({ logicalIndex, time })),
        });
      const [drawing] = (await readSaved()).drawings;
      expect(drawing.anchors).toEqual(
        expectedAnchors.map(({ logicalIndex, price }) => ({ logicalIndex, price })),
      );
    };
    await expectTimesKeptApart();

    await page.getByRole('button', { name: 'Timeframe' }).click();
    await page.locator('#timeframe-menu [data-menu-value="4h"]').click();
    await expect(page.locator('canvas.chart-canvas')).toHaveAttribute('aria-label', 'BTC/USDT 4h chart pane 1');

    await page.waitForTimeout(400);
    await expectTimesKeptApart();

    // An edit saves the whole list, the times included.
    const canvas = page.locator('canvas.chart-canvas');
    await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
    await page
      .getByRole('menu', { name: 'Trend line tools' })
      .getByRole('menuitemradio', { name: 'Trendline' })
      .click();
    const box = (await canvas.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await expect.poll(async () => (await readSaved()).drawings.length).toBe(2);
    expect((await readSaved()).drawings[0].anchors).toEqual(expectedAnchors);
    await page.reload();
    await expect(canvas).toHaveAttribute('data-drawings-count', '2');
    expect((await readSaved()).drawings[0].anchors).toEqual(expectedAnchors);
  });

  test('shows signup/login entry points and keeps account tools gated', async ({ page }) => {
    await openApp(page);

    const header = page.locator('.top-command-bar');
    await expect(header.getByRole('button', { name: 'Symbol search' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Timeframe' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Chart type' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Indicators, account required' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Log in' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Sign up' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Trade' })).toHaveCount(0);
    await expect(header.getByRole('button', { name: 'Share your idea with the trade community' })).toHaveCount(0);
    await expect(header.getByRole('button', { name: 'Save all charts for all symbols and intervals on your layout' })).toHaveCount(0);

    await header.getByRole('button', { name: 'Sign up' }).click();
    const signupDialog = page.getByRole('dialog', { name: 'Sign up' });
    await expect(signupDialog).toBeVisible();
    await expect(signupDialog.getByText('Create your trading account')).toBeVisible();
    await expect(signupDialog.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    await expect(signupDialog.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible();
    await expect(signupDialog.getByText('Secure password standard')).toBeVisible();
    await expect(signupDialog.getByRole('button', { name: 'Generate secure password' })).toBeVisible();
    await expect(signupDialog.getByLabel('Display name (optional)')).toHaveAttribute('placeholder', 'Jordan Lee');
    const signupPasswordInput = signupDialog.locator('#auth-password-input');
    await expect(signupDialog.locator('.auth-provider-button.google .auth-provider-icon')).toHaveAttribute(
      'src',
      '/auth/google.svg'
    );
    await expect(signupDialog.locator('.auth-provider-button.github .auth-provider-icon')).toHaveAttribute(
      'src',
      '/auth/github.svg'
    );
    await signupDialog.getByLabel('Display name (optional)').fill('Chart Tester');
    await signupDialog.getByLabel('Email').fill('chart-tester@example.com');
    await signupPasswordInput.fill('testing-password');
    await signupDialog.getByRole('button', { name: 'Sign up' }).click();
    await expect(signupDialog.getByText('Secure password missing:')).toBeVisible();
    await expect(
      signupDialog.locator('.auth-password-requirements li.missing', { hasText: 'Use at least 3 character types' })
    ).toBeVisible();

    await signupDialog.getByRole('button', { name: 'Show password' }).click();
    await expect(signupPasswordInput).toHaveAttribute('type', 'text');
    await signupDialog.getByRole('button', { name: 'Hide password' }).click();
    await expect(signupPasswordInput).toHaveAttribute('type', 'password');

    await signupDialog.getByRole('button', { name: 'Generate secure password' }).click();
    await expect(signupPasswordInput).toHaveAttribute('type', 'text');
    const generatedPassword = await signupPasswordInput.inputValue();
    expect(generatedPassword.length).toBeGreaterThanOrEqual(15);
    await expect(signupDialog.locator('.auth-password-requirements li.missing')).toHaveCount(0);

    await signupDialog.getByRole('button', { name: 'Log in instead' }).click();
    const loginDialog = page.getByRole('dialog', { name: 'Log in' });
    await expect(loginDialog).toBeVisible();
    await expect(loginDialog.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    await expect(loginDialog.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible();
    await expect(loginDialog.getByRole('button', { name: 'Create account' })).toBeVisible();
    const loginPasswordInput = loginDialog.locator('#auth-password-input');
    await loginPasswordInput.fill('old-password');
    await loginDialog.getByRole('button', { name: 'Show password' }).click();
    await expect(loginPasswordInput).toHaveAttribute('type', 'text');
    await loginDialog.getByRole('button', { name: 'Close account access' }).click();
    await expect(header.getByRole('button', { name: 'Sign up' })).toBeVisible();
  });

  test('allows signed-out users to change symbols and chart type', async ({ page }) => {
    await openApp(page);

    await page.getByRole('button', { name: 'Symbol search' }).click();
    await page.getByLabel('Search symbols').fill('ETHBTC');
    // Symbol search lists the pair once per exchange/market (Binance, Bybit, futures…);
    // pick the first (Binance spot) result.
    await expect(page.locator('.symbol-search-result', { hasText: 'ETHBTC' }).first()).toBeVisible();
    await page.locator('.symbol-search-result', { hasText: 'ETHBTC' }).first().click();
    await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('ETHBTC');

    await page.getByRole('button', { name: 'Chart type' }).click();
    await page.getByRole('menuitemradio', { name: 'Line Close price line' }).click();
    await page.getByRole('button', { name: 'Chart type' }).click();
    await expect(page.getByRole('menuitemradio', { name: 'Line Close price line' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.keyboard.press('Escape');
  });

  test('exposes only read-only Volume to a signed-out visitor', async ({ page }) => {
    await openApp(page);

    const indicatorTrigger = page.getByRole('button', { name: 'Indicators, account required' });
    const indicatorLegendRows = page.locator('.indicator-legend-row');
    const volumeLegend = indicatorLegendRows.first();
    await expect(indicatorTrigger).toBeVisible();
    await expect(indicatorLegendRows).toHaveCount(1);
    await expect(volumeLegend.locator('.indicator-legend-title')).toContainText('Vol');
    await expect(volumeLegend.locator('.indicator-legend-actions')).toHaveCount(0);
    await expect(volumeLegend.getByRole('button')).toHaveCount(0);

    // Guest normalization is view-only: the stored default indicator configuration
    // remains intact, but only guest-supported volume appears on the signed-out chart.
    await expect
      .poll(() =>
        page.evaluate((storageKey) => {
          const snapshot = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
          const layouts = snapshot.layouts ?? [];
          return layouts[0]?.indicators?.map(
            (indicator: { definitionId?: string }) => indicator.definitionId,
          );
        }, GUEST_LAYOUT_STORAGE_KEY),
      )
      .toEqual(['volume', 'sma']);

    await indicatorTrigger.click();
    await expect(page.getByRole('dialog', { name: 'Sign up' })).toContainText(
      /Account access required\s*indicators/,
    );
    await expect(page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' })).toHaveCount(0);
  });

test('adds and configures the automatic trend-line overlay', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await installMarketMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');
  const { canvas } = await getReadyCanvasBox(page);
  await page.getByRole('button', { name: 'Hide widget bar' }).click();

  await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
  const indicatorsMenu = page.locator('#indicators-menu');
  const trendLineOption = indicatorsMenu.getByRole('menuitemcheckbox', {
    name: /Auto Trend Lines Confirmed pivot trend lines ranked by structural strength Auto TL/,
  });
  await expect(trendLineOption).toBeVisible();
  await trendLineOption.click();
  await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
  await page.keyboard.press('Escape');

  const settingsButton = page.getByRole('button', { name: 'Settings for Auto Trend Lines' });
  const legendRow = page.locator('.indicator-legend-row').filter({ has: settingsButton });
  await expect(legendRow).toBeVisible();
  await expect(legendRow.locator('.indicator-legend-title')).toContainText('Auto TL');
  await expect.poll(() => legendRow.locator('.indicator-legend-value').count()).toBeGreaterThanOrEqual(2);
  await expect(legendRow.locator('.indicator-legend-value').first()).not.toHaveText('-');

  await settingsButton.focus();
  await settingsButton.press('Enter');
  const settingsDialog = page.getByRole('dialog', { name: 'Auto TL' });
  await expect(settingsDialog).toBeVisible();
  const pivotStrengthControl = settingControlByLabel(settingsDialog, 'Pivot strength');
  const lookbackControl = settingControlByLabel(settingsDialog, 'Lookback bars');
  const minimumTouchesControl = settingControlByLabel(settingsDialog, 'Minimum touches');
  const linesPerSideControl = settingControlByLabel(settingsDialog, 'Lines per side');
  const atrToleranceControl = settingControlByLabel(settingsDialog, 'ATR tolerance');
  await expect(pivotStrengthControl).toHaveValue('5');
  await expect(pivotStrengthControl).toHaveAttribute('min', '2');
  await expect(pivotStrengthControl).toHaveAttribute('max', '20');
  await expect(lookbackControl).toHaveValue('750');
  await expect(lookbackControl).toHaveAttribute('min', '30');
  await expect(lookbackControl).toHaveAttribute('max', '1500');
  await expect(minimumTouchesControl).toHaveValue('3');
  await expect(minimumTouchesControl).toHaveAttribute('min', '2');
  await expect(minimumTouchesControl).toHaveAttribute('max', '8');
  await expect(linesPerSideControl).toHaveValue('2');
  await expect(linesPerSideControl).toHaveAttribute('min', '1');
  await expect(linesPerSideControl).toHaveAttribute('max', '5');
  await expect(atrToleranceControl).toHaveValue('0.35');
  await expect(atrToleranceControl).toHaveAttribute('min', '0.1');
  await expect(atrToleranceControl).toHaveAttribute('max', '3');
  await expect(atrToleranceControl).toHaveAttribute('step', '0.05');

  await pivotStrengthControl.fill('');
  await pivotStrengthControl.pressSequentially('12');
  await pivotStrengthControl.press('Enter');
  await expect(pivotStrengthControl).toHaveValue('12');
  await lookbackControl.fill('');
  await lookbackControl.pressSequentially('100');
  await lookbackControl.press('Enter');
  await expect(lookbackControl).toHaveValue('100');
  await settingsDialog.getByRole('button', { name: 'Defaults' }).click();
  await expect(pivotStrengthControl).toHaveValue('5');
  await expect(lookbackControl).toHaveValue('750');

  await pivotStrengthControl.fill('99');
  await pivotStrengthControl.press('Enter');
  await expect(lookbackControl).toHaveAttribute('min', '101');
  await lookbackControl.fill('1');
  await lookbackControl.press('Enter');
  await minimumTouchesControl.fill('99');
  await minimumTouchesControl.press('Enter');
  await linesPerSideControl.fill('0');
  await linesPerSideControl.press('Enter');
  await atrToleranceControl.fill('99');
  await atrToleranceControl.press('Enter');
  await expect(pivotStrengthControl).toHaveValue('20');
  await expect(lookbackControl).toHaveValue('175');
  await expect(lookbackControl).toHaveAttribute('min', '175');
  await expect(minimumTouchesControl).toHaveValue('8');
  await expect(linesPerSideControl).toHaveValue('1');
  await expect(atrToleranceControl).toHaveValue('3');
  await expect(legendRow.locator('.indicator-legend-title')).toContainText('20 175 8 1 3 ATR');

  await settingsDialog.getByRole('tab', { name: 'Style' }).click();
  await expect(settingControlByLabel(settingsDialog, 'Resistance color')).toBeVisible();
  await expect(settingControlByLabel(settingsDialog, 'Support color')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  const dialogBounds = await settingsDialog.evaluate((dialog) => {
    const bounds = dialog.getBoundingClientRect();
    return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom };
  });
  expect(dialogBounds.left).toBeGreaterThanOrEqual(0);
  expect(dialogBounds.right).toBeLessThanOrEqual(390);
  expect(dialogBounds.top).toBeGreaterThanOrEqual(0);
  expect(dialogBounds.bottom).toBeLessThanOrEqual(844);

  await settingsDialog.getByRole('button', { name: 'Ok' }).click();
  await expect(settingsDialog).toBeHidden();
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate((storageKey) => {
        const snapshot = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
        const layouts = snapshot.layouts ?? [];
        const activeLayoutId = snapshot.activeId;
        const layout = Array.isArray(layouts)
          ? layouts.find((item: { id?: string }) => item.id === activeLayoutId)
          : null;
        const trendLineIndicator = layout?.indicators?.find(
          (indicator: { definitionId?: string }) => indicator.definitionId === 'auto-trend-lines',
        );
        return trendLineIndicator
          ? [
              trendLineIndicator.settings?.period,
              trendLineIndicator.settings?.period2,
              trendLineIndicator.settings?.period3,
              trendLineIndicator.settings?.period4,
              trendLineIndicator.settings?.multiplier,
              trendLineIndicator.settings?.automaticTrendLineVersion,
            ]
          : null;
      }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY),
    )
    .toEqual([20, 175, 8, 1, 3, 2]);
  expect(pageErrors).toEqual([]);
});

test('migrates legacy automatic trend-line templates before applying them', async ({ page }) => {
  await installMarketMocks(page);
  await signInAsTestUser(page);
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'procharting.indicatorTemplates',
      JSON.stringify([
        {
          id: 'legacy-trend-lines-template',
          name: 'Legacy trend lines',
          createdAt: Date.UTC(2026, 0, 1),
          indicators: [
            {
              id: 'legacy-auto-trend-lines',
              definitionId: 'auto-trend-lines',
              visible: true,
              settings: {
                period: 5,
                period2: 250,
                period3: 3,
                period4: 2,
                multiplier: 0.35,
                color: '#f23645',
                secondaryColor: '#089981',
              },
            },
          ],
        },
      ]),
    );
  });
  await page.goto('/');
  await getReadyCanvasBox(page);

  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = window.localStorage.getItem('procharting.indicatorTemplates');
        const templates = raw ? JSON.parse(raw) : [];
        const settings = templates[0]?.indicators?.[0]?.settings;
        return [settings?.period2, settings?.automaticTrendLineVersion];
      }),
    )
    .toEqual([750, 2]);

  await page.getByRole('button', { name: 'Indicator templates' }).click();
  await page.getByRole('menuitem', { name: 'Open template...' }).click();
  await page.getByRole('menuitem', { name: /Legacy trend lines/ }).click();

  const settingsButton = page.getByRole('button', { name: 'Settings for Auto Trend Lines' });
  await expect(settingsButton).toBeVisible();
  const legendRow = page.locator('.indicator-legend-row').filter({ has: settingsButton });
  await expect(legendRow.locator('.indicator-legend-title')).toContainText(
    'Auto TL 5 750 3 2 0.35 ATR',
  );
  await settingsButton.focus();
  await settingsButton.press('Enter');
  const settingsDialog = page.getByRole('dialog', { name: 'Auto TL' });
  await expect(settingControlByLabel(settingsDialog, 'Lookback bars')).toHaveValue('750');
});

  test('keeps saved account indicators intact but hides them from a signed-out reload', async ({ page }) => {
    await openApp(page);

    await page.evaluate(
      ({ accountStorageKey, guestStorageKey }) => {
        const snapshot = JSON.parse(window.localStorage.getItem(guestStorageKey) ?? '{}');
        const layouts = snapshot.layouts ?? [];
        const activeLayoutId = snapshot.activeId;
        const layout = layouts.find((item: { id?: string }) => item.id === activeLayoutId);
        if (!layout) throw new Error('Expected an active saved layout.');

        layout.indicators = [
          ...layout.indicators.filter(
            (indicator: { definitionId?: string }) => indicator.definitionId !== 'rsi',
          ),
          {
            definitionId: 'rsi',
            id: 'rsi-saved-account',
            paneIndex: 0,
            settings: { color: '#7e57c2', period: 14, source: 'close' },
            visible: true,
          },
        ];
        layout.updatedAt = Date.now();
        window.localStorage.setItem(
          accountStorageKey,
          JSON.stringify({ layouts, activeId: layout.id }),
        );
      },
      {
        accountStorageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
        guestStorageKey: GUEST_LAYOUT_STORAGE_KEY,
      },
    );

    await page.reload();

    const indicatorLegendRows = page.locator('.indicator-legend-row');
    const volumeLegend = indicatorLegendRows.first();
    await expect(page.getByRole('button', { name: 'Indicators, account required' })).toBeVisible();
    await expect(indicatorLegendRows).toHaveCount(1);
    await expect(volumeLegend.locator('.indicator-legend-title')).toContainText('Vol');
    await expect(volumeLegend.locator('.indicator-legend-actions')).toHaveCount(0);

    const priceCanvas = page
      .locator('canvas[aria-label*="chart pane 1"]:not(.chart-indicator-canvas)')
      .first();
    await expect(priceCanvas).toHaveAttribute('data-candle-count', /[1-9]\d*/);
    const canvasBox = await priceCanvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    const canvasPosition = {
      x: Math.min(canvasBox!.width * 0.62, canvasBox!.width - 80),
      y: Math.min(canvasBox!.height * 0.34, canvasBox!.height - 80),
    };
    await priceCanvas.dblclick({ position: canvasPosition });
    await priceCanvas.click({
      button: 'right',
      position: canvasPosition,
    });
    const chartMenu = page.getByRole('menu', { name: /Chart actions for/ });
    await chartMenu.getByRole('menuitem', { name: 'Remove 1 indicator' }).click();
    await expect(page.getByRole('dialog', { name: 'Sign up' })).toContainText(
      /Account access required\s*indicators/,
    );
    await expect(indicatorLegendRows).toHaveCount(1);

    await expect
      .poll(() =>
        page.evaluate((storageKey) => {
          const snapshot = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
          const layouts = snapshot.layouts ?? [];
          const activeLayoutId = snapshot.activeId;
          const layout = layouts.find((item: { id?: string }) => item.id === activeLayoutId);
          return layout?.indicators?.map(
            (indicator: { definitionId?: string }) => indicator.definitionId,
          );
        }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY),
      )
      .toEqual(['volume', 'sma', 'rsi']);

    await page.route((url) => url.pathname.startsWith('/rest/v1/'), async (route) => {
      await route.fulfill({
        body: route.request().method() === 'GET' ? '[]' : '{}',
        contentType: 'application/json',
        status: route.request().method() === 'GET' ? 200 : 201,
      });
    });
    await page.route((url) => url.pathname.startsWith('/auth/v1/'), async (route) => {
      if (new URL(route.request().url()).pathname.endsWith('/token')) {
        await route.fulfill({
          body: JSON.stringify(buildTestSession()),
          contentType: 'application/json',
          status: 200,
        });
        return;
      }

      await route.fulfill({ body: '', status: 204 });
    });

    const signupDialog = page.getByRole('dialog', { name: 'Sign up' });
    await signupDialog.getByRole('button', { name: 'Log in instead' }).click();
    const loginDialog = page.getByRole('dialog', { name: 'Log in' });
    await loginDialog.getByLabel('Email').fill('e2e-tester@example.com');
    await loginDialog.locator('#auth-password-input').fill('valid-e2e-password');
    await loginDialog.getByRole('button', { name: 'Log in', exact: true }).click();

    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Settings for Moving Average Simple' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Settings for Relative Strength Index' })).toBeVisible();

    await page.getByRole('button', { name: 'Indicators, 3 active' }).click();
    await expect(page.locator('#indicators-menu')).toBeVisible();
    await page
      .getByRole('button', { name: 'Signed in as e2e-tester@example.com. Sign out' })
      .click();

    await expect(page.getByRole('button', { name: 'Indicators, account required' })).toBeVisible();
    await expect(page.locator('#indicators-menu')).toHaveCount(0);
    await expect(indicatorLegendRows).toHaveCount(1);
    await expect(indicatorLegendRows.first().locator('.indicator-legend-actions')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate((storageKey) => {
          const snapshot = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
          const layouts = snapshot.layouts ?? [];
          const activeLayoutId = snapshot.activeId;
          const layout = layouts.find((item: { id?: string }) => item.id === activeLayoutId);
          return layout?.indicators?.map(
            (indicator: { definitionId?: string }) => indicator.definitionId,
          );
        }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY),
      )
      .toEqual(['volume', 'sma', 'rsi']);
  });

test('keeps TradingView-style drawing tools disabled for signed-out users', async ({ page }) => {
  await openApp(page);
    const { box, canvas } = await getReadyCanvasBox(page);

    await expect(page.getByRole('toolbar', { name: 'Drawing tools' })).toHaveCount(0);
    await expect(page.getByRole('menu', { name: 'Cursor tools' })).toHaveCount(0);
    await expect(page.getByRole('menu', { name: 'Trend line tools' })).toHaveCount(0);
    await expect(page.getByRole('toolbar', { name: 'Selected drawing actions' })).toHaveCount(0);
    await expect(canvas).toHaveAttribute('data-active-drawing-tool', '');
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    await expect(canvas).toHaveAttribute('data-selected-drawing', '');

    const firstPoint = { x: box.x + box.width * 0.34, y: box.y + box.height * 0.32 };
    const secondPoint = { x: box.x + box.width * 0.58, y: box.y + box.height * 0.2 };
    await page.mouse.click(firstPoint.x, firstPoint.y);
    await page.mouse.click(secondPoint.x, secondPoint.y);

    await page.keyboard.press('Delete');
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    await expect(canvas).toHaveAttribute('data-selected-drawing', '');
    await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
  });

  test('adds every built-in indicator and exposes its configurable settings', async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 1200 });
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await openApp(page);

    await addAllMissingAuditIndicators(page);

    for (const indicator of INDICATOR_SETTINGS_AUDIT) {
      const row = page.locator('.indicator-legend-row').filter({
        has: page.getByRole('button', {
          name: exactAccessibleName(`Settings for ${indicator.settingsName}`),
        }),
      });

      await expect(row.first(), `${indicator.settingsName} row should render`).toBeVisible();
      const settingsButton = row
        .first()
        .getByRole('button', { name: exactAccessibleName(`Settings for ${indicator.settingsName}`) });
      await settingsButton.focus();
      await expect(settingsButton).toBeVisible();
      await settingsButton.press('Enter');

      const settings = page.getByRole('group', {
        name: exactAccessibleName(`${indicator.settingsName} settings`),
      });
      await expect(settings, `${indicator.settingsName} settings should open`).toBeVisible();

      for (const label of indicator.expectedLabels) {
        await expect(
          settingControlByLabel(settings, label),
          `${indicator.settingsName} should expose ${label}`
        ).toBeVisible();
      }

      await settingsButton.press('Enter');
    }

    const canvasState = await page.locator('canvas').first().evaluate((canvas: HTMLCanvasElement) => {
      const context = canvas.getContext('2d');
      if (!context || canvas.width === 0 || canvas.height === 0) return { width: canvas.width, height: canvas.height, nonBlank: 0 };

      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let nonBlank = 0;
      for (let index = 0; index < data.length; index += 4) {
        if (data[index] !== 0 || data[index + 1] !== 0 || data[index + 2] !== 0 || data[index + 3] !== 0) {
          nonBlank += 1;
        }
      }

      return { width: canvas.width, height: canvas.height, nonBlank };
    });

    expect(canvasState.width).toBeGreaterThan(0);
    expect(canvasState.height).toBeGreaterThan(0);
    expect(canvasState.nonBlank).toBeGreaterThan(0);
    expect(pageErrors).toEqual([]);
  });

  test('matches the supplied Pine Supertrend settings and visible-series contract', async ({ page }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const failedResponses: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('response', (response) => {
      if (response.url().startsWith(E2E_BASE_URL) && response.status() >= 400) {
        failedResponses.push(`${response.status()} ${response.url()}`);
      }
    });

    await installMarketMocks(page);
    await page.route(
      (url) => url.pathname === '/api/indicators',
      async (route) => {
        await route.fulfill({
          body: JSON.stringify({ indicators: [] }),
          contentType: 'application/json',
          status: 200,
        });
      },
    );
    await page.route(
      (url) => url.pathname === '/rest/v1/chart_layouts',
      async (route) => {
        if (route.request().method() === 'GET') {
          await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
          return;
        }
        if (route.request().method() === 'POST') {
          await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
          return;
        }
        await route.fulfill({ body: '', status: 204 });
      },
    );
    await signInAsTestUser(page);
    await page.goto('/');

    await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
    await page
      .locator('#indicators-menu')
      .getByRole('menuitemcheckbox', {
        name: 'Supertrend ATR trailing stop trend line Supertrend',
      })
      .click();
    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
    await page.keyboard.press('Escape');

    const settingsButton = page.getByRole('button', { name: 'Settings for Supertrend' });
    await settingsButton.focus();
    await settingsButton.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Supertrend' });
    await expect(dialog).toBeVisible();

    const atrLength = settingControlByLabel(dialog, 'ATR Length');
    const factor = settingControlByLabel(dialog, 'Factor');
    await expect(atrLength).toHaveValue('10');
    await expect(atrLength).toHaveAttribute('min', '1');
    await expect(atrLength).not.toHaveAttribute('max');
    await expect(factor).toHaveValue('3');
    await expect(factor).toHaveAttribute('min', '0.01');
    await expect(factor).toHaveAttribute('step', '0.01');
    await expect(factor).not.toHaveAttribute('max');

    await dialog.getByRole('tab', { name: 'Style' }).click();
    await expect(dialog.getByRole('checkbox', { name: 'Up Trend' })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Down Trend' })).toBeChecked();
    await expect(dialog.getByText('Body Middle')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Ok' }).click();

    const legendRow = page.locator('.indicator-legend-row').filter({ has: settingsButton });
    await expect(legendRow.locator('.indicator-legend-value')).toHaveCount(2);
    await expect(legendRow).not.toContainText('Body Middle');

    const canvasColors = await page.locator('canvas').first().evaluate((canvas: HTMLCanvasElement) => {
      const context = canvas.getContext('2d');
      if (!context || canvas.width === 0 || canvas.height === 0) {
        return { height: canvas.height, pineGreen: 0, pineRed: 0, width: canvas.width };
      }

      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let pineGreen = 0;
      let pineRed = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if (
          pixels[index] === 76 &&
          pixels[index + 1] === 175 &&
          pixels[index + 2] === 80 &&
          pixels[index + 3] === 255
        ) {
          pineGreen += 1;
        }
        if (
          pixels[index] === 242 &&
          pixels[index + 1] === 54 &&
          pixels[index + 2] === 69 &&
          pixels[index + 3] === 255
        ) {
          pineRed += 1;
        }
      }

      return { height: canvas.height, pineGreen, pineRed, width: canvas.width };
    });

    expect(canvasColors.width).toBeGreaterThan(0);
    expect(canvasColors.height).toBeGreaterThan(0);
    expect(canvasColors.pineGreen).toBeGreaterThan(0);
    expect(canvasColors.pineRed).toBeGreaterThan(0);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });

  test('shows hover actions and TradingView-style settings for lower-pane MACD', async ({ page }) => {
    const consoleErrors: string[] = [];
    const failedResponses: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (response) => {
      if (response.url().startsWith(E2E_BASE_URL) && response.status() >= 400) {
        failedResponses.push(`${response.status()} ${response.url()}`);
      }
    });

    await installMarketMocks(page);
    await page.route(
      (url) => url.pathname === '/api/indicators',
      async (route) => {
        await route.fulfill({
          body: JSON.stringify({ indicators: [] }),
          contentType: 'application/json',
          status: 200,
        });
      },
    );
    await page.route(
      (url) => url.pathname === '/rest/v1/chart_layouts',
      async (route) => {
        if (route.request().method() === 'GET') {
          await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
          return;
        }
        if (route.request().method() === 'POST') {
          await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
          return;
        }
        await route.fulfill({ body: '', status: 204 });
      },
    );
    await signInAsTestUser(page);
    await page.goto('/');

    await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
    const indicatorsMenu = page.locator('#indicators-menu');
    await indicatorsMenu.getByRole('menuitemcheckbox', { name: 'Relative Strength Index Momentum oscillator RSI' }).click();
    await indicatorsMenu.getByRole('menuitemcheckbox', { name: 'MACD Moving average convergence divergence MACD' }).click();
    await expect(page.getByRole('button', { name: 'Indicators, 4 active' })).toBeVisible();
    await page.keyboard.press('Escape');

    const oscillatorRows = page.locator('.indicator-legend-overlay[data-visual-pane="oscillator"] .indicator-legend-row');
    await expect(oscillatorRows).toHaveCount(2);
    await expect(oscillatorRows.nth(0)).toContainText('RSI');
    await expect(oscillatorRows.nth(1)).toContainText('MACD');

    const macdCanvas = page.locator('canvas[aria-label*="MACD"][aria-label$="indicator pane"]');
    await expect(macdCanvas).toBeVisible();
    await expect
      .poll(async () =>
        macdCanvas.evaluate((canvas: HTMLCanvasElement) => {
          const context = canvas.getContext('2d');
          if (!context || canvas.width === 0 || canvas.height === 0) return false;

          const expected = new Set([
            '38,166,154,255',
            '178,223,219,255',
            '255,205,210,255',
            '255,82,82,255',
          ]);
          const found = new Set<string>();
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
          for (let index = 0; index < pixels.length && found.size < expected.size; index += 4) {
            const color = `${pixels[index]},${pixels[index + 1]},${pixels[index + 2]},${pixels[index + 3]}`;
            if (expected.has(color)) found.add(color);
          }
          return found.size === expected.size;
        })
      )
      .toBe(true);
    let macdRow = oscillatorRows.filter({
      hasText: 'MACD',
    });
    await expect(macdRow).toBeVisible();
    await macdRow.hover();
    await expect(macdRow.getByRole('button', { name: 'Settings for MACD' })).toBeVisible();
    await expect(macdRow.getByRole('button', { name: 'Hide MACD' })).toBeVisible();
    await expect(macdRow.getByRole('button', { name: 'Remove MACD' })).toBeVisible();

    await macdRow.getByRole('button', { name: 'More actions for MACD' }).click();
    let macdActions = page.getByRole('menu', { name: 'MACD actions' });
    await expect(macdActions.getByRole('menuitem', { name: 'Move down' })).toBeDisabled();
    await macdActions.getByRole('menuitem', { name: 'Move up' }).click();
    await expect(oscillatorRows.nth(0)).toContainText('MACD');
    await expect(oscillatorRows.nth(1)).toContainText('RSI');

    macdRow = oscillatorRows.filter({ hasText: 'MACD' });
    await macdRow.hover();
    await macdRow.getByRole('button', { name: 'More actions for MACD' }).click();
    macdActions = page.getByRole('menu', { name: 'MACD actions' });
    await expect(macdActions.getByRole('menuitem', { name: 'Move up' })).toBeDisabled();
    await macdActions.getByRole('menuitem', { name: 'Move down' }).click();
    await expect(oscillatorRows.nth(0)).toContainText('RSI');
    await expect(oscillatorRows.nth(1)).toContainText('MACD');

    macdRow = oscillatorRows.filter({ hasText: 'MACD' });
    await macdRow.hover();
    await macdRow.getByRole('button', { name: 'Settings for MACD' }).click();
    const settings = page.getByRole('dialog', { name: 'MACD' });
    await expect(settings.getByLabel('Source')).toHaveValue('close');
    await expect(settings.getByLabel('Fast length')).toHaveValue('12');
    await expect(settings.getByLabel('Slow length')).toHaveValue('26');
    await expect(settings.getByLabel('Signal smoothing')).toHaveValue('9');
    await expect(settings.getByLabel('Oscillator MA type')).toHaveValue('EMA');
    await expect(settings.getByLabel('Signal line MA type')).toHaveValue('EMA');

    await settings.getByLabel('Oscillator MA type').selectOption('SMA');
    await settings.getByLabel('Signal line MA type').selectOption('SMA');
    await expect(settings.getByLabel('Oscillator MA type')).toHaveValue('SMA');
    await expect(settings.getByLabel('Signal line MA type')).toHaveValue('SMA');

    await settings.getByRole('tab', { name: 'Style' }).click();
    const positiveHistogramColor = settings.getByLabel('Histogram positive color');
    const negativeHistogramColor = settings.getByLabel('Histogram negative color');
    await expect(positiveHistogramColor).toHaveValue('#26a69a');
    await expect(negativeHistogramColor).toHaveValue('#ef5350');

    await setColorInputValue(positiveHistogramColor, '#123456');
    await setColorInputValue(negativeHistogramColor, '#654321');
    await expect(positiveHistogramColor).toHaveValue('#123456');
    await expect(negativeHistogramColor).toHaveValue('#654321');
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });

  test('keeps signed-out auth buttons inside the mobile header', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page);

    const layoutState = await page.evaluate(() => {
      const topbar = document.querySelector('.chart-topbar')?.getBoundingClientRect();
      const authCluster = document.querySelector('.signed-out-auth-cluster')?.getBoundingClientRect();

      return {
        authInsideTopbar: Boolean(
          topbar &&
            authCluster &&
            authCluster.top >= topbar.top &&
            authCluster.bottom <= topbar.bottom
        ),
        hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });

    await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();
    expect(layoutState).toEqual({
      authInsideTopbar: true,
      hasHorizontalOverflow: false,
    });
  });
});

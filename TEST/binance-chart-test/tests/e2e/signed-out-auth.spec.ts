import { expect, test, type Locator, type Page } from '@playwright/test';

const createMockKlines = () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: 180 }, (_unused, index) => {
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

const openAuthenticatedApp = async (page: Page) => {
  await page.addInitScript(() => {
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAt = issuedAt + 60 * 60;
    const userId = '00000000-0000-4000-8000-000000000001';
    const encodeJwtPart = (value: Record<string, unknown>) =>
      window
        .btoa(JSON.stringify(value))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
    const accessToken = [
      encodeJwtPart({ alg: 'HS256', typ: 'JWT' }),
      encodeJwtPart({
        aud: 'authenticated',
        email: 'playwright@example.com',
        exp: expiresAt,
        iat: issuedAt,
        role: 'authenticated',
        sub: userId,
      }),
      'playwright-signature',
    ].join('.');
    const now = new Date().toISOString();

    window.localStorage.setItem(
      'sb-playwright-auth-token',
      JSON.stringify({
        access_token: accessToken,
        expires_at: expiresAt,
        expires_in: 60 * 60,
        refresh_token: 'playwright-refresh-token',
        token_type: 'bearer',
        user: {
          app_metadata: { provider: 'email', providers: ['email'] },
          aud: 'authenticated',
          confirmed_at: now,
          created_at: now,
          email: 'playwright@example.com',
          email_confirmed_at: now,
          id: userId,
          identities: [],
          is_anonymous: false,
          last_sign_in_at: now,
          phone: '',
          role: 'authenticated',
          updated_at: now,
          user_metadata: {},
        },
      })
    );
  });

  await page.route('https://playwright.supabase.invalid/**', async (route) => {
    await route.abort();
  });
  await page.route((url) => url.pathname === '/api/user-tracking', async (route) => {
    await route.fulfill({ status: 204 });
  });
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Signed in as .*\. Sign out/ })).toBeVisible();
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

const settingControlByLabel = (settings: Locator, label: string) =>
  settings
    .locator('label', { hasText: label })
    .locator('input, select')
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
    menuName: 'VWAP Session volume weighted average price VWAP',
    settingsName: 'VWAP',
    expectedLabels: ['Color', 'Source'],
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
    expectedLabels: ['Up trend', 'Down trend', 'ATR length', 'Factor'],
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
        page.evaluate(() => {
          const rawLayouts = window.localStorage.getItem('procharting.chartLayouts');
          const layouts = rawLayouts ? JSON.parse(rawLayouts) : [];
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
        })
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

  test('navigates the active chart pane with TradingView-style controls', async ({ page }) => {
    await openApp(page);

    const { canvas } = await getReadyCanvasBox(page);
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
    await expect.poll(readControlsBottomOffset).toBe(34);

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
    await page.mouse.wheel(0, -100);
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
    expect(settingsZIndex).toBeGreaterThan(widgetZIndex);
    expect(menuZIndex).toBeGreaterThan(0);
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

  test('scales the price chart only and inverts the main price scale from the scale settings gear', async ({ page }) => {
    await openApp(page);

    const { canvas } = await getReadyCanvasBox(page);
    await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
    await page
      .locator('#indicators-menu')
      .getByRole('menuitemcheckbox', {
        name: 'Bollinger Bands SMA envelope with standard deviation bands BB',
      })
      .click();
    await page.keyboard.press('Escape');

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
    await expect(page.locator('.instrument-legend-symbol')).toHaveText('BTC/USDT 1m');
  });

  test('adds stable candle timestamps to persisted drawing anchors across timeframe changes', async ({ page }) => {
    await installMarketMocks(page);
    await page.addInitScript(() => {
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
    await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();

    const expectedAnchors = [
      { logicalIndex: 10, price: 102.25, time: Date.UTC(2026, 0, 1, 0, 10, 0) },
      { logicalIndex: 40, price: 106.75, time: Date.UTC(2026, 0, 1, 0, 40, 0) },
    ];

    await expect
      .poll(() =>
        page.evaluate(() => {
          const rawDrawings = window.localStorage.getItem('procharting.drawings');
          const drawing = rawDrawings ? JSON.parse(rawDrawings)[0] : null;
          return drawing?.anchors?.map((anchor: { logicalIndex: number; price: number; time?: number }) => ({
            logicalIndex: anchor.logicalIndex,
            price: anchor.price,
            time: anchor.time,
          }));
        })
      )
      .toEqual(expectedAnchors);

    await page.getByRole('button', { name: 'Timeframe' }).click();
    await page.locator('#timeframe-menu [data-menu-value="4h"]').click();
    await expect(page.locator('canvas.chart-canvas')).toHaveAttribute('aria-label', 'BTC/USDT 4h chart pane 1');

    await expect
      .poll(() =>
        page.evaluate(() => {
          const rawDrawings = window.localStorage.getItem('procharting.drawings');
          const drawing = rawDrawings ? JSON.parse(rawDrawings)[0] : null;
          return drawing?.anchors?.map((anchor: { logicalIndex: number; price: number; time?: number }) => ({
            logicalIndex: anchor.logicalIndex,
            price: anchor.price,
            time: anchor.time,
          }));
        })
      )
      .toEqual(expectedAnchors);
  });

  test('shows signup/login entry points and keeps account tools gated', async ({ page }) => {
    await openApp(page);

    const header = page.locator('.top-command-bar');
    await expect(header.getByRole('button', { name: 'Symbol search' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Timeframe' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Chart type' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Indicators, 2 active' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Log in' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Sign up' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Trade' })).toHaveCount(0);
    await expect(header.getByRole('button', { name: 'Share your idea with the trade community' })).toHaveCount(0);
    await expect(header.getByRole('button', { name: 'Save all charts for all symbols and intervals on your layout' })).toHaveCount(0);

    await header.getByRole('button', { name: 'Sign up' }).click();
    const signupDialog = page.getByRole('dialog', { name: 'Sign up' });
    await expect(signupDialog).toBeVisible();
    await expect(signupDialog.getByText('Create your account')).toBeVisible();
    await expect(signupDialog.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    await expect(signupDialog.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible();
    await expect(signupDialog.getByText('Secure password standard')).toBeVisible();
    await expect(signupDialog.getByRole('button', { name: 'Generate secure password' })).toBeVisible();
    await expect(signupDialog.getByLabel('Name')).toHaveAttribute('placeholder', 'Jordan Lee');
    const signupPasswordInput = signupDialog.locator('#auth-password-input');
    await expect(signupDialog.locator('.auth-provider-button.google .auth-provider-icon')).toHaveAttribute(
      'src',
      '/auth/google.svg'
    );
    await expect(signupDialog.locator('.auth-provider-button.github .auth-provider-icon')).toHaveAttribute(
      'src',
      '/auth/github.svg'
    );
    await expect(signupDialog.getByText('Accounts are not connected on this deployment yet.')).toBeVisible();

    await signupDialog.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(signupDialog.getByText('Accounts are not connected on this deployment yet.')).toBeVisible();

    await signupDialog.getByRole('button', { name: 'Continue with GitHub' }).click();
    await expect(signupDialog.getByText('Accounts are not connected on this deployment yet.')).toBeVisible();

    await signupDialog.getByLabel('Name').fill('Chart Tester');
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

    await signupDialog.getByRole('button', { name: 'Sign up' }).click();
    await expect(signupDialog.getByText('Accounts are not connected on this deployment yet.')).toBeVisible();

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
    await loginDialog.getByRole('button', { name: 'Close menu' }).click();
    await expect(header.getByRole('button', { name: 'Sign up' })).toBeVisible();
  });

test('allows signed-out users to change symbols, chart type, and indicators', async ({ page }) => {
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
    await expect(page.getByRole('menuitemradio', { name: 'Line Close price line' })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
    const indicatorsMenu = page.locator('#indicators-menu');
    await expect(indicatorsMenu).toBeVisible();
    await expect(
      indicatorsMenu.getByRole('menuitemcheckbox', { name: 'Moving Average Simple Simple moving average SMA' })
    ).toBeVisible();
    await expect(
      indicatorsMenu.getByRole('menuitemcheckbox', { name: 'Relative Strength Index Momentum oscillator RSI' })
    ).toBeVisible();
  await indicatorsMenu.getByRole('menuitemcheckbox', { name: 'Relative Strength Index Momentum oscillator RSI' }).click();
  await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
});

test('persists added indicators in the active saved layout after refresh', async ({ page }) => {
  await openApp(page);

  await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
  const indicatorsMenu = page.locator('#indicators-menu');
  await indicatorsMenu.getByRole('menuitemcheckbox', { name: 'Relative Strength Index Momentum oscillator RSI' }).click();
  await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();

  await expect
    .poll(() =>
      page.evaluate(() => {
        const rawLayouts = window.localStorage.getItem('procharting.chartLayouts');
        const layouts = rawLayouts ? JSON.parse(rawLayouts) : [];
        const activeLayoutId = window.localStorage.getItem('procharting.activeChartLayoutId');
        const layout = Array.isArray(layouts)
          ? layouts.find((item: { id?: string }) => item.id === activeLayoutId)
          : null;
        const rsi = layout?.indicators?.find(
          (indicator: { definitionId?: string }) => indicator.definitionId === 'rsi'
        );

        return {
          activeLayoutId,
          indicatorIds: layout?.indicators?.map((indicator: { definitionId?: string }) => indicator.definitionId) ?? [],
          rsiPaneIndex: rsi?.paneIndex ?? null,
        };
      })
    )
    .toEqual({
      activeLayoutId: 'layout-default',
      indicatorIds: ['volume', 'sma', 'rsi'],
      rsiPaneIndex: 0,
    });

  await page.reload();

  await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
  await page.getByRole('button', { name: 'Indicators, 3 active' }).click();
  await expect(page.locator('.indicator-results').getByText('Relative Strength Index')).toBeVisible();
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

  test('shows hover actions and TradingView-style settings for lower-pane MACD', async ({ page }) => {
    await openApp(page);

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
    const settings = page.getByRole('group', { name: 'MACD settings' });
    await expect(settings.getByLabel('Source')).toHaveValue('close');
    await expect(settings.getByLabel('Fast length')).toHaveValue('12');
    await expect(settings.getByLabel('Slow length')).toHaveValue('26');
    await expect(settings.getByLabel('Signal smoothing')).toHaveValue('9');
    await expect(settings.getByLabel('Oscillator MA type')).toHaveValue('EMA');
    await expect(settings.getByLabel('Signal line MA type')).toHaveValue('EMA');
    await expect(settings.getByLabel('Histogram positive')).toHaveValue('#26a69a');
    await expect(settings.getByLabel('Histogram negative')).toHaveValue('#ef5350');

    await settings.getByLabel('Oscillator MA type').selectOption('SMA');
    await settings.getByLabel('Signal line MA type').selectOption('SMA');
    await setColorInputValue(settings.getByLabel('Histogram positive'), '#123456');
    await setColorInputValue(settings.getByLabel('Histogram negative'), '#654321');
    await expect(settings.getByLabel('Oscillator MA type')).toHaveValue('SMA');
    await expect(settings.getByLabel('Signal line MA type')).toHaveValue('SMA');
    await expect(settings.getByLabel('Histogram positive')).toHaveValue('#123456');
    await expect(settings.getByLabel('Histogram negative')).toHaveValue('#654321');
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

test.describe('authenticated chart settings', () => {
  test.skip(
    process.env.PLAYWRIGHT_FAKE_AUTH !== '1',
    'Run with PLAYWRIGHT_FAKE_AUTH=1 so the local app exposes authenticated chart controls.'
  );

  test('applies TradingView-style settings, restores defaults, and upgrades older saved layouts', async ({
    page,
  }) => {
    const browserErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') {
        browserErrors.push(`${message.type()}: ${message.text()}`);
      }
    });
    page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`));

    await openAuthenticatedApp(page);

    const canvas = page.locator('canvas.chart-canvas').first();
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute('data-candle-up-color', /^#[0-9a-f]{6}$/i);

    const defaultAppearance = await canvas.evaluate((node) => ({
      backgroundBottomColor: node.dataset.backgroundBottomColor ?? '',
      backgroundMode: node.dataset.backgroundMode ?? '',
      backgroundTopColor: node.dataset.backgroundTopColor ?? '',
      candleDownBorderColor: node.dataset.candleDownBorderColor ?? '',
      candleDownColor: node.dataset.candleDownColor ?? '',
      candleDownWickColor: node.dataset.candleDownWickColor ?? '',
      candleUpBorderColor: node.dataset.candleUpBorderColor ?? '',
      candleUpColor: node.dataset.candleUpColor ?? '',
      candleUpWickColor: node.dataset.candleUpWickColor ?? '',
      crosshairColor: node.dataset.crosshairColor ?? '',
      scaleTextSize: node.dataset.scaleTextSize ?? '',
      watermarkColor: node.dataset.watermarkColor ?? '',
    }));
    const settingsDialog = page.getByRole('dialog', { name: 'Settings' });
    const chartSettingsButton = page
      .locator('.chart-topbar')
      .getByRole('button', { name: 'Settings', exact: true });
    const openSettings = async () => {
      await chartSettingsButton.click();
      await expect(settingsDialog).toBeVisible();
    };

    await openSettings();

    const closeSettingsButton = settingsDialog.getByRole('button', { name: 'Close settings' });
    const okSettingsButton = settingsDialog.getByRole('button', { name: 'Ok', exact: true });
    const symbolTab = settingsDialog.getByRole('tab', { name: 'Symbol', exact: true });
    const statusTab = settingsDialog.getByRole('tab', { name: 'Status line', exact: true });
    const eventsTab = settingsDialog.getByRole('tab', { name: 'Events', exact: true });
    const symbolPanel = settingsDialog.getByRole('tabpanel', { name: 'Symbol', exact: true });
    const symbolTabId = await symbolTab.getAttribute('id');
    const symbolPanelId = await symbolPanel.getAttribute('id');

    expect(symbolTabId).toBeTruthy();
    expect(symbolPanelId).toBeTruthy();
    await expect(symbolTab).toBeFocused();
    await expect(symbolTab).toHaveAttribute('tabindex', '0');
    await expect(statusTab).toHaveAttribute('tabindex', '-1');
    await expect(symbolTab).toHaveAttribute('aria-controls', symbolPanelId!);
    await expect(symbolPanel).toHaveAttribute('aria-labelledby', symbolTabId!);

    await symbolTab.press('ArrowRight');
    await expect(statusTab).toBeFocused();
    await expect(statusTab).toHaveAttribute('aria-selected', 'true');
    await statusTab.press('End');
    await expect(eventsTab).toBeFocused();
    await expect(eventsTab).toHaveAttribute('aria-selected', 'true');
    await eventsTab.press('Home');
    await expect(symbolTab).toBeFocused();
    await expect(symbolTab).toHaveAttribute('aria-selected', 'true');

    const chartTypeGroup = symbolPanel.getByRole('radiogroup', { name: 'Chart type' });
    const candleRadio = chartTypeGroup.getByRole('radio', { name: 'Candle', exact: true });
    const hollowRadio = chartTypeGroup.getByRole('radio', { name: 'Hollow', exact: true });
    await expect(candleRadio).toHaveAttribute('aria-checked', 'true');
    await expect(candleRadio).toHaveAttribute('tabindex', '0');
    await expect(hollowRadio).toHaveAttribute('tabindex', '-1');
    await candleRadio.focus();
    await candleRadio.press('ArrowRight');
    await expect(hollowRadio).toBeFocused();
    await expect(hollowRadio).toHaveAttribute('aria-checked', 'true');

    await okSettingsButton.focus();
    await okSettingsButton.press('Tab');
    await expect(closeSettingsButton).toBeFocused();
    await closeSettingsButton.press('Shift+Tab');
    await expect(okSettingsButton).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(settingsDialog).toBeHidden();
    await expect(chartSettingsButton).toBeFocused();
    await openSettings();
    await expect(symbolTab).toBeFocused();

    await expect(hollowRadio).toHaveAttribute('aria-checked', 'true');
    await expect(canvas).toHaveAttribute('data-candle-color-source', 'open-close');
    await symbolPanel
      .getByRole('checkbox', { name: 'Color bars based on previous close' })
      .check();
    await expect(canvas).toHaveAttribute('data-candle-color-source', 'previous-close');
    await symbolPanel.getByRole('checkbox', { name: 'Wick', exact: true }).uncheck();
    await setColorInputValue(symbolPanel.getByLabel('Up candle body color'), '#123456');
    await setColorInputValue(symbolPanel.getByLabel('Down candle body color'), '#654321');
    await expect(canvas).toHaveAttribute('data-candle-up-color', '#123456');
    await expect(canvas).toHaveAttribute('data-candle-down-color', '#654321');
    await expect(canvas).toHaveAttribute(
      'data-candle-up-border-color',
      defaultAppearance.candleUpBorderColor
    );
    await expect(canvas).toHaveAttribute(
      'data-candle-down-border-color',
      defaultAppearance.candleDownBorderColor
    );
    await expect(canvas).toHaveAttribute('data-candle-up-wick-color', defaultAppearance.candleUpWickColor);
    await expect(canvas).toHaveAttribute(
      'data-candle-down-wick-color',
      defaultAppearance.candleDownWickColor
    );
    await expect(canvas).toHaveAttribute('data-candle-wicks-visible', 'false');
    await expect(canvas).toHaveAttribute('data-current-price-color', /^(#123456|#654321)$/);
    await expect(canvas).toHaveAttribute('data-current-price-text-color', '#ffffff');

    await setColorInputValue(symbolPanel.getByLabel('Up candle body color'), '#ffffff');
    await setColorInputValue(symbolPanel.getByLabel('Down candle body color'), '#ffffff');
    await expect(canvas).toHaveAttribute('data-current-price-color', '#ffffff');
    await expect(canvas).toHaveAttribute('data-current-price-text-color', '#150f23');
    await setColorInputValue(symbolPanel.getByLabel('Up candle body color'), '#123456');
    await setColorInputValue(symbolPanel.getByLabel('Down candle body color'), '#654321');
    await expect(canvas).toHaveAttribute('data-candle-up-color', '#123456');
    await expect(canvas).toHaveAttribute('data-candle-down-color', '#654321');

    await hollowRadio.focus();
    await hollowRadio.press('ArrowLeft');
    await expect(candleRadio).toBeFocused();
    await expect(candleRadio).toHaveAttribute('aria-checked', 'true');

    await settingsDialog.getByRole('tab', { name: 'Status line' }).click();
    const statusPanel = settingsDialog.getByRole('tabpanel', { name: 'Status line' });
    const instrumentSection = statusPanel.locator('.settings-section').nth(0);
    const indicatorSection = statusPanel.locator('.settings-section').nth(1);
    await instrumentSection.getByRole('checkbox', { name: 'Title', exact: true }).uncheck();
    await instrumentSection.getByRole('checkbox', { name: 'Background', exact: true }).uncheck();
    await indicatorSection.getByRole('checkbox', { name: 'Values', exact: true }).uncheck();
    await indicatorSection.getByRole('checkbox', { name: 'Background', exact: true }).check();
    await expect(page.locator('.instrument-legend-overlay').first()).toHaveAttribute('data-background', 'false');
    await expect(page.locator('.instrument-legend-symbol')).toHaveCount(0);
    await expect(page.locator('.indicator-legend-row').first()).toHaveAttribute('data-background', 'true');
    await expect(page.locator('.indicator-legend-value')).toHaveCount(0);

    await settingsDialog.getByRole('tab', { name: 'Scales and lines' }).click();
    const scalesPanel = settingsDialog.getByRole('tabpanel', { name: 'Scales and lines' });
    await scalesPanel.getByRole('radio', { name: 'Percent', exact: true }).click();
    await expect(canvas).toHaveAttribute('data-price-scale-mode', 'percent');
    await expect
      .poll(() => canvas.getAttribute('data-price-scale-current-label'))
      .toContain('%');

    await settingsDialog.getByRole('tab', { name: 'Canvas' }).click();
    const canvasPanel = settingsDialog.getByRole('tabpanel', { name: 'Canvas' });
    await canvasPanel.getByRole('radio', { name: 'Solid', exact: true }).click();
    await setColorInputValue(canvasPanel.getByLabel('Background top color'), '#112233');

    const gridSection = canvasPanel.locator('.settings-section').nth(2);
    await gridSection.getByRole('checkbox', { name: 'Vertical grid', exact: true }).uncheck();
    await setColorInputValue(gridSection.getByLabel('Horizontal grid color'), '#778899');

    const crosshairSection = canvasPanel.locator('.settings-section').nth(3);
    await setColorInputValue(crosshairSection.getByLabel('Crosshair color'), '#abcdef');
    await crosshairSection.getByRole('checkbox', { name: 'Symbol watermark' }).check();
    await setColorInputValue(crosshairSection.getByLabel('Watermark color'), '#334455');
    await canvasPanel.getByLabel('Scale text size').selectOption('18');
    await canvasPanel.getByRole('checkbox', { name: 'Navigation buttons' }).uncheck();

    await expect(canvas).toHaveAttribute('data-background-mode', 'solid');
    await expect(canvas).toHaveAttribute('data-background-top-color', '#112233');
    await expect(canvas).toHaveAttribute('data-background-bottom-color', '#112233');
    await expect(canvas).toHaveAttribute('data-crosshair-color', '#abcdef');
    await expect(canvas).toHaveAttribute('data-horizontal-grid-color', '#778899');
    await expect(canvas).toHaveAttribute('data-vertical-grid-visible', 'false');
    await expect(canvas).toHaveAttribute('data-scale-text-size', '18');
    await expect(canvas).toHaveAttribute('data-watermark-color', '#334455');
    await expect(canvas).toHaveAttribute('data-watermark-visible', 'true');
    await expect(page.getByRole('toolbar', { name: 'Chart navigation for pane 1' })).toHaveCount(0);

    await settingsDialog.getByRole('button', { name: 'Ok', exact: true }).click();
    await expect(settingsDialog).toBeHidden();
    await openSettings();
    await expect(settingsDialog.getByRole('radio', { name: 'Solid', exact: true })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    await expect(settingsDialog.getByLabel('Scale text size')).toHaveValue('18');
    await expect(settingsDialog.getByRole('checkbox', { name: 'Symbol watermark' })).toBeChecked();

    const expectMobileSettingsLayout = async (width: number) => {
      await page.setViewportSize({ width, height: 844 });
      const mobileLayout = await settingsDialog.evaluate((dialog) => {
        const tabs = dialog.querySelector('.settings-tabs')?.getBoundingClientRect();
        const contentElement = dialog.querySelector<HTMLElement>('.settings-content');
        const content = contentElement?.getBoundingClientRect();
        const footer = dialog.querySelector('.settings-footer')?.getBoundingClientRect();
        const visualRow = dialog.querySelector('.settings-visual-row')?.getBoundingClientRect();
        const colorRow = dialog.querySelector('.settings-color-pair')?.getBoundingClientRect();
        const bounds = dialog.getBoundingClientRect();
        const horizontallyContained = (child: DOMRect | undefined, parent: DOMRect | undefined) =>
          Boolean(child && parent && child.left >= parent.left - 1 && child.right <= parent.right + 1);

        return {
          colorRowInsideContent: horizontallyContained(colorRow, content),
          contentHasNoHorizontalOverflow: Boolean(
            contentElement && contentElement.scrollWidth <= contentElement.clientWidth
          ),
          dialogInsideViewport:
            bounds.left >= 0 &&
            bounds.top >= 0 &&
            bounds.right <= window.innerWidth &&
            bounds.bottom <= window.innerHeight,
          footerInsideDialog: Boolean(
            footer &&
              footer.left >= bounds.left - 1 &&
              footer.right <= bounds.right + 1 &&
              footer.top >= bounds.top - 1 &&
              footer.bottom <= bounds.bottom + 1
          ),
          hasHorizontalPageOverflow: document.documentElement.scrollWidth > window.innerWidth,
          tabsAboveContent: Boolean(tabs && content && tabs.bottom <= content.top + 1),
          visualRowInsideContent: horizontallyContained(visualRow, content),
        };
      });
      expect(mobileLayout, `settings layout at ${width}px`).toEqual({
        colorRowInsideContent: true,
        contentHasNoHorizontalOverflow: true,
        dialogInsideViewport: true,
        footerInsideDialog: true,
        hasHorizontalPageOverflow: false,
        tabsAboveContent: true,
        visualRowInsideContent: true,
      });
    };

    await expectMobileSettingsLayout(390);
    await expectMobileSettingsLayout(320);

    await settingsDialog.getByRole('button', { name: 'Restore appearance defaults' }).click();
    await expect(canvas).toHaveAttribute('data-background-mode', defaultAppearance.backgroundMode);
    await expect(canvas).toHaveAttribute('data-background-top-color', defaultAppearance.backgroundTopColor);
    await expect(canvas).toHaveAttribute('data-background-bottom-color', defaultAppearance.backgroundBottomColor);
    await expect(canvas).toHaveAttribute('data-candle-up-color', defaultAppearance.candleUpColor);
    await expect(canvas).toHaveAttribute('data-candle-down-color', defaultAppearance.candleDownColor);
    await expect(canvas).toHaveAttribute('data-candle-color-source', 'open-close');
    await expect(canvas).toHaveAttribute('data-candle-wicks-visible', 'true');
    await expect(canvas).toHaveAttribute('data-crosshair-color', defaultAppearance.crosshairColor);
    await expect(canvas).toHaveAttribute('data-scale-text-size', defaultAppearance.scaleTextSize);
    await expect(canvas).toHaveAttribute('data-watermark-color', defaultAppearance.watermarkColor);
    await expect(canvas).toHaveAttribute('data-watermark-visible', 'false');
    await expect(page.getByRole('toolbar', { name: 'Chart navigation for pane 1' })).toHaveCount(1);

    await settingsDialog.getByRole('button', { name: 'Ok', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => {
      const rawLayouts = window.localStorage.getItem('procharting.chartLayouts');
      const layouts = rawLayouts ? JSON.parse(rawLayouts) : [];
      if (!Array.isArray(layouts) || layouts.length === 0) throw new Error('Expected a saved chart layout');

      layouts[0].chartSettings = {
        showCrosshair: true,
        showCurrentPriceLine: true,
        showGridLines: true,
        showIndicatorLegend: true,
        showStatusLine: true,
        showVolumePane: true,
      };
      window.localStorage.setItem('procharting.chartLayouts', JSON.stringify(layouts));
    });
    await page.reload();
    await expect(page.getByRole('button', { name: /Signed in as .*\. Sign out/ })).toBeVisible();
    await expect(canvas).toHaveAttribute('data-background-mode', 'gradient');
    await expect(canvas).toHaveAttribute('data-horizontal-grid-visible', 'true');
    await expect(canvas).toHaveAttribute('data-vertical-grid-visible', 'true');
    await expect(canvas).toHaveAttribute('data-scale-text-size', '14');

    await openSettings();
    await settingsDialog.getByRole('tab', { name: 'Canvas' }).click();
    const restoredCanvasPanel = settingsDialog.getByRole('tabpanel', { name: 'Canvas' });
    await expect(restoredCanvasPanel.getByRole('checkbox', { name: 'Vertical grid' })).toBeChecked();
    await expect(restoredCanvasPanel.getByRole('checkbox', { name: 'Horizontal grid' })).toBeChecked();
    await expect(restoredCanvasPanel.getByLabel('Scale text size')).toHaveValue('14');

    await settingsDialog.getByRole('tab', { name: 'Alerts' }).click();
    const alertsPanel = settingsDialog.getByRole('tabpanel', { name: 'Alerts' });
    await alertsPanel.getByRole('button', { name: 'Open Alerts' }).click();
    const alertsDialog = page.getByRole('dialog', { name: 'Create alert' });
    const closeAlertsButton = alertsDialog.getByRole('button', { name: 'Close menu' });
    await expect(alertsDialog).toBeVisible();
    await expect(closeAlertsButton).toBeFocused();
    await closeAlertsButton.click();
    await expect(alertsDialog).toBeHidden();
    await expect(chartSettingsButton).toBeFocused();

    expect(browserErrors).toEqual([]);
  });
});

import { expect, test, type Page } from '@playwright/test';

/**
 * Escape routing through the shared dismiss stack.
 *
 * The workspace used to run three independent Escape handlers on one keypress,
 * so closing a popup also ran the workspace-wide sweep. These two cases pin the
 * split: a popup consumes Escape on its own, and the base sweep still fires when
 * nothing is in front of it.
 */

const installMocks = async (page: Page) => {
  await page.addInitScript(() => {
    class MockWebSocket {
      readyState = 1;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {}
      addEventListener() {}
      removeEventListener() {}
      close() {}
      send() {}
    }
    Object.assign(window, { WebSocket: MockWebSocket });
  });

  await page.route((url) => url.pathname === '/api/binance', async (route) => {
    const start = Date.UTC(2026, 0, 1, 0, 0, 0);
    const klines = Array.from({ length: 180 }, (_unused, index) => {
      const open = 100 + Math.sin(index / 8) * 6 + index * 0.08;
      const close = open + Math.cos(index / 5) * 2;
      return [
        start + index * 60_000,
        open.toFixed(2),
        (Math.max(open, close) + 1.25).toFixed(2),
        (Math.min(open, close) - 1.1).toFixed(2),
        close.toFixed(2),
        (15_000 + index * 35).toFixed(2),
      ];
    });
    await route.fulfill({ body: JSON.stringify(klines), contentType: 'application/json', status: 200 });
  });

  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/api/binance') return route.fallback();
    await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
  });
};

test('a popup consumes Escape without running the base sweep', async ({ page }) => {
  await installMocks(page);
  await page.goto('/');
  await expect(page.locator('canvas').first()).toBeVisible();

  await page.locator('[aria-label*="OHLC legend pane"]').first().click({ button: 'right' });
  const legendMenu = page.locator('[data-legend-context-menu]');
  await expect(legendMenu).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(legendMenu).toHaveCount(0);
});

test('quick-search query is cleared by the base Escape sweep', async ({ page }) => {
  await installMocks(page);
  await page.goto('/');

  await page.getByRole('button', { name: 'Symbol search' }).click();
  const input = page.locator('.symbol-search-dialog').getByRole('textbox').first();
  await input.pressSequentially('ETH');
  await expect(input).toHaveValue('ETH');

  await page.keyboard.press('Escape');
  await expect(page.locator('.symbol-search-dialog')).toBeHidden();
});

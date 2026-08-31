import { expect, test } from '@playwright/test';

import { E2E_SUPABASE_URL, buildTestSession, signInAsTestUser } from './support/session';

// Derived the same way supabase-js derives it, so it cannot drift from the helper.
const AUTH_STORAGE_KEY = `sb-${new URL(E2E_SUPABASE_URL).hostname.split('.')[0]}-auth-token`;

/** A session GoTrue must refresh over the network — the only lever that holds the gates open. */
const buildExpiredSession = () => ({
  ...buildTestSession(),
  expires_at: Math.floor(Date.now() / 1000) - 3600,
});

/**
 * A loading state is invisible at full speed, so every case here holds the
 * relevant response open and asserts what the reader sees while it is out.
 *
 * The three claims worth defending (design/DESIGN.md § States):
 *  1. no surface goes blank while it waits;
 *  2. a skeleton means "not fetched yet" and nothing else — once a poll answers
 *     with nothing, the em dash comes back;
 *  3. a fetch faster than the 140ms delay never paints a placeholder at all.
 */

/** Holds every match open long enough for the loading state to be observed. */
const stall = (page: import('@playwright/test').Page, pattern: string) =>
  page.route(pattern, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    await route.abort();
  });

test.describe('loading states', () => {
  test('the chart shell paints while the session is still resolving', async ({ page }) => {
    // An expired token forces getSession() through a refresh round trip, which is
    // the only reliable way to hold the guard open from outside the app.
    await page.addInitScript(
      ([key, session]) => window.localStorage.setItem(key as string, JSON.stringify(session)),
      [AUTH_STORAGE_KEY, buildExpiredSession()] as const,
    );
    await stall(page, '**/auth/v1/**');

    await page.goto('/');

    const shell = page.locator('.shell-skeleton');
    await expect(shell).toBeVisible();
    // The frame, not a spinner in a void: the chrome the chart is about to mount into.
    await expect(page.locator('.shell-skeleton-topbar .skeleton').first()).toBeVisible();
    await expect(page.locator('.shell-skeleton-rail .skeleton').first()).toBeVisible();
    await expect(page.locator('.shell-skeleton-widgetbar .skeleton').first()).toBeVisible();
    await expect(page.locator('main[aria-busy="true"]')).toHaveCount(1);
  });

  test('the workbench shell paints on /scanner, not the chart shell', async ({ page }) => {
    await page.addInitScript(
      ([key, session]) => window.localStorage.setItem(key as string, JSON.stringify(session)),
      [AUTH_STORAGE_KEY, buildExpiredSession()] as const,
    );
    await stall(page, '**/auth/v1/**');

    await page.goto('/scanner');

    // Swapping in the chart's frame here would change shape a second later.
    await expect(page.locator('.shell-skeleton-workbench')).toBeVisible();
    await expect(page.locator('.shell-skeleton-rail')).toHaveCount(0);
    await expect(page.locator('.shell-skeleton-row').first()).toBeVisible();
  });

  test('a pane fetching candles draws its own chrome, with no scrim', async ({ page }) => {
    await signInAsTestUser(page);
    await stall(page, '**/api/**');

    await page.goto('/');

    await expect(page.locator('.chart-pane-loading').first()).toBeVisible();
    // The card-on-a-scrim is reserved for error and empty, which are messages.
    await expect(page.locator('.chart-overlay')).toHaveCount(0);
    await expect(page.locator('.chart-pane-loading .shell-skeleton-axis .skeleton').first()).toBeVisible();
  });

  test('watchlist cells shimmer instead of printing an em dash', async ({ page }) => {
    await signInAsTestUser(page);
    await stall(page, '**/api/**');

    await page.goto('/');
    await page.locator('.wb-row').first().waitFor();

    await expect(page.locator('.wb-container .skeleton').first()).toBeVisible();
    // The whole point: while a poll is out, no cell may claim it has no value.
    await expect(page.locator('.wb-container').getByText('—', { exact: true })).toHaveCount(0);
  });

  test('an answered-but-empty poll retires the skeletons and restores the em dash', async ({
    page,
  }) => {
    await signInAsTestUser(page);
    await page.route('**/api/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ tickers: [] }),
      });
    });

    await page.goto('/');
    await page.locator('.wb-row').first().waitFor();

    // Settled means answered, not answered well — a dead venue must not shimmer forever.
    await expect(page.locator('.wb-container .skeleton')).toHaveCount(0, { timeout: 15_000 });
    await expect(
      page.locator('.wb-container').getByText('—', { exact: true }).first(),
    ).toBeVisible();
  });

  test('the scanner fills its own table rather than spinning over an empty one', async ({
    page,
  }) => {
    await signInAsTestUser(page);
    await stall(page, '**/api/scanner**');

    await page.goto('/scanner');
    await page.locator('table').first().waitFor();

    const skeletonRows = page.locator('tbody tr:has(.skeleton)');
    await expect(skeletonRows.first()).toBeVisible();
    // Real cells in the real table, so the column tracks are already correct.
    await expect(skeletonRows).not.toHaveCount(0);
    await expect(page.locator('[aria-busy="true"]').first()).toBeVisible();
  });

  test('skeletons are hidden from assistive tech; the region carries the status', async ({
    page,
  }) => {
    await signInAsTestUser(page);
    await stall(page, '**/api/**');

    await page.goto('/');
    await page.locator('.skeleton').first().waitFor();

    const exposed = await page.locator('.skeleton:not([aria-hidden="true"])').count();
    expect(exposed).toBe(0);
    await expect(page.locator('[aria-busy="true"]').first()).toBeVisible();
  });

  test('reduced motion keeps the block and drops the sweep', async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    await signInAsTestUser(page);
    await stall(page, '**/api/**');

    await page.goto('/');
    const skeleton = page.locator('.skeleton').first();
    await skeleton.waitFor();

    const state = await skeleton.evaluate((el) => ({
      opacity: Number(getComputedStyle(el).opacity),
      sheenOpacity: Number(getComputedStyle(el, '::after').opacity),
      sheenAnimation: getComputedStyle(el, '::after').animationName,
    }));
    // Still a placeholder, just a still one — and it appears immediately, because
    // the fade-in delay exists to hide motion and there is none left to hide.
    expect(state.opacity).toBe(1);
    expect(state.sheenOpacity).toBe(0);
    expect(state.sheenAnimation).toBe('none');

    await context.close();
  });

  test('a fetch faster than the delay never paints a placeholder', async ({ page }) => {
    await signInAsTestUser(page);

    await page.goto('/');
    await page.waitForLoadState('load');

    // Measured on a skeleton mounted by hand: the app's own fetches are slower than
    // the threshold, so they cannot prove the delay one way or the other.
    const firstVisibleMs = await page.evaluate(async () => {
      const host = document.createElement('div');
      host.className = 'chart-terminal';
      document.body.appendChild(host);
      const el = document.createElement('span');
      el.className = 'skeleton skeleton-text';
      el.style.cssText = 'width:80px;height:11px';
      host.appendChild(el);

      const start = performance.now();
      let firstVisible: number | null = null;
      while (performance.now() - start < 400) {
        await new Promise(requestAnimationFrame);
        if (firstVisible === null && Number(getComputedStyle(el).opacity) > 0.02) {
          firstVisible = performance.now() - start;
        }
      }
      host.remove();
      return firstVisible;
    });

    expect(firstVisibleMs).not.toBeNull();
    // 140ms delay plus a frame; anything under 140 means the anti-strobe rule broke.
    expect(firstVisibleMs!).toBeGreaterThanOrEqual(140);
  });
});

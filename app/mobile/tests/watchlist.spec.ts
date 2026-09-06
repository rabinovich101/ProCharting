import { expect, test } from '@playwright/test';

test('Watchlist opens first and other destinations stay outside this phase', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^SPX,/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Watchlist', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('tab', { name: 'Chart, coming later' })).toBeDisabled();
  await expect(page.getByRole('tab', { name: 'Explore, coming later' })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('search matches companies, clears, and explains an empty result', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Search watchlist' }).click();
  const search = page.getByPlaceholder('Search symbol or name');
  await search.fill('apple');
  await expect(page.getByRole('button', { name: /^AAPL,/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^SPX,/ })).toHaveCount(0);
  await search.fill('unknown-company');
  await expect(page.getByText('No symbols found')).toBeVisible();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.getByRole('button', { name: /^SPX,/ })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel search' }).click();
  await expect(search).toHaveCount(0);
});

test('list switching, sorting and quote details work', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Stocks list', exact: true }).click();
  await expect(page.getByRole('button', { name: /^MSFT,/ })).toBeVisible();
  await page.getByRole('button', { name: 'Watchlist options' }).click();
  await page.getByRole('radio', { name: 'Symbol A–Z' }).click();
  await expect(page.getByTestId('quote-row').first()).toHaveAttribute('aria-label', /^AAPL,/);
  await page.getByRole('button', { name: /^AAPL,/ }).click();
  await expect(page.getByRole('heading', { name: 'AAPL' })).toBeVisible();
  await expect(page.getByText('Demo quote · Not live market data')).toBeVisible();
  await page.getByRole('button', { name: 'Close quote details' }).click();
  await page.getByRole('button', { name: 'Crypto list', exact: true }).click();
  await expect(page.getByRole('button', { name: /^ATOMUSD,/ })).toBeVisible();
  await page.getByRole('button', { name: 'ETFs list', exact: true }).click();
  await expect(page.getByRole('button', { name: /^IWM,/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^AAPL,/ })).toHaveCount(0);
});

for (const width of [320, 402, 768]) {
  test(`screen fits ${width}px and navigation stays visible while scrolling`, async ({ page }) => {
    await page.setViewportSize({ width, height: 874 });
    await page.goto('/');
    await expect(page.getByRole('button', { name: /^SPX,/ })).toBeVisible();
    const bounds = await page.getByTestId('watchlist-screen').boundingBox();
    expect(bounds?.width).toBeLessThanOrEqual(width);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);
    await page.getByTestId('watchlist-quotes').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(page.getByText('Demo data · Not live market prices')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Watchlist', exact: true })).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Search watchlist' })).toBeInViewport();
  });
}

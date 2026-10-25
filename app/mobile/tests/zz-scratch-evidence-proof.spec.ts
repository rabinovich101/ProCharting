import { expect, test } from '@playwright/test';

// THROWAWAY: fails on purpose to prove CI uploads trace.zip, error-context.md and
// report.json. Removed before the PR merges.
test('scratch failure leaves evidence behind', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'zz-absent', exact: true })).toBeVisible({
    timeout: 2_000,
  });
});

import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/**
 * The watchlist header's drag-to-resize contract (DESIGN.md § Data table → Column resizer).
 * Numeric dividers pay the last visible column, keeping the table's right edge fixed.
 * The Symbol divider pays the first visible numeric column, so it closes the leading
 * gap without moving later columns. Boundaries stay invisible until the header is hovered.
 */

const HEADER = '.wb-table-header';

/**
 * Waits for the header and the first row. Until the saved lists are read, a "Loading
 * watchlists…" line sits above the header; when the rows replace it the header moves up,
 * and a grip measured before that is no longer under the pointer.
 */
const waitForWatchlist = async (page: Page) => {
  await expect(page.locator(HEADER)).toBeVisible();
  await expect(page.locator('[data-watchlist-symbol="BTCUSDT"]')).toBeVisible();
};

const columnWidths = (page: Page) =>
  page.evaluate((selector) => {
    const header = document.querySelector<HTMLElement>(selector);
    if (!header) throw new Error('watchlist header not rendered');
    return {
      template: header.style.gridTemplateColumns,
      right: Math.round(header.getBoundingClientRect().right),
      cells: [...header.children].map((cell) => Math.round(cell.getBoundingClientRect().right)),
    };
  }, HEADER);

/** Track widths in the same left-to-right order as the header, minus the two fixed ones. */
const tracks = (template: string) =>
  template
    .split(' ')
    .filter((track) => track.endsWith('px') && track !== '12px')
    .map((track) => Number.parseInt(track, 10));

/** The header cell classes, which abbreviate where the setting keys do not. */
const CELL = {
  symbol: `${HEADER} .wb-col-symbol`,
  last: `${HEADER} .wb-col-last`,
  change: `${HEADER} .wb-col-chg`,
  changePercent: `${HEADER} .wb-col-chgpct`,
} as const;

const dragDivider = async (page: Page, column: keyof typeof CELL, dx: number) => {
  const grip = page.locator(`${CELL[column]} .wb-col-resizer-grip`);
  const box = await grip.boundingBox();
  if (!box) throw new Error(`no resize grip on the ${column} column`);
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  // Two moves: the first proves the drag survives leaving the grip, the second lands it.
  await page.mouse.move(box.x + box.width / 2 + dx / 2, y + 40);
  await page.mouse.move(box.x + box.width / 2 + dx, y + 40);
  await page.mouse.up();
};

test('numeric dividers pay the last column while Symbol pays the first value', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');
  await waitForWatchlist(page);

  const before = await columnWidths(page);
  expect(tracks(before.template)).toEqual([73, 68, 60]);

  // Leave a set of shorter prices so the Symbol divider has visible room to close.
  for (const symbol of ['BTCUSDT', 'ETHUSDT', 'DOGEUSDT']) {
    const row = page.locator(`[data-watchlist-symbol="${symbol}"]`);
    await row.hover();
    await row.locator('.wb-row-remove').click();
  }
  await expect(page.locator('[data-watchlist-symbol="SOLUSDT"] .wb-col-last')).not.toHaveText('—');
  await dragDivider(page, 'symbol', 100);
  const afterSymbol = await columnWidths(page);
  const afterSymbolTracks = tracks(afterSymbol.template);

  // Symbol closes the available gap, but it stops at the widest rendered Last value.
  expect(afterSymbolTracks[0]).toBeLessThan(73);
  expect(afterSymbolTracks.slice(1)).toEqual([68, 60]);
  expect(afterSymbol.cells[1]).toBe(before.cells[1] + (73 - afterSymbolTracks[0]));
  expect(afterSymbol.cells.slice(2)).toEqual(before.cells.slice(2));
  const priceBounds = await page.locator('.wb-row .wb-col-last').evaluateAll((cells) =>
    cells.map((cell) => {
      const text = cell.querySelector('.price-flash')?.firstChild;
      if (!text) return null;
      const range = document.createRange();
      range.selectNodeContents(text);
      const textRect = range.getBoundingClientRect();
      const cellRect = cell.getBoundingClientRect();
      return {
        leadingGap: textRect.left - cellRect.left,
        rightOverflow: textRect.right - cellRect.right,
      };
    })
  );
  const leadingGaps = priceBounds.flatMap((bounds) => (bounds ? [bounds.leadingGap] : []));
  const rightOverflows = priceBounds.flatMap((bounds) => (bounds ? [bounds.rightOverflow] : []));
  expect(Math.min(...leadingGaps)).toBeLessThanOrEqual(1);
  expect(Math.max(...rightOverflows)).toBeLessThanOrEqual(0);

  // Restore Last before checking the numeric-divider redistribution model.
  await dragDivider(page, 'symbol', afterSymbolTracks[0] - 73);
  expect(tracks((await columnWidths(page)).template)).toEqual([73, 68, 60]);

  await dragDivider(page, 'last', -20);
  const afterLast = await columnWidths(page);
  // Last narrows by the drag, Chg is untouched, and Chg% takes exactly what Last gave up.
  expect(tracks(afterLast.template)).toEqual([53, 68, 80]);
  expect(afterLast.right).toBe(before.right);
  expect(afterLast.cells.at(-1)).toBe(before.cells.at(-1));
});

test('the elastic last column has no divider of its own', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');
  await waitForWatchlist(page);

  await expect(page.locator(`${CELL.changePercent} .wb-col-resizer`)).toHaveCount(0);
  await expect(page.locator(`${HEADER} .wb-col-resizer`)).toHaveCount(3);
  await expect(page.locator(`${CELL.last} .wb-col-resizer-grip`)).toHaveAttribute(
    'aria-label',
    'Resize Last column',
  );
});

test('column widths survive a reload', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');
  await waitForWatchlist(page);

  await dragDivider(page, 'change', -12);
  expect(tracks((await columnWidths(page)).template)).toEqual([73, 56, 72]);

  // Poll: the stored settings are applied by a hydration effect, so the first paint
  // after a reload still carries the defaults.
  await page.reload();
  await waitForWatchlist(page);
  await expect
    .poll(async () => tracks((await columnWidths(page)).template))
    .toEqual([73, 56, 72]);
});

test('boundaries stay invisible until the reader is on the header', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');
  await waitForWatchlist(page);

  const line = (column: keyof typeof CELL) =>
    page.evaluate((selector) => {
      const resizer = document.querySelector(`${selector} .wb-col-resizer`);
      if (!resizer) throw new Error('no resizer');
      const style = getComputedStyle(resizer, '::before');
      const guide = getComputedStyle(resizer, '::after');
      return { line: `${style.backgroundColor} ${style.width}`, guide: guide.backgroundColor };
    }, CELL[column]);

  const transparent = 'rgba(0, 0, 0, 0)';

  // At rest the header carries no vertical rules at all.
  await page.mouse.move(0, 0);
  expect((await line('last')).line).toBe(`${transparent} 1px`);

  // One hover anywhere on the header reveals every boundary at once, 1px and quiet.
  await page.locator(CELL.changePercent).hover();
  const revealed = await line('last');
  expect(revealed.line).not.toContain(transparent);
  expect(revealed.line).toContain('1px');
  expect(revealed.guide).toBe(transparent);

  // On the grab zone that one boundary commits: 2px accent, and a guide down the list.
  await page.locator(`${CELL.last} .wb-col-resizer-grip`).hover();
  const active = await line('last');
  expect(active.line).toContain('2px');
  expect(active.line).not.toBe(revealed.line);
  expect(active.guide).not.toBe(transparent);
});

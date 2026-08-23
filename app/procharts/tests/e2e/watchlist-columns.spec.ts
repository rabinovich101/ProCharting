import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/**
 * The watchlist header's drag-to-resize (DESIGN.md § Data table → Column resizer).
 *
 * Two things are worth a spec rather than an eyeball. The first is the redistribution
 * rule, which is TradingView's and counter-intuitive: a divider sets the width of the
 * column to its *left* and the **last** column absorbs the delta, so the columns between
 * them never move and the table's right edge never shifts. The second is that the
 * boundaries stay invisible until the reader looks at the header — a table that draws a
 * rule between every column reads as a spreadsheet.
 */

const HEADER = '.wb-table-header';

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

test('a divider resizes the column to its left and the last column absorbs it', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');

  const before = await columnWidths(page);
  expect(tracks(before.template)).toEqual([73, 68, 60]);

  await dragDivider(page, 'last', -20);

  const after = await columnWidths(page);
  // Last narrows by the drag, Chg is untouched, Chg% takes exactly what Last gave up.
  expect(tracks(after.template)).toEqual([53, 68, 80]);
  // …so the table's own right edge, and every boundary after the elastic one, hold still.
  expect(after.right).toBe(before.right);
  expect(after.cells.at(-1)).toBe(before.cells.at(-1));

  // The Symbol track is elastic and stores no width, so its divider only pays Chg%.
  await dragDivider(page, 'symbol', 15);
  expect(tracks((await columnWidths(page)).template)).toEqual([53, 68, 65]);
});

test('the elastic last column has no divider of its own', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');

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

  await dragDivider(page, 'change', -12);
  expect(tracks((await columnWidths(page)).template)).toEqual([73, 56, 72]);

  // Poll: the stored settings are applied by a hydration effect, so the first paint
  // after a reload still carries the defaults.
  await page.reload();
  await expect
    .poll(async () => tracks((await columnWidths(page)).template))
    .toEqual([73, 56, 72]);
});

test('boundaries stay invisible until the reader is on the header', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');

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

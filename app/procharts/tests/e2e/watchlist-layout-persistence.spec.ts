import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/**
 * The watchlist panel's own layout — which sections are folded away, how tall the details
 * widget is, how wide the whole bar is — persists independently of a
 * saved chart layout. It has to survive a reload: a reader who folds a section away and
 * finds it open again on the next visit reads the panel as broken, not as stateless.
 *
 * Collapse rides with the account-synced list; the two browser-local sizes
 * live beside the open page in `procharting:workspace-ui:v1`.
 */

const WORKSPACE_UI_STORAGE_KEY = 'procharting:workspace-ui:v1';

const SECTION = '.wb-section-row';
const WATCHLIST = '.wb-watchlist';
const PAGES = '.wb-pages';

const storedWorkspaceUi = (page: Page) =>
  page.evaluate(
    (key) => JSON.parse(window.localStorage.getItem(key) ?? 'null') as Record<string, unknown> | null,
    WORKSPACE_UI_STORAGE_KEY,
  );

/** Drag a widget-bar handle by hand: these are pointer-event handlers, not inputs. */
const dragBy = async (page: Page, selector: string, dx: number, dy: number) => {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} is not rendered`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Two moves: the first proves the drag survives leaving the handle, the second lands it.
  await page.mouse.move(x + dx / 2, y + dy / 2);
  await page.mouse.move(x + dx, y + dy);
  await page.mouse.up();
};

test('a collapsed section is still collapsed after a reload', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');

  const section = page.locator(SECTION).first();
  await expect(section).toHaveAttribute('aria-expanded', 'true');
  const openRows = await page.locator('.wb-row').count();
  expect(openRows).toBeGreaterThan(0);

  await section.click();
  await expect(section).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.wb-row')).toHaveCount(0);

  await page.reload();

  // Poll: the stored list is applied by a hydration effect, so the first paint after a
  // reload still carries the default list.
  await expect.poll(() => page.locator(SECTION).first().getAttribute('aria-expanded')).toBe('false');
  await expect(page.locator('.wb-row')).toHaveCount(0);

  // And expanding again is just as durable — the fix is the write, not a one-way latch.
  await page.locator(SECTION).first().click();
  await page.reload();
  await expect.poll(() => page.locator(SECTION).first().getAttribute('aria-expanded')).toBe('true');
});

test('the details window keeps the height it was dragged to', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');

  await expect(page.locator(WATCHLIST)).toHaveAttribute('style', /flex-basis:\s*50%/);

  // Down the page: a taller list, and the details widget the reader shrank.
  await dragBy(page, '.wb-widgethandle', 0, 160);

  const split = (await storedWorkspaceUi(page))?.watchlistSplit as number;
  expect(split).toBeGreaterThan(0.5);
  // The open page shares the blob and must survive a geometry write.
  expect((await storedWorkspaceUi(page))?.widgetbarPage).toBe('watchlist');

  await page.reload();
  await expect
    .poll(async () => Number(/flex-basis:\s*([\d.]+)%/.exec((await page.locator(WATCHLIST).getAttribute('style')) ?? '')?.[1]))
    .toBeCloseTo(split * 100, 1);
});

test('the panel keeps the width it was dragged to', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');

  const before = (await page.locator(PAGES).boundingBox())?.width;
  expect(before).toBe(302);

  await dragBy(page, '.wb-resizer', -60, 0);

  const width = (await storedWorkspaceUi(page))?.widgetbarWidth as number;
  expect(width).toBeGreaterThan(302);

  await page.reload();
  await expect.poll(async () => (await page.locator(PAGES).boundingBox())?.width).toBe(width);
});

// TradingView's widget bar column (re-measured 2026-11-01): the 3px gap and the pages box's left
// border read as one colour (the box's background stops at its borders, so a translucent dark
// divider composites over the same stage at all 4px), the right border is the gap's colour, and
// the resize handle is a 5px strip from the gutter's second pixel.
test("the widget bar's gutter and resize handle are TradingView's", async ({ page }) => {
  await signInAsTestUser(page);
  await page.setViewportSize({ width: 1916, height: 1038 });
  await page.goto('/');
  await expect(page.locator(PAGES)).toBeVisible();

  const read = await page.evaluate(() => {
    const pages = document.querySelector('.wb-pages')!;
    const resizer = document.querySelector('.wb-resizer')!;
    const area = resizer.getBoundingClientRect().left;
    const pagesStyle = getComputedStyle(pages);
    const y = pages.getBoundingClientRect().top + 250;
    return {
      area,
      pagesLeft: pages.getBoundingClientRect().left - area,
      backgroundClip: pagesStyle.backgroundClip,
      rightBorderIsGap: pagesStyle.borderRightColor === getComputedStyle(resizer).backgroundColor,
      handle: [0, 1, 2, 3, 4, 5, 6].map((dx) => resizer.contains(document.elementFromPoint(area + dx, y))),
    };
  });
  expect(read).toEqual({
    area: 1916 - 350,
    pagesLeft: 3,
    backgroundClip: 'padding-box',
    rightBorderIsGap: true,
    handle: [false, true, true, true, true, true, false],
  });
});

// TradingView's handle (re-measured 2026-11-01 at windows 801 and 1101): the box follows the
// pointer's travel, so a press without a move changes nothing, and it stops at 202. With the bar
// closed the handle stays, the same strip over the rail's first 2px: a 30px drag leaves the bar
// closed, a 300px one reopens the last page at 302. Dragged under 52 the bar closes, and the rail
// reopens it at the width it had before that drag.
test("the widget bar's handle follows the pointer and opens and closes the bar", async ({ page }) => {
  const W = 1101;
  const y = 560;
  await signInAsTestUser(page);
  await page.setViewportSize({ width: W, height: 1038 });
  await page.goto('/');
  await expect(page.locator(PAGES)).toBeVisible();
  const pagesWidth = async () => (await page.locator(PAGES).boundingBox())?.width ?? null;
  const press = async (x: number, dx: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    if (dx !== 0) {
      await page.mouse.move(x + dx / 2, y);
      await page.mouse.move(x + dx, y);
    }
    await page.mouse.up();
  };

  for (const offset of [1, 3, 5]) {
    await press(W - 350 + offset, 0);
    expect(await pagesWidth()).toBe(302);
  }
  await press(W - 350 + 1, 150);
  await expect.poll(pagesWidth).toBe(202);
  await press(W - 202 - 48 + 3, -100);
  await expect.poll(pagesWidth).toBe(302);

  // Close from the rail, on another page than the watchlist.
  await page.locator('button[aria-label="Alerts"]').click();
  await page.locator('button[aria-label="Alerts"]').click();
  await expect(page.locator(PAGES)).toHaveCount(0);
  const closed = await page.evaluate((y) => {
    const resizer = document.querySelector('.wb-resizer')!;
    const area = resizer.getBoundingClientRect().left;
    return {
      area,
      handle: [0, 1, 2, 3, 4, 5, 6].map((dx) => resizer.contains(document.elementFromPoint(area + dx, y))),
      cursor: getComputedStyle(resizer, '::after').cursor,
    };
  }, y);
  expect(closed).toEqual({
    area: W - 49,
    handle: [false, true, true, true, true, true, false],
    cursor: 'ew-resize',
  });

  await press(W - 49 + 3, -30);
  await expect(page.locator(PAGES)).toHaveCount(0);
  await press(W - 49 + 3, -300);
  await expect.poll(pagesWidth).toBe(302);
  expect((await storedWorkspaceUi(page))?.widgetbarPage).toBe('alerts');

  await press(W - 350 + 3, -40);
  await expect.poll(pagesWidth).toBe(342);
  await press(W - 390 + 3, 300);
  await expect(page.locator(PAGES)).toHaveCount(0);
  expect(await storedWorkspaceUi(page)).toMatchObject({ widgetbarPage: null, widgetbarWidth: 342 });
  await page.locator('button[aria-label="Alerts"]').click();
  await expect.poll(pagesWidth).toBe(342);
});

test('switching the open page does not discard the stored geometry', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');

  await dragBy(page, '.wb-widgethandle', 0, 120);
  const geometry = await storedWorkspaceUi(page);

  await page.locator('button[aria-label="Alerts"]').click();

  const after = await storedWorkspaceUi(page);
  expect(after?.widgetbarPage).toBe('alerts');
  expect(after?.watchlistSplit).toBe(geometry?.watchlistSplit);
  expect(after?.widgetbarWidth).toBe(geometry?.widgetbarWidth);
});

test('the list scroller takes no layout width from the rows', async ({ page }) => {
  await signInAsTestUser(page);
  await page.goto('/');
  await expect(page.locator('.wb-row').first()).toBeVisible();

  // A detached header cannot share a scrollbar with its rows (DESIGN.md § Data table →
  // Detached header), so every column has to measure the same in both.
  const edges = await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>('.wb-watchlist-body');
    const header = document.querySelector<HTMLElement>('.wb-table-header');
    const row = document.querySelector<HTMLElement>('.wb-row');
    if (!body || !header || !row) throw new Error('watchlist not rendered');
    const right = (root: HTMLElement, selector: string) =>
      Math.round(root.querySelector<HTMLElement>(selector)!.getBoundingClientRect().right);
    return {
      scrollable: body.scrollHeight > body.clientHeight,
      gutter: body.offsetWidth - body.clientWidth,
      header: { last: right(header, '.wb-col-last'), changePercent: right(header, '.wb-col-chgpct') },
      row: { last: right(row, '.wb-col-last'), changePercent: right(row, '.wb-col-chgpct') },
    };
  });

  expect(edges.scrollable).toBe(true);
  expect(edges.gutter).toBe(0);
  expect(edges.row).toEqual(edges.header);
});

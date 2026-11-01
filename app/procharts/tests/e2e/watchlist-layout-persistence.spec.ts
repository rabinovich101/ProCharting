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

// TradingView's widget bar column (re-measured 2026-11-01): the chart pane is the window - 350.
// The 3px gap and the pages box's left border read as one colour: the box's left border sits on
// the 4px gutter's last pixel and its background stops at that border, so a translucent dark
// divider composites over the same stage at all 4px. The right border is an inset shadow on a 1px
// padding, so it lies over the page, not the stage. The gutter paints over the
// left border and takes the pointer at all 4px.
test("the widget bar column is TradingView's 350", async ({ page }) => {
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
      pagesWidth: pages.getBoundingClientRect().width,
      leftBorder: `${pagesStyle.borderLeftWidth} ${pagesStyle.borderLeftColor}`,
      backgroundClip: pagesStyle.backgroundClip,
      rightEdge: `${pagesStyle.borderRightWidth} ${pagesStyle.paddingRight} ${pagesStyle.boxShadow}`,
      gutter: [0, 1, 2, 3, 4].map((dx) => resizer.contains(document.elementFromPoint(area + dx, y))),
    };
  });
  expect(read).toEqual({
    area: 1916 - 350,
    pagesLeft: 3,
    pagesWidth: 302,
    leftBorder: '1px rgba(0, 0, 0, 0)',
    backgroundClip: 'padding-box',
    rightEdge: '0px 1px rgb(224, 224, 224) -1px 0px 0px 0px inset',
    gutter: [true, true, true, true, false],
  });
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

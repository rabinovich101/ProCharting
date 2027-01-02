import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { signInAsTestUser } from './support/session';

const ROW = '[data-watchlist-symbol="ETHUSDT"]';
const LAST = `${ROW} .wb-col-last .price-flash`;

const ticker = (symbol: string, last: number, open = 2_000) => ({
  e: '24hrTicker',
  s: symbol,
  c: String(last),
  p: String(last - open),
  P: String(((last - open) / open) * 100),
  h: '2600',
  l: '1900',
  v: '10',
  q: '20000',
});

/** Answers the quote poll with one fixed price and holds the list's Binance ticker socket. */
const openWatchlist = async (page: Page) => {
  const sockets: WebSocketRoute[] = [];
  await page.route('**/api/crypto/quotes?**', (route) => {
    const symbols = new URL(route.request().url()).searchParams.get('symbols')!.split(',');
    return route.fulfill({
      json: {
        tickers: symbols.map((symbol) => ({
          symbol,
          lastPrice: 2_400,
          priceChange: 400,
          priceChangePercent: 20,
          highPrice: 2_600,
          lowPrice: 1_900,
          volume: 10,
          quoteVolume: 20_000,
        })),
      },
    });
  });
  await page.routeWebSocket(/^wss:/, (socket) => {
    socket.onMessage((message) => {
      if (String(message).includes('ethusdt@ticker')) sockets.push(socket);
    });
  });
  await signInAsTestUser(page);
  await page.goto('/');
  await expect(page.locator(LAST)).toHaveText('2,400.00');
  await expect.poll(() => sockets.length).toBeGreaterThan(0);
  return {
    send: (last: number) => sockets.at(-1)!.send(JSON.stringify(ticker('ETHUSDT', last))),
  };
};

const colorOf = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => getComputedStyle(element).color);

/** Watches every frame, because the whole-number step lasts only 500ms. */
const nextLitPrice = async (page: Page) =>
  (
    await page.waitForFunction((selector) => {
      const element = document.querySelector(selector);
      return element?.classList.contains('is-lit')
        ? {
            text: element.textContent,
            className: element.className,
            color: getComputedStyle(element).color,
          }
        : null;
    }, LAST)
  ).jsonValue();

test('a streamed tick moves the row at once and leaves the changed digits coloured', async ({ page }) => {
  const { send } = await openWatchlist(page);
  const last = page.locator(LAST);
  const ink = await colorOf(page, LAST);
  const up = await colorOf(page, `${ROW} .wb-col-chg`);
  await expect(last).toHaveClass('price-flash');

  const lit = nextLitPrice(page);
  send(2_400.57);
  expect(await lit).toEqual({ text: '2,400.57', className: 'price-flash is-up is-lit', color: up });

  await expect(last).toHaveClass('price-flash is-up');
  expect(await colorOf(page, LAST)).toBe(ink);
  await expect(last.locator('.price-flash-tail')).toHaveText('57');
  expect(await colorOf(page, `${LAST} .price-flash-tail`)).toBe(up);
  await expect(page.locator(`${ROW} .wb-col-chg`)).toHaveText('400.57');

  send(1_990);
  await expect(last).toHaveClass('price-flash is-down');
  await expect(last.locator('.price-flash-tail')).toHaveText('1,990.00');
  await expect(page.locator(`${ROW} .wb-col-chgpct`)).toHaveText('−0.50%');
  expect(await colorOf(page, `${LAST} .price-flash-tail`)).toBe(
    await colorOf(page, `${ROW} .wb-col-chgpct`),
  );
});

test('the poll does not pull a fresh streamed price back', async ({ page }) => {
  const { send } = await openWatchlist(page);
  send(2_450);
  await expect(page.locator(LAST)).toHaveText('2,450.00');
  await page.waitForResponse('**/api/crypto/quotes?**');
  await page.waitForTimeout(300);
  await expect(page.locator(LAST)).toHaveText('2,450.00');
});

test('the Advanced view ticks too', async ({ page }) => {
  const { send } = await openWatchlist(page);
  await page.getByRole('button', { name: 'Advanced view' }).click();
  const row = page
    .getByRole('dialog', { name: 'Advanced view' })
    .locator('.watchlist-advanced-row', { hasText: 'Ethereum' });
  await expect(row.locator('.price-flash')).toHaveText('2,400.00');
  send(2_400.57);
  await expect(row.locator('.price-flash.is-up .price-flash-tail')).toHaveText('57');
});

test('reduced motion keeps the digits and drops the whole-number step', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { send } = await openWatchlist(page);
  const ink = await colorOf(page, LAST);
  const lit = nextLitPrice(page);
  send(2_400.57);
  expect(await lit).toEqual({ text: '2,400.57', className: 'price-flash is-up is-lit', color: ink });
  expect(await colorOf(page, `${LAST} .price-flash-tail`)).toBe(
    await colorOf(page, `${ROW} .wb-col-chg`),
  );
});

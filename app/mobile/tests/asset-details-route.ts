import type { Page } from '@playwright/test';

/** `details.instrument` as `/api/asset-details` writes it: the listing's TradingView type. */
export interface InstrumentStub {
  type: string;
  typespecs: string[];
}

/** AAPL, the row the signed-out specs open: a common stock, so its page offers Financials. */
const DEFAULT_INSTRUMENTS: Record<string, InstrumentStub> = {
  AAPL: { type: 'stock', typespecs: ['common'] },
};

/**
 * Answer `/api/asset-details` locally and record the symbols asked, in order.
 *
 * The symbol page asks it on open to name its tabs (Overview | Financials for a stock, Overview |
 * Profile | Holdings for a fund). Unrouted, Metro proxies it to production, so the tab row and the
 * plot under it would depend on a live service. A symbol missing from `instruments` gets no
 * `instrument`, as an untyped directory row does, and settles to Financials.
 */
export async function routeAssetDetails(
  page: Page,
  instruments: Record<string, InstrumentStub> = DEFAULT_INSTRUMENTS,
): Promise<string[]> {
  const asked: string[] = [];
  await page.route('**/api/asset-details?**', (route) => {
    const symbol = new URL(route.request().url()).searchParams.get('symbol') ?? '';
    asked.push(symbol);
    const instrument: InstrumentStub | undefined = instruments[symbol];
    return route.fulfill({
      json: {
        details: {
          assetType: 'stock',
          base: symbol,
          currency: 'USD',
          fields: {},
          symbol,
          updatedAt: Date.now(),
          ...(instrument ? { instrument } : {}),
        },
      },
    });
  });
  return asked;
}

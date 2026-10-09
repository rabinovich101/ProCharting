import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Page, Route } from '@playwright/test';

/**
 * Market and account mocks for the Financials view (design/DESIGN.md § Financials view), in the
 * shape `symbol-performance.spec.ts` uses. `/api/financials` answers from the committed
 * `tests/fixtures/financials/*-ready.json` documents, which Phase 1's real normalizers built
 * (`build-financials-fixtures.mts`), or from a test's own handler.
 */

export interface FinancialsSymbolFixture {
  name: string;
  exchange: string;
  /** TradingView's type and typespecs, as `/api/asset-details` returns them; absent = untyped. */
  instrument?: { type: string; typespecs: string[] };
}

export const FINANCIALS_SYMBOLS: Record<string, FinancialsSymbolFixture> = {
  AAOI: {
    name: 'Applied Optoelectronics, Inc.',
    exchange: 'NASDAQ',
    instrument: { type: 'stock', typespecs: ['common'] },
  },
  'BRK.B': {
    name: 'Berkshire Hathaway Inc.',
    exchange: 'NYSE',
    instrument: { type: 'stock', typespecs: ['common'] },
  },
  TSM: {
    name: 'Taiwan Semiconductor Manufacturing Company Limited',
    exchange: 'NYSE',
    instrument: { type: 'dr', typespecs: [] },
  },
  SPY: {
    name: 'SPDR S&P 500 ETF Trust',
    exchange: 'NYSE Arca',
    instrument: { type: 'fund', typespecs: ['etf'] },
  },
};

const FIXTURE_DIRECTORY = path.join(__dirname, '..', '..', 'fixtures', 'financials');

/** A committed FinancialsReady answer, e.g. `aaoi` → `aaoi-ready.json`. */
export const readFinancialsFixture = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(FIXTURE_DIRECTORY, `${name}-ready.json`), 'utf8'));

const fulfilJson = (route: Route, body: unknown, headers?: Record<string, string>, status = 200) =>
  route.fulfill({ body: JSON.stringify(body), contentType: 'application/json', headers, status });

const createMockCandles = (base: number) => {
  const start = Date.UTC(2026, 0, 1);
  return Array.from({ length: 180 }, (_unused, index) => {
    const open = base + index * 0.6;
    const close = open + (index % 2 === 0 ? 1.4 : -0.8);
    return [start + index * 86_400_000, open, Math.max(open, close) + 2, Math.min(open, close) - 2, close, 950_000];
  });
};

/** The chart key's bare ticker: `STOCK:BRK-B` → `BRK.B`. */
const toDirectorySymbol = (chartKey: string) =>
  chartKey.replace(/^STOCK:/, '').replace(/^([A-Z0-9]+)-([A-Z])$/, '$1.$2');

export type FinancialsHandler = (route: Route, chartKey: string) => Promise<void> | void;

export interface FinancialsMockOptions {
  /** Answers `/api/financials`; defaults to the committed fixture for the symbol. */
  financials?: FinancialsHandler;
}

export interface FinancialsMockLog {
  /** Every `/api/financials` request, in order: the `symbol` param and the Authorization header. */
  financialsRequests: Array<{ symbol: string; authorization: string | null }>;
}

const FIXTURE_BY_SYMBOL: Record<string, string> = { AAOI: 'aaoi', 'BRK.B': 'brk-b', TSM: 'tsm' };

/** Installs the chart's market mocks plus the Financials route. */
export const installFinancialsMocks = async (
  page: Page,
  options: FinancialsMockOptions = {},
): Promise<FinancialsMockLog> => {
  const log: FinancialsMockLog = { financialsRequests: [] };

  await page.addInitScript(() => {
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = MockWebSocket.OPEN;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        window.setTimeout(() => this.onopen?.(new Event('open')), 0);
      }
      addEventListener() {}
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
      removeEventListener() {}
      send() {}
    }
    class MockEventSource extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;
      readyState = MockEventSource.OPEN;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        super();
        window.setTimeout(() => this.onopen?.(new Event('open')), 0);
      }
      close() {
        this.readyState = MockEventSource.CLOSED;
      }
    }
    Object.assign(window, { EventSource: MockEventSource, WebSocket: MockWebSocket });
  });

  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ body: '', contentType: 'application/javascript', status: 200 }),
  );
  await page.route('https://s3-symbol-logo.tradingview.com/**', (route) =>
    route.fulfill({
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12"/></svg>',
      contentType: 'image/svg+xml',
      status: 200,
    }),
  );
  await page.route(
    (url) => url.pathname.startsWith('/rest/v1/chart_layouts'),
    (route) => fulfilJson(route, []),
  );
  await page.route(
    (url) => url.pathname.endsWith('/tickers'),
    (route) => fulfilJson(route, { tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] }),
  );
  await page.route(
    (url) => url.pathname === '/api/binance',
    (route) => fulfilJson(route, createMockCandles(60_000)),
  );
  for (const pathname of ['/api/binance/ticker24', '/api/crypto/quotes', '/api/stocks/snapshots']) {
    await page.route(
      (url) => url.pathname === pathname,
      (route) => fulfilJson(route, { tickers: [] }),
    );
  }
  await page.route(
    (url) => url.pathname === '/api/stocks',
    (route) => fulfilJson(route, createMockCandles(190), { 'x-candle-confirmed': 'true' }),
  );
  await page.route(
    (url) => url.pathname === '/api/finnhub/profile',
    (route) => {
      const symbol = new URL(route.request().url()).searchParams.get('symbol') ?? '';
      const fixture = FINANCIALS_SYMBOLS[toDirectorySymbol(symbol)];
      return fulfilJson(route, {
        profile: {
          currency: 'USD',
          exchange: fixture?.exchange ?? 'NASDAQ',
          logo: '',
          name: fixture?.name ?? symbol,
        },
      });
    },
  );
  const fulfilSearch = (route: Route) => {
    const query = new URL(route.request().url()).searchParams.get('q')?.toUpperCase() ?? '';
    const fixture = FINANCIALS_SYMBOLS[query];
    return fulfilJson(route, {
      results: fixture ? [{ symbol: query, name: fixture.name, exchange: fixture.exchange }] : [],
    });
  };
  await page.route((url) => url.pathname === '/api/stocks/search', fulfilSearch);
  await page.route((url) => url.pathname === '/api/symbols/search', fulfilSearch);
  await page.route(
    (url) => url.pathname === '/api/asset-details',
    (route) => {
      const requestUrl = new URL(route.request().url());
      const symbol = requestUrl.searchParams.get('symbol') ?? '';
      if (requestUrl.searchParams.get('venue') !== 'stocks') {
        return fulfilJson(route, {
          details: { assetType: 'crypto', base: 'BTC', currency: 'USD', fields: {}, symbol, updatedAt: Date.now() },
        });
      }
      const fixture = FINANCIALS_SYMBOLS[toDirectorySymbol(symbol)];
      return fulfilJson(route, {
        details: {
          assetType: 'stock',
          base: symbol,
          currency: 'USD',
          fields: {},
          symbol,
          updatedAt: Date.now(),
          ...(fixture?.instrument ? { instrument: fixture.instrument } : {}),
        },
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/financials',
    async (route) => {
      const request = route.request();
      const chartKey = new URL(request.url()).searchParams.get('symbol') ?? '';
      log.financialsRequests.push({
        symbol: chartKey,
        authorization: (await request.headerValue('authorization')) ?? null,
      });
      if (options.financials) return options.financials(route, chartKey);
      const fixture = FIXTURE_BY_SYMBOL[toDirectorySymbol(chartKey)];
      if (!fixture) {
        return fulfilJson(route, {
          status: 'unavailable',
          symbol: toDirectorySymbol(chartKey),
          reason: 'unsupported-instrument',
        });
      }
      return fulfilJson(route, readFinancialsFixture(fixture), { 'cache-control': 'private, no-store' });
    },
  );

  return log;
};

/** Opens the details header's Metrics menu and picks a row (Financials or Profile). */
export const openMetricsRow = async (page: Page, row: 'Financials' | 'Profile') => {
  const details = page.locator('.wb-details');
  await details.getByRole('button', { name: 'Metrics' }).click();
  await page.getByRole('menu', { name: 'Metrics' }).getByRole('menuitem', { name: row }).click();
};

export { fulfilJson as fulfilFinancialsJson };

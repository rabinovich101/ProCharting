import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, type Locator, type Page, type Route } from '@playwright/test';

import { GUEST_LAYOUT_STORAGE_KEY, TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './chart-layout-storage';
import { CHART_EARNINGS_READER, markChartEarningsMocked } from './session';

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
  AAPL: {
    name: 'Apple Inc.',
    exchange: 'NASDAQ',
    instrument: { type: 'stock', typespecs: ['common'] },
  },
  NVDA: {
    name: 'NVIDIA Corporation',
    exchange: 'NASDAQ',
    instrument: { type: 'stock', typespecs: ['common'] },
  },
  KO: {
    name: 'The Coca-Cola Company',
    exchange: 'NYSE',
    instrument: { type: 'stock', typespecs: ['common'] },
  },
  JPM: {
    name: 'JPMorgan Chase & Co.',
    exchange: 'NYSE',
    instrument: { type: 'stock', typespecs: ['common'] },
  },
  MNST: {
    name: 'Monster Beverage Corporation',
    exchange: 'NASDAQ',
    instrument: { type: 'stock', typespecs: ['common'] },
  },
  GOOGL: {
    name: 'Alphabet Inc.',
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
  BND: {
    name: 'Vanguard Total Bond Market Index Fund ETF',
    exchange: 'NASDAQ',
    instrument: { type: 'fund', typespecs: ['etf'] },
  },
  VXX: {
    name: 'iPath Series B S&P 500 VIX Short-Term Futures ETN',
    exchange: 'CBOE',
    instrument: { type: 'structured', typespecs: ['etn'] },
  },
};

const FIXTURE_DIRECTORY = path.join(__dirname, '..', '..', 'fixtures', 'financials');

/** A committed FinancialsReady answer, e.g. `aaoi` → `aaoi-ready.json`. */
export const readFinancialsFixture = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(FIXTURE_DIRECTORY, `${name}-ready.json`), 'utf8'));

type FixtureBody = Record<string, unknown> & { sections: Record<string, unknown> };

const readFixtureBody = (name: string) => readFinancialsFixture(name) as FixtureBody;

/**
 * What a Phase 4 scanner adds to a ready body: `sections.<key>` and the top-level `<key>`. The unit
 * tests' copy is `PHASE_4_RESPONSE_KEYS` in `tests/fixtures/financials/financials-fixtures.mts`, an
 * ES module this CommonJS-loaded file does not import.
 */
const PHASE_4_RESPONSE_KEYS = ['quote', 'yahooDividends'] as const;

/**
 * A committed answer with one section still being fetched, as the scanner sends it then: the
 * section `pending` and its data absent (a TradingView document not stored yet; prices whose read
 * ran out of its time budget; a quote or Yahoo document the worker has not written yet). The
 * scanner reports a Phase 4 section `pending` only while the symbol is refreshing, so those two
 * also set `refreshing: true`.
 */
export const readPendingFinancialsFixture = (
  name: string,
  section: 'tradingview' | 'prices' | 'quote' | 'yahooDividends',
): FixtureBody => {
  const body = readFixtureBody(name);
  const isPhase4Section = (PHASE_4_RESPONSE_KEYS as readonly string[]).includes(section);
  return {
    ...body,
    ...(isPhase4Section ? { refreshing: true } : {}),
    sections: { ...body.sections, [section]: 'pending' },
    [section]: null,
  };
};

/**
 * A committed answer as a scanner older than Phase 3 sends it: no `sections.prices`, no `prices`,
 * and none of the Phase 4 keys either.
 */
export const readOldScannerFinancialsFixture = (name: string): FixtureBody => {
  const body = readFixtureBody(name);
  const sections = { ...body.sections };
  const oldBody: FixtureBody = { ...body, sections };
  for (const key of ['prices', ...PHASE_4_RESPONSE_KEYS]) {
    delete sections[key];
    delete oldBody[key];
  }
  return oldBody;
};

/**
 * A committed answer as a scanner older than Phase 4 sends it, or as cached before its deploy: no
 * `sections.quote`, `quote`, `sections.yahooDividends` or `yahooDividends`.
 */
export const readPrePhase4FinancialsFixture = (name: string): FixtureBody => {
  const body = readFixtureBody(name);
  const sections = { ...body.sections };
  const oldBody: FixtureBody = { ...body, sections };
  for (const key of PHASE_4_RESPONSE_KEYS) {
    delete sections[key];
    delete oldBody[key];
  }
  return oldBody;
};

/**
 * A committed answer whose quote document is as a Phase 4 worker stored it: no `profile` or
 * `segments` block and `contentRevision: 1` (`aaoi-quote-revision-1-ready.json` is AAOI's). Spread
 * `refreshing: true` over it for the answer the worker is refetching at revision 2.
 */
export const readQuoteRevisionOneFixture = (name: string): FixtureBody => {
  const body = readFixtureBody(name);
  const stored = body.quote as Record<string, unknown> & { nextReport: Record<string, unknown> };
  const nextReport = { ...stored.nextReport };
  delete nextReport.annualExactReleasedAt;
  const quote: Record<string, unknown> = { ...stored, contentRevision: 1, nextReport };
  for (const block of ['profile', 'segments', 'layout', 'capitalStructure', 'history']) {
    delete quote[block];
  }
  return { ...body, quote };
};

/**
 * A committed answer whose quote document lacks one segment breakdown, or both: the field was not
 * sent, so the breakdown reads `absent` with no periods or series (as SPY's do).
 */
export const readQuoteWithoutSegmentsFixture = (
  name: string,
  breakdown: 'bySource' | 'byCountry' | 'both',
): FixtureBody => {
  const body = readFixtureBody(name);
  const quote = body.quote as Record<string, unknown> & { segments: Record<string, unknown> };
  const absent = { status: 'absent', periods: [], series: [] };
  const segments = { ...quote.segments };
  if (breakdown !== 'byCountry') segments.bySource = absent;
  if (breakdown !== 'bySource') segments.byCountry = absent;
  return { ...body, quote: { ...quote, segments } };
};

/** A segment breakdown as the quote document stores it (`TradingViewSegmentBreakdown`). */
export interface SegmentBreakdownFixture {
  status: string;
  periods: string[];
  series: Array<{ label: string; values: Array<number | null> }>;
}

/**
 * A committed answer with one segment breakdown rewritten from its stored copy: a year with no
 * value, a zero, a one-year history.
 */
export const readQuoteWithBreakdownFixture = (
  name: string,
  breakdown: 'bySource' | 'byCountry',
  rewrite: (stored: SegmentBreakdownFixture) => SegmentBreakdownFixture,
): FixtureBody => {
  const body = readFixtureBody(name);
  const quote = body.quote as Record<string, unknown> & {
    segments: Record<'bySource' | 'byCountry', SegmentBreakdownFixture>;
  };
  const segments = { ...quote.segments, [breakdown]: rewrite(quote.segments[breakdown]) };
  return { ...body, quote: { ...quote, segments } };
};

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
  /**
   * Answers the Financials view's `/api/financials`; defaults to the committed fixture for the
   * symbol.
   */
  financials?: FinancialsHandler;
  /**
   * Answers the chart's earnings-marker requests (`reader=chart-earnings`); defaults to the same
   * fixture. Kept apart, so a spec of the view sees only the view's requests.
   */
  chartEarnings?: FinancialsHandler;
}

export interface FinancialsMockRequest {
  symbol: string;
  authorization: string | null;
}

export interface FinancialsMockLog {
  /** Every request of the Financials view, in order: the `symbol` param and the Authorization. */
  financialsRequests: FinancialsMockRequest[];
  /** Every request of the chart's earnings markers, in order. */
  chartEarningsRequests: FinancialsMockRequest[];
}

const FIXTURE_BY_SYMBOL: Record<string, string> = {
  AAOI: 'aaoi',
  AAPL: 'aapl',
  NVDA: 'nvda',
  KO: 'ko',
  JPM: 'jpm',
  MNST: 'mnst',
  GOOGL: 'googl',
  'BRK.B': 'brk-b',
  TSM: 'tsm',
  SPY: 'spy',
  BND: 'bnd',
  VXX: 'vxx',
};

/** Installs the chart's market mocks plus the Financials route. */
export const installFinancialsMocks = async (
  page: Page,
  options: FinancialsMockOptions = {},
): Promise<FinancialsMockLog> => {
  const log: FinancialsMockLog = { financialsRequests: [], chartEarningsRequests: [] };
  // The chart's earnings requests are answered below, so `signInAsTestUser`'s default steps aside.
  markChartEarningsMocked(page);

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
      const url = new URL(request.url());
      const chartKey = url.searchParams.get('symbol') ?? '';
      const isChartEarnings = url.searchParams.get('reader') === CHART_EARNINGS_READER;
      (isChartEarnings ? log.chartEarningsRequests : log.financialsRequests).push({
        symbol: chartKey,
        authorization: (await request.headerValue('authorization')) ?? null,
      });
      const handler = isChartEarnings ? options.chartEarnings : options.financials;
      if (handler) return handler(route, chartKey);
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

/** The fixtures' "now": the day after their latest settled closes (2026-10-08 and 2026-10-09). */
export const FINANCIALS_FIXTURE_NOW = '2026-10-10T12:00:00Z';

/**
 * Pins the page's `Date` to the fixtures' "now", so their settled closes stay inside the 7-day
 * window the Current price allows whatever day the suite runs (a later run would print — in every
 * Statistics price cell and re-price the Overview at TradingView's capture close). Timers keep
 * running, so polls and "Still preparing" behave as without it. Every Overview and Statistics spec
 * calls it before opening the view; the Statements specs do not need it.
 */
export const installFinancialsFixtureClock = (page: Page) =>
  page.clock.setFixedTime(new Date(FINANCIALS_FIXTURE_NOW));

/** One `/api/financials` answer of a sequence; `status` defaults to 200. */
export interface FinancialsSequenceStep {
  body: unknown;
  status?: number;
}

/**
 * Answers `/api/financials` with each step in turn, then keeps answering the last one: a pending
 * section that becomes ready on a later poll, a 202 before the first stored answer.
 */
export const createFinancialsSequence = (
  steps: readonly FinancialsSequenceStep[],
): FinancialsHandler => {
  let answered = 0;
  return (route) => {
    const step = steps[Math.min(answered, steps.length - 1)];
    answered += 1;
    const headers = { 'cache-control': 'private, no-store' };
    return fulfilJson(route, step.body, headers, step.status ?? 200);
  };
};

/** How far a control's top lies below its table's pinned header row; negative under it. */
export const readGapBelowTableHead = (control: Locator) =>
  control.evaluate((element) => {
    const head = element.closest('.fin-table-block')!.querySelector('.fin-table-head')!;
    return element.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
  });

/** How far a control's left edge lies right of its row's frozen label cell; negative under it. */
export const readGapRightOfLabelColumn = (control: Locator) =>
  control.evaluate((element) => {
    const lead = element.closest('tr')!.querySelector('.lead')!;
    return element.getBoundingClientRect().left - lead.getBoundingClientRect().right;
  });

/**
 * The frozen column's seam on a table row (TradingView's: a 5px strip at the label column's edge
 * with a 0 0 6px shade, clipped to the 20px past the edge and to its row): where the filler cell
 * that holds it sits against the label cell, and the strip's computed box. `null` for a row
 * without a filler cell (a Statistics group caption spans it).
 */
export const readSeam = (row: Locator) =>
  row.evaluate((element) => {
    const lead = element.querySelector('.lead')!;
    const fill = element.querySelector('.fin-fill');
    if (!fill) return null;
    const strip = getComputedStyle(fill, '::after');
    const gap = fill.getBoundingClientRect().left - lead.getBoundingClientRect().right;
    return {
      gap: Math.round(gap * 100) / 100,
      position: getComputedStyle(fill).position,
      // The row's clip: the cell's own, at its padding box (the whole row when it draws no rule).
      overflow: getComputedStyle(fill).overflow,
      rule: getComputedStyle(fill).borderBottomWidth,
      content: strip.content,
      shadow: strip.boxShadow,
      clip: strip.clipPath,
      box: [strip.left, strip.width, strip.top, strip.bottom],
    };
  });

/**
 * Shift+Tab onto a row control the pinned header row covers, as when tabbing back up a scrolled
 * table (WCAG 2.4.11, Focus Not Obscured). The scroller puts `target` wholly under the stuck
 * header, `next` (the control after it) takes focus without scrolling, and the real key moves
 * focus, so the browser's own focus scrolling decides where `target` lands.
 */
export const shiftTabOntoCoveredControl = async (target: Locator, next: Locator) => {
  const placement = await target.evaluate((element) => {
    const scroller = element.closest('.fin-scroll')!;
    scroller.scrollTop +=
      element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const head = element.closest('.fin-table-block')!.querySelector('.fin-table-head')!;
    return {
      headTop: head.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
      isCovered: element.getBoundingClientRect().bottom <= head.getBoundingClientRect().bottom,
    };
  });
  // The header is stuck to the top of the scroller and hides all of `target`.
  expect(placement).toEqual({ headTop: 0, isCovered: true });
  await next.evaluate((element: HTMLElement) => element.focus({ preventScroll: true }));
  await target.page().keyboard.press('Shift+Tab');
  await expect(target).toBeFocused();
};

/**
 * Switches the theme the way the app does: rewrites `theme` on every stored layout and reloads, so
 * the chart's palette follows too (setting `data-theme` alone switches only the CSS).
 */
export const setChartThemeThroughLayout = async (page: Page, theme: 'light' | 'dark') => {
  const keys = [GUEST_LAYOUT_STORAGE_KEY, TEST_ACCOUNT_LAYOUT_STORAGE_KEY];
  await expect
    .poll(() =>
      page.evaluate(
        (keys) =>
          keys.some((key) => {
            const snapshot = JSON.parse(localStorage.getItem(key) ?? '{}');
            return Array.isArray(snapshot.layouts) && snapshot.layouts.length > 0;
          }),
        keys,
      ),
    )
    .toBe(true);
  await page.evaluate(
    ({ keys, theme }) => {
      for (const key of keys) {
        const snapshot = JSON.parse(localStorage.getItem(key) ?? '{}') as {
          layouts?: Array<{ theme: string }>;
        };
        if (!Array.isArray(snapshot.layouts)) continue;
        for (const layout of snapshot.layouts) layout.theme = theme;
        localStorage.setItem(key, JSON.stringify(snapshot));
      }
    },
    { keys, theme },
  );
  await page.reload();
  await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', theme);
};

/**
 * The line box top of each chart label `selector` finds, rounded to a hundredth: its `y` (the
 * alphabetic baseline) less the offset this window's HTML line box puts the baseline at, measured
 * with the label's own font and a `lineHeight` line (TradingView's 16px card and 17px large
 * labels). The offset comes from the page, never a constant, so the check holds in any font.
 */
export const readLabelBoxTops = (chart: Locator, selector: string, lineHeight: number) =>
  chart.evaluate(
    (svg, { selector, lineHeight }) =>
      Array.from(svg.querySelectorAll<SVGTextElement>(selector), (text) => {
        const style = getComputedStyle(text);
        const probe = document.createElement('div');
        probe.style.cssText =
          'position:absolute;top:0;left:0;margin:0;padding:0;border:0;visibility:hidden;white-space:nowrap';
        probe.style.fontFamily = style.fontFamily;
        probe.style.fontSize = style.fontSize;
        probe.style.fontWeight = style.fontWeight;
        probe.style.lineHeight = `${lineHeight}px`;
        probe.textContent = text.textContent || '0';
        const marker = document.createElement('span');
        marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
        probe.append(marker);
        document.body.append(probe);
        const offset = marker.getBoundingClientRect().top - probe.getBoundingClientRect().top;
        probe.remove();
        return Math.round((Number(text.getAttribute('y')) - offset) * 100) / 100;
      }),
    { selector, lineHeight },
  );

/**
 * The payout history's scroller and its head and first row, box model only (no text metric):
 * each cell's content top under its row's top (the head's after Ex-dividend date), how far
 * Ex-dividend date's box sits off its centred place, its box and track, and whether a head is cut.
 */
export const readPayoutLayout = (history: Locator) =>
  history.evaluate((element: HTMLElement) => {
    const rows = [...element.querySelectorAll<HTMLElement>('.fin-history-row')];
    const contentTops = (row: HTMLElement) =>
      [...row.children].map((cell) => {
        const top = cell.getBoundingClientRect().top + parseFloat(getComputedStyle(cell).paddingTop);
        return Math.round((top - row.getBoundingClientRect().top) * 100) / 100;
      });
    const [head, firstRow] = rows;
    const exDate = head.children[0].getBoundingClientRect();
    // Centred above a 5px margin in the head's 48 between its rules: its top from its own height,
    // which is the font's normal line, so no platform's metric is pinned.
    const centredTop = head.getBoundingClientRect().top + 1 + (48 - 5 - exDate.height) / 2;
    const exDateOffCentre = Math.round((exDate.top - centredTop) * 100) / 100;
    return {
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      scrollbarHeight: element.offsetHeight - element.clientHeight,
      rowWidth: head.getBoundingClientRect().width,
      headTops: contentTops(head).slice(1),
      exDateOffCentre,
      rowTops: contentTops(firstRow),
      exDateInset: Math.round((exDate.left - head.getBoundingClientRect().left) * 100) / 100,
      exDateWidth: Math.round(exDate.width * 100) / 100,
      trackWidth: Math.round(((head.getBoundingClientRect().width - 20) / 5) * 100) / 100,
      cutHeads: [...head.children]
        .filter((cell) => cell.scrollWidth > cell.clientWidth)
        .map((cell) => cell.textContent),
    };
  });

/** Opens the details header's Metrics menu and picks a row (Financials or Profile). */
export const openMetricsRow = async (page: Page, row: 'Financials' | 'Profile') => {
  const details = page.locator('.wb-details');
  await details.getByRole('button', { name: 'Metrics' }).click();
  await page.getByRole('menu', { name: 'Metrics' }).getByRole('menuitem', { name: row }).click();
};

export { fulfilJson as fulfilFinancialsJson };

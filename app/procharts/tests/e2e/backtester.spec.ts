import { expect, test, type Page, type Route } from '@playwright/test';
import { readFile } from 'node:fs/promises';

import { BACKTESTER_CSV_MAX_BYTES } from '../../features/backtester/csvSymbols';
import { signInAsTestUser } from './support/session';

const UNIVERSE_TOTAL = 12_690;
const UNIVERSE_VERSION = '2026-08-07-v1';

const universeSymbols = [
  {
    symbol: 'A',
    name: 'Agilent Technologies',
    exchange: 'NYSE',
    type: 'Common stock',
  },
  ...Array.from({ length: 120 }, (_, index) => ({
    symbol: `T${String(index).padStart(3, '0')}`,
    name: `Test Company ${index}`,
    exchange: index % 2 === 0 ? 'NASDAQ' : 'NYSE',
    type: 'Common stock',
  })),
];

// The screen fixture is deliberately larger than the picker's 100-row page and
// than the 500-symbol selection cap, so paging and truncation are exercised.
const screenSymbols = Array.from({ length: 620 }, (_, index) => ({
  symbol: `S${String(index).padStart(3, '0')}`,
  name: `Screened Company ${index}`,
  exchange: index % 2 === 0 ? 'NASDAQ' : 'NYSE',
  type: 'Common stock',
  marketCap: (620 - index) * 1_000_000_000,
}));

const makeResult = (
  index: number,
  historyStart = Date.parse('2022-01-03'),
  historyEnd = Date.parse('2026-08-06'),
) => ({
  ordinal: index,
  symbol: `T${String(index).padStart(3, '0')}`,
  status: index === 3 ? 'error' : 'success',
  barsUsed: 1_000,
  historyStart,
  historyEnd,
  metrics: {
    netProfitPercent: index % 2 === 0 ? 12.5 : -3.25,
    buyAndHoldReturnPercent: 5,
    maxDrawdownPercent: 8.4,
    totalTrades: 24,
    winRatePercent: 58.3,
    profitFactor: 1.42,
  },
  ...(index === 3 ? { error: 'Mock market-data failure for T003' } : {}),
});

const tradeSymbols = ['AAPL', 'MSFT', 'NVDA', 'TSLA'] as const;

const makeTrade = (index: number) => {
  const symbol = tradeSymbols[index] ?? `T${String(index).padStart(3, '0')}`;
  const entryTime = Date.UTC(2025, 0, 2, 14, 30) + index * 86_400_000;
  const exitTime = entryTime + 21_600_000;
  const isLong = index % 2 === 0;
  const netPnl = isLong ? 420.5 + index : -180.25 - (index - 1);

  return index % 2 === 0
    ? {
        symbol,
        tradeOrdinal: index,
        side: 'long',
        entryTime,
        exit_time: exitTime,
        quantity: 10.5 + index,
        entryPrice: 100 + index,
        exit_price: 104 + index,
        totalCommission: 2.25,
        net_pnl: netPnl,
        exitReason: 'Take profit',
      }
    : {
        ticker: symbol,
        trade_ordinal: index,
        side: 'short',
        entry_time: entryTime,
        exitTime,
        qty: 8.25 + index,
        entry_price: 200 + index,
        exitPrice: 204 + index,
        total_commission: 1.75,
        netPnl,
        exit_reason: 'Stop loss',
      };
};

/**
 * `makeTrade` alternates camelCase and snake_case keys (and a couple of aliases)
 * on purpose, to prove the client normalizes both shapes. The mock's sort has to
 * read through the same aliases or half the rows would compare as undefined.
 */
const TRADE_SORT_ALIASES: Record<string, string> = {
  symbol: 'ticker',
  tradeOrdinal: 'trade_ordinal',
  entryTime: 'entry_time',
  exitTime: 'exit_time',
  quantity: 'qty',
  entryPrice: 'entry_price',
  exitPrice: 'exit_price',
  totalCommission: 'total_commission',
  netPnl: 'net_pnl',
  exitReason: 'exit_reason',
};

const installRoutedDownloadShim = (page: Page) =>
  page.addInitScript(() => {
    const nativeClick = HTMLAnchorElement.prototype.click;
    const exportPath = /^\/api\/backtester\/runs\/[^/]+\/export\/(?:csv|pdf)$/;

    HTMLAnchorElement.prototype.click = function routedExportClick() {
      const url = new URL(this.href, window.location.href);
      if (!exportPath.test(url.pathname) || url.search) {
        nativeClick.call(this);
        return;
      }

      void (async () => {
        const response = await fetch(url, { cache: 'no-store' });
        const disposition = response.headers.get('content-disposition') ?? '';
        const filename = /filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? 'backtest-report';
        const objectUrl = URL.createObjectURL(await response.blob());
        const downloadLink = document.createElement('a');
        downloadLink.download = filename;
        downloadLink.href = objectUrl;
        downloadLink.hidden = true;
        document.body.append(downloadLink);
        nativeClick.call(downloadLink);
        downloadLink.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
      })();
    };
  });

interface MockOptions {
  abortCreateResponse?: boolean;
  allSymbolsFail?: boolean;
  averageHoldingMilliseconds?: number;
  completeOnCreate?: boolean;
  completeOnPoll?: boolean;
  exportPreflightStatus?: 409 | 503;
  incompleteCurrentSummary?: boolean;
  legacySummary?: boolean;
  processedOnCreate?: number;
  rejectMaliciousPython?: boolean;
  resultHistoryEnd?: number;
  resultHistoryStart?: number;
  returnedStrategyLanguage?: string;
  resultTotal?: number;
  statusNotFoundCount?: number;
  terminalStatus?: 'completed' | 'failed' | 'partial';
  tradeResponseDelayMs?: number;
  tradeTotal?: number;
  tradesFollowProgress?: boolean;
}

const installBacktesterMocks = async (page: Page, options: MockOptions = {}) => {
  // `/backtester` sits behind `AuthGate`, which renders the workspace `inert` for
  // a signed-out visitor and hides it from every role query.
  await signInAsTestUser(page);

  const createBodies: Array<Record<string, unknown>> = [];
  const createAuthorizations: string[] = [];
  const exportRequests: Array<{
    format: 'csv' | 'pdf';
    method: string;
    pathname: string;
    preflight: boolean;
    url: string;
  }> = [];
  const resultRequests: Array<{ offset: number; limit: number }> = [];
  // Every picker list request, universe or screen, as `pathname?search`.
  const listRequests: string[] = [];
  const tradeRequests: Array<{
    offset: number;
    limit: number;
    query: string;
    sort: string | null;
    direction: string | null;
  }> = [];
  let cancelCalls = 0;
  let statusCalls = 0;
  let statusNotFoundRemaining = options.statusNotFoundCount ?? 0;
  let currentStatus = options.completeOnCreate
    ? (options.terminalStatus ?? 'completed')
    : 'running';
  let requestedTotal = 1;
  let currentCompleted = options.processedOnCreate ?? (options.completeOnCreate ? 1 : 0);
  let currentSucceeded = options.allSymbolsFail ? 0 : currentCompleted;
  let currentRunId = 'run-1';
  const resultTotal = options.resultTotal ?? 2;
  const tradeTotal = options.tradeTotal ?? 4;
  let tradeResponseDelayMs = options.tradeResponseDelayMs ?? 0;

  const statusResource = () => ({
    id: currentRunId,
    engineVersion:
      (options.returnedStrategyLanguage ?? createBodies.at(-1)?.strategyLanguage) === 'python'
        ? 'python-ast-v1+proscript-v2'
        : options.legacySummary
          ? 'proscript-v1'
          : 'proscript-v2',
    strategyLanguage:
      options.returnedStrategyLanguage ?? createBodies.at(-1)?.strategyLanguage ?? 'proscript',
    scope: createBodies.at(-1)?.scope ?? 'selected',
    status: currentStatus,
    universeVersion: UNIVERSE_VERSION,
    timeframe: createBodies.at(-1)?.timeframe ?? '1d',
    requestedBars: createBodies.at(-1)?.requestedBars ?? 1_000,
    startTime: createBodies.at(-1)?.startTime ?? null,
    endTime: createBodies.at(-1)?.endTime ?? null,
    asOf: '2026-08-07T12:00:00.000Z',
    progress: {
      total: requestedTotal,
      completed: currentCompleted,
      succeeded: currentSucceeded,
      failed: Math.max(0, currentCompleted - currentSucceeded),
    },
    summary:
      currentStatus === 'completed' || currentStatus === 'failed' || currentStatus === 'partial'
        ? options.allSymbolsFail
          ? {
              schemaVersion: 2,
              trade_statistics_complete: false,
              netProfit: 0,
              profitable: 0,
              capitalWeightedReturnPercent: 0,
              medianReturnPercent: 0,
              worstDrawdownPercent: 0,
              totalTrades: 0,
              winningTrades: 0,
              losingTrades: 0,
              winRatePercent: 0,
              profitFactor: null,
              profitFactorState: 'undefined',
            }
          : options.legacySummary
            ? {
                profitable: Math.max(0, currentSucceeded - 1),
                capitalWeightedReturnPercent: 6.2,
                medianReturnPercent: 5.1,
                worstDrawdownPercent: 8.4,
                totalTrades: currentSucceeded * 24,
                winRatePercent: 58.3,
                profitFactor: 1.42,
              }
            : {
                schemaVersion: 2,
                trade_statistics_complete: !options.incompleteCurrentSummary,
                netProfit: 12_345.67,
                profitable: Math.max(0, currentSucceeded - 1),
                capitalWeightedReturnPercent: 6.2,
                medianReturnPercent: 5.1,
                worstDrawdownPercent: 8.4,
                totalTrades: 48,
                winningTrades: 29,
                losing_trades: 19,
                winRatePercent: 60.42,
                profitFactor: 1.82,
                averageWinner: { netProfit: 420.5, returnPercent: 2.4 },
                averageLoser: { net_profit: -180.25, return_percent: -1.1 },
                largestWinner: { netProfit: 1_200, returnPercent: 7.5 },
                largest_loser: { net_profit: -730, return_percent: -4.3 },
                averageTradeReturnPercent: 0.42,
                median_trade_return_percent: 0.31,
                medianTradeReturnEstimated: true,
                expectancy: 92.4,
                average_r_multiple: 0.84,
                rMultipleTrades: 32,
                maxConsecutiveWins: 6,
                max_consecutive_losses: 3,
                averageHoldingBars: 8.5,
                average_holding_milliseconds: options.averageHoldingMilliseconds ?? 86_400_000,
                longPerformance: {
                  netProfit: 15_000,
                  totalTrades: 30,
                  winningTrades: 20,
                  losingTrades: 10,
                  winRatePercent: 66.67,
                  averageReturnPercent: 0.72,
                  profitFactor: null,
                  profitFactorState: 'infinite',
                },
                short_performance: {
                  net_profit: options.incompleteCurrentSummary ? null : -2_654.33,
                  total_trades: 18,
                  winning_trades: 8,
                  losing_trades: 10,
                  win_rate_percent: 44.44,
                  average_return_percent: -0.18,
                  profit_factor: null,
                  profit_factor_state: 'undefined',
                },
              }
        : null,
  });

  const fulfillExportRequest = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const format = url.pathname.endsWith('/csv') ? 'csv' : 'pdf';
    const preflight = url.searchParams.get('preflight') === '1';
    const filename = `procharting-backtest-${currentRunId}-2026-08-08.${format}`;
    exportRequests.push({
      format,
      method: request.method(),
      pathname: url.pathname,
      preflight,
      url: request.url(),
    });
    if (preflight) {
      await route.fulfill({
        status: options.exportPreflightStatus ?? 200,
        contentType: 'application/json',
        body: JSON.stringify(
          options.exportPreflightStatus
            ? { error: 'Export service is temporarily unavailable.' }
            : {
                available: true,
                contentType: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf',
                filename,
              },
        ),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: {
        'cache-control': 'private, no-store',
        'content-disposition': `attachment; filename="${filename}"`,
        'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf',
      },
      body:
        format === 'csv'
          ? [
              '\uFEFFrecord_type,run_id,run_state',
              `run,${currentRunId},${currentStatus}`,
              'summary_metric,,,',
              'symbol_result,,,',
              'trade,,,',
            ].join('\r\n') + '\r\n'
          : '%PDF-1.7\n% ProCharting backtest report fixture\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
    });
  };

  await page.context().route('**/api/backtester/runs/*/export/*', fulfillExportRequest);

  await page.route('**/api/backtester/**', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (url.pathname === '/api/backtester/universe' || url.pathname === '/api/backtester/screen') {
      listRequests.push(`${url.pathname}${url.search}`);
    }

    if (url.pathname === '/api/backtester/universe') {
      const query = (url.searchParams.get('q') ?? '').trim().toUpperCase();
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Math.min(50, Number(url.searchParams.get('limit') ?? 50));
      const filtered = query
        ? universeSymbols.filter((stock) => stock.symbol.includes(query))
        : universeSymbols;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          version: UNIVERSE_VERSION,
          hash: 'fixture-hash',
          total: UNIVERSE_TOTAL,
          filteredTotal: filtered.length,
          offset,
          limit,
          nextOffset: offset + limit < filtered.length ? offset + limit : null,
          symbols: filtered.slice(offset, offset + limit),
        }),
      });
      return;
    }

    if (url.pathname === '/api/backtester/screen') {
      const query = (url.searchParams.get('q') ?? '').trim().toUpperCase();
      const capOp = url.searchParams.get('capOp');
      const capValue = Number(url.searchParams.get('capValue') ?? Number.NaN);
      const capValueTo = Number(url.searchParams.get('capValueTo') ?? Number.NaN);
      // Same comparisons the real screener asks TradingView for.
      const banded = Number.isFinite(capValue)
        ? screenSymbols.filter((stock) => {
            if (capOp === 'gt') return stock.marketCap > capValue;
            if (capOp === 'gte') return stock.marketCap >= capValue;
            if (capOp === 'lt') return stock.marketCap < capValue;
            if (capOp === 'lte') return stock.marketCap <= capValue;
            if (capOp === 'eq') return stock.marketCap === capValue;
            return stock.marketCap >= capValue && stock.marketCap <= capValueTo;
          })
        : screenSymbols;
      const filtered = query
        ? banded.filter(
            (stock) => stock.symbol.includes(query) || stock.name.toUpperCase().includes(query),
          )
        : banded;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: filtered,
          total: banded.length,
          filteredTotal: filtered.length,
        }),
      });
      return;
    }

    if (url.pathname === '/api/backtester/runs' && request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      createBodies.push(body);
      createAuthorizations.push(request.headers()['authorization'] ?? '');
      if (
        options.rejectMaliciousPython &&
        body.strategyLanguage === 'python' &&
        String(body.strategySource).includes('import os')
      ) {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Invalid Python strategySource: Import "os" is not allowed.',
          }),
        });
        return;
      }
      currentRunId = String(body.requestId ?? currentRunId);
      requestedTotal =
        body.scope === 'full'
          ? UNIVERSE_TOTAL
          : Array.isArray(body.symbols)
            ? body.symbols.length
            : 0;
      currentCompleted =
        options.processedOnCreate ??
        (options.completeOnCreate ? requestedTotal : Math.min(1, requestedTotal));
      currentSucceeded = options.allSymbolsFail ? 0 : currentCompleted;
      if (options.abortCreateResponse) {
        await route.abort('failed');
        return;
      }
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify(statusResource()),
      });
      return;
    }

    if (
      url.pathname === `/api/backtester/runs/${currentRunId}/cancel` &&
      request.method() === 'POST'
    ) {
      cancelCalls += 1;
      currentStatus = 'cancelled';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(statusResource()),
      });
      return;
    }

    if (
      url.pathname === `/api/backtester/runs/${currentRunId}/export/csv` ||
      url.pathname === `/api/backtester/runs/${currentRunId}/export/pdf`
    ) {
      await fulfillExportRequest(route);
      return;
    }

    if (url.pathname === `/api/backtester/runs/${currentRunId}/results`) {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 100));
      resultRequests.push({ offset, limit });
      const rows = Array.from({ length: resultTotal }, (_, index) => {
        if (currentStatus !== 'cancelled' || index < currentCompleted) {
          const row = makeResult(index, options.resultHistoryStart, options.resultHistoryEnd);
          return options.allSymbolsFail
            ? {
                ...row,
                barsUsed: 0,
                error: `Mock market-data failure for ${row.symbol}`,
                historyEnd: null,
                historyStart: null,
                metrics: null,
                status: 'error',
              }
            : row;
        }
        return {
          ordinal: index,
          symbol: `T${String(index).padStart(3, '0')}`,
          status: 'queued',
          barsUsed: 0,
          historyStart: null,
          historyEnd: null,
          metrics: null,
          error: null,
        };
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          results: rows.slice(offset, offset + limit),
          total: rows.length,
          offset,
          limit,
          nextOffset: offset + limit < rows.length ? offset + limit : null,
          summary: statusResource().summary,
        }),
      });
      return;
    }

    if (url.pathname === `/api/backtester/runs/${currentRunId}/trades`) {
      const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0));
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 100)));
      const query = (url.searchParams.get('query') ?? '').trim();
      const sort = url.searchParams.get('sort');
      const direction = url.searchParams.get('direction');
      tradeRequests.push({ offset, limit, query, sort, direction });

      const availableTotal =
        options.tradesFollowProgress && currentStatus === 'running'
          ? Math.min(tradeTotal, currentCompleted)
          : tradeTotal;
      const rows = Array.from({ length: availableTotal }, (_, index) => makeTrade(index));
      const normalizedQuery = query.toUpperCase();
      const filtered = normalizedQuery
        ? rows.filter((row) =>
            String('symbol' in row ? row.symbol : row.ticker)
              .toUpperCase()
              .includes(normalizedQuery),
          )
        : rows;
      // The service sorts before it pages, so the mock must too — a page sorted
      // after slicing would hide exactly the bug this contract exists to prevent.
      const ordered = sort
        ? [...filtered].sort((left, right) => {
            const read = (row: (typeof filtered)[number]) =>
              (row as Record<string, unknown>)[sort] ??
              (row as Record<string, unknown>)[TRADE_SORT_ALIASES[sort] ?? sort];
            const a = read(left);
            const b = read(right);
            const compared =
              typeof a === 'number' && typeof b === 'number'
                ? a - b
                : String(a ?? '').localeCompare(String(b ?? ''));
            return direction === 'desc' ? -compared : compared;
          })
        : filtered;

      if (tradeResponseDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, tradeResponseDelayMs));
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          run_id: currentRunId,
          total: ordered.length,
          query,
          sort,
          direction: direction ?? 'asc',
          offset,
          limit,
          next_offset: offset + limit < ordered.length ? offset + limit : null,
          trades: ordered.slice(offset, offset + limit),
        }),
      });
      return;
    }

    if (url.pathname === `/api/backtester/runs/${currentRunId}` && request.method() === 'GET') {
      statusCalls += 1;
      if (statusNotFoundRemaining > 0) {
        statusNotFoundRemaining -= 1;
        await route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Run has not committed yet.' }),
        });
        return;
      }
      if (options.completeOnPoll) {
        currentStatus = 'completed';
        currentCompleted = requestedTotal;
        currentSucceeded = requestedTotal;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(statusResource()),
      });
      return;
    }

    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ error: `Unhandled mock route: ${url.pathname}` }),
    });
  });

  return {
    createAuthorizations,
    createBodies,
    exportRequests,
    listRequests,
    resultRequests,
    tradeRequests,
    getCancelCalls: () => cancelCalls,
    getStatusCalls: () => statusCalls,
    setTradeResponseDelayMs: (delayMs: number) => {
      tradeResponseDelayMs = delayMs;
    },
    setRunProgress: ({
      status,
      completed,
      succeeded,
    }: {
      status: 'running' | 'completed' | 'partial';
      completed: number;
      succeeded: number;
    }) => {
      currentStatus = status;
      currentCompleted = completed;
      currentSucceeded = succeeded;
    },
  };
};

test.describe('advanced backtester', () => {
  test('uses the light terminal theme by default', async ({ page }) => {
    await installBacktesterMocks(page);
    await page.goto('/backtester');

    const shell = page.locator('main.chart-terminal');
    await expect(shell).toHaveAttribute('data-theme', 'light');
    await expect(shell).toHaveCSS('color-scheme', 'light');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const shellElement = document.querySelector('main.chart-terminal');
          if (!shellElement) return null;
          const shellStyle = getComputedStyle(shellElement);
          const rootStyle = getComputedStyle(document.documentElement);
          return {
            accent: shellStyle.getPropertyValue('--accent').trim(),
            backgroundColor: shellStyle.backgroundColor,
            backgroundImage: shellStyle.backgroundImage,
            canvas: shellStyle.getPropertyValue('--surface-0').trim(),
            ink: shellStyle.getPropertyValue('--text-strong').trim(),
            negative: shellStyle.getPropertyValue('--negative').trim(),
            negativeDense: shellStyle.getPropertyValue('--negative-dense').trim(),
            paper: shellStyle.getPropertyValue('--surface-1').trim(),
            positive: shellStyle.getPropertyValue('--positive').trim(),
            positiveDense: shellStyle.getPropertyValue('--positive-dense').trim(),
            rootBackground: rootStyle.backgroundColor,
            rootColorScheme: rootStyle.colorScheme,
            rootTheme: document.documentElement.getAttribute('data-backtester-theme'),
            warn: shellStyle.getPropertyValue('--warn').trim(),
            warnDense: shellStyle.getPropertyValue('--warn-dense').trim(),
          };
        }),
      )
      // The ledger tones live on the `-dense` siblings now (design/DESIGN.md
      // § Dense/ledger tones). `--positive`/`--negative`/`--warn` keep the chart
      // values; the page-local hex overrides they used to carry are gone.
      .toEqual({
        accent: '#422082',
        backgroundColor: 'rgb(248, 245, 251)',
        backgroundImage: 'none',
        canvas: '#f8f5fb',
        ink: '#1f1633',
        negative: '#c84274',
        negativeDense: '#ad285b',
        paper: '#ffffff',
        positive: '#16846d',
        positiveDense: '#0f6f5d',
        rootBackground: 'rgb(248, 245, 251)',
        rootColorScheme: 'light',
        rootTheme: 'light',
        warn: '#b98a12',
        warnDense: '#7a5a00',
      });

    await page.setViewportSize({ width: 844, height: 390 });
    const shortViewport = await page.evaluate(() => ({
      background: getComputedStyle(document.documentElement).backgroundColor,
      clientHeight: document.documentElement.clientHeight,
      scrollHeight: document.documentElement.scrollHeight,
    }));
    expect(shortViewport.background).toBe('rgb(248, 245, 251)');
    expect(shortViewport.scrollHeight).toBeGreaterThan(shortViewport.clientHeight);
  });

  test('runs selected-symbol Python beta through the sandbox contract and preserves drafts', async ({
    page,
  }) => {
    const mocks = await installBacktesterMocks(page, {
      completeOnCreate: true,
      rejectMaliciousPython: true,
    });
    await page.goto('/backtester?symbol=AAPL');

    const proscriptEditor = page.getByLabel('ProScript strategy source');
    const proscriptDraft = `${await proscriptEditor.inputValue()}\n# preserved ProScript draft`;
    await proscriptEditor.fill(proscriptDraft);
    await page.getByRole('radio', { name: /^All / }).check();
    const languageSelect = page.getByRole('combobox', { name: 'Strategy language' });
    await languageSelect.selectOption('python');
    await expect(page.getByText('Python beta · AST-only')).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Selected 1' })).toBeChecked();
    await expect(page.getByRole('radio', { name: /^All / })).toBeDisabled();

    const pythonEditor = page.getByLabel('Python strategy source');
    await expect(pythonEditor).toHaveValue(/from procharting import strategy/);
    await pythonEditor.fill('import os');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: /Run backtest on 1 symbol/ }).click();
    const maliciousSourceError = page.getByRole('alert').filter({ hasText: 'Backtest error' });
    await expect(maliciousSourceError).toContainText('Import "os" is not allowed');
    await expect(maliciousSourceError).toBeInViewport();
    await expect(page.getByRole('tab', { name: 'Results', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.getByRole('tab', { name: 'Editor', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.getByRole('button', { name: 'Restore example' }).click();
    const pythonDraft = `${await pythonEditor.inputValue()}\n# preserved draft`;
    await pythonEditor.fill(pythonDraft);
    await languageSelect.selectOption('proscript');
    await expect(page.getByLabel('ProScript strategy source')).toHaveValue(proscriptDraft);
    await languageSelect.selectOption('python');
    await expect(pythonEditor).toHaveValue(pythonDraft);

    await page.getByRole('tab', { name: 'Python guide' }).click();
    await expect(page.getByText(/User code is never executed/)).toBeVisible();
    await page.getByRole('button', { name: /Run backtest on 1 symbol/ }).click();

    await expect.poll(() => mocks.createBodies.length).toBe(2);
    expect(mocks.createBodies[1]).toMatchObject({
      scope: 'selected',
      strategyLanguage: 'python',
      symbols: ['AAPL'],
    });
    expect(mocks.createAuthorizations).toEqual([
      'Bearer e2e-access-token',
      'Bearer e2e-access-token',
    ]);
    await page.getByRole('tab', { name: 'Overview' }).click();
    await expect(page.getByText('Python (AST-only beta)')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => ({
          language: window.localStorage.getItem('procharting.backtester.language.v1'),
          proscriptSource: window.localStorage.getItem('procharting.proscript.source.v1'),
          pythonSource: window.localStorage.getItem('procharting.python-strategy.source.v1'),
        })),
      )
      .toEqual({ language: 'python', proscriptSource: proscriptDraft, pythonSource: pythonDraft });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('tab', { name: 'Editor', exact: true }).click();
    await expect(languageSelect).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Restore example' })).toBeInViewport();
    const editorHeaderLayout = await languageSelect.evaluate((select) => {
      const header = select.parentElement?.parentElement;
      const bounds = header?.getBoundingClientRect();
      return {
        clientWidth: header?.clientWidth ?? -1,
        left: bounds?.left ?? -1,
        right: bounds?.right ?? -1,
        scrollWidth: header?.scrollWidth ?? -1,
      };
    });
    expect(editorHeaderLayout.left).toBeGreaterThanOrEqual(0);
    expect(editorHeaderLayout.right).toBeLessThanOrEqual(390);
    expect(editorHeaderLayout.scrollWidth).toBeLessThanOrEqual(editorHeaderLayout.clientWidth);

    await page.reload();
    await expect(languageSelect).toHaveValue('python');
    await expect(page.getByRole('radio', { name: /^All / })).toBeDisabled();
    await expect(page.getByLabel('Python strategy source')).toHaveValue(pythonDraft);
    await expect(page.getByText('Python beta · AST-only')).toHaveText('Python beta · AST-only');
    await page.getByRole('tab', { name: 'Overview' }).click();
    await expect(page.getByText('Python (AST-only beta)')).toBeVisible();
    expect(mocks.createBodies).toHaveLength(2);

    await page.getByRole('tab', { name: 'Editor', exact: true }).click();
    await page.getByLabel('Python strategy source').fill('');
    await expect
      .poll(() =>
        page.evaluate(() => window.localStorage.getItem('procharting.python-strategy.source.v1')),
      )
      .toBe('');
    await page.reload();
    await expect(languageSelect).toHaveValue('python');
    await expect(page.getByLabel('Python strategy source')).toHaveValue('');
    await expect(page.getByRole('button', { name: /Run backtest on 1 symbol/ })).toBeDisabled();
  });

  test('rejects an unsupported run language instead of silently treating it as ProScript', async ({
    page,
  }) => {
    await installBacktesterMocks(page, {
      completeOnCreate: true,
      returnedStrategyLanguage: 'pyhton',
    });
    await page.goto('/backtester?symbol=AAPL');

    await page.getByRole('button', { name: /Run backtest on 1 symbol/ }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Backtest error' })).toContainText(
      'unsupported strategy language: "pyhton"',
    );
    await expect
      .poll(() =>
        page.evaluate(() => window.localStorage.getItem('procharting.backtester.current-run.v1')),
      )
      .toBeNull();
  });

  test('searches and selects a valid one-character ticker', async ({ page }) => {
    await installBacktesterMocks(page);
    await page.goto('/backtester?symbol=AAPL');

    await page.getByRole('button', { name: 'Choose symbols' }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose US-listed symbols' });
    await dialog.getByRole('searchbox', { name: 'Search universe' }).fill('A');

    const oneLetterTicker = dialog.getByRole('checkbox', {
      name: /A Agilent Technologies/,
    });
    await expect(oneLetterTicker).toBeVisible();
    await oneLetterTicker.check();
    await dialog.getByRole('button', { name: 'Apply 2' }).click();

    await expect(page.getByRole('radio', { name: 'Selected 2' })).toBeChecked();
  });

  test('imports scanner CSV symbols as the exact selected backtest universe', async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedBacktesterResponses: string[] = [];
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        !message.location().url.includes('www.googletagmanager.com')
      ) {
        consoleErrors.push(message.text());
      }
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (response) => {
      if (response.url().includes('/api/backtester/') && response.status() >= 400) {
        failedBacktesterResponses.push(`${response.status()} ${response.url()}`);
      }
    });

    const mocks = await installBacktesterMocks(page);
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Choose symbols' }).click();

    const dialog = page.getByRole('dialog', { name: 'Choose US-listed symbols' });
    const csvInput = dialog.getByLabel('Stock symbol CSV file');
    const chooseCsvButton = dialog.getByRole('button', { name: 'Choose CSV file' });
    await chooseCsvButton.focus();
    const [fileChooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      chooseCsvButton.press('Enter'),
    ]);
    await fileChooser.setFiles({
      buffer: Buffer.from(
        '\uFEFF"Symbol","Name","Market"\r\n' +
          '"a","Agilent Technologies","NYSE"\r\n' +
          '"BRK.B","Berkshire Hathaway","NYSE"\r\n' +
          '"A","Duplicate","NYSE"\r\n' +
          '"bad symbol","Invalid","NYSE"\r\n',
      ),
      mimeType: 'text/csv',
      name: 'scanner-selection.csv',
    });

    const importStatus = dialog
      .getByRole('region', { name: 'Import scanner CSV' })
      .locator('[aria-live="polite"]');
    const importReceipt = dialog.locator('p').filter({ hasText: 'scanner-selection.csv' });
    await expect(dialog.getByRole('status')).toContainText('2 selected symbols');
    await expect(importStatus).toContainText('scanner-selection.csv imported');
    await expect(importStatus).not.toContainText('2 selected');
    await expect(chooseCsvButton).toBeFocused();
    await expect(importReceipt).toContainText('2 selected from 4 data rows');
    await expect(importReceipt).toContainText('1 duplicate row skipped');
    await expect(importReceipt).toContainText('1 invalid row skipped');
    await expect(importReceipt).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Show selected (2)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(dialog.getByRole('checkbox', { name: /A Agilent Technologies/ })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: /BRK-B Berkshire Hathaway/ })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: /AAPL/ })).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(dialog.getByText('Import scanner CSV')).toBeVisible();
    await expect(chooseCsvButton).toBeVisible();
    const mobileLayout = await dialog.evaluate((dialogElement) => {
      const importRow = Array.from(dialogElement.querySelectorAll('section')).find((section) =>
        section.textContent?.includes('Import scanner CSV'),
      );
      const importButton = importRow?.querySelector('button');
      const receipt = importRow?.querySelector('p');
      const surface = dialogElement.firstElementChild;
      if (
        !(importRow instanceof HTMLElement) ||
        !(importButton instanceof HTMLElement) ||
        !(receipt instanceof HTMLElement) ||
        !(surface instanceof HTMLElement)
      ) {
        throw new Error('CSV import layout is incomplete.');
      }
      const surfaceRect = surface.getBoundingClientRect();
      const contained = [importRow, importButton, receipt].every((element) => {
        const rect = element.getBoundingClientRect();
        return rect.left >= surfaceRect.left - 1 && rect.right <= surfaceRect.right + 1;
      });
      return {
        contained,
        documentClientWidth: document.documentElement.clientWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        importButtonFits: importButton.scrollWidth <= importButton.clientWidth,
        importRowFits: importRow.scrollWidth <= importRow.clientWidth,
        receiptFits: receipt.scrollWidth <= receipt.clientWidth,
      };
    });
    expect(mobileLayout.contained).toBe(true);
    expect(mobileLayout.importButtonFits).toBe(true);
    expect(mobileLayout.importRowFits).toBe(true);
    expect(mobileLayout.receiptFits).toBe(true);
    expect(mobileLayout.documentScrollWidth).toBeLessThanOrEqual(mobileLayout.documentClientWidth);

    // A failed replacement is non-destructive: the successful two-symbol draft remains applyable.
    await chooseCsvButton.focus();
    await csvInput.evaluate((element) => {
      const browserWindow = window as typeof window & {
        finishBacktesterCsvRead?: () => void;
      };
      const file = new File(['pending'], 'missing-symbol.csv', { type: 'text/csv' });
      Object.defineProperty(file, 'text', {
        value: () =>
          new Promise<string>((resolve) => {
            browserWindow.finishBacktesterCsvRead = () =>
              resolve('"Name","Price"\r\n"No symbol column","10"\r\n');
          }),
      });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const input = element as HTMLInputElement;
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(importStatus).toHaveText('Reading CSV file…');
    const readingCsvButton = dialog.getByRole('button', { name: 'Reading CSV…' });
    await expect(readingCsvButton).toHaveAttribute('aria-busy', 'true');
    await expect(readingCsvButton).toHaveAttribute('aria-disabled', 'true');
    await expect(readingCsvButton).toBeFocused();
    await expect(dialog.getByRole('button', { name: 'Apply 2' })).toBeDisabled();
    await page.evaluate(() => {
      const browserWindow = window as typeof window & {
        finishBacktesterCsvRead?: () => void;
      };
      browserWindow.finishBacktesterCsvRead?.();
      delete browserWindow.finishBacktesterCsvRead;
    });
    await expect(dialog.getByRole('alert')).toContainText('needs a Symbol, Ticker');
    await expect(chooseCsvButton).toHaveAttribute('aria-busy', 'false');
    await expect(chooseCsvButton).toHaveAttribute('aria-disabled', 'false');
    await expect(dialog.getByRole('button', { name: 'Apply 2' })).toBeEnabled();
    await expect(dialog.getByRole('checkbox')).toHaveCount(2);
    await expect(dialog.getByRole('checkbox', { name: /A Agilent Technologies/ })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: /BRK-B Berkshire Hathaway/ })).toBeChecked();

    // Oversized files are rejected before reading and leave the successful draft untouched.
    await csvInput.evaluate((element, maximumBytes) => {
      const file = new File(['Symbol\nMSFT\n'], 'oversized.csv', { type: 'text/csv' });
      Object.defineProperties(file, {
        size: { value: maximumBytes + 1 },
        text: {
          value: () => {
            document.documentElement.dataset.oversizedCsvRead = 'true';
            return Promise.resolve('Symbol\nMSFT\n');
          },
        },
      });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const input = element as HTMLInputElement;
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, BACKTESTER_CSV_MAX_BYTES);
    await expect(dialog.getByRole('alert')).toContainText('50 MiB or smaller');
    await expect(dialog.getByRole('button', { name: 'Show selected (2)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(dialog.getByRole('checkbox', { name: /A Agilent Technologies/ })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: /BRK-B Berkshire Hathaway/ })).toBeChecked();
    await expect(dialog.getByRole('button', { name: 'Apply 2' })).toBeEnabled();
    expect(await page.locator('html').getAttribute('data-oversized-csv-read')).toBeNull();

    await page.setViewportSize({ width: 780, height: 560 });
    const selectorSurface = dialog.locator(':scope > div');
    await expect
      .poll(() => selectorSurface.evaluate((surface) => getComputedStyle(surface).overflowY))
      .toBe('auto');

    await page.setViewportSize({ width: 844, height: 390 });
    await expect
      .poll(() =>
        selectorSurface.evaluate((surface) => ({
          clientHeight: surface.clientHeight,
          overflowY: getComputedStyle(surface).overflowY,
          scrollHeight: surface.scrollHeight,
        })),
      )
      .toMatchObject({ overflowY: 'auto' });
    const shortLayout = await selectorSurface.evaluate((surface) => ({
      clientHeight: surface.clientHeight,
      scrollHeight: surface.scrollHeight,
    }));
    expect(shortLayout.scrollHeight).toBeGreaterThan(shortLayout.clientHeight);

    await dialog.getByRole('group', { name: 'US-listed symbol search results' }).hover();
    const scrollBeforeWheel = await selectorSurface.evaluate((surface) => ({
      maximum: surface.scrollHeight - surface.clientHeight,
      top: surface.scrollTop,
    }));
    await page.mouse.wheel(
      0,
      scrollBeforeWheel.top >= scrollBeforeWheel.maximum / 2 ? -2_000 : 2_000,
    );
    await expect
      .poll(() => selectorSurface.evaluate((surface) => surface.scrollTop))
      .not.toBe(scrollBeforeWheel.top);

    const applyImport = dialog.getByRole('button', { name: 'Apply 2' });
    await expect(applyImport).toBeEnabled();
    await applyImport.scrollIntoViewIfNeeded();
    await applyImport.focus();
    await expect(applyImport).toBeFocused();
    await applyImport.click();

    await expect(page.getByRole('radio', { name: 'Selected 2' })).toBeChecked();
    await page.getByRole('button', { name: 'Run backtest on 2 symbols' }).click();
    await expect.poll(() => mocks.createBodies.length).toBe(1);
    expect(mocks.createBodies[0]).toMatchObject({
      scope: 'selected',
      symbols: ['A', 'BRK-B'],
    });
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(failedBacktesterResponses).toEqual([]);
  });

  test('screens the universe by index and market cap, then bulk-adds the matches', async ({
    page,
  }) => {
    const mocks = await installBacktesterMocks(page);
    await page.goto('/backtester?symbol=AAPL');

    await page.getByRole('button', { name: 'Choose symbols' }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose US-listed symbols' });
    const status = dialog.getByRole('status');

    // Default path is unchanged: plain ticker search over the service universe.
    await expect(status).toContainText('Showing the first 50 of 12,690 symbols');

    // The search box draws the accent glow on focus (the light theme's --glow-accent).
    const search = dialog.getByLabel('Search universe');
    await search.focus();
    await expect(search).toHaveCSS('box-shadow', 'rgba(66, 32, 130, 0.1) 0px 0px 0px 3px');

    await dialog.getByRole('button', { name: 'S&P 500' }).click();
    await expect(status).toContainText('620 matches in S&P 500');
    await expect(status).toContainText('Showing the first 100');
    await expect(dialog.getByRole('checkbox')).toHaveCount(100);
    await expect(dialog.getByRole('checkbox', { name: /S000/ })).toBeVisible();
    await expect(dialog.getByText('$620B').first()).toBeVisible();

    await dialog.getByRole('button', { name: /Show 100 more/ }).click();
    await expect(dialog.getByRole('checkbox')).toHaveCount(200);

    // Filters compose: the index chip stays on while a typed cap condition
    // narrows it. Fixture caps run 620B down to 1B, so >= 500B keeps 121.
    const capValue = dialog.getByLabel('Value', { exact: true });
    await capValue.fill('500B');
    // A cap input's focus is its field's 55% accent border alone; the glow would draw a second
    // rectangle inside the field.
    await expect(capValue).toHaveCSS('box-shadow', 'none');
    await expect(capValue.locator('xpath=..')).toHaveCSS(
      'border-top-color',
      'color(srgb 0.258824 0.12549 0.509804 / 0.55)',
    );
    await expect(dialog.getByRole('button', { name: 'S&P 500' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(status).toContainText('121 matches in S&P 500 · cap greater than or equal $500B');
    await expect(dialog.getByRole('checkbox')).toHaveCount(100);

    // Every condition from the screener's Manual setup is offered here.
    await dialog.getByLabel('Condition').selectOption('lt');
    await expect(status).toContainText('499 matches in S&P 500 · cap less than $500B');

    // Between reveals the second bound and reads as a range.
    await dialog.getByLabel('Condition').selectOption('between');
    await dialog.getByLabel('From', { exact: true }).fill('100B');
    await dialog.getByLabel('To', { exact: true }).fill('300B');
    await expect(status).toContainText('201 matches in S&P 500 · cap $100B–$300B');

    // Clearing the value drops the cap axis and leaves the index alone.
    await dialog.getByRole('button', { name: 'Clear cap' }).click();
    await expect(status).toContainText('620 matches in S&P 500');

    // 620 matches against a 500 cap, with AAPL already seeded from the URL.
    await dialog.getByRole('button', { name: 'Add all 620' }).click();
    await expect(status).toContainText('Added 499 of 620 matches, largest by market cap');
    await expect(status).toContainText('capped at 500');

    await dialog.getByRole('button', { name: 'Apply 500' }).click();
    await expect(page.getByRole('radio', { name: 'Selected 500' })).toBeChecked();

    await page.getByRole('button', { name: 'Run backtest on 500 symbols' }).click();
    await expect.poll(() => mocks.createBodies.length).toBe(1);
    const symbols = mocks.createBodies[0].symbols as string[];
    expect(symbols).toHaveLength(500);
    expect(symbols.slice(0, 3)).toEqual(['AAPL', 'S000', 'S001']);
  });

  test('holds the screen on an unreadable market cap and writes typed caps compactly', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        !message.location().url.includes('www.googletagmanager.com')
      ) {
        consoleErrors.push(message.text());
      }
    });
    // No collector runs here, and this test outlives the mount heartbeat's 503; the telemetry
    // suite verifies reporting.
    await page.route('**/api/telemetry', (route) => route.fulfill({ status: 204, body: '' }));
    const mocks = await installBacktesterMocks(page);
    await page.goto('/backtester?symbol=AAPL');

    await page.getByRole('button', { name: 'Choose symbols' }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose US-listed symbols' });
    const status = dialog.getByRole('status');
    const capAlert = dialog.getByRole('alert');
    const heldStatus = 'Market cap not applied. Nothing is screened until it is a number.';
    // Past the picker's 250ms debounce, so a request that was going to fire has fired.
    const settle = () => page.waitForTimeout(750);

    await dialog.getByRole('button', { name: 'S&P 500' }).click();
    await expect(status).toContainText('620 matches in S&P 500');

    // Unreadable text holds the screen. It is not dropped in favour of the index alone, which
    // would offer to add 620 symbols the user did not ask for.
    const value = dialog.getByLabel('Value', { exact: true });
    let requestCount = mocks.listRequests.length;
    await value.fill('1C');
    await expect(capAlert).toHaveText('Value must be a number.');
    await expect(value).toHaveAttribute('aria-invalid', 'true');
    await expect(value).toHaveAccessibleDescription('Value must be a number.');
    // `scanner-filter-value-invalid`: the light theme's --negative, held over the focus tint.
    await expect(value).toBeFocused();
    await expect(value.locator('xpath=..')).toHaveCSS('border-top-color', 'rgb(200, 66, 116)');
    await expect(status).toHaveText(heldStatus);
    await expect(dialog.getByRole('checkbox')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /^Add all/ })).toHaveCount(0);
    await expect(dialog.getByText('No matches')).toHaveCount(0);
    await settle();
    expect(mocks.listRequests.slice(requestCount)).toEqual([]);

    // Between relabels the bound, and the error follows it.
    await dialog.getByLabel('Condition').selectOption('between');
    const from = dialog.getByLabel('From', { exact: true });
    const to = dialog.getByLabel('To', { exact: true });
    await expect(capAlert).toHaveText('From must be a number.');
    await from.fill('100B');
    await expect(capAlert).toHaveCount(0);
    await expect(status).toContainText('620 matches in S&P 500');

    // A valid From is not screened alone when To cannot be read.
    requestCount = mocks.listRequests.length;
    await to.fill('1C');
    await expect(capAlert).toHaveText('To must be a number.');
    await expect(to).toHaveAttribute('aria-invalid', 'true');
    await expect(from).not.toHaveAttribute('aria-invalid');
    await expect(status).toHaveText(heldStatus);
    await expect(dialog.getByRole('checkbox')).toHaveCount(0);
    await settle();
    expect(mocks.listRequests.slice(requestCount)).toEqual([]);

    // A To left over from Between does not count against another condition.
    await dialog.getByLabel('Condition').selectOption('gt');
    await expect(capAlert).toHaveCount(0);
    await expect(status).toContainText('520 matches in S&P 500 · cap greater than $100B');

    await dialog.getByLabel('Condition').selectOption('between');
    await expect(capAlert).toHaveText('To must be a number.');
    await to.fill('300000000000');
    await expect(status).toContainText('201 matches in S&P 500 · cap $100B–$300B');
    await expect(to).toHaveValue('300000000000');

    // Leaving the field compacts it. The number is unchanged, so the list is neither re-screened
    // nor cleared: Add all, which takes the blur, still finds its button and its notice stays.
    requestCount = mocks.listRequests.length;
    await dialog.getByRole('button', { name: 'Add all 201' }).click();
    await expect(to).toHaveValue('300B');
    await expect(status).toHaveText('Added 201 symbols.');
    await settle();
    await expect(status).toHaveText('Added 201 symbols.');
    expect(mocks.listRequests.slice(requestCount)).toEqual([]);

    await from.fill('1000000000');
    await from.press('Tab');
    await expect(from).toHaveValue('1B');
    await expect(status).toContainText('300 matches in S&P 500 · cap $1B–$300B');

    // Clear cap is offered for text in To alone, too.
    await dialog.getByRole('button', { name: 'Clear cap' }).click();
    await to.fill('1C');
    await expect(capAlert).toHaveText('To must be a number.');
    await dialog.getByRole('button', { name: 'Clear cap' }).click();
    await expect(capAlert).toHaveCount(0);
    await expect(to).toHaveValue('');
    await expect(status).toContainText('620 matches in S&P 500');
    expect(consoleErrors).toEqual([]);
  });

  test('searches a capped universe, runs 15,000 dated bars, and polls to completion', async ({
    page,
  }) => {
    const mocks = await installBacktesterMocks(page, { completeOnPoll: true, resultTotal: 2 });
    await page.goto('/backtester?symbol=AAPL&timeframe=1w');

    await expect(page.getByRole('heading', { name: 'Advanced backtesting' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'All 12,690' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Selected 1' })).toBeChecked();

    await page.getByRole('button', { name: 'Choose symbols' }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose US-listed symbols' });
    const search = dialog.getByRole('searchbox', { name: 'Search universe' });
    await expect(search).toBeFocused();
    await expect(dialog.getByRole('checkbox')).toHaveCount(50);
    await expect(dialog.getByRole('checkbox', { name: /A Agilent Technologies/ })).toBeVisible();
    await expect(dialog.getByRole('status')).toContainText(
      'Showing the first 50 of 12,690 symbols',
    );
    await search.fill('T0');
    await expect(dialog.getByRole('checkbox')).toHaveCount(50);
    await dialog.getByRole('checkbox', { name: /T000/ }).check();
    await dialog.getByRole('button', { name: 'Apply 2' }).click();

    await expect(page.getByRole('radio', { name: 'Selected 2' })).toBeChecked();
    await page.getByLabel('Max bars').fill('15000');
    await page.getByLabel('From').fill('2024-01-02');
    await page.getByLabel('Through').fill('2024-12-31');
    const runButton = page.getByRole('button', { name: 'Run backtest on 2 symbols' });
    await expect(runButton).toBeEnabled();
    await runButton.click();
    await expect(page.getByRole('progressbar', { name: 'Backtest progress' })).toBeVisible();

    await expect.poll(() => mocks.createBodies.length).toBe(1);
    expect(mocks.createBodies[0]).toMatchObject({
      scope: 'selected',
      symbols: ['AAPL', 'T000'],
      universeVersion: UNIVERSE_VERSION,
      timeframe: '1w',
      requestedBars: 15_000,
      startTime: Date.UTC(2024, 0, 2),
      endTime: Date.UTC(2025, 0, 1),
    });
    expect(mocks.createBodies[0].requestId).toEqual(expect.any(String));
    expect(String(mocks.createBodies[0].requestId)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(mocks.createBodies[0]).not.toHaveProperty('asOf');
    expect(String(mocks.createBodies[0].strategySource)).toContain('strategy');

    await expect(page.getByRole('status').filter({ hasText: 'Complete' })).toBeVisible({
      timeout: 6_000,
    });
    expect(mocks.getStatusCalls()).toBeGreaterThanOrEqual(1);
    await expect(page.getByRole('link', { name: 'Open T000 chart' })).toHaveAttribute(
      'href',
      /symbol=STOCK%3AT000.*timeframe=1w/,
    );

    await expect
      .poll(() =>
        page.evaluate(() => window.localStorage.getItem('procharting.backtester.current-run.v1')),
      )
      .toBe(String(mocks.createBodies[0].requestId));
    const statusCallsBeforeReload = mocks.getStatusCalls();
    await page.reload();
    await expect.poll(() => mocks.getStatusCalls()).toBeGreaterThan(statusCallsBeforeReload);
    await expect(page.getByRole('status').filter({ hasText: 'Complete' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Selected 2' })).toBeChecked();
    await expect(page.getByLabel('Timeframe')).toHaveValue('1w');
    await expect(page.getByLabel('Max bars')).toHaveValue('15000');
    await expect(page.getByLabel('From')).toHaveValue('2024-01-02');
    await expect(page.getByLabel('Through')).toHaveValue('2024-12-31');
    await expect(
      page.getByText('Requested from (UTC)', { exact: true }).locator('..'),
    ).toContainText('Jan 02, 2024');
    await expect(
      page.getByText('Requested through (UTC)', { exact: true }).locator('..'),
    ).toContainText('Dec 31, 2024');
    await expect(
      page.getByText('Maximum bars / symbol', { exact: true }).locator('..'),
    ).toContainText('15,000');
    await expect(page.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('presents completed results in outcome, risk, and trade-quality order', async ({ page }) => {
    await installBacktesterMocks(page, { completeOnCreate: true });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();

    await expect(page.getByRole('status').filter({ hasText: 'Complete' })).toBeVisible();
    await page.getByRole('tab', { name: 'Overview' }).click();
    const overview = page.getByRole('tabpanel', { name: 'Overview' });
    await expect(page.getByText('Requested window', { exact: true }).locator('..')).toContainText(
      'Latest 1,000 bars / symbol',
    );
    await expect(page.getByText('Requested from (UTC)', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Requested through (UTC)', { exact: true })).toHaveCount(0);
    await expect(overview.getByRole('heading', { level: 3 })).toHaveText([
      'Outcome',
      'Universe outcome & risk',
      'Trade quality',
      'Long vs short performance',
      'Run & data window',
    ]);

    const metricLabels = [
      'Net profit',
      'Capital-weighted return',
      'Successful symbols',
      'Failed symbols',
      'Profitable symbols',
      'Median symbol return',
      'Worst single-symbol drawdown',
      'Total trades',
      'Winning trades',
      'Losing trades',
      'Win rate',
      'Average winner',
      'Average loser',
      'Largest winner',
      'Largest loser',
      'Average return / trade',
      'Median return / trade',
      'P&L profit factor',
      'Expectancy / trade',
      'Average R multiple',
      'Max consecutive wins',
      'Max consecutive losses',
      'Average holding period',
      'Long vs short performance',
    ];
    for (const label of metricLabels) {
      await expect(page.getByText(label, { exact: true }), `${label} appears once`).toHaveCount(1);
    }

    const operationalLabels = ['Processed', 'Progress', 'Successful', 'Failed'];
    for (const label of operationalLabels) {
      await expect(
        page.getByText(label, { exact: true }),
        `${label} appears once in the run statistics tape`,
      ).toHaveCount(1);
    }

    const removedTileLabels = [
      'Capital-wtd mean',
      'Combined win rate',
      'Combined PF',
      'Profitable',
      'Median return',
    ];
    for (const label of removedTileLabels) {
      await expect(page.getByText(label, { exact: true }), `${label} tile is removed`).toHaveCount(
        0,
      );
    }

    const metric = (label: string) => page.getByText(label, { exact: true }).locator('..');
    await expect(metric('Net profit')).toContainText('$12,345.67');
    await expect(metric('Capital-weighted return')).toContainText('6.20%');
    await expect(metric('Successful symbols')).toContainText('1');
    await expect(metric('Successful symbols')).toContainText('of 1');
    await expect(metric('Failed symbols')).toContainText('0');
    await expect(metric('Worst single-symbol drawdown')).toContainText('8.40%');
    await expect(metric('Average loser')).toContainText('-$180.25');
    await expect(metric('Average loser')).toContainText('-1.10%');
    await expect(metric('Median return / trade')).toContainText('≈0.31%');
    await expect(metric('Median return / trade')).toContainText('Estimated');
    await expect(metric('Average R multiple')).toContainText('0.84R');
    await expect(metric('Average R multiple')).toContainText('32 with risk');
    await expect(metric('Average holding period')).toContainText('8.5 bars');
    await expect(metric('Average holding period')).toContainText('1.0d');
    await expect(page.getByText('Engine', { exact: true }).locator('..')).toContainText(
      'proscript-v2',
    );
    await expect(
      page.getByText(/independent equal slice of the total USD initial capital/),
    ).toBeVisible();
    await expect(page.getByText(/Benchmark comparisons are per symbol/)).toBeVisible();
    await expect(overview.locator('dt').filter({ hasText: 'Buy & hold' })).toHaveCount(0);

    const comparison = page.getByRole('table', { name: 'Long vs short performance' });
    const longRow = comparison.getByRole('row', { name: /^Long/ });
    const shortRow = comparison.getByRole('row', { name: /^Short/ });
    await expect(longRow).toContainText('20W · 10L');
    await expect(longRow).toContainText('+$15K');
    await expect(longRow).toContainText('+0.72%');
    await expect(longRow).toContainText('∞');
    await expect(longRow.getByLabel('Infinite')).toBeVisible();
    await expect(shortRow).toContainText('8W · 10L');
    await expect(shortRow).toContainText('-$2.654K');
    const shortNetProfit = shortRow.getByRole('cell').nth(1);
    await expect(shortNetProfit).toHaveAttribute('title', '-$2,654.33');
    await expect(shortNetProfit.getByLabel('-$2,654.33')).toBeVisible();
    await expect(shortRow).toContainText('-0.18%');
    await expect(shortRow.getByLabel('Not available')).toBeVisible();

    await page.getByRole('tab', { name: 'Symbols' }).click();
    const symbolTable = page.getByRole('table', {
      name: 'Per-symbol advanced backtest comparison',
    });
    await expect(symbolTable.getByRole('columnheader')).toHaveText([
      'Symbol',
      'Status',
      'Bars used',
      'Actual history (UTC)',
      'Strategy return',
      'Buy & hold return',
      'Excess vs buy & hold',
      'Max drawdown',
      'Trades',
      'Win rate',
      'P&L profit factor',
      'Detail',
    ]);
    await expect(symbolTable.getByRole('row', { name: /^T000/ }).locator('td')).toHaveText([
      'Complete',
      '1,000',
      'Jan 03, 2022 – Aug 06, 2026',
      '12.50%',
      '5.00%',
      '7.50%',
      '8.40%',
      '24',
      '58.30%',
      '1.42',
      'Open chart',
    ]);
  });

  test('downloads completed CSV and PDF reports from same-origin export endpoints', async ({
    page,
  }) => {
    await installRoutedDownloadShim(page);
    const mocks = await installBacktesterMocks(page, { completeOnCreate: true });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();

    const runId = String(mocks.createBodies.at(-1)?.requestId);
    const csvButton = page.getByRole('button', { name: 'Export backtest report as CSV' });
    const pdfButton = page.getByRole('button', { name: 'Export backtest report as PDF' });
    await expect(csvButton).toBeEnabled();
    await expect(pdfButton).toBeEnabled();

    const [csvDownload] = await Promise.all([page.waitForEvent('download'), csvButton.click()]);
    await expect.poll(() => mocks.exportRequests.length).toBe(2);
    expect(csvDownload.suggestedFilename()).toBe(`procharting-backtest-${runId}-2026-08-08.csv`);
    const csvPath = await csvDownload.path();
    if (!csvPath) throw new Error('The CSV download did not produce a local file.');
    const csv = await readFile(csvPath, 'utf8');
    expect(csv).toContain('record_type,run_id,run_state');
    expect(csv).toContain(`run,${runId},completed`);
    expect(csv).toContain('summary_metric');
    expect(csv).toContain('symbol_result');
    expect(csv).toContain('trade');

    const [pdfDownload] = await Promise.all([page.waitForEvent('download'), pdfButton.click()]);
    expect(pdfDownload.suggestedFilename()).toBe(`procharting-backtest-${runId}-2026-08-08.pdf`);
    const pdfPath = await pdfDownload.path();
    if (!pdfPath) throw new Error('The PDF download did not produce a local file.');
    const pdf = await readFile(pdfPath);
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(pdf.toString('utf8')).toContain('ProCharting backtest report fixture');
    expect(mocks.exportRequests).toMatchObject([
      {
        format: 'csv',
        method: 'GET',
        pathname: `/api/backtester/runs/${runId}/export/csv`,
        preflight: true,
      },
      {
        format: 'csv',
        method: 'GET',
        pathname: `/api/backtester/runs/${runId}/export/csv`,
        preflight: false,
      },
      {
        format: 'pdf',
        method: 'GET',
        pathname: `/api/backtester/runs/${runId}/export/pdf`,
        preflight: true,
      },
      {
        format: 'pdf',
        method: 'GET',
        pathname: `/api/backtester/runs/${runId}/export/pdf`,
        preflight: false,
      },
    ]);
    expect(
      mocks.exportRequests.every(
        (request) => new URL(request.url).origin === new URL(page.url()).origin,
      ),
    ).toBe(true);
  });

  test('keeps export actions hidden while a report is active', async ({ page }) => {
    await installBacktesterMocks(page);
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();

    await expect(page.getByRole('status').filter({ hasText: 'Running' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Export backtest report' })).toHaveCount(0);
  });

  test('keeps export actions hidden for a terminal report with no processed data', async ({
    page,
  }) => {
    await installBacktesterMocks(page, {
      completeOnCreate: true,
      processedOnCreate: 0,
      resultTotal: 0,
      tradeTotal: 0,
    });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();

    await expect(page.getByRole('status').filter({ hasText: 'Complete' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Export backtest report' })).toHaveCount(0);
  });

  test('shows export actions for a partial report with processed data', async ({ page }) => {
    await installBacktesterMocks(page, { completeOnCreate: true, terminalStatus: 'partial' });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();

    await expect(
      page.getByRole('status').filter({ hasText: 'Complete with failures' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export backtest report as CSV' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export backtest report as PDF' })).toBeVisible();
  });

  test('shows export actions after a report with processed data is cancelled', async ({ page }) => {
    await installBacktesterMocks(page);
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await expect(page.getByRole('group', { name: 'Export backtest report' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Cancel advanced backtest run' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Cancelled' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export backtest report as CSV' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export backtest report as PDF' })).toBeVisible();
  });

  test('shows a structured error when export preflight fails without starting a download', async ({
    page,
  }) => {
    const mocks = await installBacktesterMocks(page, {
      completeOnCreate: true,
      exportPreflightStatus: 503,
    });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();

    const csvButton = page.getByRole('button', { name: 'Export backtest report as CSV' });
    await csvButton.click();
    await expect(page.getByText('Export unavailable', { exact: true }).locator('..')).toContainText(
      'Export service is temporarily unavailable.',
    );
    await expect(csvButton).toBeEnabled();
    expect(mocks.exportRequests).toHaveLength(1);
    expect(mocks.exportRequests[0]).toMatchObject({
      format: 'csv',
      method: 'GET',
      preflight: true,
    });
  });

  test('marks expanded metrics unavailable for a legacy completed run without false zeroes', async ({
    page,
  }) => {
    await installBacktesterMocks(page, { completeOnCreate: true, legacySummary: true });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Overview' }).click();

    await expect(
      page.getByText(
        'Detailed trade statistics are unavailable for this legacy run. Run it again to populate them.',
      ),
    ).toBeVisible();
    await expect(page.getByText('Engine', { exact: true }).locator('..')).toContainText(
      'proscript-v1',
    );
    await expect(
      page.getByText(/Legacy run: each symbol used the full configured capital/),
    ).toBeVisible();

    const unavailableLabels = [
      'Net profit',
      'Winning trades',
      'Losing trades',
      'Average winner',
      'Average loser',
      'Largest winner',
      'Largest loser',
      'Average return / trade',
      'Median return / trade',
      'Expectancy / trade',
      'Average R multiple',
      'Max consecutive wins',
      'Max consecutive losses',
      'Average holding period',
    ];
    for (const label of unavailableLabels) {
      const metric = page.getByText(label, { exact: true }).locator('..');
      await expect(metric, `${label} renders an em dash`).toContainText('—');
      await expect(
        metric.getByLabel('Not available').first(),
        `${label} exposes the missing value to assistive technology`,
      ).toBeVisible();
      await expect(metric, `${label} does not invent a money zero`).not.toContainText('$0.00');
      await expect(metric, `${label} does not invent an R zero`).not.toContainText('0.00R');
    }

    const comparison = page.getByRole('table', { name: 'Long vs short performance' });
    await expect(comparison.getByRole('row', { name: /^Long Not available$/ })).toBeVisible();
    await expect(comparison.getByRole('row', { name: /^Short Not available$/ })).toBeVisible();
  });

  test('explains incomplete current statistics and labels unavailable side P&L accessibly', async ({
    page,
  }) => {
    await installBacktesterMocks(page, {
      completeOnCreate: true,
      incompleteCurrentSummary: true,
    });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Overview' }).click();

    await expect(
      page.getByText(
        'Detailed trade statistics are incomplete because one or more successful symbol results do not include them. Run the backtest again to populate them.',
      ),
    ).toBeVisible();
    await expect(page.getByText(/unavailable for this legacy run/)).toHaveCount(0);

    const comparison = page.getByRole('table', { name: 'Long vs short performance' });
    const shortNetProfit = comparison
      .getByRole('row', { name: /^Short/ })
      .getByRole('cell')
      .nth(1);
    await expect(shortNetProfit).toContainText('—');
    await expect(shortNetProfit.getByLabel('Not available')).toBeVisible();
  });

  test('marks performance unavailable when every symbol fails without calling the run legacy', async ({
    page,
  }) => {
    await installBacktesterMocks(page, {
      allSymbolsFail: true,
      completeOnCreate: true,
      resultTotal: 1,
      terminalStatus: 'failed',
      tradeTotal: 0,
    });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Overview' }).click();

    await expect(page.getByRole('status').filter({ hasText: 'Error' })).toBeVisible();
    await expect(
      page.getByText(
        'Performance metrics are unavailable because no symbol completed successfully. Review Symbols for individual statuses and errors.',
      ),
    ).toBeVisible();

    const netProfit = page.getByText('Net profit', { exact: true }).locator('..');
    const weightedReturn = page.getByText('Capital-weighted return', { exact: true }).locator('..');
    await expect(netProfit).toContainText('—');
    await expect(netProfit.getByLabel('Not available')).toBeVisible();
    await expect(netProfit).not.toContainText('$0.00');
    await expect(weightedReturn).toContainText('—');
    await expect(weightedReturn.getByLabel('Not available')).toBeVisible();
    await expect(weightedReturn).not.toContainText('0.00%');
    const successfulSymbols = page.getByText('Successful symbols', { exact: true }).locator('..');
    await expect(successfulSymbols).toContainText('0');
    await expect(successfulSymbols).toContainText('of 1');
    await expect(page.getByText('Failed symbols', { exact: true }).locator('..')).toContainText(
      '1',
    );
    await expect(page.getByRole('heading', { name: 'Universe outcome & risk' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Trade quality' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Long vs short performance' })).toHaveCount(0);
    await expect(page.getByText(/Detailed trade statistics are unavailable/)).toHaveCount(0);
    await expect(page.getByText(/Legacy run:/)).toHaveCount(0);
  });

  test('reconciles an ambiguous create response without creating a duplicate run', async ({
    page,
  }) => {
    const mocks = await installBacktesterMocks(page, {
      abortCreateResponse: true,
      statusNotFoundCount: 2,
    });
    await page.goto('/backtester?symbol=AAPL');

    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await expect.poll(() => mocks.createBodies.length).toBe(1);
    const requestId = String(mocks.createBodies[0].requestId);

    await expect.poll(() => mocks.getStatusCalls()).toBeGreaterThanOrEqual(3);
    await expect(page.getByRole('status').filter({ hasText: 'Running' })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => window.localStorage.getItem('procharting.backtester.current-run.v1')),
      )
      .toBe(requestId);
    expect(mocks.createBodies).toHaveLength(1);
  });

  test('removes a stale saved run after a definite restore failure', async ({ page }) => {
    await installBacktesterMocks(page);
    await page.addInitScript(() => {
      window.localStorage.setItem('procharting.backtester.current-run.v1', 'missing-run');
    });
    await page.goto('/backtester');

    await expect(page.getByText(/Saved run could not be restored/)).toBeVisible({ timeout: 8_000 });
    await expect
      .poll(() =>
        page.evaluate(() => window.localStorage.getItem('procharting.backtester.current-run.v1')),
      )
      .toBeNull();
  });

  test('uses practical timeframe bar recommendations without overwriting a manual value', async ({
    page,
  }) => {
    await installBacktesterMocks(page);
    await page.goto('/backtester?symbol=AAPL&timeframe=1M');

    const timeframe = page.getByLabel('Timeframe');
    const bars = page.getByLabel('Max bars');
    await expect(timeframe).toHaveValue('1M');
    await expect(bars).toHaveValue('120');
    await timeframe.selectOption('30m');
    await expect(bars).toHaveValue('500');
    await bars.fill('300');
    await timeframe.selectOption('1h');
    await expect(bars).toHaveValue('300');
  });

  test('requires both inclusive UTC dates and allows a Through date of today', async ({ page }) => {
    const mocks = await installBacktesterMocks(page);
    await page.goto('/backtester?symbol=AAPL');

    const from = page.getByLabel('From');
    const through = page.getByLabel('Through');
    const runButton = page.getByRole('button', { name: 'Run backtest on 1 symbol' });
    const dateAlert = page
      .getByRole('group', { name: 'UTC backtest date range' })
      .getByRole('alert');

    await from.fill('2025-01-03');
    await expect(dateAlert).toHaveText('Choose both From and Through dates.');
    await expect(runButton).toBeDisabled();
    expect(mocks.createBodies).toHaveLength(0);

    await from.fill('');
    await through.fill('2025-01-02');
    await expect(dateAlert).toHaveText('Choose both From and Through dates.');
    await expect(runButton).toBeDisabled();

    await from.fill('2025-01-03');
    await expect(dateAlert).toHaveText('From must be on or before Through.');
    await expect(runButton).toBeDisabled();

    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await through.fill(tomorrow);
    await expect(dateAlert).toHaveText('Through cannot be in the future.');
    await expect(runButton).toBeDisabled();

    const today = new Date().toISOString().slice(0, 10);
    const todayStart = Date.parse(`${today}T00:00:00.000Z`);
    await from.fill(today);
    await through.fill(today);
    await expect(dateAlert).toHaveCount(0);
    await expect(runButton).toBeEnabled();
    await runButton.click();

    await expect.poll(() => mocks.createBodies.length).toBe(1);
    expect(mocks.createBodies[0]).toMatchObject({
      startTime: todayStart,
      endTime: todayStart + 86_400_000,
    });
    expect(mocks.createBodies[0]).not.toHaveProperty('asOf');
  });

  test('runs the full universe on intraday and monthly data and pages no more than 100 rows', async ({
    page,
  }) => {
    const mocks = await installBacktesterMocks(page, {
      completeOnCreate: true,
      resultTotal: 205,
    });
    await page.goto('/backtester?symbol=AAPL&timeframe=1h');
    await page.getByRole('radio', { name: 'All 12,690' }).check();
    await page.getByLabel('From').fill('2025-01-01');
    await page.getByLabel('Through').fill('2025-12-31');
    await expect(page.getByText(/minimum total-row floor/)).toBeVisible();
    await expect(
      page.getByText(/does not filter sessions or prove regular-session completeness/),
    ).toBeVisible();
    await page.getByLabel('From').fill('');
    await page.getByLabel('Through').fill('');

    const timeframe = page.getByLabel('Timeframe');
    await expect(timeframe).toBeEnabled();
    await expect(timeframe).toHaveValue('1h');
    await page.getByRole('radio', { name: 'Selected 1' }).check();
    await expect(timeframe).toHaveValue('1h');
    await page.getByRole('radio', { name: 'All 12,690' }).check();
    await expect(timeframe).toHaveValue('1h');
    await expect(timeframe.locator('option')).toHaveText([
      '1 minute',
      '5 minutes',
      '15 minutes',
      '30 minutes',
      '1 hour',
      '4 hours',
      '8 hours',
      '12 hours',
      '1 day',
      '1 week',
      '1 month',
    ]);
    expect(
      await timeframe
        .locator('option')
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
    ).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M']);
    await timeframe.selectOption('1m');
    await page.getByLabel('Max bars').fill('500');
    await page.getByRole('button', { name: 'Run backtest on 12,690 symbols' }).click();

    await expect.poll(() => mocks.createBodies.length).toBe(1);
    expect(mocks.createBodies[0]).toMatchObject({
      scope: 'full',
      universeVersion: UNIVERSE_VERSION,
      timeframe: '1m',
      requestedBars: 500,
    });
    expect(mocks.createBodies[0]).not.toHaveProperty('symbols');
    expect(mocks.createBodies[0]).not.toHaveProperty('startTime');
    expect(mocks.createBodies[0]).not.toHaveProperty('endTime');
    expect(mocks.createBodies[0]).not.toHaveProperty('asOf');

    await expect(page.getByRole('row')).toHaveCount(101);
    expect(mocks.resultRequests.every((request) => request.limit <= 100)).toBe(true);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(page.getByText('Showing 101–200 of 205 rows')).toBeVisible();
    await expect(page.getByRole('row')).toHaveCount(101);

    await timeframe.selectOption('1M');
    await page.getByRole('button', { name: 'Run backtest on 12,690 symbols' }).click();
    await expect.poll(() => mocks.createBodies.length).toBe(2);
    expect(mocks.createBodies.at(-1)).toMatchObject({ scope: 'full', timeframe: '1M' });
    await expect(page.getByRole('link', { name: 'Open T000 chart' })).toHaveAttribute(
      'href',
      /timeframe=1M/,
    );

    const statusCallsBeforeReload = mocks.getStatusCalls();
    await page.reload();
    await expect.poll(() => mocks.getStatusCalls()).toBeGreaterThan(statusCallsBeforeReload);
    await expect(page.getByRole('radio', { name: 'All 12,690' })).toBeChecked();
    await expect(page.getByLabel('Timeframe')).toHaveValue('1M');
    await expect(page.getByLabel('Max bars')).toHaveValue('500');
  });

  test('shows an accessible trade ledger with Strategy Lab columns and normalized trade tones', async ({
    page,
  }) => {
    await installBacktesterMocks(page, { completeOnCreate: true, tradeTotal: 4 });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();

    const tradesTab = page.getByRole('tab', { name: 'Trades', exact: true });
    await expect(tradesTab).toBeVisible();
    await tradesTab.click();
    await expect(tradesTab).toHaveAttribute('aria-selected', 'true');

    const tradesPanel = page.getByRole('tabpanel', { name: 'Trades' });
    await expect(tradesPanel).toBeVisible();
    const table = tradesPanel.getByRole('table', {
      name: 'Completed simulated trades across backtest symbols',
    });
    await expect(table).toBeVisible();
    await expect(table.getByRole('columnheader')).toHaveText([
      'Symbol',
      '#',
      'Side',
      'Entry',
      'Exit',
      'Qty',
      'Entry price',
      'Exit price',
      'Fees',
      'Net P&L',
      'Exit reason',
    ]);

    // Direction and P&L share one tone scale — long/profit read up, short/loss
    // read down — and Net P&L carries the extra `tradePnl` emphasis.
    const profitableLong = table.getByRole('row').filter({ hasText: 'AAPL' });
    await expect(profitableLong).toContainText('Take profit');
    await expect(profitableLong.getByText('LONG', { exact: true })).toHaveClass(/toneUp/);
    await expect(profitableLong.getByText('$420.50', { exact: true })).toHaveClass(/tradePnl/);
    await expect(profitableLong.getByText('$420.50', { exact: true })).toHaveClass(/toneUp/);

    const losingShort = table.getByRole('row').filter({ hasText: 'MSFT' });
    await expect(losingShort).toContainText('Stop loss');
    await expect(losingShort).toContainText('9.25');
    await expect(losingShort.getByText('SHORT', { exact: true })).toHaveClass(/toneDown/);
    await expect(losingShort.getByText('-$180.25', { exact: true })).toHaveClass(/tradePnl/);
    await expect(losingShort.getByText('-$180.25', { exact: true })).toHaveClass(/toneDown/);
  });

  test('pages trades in batches of at most 100 and searches symbols server-side', async ({
    page,
  }) => {
    const mocks = await installBacktesterMocks(page, {
      completeOnCreate: true,
      tradeTotal: 205,
    });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Trades', exact: true }).click();

    const tradesPanel = page.getByRole('tabpanel', { name: 'Trades' });
    const table = tradesPanel.getByRole('table', {
      name: 'Completed simulated trades across backtest symbols',
    });
    await expect(table.getByRole('row')).toHaveCount(101);
    expect(mocks.tradeRequests.length).toBeGreaterThan(0);
    expect(mocks.tradeRequests.every((request) => request.limit <= 100)).toBe(true);

    await tradesPanel.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(tradesPanel.getByText('Showing 101–200 of 205 trades')).toBeVisible();
    await expect(table.getByRole('row')).toHaveCount(101);
    await expect
      .poll(() => mocks.tradeRequests.some((request) => request.offset === 100))
      .toBe(true);

    await tradesPanel.getByRole('searchbox', { name: 'Search trade symbols' }).fill(' msft ');
    await tradesPanel.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(tradesPanel.getByText('Showing 1–1 of 1 trades')).toBeVisible();
    await expect(table.getByRole('row')).toHaveCount(2);
    await expect(table.getByRole('row').filter({ hasText: 'MSFT' })).toBeVisible();
    await expect
      .poll(() => mocks.tradeRequests.at(-1))
      .toEqual({ offset: 0, limit: 100, query: 'msft', sort: null, direction: null });
  });

  test('sorts the whole ledger on the server when a column header is clicked', async ({ page }) => {
    const mocks = await installBacktesterMocks(page, {
      completeOnCreate: true,
      tradeTotal: 205,
    });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Trades', exact: true }).click();

    const tradesPanel = page.getByRole('tabpanel', { name: 'Trades' });
    const table = tradesPanel.getByRole('table', {
      name: 'Completed simulated trades across backtest symbols',
    });
    await expect(table.getByRole('row')).toHaveCount(101);
    // Nothing is sorted until the reader asks: the ledger opens in run order.
    for (const header of await table.getByRole('columnheader').all()) {
      await expect(header).toHaveAttribute('aria-sort', 'none');
    }

    // Move off page 1 first — a re-sort must take the reader back to the top of
    // the new order, since page 3 of "by date" is not page 3 of "by net P&L".
    await tradesPanel.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(tradesPanel.getByText('Showing 101–200 of 205 trades')).toBeVisible();

    const netPnl = table.getByRole('columnheader', { name: 'Net P&L' });
    await netPnl.getByRole('button').click();
    // A money column is asked about from the top, so the first click is descending.
    await expect(netPnl).toHaveAttribute('aria-sort', 'descending');
    await expect(tradesPanel.getByText('Showing 1–100 of 205 trades')).toBeVisible();
    await expect
      .poll(() => mocks.tradeRequests.at(-1))
      .toEqual({ offset: 0, limit: 100, query: '', sort: 'netPnl', direction: 'desc' });

    // The order came from the server, so the visible page is the top of the whole
    // ledger — not the previous page rearranged.
    const firstPnl = await table.getByRole('row').nth(1).getByRole('cell').nth(9).textContent();
    expect(firstPnl).toBe('$624.50');

    // Clicking the same column again flips it; the caret follows.
    await netPnl.getByRole('button').click();
    await expect(netPnl).toHaveAttribute('aria-sort', 'ascending');
    await expect
      .poll(() => mocks.tradeRequests.at(-1))
      .toEqual({ offset: 0, limit: 100, query: '', sort: 'netPnl', direction: 'asc' });
    await expect(table.getByRole('row').nth(1).getByRole('cell').nth(9)).toHaveText('-$382.25');

    // A different column takes its own natural first direction — text reads from A —
    // and only one column may claim the sort at a time.
    const symbol = table.getByRole('columnheader', { name: 'Symbol' });
    await symbol.getByRole('button').click();
    await expect(symbol).toHaveAttribute('aria-sort', 'ascending');
    await expect(netPnl).toHaveAttribute('aria-sort', 'none');
    await expect
      .poll(() => mocks.tradeRequests.at(-1))
      .toEqual({ offset: 0, limit: 100, query: '', sort: 'symbol', direction: 'asc' });

    // Sorting survives a symbol search rather than being silently dropped.
    await tradesPanel.getByRole('searchbox', { name: 'Search trade symbols' }).fill('msft');
    await tradesPanel.getByRole('button', { name: 'Search', exact: true }).click();
    await expect
      .poll(() => mocks.tradeRequests.at(-1))
      .toEqual({ offset: 0, limit: 100, query: 'msft', sort: 'symbol', direction: 'asc' });
  });

  test('every trade column is sortable and the sort resets with a new run', async ({ page }) => {
    const mocks = await installBacktesterMocks(page, { completeOnCreate: true, tradeTotal: 4 });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Trades', exact: true }).click();

    const tradesPanel = page.getByRole('tabpanel', { name: 'Trades' });
    const table = tradesPanel.getByRole('table', {
      name: 'Completed simulated trades across backtest symbols',
    });
    const columns = [
      ['Symbol', 'symbol', 'ascending'],
      ['#', 'tradeOrdinal', 'ascending'],
      ['Side', 'side', 'ascending'],
      ['Entry', 'entryTime', 'descending'],
      ['Exit', 'exitTime', 'descending'],
      ['Qty', 'quantity', 'descending'],
      ['Entry price', 'entryPrice', 'descending'],
      ['Exit price', 'exitPrice', 'descending'],
      ['Fees', 'totalCommission', 'descending'],
      ['Net P&L', 'netPnl', 'descending'],
      ['Exit reason', 'exitReason', 'ascending'],
    ] as const;

    for (const [label, sort, expected] of columns) {
      const header = table.getByRole('columnheader', { name: label, exact: true });
      await header.getByRole('button').click();
      await expect(header).toHaveAttribute('aria-sort', expected);
      await expect.poll(() => mocks.tradeRequests.at(-1)?.sort).toBe(sort);
      await expect
        .poll(() => mocks.tradeRequests.at(-1)?.direction)
        .toBe(expected === 'ascending' ? 'asc' : 'desc');
    }

    // A new run is a new ledger; carrying the old sort into it would order rows
    // by a column the reader chose for different data.
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Trades', exact: true }).click();
    for (const header of await table.getByRole('columnheader').all()) {
      await expect(header).toHaveAttribute('aria-sort', 'none');
    }
    await expect.poll(() => mocks.tradeRequests.at(-1)?.sort).toBe(null);
  });

  test('does not relabel stale trade rows during slow pagination and search', async ({ page }) => {
    const mocks = await installBacktesterMocks(page, {
      completeOnCreate: true,
      tradeTotal: 205,
    });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Trades', exact: true }).click();

    const tradesPanel = page.getByRole('tabpanel', { name: 'Trades' });
    await expect(tradesPanel.getByText('Showing 1–100 of 205 trades')).toBeVisible();
    mocks.setTradeResponseDelayMs(750);
    await tradesPanel.getByRole('button', { name: 'Next', exact: true }).click();

    await expect(tradesPanel.getByText('Loading trades', { exact: true })).toBeVisible();
    await expect(tradesPanel.getByRole('table')).toHaveCount(0);
    await expect(tradesPanel.getByText('Showing 1–100 of 205 trades')).toBeVisible();
    await expect(tradesPanel.getByText('Showing 101–200 of 205 trades')).toBeVisible();

    await tradesPanel.getByRole('searchbox', { name: 'Search trade symbols' }).fill('msft');
    await tradesPanel.getByRole('button', { name: 'Search', exact: true }).click();

    await expect(tradesPanel.getByText('Loading trades', { exact: true })).toBeVisible();
    await expect(tradesPanel.getByRole('table')).toHaveCount(0);
    await expect(tradesPanel.getByText('Showing 101–200 of 205 trades')).toBeVisible();
    await expect(tradesPanel.getByText('Showing 1–1 of 1 trades')).toBeVisible();
  });

  test('refetches visible trades as an active run advances', async ({ page }) => {
    const mocks = await installBacktesterMocks(page, {
      tradeTotal: 4,
      tradesFollowProgress: true,
    });
    await page.goto('/backtester');
    await page.getByRole('radio', { name: 'All 12,690' }).check();
    await page.getByRole('button', { name: 'Run backtest on 12,690 symbols' }).click();
    await page.getByRole('tab', { name: 'Trades', exact: true }).click();

    const tradesPanel = page.getByRole('tabpanel', { name: 'Trades' });
    const table = tradesPanel.getByRole('table', {
      name: 'Completed simulated trades across backtest symbols',
    });
    await expect(table.getByRole('row')).toHaveCount(2);
    const statusCallsBeforeProgress = mocks.getStatusCalls();
    const tradeRequestsBeforeProgress = mocks.tradeRequests.length;

    mocks.setRunProgress({ status: 'running', completed: 2, succeeded: 2 });

    await expect.poll(() => mocks.getStatusCalls()).toBeGreaterThan(statusCallsBeforeProgress);
    await expect
      .poll(() => mocks.tradeRequests.length)
      .toBeGreaterThan(tradeRequestsBeforeProgress);
    await expect(table.getByRole('row')).toHaveCount(3);
    await expect(table.getByRole('row').filter({ hasText: 'MSFT' })).toBeVisible();
  });

  test('clears the trade loading state when leaving the tab during a request', async ({ page }) => {
    const mocks = await installBacktesterMocks(page, {
      completeOnCreate: true,
      tradeResponseDelayMs: 1_000,
    });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();

    const resultsRegion = page.locator('section[aria-busy]');
    await expect(resultsRegion).toHaveAttribute('aria-busy', 'false');
    await page.getByRole('tab', { name: 'Trades', exact: true }).click();
    await expect.poll(() => mocks.tradeRequests.length).toBeGreaterThan(0);
    await expect(resultsRegion).toHaveAttribute('aria-busy', 'true');

    await page.getByRole('tab', { name: 'Overview', exact: true }).click();
    await expect(resultsRegion).toHaveAttribute('aria-busy', 'false');
  });

  test('explains why a completed legacy run has no detailed trade ledger', async ({ page }) => {
    const mocks = await installBacktesterMocks(page, {
      completeOnCreate: true,
      legacySummary: true,
      tradeTotal: 0,
    });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Trades', exact: true }).click();

    const tradesPanel = page.getByRole('tabpanel', { name: 'Trades' });
    await expect(tradesPanel.getByText('Trade details unavailable', { exact: true })).toBeVisible();
    await expect(tradesPanel).toContainText(
      'This run reports closed trades, but its detailed trade ledger was not stored.',
    );
    await expect(tradesPanel.getByRole('table')).toHaveCount(0);
    await expect.poll(() => mocks.tradeRequests.length).toBeGreaterThan(0);
  });

  test('contains the trade ledger at 390px while keeping the table internally scrollable', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installBacktesterMocks(page, { completeOnCreate: true, tradeTotal: 4 });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Trades', exact: true }).click();

    const table = page.getByRole('table', {
      name: 'Completed simulated trades across backtest symbols',
    });
    await expect(table).toBeVisible();
    const tableWrap = table.locator('..');
    const layout = await tableWrap.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        clientWidth: element.clientWidth,
        left: bounds.left,
        overflowX: getComputedStyle(element).overflowX,
        right: bounds.right,
        scrollWidth: element.scrollWidth,
      };
    });
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(390);
    expect(layout.scrollWidth).toBeGreaterThan(layout.clientWidth);
    expect(['auto', 'scroll']).toContain(layout.overflowX);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });

  test('keeps bars correlated with distinct intraday UTC history in the 390px symbols ledger', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installBacktesterMocks(page, {
      completeOnCreate: true,
      resultHistoryEnd: Date.UTC(2026, 7, 7, 20, 45),
      resultHistoryStart: Date.UTC(2026, 7, 7, 14, 30),
      resultTotal: 1,
    });
    await page.goto('/backtester?symbol=AAPL&timeframe=1m');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Symbols', exact: true }).click();

    const table = page.getByRole('table', {
      name: 'Per-symbol advanced backtest comparison',
    });
    await expect(table.getByRole('columnheader', { name: 'Bars used' })).toBeVisible();
    await expect(table.getByRole('columnheader', { name: 'Actual history (UTC)' })).toBeVisible();
    const row = table.getByRole('row', { name: /^T000/ });
    await expect(row.locator('td').nth(1)).toHaveText('1,000');
    await expect(row.locator('td').nth(2)).toHaveText('Aug 07, 2026, 14:30 – Aug 07, 2026, 20:45');

    const tableWrap = table.locator('..');
    const layout = await tableWrap.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        clientWidth: element.clientWidth,
        left: bounds.left,
        overflowX: getComputedStyle(element).overflowX,
        right: bounds.right,
        scrollWidth: element.scrollWidth,
      };
    });
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(390);
    expect(layout.scrollWidth).toBeGreaterThan(layout.clientWidth);
    expect(['auto', 'scroll']).toContain(layout.overflowX);
    expect(
      await tableWrap.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
        return element.scrollLeft;
      }),
    ).toBeGreaterThan(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });

  test('keeps the completed trade-quality overview contained at 390px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installBacktesterMocks(page, {
      averageHoldingMilliseconds: 0,
      completeOnCreate: true,
    });
    await page.goto('/backtester?symbol=AAPL');
    await page.getByRole('button', { name: 'Run backtest on 1 symbol' }).click();
    await page.getByRole('tab', { name: 'Overview' }).click();

    await expect(page.getByRole('heading', { name: 'Long vs short performance' })).toBeVisible();
    await expect(
      page.getByText('Average holding period', { exact: true }).locator('..'),
    ).toContainText('0m');

    const outcomeGrid = page
      .getByRole('heading', { exact: true, name: 'Outcome' })
      .locator('..')
      .locator('dl');
    const tradeGrid = page
      .getByRole('heading', { exact: true, name: 'Trade quality' })
      .locator('..')
      .locator('dl');
    const universeGrid = page
      .getByRole('heading', { exact: true, name: 'Universe outcome & risk' })
      .locator('..')
      .locator('dl');
    const runContextGrid = page
      .getByRole('heading', { exact: true, name: 'Run & data window' })
      .locator('..')
      .locator('dl');
    const comparison = page.getByRole('table', { name: 'Long vs short performance' });

    for (const region of [outcomeGrid, universeGrid, tradeGrid, comparison, runContextGrid]) {
      const layout = await region.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          clientWidth: element.clientWidth,
          left: bounds.left,
          right: bounds.right,
          scrollWidth: element.scrollWidth,
        };
      });
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
      expect(layout.left).toBeGreaterThanOrEqual(0);
      expect(layout.right).toBeLessThanOrEqual(390);
    }

    expect(
      await outcomeGrid.evaluate(
        (element) => getComputedStyle(element).gridTemplateColumns.split(/\s+/).length,
      ),
    ).toBe(2);

    const requiredLabels = [
      'Net profit',
      'Capital-weighted return',
      'Successful symbols',
      'Failed symbols',
      'Profitable symbols',
      'Median symbol return',
      'Worst single-symbol drawdown',
      'Total trades',
      'Winning trades',
      'Losing trades',
      'Win rate',
      'Average winner',
      'Average loser',
      'Largest winner',
      'Largest loser',
      'Average return / trade',
      'Median return / trade',
      'P&L profit factor',
      'Expectancy / trade',
      'Average R multiple',
      'Max consecutive wins',
      'Max consecutive losses',
      'Average holding period',
    ];
    const labelLayouts = await page.locator('dt').evaluateAll((elements, labels) => {
      const expected = new Set(labels);
      return elements
        .filter((element) => expected.has(element.textContent?.trim() ?? ''))
        .map((element) => ({
          clientHeight: element.clientHeight,
          clientWidth: element.clientWidth,
          label: element.textContent?.trim() ?? '',
          scrollHeight: element.scrollHeight,
          scrollWidth: element.scrollWidth,
        }));
    }, requiredLabels);
    expect(labelLayouts.map(({ label }) => label).sort()).toEqual([...requiredLabels].sort());
    for (const label of labelLayouts) {
      expect(label.scrollWidth, `${label.label} is not clipped horizontally`).toBeLessThanOrEqual(
        label.clientWidth,
      );
      expect(label.scrollHeight, `${label.label} is not clipped vertically`).toBeLessThanOrEqual(
        label.clientHeight,
      );
    }

    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });

  test('shows live run statistics through polling and keeps them after a partial result at 390px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const mocks = await installBacktesterMocks(page);
    await page.goto('/backtester');
    await page.getByRole('radio', { name: 'All 12,690' }).check();
    await page.getByRole('button', { name: 'Run backtest on 12,690 symbols' }).click();

    const statistics = page.locator('dl[aria-label="Backtest run statistics"]');
    await expect(statistics).toBeVisible();
    await expect(statistics.locator('dt')).toHaveText([
      'Processed',
      'Progress',
      'Successful',
      'Failed',
    ]);
    await expect(statistics.locator('dd')).toHaveCount(4);

    const metric = (label: string) => statistics.getByText(label, { exact: true }).locator('..');
    const metricValue = (label: string) => metric(label).locator('dd > span').first();
    await expect(metricValue('Processed')).toHaveText('1');
    await expect(metric('Processed')).toContainText('of 12,690');
    await expect(metricValue('Progress')).toHaveText('0.0%');
    await expect(metricValue('Successful')).toHaveText('1');
    await expect(metricValue('Failed')).toHaveText('0');

    mocks.setRunProgress({ status: 'running', completed: 6_345, succeeded: 6_300 });

    await expect(metricValue('Processed')).toHaveText('6,345', { timeout: 6_000 });
    await expect(metric('Processed')).toContainText('of 12,690');
    await expect(metricValue('Progress')).toHaveText('50.0%');
    await expect(metricValue('Successful')).toHaveText('6,300');
    await expect(metricValue('Failed')).toHaveText('45');
    await expect(metric('Failed').locator('dd')).toHaveAttribute('data-tone', 'negative');

    const progressbar = page.getByRole('progressbar', { name: 'Backtest progress' });
    await expect(progressbar).toHaveAttribute('aria-valuemin', '0');
    await expect(progressbar).toHaveAttribute('aria-valuemax', '12690');
    await expect(progressbar).toHaveAttribute('aria-valuenow', '6345');
    await expect(progressbar).toHaveAttribute(
      'aria-valuetext',
      '6,345 of 12,690 symbols processed',
    );

    const layout = await statistics.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        clientWidth: element.clientWidth,
        left: bounds.left,
        right: bounds.right,
        scrollWidth: element.scrollWidth,
      };
    });
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(390);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);

    mocks.setRunProgress({ status: 'partial', completed: 12_690, succeeded: 12_600 });

    await expect(
      page.getByRole('status').filter({ hasText: 'Complete with failures' }),
    ).toBeVisible({
      timeout: 6_000,
    });
    await expect(statistics).toBeVisible();
    await expect(metricValue('Processed')).toHaveText('12,690');
    await expect(metricValue('Progress')).toHaveText('100.0%');
    await expect(metricValue('Successful')).toHaveText('12,600');
    await expect(metricValue('Failed')).toHaveText('90');
    await expect(progressbar).toHaveAttribute('aria-valuenow', '12690');
    await expect(progressbar).toHaveAttribute(
      'aria-valuetext',
      '12,690 of 12,690 symbols processed',
    );
  });

  test('cancels explicitly and keeps the mobile workspace contained', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const mocks = await installBacktesterMocks(page, { resultTotal: 5 });
    await page.goto('/backtester');

    const chooseSymbols = page.getByRole('button', { name: 'Choose symbols' });
    await chooseSymbols.click();
    const dialog = page.getByRole('dialog', { name: 'Choose US-listed symbols' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('searchbox', { name: 'Search universe' }).press('Escape');
    await expect(dialog).toBeHidden();
    await expect(chooseSymbols).toBeFocused();

    await page.getByRole('radio', { name: 'All 12,690' }).check();
    const mobileTimeframe = page.getByLabel('Timeframe');
    await expect(mobileTimeframe).toBeEnabled();
    await mobileTimeframe.selectOption('30m');

    const mobileDateRange = page.getByRole('group', { name: 'UTC backtest date range' });
    const mobileFrom = page.getByLabel('From');
    const mobileThrough = page.getByLabel('Through');
    await mobileFrom.fill('2025-01-01');
    await mobileThrough.fill('2025-12-31');
    await expect(mobileDateRange.getByText('From', { exact: true })).toBeVisible();
    await expect(mobileDateRange.getByText('Through', { exact: true })).toBeVisible();

    const mobileRegions = await page.evaluate(() => {
      // The page's one command bar is `header`, inside the workbench section —
      // there is no header directly under `main`.
      const selectors = {
        content: 'main.chart-terminal > section > div:nth-of-type(2)',
        executionRail: 'main.chart-terminal > section > div:nth-of-type(1)',
        header: 'main.chart-terminal > section > header',
        page: 'main.chart-terminal',
        workbench: 'main.chart-terminal > section',
        workspace: '[data-mobile-view]',
      };

      return Object.entries(selectors).map(([name, selector]) => {
        const bounds = document.querySelector(selector)?.getBoundingClientRect();
        return { name, left: bounds?.left ?? -1, right: bounds?.right ?? -1 };
      });
    });
    for (const region of mobileRegions) {
      expect(
        region.left,
        `${region.name} starts inside the mobile viewport`,
      ).toBeGreaterThanOrEqual(0);
      expect(region.right, `${region.name} ends inside the mobile viewport`).toBeLessThanOrEqual(
        390,
      );
    }
    for (const region of [mobileDateRange, mobileFrom, mobileThrough]) {
      const layout = await region.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          clientWidth: element.clientWidth,
          left: bounds.left,
          right: bounds.right,
          scrollWidth: element.scrollWidth,
        };
      });
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
      expect(layout.left).toBeGreaterThanOrEqual(0);
      expect(layout.right).toBeLessThanOrEqual(390);
    }
    // The coverage note is a deliberate one-line ellipsised strip, so "healthy"
    // means it shows its whole line — not that it grows past some fixed height.
    // Measuring against the line box keeps this honest when the type scale moves.
    const coverageLayout = await mobileTimeframe.evaluate((select) => {
      const noteId = select.getAttribute('aria-describedby');
      const noteContainer = noteId ? document.getElementById(noteId)?.parentElement : null;
      if (!noteContainer) return null;

      const { fontSize, lineHeight } = getComputedStyle(noteContainer);
      const parsedLineHeight = Number.parseFloat(lineHeight);

      return {
        clientHeight: noteContainer.clientHeight,
        clientWidth: noteContainer.clientWidth,
        lineBox: Number.isFinite(parsedLineHeight) ? parsedLineHeight : Number.parseFloat(fontSize),
        scrollHeight: noteContainer.scrollHeight,
        scrollWidth: noteContainer.scrollWidth,
      };
    });
    expect(coverageLayout, 'timeframe coverage note should render').not.toBeNull();
    expect(coverageLayout!.scrollWidth).toBeLessThanOrEqual(coverageLayout!.clientWidth);
    expect(coverageLayout!.scrollHeight).toBeLessThanOrEqual(coverageLayout!.clientHeight);
    expect(coverageLayout!.lineBox).toBeGreaterThan(0);
    expect(coverageLayout!.clientHeight).toBeGreaterThanOrEqual(coverageLayout!.lineBox);
    await expect(page.getByRole('button', { name: 'Restore example' })).toBeInViewport();
    await expect(
      page.getByRole('button', { name: 'Run backtest on 12,690 symbols' }),
    ).toBeInViewport();

    await page.getByRole('button', { name: 'Run backtest on 12,690 symbols' }).click();
    await expect(page.getByRole('group', { name: 'Export backtest report' })).toHaveCount(0);
    await expect.poll(() => mocks.createBodies.at(-1)?.timeframe).toBe('30m');
    await page.getByRole('button', { name: 'Cancel advanced backtest run' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Cancelled' })).toBeVisible();
    await expect(page.getByText('Not run').first()).toBeVisible();
    const mobileExportActions = page.getByRole('group', { name: 'Export backtest report' });
    await expect(
      mobileExportActions.getByRole('button', { name: 'Export backtest report as CSV' }),
    ).toBeVisible();
    await expect(
      mobileExportActions.getByRole('button', { name: 'Export backtest report as PDF' }),
    ).toBeVisible();
    const exportLayout = await mobileExportActions.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        clientWidth: element.clientWidth,
        left: bounds.left,
        right: bounds.right,
        scrollWidth: element.scrollWidth,
      };
    });
    expect(exportLayout.scrollWidth).toBeLessThanOrEqual(exportLayout.clientWidth);
    expect(exportLayout.left).toBeGreaterThanOrEqual(0);
    expect(exportLayout.right).toBeLessThanOrEqual(390);
    expect(mocks.getCancelCalls()).toBe(1);

    await expect(page.getByRole('tab', { name: 'Results', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      )
      .toBe(true);
  });
});

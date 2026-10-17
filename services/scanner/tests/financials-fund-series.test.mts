import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
  type TradingViewFundSeriesDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeTradingViewFundSeries } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund-series.ts';
import {
  judgeFundSeriesSession,
  refreshFundSeriesDocuments,
  storeFundSeriesAnswer,
} from '../src/financials-fund-sources.ts';
import {
  QuoteUnavailableError,
  type FundSeriesSymbolAnswer,
  type SourceDocumentFacts,
  type SourceStepContext,
  type SourceWork,
  type StoredSourceDocuments,
} from '../src/financials-sources.ts';
import { TradingViewFundSeriesClient } from '../src/tradingview-fund-series.ts';
import { createSocketSpacing, type QuoteSocketEvent, type QuoteSocketFactory } from '../src/tradingview-quote.ts';
import { decodeQuoteFrames, encodeQuoteFrame } from '../src/tradingview-quote-frames.ts';

/**
 * The fund series client (TradingView's chart websocket) replayed from one recorded live session
 * (tradingview-fund-series-frames.json: SPY, VXX and an unknown ticker, 300 bars a series), and the
 * series step against a database double.
 */

const NOON_MS = Date.UTC(2026, 9, 9, 12);

const capture = JSON.parse(
  readFileSync(new URL('./fixtures/financials/tradingview-fund-series-frames.json', import.meta.url), 'utf8'),
) as { timeline: { dir: 'in' | 'out'; text: string }[] };

interface ChartMessage {
  m?: string;
  p?: unknown[];
}

const decode = (text: string): ChartMessage[] =>
  decodeQuoteFrames(text, 10_000_000)
    .frames.filter((payload) => !payload.startsWith('~h~'))
    .map((payload) => JSON.parse(payload) as ChartMessage);

/** The recorded session: the greeting, and each series' messages by the symbol it resolved. */
const recordedSymbols = new Map<string, string>();
const recordedByChartSession = new Map<string, string[]>();
let recordedGreeting = '';
for (const entry of capture.timeline) {
  for (const message of decode(entry.text)) {
    if (entry.dir === 'out') {
      if (message.m === 'resolve_symbol') {
        const symbol = JSON.parse(String(message.p![2]).slice(1)) as { symbol: string };
        recordedSymbols.set(symbol.symbol, String(message.p![0]));
      }
      continue;
    }
    if (message.m === undefined) {
      recordedGreeting ||= JSON.stringify(message);
      continue;
    }
    const chartSession = String(message.p?.[0]);
    recordedByChartSession.set(chartSession, [
      ...(recordedByChartSession.get(chartSession) ?? []),
      JSON.stringify(message),
    ]);
  }
}

interface ReplayOptions {
  /** Funds whose series never answer. */
  silent?: ReadonlySet<string>;
  /** The socket closes before it opens. */
  refuse?: boolean;
  /** Every message is padded past the size cap. */
  oversized?: boolean;
}

/** Replays the recording: each series' recorded messages answer the session that asks for it. */
const createReplaySockets = (options: ReplayOptions = {}) => {
  const created: Array<{ sent: ChartMessage[] }> = [];
  const factory: QuoteSocketFactory = () => {
    const listeners = new Map<string, Array<(event: QuoteSocketEvent) => void>>();
    const emit = (type: string, event: QuoteSocketEvent = {}): void => {
      for (const listener of listeners.get(type) ?? []) listener(event);
    };
    const record = { sent: [] as ChartMessage[] };
    created.push(record);
    const symbolsBySession = new Map<string, string>();
    setImmediate(() => {
      if (options.refuse) {
        emit('close', { code: 1006 });
        return;
      }
      emit('open');
      emit('message', { data: encodeQuoteFrame(recordedGreeting) });
    });
    return {
      addEventListener: (type, listener) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
      close: () => {},
      send: (data) => {
        for (const message of decode(data)) {
          record.sent.push(message);
          const chartSession = String(message.p?.[0]);
          if (message.m === 'resolve_symbol') {
            const { symbol } = JSON.parse(String(message.p![2]).slice(1)) as { symbol: string };
            symbolsBySession.set(chartSession, symbol);
          }
          if (message.m !== 'create_series') continue;
          const symbol = symbolsBySession.get(chartSession) ?? '';
          if ([...(options.silent ?? [])].some((ticker) => symbol.includes(ticker))) continue;
          const recorded = recordedSymbols.get(symbol);
          const frames = (recorded ? recordedByChartSession.get(recorded) : undefined) ?? [];
          const text = frames
            .map((frame) => encodeQuoteFrame(frame.replaceAll(recorded!, chartSession)))
            .join('');
          const padded = options.oversized ? text + encodeQuoteFrame('x'.repeat(7_000_000)) : text;
          setImmediate(() => emit('message', { data: padded }));
        }
      },
    };
  };
  return { factory, created };
};

const createClient = (factory: QuoteSocketFactory, extra: Record<string, unknown> = {}) =>
  new TradingViewFundSeriesClient({
    enabled: true,
    socketFactory: factory,
    spacing: createSocketSpacing(),
    now: () => NOON_MS,
    sleep: async () => {},
    warn: () => {},
    error: () => {},
    answerTimeoutMs: 200,
    ...extra,
  });

const fetchAll = (client: TradingViewFundSeriesClient, tickers: string[]) =>
  client.fetchSeries(tickers, new AbortController().signal, async () => {});

test('the recorded session: two chart sessions a fund, every bar, and an unknown ticker missing', async () => {
  const { factory, created } = createReplaySockets();
  const client = createClient(factory);
  const answers = await fetchAll(client, ['AMEX:SPY', 'CBOE:VXX', 'NASDAQ:ZZZZQX']);
  assert.equal(created.length, 1, 'one socket for the batch');
  const spy = answers.get('AMEX:SPY');
  assert.ok(spy?.kind === 'ok');
  assert.ok(spy.aum.kind === 'ok' && spy.flows.kind === 'ok');
  assert.equal(spy.aum.bars.length, 300);
  assert.equal(spy.aum.currency, 'USD');
  assert.deepEqual(answers.get('NASDAQ:ZZZZQX'), {
    kind: 'ok',
    aum: { kind: 'missing' },
    flows: { kind: 'missing' },
  });
  // Each fund resolves its two FUND: symbols, one chart session each, and the sessions go once settled.
  const resolved = created[0].sent
    .filter((message) => message.m === 'resolve_symbol')
    .map((message) => (JSON.parse(String(message.p![2]).slice(1)) as { symbol: string }).symbol);
  assert.deepEqual(resolved, [
    'FUND:AMEX;SPY;AUM_D',
    'FUND:AMEX;SPY;FUND_FLOWS_D',
    'FUND:CBOE;VXX;AUM_D',
    'FUND:CBOE;VXX;FUND_FLOWS_D',
    'FUND:NASDAQ;ZZZZQX;AUM_D',
    'FUND:NASDAQ;ZZZZQX;FUND_FLOWS_D',
  ]);
  assert.equal(created[0].sent.filter((message) => message.m === 'chart_delete_session').length, 6);
  assert.deepEqual(
    created[0].sent.filter((message) => message.m === 'create_series').map((message) => message.p![5]),
    [10_000, 300, 10_000, 300, 10_000, 300],
  );
  assert.equal(client.sessionsSent, 1);
  assert.equal(client.symbolsSent, 3);
  assert.equal(client.snapshot(NOON_MS).state, 'enabled');
  assert.equal(client.snapshot(NOON_MS).source, 'tradingview-fund-series');
  assert.notEqual(client.snapshot(NOON_MS).lastSuccessAt, null);

  // The answers normalize into series documents.
  const document = normalizeTradingViewFundSeries('AMEX:SPY', spy);
  assert.ok(document);
  assert.equal(document.contentRevision, TRADINGVIEW_FUND_SERIES_CONTENT_REVISION);
  assert.equal(document.aum.days.length, 300);
  assert.ok(document.aum.values.every((value) => value > 100_000_000_000), 'SPY holds hundreds of billions');
  assert.equal(document.flows.status, 'ok');
});

test('a fund that never answers is silent once the socket served another; alone it fails the session', async () => {
  const silentVxx = createReplaySockets({ silent: new Set(['VXX']) });
  const answers = await fetchAll(createClient(silentVxx.factory), ['AMEX:SPY', 'CBOE:VXX']);
  assert.equal(answers.get('AMEX:SPY')?.kind, 'ok');
  assert.deepEqual(answers.get('CBOE:VXX'), { kind: 'silent' });

  const silentAll = createReplaySockets({ silent: new Set(['SPY']) });
  const client = createClient(silentAll.factory);
  await assert.rejects(fetchAll(client, ['AMEX:SPY']), (error: unknown) => {
    assert.ok(error instanceof QuoteUnavailableError);
    assert.equal(error.reason, 'timeout');
    assert.deepEqual(error.chargedTickers, ['AMEX:SPY']);
    return true;
  });
  assert.equal(client.isAvailable(NOON_MS), false, 'paused');
  assert.equal(client.snapshot(NOON_MS).reason, 'timeout');
});

test('a refused socket and an oversized answer pause the series client', async () => {
  const refused = createClient(createReplaySockets({ refuse: true }).factory);
  await assert.rejects(fetchAll(refused, ['AMEX:SPY']), (error: unknown) => {
    assert.ok(error instanceof QuoteUnavailableError);
    assert.equal(error.reason, 'refused');
    return true;
  });
  assert.equal(refused.snapshot(NOON_MS).state, 'paused');

  const oversized = createClient(createReplaySockets({ oversized: true }).factory);
  await assert.rejects(fetchAll(oversized, ['AMEX:SPY']), (error: unknown) => {
    assert.ok(error instanceof QuoteUnavailableError);
    assert.equal(error.reason, 'protocol');
    return true;
  });
});

test('the series client shares the socket spacing and keeps its own budget', async () => {
  const spacing = createSocketSpacing();
  spacing.lastOpenAt = NOON_MS - 10_000;
  const waits: number[] = [];
  const client = createClient(createReplaySockets().factory, {
    spacing,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  });
  await fetchAll(client, ['AMEX:SPY']);
  assert.deepEqual(waits, [20_000], 'the rest of the 30 s since another client opened');
  // A restored hour refills from the fund series counts only.
  const restored = createClient(createReplaySockets().factory);
  restored.restore(
    null,
    [
      {
        startedAtMs: NOON_MS - 60_000,
        quoteSessions: 59,
        quoteSymbols: 590,
        yahooRequests: 0,
        fundSeriesSessions: 60,
        fundSeriesSymbols: 60,
      },
    ],
    NOON_MS,
  );
  assert.equal(restored.isAvailable(NOON_MS), false, 'its own 60 sessions spent the hour');
});

// ---------------------------------------------------------------------------------------------
// The step
// ---------------------------------------------------------------------------------------------

const work = (symbol: string): SourceWork => ({
  symbol,
  ticker: `AMEX:${symbol}`,
  listing: { viewKind: 'fund', instrumentType: 'fund' },
});

const readyFacts: SourceDocumentFacts = {
  status: 'ready',
  stale: true,
  checkedAt: new Date(NOON_MS - 25 * 3_600_000),
  contentRevision: TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
  quoteDividendsGroup: null,
  quoteNewestExDate: null,
  scanPaysDividends: false,
  scanHasQuarterlyEstimates: false,
  scanRecentExDateMs: null,
  scanLatestReleaseAtMs: null,
};

const nothingStored = (overrides: Partial<StoredSourceDocuments> = {}): StoredSourceDocuments => ({
  nowMs: NOON_MS,
  scan: null,
  quote: null,
  yahoo: null,
  quoteBackingOff: false,
  yahooBackingOff: false,
  fund: null,
  fundSeries: null,
  fundBackingOff: false,
  fundSeriesBackingOff: false,
  ...overrides,
});

const createDb = () => {
  const statements: Array<{ text: string; params: unknown[] }> = [];
  const query = async (text: string, params: unknown[] = []) => {
    statements.push({ text, params });
    return { rows: [], rowCount: 0 };
  };
  const writes = () =>
    statements
      .filter((statement) => statement.text.includes('insert into public.financials_documents'))
      .map((statement) => ({
        symbol: statement.params[1],
        source: statement.params[2],
        status: statement.params[4],
        document:
          statement.params[6] === null
            ? null
            : (JSON.parse(String(statement.params[6])) as TradingViewFundSeriesDocument),
      }));
  const failures = () =>
    statements
      .filter((statement) => statement.text.includes('insert into public.financials_source_failures'))
      .flatMap((statement) =>
        (statement.params[1] as string[]).map((symbol, index) => [
          statement.params[0],
          symbol,
          (statement.params[2] as string[])[index],
        ]),
      );
  return { db: { query } as never, statements, writes, failures };
};

const bars = (count: number, value: number) =>
  Array.from({ length: count }, (_, index) => ({
    i: index,
    v: [Date.UTC(2026, 8, 1 + index, 14, 30) / 1000, value, value, value, value],
  }));
const OK_ANSWER: FundSeriesSymbolAnswer = {
  kind: 'ok',
  aum: { kind: 'ok', currency: 'USD', bars: bars(5, 800e9) },
  flows: { kind: 'ok', currency: 'USD', bars: bars(5, 1e9) },
};
const MISSING_ANSWER: FundSeriesSymbolAnswer = {
  kind: 'ok',
  aum: { kind: 'missing' },
  flows: { kind: 'missing' },
};
/** Both series resolved without a readable day: bars moved off `sds_1.s`, or reshaped. */
const NO_DAY_ANSWER: FundSeriesSymbolAnswer = {
  kind: 'ok',
  aum: { kind: 'ok', currency: 'USD', bars: [] },
  flows: { kind: 'ok', currency: 'USD', bars: [{ i: 0, v: ['reshaped'] }] },
};

test('the series canary: every answered fund with no readable day, at two funds or more', () => {
  assert.equal(judgeFundSeriesSession([MISSING_ANSWER, MISSING_ANSWER]), 'fund series absent');
  assert.equal(judgeFundSeriesSession([NO_DAY_ANSWER, NO_DAY_ANSWER]), 'fund series absent');
  assert.equal(judgeFundSeriesSession([NO_DAY_ANSWER, MISSING_ANSWER]), 'fund series absent');
  assert.equal(judgeFundSeriesSession([MISSING_ANSWER]), null);
  assert.equal(judgeFundSeriesSession([MISSING_ANSWER, OK_ANSWER]), null);
  assert.equal(judgeFundSeriesSession([NO_DAY_ANSWER, OK_ANSWER]), null);
  assert.equal(judgeFundSeriesSession([MISSING_ANSWER, { kind: 'silent' }]), null);
});

test('each series answer is stored, settled empty or charged; a ready document keeps its series', async () => {
  const run = async (answer: FundSeriesSymbolAnswer, stored: StoredSourceDocuments) => {
    const fake = createDb();
    const failure = await storeFundSeriesAnswer(fake.db, work('SPY'), answer, stored);
    return { failure, writes: fake.writes().map(({ source, status }) => [source, status]) };
  };
  const storedReady = nothingStored({ fundSeries: readyFacts, fundSeriesBlocks: { aum: 'ok', flows: 'ok' } });
  const storedFlowsOnly = nothingStored({ fundSeries: readyFacts, fundSeriesBlocks: { aum: 'absent', flows: 'ok' } });
  const withoutAum: FundSeriesSymbolAnswer = { ...OK_ANSWER, aum: { kind: 'missing' } } as FundSeriesSymbolAnswer;
  const withoutFlows: FundSeriesSymbolAnswer = { ...OK_ANSWER, flows: { kind: 'missing' } } as FundSeriesSymbolAnswer;
  const flowsWithoutDays: FundSeriesSymbolAnswer = {
    ...OK_ANSWER,
    flows: { kind: 'ok', currency: 'USD', bars: [] },
  } as FundSeriesSymbolAnswer;
  const cases: Array<[string, Awaited<ReturnType<typeof run>>, string | null, string[][]]> = [
    ['ready', await run(OK_ANSWER, nothingStored()), null, [['tradingview-fund-series', 'ready']]],
    ['silent', await run({ kind: 'silent' }, nothingStored()), 'series: no answer within 20 s', []],
    ['no series, nothing stored', await run(MISSING_ANSWER, nothingStored()), null, [['tradingview-fund-series', 'empty']]],
    ['no series, ready stored', await run(MISSING_ANSWER, storedReady), 'series: answer has no data', []],
    ['no day, nothing stored', await run(NO_DAY_ANSWER, nothingStored()), null, [['tradingview-fund-series', 'empty']]],
    ['no day, ready stored', await run(NO_DAY_ANSWER, storedReady), 'series: answer has no data', []],
    ['AUM lost', await run(withoutAum, storedReady), 'series: AUM series missing', []],
    ['AUM lost, nothing stored', await run(withoutAum, nothingStored()), null, [['tradingview-fund-series', 'ready']]],
    ['flows lost', await run(withoutFlows, storedReady), 'series: flows series missing', []],
    ['flows without a day', await run(flowsWithoutDays, storedReady), null, [['tradingview-fund-series', 'ready']]],
    ['a flows-only fund refreshes', await run(withoutAum, storedFlowsOnly), null, [['tradingview-fund-series', 'ready']]],
  ];
  for (const [label, outcome, failure, writes] of cases) {
    assert.equal(outcome.failure, failure, label);
    assert.deepEqual(outcome.writes, writes, label);
  }
});

test('the series step: one socket for the due funds, failures charged to the series source', async () => {
  const fake = createDb();
  const { factory, created } = createReplaySockets({ silent: new Set(['VXX']) });
  const client = createClient(factory);
  const errors: unknown[] = [];
  const context: SourceStepContext = {
    db: fake.db,
    signal: new AbortController().signal,
    now: () => NOON_MS,
    beat: async () => {},
    sources: {
      quote: null,
      yahoo: null,
      fundSeries: client,
      normalizeQuote: () => assert.fail('no quote here'),
      normalizeYahoo: () => null,
      onStatementError: (error) => errors.push(error),
    },
    documentStaleMs: 24 * 3_600_000,
  };
  const vxx: SourceWork = { ...work('VXX'), ticker: 'CBOE:VXX' };
  const summary = await refreshFundSeriesDocuments(
    context,
    [work('SPY'), vxx, work('QQQ')],
    new Map([
      ['SPY', nothingStored()],
      ['VXX', nothingStored()],
      // Fresh: not due.
      ['QQQ', nothingStored({ fundSeries: { ...readyFacts, stale: false } })],
    ]),
    { scanPaused: false },
  );
  assert.equal(created.length, 1);
  assert.deepEqual(summary, {
    sessions: 1,
    symbols: 2,
    failed: 1,
    firstError: 'series: no answer within 20 s',
  });
  assert.deepEqual(
    fake.writes().map(({ symbol, status }) => [symbol, status]),
    [['SPY', 'ready']],
  );
  assert.equal(fake.writes()[0].document?.aum.days.length, 300);
  assert.deepEqual(fake.failures(), [['tradingview-fund-series', 'VXX', 'series: no answer within 20 s']]);
  assert.deepEqual(errors, []);

  // Paused scan, or no client: nothing is asked.
  const paused = createReplaySockets();
  await refreshFundSeriesDocuments(
    { ...context, sources: { ...context.sources, fundSeries: createClient(paused.factory) } },
    [work('SPY')],
    new Map([['SPY', nothingStored()]]),
    { scanPaused: true },
  );
  assert.equal(paused.created.length, 0);
});

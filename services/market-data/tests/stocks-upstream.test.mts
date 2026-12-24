import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  ALPACA_SIP_DELAY_MS,
  aggregateCandles,
  canonicalizePeriodCandles,
  clampYahooStart,
  fetchStockCandles,
  fetchStockCandlesForPersistence,
  fetchStockCandlesWithProvider,
  foldSessionCandles,
  getStockProviderMode,
  isAlpacaCandleSettled,
  mergeStockCandleSources,
  normalizeAlpacaCandle,
  omitYahooIntradayLiveQuote,
  omitYahooTerminalLiveQuote,
  realignYahooDailyLiveQuote,
  resolveExchangeTimeZone,
  parseAlpacaPage,
  parseYahooCandles,
  supportsAlpacaIntradayHistory,
  YAHOO_SYMBOL_PATTERN,
  YAHOO_MAX_LOOKBACK_MS,
  YAHOO_MAX_REQUEST_SPAN_MS,
  yahooDotSuffixAlternative,
} from '../src/upstream/stocks.ts';
import { withoutDailyHistory } from './daily-history-stub.mts';

const DAY = 24 * 60 * 60 * 1000;

test('the two-argument provider mode remains Alpaca-access based for backfill callers', () => {
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';

  try {
    assert.equal(getStockProviderMode('UI', '1d'), 'alpaca');
    assert.equal(getStockProviderMode('UI', '1m'), 'alpaca');
    assert.equal(getStockProviderMode('^GSPC', '1d'), 'yahoo');
  } finally {
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

const yahooPayload = (timestamps: number[], closes: number[]) => ({
  chart: {
    result: [
      {
        timestamp: timestamps,
        indicators: {
          quote: [
            {
              open: closes,
              high: closes.map((close) => close + 1),
              low: closes.map((close) => close - 1),
              close: closes,
              volume: closes.map(() => 1000),
            },
          ],
        },
      },
    ],
    error: null,
  },
});

test('parseYahooCandles converts seconds to sorted millisecond candles', () => {
  const candles = parseYahooCandles(
    yahooPayload([1_700_000_200, 1_700_000_000, 1_700_000_100], [3, 1, 2]),
    'AAPL',
  );
  assert.equal(candles.length, 3);
  assert.deepEqual(
    candles.map((candle) => candle.time),
    [1_700_000_000_000, 1_700_000_100_000, 1_700_000_200_000],
  );
  assert.deepEqual(
    candles.map((candle) => candle.close),
    [1, 2, 3],
  );
  assert.equal(candles[0]!.high, 2);
  assert.equal(candles[0]!.low, 0);
  assert.equal(candles[0]!.volume, 1000);
});

test('SKHY 30m omits Yahoo terminal live-quote time before persistence', () => {
  const payload = {
    chart: {
      result: [
        {
          meta: { regularMarketTime: 1_787_851_395 },
          timestamp: [1_787_847_200, 1_787_850_000, 1_787_851_395],
          indicators: {
            quote: [
              {
                open: [161.49, 161.1399, 160.94],
                high: [161.88, 161.22, 160.94],
                low: [160.63, 160.7599, 160.94],
                close: [160.82, 160.8801, 160.94],
                volume: [506_462, 264_631, 0],
              },
            ],
          },
        },
      ],
      error: null,
    },
  };

  const candles = parseYahooCandles(payload, 'SKHY', '30m');

  assert.deepEqual(
    candles.map((candle) => candle.time),
    [1_787_847_200_000, 1_787_850_000_000],
  );
  assert.equal(candles.at(-1)!.close, 160.8801);
});

test('Yahoo session-close observations tolerate later quote clocks using historical session metadata', () => {
  const regularSession = { start: 1_790_256_600, end: 1_790_280_000 };
  const currentSession = { start: 1_790_343_000, end: 1_790_366_400 };
  for (const interval of ['5m', '1h'] as const) {
    const lastBarTime = interval === '5m' ? 1_790_279_700 : 1_790_278_200;
    const payload = {
      chart: {
        result: [
          {
            meta: {
              regularMarketTime: regularSession.end + 1,
              currentTradingPeriod: { regular: currentSession },
              tradingPeriods: [[regularSession]],
            },
            timestamp: [lastBarTime, regularSession.end],
            indicators: {
              quote: [
                {
                  open: [336.7300109863281, 335.9200134277344],
                  high: [336.7309875488281, 335.9200134277344],
                  low: [335.8599853515625, 335.9200134277344],
                  close: [335.8699951171875, 335.9200134277344],
                  volume: [1_439_321, 0],
                },
              ],
            },
          },
        ],
      },
    };

    const candles = parseYahooCandles(payload, 'AAPL', interval);
    assert.equal(candles.length, 1, interval);
    assert.equal(candles[0]!.time, lastBarTime * 1000, interval);
    assert.equal(candles[0]!.close, 335.8699951171875, interval);

    payload.chart.result[0]!.meta.currentTradingPeriod.regular = regularSession;
    payload.chart.result[0]!.meta.tradingPeriods = [];
    assert.deepEqual(parseYahooCandles(payload, 'AAPL', interval), candles);
  }
});

test('Yahoo session-close recognition requires valid provider boundaries and a settled quote clock', () => {
  const session = { start: 1_790_256_600, end: 1_790_280_000 };
  const terminal = {
    time: session.end * 1000,
    open: 335.92,
    high: 335.92,
    low: 335.92,
    close: 335.92,
    volume: 0,
  };
  const rows = [terminal];
  const quoteTime = session.end + 1;

  for (const periods of [
    undefined,
    [],
    [null],
    [{ end: session.end }],
    [{ start: session.end, end: session.start }],
    [{ start: session.start, end: session.end + 1 }],
    [{ start: 'invalid', end: session.end }],
  ]) {
    assert.deepEqual(omitYahooIntradayLiveQuote(rows, '5m', quoteTime, periods), rows);
  }
  for (const quoteClock of [undefined, Number.NaN, session.end - 1]) {
    assert.deepEqual(omitYahooIntradayLiveQuote(rows, '5m', quoteClock, [session]), rows);
  }
  assert.deepEqual(omitYahooIntradayLiveQuote(rows, '5m', quoteTime, [session]), []);
  assert.deepEqual(omitYahooIntradayLiveQuote(rows, '5m', quoteTime * 1000, [session]), []);
  assert.deepEqual(omitYahooIntradayLiveQuote(rows, '1d', quoteTime, [session]), rows);
  assert.deepEqual(omitYahooIntradayLiveQuote(rows, '1w', quoteTime, [session]), rows);
});

test('Yahoo session-close recognition preserves real zero-volume and forming candles', () => {
  const session = { start: 1_790_256_600, end: 1_790_280_000 };
  const terminal = {
    time: session.end * 1000,
    open: 335.92,
    high: 335.92,
    low: 335.92,
    close: 335.92,
    volume: 0,
  };
  const quoteTime = session.end + 1;
  for (const candle of [
    { ...terminal, time: session.start * 1000 },
    { ...terminal, time: (session.end - 300) * 1000 },
    { ...terminal, high: 336 },
    { ...terminal, volume: 10 },
  ]) {
    assert.deepEqual(omitYahooIntradayLiveQuote([candle], '5m', quoteTime, [session]), [candle]);
  }

  const adjoiningSession = { start: session.end, end: session.end + 23_400 };
  assert.deepEqual(
    omitYahooIntradayLiveQuote([terminal], '5m', quoteTime, [session, adjoiningSession]),
    [terminal],
  );
  const laterCandle = { ...terminal, time: (session.end + 300) * 1000, volume: 10 };
  assert.deepEqual(
    omitYahooIntradayLiveQuote([terminal, laterCandle], '5m', quoteTime, [session]),
    [terminal, laterCandle],
  );
});

test('successive Yahoo quote clocks cannot mint intraday candle keys', () => {
  const realCandles = [
    {
      time: Date.parse('2026-08-27T16:30:00Z'),
      open: 160,
      high: 162,
      low: 159,
      close: 161,
      volume: 10,
    },
    {
      time: Date.parse('2026-08-27T17:00:00Z'),
      open: 161,
      high: 163,
      low: 160,
      close: 162,
      volume: 20,
    },
  ];

  for (let poll = 0; poll < 50; poll += 1) {
    const regularMarketTime = Date.parse('2026-08-27T17:20:01Z') + poll * 10_000;
    const rows = omitYahooIntradayLiveQuote(
      [
        ...realCandles,
        {
          time: regularMarketTime,
          open: 161.05,
          high: 161.05,
          low: 161.05,
          close: 161.05,
          volume: 0,
        },
      ],
      '30m',
      regularMarketTime / 1000,
    );
    assert.deepEqual(rows, realCandles, `poll ${poll} must keep the two real bucket keys`);
  }
});

test('Yahoo intraday live-row detection uses the terminal quote signature without US assumptions', () => {
  const indiaSessionRows = [
    {
      time: Date.parse('2026-08-27T03:45:00Z'),
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      volume: 10,
    },
    {
      time: Date.parse('2026-08-27T04:15:00Z'),
      open: 101,
      high: 103,
      low: 100,
      close: 102,
      volume: 20,
    },
  ];
  const offPhaseTime = Date.parse('2026-08-27T04:26:17Z');
  const offPhase = { time: offPhaseTime, open: 102, high: 104, low: 101, close: 103, volume: 30 };

  assert.deepEqual(
    omitYahooIntradayLiveQuote([...indiaSessionRows, offPhase], '30m', offPhaseTime),
    [...indiaSessionRows, offPhase],
    'a non-flat OHLCV row is not the Yahoo quote artifact even when it is off-phase',
  );

  const onPhaseTime = Date.parse('2026-08-27T04:45:00Z');
  const onPhase = { time: onPhaseTime, open: 102, high: 102, low: 102, close: 102, volume: 0 };
  assert.deepEqual(
    omitYahooIntradayLiveQuote([...indiaSessionRows, onPhase], '30m', onPhaseTime),
    indiaSessionRows,
    'the flat zero-volume signature proves a terminal quote even at a market-close boundary',
  );

  const onPhaseTrade = { ...onPhase, high: 103, close: 103, volume: 40 };
  assert.deepEqual(
    omitYahooIntradayLiveQuote([...indiaSessionRows, onPhaseTrade], '30m', onPhaseTime),
    [...indiaSessionRows, onPhaseTrade],
    'a real on-phase OHLCV row matching regularMarketTime stays eligible for upsert',
  );
});

test('Yahoo live-row detection fails open for missing metadata and non-intraday intervals', () => {
  const rows = [
    {
      time: Date.parse('2026-08-24T04:00:00Z'),
      open: 100,
      high: 110,
      low: 95,
      close: 105,
      volume: 100,
    },
    {
      time: Date.parse('2026-08-27T17:26:17Z'),
      open: 105,
      high: 108,
      low: 104,
      close: 107,
      volume: 20,
    },
  ];

  assert.deepEqual(omitYahooIntradayLiveQuote(rows, '30m', undefined), rows);
  assert.deepEqual(omitYahooIntradayLiveQuote(rows, '30m', Number.NaN), rows);
  assert.deepEqual(omitYahooIntradayLiveQuote(rows, '1d', rows.at(-1)!.time), rows);
  assert.deepEqual(omitYahooIntradayLiveQuote(rows, '1w', rows.at(-1)!.time), rows);
});

test('parseYahooCandles drops bars with null prices', () => {
  const payload = yahooPayload([1_700_000_000, 1_700_000_100], [10, 20]);
  (payload.chart.result[0]!.indicators.quote[0]!.open as (number | null)[])[1] = null;
  const candles = parseYahooCandles(payload, 'AAPL');
  assert.equal(candles.length, 1);
  assert.equal(candles[0]!.close, 10);
});

test('parseYahooCandles treats valid no-data responses as exhausted', () => {
  assert.deepEqual(
    parseYahooCandles(
      { chart: { result: null, error: { description: "Data doesn't exist for this range" } } },
      'AAPL',
    ),
    [],
  );
  assert.deepEqual(
    parseYahooCandles(
      { chart: { result: [{ timestamp: null, indicators: { quote: [{}] } }], error: null } },
      'AAPL',
    ),
    [],
  );
  assert.deepEqual(
    parseYahooCandles(
      {
        chart: {
          result: [
            {
              meta: { firstTradeDate: 1_783_690_200 },
              indicators: { quote: [{}] },
            },
          ],
          error: null,
        },
      },
      'SKHY',
    ),
    [],
  );
  assert.deepEqual(parseYahooCandles(yahooPayload([], []), 'AAPL'), []);
});

test('parseYahooCandles still rejects malformed and transient-error payloads', () => {
  assert.throws(() =>
    parseYahooCandles({ chart: { result: [], error: { description: 'rate limited' } } }, 'AAPL'),
  );
  assert.throws(() => parseYahooCandles({}, 'AAPL'));
  assert.throws(
    () =>
      parseYahooCandles(
        {
          chart: {
            result: [
              {
                indicators: {
                  quote: [{ open: [10], high: [10], low: [10], close: [10], volume: [0] }],
                },
              },
            ],
            error: null,
          },
        },
        'AAPL',
      ),
    /incomplete chart/,
  );
  assert.throws(
    () =>
      parseYahooCandles(
        { chart: { result: [{ meta: { firstTradeDate: 1_783_690_200 } }], error: null } },
        'AAPL',
      ),
    /incomplete chart/,
  );
  assert.throws(
    () =>
      parseYahooCandles(
        { chart: { result: [{ indicators: { quote: [{}] } }], error: null } },
        'AAPL',
      ),
    /incomplete chart/,
  );
  assert.throws(
    () => parseYahooCandles({ chart: { result: [{ timestamp: null }], error: null } }, 'AAPL'),
    /incomplete chart/,
  );
  assert.throws(
    () =>
      parseYahooCandles(
        {
          chart: {
            result: [
              {
                meta: { firstTradeDate: 1_783_690_200 },
                indicators: { quote: [{}] },
              },
            ],
            error: { description: 'rate limited' },
          },
        },
        'AAPL',
      ),
    /incomplete chart/,
  );
  const allInvalid = yahooPayload([1_700_000_000], [10]);
  (allInvalid.chart.result[0]!.indicators.quote[0]!.open as (number | null)[])[0] = null;
  assert.throws(
    () => parseYahooCandles(allInvalid, 'AAPL'),
    /nonempty chart with no valid candles/,
  );
});

test('parseAlpacaPage distinguishes canonical empty, partial, and malformed pages', () => {
  assert.deepEqual(parseAlpacaPage({ bars: null }, 'AAPL'), {
    candles: [],
    nextPageToken: null,
  });
  assert.deepEqual(parseAlpacaPage({ bars: [] }, 'AAPL'), {
    candles: [],
    nextPageToken: null,
  });

  const validBar = {
    t: '2026-08-07T14:30:00.000Z',
    o: 100,
    h: 102,
    l: 99,
    c: 101,
    v: 500,
  };
  const partial = parseAlpacaPage({ bars: [{ broken: true }, validBar] }, 'AAPL');
  assert.equal(partial.candles.length, 1);
  assert.equal(partial.candles[0]!.close, 101);
  assert.throws(
    () => parseAlpacaPage({ bars: [{ broken: true }] }, 'AAPL'),
    /nonempty chart with no valid candles/,
  );
  assert.throws(
    () => parseAlpacaPage({ bars: [], next_page_token: 'more' }, 'AAPL'),
    /paginated chart data with no bars/,
  );
  assert.throws(
    () => parseAlpacaPage({ bars: [], next_page_token: 42 }, 'AAPL'),
    /invalid pagination data/,
  );
});

test('Alpaca daily timestamps normalize to Yahoo session open across DST', () => {
  const candle = (time: string) => ({
    time: Date.parse(time),
    open: 597,
    high: 597,
    low: 515,
    close: 559,
    volume: 450_028,
  });

  assert.equal(
    normalizeAlpacaCandle(candle('2026-08-21T04:00:00Z'), '1d').time,
    Date.parse('2026-08-21T13:30:00Z'),
  );
  assert.equal(
    normalizeAlpacaCandle(candle('2026-01-05T05:00:00Z'), '1d').time,
    Date.parse('2026-01-05T14:30:00Z'),
  );
  assert.equal(
    normalizeAlpacaCandle(candle('2026-08-21T13:30:00Z'), '1m').time,
    Date.parse('2026-08-21T13:30:00Z'),
  );
});

for (const interval of ['1d', '1m', '1h', '4h'] as const) {
  test(`Alpaca ${interval} keeps HON spin-off history on the canonical price basis`, async () => {
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.ALPACA_API_KEY;
    const originalSecret = process.env.ALPACA_SECRET_KEY;
    const requestedBars: URL[] = [];
    const aggregated = interval === '1h' || interval === '4h';
    process.env.ALPACA_API_KEY = 'test-key';
    process.env.ALPACA_SECRET_KEY = 'test-secret';

    globalThis.fetch = withoutDailyHistory((async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'api.alpaca.markets') {
        return new Response(
          JSON.stringify([{ date: '2021-06-02', open: '09:30', close: '16:00' }]),
        );
      }
      if (url.hostname === 'query2.finance.yahoo.com') {
        // A settled daily SIP row is checked against Yahoo, which agrees here.
        assert.equal(interval, '1d');
        return new Response(
          JSON.stringify(yahooPayload([Date.parse('2021-06-02T13:30:00Z') / 1000], [227.88])),
        );
      }
      assert.equal(url.hostname, 'data.alpaca.markets');
      assert.equal(url.pathname, '/v2/stocks/HON/bars');
      requestedBars.push(url);
      // HON's observed 2021-06-02 close doubles under split-only adjustment.
      const close = url.searchParams.get('adjustment') === 'split,spin-off' ? 227.88 : 461.48;
      const times =
        interval === '1d'
          ? ['2021-06-02T04:00:00Z']
          : aggregated
            ? ['2021-06-02T13:30:00Z', '2021-06-02T14:00:00Z']
            : ['2021-06-02T13:30:00Z'];
      return new Response(
        JSON.stringify({
          bars: times.map((time) => ({
            t: time,
            o: close,
            h: close + 1,
            l: close - 1,
            c: close,
            v: 300 / times.length,
          })),
          next_page_token: null,
        }),
      );
    }) as typeof fetch);

    try {
      const result = await fetchStockCandlesForPersistence(
        'HON',
        interval,
        Date.parse('2021-06-02T04:00:00Z'),
        Date.parse('2021-06-02T20:00:00Z'),
        10,
        1_000,
      );
      assert.deepEqual(result.candles, [
        {
          time: Date.parse(interval === '4h' ? '2021-06-02T12:00:00Z' : '2021-06-02T13:30:00Z'),
          open: 227.88,
          high: 228.88,
          low: 226.88,
          close: 227.88,
          volume: 300,
          sourceProvider: 'alpaca_sip',
        },
      ]);
      assert.equal(result.degraded, false);
      assert.deepEqual(result.providers, ['alpaca']);
      assert.equal(requestedBars.length, 1);
      assert.equal(requestedBars[0]!.searchParams.get('feed'), 'sip');
      assert.equal(requestedBars[0]!.searchParams.get('adjustment'), 'split,spin-off');
      assert.equal(
        requestedBars[0]!.searchParams.get('timeframe'),
        interval === '1d' ? '1Day' : aggregated ? '30Min' : '1Min',
      );
    } finally {
      globalThis.fetch = originalFetch;
      if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
      else process.env.ALPACA_API_KEY = originalKey;
      if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
      else process.env.ALPACA_SECRET_KEY = originalSecret;
    }
  });
}

test('settled SIP replaces the complete Yahoo UI row but never a forming daily row', () => {
  const yahoo = {
    time: Date.parse('2026-08-21T13:30:00Z'),
    open: 597,
    high: 597,
    low: 515,
    close: 559,
    volume: 448_400,
  };
  const alpaca = { ...yahoo, volume: 450_028 };

  assert.equal(
    isAlpacaCandleSettled(alpaca, '1d', Date.parse('2026-08-21T20:00:00Z') + ALPACA_SIP_DELAY_MS),
    true,
  );
  assert.deepEqual(
    mergeStockCandleSources(
      [yahoo],
      [alpaca],
      '1d',
      Date.parse('2026-08-21T20:00:00Z') + ALPACA_SIP_DELAY_MS,
    ),
    [{ ...alpaca, sourceProvider: 'alpaca_sip' }],
  );
  assert.deepEqual(
    mergeStockCandleSources([yahoo], [alpaca], '1d', Date.parse('2026-08-21T20:10:00Z')),
    [{ ...yahoo, sourceProvider: 'yahoo' }],
  );
});

test('Yahoo owns the final key until that whole SIP candle clears the delay', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const target = Date.parse('2026-08-21T14:00:00Z');
  const prior = target - 60 * 1000;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';

  const requestedHosts: string[] = [];
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    requestedHosts.push(url.hostname);
    if (url.hostname === 'api.alpaca.markets') {
      return new Response(JSON.stringify([{ date: '2026-08-21', open: '09:30', close: '16:00' }]), {
        status: 200,
      });
    }
    if (url.hostname === 'data.alpaca.markets') {
      return new Response(
        JSON.stringify({
          bars: [
            { t: new Date(prior).toISOString(), o: 10, h: 12, l: 9, c: 11, v: 500 },
            { t: new Date(target).toISOString(), o: 11, h: 13, l: 10, c: 12, v: 600 },
          ],
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify(yahooPayload([prior / 1000, target / 1000], [11, 12])), {
      status: 200,
    });
  }) as typeof fetch;

  try {
    Date.now = () => target + ALPACA_SIP_DELAY_MS + 30 * 1000;
    const mixed = await fetchStockCandlesForPersistence('UI', '1m', prior, target, 10, 1_000);
    assert.deepEqual(mixed.providers, ['yahoo', 'alpaca']);
    assert.equal(mixed.degraded, false);
    assert.deepEqual(
      mixed.candles.map((candle) => [candle.time, candle.volume]),
      [
        [prior, 500],
        [target, 1_000],
      ],
      'the target key is still inside its one-minute candle even though the key itself cleared 15 minutes',
    );

    requestedHosts.length = 0;
    Date.now = () => target + 60 * 1000 + ALPACA_SIP_DELAY_MS;
    const settled = await fetchStockCandlesForPersistence('UI', '1m', prior, target, 10, 1_000);
    assert.deepEqual(settled.providers, ['alpaca']);
    assert.equal(settled.degraded, false);
    assert.equal(settled.candles.at(-1)!.volume, 600);
    assert.ok(!requestedHosts.includes('query2.finance.yahoo.com'));
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('live hybrid results mark either attempted provider-leg rejection as degraded', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const now = Date.parse('2026-08-21T20:20:00Z');
  const settledTime = Date.parse('2026-08-21T19:59:00Z');
  let rejectedProvider: 'yahoo' | 'alpaca' | null = null;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => now;

  globalThis.fetch = withoutDailyHistory((async (input) => {
    const hostname = new URL(String(input)).hostname;
    if (hostname === 'query2.finance.yahoo.com') {
      return rejectedProvider === 'yahoo'
        ? new Response(
            JSON.stringify({
              chart: { result: null, error: { description: 'temporary Yahoo rejection' } },
            }),
            { status: 403 },
          )
        : new Response(JSON.stringify(yahooPayload([settledTime / 1000], [101])), { status: 200 });
    }
    if (hostname === 'api.alpaca.markets') {
      return rejectedProvider === 'alpaca'
        ? new Response(JSON.stringify({ message: 'temporary Alpaca rejection' }), { status: 403 })
        : new Response(JSON.stringify([{ date: '2026-08-21', open: '09:30', close: '16:00' }]), {
            status: 200,
          });
    }
    return new Response(
      JSON.stringify({
        bars: [
          {
            t: new Date(settledTime).toISOString(),
            o: 100,
            h: 103,
            l: 99,
            c: 102,
            v: 500,
          },
        ],
        next_page_token: null,
      }),
      { status: 200 },
    );
  }) as typeof fetch);

  const fetchLiveHybrid = () =>
    fetchStockCandlesForPersistence('UI', '1m', settledTime, now, 10, 1_000);

  try {
    rejectedProvider = 'alpaca';
    const yahooFallback = await fetchLiveHybrid();
    assert.equal(yahooFallback.degraded, true);
    assert.deepEqual(yahooFallback.providers, ['yahoo']);
    assert.deepEqual(
      yahooFallback.candles.map((candle) => candle.sourceProvider),
      ['yahoo'],
    );

    rejectedProvider = 'yahoo';
    const alpacaFallback = await fetchLiveHybrid();
    assert.equal(alpacaFallback.degraded, true);
    assert.deepEqual(alpacaFallback.providers, ['alpaca']);
    assert.deepEqual(
      alpacaFallback.candles.map((candle) => candle.sourceProvider),
      ['alpaca_sip'],
    );

    rejectedProvider = null;
    const completeHybrid = await fetchLiveHybrid();
    assert.equal(completeHybrid.degraded, false);
    assert.deepEqual(completeHybrid.providers, ['yahoo', 'alpaca']);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('live persistence combines Yahoo forming history with settled Alpaca SIP whole rows', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const now = Date.parse('2026-08-21T20:20:00Z');
  const yahooTime = Date.parse('2026-08-21T13:30:00Z');
  const requestedUrls: string[] = [];
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('api.alpaca.markets')) {
      return new Response(JSON.stringify([{ date: '2026-08-21', open: '09:30', close: '16:00' }]), {
        status: 200,
      });
    }
    if (url.includes('data.alpaca.markets')) {
      return new Response(
        JSON.stringify({
          bars: [
            {
              t: '2026-08-21T04:00:00Z',
              o: 597,
              h: 597,
              l: 515,
              c: 559,
              v: 450_028,
            },
          ],
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify(yahooPayload([yahooTime / 1000], [559])), { status: 200 });
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesForPersistence(
      'UI',
      '1d',
      yahooTime - DAY,
      now,
      100,
      1_000,
    );
    assert.deepEqual(result.providers, ['yahoo', 'alpaca']);
    assert.equal(result.degraded, false);
    assert.equal(result.candles.length, 1);
    assert.equal(result.candles[0]!.time, yahooTime);
    assert.equal(result.candles[0]!.volume, 450_028);
    assert.ok(requestedUrls.some((url) => /feed=sip/.test(url)));
    assert.ok(
      requestedUrls.some((url) => new URL(url).searchParams.get('adjustment') === 'split,spin-off'),
    );
    assert.ok(requestedUrls.every((url) => !/feed=iex/.test(url)));
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('daily SIP uses the calendar close for early-close settlement', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const open = Date.parse('2026-11-27T14:30:00Z');
  const close = Date.parse('2026-11-27T18:00:00Z');
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';

  globalThis.fetch = (async (input) => {
    const hostname = new URL(String(input)).hostname;
    if (hostname === 'api.alpaca.markets') {
      return new Response(JSON.stringify([{ date: '2026-11-27', open: '09:30', close: '13:00' }]), {
        status: 200,
      });
    }
    if (hostname === 'data.alpaca.markets') {
      return new Response(
        JSON.stringify({
          bars: [
            {
              t: '2026-11-27T05:00:00Z',
              o: 597,
              h: 597,
              l: 515,
              c: 559,
              v: 450_028,
            },
          ],
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify(yahooPayload([open / 1000], [559])), { status: 200 });
  }) as typeof fetch;

  try {
    Date.now = () => close + ALPACA_SIP_DELAY_MS - 1;
    const forming = await fetchStockCandlesForPersistence(
      'UI',
      '1d',
      open - DAY,
      Date.now(),
      10,
      1_000,
    );
    assert.equal(forming.candles[0]!.volume, 1_000);

    Date.now = () => close + ALPACA_SIP_DELAY_MS;
    const settled = await fetchStockCandlesForPersistence(
      'UI',
      '1d',
      open - DAY,
      Date.now(),
      10,
      1_000,
    );
    assert.equal(settled.candles[0]!.time, open);
    assert.equal(settled.candles[0]!.volume, 450_028);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

// The nightly workflow's session guard (scripts/market-data-daily-tail-guard.mjs) passes
// --to = today's 09:30 New York open minus 1 ms while the session is open. The fetch must then
// return the settled sessions and nothing for today, even though Yahoo's response carries today's
// live row stamped with the quote clock (which `realignYahooDailyLiveQuote` re-keys to the open).
test('a daily persistence fetch ending 1 ms before today\'s open stores no forming bar', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const yesterdayOpen = Date.parse('2026-12-08T14:30:00Z');
  const todayOpen = Date.parse('2026-12-09T14:30:00Z');
  const now = Date.parse('2026-12-09T17:00:00Z');
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    const hostname = new URL(String(input)).hostname;
    if (hostname === 'api.alpaca.markets') {
      return new Response(
        JSON.stringify([
          { date: '2026-12-08', open: '09:30', close: '16:00' },
          { date: '2026-12-09', open: '09:30', close: '16:00' },
        ]),
        { status: 200 },
      );
    }
    if (hostname === 'data.alpaca.markets') {
      return new Response(
        JSON.stringify({
          bars: [{ t: '2026-12-08T05:00:00Z', o: 597, h: 597, l: 515, c: 559, v: 450_028 }],
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    const payload = yahooPayload([yesterdayOpen / 1000, now / 1000], [559, 561]);
    Object.assign(payload.chart.result[0]!, {
      meta: {
        exchangeTimezoneName: 'America/New_York',
        regularMarketTime: now / 1000,
        currentTradingPeriod: {
          regular: { start: todayOpen / 1000, end: Date.parse('2026-12-09T21:00:00Z') / 1000 },
        },
      },
    });
    return new Response(JSON.stringify(payload), { status: 200 });
  }) as typeof fetch;

  try {
    // Unbounded, as the nightly run fetched before the guard: today's forming bar is stored.
    const unbounded = await fetchStockCandlesForPersistence(
      'UI',
      '1d',
      yesterdayOpen - DAY,
      now,
      100,
      1_000,
    );
    assert.deepEqual(
      unbounded.candles.map((candle) => candle.time),
      [yesterdayOpen, todayOpen],
    );

    const bounded = await fetchStockCandlesForPersistence(
      'UI',
      '1d',
      yesterdayOpen - DAY,
      todayOpen - 1,
      100,
      1_000,
    );
    assert.deepEqual(
      bounded.candles.map((candle) => candle.time),
      [yesterdayOpen],
    );
    // The settled session is still SIP's bar.
    assert.equal(bounded.candles[0]!.volume, 450_028);
    assert.equal(bounded.coverageEnd, todayOpen - 1);

    // At the open itself the bound would keep today's row: the range check is inclusive.
    const atOpen = await fetchStockCandlesForPersistence(
      'UI',
      '1d',
      yesterdayOpen - DAY,
      todayOpen,
      100,
      1_000,
    );
    assert.ok(atOpen.candles.some((candle) => candle.time === todayOpen));
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('Alpaca inclusive key ranges keep the one-minute candle immediately before a head boundary', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const open = Date.parse('2026-08-21T13:30:00Z');
  const cachedMinimum = open + 3 * 60 * 1000;
  const end = cachedMinimum - 1;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => Date.parse('2026-08-22T12:00:00Z');

  const bars = Array.from({ length: 5 }, (_, index) => ({
    t: new Date(open + index * 60 * 1000).toISOString(),
    o: 100 + index,
    h: 102 + index,
    l: 99 + index,
    c: 101 + index,
    v: 10,
  }));
  let requestedSourceEnd = 0;
  globalThis.fetch = withoutDailyHistory((async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.alpaca.markets') {
      return new Response(JSON.stringify([{ date: '2026-08-21', open: '09:30', close: '16:00' }]), {
        status: 200,
      });
    }
    if (url.hostname === 'data.alpaca.markets') {
      requestedSourceEnd = Date.parse(url.searchParams.get('end')!);
      return new Response(
        JSON.stringify({
          bars: bars.filter((bar) => Date.parse(bar.t) < requestedSourceEnd),
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    throw new Error('Yahoo should not be called for a settled SIP range.');
  }) as typeof fetch);

  try {
    const result = await fetchStockCandlesWithProvider('UI', '1m', open, end, 100, 1_000);
    assert.equal(result.provider, 'alpaca');
    assert.equal(result.coverageEnd, end);
    assert.ok(requestedSourceEnd > end);
    assert.deepEqual(
      result.candles.map((candle) => candle.time),
      [open, open + 60 * 1000, open + 2 * 60 * 1000],
    );
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('a historical daily end at the session-open key includes that complete SIP candle', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const open = Date.parse('2026-08-21T13:30:00Z');
  const close = Date.parse('2026-08-21T20:00:00Z');
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => close + ALPACA_SIP_DELAY_MS;

  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.alpaca.markets') {
      return new Response(JSON.stringify([{ date: '2026-08-21', open: '09:30', close: '16:00' }]), {
        status: 200,
      });
    }
    if (url.hostname === 'data.alpaca.markets') {
      return new Response(
        JSON.stringify({
          bars: [
            {
              t: '2026-08-21T04:00:00Z',
              o: 597,
              h: 597,
              l: 515,
              c: 559,
              v: 450_028,
            },
          ],
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    // Yahoo is only the reference a settled SIP daily row is checked against; it agrees.
    assert.equal(url.hostname, 'query2.finance.yahoo.com');
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: [open / 1000],
              indicators: {
                quote: [{ open: [597], high: [597], low: [515], close: [559], volume: [450_000] }],
              },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesWithProvider('UI', '1d', open, open, 10, 1_000);
    assert.equal(result.provider, 'alpaca');
    assert.equal(result.coverageStart, open);
    assert.equal(result.coverageEnd, open);
    assert.deepEqual(result.candles, [
      {
        time: open,
        open: 597,
        high: 597,
        low: 515,
        close: 559,
        volume: 450_028,
        sourceProvider: 'alpaca_sip',
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('a first daily request across the Alpaca floor returns Yahoo prefix and whole SIP suffix rows', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const yahooTimes = [
    Date.parse('2020-07-22T13:30:00Z'),
    Date.parse('2020-07-23T13:30:00Z'),
    Date.parse('2020-07-24T13:30:00Z'),
    Date.parse('2020-07-27T13:30:00Z'),
    Date.parse('2020-07-28T13:30:00Z'),
  ];
  const start = yahooTimes[0]!;
  const end = yahooTimes.at(-1)!;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => Date.parse('2026-08-22T12:00:00Z');
  const requestedHosts: string[] = [];

  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    requestedHosts.push(url.hostname);
    if (url.hostname === 'api.alpaca.markets') {
      return new Response(
        JSON.stringify([
          { date: '2020-07-27', open: '09:30', close: '16:00' },
          { date: '2020-07-28', open: '09:30', close: '16:00' },
        ]),
        { status: 200 },
      );
    }
    if (url.hostname === 'data.alpaca.markets') {
      return new Response(
        JSON.stringify({
          bars: [
            { t: '2020-07-27T04:00:00Z', o: 200, h: 220, l: 190, c: 210, v: 900 },
            { t: '2020-07-28T04:00:00Z', o: 210, h: 230, l: 205, c: 225, v: 950 },
          ],
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify(
        yahooPayload(
          yahooTimes.map((time) => time / 1000),
          [10, 11, 12, 210.4, 225.4],
        ),
      ),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesWithProvider('UI', '1d', start, end, 5, 1_000);
    assert.deepEqual(result.providers, ['yahoo', 'alpaca']);
    assert.equal(result.provider, 'alpaca');
    assert.equal(result.coverageStart, start);
    assert.equal(result.coverageEnd, end);
    assert.deepEqual(
      result.candles.map((candle) => candle.time),
      yahooTimes,
    );
    assert.deepEqual(result.candles.slice(-2), [
      {
        time: yahooTimes[3]!,
        open: 200,
        high: 220,
        low: 190,
        close: 210,
        volume: 900,
        sourceProvider: 'alpaca_sip',
      },
      {
        time: yahooTimes[4]!,
        open: 210,
        high: 230,
        low: 205,
        close: 225,
        volume: 950,
        sourceProvider: 'alpaca_sip',
      },
    ]);
    assert.ok(requestedHosts.includes('query2.finance.yahoo.com'));

    const limited = await fetchStockCandlesWithProvider('UI', '1d', start, end, 4, 1_000);
    assert.deepEqual(
      limited.candles.map((candle) => candle.time),
      yahooTimes.slice(-4),
    );
    assert.equal(limited.coverageStart, yahooTimes[1]);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('Alpaca SIP excludes extended hours and builds 09:30-anchored hourly candles', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const open = Date.parse('2026-08-21T13:30:00Z');
  const close = Date.parse('2026-08-21T20:00:00Z');
  const now = close + 13 * 60 * 60 * 1000 + ALPACA_SIP_DELAY_MS;
  const requestedUrls: string[] = [];
  const calendarHeaders: HeadersInit[] = [];
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => now;

  const alpacaBar = (time: number, value: number) => ({
    t: new Date(time).toISOString(),
    o: value,
    h: value + 2,
    l: value - 2,
    c: value + 1,
    v: 10,
  });
  const regularBars = Array.from({ length: 13 }, (_, index) =>
    alpacaBar(open + index * 30 * 60 * 1000, 100 + index),
  );
  const extendedBars = [alpacaBar(open - 30 * 60 * 1000, 10_000), alpacaBar(close, 20_000)];
  const yahooHourlyTimes = Array.from({ length: 7 }, (_, index) => open + index * 60 * 60 * 1000);

  globalThis.fetch = withoutDailyHistory((async (input, init) => {
    const url = String(input);
    requestedUrls.push(url);
    const hostname = new URL(url).hostname;
    if (hostname === 'api.alpaca.markets') {
      calendarHeaders.push(init?.headers ?? {});
      return new Response(JSON.stringify([{ date: '2026-08-21', open: '09:30', close: '16:00' }]), {
        status: 200,
      });
    }
    if (hostname === 'data.alpaca.markets') {
      return new Response(
        JSON.stringify({ bars: [...extendedBars, ...regularBars], next_page_token: null }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify(
        yahooPayload(
          yahooHourlyTimes.map((time) => time / 1000),
          [1, 2, 3, 4, 5, 6, 7],
        ),
      ),
      { status: 200 },
    );
  }) as typeof fetch);

  try {
    for (const directInterval of ['1m', '5m', '15m', '30m'] as const) {
      const direct = await fetchStockCandlesWithProvider(
        'UI',
        directInterval,
        open - 60 * 60 * 1000,
        close,
        100,
        1_000,
      );
      assert.equal(direct.candles.length, 13);
      assert.equal(direct.candles[0]!.time, open);
      assert.equal(direct.candles.at(-1)!.time, close - 30 * 60 * 1000);
      assert.ok(direct.candles.every((candle) => candle.open < 10_000));
    }

    const hourly = await fetchStockCandlesWithProvider(
      'UI',
      '1h',
      open - 60 * 60 * 1000,
      close,
      100,
      1_000,
    );
    assert.equal(hourly.provider, 'alpaca');
    assert.deepEqual(
      hourly.candles.map((candle) => candle.time),
      yahooHourlyTimes,
    );
    assert.deepEqual(hourly.candles[0], {
      time: open,
      open: 100,
      high: 103,
      low: 98,
      close: 102,
      volume: 20,
      sourceProvider: 'alpaca_sip',
    });
    assert.deepEqual(hourly.candles.at(-1), {
      time: Date.parse('2026-08-21T19:30:00Z'),
      open: 112,
      high: 114,
      low: 110,
      close: 113,
      volume: 10,
      sourceProvider: 'alpaca_sip',
    });

    const fourHour = await fetchStockCandlesForPersistence(
      'UI',
      '4h',
      Date.parse('2026-08-21T12:00:00Z'),
      now,
      100,
      1_000,
    );
    assert.deepEqual(fourHour.providers, ['yahoo', 'alpaca']);
    assert.deepEqual(
      fourHour.candles.map((candle) => candle.time),
      [Date.parse('2026-08-21T12:00:00Z'), Date.parse('2026-08-21T16:00:00Z')],
      'summer Alpaca keys must replace, not sit beside, existing Yahoo UTC-floor keys',
    );
    assert.deepEqual(
      fourHour.candles.map((candle) => candle.volume),
      [60, 70],
    );

    const alpacaDataUrls = requestedUrls
      .map((url) => new URL(url))
      .filter((url) => url.hostname === 'data.alpaca.markets');
    assert.deepEqual(
      new Set(alpacaDataUrls.map((url) => url.searchParams.get('timeframe'))),
      new Set(['1Min', '5Min', '15Min', '30Min']),
    );
    assert.ok(
      alpacaDataUrls.filter((url) => url.searchParams.get('timeframe') === '30Min').length >= 3,
      '30Min must be the source for requested 30m, 1h, and 4h candles',
    );
    assert.ok(alpacaDataUrls.every((url) => url.searchParams.get('feed') === 'sip'));
    assert.ok(
      alpacaDataUrls.every((url) => url.searchParams.get('adjustment') === 'split,spin-off'),
    );
    assert.ok(alpacaDataUrls.every((url) => url.searchParams.get('feed') !== 'iex'));
    assert.ok(requestedUrls.some((url) => new URL(url).hostname === 'api.alpaca.markets'));
    assert.ok(
      calendarHeaders.every(
        (headers) =>
          (headers as Record<string, string>)['APCA-API-KEY-ID'] === 'test-key' &&
          (headers as Record<string, string>)['APCA-API-SECRET-KEY'] === 'test-secret',
      ),
    );
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('historical 4h key cutoffs fetch the complete canonical SIP bucket', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const open = Date.parse('2026-08-21T13:30:00Z');
  const close = Date.parse('2026-08-21T20:00:00Z');
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => Date.parse('2026-08-22T12:00:00Z');

  const bars = Array.from({ length: 13 }, (_, index) => ({
    t: new Date(open + index * 30 * 60 * 1000).toISOString(),
    o: 100 + index,
    h: 102 + index,
    l: 99 + index,
    c: 101 + index,
    v: 10,
  }));
  globalThis.fetch = withoutDailyHistory((async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'api.alpaca.markets') {
      return new Response(JSON.stringify([{ date: '2026-08-21', open: '09:30', close: '16:00' }]), {
        status: 200,
      });
    }
    if (url.hostname === 'data.alpaca.markets') {
      const sourceEnd = Date.parse(url.searchParams.get('end')!);
      return new Response(
        JSON.stringify({
          bars: bars.filter((bar) => Date.parse(bar.t) < sourceEnd),
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    throw new Error('Yahoo should not be called for a settled SIP range.');
  }) as typeof fetch);

  try {
    const headEnd = Date.parse('2026-08-21T16:00:00Z') - 1;
    const head = await fetchStockCandlesWithProvider(
      'UI',
      '4h',
      Date.parse('2026-08-21T12:00:00Z'),
      headEnd,
      100,
      1_000,
    );
    assert.equal(head.provider, 'alpaca');
    assert.equal(head.coverageEnd, headEnd);
    assert.deepEqual(head.candles, [
      {
        time: Date.parse('2026-08-21T12:00:00Z'),
        open: 100,
        high: 107,
        low: 99,
        close: 106,
        volume: 60,
        sourceProvider: 'alpaca_sip',
      },
    ]);

    const midBucket = await fetchStockCandlesWithProvider(
      'UI',
      '4h',
      Date.parse('2026-08-21T12:00:00Z'),
      Date.parse('2026-08-21T17:30:00Z'),
      100,
      1_000,
    );
    assert.deepEqual(
      midBucket.candles.map((candle) => [candle.time, candle.volume]),
      [
        [Date.parse('2026-08-21T12:00:00Z'), 60],
        [Date.parse('2026-08-21T16:00:00Z'), 70],
      ],
      'a mid-bucket key cutoff must not persist only the early constituents',
    );
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('Yahoo-only ranges include exact keys and complete historical higher-timeframe buckets', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const open = Date.parse('2026-08-21T13:30:00Z');
  const requestedSourceEnds: number[] = [];
  Date.now = () => Date.parse('2026-08-22T12:00:00Z');

  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, 'query2.finance.yahoo.com');
    const sourceEnd = Number(url.searchParams.get('period2')) * 1000;
    requestedSourceEnds.push(sourceEnd);
    if (url.searchParams.get('interval') === '60m') {
      const times = Array.from({ length: 7 }, (_, index) => open + index * 60 * 60 * 1000).filter(
        (time) => time < sourceEnd,
      );
      return new Response(
        JSON.stringify(
          yahooPayload(
            times.map((time) => time / 1000),
            times.map((_, index) => index + 1),
          ),
        ),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify(yahooPayload([open / 1000], [100])), { status: 200 });
  }) as typeof fetch;

  try {
    const exact = await fetchStockCandlesWithProvider('^GSPC', '1m', open, open, 10, 1_000);
    assert.deepEqual(
      exact.candles.map((candle) => candle.time),
      [open],
    );
    assert.ok(requestedSourceEnds[0]! > open, 'Yahoo period2 must extend past an exact key');

    const end = Date.parse('2026-08-21T17:30:00Z');
    const higher = await fetchStockCandlesWithProvider(
      '^GSPC',
      '4h',
      Date.parse('2026-08-21T12:00:00Z'),
      end,
      10,
      1_000,
    );
    assert.deepEqual(
      higher.candles.map((candle) => [candle.time, candle.volume]),
      [
        [Date.parse('2026-08-21T12:00:00Z'), 3_000],
        [Date.parse('2026-08-21T16:00:00Z'), 4_000],
      ],
    );
    assert.ok(
      requestedSourceEnds[1]! >= Date.parse('2026-08-21T20:30:00Z'),
      'Yahoo source data must extend through the final constituent of the requested 4h key',
    );
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('early-close SIP partial buckets settle at the calendar close and replace whole Yahoo rows', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  const open = Date.parse('2026-11-27T14:30:00Z');
  const close = Date.parse('2026-11-27T18:00:00Z');
  const now = close + ALPACA_SIP_DELAY_MS;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  Date.now = () => now;

  const alpacaBar = (time: number, value: number) => ({
    t: new Date(time).toISOString(),
    o: value,
    h: value + 2,
    l: value - 2,
    c: value + 1,
    v: 10,
  });
  const regularBars = Array.from({ length: 7 }, (_, index) =>
    alpacaBar(open + index * 30 * 60 * 1000, 200 + index),
  );
  const yahooHourlyTimes = Array.from({ length: 4 }, (_, index) => open + index * 60 * 60 * 1000);

  globalThis.fetch = (async (input) => {
    const hostname = new URL(String(input)).hostname;
    if (hostname === 'api.alpaca.markets') {
      return new Response(JSON.stringify([{ date: '2026-11-27', open: '09:30', close: '13:00' }]), {
        status: 200,
      });
    }
    if (hostname === 'data.alpaca.markets') {
      return new Response(
        JSON.stringify({
          bars: [
            alpacaBar(open - 30 * 60 * 1000, 10_000),
            ...regularBars,
            alpacaBar(close, 20_000),
          ],
          next_page_token: null,
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify(
        yahooPayload(
          yahooHourlyTimes.map((time) => time / 1000),
          [1, 2, 3, 4],
        ),
      ),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesForPersistence(
      'UI',
      '4h',
      Date.parse('2026-11-27T12:00:00Z'),
      now,
      100,
      1_000,
    );
    assert.deepEqual(result.providers, ['yahoo', 'alpaca']);
    assert.deepEqual(
      result.candles.map((candle) => candle.time),
      [Date.parse('2026-11-27T12:00:00Z'), Date.parse('2026-11-27T16:00:00Z')],
      'winter/early-close Alpaca keys must exactly replace Yahoo keys',
    );
    assert.deepEqual(result.candles[0], {
      time: Date.parse('2026-11-27T12:00:00Z'),
      open: 200,
      high: 205,
      low: 198,
      close: 204,
      volume: 40,
      sourceProvider: 'alpaca_sip',
    });
    assert.deepEqual(result.candles[1], {
      time: Date.parse('2026-11-27T16:00:00Z'),
      open: 204,
      high: 208,
      low: 202,
      close: 207,
      volume: 30,
      sourceProvider: 'alpaca_sip',
    });
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('aggregateCandles folds 60m bars into 4h buckets', () => {
  const hour = 60 * 60 * 1000;
  const base = Math.floor(1_700_000_000_000 / (4 * hour)) * (4 * hour);
  const bars = [0, 1, 2, 3, 4].map((index) => ({
    time: base + index * hour,
    open: 100 + index,
    high: 110 + index,
    low: 90 - index,
    close: 105 + index,
    volume: 10,
  }));

  const aggregated = aggregateCandles(bars, 4 * hour);
  assert.equal(aggregated.length, 2);
  assert.deepEqual(aggregated[0], {
    time: base,
    open: 100,
    high: 113,
    low: 87,
    close: 108,
    volume: 40,
  });
  assert.deepEqual(aggregated[1], { ...bars[4] });
});

test('clampYahooStart clamps inside the per-interval lookback cap', () => {
  const now = 1_800_000_000_000;
  const safety = 6 * 60 * 60 * 1000;
  assert.equal(clampYahooStart('1m', 0, now, now), now - YAHOO_MAX_REQUEST_SPAN_MS['1m']!);
  assert.equal(clampYahooStart('5m', 0, now, now), now - 60 * DAY + safety);
  assert.equal(clampYahooStart('1h', 0, now, now), now - 730 * DAY + safety);
  // Daily and up are uncapped: the requested start passes through.
  assert.equal(clampYahooStart('1d', 0, now, now), 0);
  assert.equal(clampYahooStart('1d', 1_000_000_000_000, now, now), 1_000_000_000_000);
});

test('clampYahooStart pages through retained 1m history before marking it exhausted', () => {
  const now = 1_800_000_000_000;
  const retainedWindowEnd = now - 21 * DAY;
  assert.equal(
    clampYahooStart('1m', 0, retainedWindowEnd, now),
    retainedWindowEnd - YAHOO_MAX_REQUEST_SPAN_MS['1m']!,
  );

  const expiredWindowEnd = now - 31 * DAY;
  const start = clampYahooStart('1m', 0, expiredWindowEnd, now);
  assert.ok(
    start >= expiredWindowEnd,
    'retention clamp passes the window end so callers return []',
  );
});

test('fetchStockCandles preserves an Alpaca failure when Yahoo cannot cover the range', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  globalThis.fetch = (async () => {
    throw new Error('Alpaca temporarily unavailable');
  }) as typeof fetch;

  try {
    const now = Date.now();
    await assert.rejects(
      fetchStockCandles('AAPL', '15m', now - 365 * DAY, now - 61 * DAY, 10_000, 100),
      /Alpaca temporarily unavailable/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('fetchStockCandlesWithProvider reports retention-clamped Yahoo fallback coverage', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const now = Date.UTC(2026, 7, 7, 12);
  Date.now = () => now;
  const start = now - 35 * DAY;
  const end = now - 28 * DAY - 18 * 60 * 60 * 1000;
  const candleTime = end - 60 * 60 * 1000;
  globalThis.fetch = (async (input) => {
    if (String(input).includes('data.alpaca.markets')) {
      return new Response(JSON.stringify({ message: 'temporary Alpaca rejection' }), {
        status: 403,
      });
    }
    return new Response(JSON.stringify(yahooPayload([Math.floor(candleTime / 1000)], [100])), {
      status: 200,
    });
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesWithProvider('AAPL', '1m', start, end, 10_000, 100);
    assert.equal(result.provider, 'yahoo');
    assert.equal(result.degraded, true);
    assert.equal(result.coverageEnd, end);
    assert.equal(result.coverageStart, now - YAHOO_MAX_LOOKBACK_MS['1m']! + 6 * 60 * 60 * 1000);
    assert.equal(result.candles.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('a bar whose first hours Yahoo no longer keeps is not returned as the rest of it', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const HOUR = 60 * 60 * 1000;
  // 730 days back and six hours in, Yahoo's hourly history starts at 16:37 UTC, inside a session.
  const now = Date.UTC(2026, 11, 23, 10, 37);
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    const from = Number(new URL(String(input)).searchParams.get('period1')) * 1000;
    const hours = [Date.UTC(2024, 11, 23, 14, 30), Date.UTC(2024, 11, 24, 14, 30)]
      .flatMap((open) => Array.from({ length: 7 }, (_, hour) => open + hour * HOUR))
      .filter((time) => time >= from);
    const payload = yahooPayload(
      hours.map((time) => time / 1000),
      hours.map(() => 100),
    );
    return new Response(JSON.stringify(payload), { status: 200 });
  }) as typeof fetch;

  try {
    for (const [interval, keys] of [
      ['4h', ['23 20:00 1000', '24 12:00 2000', '24 16:00 4000', '24 20:00 1000']],
      ['8h', ['24 08:00 2000', '24 16:00 5000']],
      ['12h', ['24 12:00 7000']],
    ] as const) {
      const { candles, coverageStart } = await fetchStockCandlesForPersistence(
        '^GSPC',
        interval,
        now - 900 * DAY,
        now - 720 * DAY,
        10_000,
        1000,
      );
      assert.equal(coverageStart, Date.UTC(2024, 11, 23, 16, 37));
      assert.deepEqual(
        candles.map(
          ({ time, volume }) =>
            `${new Date(time).toISOString().slice(8, 16).replace('T', ' ')} ${volume}`,
        ),
        keys,
        interval,
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('Alpaca coverage distinguishes capped pages from exhausted pages', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const start = Date.UTC(2026, 7, 7, 14, 30);
  const end = start + 10 * 60 * 1000;
  const bar = (minute: number) => ({
    t: new Date(start + minute * 60 * 1000).toISOString(),
    o: 100 + minute,
    h: 102 + minute,
    l: 99 + minute,
    c: 101 + minute,
    v: 500,
  });
  let cappedMode = true;
  let dataCalls = 0;
  globalThis.fetch = withoutDailyHistory((async (input) => {
    const hostname = new URL(String(input)).hostname;
    if (hostname === 'api.alpaca.markets') {
      return new Response(JSON.stringify([{ date: '2026-08-07', open: '09:30', close: '16:00' }]), {
        status: 200,
      });
    }
    dataCalls += 1;
    const payload = cappedMode
      ? dataCalls === 1
        ? { bars: [bar(3), bar(2)], next_page_token: 'older' }
        : { bars: [bar(1)], next_page_token: null }
      : { bars: [bar(2), bar(1)], next_page_token: null };
    return new Response(JSON.stringify(payload), { status: 200 });
  }) as typeof fetch);

  try {
    const capped = await fetchStockCandlesWithProvider('AAPL', '1m', start, end, 2, 100);
    assert.equal(capped.provider, 'alpaca');
    assert.equal(capped.coverageStart, start + 2 * 60 * 1000);
    assert.equal(capped.coverageEnd, end);

    cappedMode = false;
    dataCalls = 0;
    const exhausted = await fetchStockCandlesWithProvider('AAPL', '1m', start, end, 2, 100);
    assert.equal(exhausted.provider, 'alpaca');
    assert.equal(exhausted.coverageStart, start);
    assert.equal(exhausted.coverageEnd, end);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('Alpaca coverage excludes bars discarded after multi-page overshoot', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const start = Date.UTC(2026, 7, 7, 14, 30);
  const end = start + 5 * 60 * 1000;
  const bar = (minute: number) => ({
    t: new Date(start + minute * 60 * 1000).toISOString(),
    o: 100 + minute,
    h: 102 + minute,
    l: 99 + minute,
    c: 101 + minute,
    v: 500,
  });
  const pages = [
    { bars: [bar(4), bar(3)], next_page_token: 'older' },
    { bars: [bar(2), bar(1)], next_page_token: null },
  ];
  let calls = 0;
  globalThis.fetch = withoutDailyHistory((async (input) => {
    if (new URL(String(input)).hostname === 'api.alpaca.markets') {
      return new Response(JSON.stringify([{ date: '2026-08-07', open: '09:30', close: '16:00' }]), {
        status: 200,
      });
    }
    return new Response(JSON.stringify(pages[calls++]!), { status: 200 });
  }) as typeof fetch);

  try {
    const result = await fetchStockCandlesWithProvider('AAPL', '1m', start, end, 3, 100);
    assert.equal(calls, 2);
    assert.deepEqual(
      result.candles.map((candle) => candle.time),
      [start + 2 * 60 * 1000, start + 3 * 60 * 1000, start + 4 * 60 * 1000],
    );
    assert.equal(result.coverageStart, start + 2 * 60 * 1000);
    assert.equal(result.coverageEnd, end);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('fetchStockCandles retries when a Yahoo response body disconnects', async () => {
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  const start = 1_700_000_000_000;
  const end = start + DAY;
  globalThis.fetch = withoutDailyHistory((async () => {
    attempts += 1;
    if (attempts === 1) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => {
          throw new Error('socket closed while reading');
        },
      } as Response;
    }
    return new Response(JSON.stringify(yahooPayload([start / 1000], [100])), { status: 200 });
  }) as typeof fetch);

  try {
    const candles = await fetchStockCandles('^GSPC', '1d', start, end, 10_000, 100);
    assert.equal(candles.length, 1);
    assert.equal(attempts, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('caller abort stops the active provider without retrying or falling back', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  const requestedHosts: string[] = [];

  globalThis.fetch = withoutDailyHistory(((input, init) => {
    requestedHosts.push(new URL(String(input)).hostname);
    const signal = init?.signal;
    return new Promise<Response>((_resolve, reject) => {
      if (!signal) {
        reject(new Error('Expected an upstream abort signal.'));
        return;
      }
      const rejectAbort = () => reject(signal.reason);
      if (signal.aborted) rejectAbort();
      else signal.addEventListener('abort', rejectAbort, { once: true });
    });
  }) as typeof fetch);

  try {
    const controller = new AbortController();
    const now = Date.now();
    const pending = fetchStockCandlesWithProvider(
      'AAPL',
      '1m',
      now - 2 * DAY,
      now - DAY,
      1_000,
      10_000,
      controller.signal,
    );
    controller.abort();

    await assert.rejects(pending, (error) => error instanceof Error && error.name === 'AbortError');
    assert.deepEqual(
      requestedHosts,
      ['api.alpaca.markets'],
      'caller abort must not retry Alpaca or fall back to Yahoo',
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
});

test('supportsAlpacaIntradayHistory matches supported US SIP history intervals', () => {
  assert.equal(supportsAlpacaIntradayHistory('AAPL', '1m'), true);
  assert.equal(supportsAlpacaIntradayHistory('BRK.B', '15m'), true);
  assert.equal(supportsAlpacaIntradayHistory('AAPL', '1d'), true);
  assert.equal(supportsAlpacaIntradayHistory('^GSPC', '1m'), false);
  assert.equal(supportsAlpacaIntradayHistory('000001.SS', '1m'), false);
});

// ---------------------------------------------------------------------------
// Weekly/monthly canonicalization.
//
// Regression coverage for the defect where Yahoo's forming-period row is keyed
// by `regularMarketTime` instead of the period open, so every poll minted a new
// primary key and `upsertCandles` inserted instead of restating. Production had
// accumulated 440 junk rows for APP 1w, which displaced real history entirely.

const utc = (iso: string) => Date.parse(iso);

/**
 * Verbatim tail of the real Yahoo `interval=1wk` response for APP captured on
 * 2026-08-25. Rows 0-2 are settled weeks. The last two are the SAME week: the
 * settled Monday keyed at exchange midnight, plus the live row keyed at
 * `regularMarketTime`. Each matches its daily bar exactly — for a forming week
 * Yahoo emits daily-granularity rows, not a weekly bar.
 */
const YAHOO_APP_WEEKLY_TAIL = [
  {
    time: utc('2026-08-03T04:00:00Z'),
    open: 395.0,
    high: 400.0,
    low: 340.0,
    close: 346.8,
    volume: 30_000_000,
  },
  {
    time: utc('2026-08-10T04:00:00Z'),
    open: 346.0,
    high: 350.0,
    low: 310.0,
    close: 315.44,
    volume: 28_000_000,
  },
  {
    time: utc('2026-08-17T04:00:00Z'),
    open: 315.0,
    high: 319.42,
    low: 298.0,
    close: 305.77,
    volume: 24_000_000,
  },
  // week of 2026-08-24, settled part (Monday)
  {
    time: utc('2026-08-24T04:00:00Z'),
    open: 304.5,
    high: 307.0,
    low: 297.5,
    close: 298.59,
    volume: 4_569_300,
  },
  // week of 2026-08-24, live row keyed by regularMarketTime (Tuesday)
  {
    time: utc('2026-08-25T15:34:31Z'),
    open: 300.06,
    high: 307.18,
    low: 300.0,
    close: 306.41,
    volume: 1_183_345,
  },
];

test('a forming week collapses onto one bar keyed at the period open', () => {
  const canonical = canonicalizePeriodCandles(YAHOO_APP_WEEKLY_TAIL, '1w');

  assert.equal(canonical.length, 4, 'five upstream rows describe four calendar weeks');

  const formingWeek = canonical.at(-1)!;
  assert.equal(
    formingWeek.time,
    utc('2026-08-24T04:00:00Z'),
    'the merged bar keeps the exchange-midnight key, not regularMarketTime',
  );
  // Ground truth from the daily series: Monday open, extremes across both days,
  // latest close, and the two disjoint days' volumes added.
  assert.deepEqual(
    { ...formingWeek },
    {
      time: utc('2026-08-24T04:00:00Z'),
      open: 304.5,
      high: 307.18,
      low: 297.5,
      close: 306.41,
      volume: 5_752_645,
    },
  );
});

test("a month's last quote is dropped once its session is over a week old", () => {
  // FOTB on 2026-12-24, 10:1 on 2026-12-02 and last traded on 2026-12-11. Yahoo's quote has that day's time
  // and close, and the range of 2026-11-30 in the old price. The month's own row holds the day.
  const payload = (
    sessionStart: number,
    rows = [0, 1, 2],
    regularMarketTime: number | undefined = 1797022800,
  ) => {
    const column = (values: number[]) => rows.map((index) => values[index]!);
    return {
      chart: {
        result: [
          {
            meta: {
              exchangeTimezoneName: 'America/New_York',
              regularMarketTime,
              currentTradingPeriod: { regular: { start: sessionStart, end: sessionStart + 23_400 } },
            },
            timestamp: column([1793505600, 1796101200, 1797022800]),
            indicators: {
              quote: [
                {
                  open: column([22.7, 25.001, 254]),
                  high: column([25.852, 27.7418, 258]),
                  low: column([22.7, 24.5, 250]),
                  close: column([25, 24.7, 24.7]),
                  volume: column([6660, 11_830, 98]),
                },
              ],
            },
          },
        ],
        error: null,
      },
    };
  };
  const highs = (...request: Parameters<typeof payload>) =>
    parseYahooCandles(payload(...request), 'FOTB', '1M').map(({ high }) => high);
  const sessionOf = (date: string) => utc(`${date}T14:30:00Z`) / 1000;
  assert.deepEqual(highs(sessionOf('2026-12-24')), [25.852, 27.7418]);
  // Yahoo's month can lack the sessions of its last days.
  assert.deepEqual(highs(sessionOf('2026-12-14')), [25.852, 27.7418, 258]);
  // The quote is all there is of the month.
  assert.deepEqual(highs(sessionOf('2026-12-24'), [0, 1], 1796101200), [25.852, 27.7418]);
  // Without a quote time there is none to look for.
  assert.deepEqual(highs(sessionOf('2026-12-24'), [0, 1], 0), [25.852, 27.7418]);
});

test('repeated polls of a forming week stay at one bar', () => {
  // Each poll returns the settled Monday plus a live row at a fresh clock time.
  let rows = [...YAHOO_APP_WEEKLY_TAIL];
  for (let poll = 1; poll <= 50; poll += 1) {
    rows = [
      ...YAHOO_APP_WEEKLY_TAIL.slice(0, 4),
      {
        time: utc('2026-08-25T15:34:31Z') + poll * 10_000,
        open: 300.06,
        high: 307.18,
        low: 300.0,
        close: 306.41,
        volume: 1_183_345 + poll,
      },
    ];
    assert.equal(
      canonicalizePeriodCandles(rows, '1w').length,
      4,
      `poll ${poll} must not mint a new weekly bar`,
    );
  }
});

test('same-day restatements are not summed into weekly volume', () => {
  // The exact production failure: 400 cumulative snapshots of one Tuesday,
  // volume climbing monotonically. Summing yields 234,927,026 — a 200x
  // inflation — so only the final snapshot may survive.
  const snapshots = Array.from({ length: 400 }, (_, index) => ({
    time: utc('2026-08-25T13:34:05Z') + index * 10_000,
    open: 300.06,
    high: 305.65,
    low: 300.0,
    close: 305.05,
    volume: 168_336 + index * 2_513,
  }));
  const lastVolume = snapshots.at(-1)!.volume;

  const canonical = canonicalizePeriodCandles(snapshots, '1w');

  assert.equal(canonical.length, 1);
  assert.equal(canonical[0]!.volume, lastVolume, 'cumulative snapshots must not accumulate');
  assert.ok(
    canonical[0]!.volume < 2_000_000,
    'a summed result would be two orders of magnitude larger',
  );
});

test('canonicalization is idempotent', () => {
  const once = canonicalizePeriodCandles(YAHOO_APP_WEEKLY_TAIL, '1w');
  assert.deepEqual(canonicalizePeriodCandles(once, '1w'), once);
});

test('weeks anchor to Monday rather than the epoch-relative floor', () => {
  // floor(t / 7d) would bucket by Thursday, since epoch 0 was a Thursday.
  const sunday = {
    time: utc('2026-08-23T04:00:00Z'),
    open: 1,
    high: 2,
    low: 0.5,
    close: 1.5,
    volume: 10,
  };
  const monday = {
    time: utc('2026-08-24T04:00:00Z'),
    open: 2,
    high: 3,
    low: 1.5,
    close: 2.5,
    volume: 20,
  };

  const canonical = canonicalizePeriodCandles([sunday, monday], '1w');

  assert.equal(canonical.length, 2, 'a Sunday and the following Monday are different weeks');
});

test('months collapse on the calendar, not on a fixed 31-day width', () => {
  const rows = [
    { time: utc('2026-02-02T05:00:00Z'), open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { time: utc('2026-02-27T05:00:00Z'), open: 11, high: 15, low: 8, close: 14, volume: 250 },
    { time: utc('2026-03-02T05:00:00Z'), open: 14, high: 16, low: 13, close: 15, volume: 300 },
  ];

  const canonical = canonicalizePeriodCandles(rows, '1M');

  assert.equal(canonical.length, 2);
  assert.deepEqual(
    { ...canonical[0] },
    { time: utc('2026-02-02T05:00:00Z'), open: 10, high: 15, low: 8, close: 14, volume: 350 },
  );
});

// Yahoo keys a period at the exchange's own midnight. East of UTC that is the
// previous UTC day, so UTC grouping split the period: the anchor went to the
// previous UTC week/month and the live row was stored alone at its quote time,
// where the key-move rule then refused every later poll (USDTRY=X 1W froze at
// Monday 01:01 UTC's close on 2026-09-22). The merged bar keeps the anchor's key.
for (const { name, timeZone, interval, anchor, live } of [
  {
    name: 'a London week under BST',
    timeZone: 'Europe/London',
    interval: '1w' as const,
    anchor: '2026-09-20T23:00:00Z',
    live: '2026-09-22T21:31:00Z',
  },
  {
    name: 'a London month under BST',
    timeZone: 'Europe/London',
    interval: '1M' as const,
    anchor: '2026-08-31T23:00:00Z',
    live: '2026-09-22T21:31:00Z',
  },
  {
    name: 'a Tokyo week',
    timeZone: 'Asia/Tokyo',
    interval: '1w' as const,
    anchor: '2026-09-13T15:00:00Z',
    live: '2026-09-18T06:45:00Z',
  },
]) {
  test(`${name} merges its live row into the anchor's period`, () => {
    const rows = [
      { time: utc(anchor), open: 10, high: 12, low: 9, close: 11, volume: 100 },
      { time: utc(live), open: 11, high: 14, low: 8, close: 13, volume: 40 },
    ];
    assert.equal(canonicalizePeriodCandles(rows, interval).length, 2, 'the UTC split being fixed');
    const canonical = canonicalizePeriodCandles(rows, interval, [], timeZone);
    assert.deepEqual(
      canonical.map((candle) => ({ ...candle })),
      [{ time: utc(anchor), open: 10, high: 14, low: 8, close: 13, volume: 140 }],
    );
    assert.deepEqual(canonicalizePeriodCandles(canonical, interval, [], timeZone), canonical);
  });
}

test('exchange-local grouping leaves New York and winter London periods unchanged', () => {
  const newYork = [
    { time: utc('2026-09-21T04:00:00Z'), open: 680, high: 753, low: 679, close: 741, volume: 48 },
    { time: utc('2026-09-22T20:00:00Z'), open: 731, high: 757, low: 730, close: 736, volume: 27 },
  ];
  assert.deepEqual(
    canonicalizePeriodCandles(newYork, '1w', [], 'America/New_York'),
    canonicalizePeriodCandles(newYork, '1w'),
  );
  // London in winter is UTC: its Monday anchor is already the UTC week open.
  const londonWinter = [
    { time: utc('2026-01-12T00:00:00Z'), open: 1, high: 2, low: 0.5, close: 1.5, volume: 0 },
    { time: utc('2026-01-13T21:00:00Z'), open: 1.5, high: 2.5, low: 1, close: 2, volume: 0 },
  ];
  assert.equal(
    canonicalizePeriodCandles(londonWinter, '1w', [], 'Europe/London')[0].time,
    utc('2026-01-12T00:00:00Z'),
  );
});

for (const { interval, keys } of [
  {
    interval: '1w' as const,
    keys: ['2026-03-23T00:00:00Z', '2026-03-29T23:00:00Z', '2026-04-05T23:00:00Z'],
  },
  {
    interval: '1M' as const,
    keys: ['2026-03-01T00:00:00Z', '2026-03-31T23:00:00Z', '2026-04-30T23:00:00Z'],
  },
]) {
  test(`${interval} London periods that share a UTC period at the spring switch fold into one`, () => {
    // Yahoo EURUSD=X keys: the last GMT period and the first BST period land in one
    // UTC period, and the lake's period index allows one row per UTC period.
    const rows = keys.map((key, index) => ({
      time: utc(key),
      open: 10 + index,
      high: 12 + index,
      low: 9 + index,
      close: 11 + index,
      volume: 100,
    }));
    const london = canonicalizePeriodCandles(rows, interval, [], 'Europe/London');
    assert.deepEqual(
      london.map((candle) => candle.time),
      [utc(keys[0]), utc(keys[2])],
    );
    assert.deepEqual(london, canonicalizePeriodCandles(rows, interval));
  });
}

test('restatements of one exchange day across UTC midnight are not summed', () => {
  // Monday 00:30 and 11:00 in London under BST: one trading day, two UTC days.
  const early = {
    time: utc('2026-09-20T23:30:00Z'),
    open: 1,
    high: 2,
    low: 1,
    close: 2,
    volume: 10,
  };
  const later = {
    time: utc('2026-09-21T10:00:00Z'),
    open: 1,
    high: 3,
    low: 1,
    close: 3,
    volume: 25,
  };
  // The fetch passes every provider timestamp as a period anchor, as here.
  const [candle] = canonicalizePeriodCandles(
    [early, later],
    '1w',
    [early.time, later.time],
    'Europe/London',
  );
  assert.equal(candle.volume, 25);
  assert.equal(candle.time, early.time);
});

test('an unresolvable exchange time zone falls back to UTC', () => {
  assert.equal(resolveExchangeTimeZone('Europe/London'), 'Europe/London');
  assert.equal(resolveExchangeTimeZone('Not/AZone'), 'UTC');
  assert.equal(resolveExchangeTimeZone(undefined), 'UTC');
  assert.equal(resolveExchangeTimeZone(''), 'UTC');
});

for (const { interval, anchor, live } of [
  { interval: '1w' as const, anchor: '2026-09-07T04:00:00Z', live: '2026-09-08T15:30:00Z' },
  { interval: '1M' as const, anchor: '2026-09-01T04:00:00Z', live: '2026-09-01T15:30:00Z' },
]) {
  test(`${interval} keeps a null-OHLC provider anchor while the live price advances`, async () => {
    const originalFetch = globalThis.fetch;
    const originalNow = Date.now;
    const anchorTime = utc(anchor);
    const liveTime = utc(live);
    let poll = 0;
    Date.now = () => liveTime + poll * 60_000;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                timestamp: [anchorTime / 1_000, (liveTime + poll * 60_000) / 1_000],
                indicators: {
                  quote: [
                    {
                      open: [null, 300],
                      high: [null, 310 + poll],
                      low: [null, 295],
                      close: [null, 305 + poll],
                      volume: [null, 1_000 + poll],
                    },
                  ],
                },
              },
            ],
            error: null,
          },
        }),
        { status: 200 },
      )) as typeof fetch;
    try {
      for (poll = 0; poll < 2; poll += 1) {
        const result = await fetchStockCandlesForPersistence(
          'APP',
          interval,
          anchorTime - 4 * 60 * 60_000,
          Date.now(),
          8,
          1_000,
        );
        assert.deepEqual(result.candles, [
          {
            time: anchorTime,
            open: 300,
            high: 310 + poll,
            low: 295,
            close: 305 + poll,
            volume: 1_000 + poll,
            sourceProvider: 'yahoo',
          },
        ]);
      }
    } finally {
      globalThis.fetch = originalFetch;
      Date.now = originalNow;
    }
  });
}

test('a calendar-period fetch ignores malformed timestamps on null-OHLC rows', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const liveTime = utc('2026-09-08T15:30:00Z');
  Date.now = () => liveTime;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: [null, 0, -1, 'invalid', Number.MAX_VALUE, liveTime / 1_000],
              indicators: {
                quote: [
                  {
                    open: [null, null, null, null, null, 300],
                    high: [null, null, null, null, null, 310],
                    low: [null, null, null, null, null, 295],
                    close: [null, null, null, null, null, 305],
                    volume: [null, null, null, null, null, 1_000],
                  },
                ],
              },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    )) as typeof fetch;
  try {
    const result = await fetchStockCandlesForPersistence(
      'APP',
      '1w',
      utc('2026-09-07T00:00:00Z'),
      liveTime,
      8,
      1_000,
    );
    assert.deepEqual(result.candles, [
      {
        time: liveTime,
        open: 300,
        high: 310,
        low: 295,
        close: 305,
        volume: 1_000,
        sourceProvider: 'yahoo',
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('a calendar-period fetch keeps Yahoo live rows newer than its frozen request cutoff', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const monday = utc('2026-08-24T04:00:00Z');
  const requestedAt = utc('2026-08-25T15:34:30Z');
  const liveTime = requestedAt + 8_000;
  Date.now = () => requestedAt;
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    assert.equal(url.searchParams.get('interval'), '1wk');
    assert.equal(Number(url.searchParams.get('period2')) * 1_000, requestedAt);
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              timestamp: [monday / 1_000, liveTime / 1_000],
              indicators: {
                quote: [
                  {
                    open: [304.5, 300.06],
                    high: [307, 309.9],
                    low: [297.5, 300],
                    close: [298.59, 309.08],
                    volume: [4_579_500, 3_147_737],
                  },
                ],
              },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesForPersistence(
      'APP',
      '1w',
      utc('2026-08-24T00:00:00Z'),
      requestedAt,
      8,
      1_000,
    );
    assert.deepEqual(result.candles, [
      {
        time: monday,
        open: 304.5,
        high: 309.9,
        low: 297.5,
        close: 309.08,
        volume: 7_727_237,
        sourceProvider: 'yahoo',
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('a London calendar-period fetch merges the live row into its week', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const anchor = utc('2026-09-20T23:00:00Z');
  const liveTime = utc('2026-09-22T21:31:00Z');
  Date.now = () => liveTime + 5_000;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: { exchangeTimezoneName: 'Europe/London' },
              timestamp: [anchor / 1_000, liveTime / 1_000],
              indicators: {
                quote: [
                  {
                    open: [48.7785, 48.8099],
                    high: [48.8416, 48.8198],
                    low: [48.7489, 48.7037],
                    close: [48.8073, 48.7505],
                    volume: [0, 0],
                  },
                ],
              },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    )) as typeof fetch;

  try {
    const result = await fetchStockCandlesForPersistence(
      'USDTRY=X',
      '1w',
      utc('2026-09-14T00:00:00Z'),
      liveTime + 5_000,
      8,
      1_000,
    );
    assert.deepEqual(result.candles, [
      {
        time: anchor,
        open: 48.7785,
        high: 48.8416,
        low: 48.7037,
        close: 48.7505,
        volume: 0,
        sourceProvider: 'yahoo',
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

/**
 * Real Yahoo `interval=1wk` responses captured on 2026-10-19 (WMT to period2 2016-01-23 05:00Z,
 * IBM to 1970-01-20 05:00Z). A `period1` whose UTC date lies from Jan 1 up to the year's first
 * Monday gets every row keyed on Jan 1's weekday, each a seven-day aggregate from that day; any
 * other `period1` gets Monday weeks.
 */
const WEEKS_ANCHORED_ON_JAN_1 = {
  WMT: {
    timestamp: [1451624400, 1452229200, 1452834000, 1453438800],
    open: [20.166667938232422, 21.69333267211914, 20.516666412353516, 20.81333351135254],
    high: [21.74333381652832, 21.803333282470703, 20.933332443237305, 21.086666107177734],
    low: [20.1200008392334, 20.606666564941406, 20.066667556762695, 20.709999084472656],
    close: [21.676666259765625, 21.020000457763672, 20.626667022705078, 20.89666748046875],
    volume: [204929400, 207834600, 173052000, 27592500],
  },
  IBM: {
    timestamp: [18000, 622800, 1227600],
    open: [17.42351722717285, 17.626672744750977, 17.925430297851562],
    high: [17.638622283935547, 17.973230361938477, 18.49904441833496],
    low: [17.39961814880371, 17.56692123413086, 16.491395950317383],
    close: [17.626672744750977, 17.865678787231445, 17.041109085083008],
    volume: [1763556, 2939260, 4322072],
  },
};
const MONDAY_WEEKS = {
  WMT: {
    timestamp: [1451278800, 1451883600, 1452488400, 1453093200],
    open: [20.19333267211914, 20.166667938232422, 21.253332138061523, 20.75],
    high: [20.623332977294922, 21.803333282470703, 21.57666778564453, 21.086666107177734],
    low: [20.166667938232422, 20.1200008392334, 20.420000076293945, 20.066667556762695],
    close: [20.433332443237305, 21.18000030517578, 20.643333435058594, 20.89666748046875],
    volume: [76791300, 258233100, 200054100, 155121300],
  },
  IBM: {
    timestamp: [363600, 968400, 1573200],
    open: [17.495220184326172, 17.638622283935547, 16.97538185119629],
    high: [17.710325241088867, 18.49904441833496, 17.06501007080078],
    low: [17.495220184326172, 17.578872680664062, 16.491395950317383],
    close: [17.638622283935547, 17.674474716186523, 17.041109085083008],
    volume: [2786544, 3370212, 2537596],
  },
};

const isBeforeFirstMondayOfYear = (period1: number): boolean => {
  const date = new Date(period1 * 1000);
  const january1 = Date.UTC(date.getUTCFullYear(), 0, 1);
  const firstMonday = january1 + ((8 - new Date(january1).getUTCDay()) % 7) * DAY;
  return period1 * 1000 < firstMonday;
};

const weeklyPayload = ({ timestamp, ...quote }: (typeof MONDAY_WEEKS)['WMT']) => ({
  chart: {
    result: [
      { meta: { exchangeTimezoneName: 'America/New_York' }, timestamp, indicators: { quote: [quote] } },
    ],
    error: null,
  },
});

for (const { symbol, startTime, endTime, period1 } of [
  {
    symbol: 'WMT' as const,
    startTime: utc('2016-01-01T05:00:00Z'),
    endTime: utc('2016-01-18T05:00:00Z'),
    period1: utc('2015-12-28T00:00:00Z') / 1000,
  },
  // A listing older than 1970 starts its oldest page at the clamp floor; period1=0 is a Thursday.
  {
    symbol: 'IBM' as const,
    startTime: 1,
    endTime: utc('1970-01-19T05:00:00Z'),
    period1: utc('1970-01-05T00:00:00Z') / 1000,
  },
]) {
  test(`a ${symbol} 1w fetch from ${new Date(startTime).toISOString()} stores Monday weeks`, async () => {
    const originalFetch = globalThis.fetch;
    const requested: number[] = [];
    globalThis.fetch = (async (input) => {
      const requestedPeriod1 = Number(new URL(String(input)).searchParams.get('period1'));
      requested.push(requestedPeriod1);
      const rows = isBeforeFirstMondayOfYear(requestedPeriod1)
        ? WEEKS_ANCHORED_ON_JAN_1[symbol]
        : MONDAY_WEEKS[symbol];
      return new Response(JSON.stringify(weeklyPayload(rows)), { status: 200 });
    }) as typeof fetch;

    try {
      const result = await fetchStockCandlesWithProvider(symbol, '1w', startTime, endTime, 8, 1_000);
      assert.deepEqual(requested, [period1]);
      const mondays = MONDAY_WEEKS[symbol];
      const stored = mondays.timestamp
        .map((time, index) => ({
          time: time * 1000,
          open: mondays.open[index],
          high: mondays.high[index],
          low: mondays.low[index],
          close: mondays.close[index],
          volume: mondays.volume[index],
          sourceProvider: 'yahoo',
        }))
        .filter((candle) => candle.time >= startTime && candle.time <= endTime);
      assert.equal(stored.length, 3);
      assert.deepEqual(result.candles, stored);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}

test('only a 1wk request moves period1, to the UTC Monday at or before the start', async () => {
  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    requested.push(`${url.searchParams.get('interval')} ${url.searchParams.get('period1')}`);
    return new Response(JSON.stringify(yahooPayload([], [])), { status: 200 });
  }) as typeof fetch;

  const seconds = (iso: string) => String(utc(iso) / 1000);
  try {
    for (const [symbol, interval, startTime] of [
      // New York midnight of Friday 2026-01-02.
      ['WMT', '1w', utc('2026-01-02T05:00:00Z')],
      // Tokyo midnight of Monday 2026-01-05 is still Sunday 2026-01-04 in UTC.
      ['^N225', '1w', utc('2026-01-04T15:00:00Z')],
      ['WMT', '1w', utc('2026-01-05T00:00:00Z')],
      ['WMT', '1w', utc('2026-03-11T04:00:00Z')],
      ['IBM', '1w', 1],
      ['WMT', '1M', utc('2026-01-02T05:00:00Z')],
      ['^GSPC', '1d', utc('2026-01-02T05:00:00Z')],
      ['^GSPC', '1d', 1],
    ] as const) {
      await fetchStockCandlesWithProvider(symbol, interval, startTime, startTime + 30 * DAY, 8, 1_000);
    }
    assert.deepEqual(requested, [
      `1wk ${seconds('2025-12-29T00:00:00Z')}`,
      `1wk ${seconds('2025-12-29T00:00:00Z')}`,
      `1wk ${seconds('2026-01-05T00:00:00Z')}`,
      `1wk ${seconds('2026-03-09T00:00:00Z')}`,
      `1wk ${seconds('1970-01-05T00:00:00Z')}`,
      `1mo ${seconds('2026-01-02T05:00:00Z')}`,
      `1d ${seconds('2026-01-02T05:00:00Z')}`,
      '1d 0',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/**
 * Verbatim Yahoo responses for ABBV captured 2026-10-19. Yahoo grids a 1wk response from the later
 * of `period1` and the first trade (Wed 2013-01-02, in 2013's year-start partial week), so every
 * `period1` up to it gets Tuesday rows keyed at Jan 1, a Monday one included: the 2013-01-01 row is
 * Wed 01-02..Mon 01-07. From 2013-01-07 on it gets Monday rows. The 1d payload holds the listing
 * days 01-02..01-07.
 */
const ABBV_LISTING = JSON.parse(
  readFileSync(new URL('./fixtures/yahoo-1wk-abbv-listing-2026-10-19.json', import.meta.url), 'utf8'),
) as { capturedAt: string; payloads: Record<string, { body: unknown }> };
const ABBV_FIRST_TRADE = utc('2013-01-02T14:30:00Z');

const fetchAbbvWeeks = async (
  startTime: number,
  endTime: number,
  now = utc(ABBV_LISTING.capturedAt),
): Promise<{
  requests: string[];
  candles: { time: string; open: number; high: number; low: number; close: number; volume: number }[];
}> => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalKey = process.env.ALPACA_API_KEY;
  const originalSecret = process.env.ALPACA_SECRET_KEY;
  delete process.env.ALPACA_API_KEY;
  delete process.env.ALPACA_SECRET_KEY;
  const requests: string[] = [];
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    const interval = url.searchParams.get('interval');
    const period1 = Number(url.searchParams.get('period1')) * 1_000;
    requests.push(`${interval} ${new Date(period1).toISOString()}`);
    const payload =
      interval === '1d'
        ? 'abbvListingDays'
        : interval === '1wk'
          ? Math.max(period1, ABBV_FIRST_TRADE) < utc('2013-01-07T00:00:00Z')
            ? 'abbvTuesdayAnchored'
            : 'abbvMonday'
          : assert.fail(`unexpected ${url}`);
    return new Response(JSON.stringify(ABBV_LISTING.payloads[payload].body), { status: 200 });
  }) as typeof fetch;
  try {
    const result = await fetchStockCandlesForPersistence('ABBV', '1w', startTime, endTime, 100, 1_000);
    return {
      requests,
      candles: result.candles.map(({ time, open, high, low, close, volume }) => ({
        time: new Date(time).toISOString(),
        open,
        high,
        low,
        close,
        volume,
      })),
    };
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = originalKey;
    if (originalSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = originalSecret;
  }
};

/** ABBV's listing week, Wed 2013-01-02..Fri 01-04 from its daily bars, keyed like DHY's 1998-07-27. */
const ABBV_LISTING_WEEK = {
  time: '2012-12-31T05:00:00.000Z',
  open: 34.91999816894531,
  high: 35.400001525878906,
  low: 34.099998474121094,
  close: 34.38999938964844,
  volume: 51_879_300,
};

test('a listing that starts in the year-start partial week gets Monday weeks and its own listing week', async () => {
  const result = await fetchAbbvWeeks(utc('2012-12-31T05:00:00Z'), utc('2013-01-28T05:00:00Z'));
  assert.deepEqual(result.requests, [
    '1wk 2012-12-31T00:00:00.000Z',
    '1wk 2013-01-07T00:00:00.000Z',
    '1d 2012-12-31T05:00:00.000Z',
  ]);
  assert.deepEqual(result.candles, [
    ABBV_LISTING_WEEK,
    {
      time: '2013-01-07T05:00:00.000Z',
      open: 34.150001525878906,
      high: 35.45000076293945,
      low: 33.33000183105469,
      close: 33.849998474121094,
      volume: 81_410_400,
    },
    {
      time: '2013-01-14T05:00:00.000Z',
      open: 34.0099983215332,
      high: 37.31999969482422,
      low: 33.709999084472656,
      close: 37.31999969482422,
      volume: 73_404_800,
    },
    {
      time: '2013-01-21T05:00:00.000Z',
      open: 36.97999954223633,
      high: 38.52000045776367,
      low: 35.93000030517578,
      close: 37.599998474121094,
      volume: 47_053_000,
    },
    {
      time: '2013-01-28T05:00:00.000Z',
      open: 37.650001525878906,
      high: 37.869998931884766,
      low: 36.25,
      close: 37.18000030517578,
      volume: 47_068_600,
    },
  ]);
});

test('a weekly fetch from the first Monday after a year-start listing is one request', async () => {
  const result = await fetchAbbvWeeks(utc('2013-01-07T05:00:00Z'), utc('2013-01-14T05:00:00Z'));
  assert.deepEqual(result.requests, ['1wk 2013-01-07T00:00:00.000Z']);
  assert.deepEqual(
    result.candles.map(({ time, close }) => ({ time, close })),
    [
      { time: '2013-01-07T05:00:00.000Z', close: 33.849998474121094 },
      { time: '2013-01-14T05:00:00.000Z', close: 37.31999969482422 },
    ],
  );
});

test('a forming year-start listing week comes from its daily bars alone', async () => {
  const now = utc('2013-01-04T21:00:00Z');
  assert.deepEqual(await fetchAbbvWeeks(1, now, now), {
    requests: ['1wk 1970-01-05T00:00:00.000Z', '1d 2012-12-31T05:00:00.000Z'],
    candles: [ABBV_LISTING_WEEK],
  });
});

test('forex, commodity and bond symbols pass the Yahoo pattern', () => {
  for (const symbol of ['EURUSD=X', 'GC=F', 'ZN=F', 'CL=F', '6E=F', 'DX-Y.NYB', '^TNX']) {
    assert.equal(
      YAHOO_SYMBOL_PATTERN.test(symbol),
      true,
      `${symbol} must reach the Yahoo upstream`,
    );
  }
  // The class stays deliberately narrow -- it goes straight into a URL path.
  for (const rejected of ['EUR USD=X', 'GC=F;rm', '../etc/passwd', 'a=b']) {
    assert.equal(YAHOO_SYMBOL_PATTERN.test(rejected), false, `${rejected} must be rejected`);
  }
});

test('Alpaca is never asked for a non-equity symbol', () => {
  // Alpaca has no forex OHLC, no futures endpoint and no historical fixed income, so every
  // symbol in the new asset classes must resolve to Yahoo. STOCK_SYMBOL_PATTERN is what
  // enforces this; this test exists so widening it later cannot silently break the routing.
  const previousKey = process.env.ALPACA_API_KEY;
  const previousSecret = process.env.ALPACA_SECRET_KEY;
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  try {
    for (const symbol of ['EURUSD=X', 'GC=F', 'ZN=F', '^TNX', 'DX-Y.NYB']) {
      assert.equal(
        supportsAlpacaIntradayHistory(symbol, '1d'),
        false,
        `${symbol} must not be routed to Alpaca`,
      );
      assert.equal(getStockProviderMode(symbol, '1d'), 'yahoo', `${symbol} must resolve to Yahoo`);
      assert.equal(getStockProviderMode(symbol, '1h'), 'yahoo', `${symbol} must resolve to Yahoo`);
    }
    // Equities are unaffected: they still prefer Alpaca when credentials are present.
    assert.equal(supportsAlpacaIntradayHistory('AAPL', '1d'), true);
  } finally {
    if (previousKey === undefined) delete process.env.ALPACA_API_KEY;
    else process.env.ALPACA_API_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.ALPACA_SECRET_KEY;
    else process.env.ALPACA_SECRET_KEY = previousSecret;
  }
});

// A production-shaped US daily prefix: Yahoo keys these at the 09:30 New York open,
// which is 13:30Z while EDT is in force.
const usDailyRows = [
  {
    time: Date.parse('2026-08-31T13:30:00Z'),
    open: 136.79,
    high: 137.94,
    low: 135.62,
    close: 137.37,
    volume: 4_146_600,
  },
  {
    time: Date.parse('2026-09-01T13:30:00Z'),
    open: 136.5,
    high: 139.28,
    low: 134.9,
    close: 138.08,
    volume: 4_288_600,
  },
];

test('a daily live-quote row is re-keyed onto the session phase, not dropped', () => {
  // VST, 3 minutes into the 2026-09-02 session: the forming day arrives keyed by the live
  // trade clock. Dropping it would leave the chart with no current-day candle at all.
  const liveQuoteTime = Date.parse('2026-09-02T13:33:12Z');
  const forming = {
    time: liveQuoteTime,
    open: 137.82,
    high: 138.15,
    low: 136.99,
    close: 137.65,
    volume: 141_260,
  };

  const sessionStart = Date.parse('2026-09-02T13:30:00Z');
  assert.deepEqual(
    realignYahooDailyLiveQuote(
      [...usDailyRows, forming],
      liveQuoteTime / 1000,
      sessionStart / 1000,
    ),
    [...usDailyRows, { ...forming, time: sessionStart }],
  );
});

test('a daily live-quote row keyed at the close merges into the settled bar for its day', () => {
  // The `2026-08-24T20:00:00Z` twin observed on SPY, NVDA, AAPL and nine other symbols.
  const liveQuoteTime = Date.parse('2026-09-01T20:00:01Z');
  const closingSnapshot = {
    time: liveQuoteTime,
    open: 136.5,
    high: 139.4,
    low: 134.9,
    close: 138.11,
    volume: 4_301_587,
  };

  assert.deepEqual(
    realignYahooDailyLiveQuote(
      [...usDailyRows, closingSnapshot],
      liveQuoteTime / 1000,
      Date.parse('2026-09-01T13:30:00Z') / 1000,
    ),
    [
      usDailyRows[0]!,
      {
        time: Date.parse('2026-09-01T13:30:00Z'),
        open: 136.5,
        high: 139.4,
        low: 134.9,
        close: 138.11,
        volume: 4_301_587,
      },
    ],
    'one cumulative session observed twice: volume is the later reading, never the sum',
  );
});

test('an exact-open daily live snapshot merges instead of leaving a duplicate key', () => {
  const sessionStart = Date.parse('2026-09-02T13:30:00Z');
  const settled = {
    time: sessionStart,
    open: 137.82,
    high: 138.15,
    low: 136.99,
    close: 137.65,
    volume: 141_260,
  };
  const live = {
    time: sessionStart,
    open: 137.9,
    high: 141.96,
    low: 136.8,
    close: 141.31,
    volume: 4_301_587,
  };

  assert.deepEqual(
    realignYahooDailyLiveQuote(
      [...usDailyRows, settled, live],
      sessionStart / 1000,
      sessionStart / 1000,
    ),
    [
      ...usDailyRows,
      {
        time: sessionStart,
        open: settled.open,
        high: live.high,
        low: live.low,
        close: live.close,
        volume: live.volume,
      },
    ],
  );
});

test('daily realignment leaves legitimate rows alone', () => {
  const onPhaseTime = Date.parse('2026-09-02T13:30:00Z');
  const onPhase = {
    time: onPhaseTime,
    open: 137.82,
    high: 141.96,
    low: 136.99,
    close: 141.31,
    volume: 961_198,
  };
  const rows = [...usDailyRows, onPhase];
  assert.deepEqual(
    realignYahooDailyLiveQuote(rows, onPhaseTime / 1000, onPhaseTime / 1000),
    rows,
    'a forming row already on phase is untouched even though it is the live quote',
  );
  assert.deepEqual(
    realignYahooDailyLiveQuote(
      [...usDailyRows, { ...onPhase, time: onPhaseTime + 4_242 }],
      undefined,
      onPhaseTime / 1000,
    ),
    [...usDailyRows, { ...onPhase, time: onPhaseTime + 4_242 }],
    'without the metadata clock nothing is proven, so nothing moves',
  );
  assert.deepEqual(
    realignYahooDailyLiveQuote([usDailyRows[0]!], usDailyRows[0]!.time / 1000),
    [usDailyRows[0]!],
    'a single row has no settled neighbour to read a phase from',
  );
});

test('daily realignment does not assume a New York session', () => {
  // EURUSD=X reaches the same Yahoo upstream through the same lake, and its daily bars sit
  // at 21:00Z. Re-keying those onto 13:30Z would rewrite every forex series.
  const fxRows = [
    {
      time: Date.parse('2026-08-31T21:00:00Z'),
      open: 1.16,
      high: 1.165,
      low: 1.158,
      close: 1.162,
      volume: 0,
    },
    {
      time: Date.parse('2026-09-01T21:00:00Z'),
      open: 1.162,
      high: 1.168,
      low: 1.16,
      close: 1.166,
      volume: 0,
    },
  ];
  const liveQuoteTime = Date.parse('2026-09-02T14:18:32Z');
  const forming = {
    time: liveQuoteTime,
    open: 1.166,
    high: 1.171,
    low: 1.164,
    close: 1.17,
    volume: 0,
  };

  // 14:18Z is inside the bar that opened at 21:00Z the previous evening, so the phase read
  // out of the data lands the live row on 2026-09-01 -- exactly where a 13:30Z assumption
  // would have wrongly minted a separate 2026-09-02 bar.
  const sessionStart = Date.parse('2026-09-01T21:00:00Z');
  assert.deepEqual(
    realignYahooDailyLiveQuote([...fxRows, forming], liveQuoteTime / 1000, sessionStart / 1000),
    [
      fxRows[0]!,
      {
        time: sessionStart,
        open: 1.162,
        high: 1.171,
        low: 1.16,
        close: 1.17,
        volume: 0,
      },
    ],
  );
});

test('daily realignment follows explicit session start through both DST transitions', () => {
  const cases = [
    {
      prior: '2026-03-06T14:30:00Z',
      session: '2026-03-09T13:30:00Z',
      quote: '2026-03-09T17:12:03Z',
    },
    {
      prior: '2026-10-30T13:30:00Z',
      session: '2026-11-02T14:30:00Z',
      quote: '2026-11-02T18:12:03Z',
    },
  ];

  for (const value of cases) {
    const prior = {
      time: Date.parse(value.prior),
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      volume: 10,
    };
    const sessionStart = Date.parse(value.session);
    const liveQuoteTime = Date.parse(value.quote);
    const forming = { ...prior, time: liveQuoteTime, close: 103, volume: 30 };

    assert.deepEqual(
      realignYahooDailyLiveQuote([prior, forming], liveQuoteTime / 1000, sessionStart / 1000),
      [prior, { ...forming, time: sessionStart }],
    );
  }
});

test('daily realignment canonicalizes a lone row only with safe session metadata', () => {
  const liveQuoteTime = Date.parse('2026-11-02T18:12:03Z');
  const sessionStart = Date.parse('2026-11-02T14:30:00Z');
  const forming = {
    time: liveQuoteTime,
    open: 102,
    high: 104,
    low: 101,
    close: 103,
    volume: 30,
  };

  assert.deepEqual(
    realignYahooDailyLiveQuote([forming], liveQuoteTime / 1000, sessionStart / 1000),
    [{ ...forming, time: sessionStart }],
  );
  assert.deepEqual(
    realignYahooDailyLiveQuote([forming], liveQuoteTime / 1000),
    [forming],
    'missing session metadata must fail closed',
  );
  assert.deepEqual(
    realignYahooDailyLiveQuote([forming], liveQuoteTime / 1000, (liveQuoteTime + DAY) / 1000),
    [],
    'a quote row from before the current period has no provable key without a New York open',
  );
});

test('daily realignment leaves the first bar of a new DST regime alone', () => {
  // 2026-11-01 ends EDT, so the 2026-11-02 session opens at 14:30Z rather than 13:30Z.
  // That is a real hour-wide phase change, and it is only safe to ignore because the row
  // is not keyed at the live quote clock.
  const beforeSwitch = [
    {
      time: Date.parse('2026-10-29T13:30:00Z'),
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      volume: 10,
    },
    {
      time: Date.parse('2026-10-30T13:30:00Z'),
      open: 101,
      high: 103,
      low: 100,
      close: 102,
      volume: 20,
    },
  ];
  const firstEstBar = {
    time: Date.parse('2026-11-02T14:30:00Z'),
    open: 102,
    high: 104,
    low: 101,
    close: 103,
    volume: 30,
  };
  const rows = [...beforeSwitch, firstEstBar];

  assert.deepEqual(
    realignYahooDailyLiveQuote(
      rows,
      Date.parse('2026-11-02T18:12:03Z') / 1000,
      firstEstBar.time / 1000,
    ),
    rows,
    'the standard-time open is an hour off the previous phase but is not the quote clock',
  );
});

test('parseYahooCandles realigns a daily live-quote row through the interval fork', () => {
  const sessionOpen = Date.parse('2026-09-01T13:30:00Z') / 1000;
  const currentSessionOpen = Date.parse('2026-09-02T13:30:00Z') / 1000;
  const liveQuote = Date.parse('2026-09-02T13:33:12Z') / 1000;
  const base = yahooPayload([sessionOpen, liveQuote], [136.5, 137.65]);
  const payload = {
    chart: {
      ...base.chart,
      result: [
        {
          ...base.chart.result[0]!,
          meta: {
            regularMarketTime: liveQuote,
            currentTradingPeriod: { regular: { start: currentSessionOpen } },
          },
        },
      ],
    },
  };

  const candles = parseYahooCandles(payload, 'VST', '1d');
  assert.deepEqual(
    candles.map((candle) => candle.time),
    [Date.parse('2026-09-01T13:30:00Z'), Date.parse('2026-09-02T13:30:00Z')],
  );
});

type DailyRow = [string, number, number, number, number, number];

/** A `1d` chart payload in the shape Yahoo serves it, rows given as ISO keys. */
const dailyChart = (
  meta: {
    regularMarketTime: string;
    regularStart: string;
    regularEnd: string;
    exchangeTimezoneName: string;
  },
  rows: readonly DailyRow[],
) => ({
  chart: {
    result: [
      {
        meta: {
          regularMarketTime: Date.parse(meta.regularMarketTime) / 1000,
          exchangeTimezoneName: meta.exchangeTimezoneName,
          currentTradingPeriod: {
            regular: {
              start: Date.parse(meta.regularStart) / 1000,
              end: Date.parse(meta.regularEnd) / 1000,
            },
          },
        },
        timestamp: rows.map(([iso]) => Date.parse(iso) / 1000),
        indicators: {
          quote: [
            {
              open: rows.map((row) => row[1]),
              high: rows.map((row) => row[2]),
              low: rows.map((row) => row[3]),
              close: rows.map((row) => row[4]),
              volume: rows.map((row) => row[5]),
            },
          ],
        },
      },
    ],
    error: null,
  },
});

const isoKeys = (candles: readonly { time: number }[]): string[] =>
  candles.map((candle) => new Date(candle.time).toISOString());

test("a thin name's last-print rollup is keyed at its own session open, not beside it", () => {
  // AFJKR as Yahoo served it on 2026-09-28 (period 09-28): one row keyed at the 09-24 last
  // print, whatever the window. Every sweep since wrote it beside the real 09-24T13:30Z bar.
  const candles = parseYahooCandles(
    dailyChart(
      {
        regularMarketTime: '2026-09-24T20:00:00Z',
        regularStart: '2026-09-28T13:30:00Z',
        regularEnd: '2026-09-28T20:00:00Z',
        exchangeTimezoneName: 'America/New_York',
      },
      [
        [
          '2026-09-24T20:00:00Z',
          0.08699999749660492,
          0.08699999749660492,
          0.08699999749660492,
          0.08699999749660492,
          1010,
        ],
      ],
    ),
    'AFJKR',
    '1d',
  );

  assert.deepEqual(candles, [
    {
      time: Date.parse('2026-09-24T13:30:00Z'),
      open: 0.08699999749660492,
      high: 0.08699999749660492,
      low: 0.08699999749660492,
      close: 0.08699999749660492,
      volume: 1010,
    },
  ]);
});

test('a New York quote row the period has rolled past is keyed at its own session open', () => {
  // AAPL's 2026-09-08 closing snapshot as the production twin holds it, served after the
  // period moved to 09-09, beside the 09-04 session.
  const previous: DailyRow = ['2026-09-04T13:30:00Z', 328.305, 328.93, 317.86, 319.97, 39788274];
  const closing: DailyRow = [
    '2026-09-08T20:00:01Z',
    317.119995117188,
    320.700012207031,
    314.920013427734,
    316.220001220703,
    35028027,
  ];
  const meta = {
    regularMarketTime: '2026-09-08T20:00:01Z',
    regularEnd: '2026-09-09T20:00:00Z',
    exchangeTimezoneName: 'America/New_York',
  };

  const rolled = parseYahooCandles(
    dailyChart({ ...meta, regularStart: '2026-09-09T13:30:00Z' }, [previous, closing]),
    'AAPL',
    '1d',
  );
  assert.deepEqual(isoKeys(rolled), ['2026-09-04T13:30:00.000Z', '2026-09-08T13:30:00.000Z']);
  assert.equal(rolled[1]!.volume, 35028027);

  const current = parseYahooCandles(
    dailyChart(
      { ...meta, regularStart: '2026-09-08T13:30:00Z', regularEnd: '2026-09-08T20:00:00Z' },
      [previous, closing],
    ),
    'AAPL',
    '1d',
  );
  assert.deepEqual(current, rolled, 'the same session keys the same way before the rollover');
});

test("an earlier session's New York open follows the exchange clock across both DST switches", () => {
  const cases = [
    // A Friday under EST, served with Monday's EDT period.
    { quote: '2026-03-06T21:00:01Z', period: '2026-03-09T13:30:00Z', open: '2026-03-06T14:30:00Z' },
    // A Friday under EDT, served with Monday's EST period.
    { quote: '2026-10-30T20:00:01Z', period: '2026-11-02T14:30:00Z', open: '2026-10-30T13:30:00Z' },
    // The day after Thanksgiving closes at 13:00; the open does not move.
    { quote: '2026-11-27T18:00:00Z', period: '2026-11-30T14:30:00Z', open: '2026-11-27T14:30:00Z' },
  ];

  for (const value of cases) {
    const quote = Date.parse(value.quote);
    const row = { time: quote, open: 100, high: 102, low: 99, close: 101, volume: 10 };
    assert.deepEqual(
      realignYahooDailyLiveQuote(
        [row],
        quote / 1000,
        Date.parse(value.period) / 1000,
        'America/New_York',
      ),
      [{ ...row, time: Date.parse(value.open) }],
      value.quote,
    );
  }
});

test("an earlier session's quote row is dropped wherever its open cannot be proven", () => {
  // EURUSD=X as the lake stored it: a Sunday-evening tick before the Monday bar that opens
  // at 23:00Z. Yahoo publishes no Sunday bar, so any key computed for it is a phantom.
  const sundayTick: DailyRow = [
    '2026-09-20T21:45:07Z',
    1.14902913570404,
    1.14942526817322,
    1.14823746681213,
    1.14863312244415,
    0,
  ];
  const friday: DailyRow = [
    '2026-09-17T23:00:00Z',
    1.14748644828796,
    1.14942526817322,
    1.14555406570435,
    1.14760494232178,
    0,
  ];
  assert.deepEqual(
    isoKeys(
      parseYahooCandles(
        dailyChart(
          {
            regularMarketTime: sundayTick[0],
            regularStart: '2026-09-20T23:00:00Z',
            regularEnd: '2026-09-21T22:59:00Z',
            exchangeTimezoneName: 'Europe/London',
          },
          [friday, sundayTick],
        ),
        'EURUSD=X',
        '1d',
      ),
    ),
    ['2026-09-17T23:00:00.000Z'],
  );

  // GC=F trades on New York time but its period opens at midnight, and on special days its
  // bar is keyed at 09:30 instead (2025-11-28 at 14:30Z). Neither open is provable here.
  const goldQuote = Date.parse('2026-09-25T20:59:58Z');
  const gold = { time: goldQuote, open: 3700, high: 3720, low: 3690, close: 3710, volume: 5 };
  assert.deepEqual(
    realignYahooDailyLiveQuote(
      [gold],
      goldQuote / 1000,
      Date.parse('2026-09-28T04:00:00Z') / 1000,
      'America/New_York',
    ),
    [],
  );

  // A New York open that would land before the settled tail is inconsistent: drop it
  // rather than keep the quote clock.
  const settled = { ...gold, time: Date.parse('2026-09-28T13:30:00Z') };
  assert.deepEqual(
    realignYahooDailyLiveQuote(
      [settled, { ...gold, time: Date.parse('2026-09-25T20:00:00Z') }],
      Date.parse('2026-09-25T20:00:00Z') / 1000,
      Date.parse('2026-09-29T13:30:00Z') / 1000,
      'America/New_York',
    ),
    [settled],
  );
});

// GC=F's week of 2026-09-21 as Yahoo publishes it, and the Sunday row production stored at
// 2026-09-27T04:00Z, last written at 2026-09-28T01:34:40Z. That row is Monday's session: its open
// 4315 is Yahoo's daily open, not the minute feed's 4308.8, so it came from Yahoo's forming daily
// row rather than a minute fold.
const GOLD_WEEK: DailyRow[] = [
  ['2026-09-21T04:00:00Z', 4413, 4422.10009765625, 4360.2998046875, 4383.89990234375, 138203],
  ['2026-09-22T04:00:00Z', 4382.5, 4414.10009765625, 4327.60009765625, 4376.39990234375, 178132],
  ['2026-09-23T04:00:00Z', 4394.7001953125, 4407.5, 4310.7001953125, 4318.39990234375, 143873],
  ['2026-09-24T04:00:00Z', 4324.39990234375, 4338, 4278.2998046875, 4298, 164814],
  ['2026-09-25T04:00:00Z', 4309.5, 4351.60009765625, 4289.2001953125, 4321.2001953125, 164814],
];
const GOLD_WEEK_KEYS = GOLD_WEEK.map(([iso]) => new Date(iso).toISOString());
const GOLD_SUNDAY_EVENING = {
  regularMarketTime: '2026-09-28T01:34:40Z',
  regularStart: '2026-09-27T04:00:00Z',
  regularEnd: '2026-09-28T03:59:00Z',
  exchangeTimezoneName: 'America/New_York',
};
const goldSundayEveningRow = (key: string): DailyRow => [
  key,
  4315,
  4315.60009765625,
  4246.2001953125,
  4254,
  22734,
];

test('a New York listing gets no daily bar on a weekend, however Yahoo keys the evening session', () => {
  // A multi-session window, the lake's shape: Yahoo keys the forming row at the period start.
  const multiSession = parseYahooCandles(
    dailyChart(GOLD_SUNDAY_EVENING, [
      ...GOLD_WEEK,
      goldSundayEveningRow(GOLD_SUNDAY_EVENING.regularStart),
    ]),
    'GC=F',
    '1d',
  );
  assert.deepEqual(isoKeys(multiSession), GOLD_WEEK_KEYS);

  // A single-session window: Yahoo keys it at the quote clock, which realign would move onto
  // the Sunday period start.
  const singleSession = parseYahooCandles(
    dailyChart(GOLD_SUNDAY_EVENING, [goldSundayEveningRow(GOLD_SUNDAY_EVENING.regularMarketTime)]),
    'GC=F',
    '1d',
  );
  assert.deepEqual(singleSession, []);
});

test('the weekend rule leaves weekday sessions and Sunday-trading exchanges alone', () => {
  // GC=F as Yahoo served it at 2026-09-29T08:10Z, in both window shapes.
  const weekday = {
    regularMarketTime: '2026-09-29T08:00:52Z',
    regularStart: '2026-09-29T04:00:00Z',
    regularEnd: '2026-09-30T03:59:00Z',
    exchangeTimezoneName: 'America/New_York',
  };
  const tuesday: DailyRow = [
    '2026-09-29T04:00:00Z',
    4150.10009765625,
    4180.89990234375,
    4145.2001953125,
    4173,
    42873,
  ];
  const expected = [{ time: Date.parse(tuesday[0]), open: tuesday[1], high: tuesday[2], low: tuesday[3], close: tuesday[4], volume: tuesday[5] }];
  assert.deepEqual(parseYahooCandles(dailyChart(weekday, [tuesday]), 'GC=F', '1d'), expected);
  assert.deepEqual(
    parseYahooCandles(dailyChart(weekday, [[weekday.regularMarketTime, ...tuesday.slice(1)] as DailyRow]), 'GC=F', '1d'),
    expected,
  );

  // Tadawul trades Sunday to Thursday. 2222.SR's Sunday 2026-09-27 bar as Yahoo publishes it.
  const aramco = parseYahooCandles(
    dailyChart(
      {
        regularMarketTime: '2026-09-27T12:00:00Z',
        regularStart: '2026-09-27T07:00:00Z',
        regularEnd: '2026-09-27T12:00:00Z',
        exchangeTimezoneName: 'Asia/Riyadh',
      },
      [
        ['2026-09-24T07:00:00Z', 25.639999389648438, 25.780000686645508, 25.6200008392334, 25.780000686645508, 9241142],
        ['2026-09-27T07:00:00Z', 25.780000686645508, 25.940000534057617, 25.700000762939453, 25.81999969482422, 6020907],
      ],
    ),
    '2222.SR',
    '1d',
  );
  assert.deepEqual(isoKeys(aramco), ['2026-09-24T07:00:00.000Z', '2026-09-27T07:00:00.000Z']);
});

/** Serves `daily` for the `1d` request and `minutes` for the forming-bar rebuild, recording both. */
const withSundayEveningYahoo = async (
  now: number,
  daily: unknown,
  minutes: unknown,
  run: (requested: string[]) => Promise<void>,
): Promise<void> => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const requested: string[] = [];
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    const interval = new URL(String(input)).searchParams.get('interval') ?? '';
    requested.push(interval);
    return new Response(JSON.stringify(interval === '1m' ? minutes : daily), { status: 200 });
  }) as typeof fetch;
  try {
    await run(requested);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
};

test("a future's Sunday-evening session is not persisted and not rebuilt from minutes", async () => {
  const now = Date.parse(GOLD_SUNDAY_EVENING.regularMarketTime);
  await withSundayEveningYahoo(
    now,
    dailyChart(GOLD_SUNDAY_EVENING, [
      ...GOLD_WEEK,
      goldSundayEveningRow(GOLD_SUNDAY_EVENING.regularStart),
    ]),
    // Would re-mint the Sunday key if the rebuild ran for the period.
    dailyChart(GOLD_SUNDAY_EVENING, [['2026-09-27T22:10:00Z', 4308.7998046875, 4310, 4292.39990234375, 4294.2001953125, 2244]]),
    async (requested) => {
      const result = await fetchStockCandlesForPersistence('GC=F', '1d', now - 8 * DAY, now, 300, 1_000);
      assert.deepEqual(requested, ['1d']);
      assert.deepEqual(isoKeys(result.candles), GOLD_WEEK_KEYS);
      assert.equal(result.degraded, false);
    },
  );
});

test("DX-Y.NYB's 2026-09-20 Sunday row, replayed from Yahoo's own payloads, is no longer minted", async () => {
  const fixture = JSON.parse(
    readFileSync(new URL('./fixtures/yahoo-dx-y-nyb-sunday-2026-09-20.json', import.meta.url), 'utf8'),
  ) as { daily: unknown; minutes: unknown };
  const sunday = Date.parse('2026-09-20T04:00:00Z');

  // The fixture is the source of the stored row: its minutes fold to exactly what production
  // holds at the Sunday key (Postgres numerics keep 15 significant digits).
  const folded = foldSessionCandles(parseYahooCandles(fixture.minutes, 'DX-Y.NYB', '1m'), sunday);
  assert.deepEqual(
    folded && [folded.open, folded.high, folded.low, folded.close, folded.volume].map((value) => Number(value.toPrecision(15))),
    [100.251998901367, 100.279998779297, 100.203002929688, 100.261001586914, 0],
  );

  // The stored row's ingested_at.
  const now = Date.parse('2026-09-20T23:31:46Z');
  await withSundayEveningYahoo(now, fixture.daily, fixture.minutes, async (requested) => {
    const result = await fetchStockCandlesForPersistence('DX-Y.NYB', '1d', now - 8 * DAY, now, 300, 1_000);
    assert.deepEqual(requested, ['1d']);
    assert.deepEqual(isoKeys(result.candles), [
      '2026-09-14T04:00:00.000Z',
      '2026-09-15T04:00:00.000Z',
      '2026-09-16T04:00:00.000Z',
      '2026-09-17T04:00:00.000Z',
      '2026-09-18T04:00:00.000Z',
    ]);
    assert.equal(result.degraded, false);
  });
});

// Production's GC=F row at Monday 2026-09-28T04:00Z: Tuesday's session from the 22:00Z reopen
// (open 4150.1 is the 22:00Z minute's). Yahoo's 1m feed folds from 22:00Z to exactly this high,
// low and close during the 02:30Z minute, so that is the last evening poll before midnight. Yahoo
// now serves that Monday as a null placeholder, so no restatement ever replaced the row.
const GOLD_MONDAY_EVENING = {
  regularMarketTime: '2026-09-29T02:30:40Z',
  regularStart: '2026-09-28T04:00:00Z',
  regularEnd: '2026-09-29T03:59:00Z',
  exchangeTimezoneName: 'America/New_York',
};
const goldTuesdayEveningRow = (key: string): DailyRow => [
  key,
  4150.10009765625,
  4168.60009765625,
  4145.2001953125,
  4168.2001953125,
  17577,
];
// Monday's own session, as the GCZ26.CMX contract publishes it.
const GOLD_MONDAY: DailyRow = ['2026-09-28T04:00:00Z', 4315, 4315.60009765625, 4143.10009765625, 4168.39990234375, 140092];

test("after the evening reopen the next session's row never reaches the current day's key", () => {
  // A multi-session window, the lake's shape: Yahoo keys the forming row at the period start.
  const multiSession = parseYahooCandles(
    dailyChart(GOLD_MONDAY_EVENING, [...GOLD_WEEK, goldTuesdayEveningRow(GOLD_MONDAY_EVENING.regularStart)]),
    'GC=F',
    '1d',
  );
  assert.deepEqual(isoKeys(multiSession), GOLD_WEEK_KEYS);

  // A single-session window: the quote-clock row, which realign moves onto the period start,
  // alone or merged into Monday's.
  for (const rows of [
    [goldTuesdayEveningRow(GOLD_MONDAY_EVENING.regularMarketTime)],
    [GOLD_MONDAY, goldTuesdayEveningRow(GOLD_MONDAY_EVENING.regularMarketTime)],
  ]) {
    assert.deepEqual(parseYahooCandles(dailyChart(GOLD_MONDAY_EVENING, rows), 'GC=F', '1d'), []);
  }
});

test("past a midnight period's end the fold still leaves the evening session out", async () => {
  // 00:05 New York, while Yahoo's meta still names Monday's period and serves Monday as a null
  // placeholder. Folding until SIP's settlement would mint Tuesday's evening under Monday's key.
  const now = Date.parse('2026-09-29T04:05:00Z');
  const meta = { ...GOLD_MONDAY_EVENING, regularMarketTime: '2026-09-29T04:04:30Z' };
  const daily = dailyChart(meta, [...GOLD_WEEK, GOLD_MONDAY]);
  const quote = daily.chart.result[0]!.indicators.quote[0]!;
  for (const field of ['open', 'high', 'low', 'close', 'volume'] as const) {
    (quote[field] as (number | null)[])[GOLD_WEEK.length] = null;
  }
  await withSundayEveningYahoo(
    now,
    daily,
    dailyChart(meta, [
      ['2026-09-28T13:30:00Z', 4315, 4315.6, 4143.1, 4168.4, 3000],
      ['2026-09-28T22:00:00Z', 4150.1, 4201, 4148.1, 4199, 1200],
    ]),
    async (requested) => {
      const result = await fetchStockCandlesForPersistence(
        'GC=F',
        '1d',
        now - 8 * DAY,
        now,
        300,
        1_000,
      );
      assert.deepEqual(requested, ['1d']);
      assert.equal(isoKeys(result.candles).at(-1), GOLD_WEEK_KEYS.at(-1));
    },
  );
});

test("the evening rule keeps the current day's bar whenever the quote clock cannot hold the next session", () => {
  const keys = (meta: typeof GOLD_MONDAY_EVENING, rows: DailyRow[], symbol = 'GC=F') =>
    isoKeys(parseYahooCandles(dailyChart(meta, rows), symbol, '1d'));

  // 16:59:58 New York: the last print before the 17:00 halt is still Monday's.
  assert.deepEqual(
    keys({ ...GOLD_MONDAY_EVENING, regularMarketTime: '2026-09-28T20:59:58Z' }, [...GOLD_WEEK, GOLD_MONDAY]),
    [...GOLD_WEEK_KEYS, '2026-09-28T04:00:00.000Z'],
  );
  // Yahoo already keys the evening on Tuesday: Monday is its own bar.
  assert.deepEqual(
    keys(GOLD_MONDAY_EVENING, [...GOLD_WEEK, GOLD_MONDAY, goldTuesdayEveningRow('2026-09-29T04:00:00Z')]),
    [...GOLD_WEEK_KEYS, '2026-09-28T04:00:00.000Z', '2026-09-29T04:00:00.000Z'],
  );
  // After midnight a thin future's forming row can hold only last evening's prints; they are
  // today's session, under today's key.
  assert.deepEqual(
    keys(
      {
        ...GOLD_MONDAY_EVENING,
        regularMarketTime: '2026-09-29T02:30:40Z',
        regularStart: '2026-09-29T04:00:00Z',
        regularEnd: '2026-09-30T03:59:00Z',
      },
      [...GOLD_WEEK, GOLD_MONDAY, goldTuesdayEveningRow('2026-09-29T04:00:00Z')],
    ),
    [...GOLD_WEEK_KEYS, '2026-09-28T04:00:00.000Z', '2026-09-29T04:00:00.000Z'],
  );
  // EURUSD=X's day is London's calendar day, and it trades through the evening.
  assert.deepEqual(
    keys(
      {
        regularMarketTime: '2026-09-29T19:30:00Z',
        regularStart: '2026-09-28T23:00:00Z',
        regularEnd: '2026-09-29T22:59:00Z',
        exchangeTimezoneName: 'Europe/London',
      },
      [['2026-09-28T23:00:00Z', 1.1735, 1.1759, 1.1712, 1.1741, 0]],
      'EURUSD=X',
    ),
    ['2026-09-28T23:00:00.000Z'],
  );
  // Only New York's reopen is known: Toronto shares its midnight but not its futures calendar.
  assert.deepEqual(
    keys({ ...GOLD_MONDAY_EVENING, exchangeTimezoneName: 'America/Toronto' }, [...GOLD_WEEK, GOLD_MONDAY]),
    [...GOLD_WEEK_KEYS, '2026-09-28T04:00:00.000Z'],
  );
  // A 09:30 period ends at 16:00, before any reopen: a late quote clock changes nothing.
  assert.deepEqual(
    keys(
      {
        regularMarketTime: '2026-09-28T22:30:00Z',
        regularStart: '2026-09-28T13:30:00Z',
        regularEnd: '2026-09-28T20:00:00Z',
        exchangeTimezoneName: 'America/New_York',
      },
      [['2026-09-28T13:30:00Z', 100, 102, 99, 101, 1000]],
      'SPY',
    ),
    ['2026-09-28T13:30:00.000Z'],
  );
});

test("an evening poll neither persists the next session nor rebuilds the current day from minutes", async () => {
  const now = Date.parse(GOLD_MONDAY_EVENING.regularMarketTime);
  // The rebuild would fold Monday's minutes and Tuesday's evening into one bar at Monday's key.
  const minutes = dailyChart(GOLD_MONDAY_EVENING, [
    ['2026-09-28T13:00:00Z', 4200, 4201, 4199, 4200, 100],
    ['2026-09-28T22:00:00Z', 4150.10009765625, 4152, 4148.10009765625, 4148.60009765625, 0],
  ]);
  const placeholder = dailyChart(GOLD_MONDAY_EVENING, [...GOLD_WEEK, goldTuesdayEveningRow(GOLD_MONDAY_EVENING.regularStart)]);
  const quote = placeholder.chart.result[0]!.indicators.quote[0]!;
  for (const field of ['open', 'high', 'low', 'close', 'volume'] as const) {
    (quote[field] as (number | null)[])[GOLD_WEEK.length] = null;
  }

  for (const daily of [
    dailyChart(GOLD_MONDAY_EVENING, [...GOLD_WEEK, goldTuesdayEveningRow(GOLD_MONDAY_EVENING.regularStart)]),
    placeholder,
  ]) {
    await withSundayEveningYahoo(now, daily, minutes, async (requested) => {
      const result = await fetchStockCandlesForPersistence('GC=F', '1d', now - 8 * DAY, now, 300, 1_000);
      assert.deepEqual(requested, ['1d']);
      assert.deepEqual(isoKeys(result.candles), GOLD_WEEK_KEYS);
      assert.equal(result.degraded, false);
    });
  }
});

// Recorded from Yahoo on 2026-09-17 while the session was running. IEHC's `1d` response
// carried today's session-open key with every OHLCV entry null; STRL's one-minute feed
// carried the same session from 09:30:00. See `foldSessionCandles`.
const SESSION_START_S = 1_789_651_800; // 2026-09-17T13:30:00Z = 09:30 America/New_York
const SESSION_END_S = 1_789_675_200; // 2026-09-17T20:00:00Z = 16:00 America/New_York
const PREVIOUS_SESSION_S = 1_789_565_400; // 2026-09-16T13:30:00Z

const tradingPeriodMeta = (regularMarketTime: number) => ({
  regularMarketTime,
  currentTradingPeriod: {
    regular: { start: SESSION_START_S, end: SESSION_END_S, gmtoffset: -14_400, timezone: 'EDT' },
  },
});

const dailyPayloadWithNullFormingRow = () => ({
  chart: {
    result: [
      {
        meta: tradingPeriodMeta(SESSION_START_S + 2_400),
        timestamp: [PREVIOUS_SESSION_S, SESSION_START_S],
        indicators: {
          quote: [
            {
              open: [472.1, null],
              high: [490.98, null],
              low: [468.44, null],
              close: [482.67, null],
              volume: [921_400, null],
            },
          ],
        },
      },
    ],
    error: null,
  },
});

const dailyPayloadWithMalformedFormingRow = () => {
  const payload = dailyPayloadWithNullFormingRow();
  const quote = payload.chart.result[0]!.indicators.quote[0]!;
  // MCD's opening-bell daily response put the open above the session high.
  quote.open[1] = 250.67999267578125;
  quote.high[1] = 250.32;
  quote.low[1] = 249.24;
  quote.close[1] = 250.1;
  quote.volume[1] = 146_353;
  return payload;
};

const minutePayload = () => ({
  chart: {
    result: [
      {
        meta: tradingPeriodMeta(SESSION_START_S + 2_400),
        timestamp: [SESSION_START_S, SESSION_START_S + 60, SESSION_START_S + 120],
        indicators: {
          quote: [
            {
              open: [510, 512.4, 498.2],
              high: [516, 513.1, 499.6],
              low: [509.3, 495.09, 495.24],
              close: [512.4, 498.2, 495.24],
              volume: [80_000, 41_344, 20_000],
            },
          ],
        },
      },
    ],
    error: null,
  },
});

for (const { symbol, sessionStart, timeZone, offsetSeconds } of [
  ...['MCD', 'AAPL', 'NVDA', 'STRL', 'BRK-B', '^TESTX'].map((symbol) => ({
    symbol,
    sessionStart: SESSION_START_S,
    timeZone: 'America/New_York',
    offsetSeconds: -14_400,
  })),
  {
    symbol: '7203.T',
    sessionStart: Date.parse('2026-09-17T00:00:00Z') / 1000,
    timeZone: 'Asia/Tokyo',
    offsetSeconds: 32_400,
  },
  {
    symbol: '9988.HK',
    sessionStart: Date.parse('2026-09-17T01:30:00Z') / 1000,
    timeZone: 'Asia/Hong_Kong',
    offsetSeconds: 28_800,
  },
]) {
  test(`${symbol} recovers a malformed daily row using its ${timeZone} session`, async () => {
    const originalFetch = globalThis.fetch;
    const originalNow = Date.now;
    const sessionShift = sessionStart - SESSION_START_S;
    const now = (sessionStart + 2_400) * 1000;
    const requested: string[] = [];
    Date.now = () => now;
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input));
      assert.equal(decodeURIComponent(url.pathname.split('/').at(-1)!), symbol);
      const interval = url.searchParams.get('interval') ?? '';
      requested.push(interval);
      const payload = interval === '1m' ? minutePayload() : dailyPayloadWithMalformedFormingRow();
      const chart = payload.chart.result[0]!;
      chart.timestamp = chart.timestamp.map((time) => time + sessionShift);
      chart.meta.regularMarketTime += sessionShift;
      Object.assign(chart.meta, { exchangeTimezoneName: timeZone });
      Object.assign(chart.meta.currentTradingPeriod.regular, {
        start: sessionStart,
        end: SESSION_END_S + sessionShift,
        timezone: timeZone,
        gmtoffset: offsetSeconds,
      });
      if (interval === '1m') {
        assert.equal(Number(url.searchParams.get('period1')), sessionStart);
        assert.equal(url.searchParams.get('includePrePost'), 'false');
      }
      return new Response(JSON.stringify(payload), { status: 200 });
    }) as typeof fetch;

    try {
      const result = await fetchStockCandlesWithProvider(
        symbol,
        '1d',
        now - 8 * DAY,
        now,
        300,
        1_000,
      );
      assert.deepEqual(requested, ['1d', '1m']);
      assert.equal(result.degraded, false);
      assert.deepEqual(
        result.candles.map((candle) => candle.time),
        [(PREVIOUS_SESSION_S + sessionShift) * 1000, sessionStart * 1000],
      );
      assert.deepEqual(result.candles.at(-1), {
        time: sessionStart * 1000,
        open: 510,
        high: 516,
        low: 495.09,
        close: 495.24,
        volume: 141_344,
        sourceProvider: 'yahoo',
      });
    } finally {
      globalThis.fetch = originalFetch;
      Date.now = originalNow;
    }
  });
}

test('a dot class-share key recovers its forming daily row under the spelling Yahoo answered', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = (SESSION_START_S + 2_400) * 1000;
  const requested: string[] = [];
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    const symbol = decodeURIComponent(url.pathname.split('/').at(-1)!);
    const interval = url.searchParams.get('interval') ?? '';
    requested.push(`${symbol} ${interval}`);
    if (symbol === 'MOG.B') {
      return new Response(
        JSON.stringify({
          chart: {
            result: null,
            error: { code: 'Not Found', description: 'No data found, symbol may be delisted' },
          },
        }),
        { status: 404 },
      );
    }
    const payload = interval === '1m' ? minutePayload() : dailyPayloadWithMalformedFormingRow();
    return new Response(JSON.stringify(payload), { status: 200 });
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesWithProvider('MOG.B', '1d', now - 8 * DAY, now, 300, 1_000);
    assert.deepEqual(requested, ['MOG.B 1d', 'MOG-B 1d', 'MOG-B 1m']);
    assert.equal(result.degraded, false);
    assert.equal(result.candles.at(-1)?.time, SESSION_START_S * 1000);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

for (const recoveryOutcome of ['failed', 'empty'] as const) {
  test(`${recoveryOutcome} recovery omits a malformed current daily row and marks the history degraded`, async () => {
    const originalFetch = globalThis.fetch;
    const originalNow = Date.now;
    const now = (SESSION_START_S + 2_400) * 1000;
    const requested: string[] = [];
    Date.now = () => now;
    globalThis.fetch = (async (input) => {
      const interval = new URL(String(input)).searchParams.get('interval') ?? '';
      requested.push(interval);
      if (interval !== '1m') {
        return new Response(JSON.stringify(dailyPayloadWithMalformedFormingRow()), { status: 200 });
      }
      if (recoveryOutcome === 'failed') return new Response('gateway timeout', { status: 504 });
      return new Response(
        JSON.stringify({
          chart: { result: [{ timestamp: [], indicators: { quote: [{}] } }], error: null },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    try {
      const result = await fetchStockCandlesWithProvider(
        '^TESTX',
        '1d',
        now - 8 * DAY,
        now,
        300,
        50,
      );
      assert.ok(requested.includes('1m'));
      assert.deepEqual(
        result.candles.map((candle) => candle.time),
        [PREVIOUS_SESSION_S * 1000],
      );
      assert.equal(result.degraded, true);
    } finally {
      globalThis.fetch = originalFetch;
      Date.now = originalNow;
    }
  });
}

for (const invalidField of ['high', 'volume', 'zero-price'] as const) {
  test(`invalid session minute ${invalidField} cannot become a recovered daily candle`, async () => {
    const originalFetch = globalThis.fetch;
    const originalNow = Date.now;
    const now = (SESSION_START_S + 2_400) * 1000;
    Date.now = () => now;
    globalThis.fetch = (async (input) => {
      const payload = minutePayload();
      const quote = payload.chart.result[0]!.indicators.quote[0]!;
      if (invalidField === 'zero-price') {
        for (const field of ['open', 'high', 'low', 'close'] as const) quote[field].fill(0);
      } else {
        quote[invalidField] = quote.open.map((open) => (invalidField === 'high' ? open - 1 : -1));
      }
      return new Response(
        JSON.stringify(
          String(input).includes('interval=1m') ? payload : dailyPayloadWithNullFormingRow(),
        ),
        { status: 200 },
      );
    }) as typeof fetch;

    try {
      const result = await fetchStockCandlesWithProvider(
        '^TESTX',
        '1d',
        now - 8 * DAY,
        now,
        300,
        1_000,
      );
      assert.deepEqual(
        result.candles.map((candle) => candle.time),
        [PREVIOUS_SESSION_S * 1000],
      );
      assert.equal(result.degraded, true);
    } finally {
      globalThis.fetch = originalFetch;
      Date.now = originalNow;
    }
  });
}

for (const symbol of ['MCD', '^GSPC']) {
  test(`${symbol} recovers a zero-price current daily row with strict validation by default`, async () => {
    const originalFetch = globalThis.fetch;
    const originalNow = Date.now;
    const now = (SESSION_START_S + 2_400) * 1000;
    const requested: string[] = [];
    Date.now = () => now;
    globalThis.fetch = (async (input) => {
      const interval = new URL(String(input)).searchParams.get('interval') ?? '';
      requested.push(interval);
      const payload = dailyPayloadWithMalformedFormingRow();
      const quote = payload.chart.result[0]!.indicators.quote[0]!;
      for (const field of ['open', 'high', 'low', 'close'] as const) quote[field][1] = 0;
      return new Response(JSON.stringify(interval === '1m' ? minutePayload() : payload));
    }) as typeof fetch;

    try {
      const result = await fetchStockCandlesWithProvider(
        symbol,
        '1d',
        now - 8 * DAY,
        now,
        300,
        1_000,
      );
      assert.deepEqual(requested, ['1d', '1m']);
      assert.equal(result.degraded, false);
      assert.equal(result.candles.at(-1)?.time, SESSION_START_S * 1000);
      assert.equal(result.candles.at(-1)?.close, 495.24);
    } finally {
      globalThis.fetch = originalFetch;
      Date.now = originalNow;
    }
  });
}

for (const [symbol, venue] of [
  ['CL=F', 'commodities'],
  ['^DE10Y', 'bonds'],
] as const) {
  test(`${venue} keep valid negative daily prices when venue policy explicitly allows them`, async () => {
    const originalFetch = globalThis.fetch;
    const originalNow = Date.now;
    const now = (SESSION_START_S + 2_400) * 1000;
    const requested: string[] = [];
    Date.now = () => now;
    globalThis.fetch = (async (input) => {
      requested.push(new URL(String(input)).searchParams.get('interval') ?? '');
      const payload = dailyPayloadWithMalformedFormingRow();
      const quote = payload.chart.result[0]!.indicators.quote[0]!;
      quote.open[1] = -1;
      quote.high[1] = -0.2;
      quote.low[1] = -2;
      quote.close[1] = -0.7;
      return new Response(JSON.stringify(payload));
    }) as typeof fetch;

    try {
      const result = await fetchStockCandlesWithProvider(
        symbol,
        '1d',
        now - 8 * DAY,
        now,
        300,
        1_000,
        undefined,
        { allowNonPositivePrices: true },
      );
      assert.deepEqual(requested, ['1d']);
      assert.equal(result.degraded, false);
      assert.equal(result.candles.at(-1)?.time, SESSION_START_S * 1000);
      assert.equal(result.candles.at(-1)?.close, -0.7);
    } finally {
      globalThis.fetch = originalFetch;
      Date.now = originalNow;
    }
  });
}

test("Yahoo's null-filled forming daily row is rebuilt from its own one-minute bars", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = (SESSION_START_S + 2_400) * 1000;
  Date.now = () => now;
  const requested: string[] = [];
  globalThis.fetch = (async (input) => {
    const url = String(input);
    requested.push(new URL(url).searchParams.get('interval') ?? '');
    return new Response(
      JSON.stringify(url.includes('interval=1m') ? minutePayload() : dailyPayloadWithNullFormingRow()),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesWithProvider(
      '^TESTX',
      '1d',
      now - 8 * DAY,
      now,
      300,
      1_000,
    );
    assert.deepEqual(requested, ['1d', '1m']);
    assert.equal(result.candles.length, 2);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles.at(-1), {
      time: SESSION_START_S * 1000,
      open: 510,
      high: 516,
      low: 495.09,
      close: 495.24,
      volume: 141_344,
      sourceProvider: 'yahoo',
    });
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('a running session with no one-minute prints keeps its previous close as the newest bar', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = (SESSION_START_S + 2_400) * 1000;
  Date.now = () => now;
  globalThis.fetch = (async (input) => {
    const empty = { chart: { result: [{ meta: tradingPeriodMeta(SESSION_START_S), timestamp: [], indicators: { quote: [{}] } }], error: null } };
    return new Response(
      JSON.stringify(String(input).includes('interval=1m') ? empty : dailyPayloadWithNullFormingRow()),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesWithProvider('^TESTX', '1d', now - 8 * DAY, now, 300, 1_000);
    assert.equal(result.candles.length, 1);
    assert.equal(result.candles.at(-1)?.time, PREVIOUS_SESSION_S * 1000);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('a daily row Yahoo has already filled is never rebuilt and costs no extra request', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = (SESSION_START_S + 2_400) * 1000;
  Date.now = () => now;
  const requested: string[] = [];
  globalThis.fetch = (async (input) => {
    requested.push(new URL(String(input)).searchParams.get('interval') ?? '');
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: tradingPeriodMeta(SESSION_START_S + 2_400),
              timestamp: [PREVIOUS_SESSION_S, SESSION_START_S],
              indicators: {
                quote: [
                  {
                    open: [472.1, 510],
                    high: [490.98, 516],
                    low: [468.44, 494.05],
                    close: [482.67, 495.08],
                    volume: [921_400, 165_822],
                  },
                ],
              },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesWithProvider('^TESTX', '1d', now - 8 * DAY, now, 300, 1_000);
    assert.deepEqual(requested, ['1d']);
    assert.equal(result.candles.at(-1)?.close, 495.08);
    assert.equal(result.degraded, false);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('historical daily pagination never pays for the forming-bar rebuild', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = (SESSION_START_S + 2_400) * 1000;
  Date.now = () => now;
  const requested: string[] = [];
  globalThis.fetch = (async (input) => {
    requested.push(new URL(String(input)).searchParams.get('interval') ?? '');
    return new Response(JSON.stringify(dailyPayloadWithNullFormingRow()), { status: 200 });
  }) as typeof fetch;

  try {
    // A page that ends before the running session opened cannot want its key.
    const end = SESSION_START_S * 1000 - 1;
    const result = await fetchStockCandlesWithProvider('^TESTX', '1d', end - 8 * DAY, end, 300, 1_000);
    assert.deepEqual(requested, ['1d']);
    assert.equal(result.candles.at(-1)?.time, PREVIOUS_SESSION_S * 1000);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test("a daily Yahoo response carries the listing's first trade, in epoch milliseconds", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  Date.now = () => (SESSION_START_S + 2_400) * 1000;
  let firstTradeDate: number | null = 345_479_400; // AAPL: 1980-12-12 14:30Z
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: { ...tradingPeriodMeta(SESSION_START_S + 2_400), firstTradeDate },
              timestamp: [PREVIOUS_SESSION_S - 86_400, PREVIOUS_SESSION_S],
              indicators: {
                quote: [
                  {
                    open: [470, 472.1],
                    high: [480, 490.98],
                    low: [465, 468.44],
                    close: [472, 482.67],
                    volume: [900_000, 921_400],
                  },
                ],
              },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    )) as typeof fetch;

  try {
    const end = SESSION_START_S * 1000 - 1;
    const read = () =>
      fetchStockCandlesWithProvider('^TESTX', '1d', end - 8 * DAY, end, 300, 1_000);
    assert.equal((await read()).firstTradeTime, 345_479_400_000);
    // ^GSPC lists in 1928, before the lake's first storable candle.
    firstTradeDate = -1_325_583_000;
    assert.equal((await read()).firstTradeTime, -1_325_583_000_000);
    firstTradeDate = null;
    assert.equal('firstTradeTime' in (await read()), false);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('foldSessionCandles takes the first open, the extremes, the last close and the summed volume', () => {
  assert.equal(foldSessionCandles([], 10), null);
  assert.deepEqual(
    foldSessionCandles(
      [
        { time: 10, open: 5, high: 9, low: 4, close: 8, volume: 100 },
        { time: 20, open: 8, high: 12, low: 2, close: 3, volume: 50 },
      ],
      10,
    ),
    { time: 10, open: 5, high: 12, low: 2, close: 3, volume: 150 },
  );
});

test('a failed or malformed minute response costs the caller nothing but the forming bar', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = (SESSION_START_S + 2_400) * 1000;
  Date.now = () => now;

  for (const minuteResponse of [
    () => new Response('gateway timeout', { status: 504 }),
    () => new Response(JSON.stringify({ chart: { result: [{}] } }), { status: 200 }),
    () => new Response('{ not json', { status: 200 }),
  ]) {
    globalThis.fetch = (async (input) =>
      String(input).includes('interval=1m')
        ? minuteResponse()
        : new Response(JSON.stringify(dailyPayloadWithNullFormingRow()), { status: 200 })) as typeof fetch;

    const result = await fetchStockCandlesWithProvider('^TESTX', '1d', now - 8 * DAY, now, 300, 50);
    assert.equal(result.candles.length, 1);
    assert.equal(result.candles.at(-1)?.time, PREVIOUS_SESSION_S * 1000);
    assert.equal(result.degraded, true);
  }

  globalThis.fetch = originalFetch;
  Date.now = originalNow;
});

test('an aborted minute request still aborts the caller rather than being swallowed', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = (SESSION_START_S + 2_400) * 1000;
  Date.now = () => now;
  const controller = new AbortController();
  globalThis.fetch = (async (input) => {
    if (String(input).includes('interval=1m')) {
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    }
    return new Response(JSON.stringify(dailyPayloadWithNullFormingRow()), { status: 200 });
  }) as typeof fetch;

  try {
    await assert.rejects(
      fetchStockCandlesWithProvider('^TESTX', '1d', now - 8 * DAY, now, 300, 1_000, controller.signal),
    );
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test("a rate-limited minute feed cannot spend the caller's live-tail budget", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = (SESSION_START_S + 2_400) * 1000;
  Date.now = () => now;
  // Yahoo answers the opening-bell herd with 429 + retry-after, which fetchJson would
  // otherwise wait out for thirty seconds inside an eight-second budget.
  globalThis.fetch = (async (input) =>
    String(input).includes('interval=1m')
      ? new Response('{"error":"rate limited"}', { status: 429, headers: { 'retry-after': '30' } })
      : new Response(JSON.stringify(dailyPayloadWithNullFormingRow()), {
          status: 200,
        })) as typeof fetch;

  try {
    const startedAt = performance.now();
    const result = await fetchStockCandlesWithProvider('^TESTX', '1d', now - 8 * DAY, now, 300, 8_000);
    const elapsed = performance.now() - startedAt;
    // The settled history survives, and the attempt is bounded well inside the budget.
    assert.equal(result.candles.length, 1);
    assert.equal(result.candles.at(-1)?.time, PREVIOUS_SESSION_S * 1000);
    assert.ok(elapsed < 6_000, `recovery took ${Math.round(elapsed)}ms, expected under 6000ms`);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('an impossible row is folded after the closing bell until SIP settles the session', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const requested: string[] = [];
  globalThis.fetch = (async (input) => {
    const interval = new URL(String(input)).searchParams.get('interval') ?? '';
    requested.push(interval);
    const payload = interval === '1m' ? minutePayload() : dailyPayloadWithMalformedFormingRow();
    return new Response(JSON.stringify(payload), { status: 200 });
  }) as typeof fetch;

  try {
    // Yahoo's meta still names the session after 16:00 New York, and SIP has not settled it.
    const now = SESSION_END_S * 1000 + 5 * 60_000;
    Date.now = () => now;
    const result = await fetchStockCandlesWithProvider(
      '^TESTX',
      '1d',
      now - 8 * DAY,
      now,
      300,
      1_000,
    );
    assert.deepEqual(requested, ['1d', '1m']);
    assert.equal(result.degraded, false);
    assert.deepEqual(result.candles.at(-1), {
      time: SESSION_START_S * 1000,
      open: 510,
      high: 516,
      low: 495.09,
      close: 495.24,
      volume: 141_344,
      sourceProvider: 'yahoo',
    });
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test('the rebuild stops once SIP settles the session and hands the key back to the provider', async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const requested: string[] = [];
  globalThis.fetch = (async (input) => {
    requested.push(new URL(String(input)).searchParams.get('interval') ?? '');
    return new Response(JSON.stringify(dailyPayloadWithNullFormingRow()), { status: 200 });
  }) as typeof fetch;

  try {
    // One second past SIP's settlement of the 16:00 New York close, the row is the provider's
    // to fill. Its settled value supersedes any bar folded earlier under the same key: both
    // carry sourceProvider 'yahoo', and the upsert accepts an equal-rank provider whose
    // values differ (see db.ts's ON CONFLICT rule).
    const now = SESSION_END_S * 1000 + ALPACA_SIP_DELAY_MS + 1_000;
    Date.now = () => now;
    const result = await fetchStockCandlesWithProvider('^TESTX', '1d', now - 8 * DAY, now, 300, 1_000);
    assert.deepEqual(requested, ['1d']);
    assert.equal(result.candles.at(-1)?.time, PREVIOUS_SESSION_S * 1000);
    assert.equal(result.candles.at(-1)?.sourceProvider, 'yahoo');
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

// A daily response whose terminal row is Yahoo's quote observation rather than a session.
// `closes` supplies the settled days; the terminal row is described outright so a test can
// vary flatness, volume and key independently -- those three are the whole guard.
const dailyPayloadWithTerminalRow = (
  settled: readonly (readonly [number, number])[],
  terminal: { time: number; open: number; high: number; low: number; close: number; volume: number },
  meta: Record<string, unknown>,
) => ({
  chart: {
    result: [
      {
        meta,
        timestamp: [...settled.map(([time]) => time), terminal.time],
        indicators: {
          quote: [
            {
              open: [...settled.map(([, close]) => close), terminal.open],
              high: [...settled.map(([, close]) => close + 1), terminal.high],
              low: [...settled.map(([, close]) => close - 1), terminal.low],
              close: [...settled.map(([, close]) => close), terminal.close],
              volume: [...settled.map(() => 1_000), terminal.volume],
            },
          ],
        },
      },
    ],
    error: null,
  },
});

test('a flat zero-volume daily row keyed at the quote clock is dropped, not re-keyed', () => {
  // The intraday guard's exact signature arriving on the daily fork. Re-keying it onto the
  // session open is the irreversible outcome: at that key it is indistinguishable from a
  // session that genuinely did not trade, which is a shape Yahoo publishes in bulk.
  const liveQuoteTime = Date.parse('2026-09-02T13:33:12Z');
  const quote = {
    time: liveQuoteTime,
    open: 138.08,
    high: 138.08,
    low: 138.08,
    close: 138.08,
    volume: 0,
  };

  assert.deepEqual(omitYahooTerminalLiveQuote([...usDailyRows, quote], liveQuoteTime / 1000), [
    ...usDailyRows,
  ]);
  assert.deepEqual(
    realignYahooDailyLiveQuote(
      omitYahooTerminalLiveQuote([...usDailyRows, quote], liveQuoteTime / 1000),
      liveQuoteTime / 1000,
      Date.parse('2026-09-02T13:30:00Z') / 1000,
    ),
    [...usDailyRows],
    'the drop leaves realignment nothing to move',
  );
});

test('a daily row that is flat on real volume is a trading day and survives', () => {
  // A real session can print flat -- an illiquid name whose only trades are at one price.
  // Volume is what separates it from a quote, so the guard must require exactly zero.
  const liveQuoteTime = Date.parse('2026-09-02T13:33:12Z');
  const sessionStart = Date.parse('2026-09-02T13:30:00Z');
  const flatSession = {
    time: liveQuoteTime,
    open: 10.25,
    high: 10.25,
    low: 10.25,
    close: 10.25,
    volume: 600,
  };

  assert.deepEqual(omitYahooTerminalLiveQuote([...usDailyRows, flatSession], liveQuoteTime / 1000), [
    ...usDailyRows,
    flatSession,
  ]);
  assert.deepEqual(
    realignYahooDailyLiveQuote(
      omitYahooTerminalLiveQuote([...usDailyRows, flatSession], liveQuoteTime / 1000),
      liveQuoteTime / 1000,
      sessionStart / 1000,
    ),
    [...usDailyRows, { ...flatSession, time: sessionStart }],
  );
});

test('a zero-volume daily row that is not flat survives the quote guard', () => {
  const liveQuoteTime = Date.parse('2026-09-02T13:33:12Z');
  const moved = {
    time: liveQuoteTime,
    open: 0.36,
    high: 0.3899,
    low: 0.36,
    close: 0.3601,
    volume: 0,
  };

  assert.deepEqual(omitYahooTerminalLiveQuote([...usDailyRows, moved], liveQuoteTime / 1000), [
    ...usDailyRows,
    moved,
  ]);
});

test('an untraded session keyed at the session open is provider history and is kept', () => {
  // Sampled from Yahoo on 2026-09-19: SUMAU, XCBEU, HCHL and RAC all carry consecutive
  // flat zero-volume daily rows at 13:30Z, and the quote clock sits elsewhere. 520 of 520
  // such rows stored in production matched Yahoo's own history, so nothing may drop them.
  const sessionStart = Date.parse('2026-09-18T13:30:00Z');
  const untraded = {
    time: sessionStart,
    open: 10.25,
    high: 10.25,
    low: 10.25,
    close: 10.25,
    volume: 0,
  };
  const regularMarketTime = Date.parse('2026-08-28T20:00:00Z') / 1000;

  assert.deepEqual(omitYahooTerminalLiveQuote([...usDailyRows, untraded], regularMarketTime), [
    ...usDailyRows,
    untraded,
  ]);
});

test('a quote clock landing exactly on the session open still identifies a quote', () => {
  // FACTW's metadata on 2026-09-18 reported `regularMarketTime` at 13:30:00Z itself. The
  // key alone is therefore not proof of a session: a row stamped with the quote clock that
  // is also flat and empty recorded no trade, whatever timestamp it landed on.
  const sessionStart = Date.parse('2026-09-18T13:30:00Z');
  const quote = {
    time: sessionStart,
    open: 0.175,
    high: 0.175,
    low: 0.175,
    close: 0.175,
    volume: 0,
  };

  assert.deepEqual(
    omitYahooTerminalLiveQuote([...usDailyRows, quote], sessionStart / 1000),
    [...usDailyRows],
  );
});

test('the daily quote guard fails open without usable metadata', () => {
  const quote = {
    time: Date.parse('2026-09-02T13:33:12Z'),
    open: 138.08,
    high: 138.08,
    low: 138.08,
    close: 138.08,
    volume: 0,
  };

  for (const regularMarketTime of [undefined, null, 0, -1, Number.NaN, 'nope', {}]) {
    assert.deepEqual(
      omitYahooTerminalLiveQuote([...usDailyRows, quote], regularMarketTime),
      [...usDailyRows, quote],
      `metadata ${String(regularMarketTime)} must not drop a row`,
    );
  }
  assert.deepEqual(omitYahooTerminalLiveQuote([], Date.now() / 1000), []);
});

test('parseYahooCandles drops a flat zero-volume quote row through the daily fork', () => {
  const settledDay = Date.parse('2026-09-01T13:30:00Z') / 1000;
  const sessionOpen = Date.parse('2026-09-02T13:30:00Z') / 1000;
  const liveQuote = Date.parse('2026-09-02T13:33:12Z') / 1000;

  const candles = parseYahooCandles(
    dailyPayloadWithTerminalRow(
      [[settledDay, 136.5]],
      { time: liveQuote, open: 136.5, high: 136.5, low: 136.5, close: 136.5, volume: 0 },
      {
        regularMarketTime: liveQuote,
        currentTradingPeriod: { regular: { start: sessionOpen } },
      },
    ),
    'VST',
    '1d',
  );

  assert.deepEqual(
    candles.map((candle) => candle.time),
    [settledDay * 1000],
    'the quote row is gone and nothing was minted at the session open',
  );
});

test('the daily fork keeps an untraded session the provider itself published', () => {
  const settledDay = Date.parse('2026-09-17T13:30:00Z') / 1000;
  const untradedDay = Date.parse('2026-09-18T13:30:00Z') / 1000;

  const candles = parseYahooCandles(
    dailyPayloadWithTerminalRow(
      [[settledDay, 10.25]],
      { time: untradedDay, open: 10.25, high: 10.25, low: 10.25, close: 10.25, volume: 0 },
      {
        regularMarketTime: Date.parse('2026-08-28T20:00:00Z') / 1000,
        currentTradingPeriod: { regular: { start: untradedDay } },
      },
    ),
    'SUMAU',
    '1d',
  );

  assert.deepEqual(
    candles.map((candle) => candle.time),
    [settledDay * 1000, untradedDay * 1000],
  );
  assert.equal(candles.at(-1)?.volume, 0);
});

test('dropping the quote row hands the forming day back to the one-minute rebuild', async () => {
  // Before the guard, a flat zero-volume quote row was re-keyed onto the session open,
  // which also convinced `recoverFormingDailyCandle` the day was already present. The
  // rebuild is the thing that produces a real forming bar, so the drop has to restore it.
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const now = (SESSION_START_S + 2_400) * 1000;
  Date.now = () => now;
  const requested: string[] = [];
  const quoteClock = SESSION_START_S + 1_800;
  globalThis.fetch = (async (input) => {
    const url = String(input);
    requested.push(new URL(url).searchParams.get('interval') ?? '');
    if (url.includes('interval=1m')) return new Response(JSON.stringify(minutePayload()), { status: 200 });
    return new Response(
      JSON.stringify(
        dailyPayloadWithTerminalRow(
          [[PREVIOUS_SESSION_S, 482.67]],
          { time: quoteClock, open: 482.67, high: 482.67, low: 482.67, close: 482.67, volume: 0 },
          tradingPeriodMeta(quoteClock),
        ),
      ),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const result = await fetchStockCandlesWithProvider('^TESTX', '1d', now - 8 * DAY, now, 300, 1_000);
    assert.deepEqual(requested, ['1d', '1m']);
    assert.deepEqual(result.candles.at(-1), {
      time: SESSION_START_S * 1000,
      open: 510,
      high: 516,
      low: 495.09,
      close: 495.24,
      volume: 141_344,
      sourceProvider: 'yahoo',
    });
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test("a real delisted symbol's payload is exhaustion, and is not distinguishable from a bogus ticker", () => {
  // Captured live on 2026-09-19 from query1.finance.yahoo.com/v8/finance/chart, interval=1d.
  // FONR, ZEUS and SMLR all returned HTTP 404 with this exact body. Until now the suite stood
  // in the RANGE-level "Data doesn't exist for this range" message for this case, which is a
  // different error a live symbol gets for an out-of-window request.
  const delisted = {
    chart: {
      result: null,
      error: { code: 'Not Found', description: 'No data found, symbol may be delisted' },
    },
  };
  assert.deepEqual(parseYahooCandles(delisted, 'FONR'), []);

  // The load-bearing negative: a ticker that never existed returns the SAME body. Yahoo is
  // asserting "I have no data for this symbol", never "this symbol was delisted". Anything
  // built on this payload to mean delisting would also fire on a typo, on a renamed ticker,
  // and on the warrants and rights Yahoo has never carried -- which are live instruments.
  // See scripts/audit-tail-freshness.sh's header on that population.
  assert.deepEqual(parseYahooCandles(delisted, 'ZZQQXX9'), []);
});

test('only a single-letter dot suffix has a Yahoo alternative spelling', () => {
  assert.equal(yahooDotSuffixAlternative('BRK.B'), 'BRK-B');
  assert.equal(yahooDotSuffixAlternative('MKC.V'), 'MKC-V');
  assert.equal(yahooDotSuffixAlternative('AAC.U'), 'AAC-UN');
  for (const symbol of ['BRK-B', 'AAPL', '^GSPC', 'F5SIE.DE', '7203.T', '0700.HK', 'EURUSD=X']) {
    assert.equal(yahooDotSuffixAlternative(symbol), null, symbol);
  }
});

// Recorded from Yahoo on 2026-09-28: `BRK.B`, `AAC.U` and `AAC-U` answer HTTP 404 with this body
// on every interval, while `BRK-B` and `AAC-UN` serve full history. `VOD.L` answers HTTP 400
// `Bad Request` for a window before its listing.
const yahooNotFound = () =>
  new Response(
    JSON.stringify({
      chart: {
        result: null,
        error: { code: 'Not Found', description: 'No data found, symbol may be delisted' },
      },
    }),
    { status: 404 },
  );

const yahooPeriodPayload = (times: readonly string[]) =>
  new Response(
    JSON.stringify({
      chart: {
        result: [
          {
            meta: { exchangeTimezoneName: 'America/New_York' },
            timestamp: times.map((time) => utc(time) / 1_000),
            indicators: {
              quote: [
                {
                  open: times.map(() => 100),
                  high: times.map(() => 110),
                  low: times.map(() => 90),
                  close: times.map(() => 105),
                  volume: times.map(() => 1_000),
                },
              ],
            },
          },
        ],
        error: null,
      },
    }),
    { status: 200 },
  );

const WEEKS = ['2026-08-31T04:00:00Z', '2026-09-07T04:00:00Z'];

const withYahoo = async (
  respond: (symbol: string, interval: string) => Response,
  run: (requested: string[]) => Promise<void>,
) => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const requested: string[] = [];
  Date.now = () => utc('2026-09-12T00:00:00Z');
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input));
    const symbol = decodeURIComponent(url.pathname.split('/').at(-1)!);
    const interval = url.searchParams.get('interval') ?? '';
    requested.push(symbol);
    return respond(symbol, interval);
  }) as typeof fetch;
  try {
    await run(requested);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
};

const fetchWeeks = (symbol: string) =>
  fetchStockCandlesWithProvider(
    symbol,
    '1w',
    utc('2026-08-31T00:00:00Z'),
    utc('2026-09-12T00:00:00Z'),
    10,
    1_000,
  );

test('a dot class-share key gets weekly bars from the hyphen spelling and remembers it', async () => {
  await withYahoo(
    (symbol) => (symbol === 'BRK-B' ? yahooPeriodPayload(WEEKS) : yahooNotFound()),
    async (requested) => {
      const first = await fetchWeeks('BRK.B');
      assert.deepEqual(requested, ['BRK.B', 'BRK-B']);
      assert.deepEqual(
        first.candles.map((candle) => candle.time),
        WEEKS.map(utc),
      );
      assert.equal(first.degraded, false);

      await fetchWeeks('BRK.B');
      assert.deepEqual(requested, ['BRK.B', 'BRK-B', 'BRK-B']);
    },
  );
});

test('a dot unit key gets monthly bars from the -UN spelling', async () => {
  const months = ['2026-07-01T04:00:00Z', '2026-08-01T04:00:00Z'];
  await withYahoo(
    (symbol) => (symbol === 'AAC-UN' ? yahooPeriodPayload(months) : yahooNotFound()),
    async (requested) => {
      const result = await fetchStockCandlesWithProvider(
        'AAC.U',
        '1M',
        utc('2026-07-01T00:00:00Z'),
        utc('2026-09-01T00:00:00Z'),
        10,
        1_000,
      );
      assert.deepEqual(requested, ['AAC.U', 'AAC-UN']);
      assert.deepEqual(
        result.candles.map((candle) => candle.time),
        months.map(utc),
      );
    },
  );
});

test('an exchange suffix Yahoo serves as given is never respelled', async () => {
  for (const symbol of ['LI.V', 'F5SIE.DE']) {
    await withYahoo(
      (requestedSymbol) => (requestedSymbol === symbol ? yahooPeriodPayload(WEEKS) : yahooNotFound()),
      async (requested) => {
        const result = await fetchWeeks(symbol);
        assert.deepEqual(requested, [symbol]);
        assert.equal(result.candles.length, 2);
      },
    );
  }
});

test("a known symbol's pre-listing window is not mistaken for an unknown spelling", async () => {
  await withYahoo(
    () =>
      new Response(
        JSON.stringify({
          chart: {
            result: null,
            error: {
              code: 'Bad Request',
              description: "Data doesn't exist for startDate = 315532800, endDate = 347155200",
            },
          },
        }),
        { status: 400 },
      ),
    async (requested) => {
      const result = await fetchWeeks('VOD.L');
      assert.deepEqual(requested, ['VOD.L']);
      assert.deepEqual(result.candles, []);
    },
  );
});

test('an unknown dot key asks both spellings every time and still reads as exhausted', async () => {
  await withYahoo(
    () => yahooNotFound(),
    async (requested) => {
      const first = await fetchWeeks('ZZQQX.B');
      assert.deepEqual(first.candles, []);
      assert.equal(first.degraded, false);
      await fetchWeeks('ZZQQX.B');
      assert.deepEqual(requested, ['ZZQQX.B', 'ZZQQX-B', 'ZZQQX.B', 'ZZQQX-B']);
    },
  );
});

// Shapes recorded from Yahoo on 2026-09-28, the Monday the NYSE week went missing at the
// opening bell. A healthy `1wk` response on a period's first session carries today's bar at
// the week anchor; a later session carries it at the quote time. VST served the previous week
// until 09:45:18 New York because that row was an empty placeholder.
interface PeriodBar {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const MONDAY_SESSION = { start: utc('2026-09-28T13:30:00Z'), end: utc('2026-09-28T20:00:00Z') };
const TUESDAY_SESSION = { start: utc('2026-09-29T13:30:00Z'), end: utc('2026-09-29T20:00:00Z') };
const WEEK_OF_14TH: PeriodBar = {
  open: 144,
  high: 146.11,
  low: 139.62,
  close: 140.67,
  volume: 23_879_600,
};
const WEEK_OF_21ST: PeriodBar = {
  open: 142,
  high: 142.64,
  low: 135.98,
  close: 138.46,
  volume: 22_234_200,
};
const FRIDAY_25TH: PeriodBar = {
  open: 138.96,
  high: 140.1,
  low: 136.025,
  close: 138.46,
  volume: 4_899_200,
};
const MONDAY_28TH: PeriodBar = {
  open: 138.08,
  high: 138.33,
  low: 135.77,
  close: 136.95,
  volume: 5_100_000,
};

// The quote clock defaults to a trade three minutes into the session.
const periodChart = (
  session: { start: number; end: number },
  rows: readonly (readonly [time: number, bar: PeriodBar | null])[],
  { regularMarketTime = session.start + 180_000, regularMarketVolume = 1_587_193 } = {},
) => ({
  chart: {
    result: [
      {
        meta: {
          exchangeTimezoneName: 'America/New_York',
          regularMarketTime: regularMarketTime / 1_000,
          regularMarketVolume,
          currentTradingPeriod: {
            regular: {
              start: session.start / 1_000,
              end: session.end / 1_000,
              gmtoffset: -14_400,
              timezone: 'EDT',
            },
          },
        },
        timestamp: rows.map(([time]) => time / 1_000),
        indicators: {
          quote: [
            {
              open: rows.map(([, bar]) => bar?.open ?? null),
              high: rows.map(([, bar]) => bar?.high ?? null),
              low: rows.map(([, bar]) => bar?.low ?? null),
              close: rows.map(([, bar]) => bar?.close ?? null),
              volume: rows.map(([, bar]) => bar?.volume ?? null),
            },
          ],
        },
      },
    ],
    error: null,
  },
});

// VST's first three regular-session minutes on 2026-09-28, as Yahoo serves them now.
const MONDAY_MINUTES: readonly (readonly [number, PeriodBar])[] = [
  [
    MONDAY_SESSION.start,
    { open: 138.08, high: 138.33, low: 137.61, close: 137.67, volume: 228_693 },
  ],
  [
    MONDAY_SESSION.start + 60_000,
    { open: 137.51, high: 137.655, low: 137.27, close: 137.27, volume: 9_410 },
  ],
  [
    MONDAY_SESSION.start + 120_000,
    { open: 137.26, high: 137.31, low: 136.99, close: 137.09, volume: 32_454 },
  ],
];
const MONDAY_FOLD = { open: 138.08, high: 138.33, low: 136.99, close: 137.09, volume: 270_557 };

const withPeriodYahoo = async (
  responses: Record<string, () => Response>,
  run: (requested: string[]) => Promise<void>,
  now: number,
) => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const requested: string[] = [];
  Date.now = () => now;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    const interval = new URL(String(input)).searchParams.get('interval') ?? '';
    requested.push(interval);
    const respond = responses[interval];
    assert.ok(respond, `unexpected Yahoo interval ${interval}`);
    return respond();
  }) as typeof fetch;
  try {
    await run(requested);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
};

const json = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200 });
const weeks = (now: number) =>
  fetchStockCandlesWithProvider('VST', '1w', now - 28 * DAY, now, 10, 1_000);
const sourced = (time: number, bar: PeriodBar) => ({ time, ...bar, sourceProvider: 'yahoo' });

test("a healthy first-session week is Yahoo's anchor row and costs no extra request", async () => {
  const now = MONDAY_SESSION.start + 189_000;
  await withPeriodYahoo(
    {
      '1wk': json(
        periodChart(MONDAY_SESSION, [
          [utc('2026-09-21T04:00:00Z'), WEEK_OF_21ST],
          [utc('2026-09-28T04:00:00Z'), MONDAY_28TH],
        ]),
      ),
    },
    async (requested) => {
      const result = await weeks(now);
      assert.deepEqual(requested, ['1wk']);
      assert.deepEqual(result.candles.at(-1), sourced(utc('2026-09-28T04:00:00Z'), MONDAY_28TH));
    },
    now,
  );
});

test("an empty first-session week anchor is rebuilt from Yahoo's daily and minute bars", async () => {
  const now = MONDAY_SESSION.start + 189_000;
  await withPeriodYahoo(
    {
      '1wk': json(
        periodChart(MONDAY_SESSION, [
          [utc('2026-09-14T04:00:00Z'), WEEK_OF_14TH],
          [utc('2026-09-21T04:00:00Z'), WEEK_OF_21ST],
          [utc('2026-09-28T04:00:00Z'), null],
        ]),
      ),
      '1d': json(
        periodChart(MONDAY_SESSION, [
          [utc('2026-09-25T13:30:00Z'), FRIDAY_25TH],
          [MONDAY_SESSION.start, null],
        ]),
      ),
      '1m': json(periodChart(MONDAY_SESSION, MONDAY_MINUTES)),
    },
    async (requested) => {
      const result = await weeks(now);
      assert.deepEqual(requested, ['1wk', '1d', '1m']);
      assert.equal(result.degraded, false);
      assert.deepEqual(result.candles, [
        sourced(utc('2026-09-14T04:00:00Z'), WEEK_OF_14TH),
        sourced(utc('2026-09-21T04:00:00Z'), WEEK_OF_21ST),
        sourced(utc('2026-09-28T04:00:00Z'), MONDAY_FOLD),
      ]);
    },
    now,
  );
});

test('a rebuilt week without a provider anchor keys at the first session open', async () => {
  // The upsert accepts Yahoo's later anchor-keyed row: it is keyed earlier, which the
  // forming-period key rule allows (db.ts), and it deletes this row in the same period.
  const now = MONDAY_SESSION.start + 189_000;
  await withPeriodYahoo(
    {
      '1wk': json(periodChart(MONDAY_SESSION, [[utc('2026-09-21T04:00:00Z'), WEEK_OF_21ST]])),
      '1d': json(
        periodChart(MONDAY_SESSION, [
          [utc('2026-09-25T13:30:00Z'), FRIDAY_25TH],
          [MONDAY_SESSION.start, null],
        ]),
      ),
      '1m': json(periodChart(MONDAY_SESSION, MONDAY_MINUTES)),
    },
    async () => {
      const result = await weeks(now);
      assert.deepEqual(result.candles.at(-1), sourced(MONDAY_SESSION.start, MONDAY_FOLD));
    },
    now,
  );
});

test("a later session's missing live row folds the settled days and today at the week anchor", async () => {
  const now = TUESDAY_SESSION.start + 600_000;
  const tuesday: PeriodBar = {
    open: 137.2,
    high: 137.9,
    low: 136.8,
    close: 137.5,
    volume: 400_000,
  };
  await withPeriodYahoo(
    {
      '1wk': json(
        periodChart(TUESDAY_SESSION, [
          [utc('2026-09-21T04:00:00Z'), WEEK_OF_21ST],
          [utc('2026-09-28T04:00:00Z'), MONDAY_28TH],
          [now - 10_000, null],
        ]),
      ),
      '1d': json(
        periodChart(TUESDAY_SESSION, [
          [utc('2026-09-25T13:30:00Z'), FRIDAY_25TH],
          [MONDAY_SESSION.start, MONDAY_28TH],
          [TUESDAY_SESSION.start, tuesday],
        ]),
      ),
    },
    async (requested) => {
      const result = await fetchStockCandlesWithProvider(
        'VST',
        '1w',
        now - 28 * DAY,
        now,
        10,
        1_000,
      );
      assert.deepEqual(requested, ['1wk', '1d']);
      assert.deepEqual(
        result.candles.at(-1),
        sourced(utc('2026-09-28T04:00:00Z'), {
          open: 138.08,
          high: 138.33,
          low: 135.77,
          close: 137.5,
          volume: 5_500_000,
        }),
      );
    },
    now,
  );
});

test("a month missing its live row folds only that month's daily bars at the month anchor", async () => {
  const now = MONDAY_SESSION.start + 189_000;
  const monthToDate: PeriodBar = {
    open: 136.5,
    high: 154.9,
    low: 134.9,
    close: 138.46,
    volume: 82_717_700,
  };
  const firstOfMonth: PeriodBar = {
    open: 136.5,
    high: 154.9,
    low: 134.9,
    close: 150,
    volume: 70_000_000,
  };
  await withPeriodYahoo(
    {
      '1mo': json(
        periodChart(MONDAY_SESSION, [
          [utc('2026-08-01T04:00:00Z'), { ...monthToDate, volume: 95_774_600 }],
          [utc('2026-09-01T04:00:00Z'), monthToDate],
          [now - 9_000, null],
        ]),
      ),
      '1d': json(
        periodChart(MONDAY_SESSION, [
          [utc('2026-08-31T13:30:00Z'), { ...FRIDAY_25TH, volume: 1 }],
          [utc('2026-09-01T13:30:00Z'), firstOfMonth],
          [utc('2026-09-25T13:30:00Z'), FRIDAY_25TH],
          [MONDAY_SESSION.start, null],
        ]),
      ),
      '1m': json(periodChart(MONDAY_SESSION, MONDAY_MINUTES)),
    },
    async (requested) => {
      const result = await fetchStockCandlesWithProvider(
        'VST',
        '1M',
        now - 62 * DAY,
        now,
        10,
        1_000,
      );
      assert.deepEqual(requested, ['1mo', '1d', '1m']);
      assert.deepEqual(
        result.candles.at(-1),
        sourced(utc('2026-09-01T04:00:00Z'), {
          open: 136.5,
          high: 154.9,
          low: 134.9,
          close: MONDAY_FOLD.close,
          volume: 70_000_000 + FRIDAY_25TH.volume + MONDAY_FOLD.volume,
        }),
      );
    },
    now,
  );
});

for (const { name, now, quote } of [
  { name: 'after the closing bell', now: MONDAY_SESSION.end + 1_000, quote: {} },
  {
    // SUMAU at 12:00 New York on 2026-09-28: Yahoo keeps Friday's quote clock and carries
    // its volume forward until the next print.
    name: 'with no prints today',
    now: MONDAY_SESSION.start + 9_000_000,
    quote: { regularMarketTime: utc('2026-09-25T20:00:00Z'), regularMarketVolume: 150 },
  },
]) {
  test(`an empty week anchor ${name} costs no extra request`, async () => {
    await withPeriodYahoo(
      {
        '1wk': json(
          periodChart(
            MONDAY_SESSION,
            [
              [utc('2026-09-21T04:00:00Z'), WEEK_OF_21ST],
              [utc('2026-09-28T04:00:00Z'), null],
            ],
            quote,
          ),
        ),
      },
      async (requested) => {
        const result = await weeks(now);
        assert.deepEqual(requested, ['1wk']);
        assert.equal(result.degraded, false);
        assert.deepEqual(result.candles.at(-1), sourced(utc('2026-09-21T04:00:00Z'), WEEK_OF_21ST));
      },
      now,
    );
  });
}

test("a rate-limited daily feed costs the settled weeks nothing and cannot spend the caller's budget", async () => {
  const now = MONDAY_SESSION.start + 189_000;
  await withPeriodYahoo(
    {
      '1wk': json(
        periodChart(MONDAY_SESSION, [
          [utc('2026-09-21T04:00:00Z'), WEEK_OF_21ST],
          [utc('2026-09-28T04:00:00Z'), null],
        ]),
      ),
      '1d': () =>
        new Response('{"error":"rate limited"}', { status: 429, headers: { 'retry-after': '30' } }),
    },
    async () => {
      const startedAt = performance.now();
      const result = await fetchStockCandlesWithProvider(
        'VST',
        '1w',
        now - 28 * DAY,
        now,
        10,
        8_000,
      );
      const elapsed = performance.now() - startedAt;
      assert.equal(result.degraded, true);
      assert.deepEqual(result.candles, [sourced(utc('2026-09-21T04:00:00Z'), WEEK_OF_21ST)]);
      assert.ok(elapsed < 6_000, `rebuild took ${Math.round(elapsed)}ms, expected under 6000ms`);
    },
    now,
  );
});

test('an aborted daily request still aborts the weekly caller', async () => {
  const now = MONDAY_SESSION.start + 189_000;
  const controller = new AbortController();
  await withPeriodYahoo(
    {
      '1wk': json(
        periodChart(MONDAY_SESSION, [
          [utc('2026-09-21T04:00:00Z'), WEEK_OF_21ST],
          [utc('2026-09-28T04:00:00Z'), null],
        ]),
      ),
      '1d': () => {
        controller.abort();
        throw new DOMException('Aborted', 'AbortError');
      },
    },
    async () => {
      await assert.rejects(
        fetchStockCandlesWithProvider(
          'VST',
          '1w',
          now - 28 * DAY,
          now,
          10,
          1_000,
          controller.signal,
        ),
      );
    },
    now,
  );
});

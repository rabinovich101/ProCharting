import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SCANNER_FILTER_FIELDS,
  scannerIndicatorColumn,
  scannerTimeframePercentColumn,
} from '../../../packages/scanner-core/src/index.ts';
import {
  SCANNER_ACCURATE_EXTREME_VERSIONS,
  SCANNER_ACCURATE_CANDLESTICK_VERSIONS,
  SCANNER_ALGO_VERSION,
  scannerCompatibleAlgoVersions,
} from '../../../packages/scanner-core/src/index.ts';
import {
  SCANNER_TIMEFRAME_TO_INTERVAL,
  isInterval,
  scannerMaintainedIntervals,
  snapshotSourceInterval,
} from '../src/intervals.ts';
import {
  composeScannerRow,
  loadScannerBaseRows,
  loadScannerDirectoryRows,
  loadScannerFundamentalsRows,
  loadScannerMetricsRows,
  loadScannerTechnicals,
  parseTechnicalColumn,
  resolveScannerListingType,
  toFundamentalsBaseRow,
  toMetricsBaseRow,
} from '../src/rows.ts';
import { FUNDAMENTAL_COLUMNS, normalizeFundamentalsPayload } from '../src/tradingview.ts';

/** Minimal stand-in for the pg pool: records queries and replays canned rows. */
const fakeDb = (responses: Array<Record<string, unknown>[]>) => {
  const calls: Array<{ text: string; params: unknown[] }> = [];
  let index = 0;
  return {
    calls,
    query: async (text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      return { rows: responses[index++] ?? [], rowCount: 0 };
    },
  };
};

test('a bare column belongs to the default timeframe', () => {
  const parsed = parseTechnicalColumn('SMA50');
  assert.equal(parsed.key, 'SMA50');
  assert.equal(parsed.interval, '1d');
  assert.equal(parsed.previous, false);
  assert.equal(parsed.unsupported, false);
});

test('a suffixed column resolves to the interval that stores it', () => {
  assert.equal(parseTechnicalColumn('SMA50|60').interval, '1h');
  assert.equal(parseTechnicalColumn('RSI|1W').interval, '1w');
  assert.equal(parseTechnicalColumn('RSI|1W').key, 'RSI');
  assert.equal(parseTechnicalColumn('ATR|240').interval, '4h');
});

test('an offset column reads the previous settled bar', () => {
  const parsed = parseTechnicalColumn('EMA20[1]|60');
  assert.equal(parsed.key, 'EMA20');
  assert.equal(parsed.interval, '1h');
  assert.equal(parsed.previous, true);
  assert.equal(parsed.unsupported, false);
});

test('column names round-trip through the shared generator', () => {
  // If these ever disagree, the snapshot would be written under one name and read under another,
  // and every affected filter would quietly match nothing.
  for (const [field, length, line] of [
    ['sma', '50', undefined],
    ['ema', '200', undefined],
    ['rsi', '7', undefined],
    ['bollingerBands', '50', 'upper'],
    ['ichimokuCloud', undefined, 'lead1'],
    // The oscillators whose key carries a flattened parameter set (`Stoch.K_5_3_3`) and one
    // whose key contains dots of its own (`Stoch.RSI.K`); both must survive decomposition.
    ['stochastic', '14,3,3', 'k'],
    ['stochastic', '5,3,3', 'd'],
    ['stochastic', '14,1,3', 'k'],
    ['stochasticRsi', undefined, 'srK'],
    ['mfi', undefined, undefined],
    // The two directional keys carry a `+` and a `-` inside the key itself, which is the one
    // shape the `[n]`/`|tf` decomposition has never had to carry before.
    ['dmi', undefined, 'plusDi'],
    ['dmi', undefined, 'minusDi'],
    ['cci', undefined, undefined],
    ['adx', undefined, undefined],
  ] as const) {
    const bare = scannerIndicatorColumn(field, length, undefined, 0, line);
    const suffixed = scannerIndicatorColumn(field, length, '60', 0, line);
    assert.equal(parseTechnicalColumn(suffixed).key, bare);
    assert.equal(parseTechnicalColumn(bare).key, bare);
  }
});

test('a Change % or Gap % column reads the bare change and gap keys of its interval', () => {
  // `metrics.ts` writes `change` and `gap` on every interval, so the weekly chip needs no new key.
  for (const [field, key] of [
    ['changePercent', 'change'],
    ['gapPercent', 'gap'],
  ] as const) {
    const parsed = parseTechnicalColumn(scannerTimeframePercentColumn(field, '1W')!);
    assert.equal(parsed.key, key);
    assert.equal(parsed.interval, '1w');
    assert.equal(parsed.previous, false);
    assert.equal(parsed.unsupported, false);
  }
});

test('a timeframe the snapshot does not maintain is reported, never silently empty', async () => {
  const db = fakeDb([]);
  const result = await loadScannerTechnicals(db, 'stocks', ['RSI|5'], 'scanner-v1', ['1d', '1h']);
  assert.deepEqual(result.unsupported, ['RSI|5']);
  assert.deepEqual(result.bySymbol, {});
  assert.equal(db.calls.length, 0);
});

test('a two-hour column reads the derived 2h row, never the hourly one', () => {
  for (const [column, key, previous] of [
    ['RSI|120', 'RSI', false],
    ['DonchCh20.Upper|120', 'DonchCh20.Upper', false],
    ['RSI[1]|120', 'RSI', true],
    ['change|120', 'change', false],
    ['gap|120', 'gap', false],
    ['STD|120', 'STD', false],
    ['STA|120', 'STA', false],
    ['MPD|120', 'MPD', false],
    ['ATLOK|120', 'ATLOK', false],
  ] as const) {
    assert.deepEqual(parseTechnicalColumn(column), {
      column,
      interval: '2h',
      key,
      previous,
      unsupported: false,
    });
  }
  // The same key on the hourly row is a different value: `RSI|120` once read `RSI|60`.
  assert.equal(parseTechnicalColumn('RSI|60').interval, '1h');
});

test('two-hour and hourly columns are read from their own rows in one scan', async () => {
  const db = fakeDb([
    [{ symbol: 'NVDA', c0: '41.5' }],
    [{ symbol: 'NVDA', c0: '55.25', c1: '53' }],
  ]);
  const result = await loadScannerTechnicals(
    db,
    'stocks',
    ['RSI|60', 'RSI|120', 'RSI[1]|120'],
    SCANNER_ALGO_VERSION,
    ['1d', '1h', '2h'],
  );
  assert.deepEqual(result.unsupported, []);
  assert.deepEqual(
    db.calls.map((call) => call.params[1]),
    ['1h', '2h'],
  );
  assert.match(db.calls[1].text, /values ->> \$4 as "c0", previous_values ->> \$5 as "c1"/);
  assert.deepEqual(db.calls[1].params.slice(3), ['RSI', 'RSI']);
  assert.deepEqual(result.bySymbol.NVDA, { 'RSI|60': 41.5, 'RSI|120': 55.25, 'RSI[1]|120': 53 });
  assert.deepEqual([...(result.symbolsByInterval.get('2h') ?? [])], ['NVDA']);
});

test('a two-hour column is unsupported where its 1h source is not maintained', async () => {
  const db = fakeDb([]);
  // `scannerMaintainedIntervals` adds `2h` only beside `1h`, so this list is what a deployment
  // without hourly snapshots passes.
  const result = await loadScannerTechnicals(db, 'stocks', ['RSI|120'], SCANNER_ALGO_VERSION, ['1d']);
  assert.deepEqual(result.unsupported, ['RSI|120']);
  assert.equal(db.calls.length, 0);
});

test('2h is maintained exactly when its 1h source is, and never configured on its own', () => {
  assert.deepEqual(scannerMaintainedIntervals(['1d', '1h', '4h']), ['1d', '1h', '4h', '2h']);
  assert.deepEqual(scannerMaintainedIntervals(['1d', '4h']), ['1d', '4h']);
  assert.equal(SCANNER_TIMEFRAME_TO_INTERVAL['120'], '2h');
  assert.equal(snapshotSourceInterval('2h'), '1h');
  assert.equal(snapshotSourceInterval('1h'), '1h');
  // The lake vocabulary stays the lake's: SCANNER_SNAPSHOT_INTERVALS and the data-quality service
  // validate against it, and no candle is ever read at `2h`.
  assert.equal(isInterval('2h'), false);
});

test('session-derived candle fields read separate keys from the hourly snapshot', async () => {
  assert.deepEqual(parseTechnicalColumn('Candle.Doji|120'), {
    column: 'Candle.Doji|120',
    interval: '1h',
    key: 'Candle.Doji|120',
    previous: false,
    unsupported: false,
  });
  assert.equal(parseTechnicalColumn('Candle.Ready|120').key, 'Candle.Ready|120');
  assert.equal(parseTechnicalColumn('Candle.Doji|60').key, 'Candle.Doji');
  assert.equal(parseTechnicalColumn('Candle.Doji|240').interval, '1h');
  assert.equal(parseTechnicalColumn('Candle.Doji|240').key, 'Candle.Doji|240');
  assert.equal(parseTechnicalColumn('ATR|240').interval, '4h');
  const db = fakeDb([[{ symbol: 'AAPL', c0: '1', c1: '1', c2: '0', c3: '1' }]]);
  const result = await loadScannerTechnicals(
    db,
    'stocks',
    ['Candle.Doji|120', 'Candle.Ready|120', 'Candle.Doji|240', 'Candle.Ready|240'],
    SCANNER_ALGO_VERSION,
    ['1h'],
  );
  assert.deepEqual(db.calls[0].params.slice(3), [
    SCANNER_ACCURATE_CANDLESTICK_VERSIONS,
    'Candle.Doji|120', 'Candle.Ready|120', 'Candle.Doji|240', 'Candle.Ready|240',
  ]);
  assert.deepEqual(result.bySymbol.AAPL, {
    'Candle.Doji|120': 1,
    'Candle.Ready|120': 1,
    'Candle.Doji|240': 0,
    'Candle.Ready|240': 1,
  });
});

test('technicals are read once per interval and projected key by key', async () => {
  const db = fakeDb([
    [{ symbol: 'AAPL', c0: '190.5', c1: '188.25' }],
    [{ symbol: 'AAPL', c0: '191.75' }],
  ]);
  const result = await loadScannerTechnicals(
    db,
    'stocks',
    ['SMA50', 'SMA50[1]', 'RSI|60'],
    'scanner-v1',
    ['1d', '1h'],
  );
  assert.equal(db.calls.length, 2, 'one read per interval, not one per column');
  assert.deepEqual(result.unsupported, []);
  assert.deepEqual(result.bySymbol, {
    AAPL: { SMA50: 190.5, 'SMA50[1]': 188.25, 'RSI|60': 191.75 },
  });
  // Keys travel as bound parameters; the statement must never interpolate them.
  assert.ok(db.calls[0]!.params.includes('SMA50'));
  assert.ok(!db.calls[0]!.text.includes('SMA50'));
});

test('the symbols an interval holds are reported whether or not they carry a value', async () => {
  // The row set, not the value set. A symbol whose projections are all null has a series the
  // snapshot maintains and has not written this key for yet -- which is what a sweep exists to
  // fill. A symbol with no row at all can never gain the key, whatever runs. Collapsing the two
  // is what had a finished weekly sweep reporting the whole daily universe as still calculating.
  const db = fakeDb([
    [
      { symbol: 'AAPL', c0: '1' },
      { symbol: 'MSFT', c0: null },
    ],
    [{ symbol: 'AAPL', c0: '1' }],
  ]);
  const result = await loadScannerTechnicals(db, 'stocks', ['ATLOK', 'ATLOK|1W'], 'scanner-v1', [
    '1d',
    '1w',
  ]);
  assert.deepEqual([...(result.symbolsByInterval.get('1d') ?? [])].sort(), ['AAPL', 'MSFT']);
  assert.deepEqual([...(result.symbolsByInterval.get('1w') ?? [])], ['AAPL'], 'MSFT has no 1w row');
  assert.deepEqual(result.bySymbol, { AAPL: { ATLOK: 1, 'ATLOK|1W': 1 } });
});

test('a symbol without fundamentals still appears, carrying only its technical data', async () => {
  const db = fakeDb([
    [
      {
        symbol: 'SPY',
        as_of: 1_700_000_000_000,
        close: 500,
        high: 505,
        low: 495,
        volume: 1_000,
        quote_volume: 500_000,
        metric_values: { change: 1.5, change_abs: 7.4, SMA50: 480, RSI: 61 },
        updated_at: '2026-01-01T00:00:00.000Z',
        name: null,
        market: null,
        currency: null,
        sector: null,
        industry: null,
        country: null,
        icon_url: null,
        index_ids: null,
        earnings_next_date: null,
        earnings_date: null,
        fundamental_values: null,
      },
    ],
  ]);
  const { rows } = await loadScannerBaseRows(db, 'stocks', 'scanner-v1');
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.ok(row);
  // A fundamentals outage must not shrink the technical universe.
  assert.equal(row.symbol, 'SPY');
  assert.equal(row.price, 500);
  assert.equal(row.changePercent, 1.5);
  assert.equal(row.technicals?.SMA50, 480);
  assert.equal(row.sector, undefined);
  assert.equal(row.marketCap, undefined);
  assert.equal(row.currency, 'USD');
});

test('change from open and volume change are read off the stored bar pair', async () => {
  const base = {
    as_of: 1_700_000_000_000,
    high: 344,
    low: 335,
    quote_volume: 1,
    updated_at: '2026-01-01T00:00:00.000Z',
    fundamental_values: null,
  };
  const db = fakeDb([
    [
      // `->>` hands the previous volume back as text.
      { ...base, symbol: 'AAPL', close: 341.07, volume: 30_000_000, previous_volume: '24000000', metric_values: { open: 336.04 } },
      // A flat, untraded prior session has a volume change but no percentage.
      { ...base, symbol: 'FLAT', close: 10, volume: 500, previous_volume: '0', metric_values: { open: 10 } },
      // A listing's first bar is stored with its open but no previous bar.
      { ...base, symbol: 'NEW', close: 10.5, volume: 500, previous_volume: null, metric_values: { open: 10 } },
      // A row without an open has no change from open.
      { ...base, symbol: 'BARE', close: 10, volume: 500, previous_volume: '400', metric_values: {} },
    ],
  ]);
  const { rows } = await loadScannerBaseRows(db, 'stocks', 'scanner-v1');
  assert.ok(db.calls[0]?.text.includes("metrics.previous_values ->> 'volume' as previous_volume"));
  const [aapl, flat, fresh, bare] = rows;
  assert.ok(aapl && flat && fresh && bare);
  assert.ok(Math.abs((aapl.changeFromOpen ?? Number.NaN) - 5.03) < 1e-9);
  assert.equal(aapl.volumeChange, 6_000_000);
  assert.equal(aapl.volumeChangePercent, 25);
  assert.equal(flat.changeFromOpen, 0);
  assert.equal(flat.volumeChange, 500);
  assert.equal(flat.volumeChangePercent, undefined);
  assert.equal(fresh.changeFromOpen, 0.5);
  assert.ok(!('volumeChange' in fresh));
  assert.ok(!('volumeChangePercent' in fresh));
  assert.ok(!('changeFromOpen' in bare));
  assert.equal(bare.volumeChangePercent, 25);
});

test('every extended-hours column the fetch stores reaches the scanner row', async () => {
  // The fetch maps columns to props in tradingview.ts and the row copies props in rows.ts. Neither
  // list is typed against ScannerRow, so a prop missing from one is stored and never screened.
  const columns = FUNDAMENTAL_COLUMNS.filter(
    (column) => column.startsWith('premarket_') || column.startsWith('postmarket_'),
  );
  assert.equal(columns.length, 17);
  const fields = FUNDAMENTAL_COLUMNS.map((column, index) =>
    column === 'name' ? 'TEST' : column === 'type' ? 'stock' : columns.includes(column) ? index + 0.5 : null,
  );
  const [fetched] = normalizeFundamentalsPayload({ data: [{ s: 'NASDAQ:TEST', d: fields }] });
  assert.ok(fetched);
  const props = Object.keys(fetched.values);
  // The stored names must be the filter fields the app sends, or a filter matches nobody.
  assert.deepEqual(
    [...props].sort(),
    SCANNER_FILTER_FIELDS.filter(
      (field) => field.startsWith('premarket') || field.startsWith('postmarket'),
    ).sort(),
  );
  const db = fakeDb([
    [
      {
        symbol: 'TEST',
        as_of: 1_700_000_000_000,
        close: 10,
        high: 11,
        low: 9,
        volume: 100,
        quote_volume: 1_000,
        updated_at: '2026-01-01T00:00:00.000Z',
        metric_values: {},
        fundamental_values: fetched.values,
      },
    ],
  ]);
  const { rows } = await loadScannerBaseRows(db, 'stocks', 'scanner-v1');
  const row = rows[0] as unknown as Record<string, unknown> | undefined;
  assert.ok(row);
  for (const prop of props) {
    assert.equal(row[prop], fetched.values[prop], `${prop} must reach the scanner row`);
  }
});

test('each row reaches the chart by its own lake key, dots included', async () => {
  const listing = (symbol: string) => ({
    symbol,
    as_of: 1_700_000_000_000,
    close: 400,
    high: 401,
    low: 399,
    volume: 10,
    quote_volume: 4_000,
    metric_values: {},
    updated_at: '2026-01-01T00:00:00.000Z',
    name: 'Listing',
    market: 'NYSE',
    currency: 'USD',
    sector: 'Finance',
    industry: null,
    country: 'United States',
    icon_url: null,
    index_ids: symbol === 'BRK.B' ? ['SP:SPX'] : [],
    earnings_next_date: null,
    earnings_date: null,
    fundamental_values: symbol === 'BRK.B' ? { marketCap: 900 } : {},
  });
  const db = fakeDb([[listing('BRK.B'), listing('BRK-B'), listing('AAC.U'), listing('F5SIE.DE')]]);
  const { rows } = await loadScannerBaseRows(db, 'stocks', 'scanner-v1');
  // `BRK.B` and `BRK-B` are two lake keys; one id for both hid one of them on a later page.
  // Yahoo serves neither `AAC-U` nor `F5SIE-DE`, which a dot-to-hyphen id used to open.
  assert.deepEqual(
    rows.map((row) => [row.symbol, row.id]),
    [
      ['BRK.B', 'STOCK:BRK.B'],
      ['BRK-B', 'STOCK:BRK-B'],
      ['AAC.U', 'STOCK:AAC.U'],
      ['F5SIE.DE', 'STOCK:F5SIE.DE'],
    ],
  );
  assert.deepEqual(rows[0]?.indexIds, ['SP:SPX']);
  assert.equal(rows[0]?.marketCap, 900);
});

test('the new oscillator columns are projected under the keys the snapshot writes', async () => {
  // The read path binds each key as a parameter, so a key that decomposes wrongly does not error
  // -- it silently returns nothing and the filter matches nobody. This pins the whole round trip.
  const db = fakeDb([
    [{ symbol: 'AAPL', c0: '77.97', c1: '89.52', c2: '56.76', c3: '79.94', c4: '65.58' }],
    [{ symbol: 'AAPL', c0: '43.21' }],
  ]);
  const columns = [
    'Stoch.K',
    'Stoch.K[1]',
    'Stoch.K_14_1_3',
    'Stoch.RSI.K',
    'MoneyFlow',
    'MoneyFlow|1W',
  ];
  const result = await loadScannerTechnicals(db, 'stocks', columns, 'scanner-v1', ['1d', '1w']);
  assert.deepEqual(result.unsupported, []);
  assert.deepEqual(result.bySymbol, {
    AAPL: {
      'Stoch.K': 77.97,
      'Stoch.K[1]': 89.52,
      'Stoch.K_14_1_3': 56.76,
      'Stoch.RSI.K': 79.94,
      MoneyFlow: 65.58,
      'MoneyFlow|1W': 43.21,
    },
  });
  // The daily read asks for the bare keys; the offset and the timeframe are stripped off first.
  const daily = db.calls[0]!;
  assert.deepEqual(daily.params.slice(3), ['Stoch.K', 'Stoch.K', 'Stoch.K_14_1_3', 'Stoch.RSI.K', 'MoneyFlow']);
  assert.ok(daily.text.includes('previous_values ->>'), 'the offset column reads the previous bar');
  assert.equal(db.calls[1]!.params[1], '1w');
});

test('the directional keys survive a jsonb projection despite their + and - signs', async () => {
  // `ADX+DI` is TradingView's own column name and now ours. The key is bound as a parameter
  // rather than interpolated, so the signs are data -- but only if `parseTechnicalColumn` splits
  // the offset and the timeframe off without touching them. A wrong split does not error: it
  // silently returns nothing, and every directional filter matches nobody.
  const db = fakeDb([
    [{ symbol: 'AAPL', c0: '25.36', c1: '28.29', c2: '20.75', c3: '14.85', c4: '103.82' }],
    [{ symbol: 'AAPL', c0: '31.40' }],
  ]);
  const columns = ['ADX+DI', 'ADX+DI[1]', 'ADX-DI', 'ADX', 'CCI20', 'ADX+DI|1W'];
  const result = await loadScannerTechnicals(db, 'stocks', columns, 'scanner-v1', ['1d', '1w']);
  assert.deepEqual(result.unsupported, []);
  assert.deepEqual(result.bySymbol, {
    AAPL: {
      'ADX+DI': 25.36,
      'ADX+DI[1]': 28.29,
      'ADX-DI': 20.75,
      ADX: 14.85,
      CCI20: 103.82,
      'ADX+DI|1W': 31.4,
    },
  });
  const daily = db.calls[0]!;
  assert.deepEqual(daily.params.slice(3), ['ADX+DI', 'ADX+DI', 'ADX-DI', 'ADX', 'CCI20']);
  assert.ok(daily.text.includes('previous_values ->>'), 'the offset column reads the previous bar');
  assert.equal(db.calls[1]!.params[1], '1w');
});

test('a rollout reads the previous writer version, and the version reads itself', () => {
  // What stops an additive bump emptying the scanner: the reader accepts the rows already in the
  // table. If this ever narrows to the current version alone, deploying is an outage.
  const compatible = scannerCompatibleAlgoVersions(SCANNER_ALGO_VERSION);
  assert.ok(compatible.includes(SCANNER_ALGO_VERSION), 'a version must read its own rows');
  assert.ok(compatible.length > 1, 'a bump must keep reading the version it replaces');
  assert.ok(
    SCANNER_ACCURATE_EXTREME_VERSIONS.includes(SCANNER_ALGO_VERSION),
    'rows this version writes carry current extremes',
  );
});

test('an older compatible row keeps the extremes it computed correctly', async () => {
  // The extremes are withheld by the version that wrote them, not by "not the newest". Holding
  // them back on every older row would take New high / New low dark for a whole additive rebuild,
  // which is a regression the rebuild does not need.
  const olderAccurate = SCANNER_ACCURATE_EXTREME_VERSIONS.find(
    (version) => version !== SCANNER_ALGO_VERSION,
  );
  assert.ok(olderAccurate, 'at least one prior version wrote current extremes');
  const row = (algoVersion: string) => ({
    symbol: 'SPY', algo_version: algoVersion, as_of: 1_700_000_000_000,
    close: 500, high: 505, low: 495, volume: 1_000, quote_volume: 500_000,
    metric_values: { SMA50: 480, 'High.52W': 512, 'Low.52W': 400 },
    updated_at: '2026-01-01T00:00:00.000Z',
    name: null, market: null, currency: null, sector: null, industry: null, country: null,
    icon_url: null, index_ids: null, earnings_next_date: null, earnings_date: null,
    fundamental_values: null,
  });

  const accurate = await loadScannerBaseRows(fakeDb([[row(olderAccurate)]]), 'stocks', SCANNER_ALGO_VERSION);
  assert.equal(accurate.rows[0]?.technicals?.['High.52W'], 512);
  assert.equal(accurate.rows[0]?.technicals?.SMA50, 480);

  // A row from before the extremes were corrected still serves its indicators and still counts as
  // part of the universe -- only the extremes are withheld.
  const stale = await loadScannerBaseRows(fakeDb([[row('scanner-v3')]]), 'stocks', SCANNER_ALGO_VERSION);
  assert.equal(stale.rows.length, 1);
  assert.equal(stale.rows[0]?.technicals?.SMA50, 480);
  assert.equal('High.52W' in (stale.rows[0]?.technicals ?? {}), false);
});

/*
 * The by-source rows (`SCANNER_BASE_ROWS_BY_SOURCE`) against the joined read: the same row, key
 * for key and in the same key order, from the same three table rows. The joined row is built the
 * way the statement builds it, `coalesce(nullif(fundamentals.market, ''), directory.exchange)`
 * with the directory joined for stocks only; the PostgreSQL suite checks the same against the real
 * statement.
 */
const metricsPart = (symbol: string, algoVersion: string, overrides: Record<string, unknown> = {}) => ({
  symbol,
  algo_version: algoVersion,
  as_of: 1_700_000_000_000,
  close: 101.5,
  high: 103,
  low: 99,
  volume: 2_000_000,
  previous_volume: '1600000',
  quote_volume: 203_000_000,
  metric_values: {
    open: 100,
    change: 1.5,
    change_abs: 1.5,
    SMA20: 98,
    SMA50: 95,
    RSI: 61,
    'MACD.macd': 0.4,
    'High.52W': 120,
    'Low.52W': 80,
    'Perf.W': 2.1,
    gap: 0.3,
    average_volume_10d_calc: 1_800_000,
    candle_flag_not_projected: 1,
  },
  updated_at: '2026-01-01T00:00:00.123Z',
  ...overrides,
});

const fundamentalsPart = (symbol: string, overrides: Record<string, unknown> = {}) => ({
  symbol,
  name: `${symbol} Inc`,
  market: 'NASDAQ',
  currency: 'USD',
  sector: 'Technology Services',
  industry: 'Packaged Software',
  country: 'United States',
  icon_url: 'https://example.test/icon.svg',
  index_ids: ['SP:SPX', 'NASDAQ:NDX'],
  earnings_next_date: 1_700_500_000_000,
  earnings_date: 1_699_000_000_000,
  fundamental_values: { marketCap: 3e12, peRatio: 31.2, dividendYield: 0.5, notAField: 7 },
  ...overrides,
});

const FUNDAMENTALS_COLUMNS = [
  'name', 'currency', 'sector', 'industry', 'country', 'icon_url', 'index_ids',
  'earnings_next_date', 'earnings_date', 'fundamental_values',
] as const;

/** The row the joined statement hands back for these three rows. */
// AVGO on 2026-12-10: the previous week's and month's closes TradingView reports as
// `close[1]|1W` / `close[1]|1M`, as the daily row stores them, at TradingView's price that day.
const AVGO_PERIOD_CLOSES = { previous_week_close: 317.18, previous_month_close: 324.3 };
const avgoMetricsPart = () => {
  const base = metricsPart('AVGO', SCANNER_ALGO_VERSION, { close: '324.79' });
  return { ...base, metric_values: { ...base.metric_values, ...AVGO_PERIOD_CLOSES } };
};

test('Chg % 1W and 1M measure the price against the daily row’s previous week and month closes', async () => {
  const { rows } = await loadScannerMetricsRows(
    fakeDb([[{ ...avgoMetricsPart(), missing_snapshots: 0 }]]),
    'stocks',
    SCANNER_ALGO_VERSION,
  );
  const avgo = rows[0]!;
  // TradingView showed +2.40 and +0.15.
  assert.equal(avgo.changePercent1w!.toFixed(2), '2.40');
  assert.equal(avgo.changePercent1m!.toFixed(2), '0.15');
  assert.equal(avgo.previousWeekClose, 317.18);
  assert.equal(avgo.previousMonthClose, 324.3);

  // A row written before the keys carries neither prop until its next daily write.
  const legacy = await loadScannerBaseRows(
    fakeDb([[{ ...metricsPart('OLD', SCANNER_ALGO_VERSION), missing_snapshots: 0 }]]),
    'stocks',
    SCANNER_ALGO_VERSION,
  );
  assert.ok(!('changePercent1w' in legacy.rows[0]!));
  assert.ok(!('changePercent1m' in legacy.rows[0]!));
});

/** A `symbol_directory` row as both readers select it. */
interface DirectoryPart {
  exchange: string;
  instrument_type?: string;
  home_exchange?: string | null;
  listings_checked?: boolean;
}

const joinedRow = (
  venue: 'stocks' | 'indices',
  metrics: Record<string, unknown>,
  fundamentals: Record<string, unknown> | undefined,
  directory: DirectoryPart | undefined,
) => {
  const fundamentalsMarket = fundamentals?.market;
  // The join condition: only a stock row reads the directory.
  const joined = venue === 'stocks' ? directory : undefined;
  return {
    ...metrics,
    missing_snapshots: 0,
    ...Object.fromEntries(FUNDAMENTALS_COLUMNS.map((column) => [column, fundamentals?.[column] ?? null])),
    market:
      typeof fundamentalsMarket === 'string' && fundamentalsMarket !== ''
        ? fundamentalsMarket
        : (joined?.exchange ?? null),
    instrument_type: joined?.instrument_type ?? null,
    home_exchange: joined?.home_exchange ?? null,
    listings_checked: joined?.listings_checked ?? false,
  };
};

const directoryBaseRow = (directory: DirectoryPart | undefined) =>
  directory && {
    exchange: directory.exchange,
    listingType: resolveScannerListingType(directory),
  };

test('a composed base row is the joined row, key for key and in key order', async () => {
  const cases: Array<{
    label: string;
    venue: 'stocks' | 'indices';
    metrics: Record<string, unknown>;
    fundamentals?: Record<string, unknown>;
    directory?: DirectoryPart;
    listingType?: string;
  }> = [
    { label: 'stock with fundamentals', venue: 'stocks', metrics: metricsPart('AAPL', SCANNER_ALGO_VERSION), fundamentals: fundamentalsPart('AAPL'), directory: { exchange: 'NASDAQ', instrument_type: 'stock', listings_checked: true }, listingType: 'US listing only' },
    { label: 'dual-listed stock', venue: 'stocks', metrics: metricsPart('TSEM', SCANNER_ALGO_VERSION), fundamentals: fundamentalsPart('TSEM'), directory: { exchange: 'NASDAQ', instrument_type: 'stock', home_exchange: 'TASE', listings_checked: true }, listingType: 'Dual-listed' },
    { label: 'depositary receipt, named by its type before any listing pass', venue: 'stocks', metrics: metricsPart('TSM', SCANNER_ALGO_VERSION), fundamentals: fundamentalsPart('TSM'), directory: { exchange: 'NYSE', instrument_type: 'dr' }, listingType: 'Depositary receipt' },
    { label: 'stock no listing pass has checked', venue: 'stocks', metrics: metricsPart('NEW', SCANNER_ALGO_VERSION), fundamentals: fundamentalsPart('NEW'), directory: { exchange: 'NASDAQ', instrument_type: 'stock' } },
    { label: 'fund with a directory exchange only', venue: 'stocks', metrics: metricsPart('SPY', SCANNER_ALGO_VERSION), directory: { exchange: 'NYSE Arca', instrument_type: 'fund', listings_checked: true } },
    { label: 'stock with its week and month bars', venue: 'stocks', metrics: avgoMetricsPart(), fundamentals: fundamentalsPart('AVGO'), directory: { exchange: 'NASDAQ' } },
    { label: 'stock in neither table', venue: 'stocks', metrics: metricsPart('ZZZ', SCANNER_ALGO_VERSION, { previous_volume: null, metric_values: {} }) },
    { label: 'index, whose venue skips the directory', venue: 'indices', metrics: metricsPart('SPX', SCANNER_ALGO_VERSION), fundamentals: fundamentalsPart('SPX', { market: '' }), directory: { exchange: 'CBOE', instrument_type: 'dr' } },
    { label: 'empty fundamentals market falls back to the exchange', venue: 'stocks', metrics: metricsPart('BRK.B', SCANNER_ALGO_VERSION), fundamentals: fundamentalsPart('BRK.B', { market: '' }), directory: { exchange: 'NYSE' } },
    { label: 'whitespace market does not fall back', venue: 'stocks', metrics: metricsPart('WS', SCANNER_ALGO_VERSION), fundamentals: fundamentalsPart('WS', { market: '   ', name: '' }), directory: { exchange: 'NYSE' } },
    { label: 'older version withholds the extremes', venue: 'stocks', metrics: metricsPart('OLD', 'scanner-v3', { as_of: null, quote_volume: null }), fundamentals: fundamentalsPart('OLD', { index_ids: [], icon_url: null, sector: '  ', fundamental_values: {} }) },
  ];
  for (const { label, venue, metrics, fundamentals, directory, listingType } of cases) {
    const legacy = await loadScannerBaseRows(
      fakeDb([[joinedRow(venue, metrics, fundamentals, directory)]]),
      venue,
      SCANNER_ALGO_VERSION,
    );
    const composed = composeScannerRow(
      venue,
      toMetricsBaseRow(metrics),
      fundamentals ? toFundamentalsBaseRow(fundamentals) : undefined,
      directoryBaseRow(directory),
    );
    assert.equal(composed.listingType, listingType, `${label}: listing type`);
    assert.deepStrictEqual(composed, legacy.rows[0], label);
    assert.deepEqual(Object.keys(composed), Object.keys(legacy.rows[0] ?? {}), `${label}: key order`);
    assert.equal(JSON.stringify(composed), JSON.stringify(legacy.rows[0]), label);
  }
});

test('the by-source readers project the joined statement\'s columns, without the joins', async () => {
  const db = fakeDb([
    [{ ...metricsPart('AAPL', SCANNER_ALGO_VERSION), missing_snapshots: 3 }, metricsPart('OLD', 'scanner-v3', { as_of: 1_800_000_000_000 })],
    [fundamentalsPart('AAPL')],
    [
      { symbol: 'SPY', exchange: 'NYSE Arca', instrument_type: 'fund', home_exchange: null, listings_checked: true },
      { symbol: 'TSEM', exchange: 'NASDAQ', instrument_type: 'stock', home_exchange: 'TASE', listings_checked: true },
    ],
  ]);
  const metrics = await loadScannerMetricsRows(db, 'stocks', SCANNER_ALGO_VERSION, '2026-01-01 00:00:00.123456+00');
  assert.deepEqual(metrics.rows.map((row) => row.symbol), ['AAPL', 'OLD']);
  assert.deepEqual(metrics.upgradingSymbols, ['OLD']);
  assert.equal(metrics.missing, 3);
  assert.equal(metrics.asOf, 1_800_000_000_000);
  const metricsCall = db.calls[0];
  assert.match(metricsCall!.text, /metrics\.updated_at >= \$4::timestamptz/);
  assert.doesNotMatch(metricsCall!.text, /join public\.(scanner_fundamentals|symbol_directory)/);
  assert.equal(metricsCall!.params[3], '2026-01-01 00:00:00.123456+00', 'the stamp is bound as read');
  assert.deepEqual(metricsCall!.params.slice(0, 3), ['stocks', '1d', scannerCompatibleAlgoVersions(SCANNER_ALGO_VERSION)]);

  const fundamentals = await loadScannerFundamentalsRows(db);
  assert.equal(fundamentals.get('AAPL')?.market, 'NASDAQ');
  assert.match(db.calls[1]!.text, /values as fundamental_values\s+from public\.scanner_fundamentals/);
  const directoryRows = await loadScannerDirectoryRows(db);
  assert.deepEqual(
    [...directoryRows],
    [
      ['SPY', { exchange: 'NYSE Arca', listingType: undefined }],
      ['TSEM', { exchange: 'NASDAQ', listingType: 'Dual-listed' }],
    ],
  );
  assert.match(
    db.calls[2]!.text,
    /^select symbol, exchange, instrument_type, home_exchange,\s+listings_fetched_at is not null as listings_checked\s+from public\.symbol_directory$/,
  );

  const full = await loadScannerMetricsRows(fakeDb([[]]), 'stocks', SCANNER_ALGO_VERSION);
  assert.deepEqual(full, { rows: [], upgradingSymbols: [], missing: 0, asOf: null });
});

test('Rel vol is the volume over the mean of the 10 bars before it, the stored value without that mean', async () => {
  // GPI on 2026-12-10: 469,862 against the previous ten's 143,057; the stored value used the ten
  // ending at the bar itself.
  const gpi = metricsPart('GPI', SCANNER_ALGO_VERSION, {
    volume: '469862',
    previous_average_volume_10d: '143057',
  });
  const stored = { ...gpi, metric_values: { ...gpi.metric_values, relative_volume_10d_calc: 2.65 } };
  const legacy = await loadScannerBaseRows(
    fakeDb([[{ ...joinedRow('stocks', stored, fundamentalsPart('GPI'), { exchange: 'NYSE' }) }]]),
    'stocks',
    SCANNER_ALGO_VERSION,
  );
  const composed = composeScannerRow('stocks', toMetricsBaseRow(stored), toFundamentalsBaseRow(fundamentalsPart('GPI')), directoryBaseRow({ exchange: 'NYSE' }));
  for (const row of [legacy.rows[0]!, composed]) {
    assert.equal(row.relativeVolume10d!.toFixed(2), '3.28');
    assert.equal(row.technicals.relative_volume_10d_calc, row.relativeVolume10d);
  }
  assert.equal(JSON.stringify(composed), JSON.stringify(legacy.rows[0]));

  const notRebuilt = toMetricsBaseRow({ ...stored, previous_average_volume_10d: null });
  assert.equal(notRebuilt.technicals.relative_volume_10d_calc, 2.65);
  assert.deepEqual(notRebuilt.metricProps.find(([prop]) => prop === 'relativeVolume10d'), ['relativeVolume10d', 2.65]);
});

test('a timeframe-suffixed Rel vol reads the same definition; its previous bar stays as stored', async () => {
  const db = fakeDb([[{ symbol: 'GPI', c0: '3.2845', c1: '1.2' }]]);
  const result = await loadScannerTechnicals(
    db,
    'stocks',
    ['relative_volume_10d_calc|60', 'relative_volume_10d_calc[1]|60'],
    SCANNER_ALGO_VERSION,
    ['1d', '1h'],
  );
  assert.deepEqual(result.bySymbol.GPI, {
    'relative_volume_10d_calc|60': 3.2845,
    'relative_volume_10d_calc[1]|60': 1.2,
  });
  const text = db.calls[0]!.text;
  assert.match(text, /coalesce\(\(\(values ->> 'volume'\)::float8\s+\/ nullif\(\(previous_values ->> 'average_volume_10d_calc'\)::float8, 0\)\)::text,\s+values ->> \$4\) as "c0"/);
  assert.match(text, /previous_values ->> \$5 as "c1"/);
});

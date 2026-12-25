import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import {
  applyTerminalQuoteRepair,
  explainTerminalQuoteRows,
  getTerminalRepairHeaders,
  isCandleReadBounded,
  openTerminalQuoteAudit,
  parseTerminalRepairArgs,
  planTerminalQuoteRepair,
  repairTerminalQuotes,
  selectTerminalQuoteRows,
  type TerminalQuoteRow,
} from '../src/repair-terminal-quotes.ts';
import type { DbQueryExecutor } from '../src/db.ts';

const sessions = [
  {
    date: '2026-03-06',
    openTime: Date.parse('2026-03-06T14:30:00Z'),
    closeTime: Date.parse('2026-03-06T21:00:00Z'),
  },
  {
    date: '2026-03-09',
    openTime: Date.parse('2026-03-09T13:30:00Z'),
    closeTime: Date.parse('2026-03-09T20:00:00Z'),
  },
  {
    date: '2026-11-27',
    openTime: Date.parse('2026-11-27T14:30:00Z'),
    closeTime: Date.parse('2026-11-27T18:00:00Z'),
  },
];
const row = (overrides: Partial<TerminalQuoteRow> = {}): TerminalQuoteRow => ({
  venue: 'stocks',
  symbol: 'AAPL',
  interval: '5m',
  exchange: 'NASDAQ',
  time: sessions[1]!.closeTime,
  open: 335.92,
  high: 335.92,
  low: 335.92,
  close: 335.92,
  volume: 0,
  sourceProvider: 'yahoo',
  ingestedAt: '2026-03-10 09:00:00.123456+00',
  ...overrides,
});

test('calendar proof handles DST and half-day closes without assuming a clock hour', () => {
  const rows = sessions.map((session) => row({ time: session.closeTime }));
  assert.deepEqual(planTerminalQuoteRepair(rows, sessions), rows);
  const ordinaryCloseOnHalfDay = row({ time: Date.parse('2026-11-27T21:00:00Z') });
  assert.deepEqual(planTerminalQuoteRepair([ordinaryCloseOnHalfDay], sessions), []);
});

test('unproven dates, holidays, valid zero-volume session bars and adjoining sessions are preserved', () => {
  const preserved = [
    row({ time: Date.parse('2026-11-26T21:00:00Z') }),
    row({ time: sessions[1]!.openTime }),
    row({ time: sessions[1]!.closeTime - 300_000 }),
  ];
  assert.deepEqual(planTerminalQuoteRepair(preserved, sessions), []);
  assert.deepEqual(planTerminalQuoteRepair([row()], []), []);
  assert.deepEqual(
    planTerminalQuoteRepair(
      [row()],
      [...sessions, { date: '2026-03-09', openTime: row().time, closeTime: row().time + 60_000 }],
    ),
    [],
  );
  assert.throws(
    () => planTerminalQuoteRepair([row()], [{ ...sessions[1]!, closeTime: Number.NaN }]),
    /Invalid calendar/,
  );
});

test('a 4h bar is removed only where it starts at the close of a full summer day', () => {
  // 2026-03-09 is the first summer-time session: 16:00 New York is 20:00Z, a 4h boundary.
  const atClose = row({ interval: '4h' });
  const shortSummerDay = {
    date: '2025-07-03',
    openTime: Date.parse('2025-07-03T13:30:00Z'),
    closeTime: Date.parse('2025-07-03T17:00:00Z'),
  };
  const preserved = [
    row({ interval: '4h', time: Date.parse('2026-03-09T16:00:00Z') }),
    row({ interval: '4h', high: 336 }),
    row({ interval: '4h', volume: 1 }),
    row({ interval: '4h', sourceProvider: 'alpaca_sip' }),
    // Winter: 15:00 New York, an hour before the close.
    row({ interval: '4h', time: Date.parse('2026-03-06T20:00:00Z') }),
    // Short days, winter then summer: the bar the close falls in, and the one after it.
    row({ interval: '4h', time: Date.parse('2026-11-27T16:00:00Z') }),
    row({ interval: '4h', time: Date.parse('2026-11-27T20:00:00Z') }),
    row({ interval: '4h', time: Date.parse('2025-07-03T16:00:00Z') }),
    row({ interval: '4h', time: Date.parse('2025-07-03T20:00:00Z') }),
  ];
  assert.deepEqual(
    planTerminalQuoteRepair([atClose, ...preserved], [shortSummerDay, ...sessions]),
    [atClose],
  );
  const legacy = row({ interval: '4h', sourceProvider: 'legacy' });
  assert.deepEqual(planTerminalQuoteRepair([legacy], sessions), [legacy]);
});

test('repair protects other venues, intervals, providers, unknown exchanges and actual OHLCV', () => {
  const preserved = [
    row({ venue: 'indices' }),
    row({ interval: '1d' }),
    row({ interval: '8h' }),
    row({ interval: '12h' }),
    row({ sourceProvider: 'alpaca_sip' }),
    row({ sourceProvider: 'external' }),
    row({ exchange: 'OTC' }),
    row({ exchange: 'LSE' }),
    row({ exchange: '' }),
    row({ high: 336 }),
    row({ volume: 1 }),
    row({ ingestedAt: '' }),
  ];
  assert.deepEqual(planTerminalQuoteRepair(preserved, sessions), []);
  assert.equal(planTerminalQuoteRepair([row({ sourceProvider: 'legacy' })], sessions).length, 1);
});

test('CLI defaults to dry-run and requires an explicit new audit path for apply', () => {
  const everyInterval = ['1m', '5m', '15m', '30m', '1h', '4h'];
  assert.deepEqual(parseTerminalRepairArgs([]), {
    apply: false,
    explain: false,
    symbols: null,
    intervals: everyInterval,
    auditFile: undefined,
  });
  assert.deepEqual(
    parseTerminalRepairArgs(['--apply', '--symbols=aapl,MSFT', '--audit-file=/tmp/new.jsonl']),
    {
      apply: true,
      explain: false,
      symbols: ['AAPL', 'MSFT'],
      intervals: everyInterval,
      auditFile: '/tmp/new.jsonl',
    },
  );
  assert.deepEqual(parseTerminalRepairArgs(['--intervals=4h, 1h,4h']).intervals, ['4h', '1h']);
  assert.equal(parseTerminalRepairArgs(['--explain', '--symbols=AAPL']).explain, true);
  for (const args of [
    ['--apply'],
    ['--apply=true'],
    ['--symbols=AAPL,'],
    ['--symbols='],
    ['--apply', '--apply'],
    ['--explain=true'],
    ['--explain', '--audit-file=/tmp/new.jsonl'],
    ['--explain', '--apply', '--audit-file=/tmp/new.jsonl'],
    ['--intervals='],
    ['--intervals=4h,'],
    ['--intervals=8h'],
    ['--intervals=1d'],
  ]) {
    assert.throws(() => parseTerminalRepairArgs(args));
  }
});

test('the plan check explains the statement that reads the candidates, with its values', async () => {
  const sent: { text: string; values: unknown[] }[] = [];
  const plan = { 'Node Type': 'Result' };
  const db = {
    query: async (text: string, values: unknown[]) => {
      sent.push({ text, values });
      return { rows: text.startsWith('explain') ? [{ 'QUERY PLAN': [{ Plan: plan }] }] : [] };
    },
  } as unknown as DbQueryExecutor;
  const symbols = ['AAPL', 'MSFT'];
  await selectTerminalQuoteRows(db, symbols, ['4h']);
  assert.deepEqual(await explainTerminalQuoteRows(db, symbols, ['4h']), plan);
  const [read, explained] = sent;
  assert.equal(explained!.text, `explain (format json) ${read!.text}`);
  assert.deepEqual(explained!.values, read!.values);
  assert.ok(read!.values.includes(symbols));
  assert.doesNotMatch(read!.text, /AAPL|MSFT/);
});

test('a plan passes only where an index narrows every read of the candles by interval', () => {
  const venue = "(venue = 'stocks'::text)";
  const interval = `("interval" = ANY ('{4h}'::text[]))`;
  const symbol = '(symbol = directory.symbol)';
  const primaryKeyRead = (condition: string) => ({
    'Node Type': 'Nested Loop',
    Plans: [
      { 'Node Type': 'Seq Scan', 'Relation Name': 'symbol_directory' },
      {
        'Node Type': 'Index Scan',
        'Relation Name': 'market_candles',
        'Index Name': 'market_candles_pk',
        'Index Cond': condition,
      },
    ],
  });
  const heapRead = (nodeType: string, Plans?: Parameters<typeof isCandleReadBounded>[0][]) => ({
    'Node Type': 'Gather',
    Plans: [{ 'Node Type': nodeType, 'Relation Name': 'market_candles', Plans }],
  });
  const intervalIndex = {
    'Node Type': 'Bitmap Index Scan',
    'Index Name': 'market_candles_venue_interval_time_idx',
  };
  // Seen on PostgreSQL 15: one interval for 114 stocks, then all six for ten.
  assert.ok(
    isCandleReadBounded(
      heapRead('Bitmap Heap Scan', [
        { ...intervalIndex, 'Index Cond': `(${venue} AND ${interval})` },
      ]),
    ),
  );
  assert.ok(isCandleReadBounded(primaryKeyRead(`(${venue} AND ${symbol} AND ${interval})`)));
  // All six intervals for 114 stocks, without and with enable_seqscan=off: both read every row.
  assert.ok(!isCandleReadBounded(heapRead('Seq Scan')));
  assert.ok(!isCandleReadBounded(primaryKeyRead(`(${venue} AND ${symbol})`)));
  // The primary key leads with the symbol, so without it the whole index is read.
  assert.ok(!isCandleReadBounded(primaryKeyRead(`(${venue} AND ${interval})`)));
  assert.ok(
    !isCandleReadBounded(
      heapRead('Bitmap Heap Scan', [
        { ...intervalIndex, 'Index Cond': `(${venue} AND ${interval})` },
        { ...intervalIndex, 'Index Cond': `(${venue})` },
      ]),
    ),
  );
  assert.ok(!isCandleReadBounded({ 'Node Type': 'Result' }));
});

test('calendar configuration fails before work and accepts the existing credential aliases', () => {
  for (const environment of [
    {},
    { ALPACA_API_KEY: 'key' },
    { ALPACA_API_KEY: ' ', ALPACA_SECRET_KEY: 'secret' },
  ]) {
    assert.throws(() => getTerminalRepairHeaders(environment), /credentials are required/);
  }
  assert.deepEqual(
    getTerminalRepairHeaders({ ALPACA_API_KEY_ID: 'key', ALPACA_API_SECRET_KEY: 'secret' }),
    {
      'APCA-API-KEY-ID': 'key',
      'APCA-API-SECRET-KEY': 'secret',
    },
  );
});

test('dry-run audits originals and complete session proof without calling the delete boundary', async () => {
  const events: Record<string, unknown>[] = [];
  const summary = await repairTerminalQuotes([row()], sessions, {
    audit: async (event) => {
      events.push(event);
    },
    apply: async () => {
      throw new Error('Dry-run must not write');
    },
  });
  assert.deepEqual(summary, { checked: 1, planned: 1, applied: 0, conflicts: 0 });
  assert.deepEqual(events[0], { type: 'calendar', provider: 'alpaca', sessions });
  assert.deepEqual(events[1], { type: 'planned', offset: 0, rows: [row()] });
});

test('apply waits for audit completion, bounds batches at 200 and reports concurrent changes', async () => {
  const candidates = Array.from({ length: 401 }, (_, index) => row({ symbol: `STOCK${index}` }));
  const order: string[] = [];
  const sizes: number[] = [];
  const summary = await repairTerminalQuotes(
    candidates,
    sessions,
    {
      audit: async (event) => {
        order.push(String(event.type));
      },
      apply: async (batch) => {
        assert.equal(order.at(-1), 'planned');
        order.push('delete');
        sizes.push(batch.length);
        return batch.slice(1);
      },
    },
    true,
  );
  assert.deepEqual(sizes, [200, 200, 1]);
  assert.deepEqual(summary, { checked: 401, planned: 401, applied: 398, conflicts: 3 });
});

test('an audit failure stops all deletes and later batches', async () => {
  let writes = 0;
  await assert.rejects(
    repairTerminalQuotes(
      [row()],
      sessions,
      {
        audit: async (event) => {
          if (event.type === 'planned') throw new Error('Disk full');
        },
        apply: async () => {
          writes += 1;
          return [];
        },
      },
      true,
    ),
    /Disk full/,
  );
  assert.equal(writes, 0);
});

test('write boundary rejects an unproven, duplicate or oversized plan before any SQL', async () => {
  const db = {
    query: async () => {
      throw new Error('Database must not be reached');
    },
  };
  const invalidBatches = [
    [row({ sourceProvider: 'alpaca_sip' })],
    [row({ volume: 1 })],
    [row({ time: sessions[1]!.openTime })],
    [row(), row()],
    Array.from({ length: 201 }, (_, index) => row({ symbol: `STOCK${index}` })),
  ];
  for (const batch of invalidBatches) {
    await assert.rejects(
      applyTerminalQuoteRepair(db as never, batch, sessions),
      /invalid or oversized/,
    );
  }
});

test('audit creation is exclusive and preserves the full original microsecond timestamp', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'terminal-quote-audit-'));
  const path = join(directory, 'audit.jsonl');
  try {
    const file = await openTerminalQuoteAudit(path);
    try {
      await file.audit({ type: 'planned', rows: [row()] });
      const saved = JSON.parse(await readFile(path, 'utf8'));
      assert.equal(saved.rows[0].ingestedAt, row().ingestedAt);
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      await assert.rejects(openTerminalQuoteAudit(path), { code: 'EEXIST' });
    } finally {
      await file.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const databaseUrl = process.env.TERMINAL_QUOTE_REPAIR_TEST_DATABASE_URL;
test(
  'Postgres low-precision output preserves exact audit/delete tuples, rewrites and idempotency',
  { skip: !databaseUrl },
  async () => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      await client.query('set extra_float_digits = 0');
      await client.query(`create temporary table market_candles (
      venue text, symbol text, interval text, time bigint, open float8, high float8,
      low float8, close float8, volume float8, source_provider text, ingested_at timestamptz,
      primary key (venue, symbol, interval, time));
      create temporary table symbol_directory (symbol text primary key, exchange text);`);
      const db: DbQueryExecutor = {
        query: ((sql: string, values: unknown[]) =>
          client.query(sql.replaceAll('public.', 'pg_temp.'), values)) as DbQueryExecutor['query'],
      };
      const symbols = ['AAPL', 'PRICE', 'CLOCK', 'SOURCE', 'EXCHANGE', 'OTC', 'MIDDAY'];
      for (const symbol of symbols) {
        await client.query('insert into pg_temp.symbol_directory values ($1, $2)', [
          symbol,
          symbol === 'OTC' ? 'OTC' : 'NASDAQ',
        ]);
        await client.query(
          `insert into pg_temp.market_candles values
        ('stocks', $1, '5m', $2, 335.9200134277344, 335.9200134277344,
         335.9200134277344, 335.9200134277344, 0, 'yahoo', $3::timestamptz)`,
          [symbol, symbol === 'MIDDAY' ? sessions[1]!.openTime : row().time, row().ingestedAt],
        );
      }
      const lossy = await client.query<{ close: number }>(
        "select close from pg_temp.market_candles where symbol = 'AAPL'",
      );
      assert.notEqual(lossy.rows[0]!.close, 335.9200134277344);
      const selected = await selectTerminalQuoteRows(db, null);
      assert.equal(selected.length, 6);
      assert.equal(selected[0]!.ingestedAt.includes('.123456'), true);
      for (const selectedRow of selected) {
        for (const field of ['open', 'high', 'low', 'close'] as const) {
          assert.equal(selectedRow[field], 335.9200134277344);
        }
        assert.equal(selectedRow.volume, 0);
      }
      assert.deepEqual(JSON.parse(JSON.stringify(selected)), selected);
      const planned = planTerminalQuoteRepair(selected, sessions);
      assert.equal(planned.length, 5);
      await client.query(`update pg_temp.market_candles set open = 336, high = 336,
      low = 336, close = 336 where symbol = 'PRICE';
      update pg_temp.market_candles set ingested_at = ingested_at + interval '1 microsecond' where symbol = 'CLOCK';
      update pg_temp.market_candles set source_provider = 'alpaca_sip' where symbol = 'SOURCE';
      update pg_temp.symbol_directory set exchange = 'OTC' where symbol = 'EXCHANGE';`);
      assert.deepEqual(await applyTerminalQuoteRepair(db, planned, sessions), [
        { symbol: 'AAPL', interval: '5m', time: row().time },
      ]);
      assert.deepEqual(await applyTerminalQuoteRepair(db, planned, sessions), []);
      assert.equal(
        Number((await client.query('select count(*) from pg_temp.market_candles')).rows[0].count),
        6,
      );
      assert.equal((await selectTerminalQuoteRows(db, ['AAPL'])).length, 0);

      const noon = Date.parse('2026-03-09T16:00:00Z');
      await client.query(
        `insert into pg_temp.market_candles
         select 'stocks', 'AAPL', bar.interval, bar.time, 335.92, bar.high, 335.92, 335.92,
                bar.volume, bar.source, $3::timestamptz
           from (values ('4h', $1::bigint, 335.92::float8, 0::float8, 'yahoo'),
                        ('4h', $2::bigint, 335.92, 0, 'yahoo'),
                        ('8h', $2::bigint, 335.92, 0, 'yahoo'),
                        ('4h', $1::bigint - 86400000, 335.92, 0, 'alpaca_sip'),
                        ('4h', $1::bigint - 2 * 86400000, 336, 0, 'yahoo'),
                        ('4h', $1::bigint - 3 * 86400000, 335.92, 1, 'yahoo'))
                as bar(interval, time, high, volume, source)`,
        [row().time, noon, row().ingestedAt],
      );
      // Other symbols still hold flat 5m rows; the interval filter leaves them unread.
      assert.ok(
        (await selectTerminalQuoteRows(db, null)).some(({ interval }) => interval === '5m'),
      );
      const fourHourRows = await selectTerminalQuoteRows(db, null, ['4h']);
      assert.deepEqual(
        fourHourRows.map(({ interval, time }) => ({ interval, time })),
        [
          { interval: '4h', time: noon },
          { interval: '4h', time: row().time },
        ],
      );
      assert.deepEqual(
        await applyTerminalQuoteRepair(
          db,
          planTerminalQuoteRepair(fourHourRows, sessions),
          sessions,
        ),
        [{ symbol: 'AAPL', interval: '4h', time: row().time }],
      );
      const kept = await client.query("select 1 from pg_temp.market_candles where symbol = 'AAPL'");
      assert.equal(kept.rowCount, 5);
    } finally {
      await client.end();
    }
  },
);

test(
  'Postgres plans a 4h read for a hundred stocks by index, and the check refuses a table scan',
  { skip: !databaseUrl },
  async () => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      await client.query(`create temporary table market_candles (
        venue text, symbol text, interval text, time bigint, open float8, high float8, low float8,
        close float8, volume float8, source_provider text, ingested_at timestamptz default now(),
        constraint market_candles_pk primary key (venue, symbol, interval, time));
        create temporary table symbol_directory (symbol text primary key, exchange text);
        insert into pg_temp.symbol_directory
          select 'S' || stock, 'NASDAQ' from generate_series(1, 3000) as stock;
        insert into pg_temp.market_candles
          (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
          select 'stocks', 'S' || stock, series.interval, bar, 10, 11, 9, 10, 5, 'alpaca_sip'
            from generate_series(1, 120) as stock,
                 (values ('5m', 1000), ('1h', 300), ('4h', 100)) as series(interval, bars),
                 generate_series(1, series.bars) as bar;
        create index market_candles_venue_interval_time_idx
          on pg_temp.market_candles (venue, interval, time);
        analyze pg_temp.market_candles;
        analyze pg_temp.symbol_directory;`);
      const db: DbQueryExecutor = {
        query: ((sql: string, values: unknown[]) =>
          client.query(sql.replaceAll('public.', 'pg_temp.'), values)) as DbQueryExecutor['query'],
      };
      const symbols = Array.from({ length: 114 }, (_, index) => `S${index + 1}`);
      assert.ok(isCandleReadBounded(await explainTerminalQuoteRows(db, symbols, ['4h'])));
      await client.query('set enable_indexscan = off; set enable_bitmapscan = off');
      assert.ok(!isCandleReadBounded(await explainTerminalQuoteRows(db, symbols, ['4h'])));
    } finally {
      await client.end();
    }
  },
);

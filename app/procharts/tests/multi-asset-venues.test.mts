import assert from 'node:assert/strict';
import test from 'node:test';

import { isCandleResponseConfirmed } from '../features/chart/lib/candle-response-authority.ts';
import { getPriceDecimals } from '../features/chart/lib/price-format.ts';
import { getSymbolVenue, isEquityVenue, isYahooFinanceVenue } from '../features/chart/lib/symbol-venue.ts';
import { lakeVenueForSymbol } from '../lib/market-data.ts';
import { YAHOO_INSTRUMENT_SEEDS } from '../lib/marketCatalog.ts';

test('symbol prefixes resolve to the new venues instead of falling back to Binance', () => {
  assert.equal(getSymbolVenue('FOREX:EURUSD=X'), 'forex');
  assert.equal(getSymbolVenue('COMMODITY:GC=F'), 'commodities');
  assert.equal(getSymbolVenue('BOND:^TNX'), 'bonds');
  // The unprefixed fallback is still Binance, which is exactly why every new symbol carries one.
  assert.equal(getSymbolVenue('BTCUSDT'), 'binance-spot');
});

test('new venues take the lake transport but not the equity tick', () => {
  for (const venue of ['forex', 'commodities', 'bonds'] as const) {
    assert.equal(isYahooFinanceVenue(venue), true, `${venue} must use the lake/SSE transport`);
    assert.equal(isEquityVenue(venue), false, `${venue} must not inherit the equity decimals cap`);
  }
  assert.equal(isEquityVenue('stocks'), true);
  assert.equal(isEquityVenue('indices'), true);
});

test('candle responses fail closed for every lake venue', () => {
  for (const venue of ['stocks', 'indices', 'forex', 'commodities', 'bonds'] as const) {
    assert.equal(isCandleResponseConfirmed(venue, 'true'), true);
    assert.equal(isCandleResponseConfirmed(venue, null), false, `${venue} must fail closed`);
  }
  // Crypto keeps failing open.
  assert.equal(isCandleResponseConfirmed('binance-spot', null), true);
});

test('lake venue is seed-derived, so =F splits between commodities and bonds', () => {
  assert.equal(lakeVenueForSymbol('EURUSD=X'), 'forex');
  assert.equal(lakeVenueForSymbol('GC=F'), 'commodities');
  assert.equal(lakeVenueForSymbol('ZN=F'), 'bonds');
  assert.equal(lakeVenueForSymbol('^TNX'), 'bonds');
  // DX-Y.NYB has no suffix at all; only the catalog can place it.
  assert.equal(lakeVenueForSymbol('DX-Y.NYB'), 'forex');
  // Unseeded symbols keep the original rule, so the equity universe is untouched.
  assert.equal(lakeVenueForSymbol('AAPL'), 'stocks');
  assert.equal(lakeVenueForSymbol('^GSPC'), 'indices');
});

test('price precision matches each instrument tick rather than the equity cap', () => {
  // Yahoo serialises float32, so these are the values that actually arrive.
  assert.equal(getPriceDecimals('FOREX:EURUSD=X', 1.1654876470565796), 5);
  assert.equal(getPriceDecimals('FOREX:GBPUSD=X', 1.3534), 5);
  // JPY crosses quote to 1/100 yen, not pips.
  assert.equal(getPriceDecimals('FOREX:USDJPY=X', 159.2550048828125), 3);
  // Treasury futures carry 32nds: 105.80469 is 105'25 3/4.
  assert.equal(getPriceDecimals('BOND:ZF=F', 105.80469), 5);
  // Yields are plain percentages.
  assert.ok(getPriceDecimals('BOND:^TNX', 4.72) <= 3);
  // Equity regression: a price-improved print must still round to the cent tick.
  assert.equal(getPriceDecimals('STOCK:AAPL', 211.105), 2);
});

test('every seeded instrument declares a usable identity', () => {
  assert.equal(YAHOO_INSTRUMENT_SEEDS.length, 46);
  const seen = new Set<string>();
  for (const seed of YAHOO_INSTRUMENT_SEEDS) {
    assert.ok(!seen.has(seed.symbol), `duplicate seed ${seed.symbol}`);
    seen.add(seed.symbol);
    assert.ok(seed.name.length > 0, `${seed.symbol} needs a display name`);
    assert.ok(seed.exchange.length > 0, `${seed.symbol} needs an exchange`);
    assert.ok(seed.decimals >= 2 && seed.decimals <= 8, `${seed.symbol} decimals out of range`);
    // The whole point of the catalog: the class is declared, never inferred from the shape.
    assert.ok(['forex', 'commodities', 'bonds'].includes(seed.assetClass));
  }
});

// Every migration is re-applied on every deploy -- there is no ledger, which is why they are
// written idempotently. That makes any statement reading `market_candles` back into a
// venue-constrained table a deferred landmine: it passes until the lake holds a row from a venue
// the target table forbids, then aborts the deploy. It has fired twice on
// scanner_refresh_queue -- migration 026 filtered the enqueue triggers, and 021's seed (plus its
// own copy of those triggers) had to be filtered afterwards. This asserts the invariant instead of
// waiting for the third time.
test('every write into scanner_refresh_queue is filtered to the venues its CHECK allows', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const migrationsDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../infra/supabase/migrations'
  );
  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort();
  assert.ok(files.length > 0, `no migrations found at ${migrationsDir}`);

  const sources = await Promise.all(
    files.map(async (name) => [name, await readFile(path.join(migrationsDir, name), 'utf8')] as const)
  );

  // The queue's own CHECK is the authority on what may be inserted.
  const checkVenues = new Set<string>();
  for (const [, sql] of sources) {
    const check = sql.match(/constraint\s+scanner_refresh_queue_venue\s+check\s*\(\s*venue\s+in\s*\(([^)]*)\)/i);
    if (!check) continue;
    for (const token of check[1]!.split(',')) {
      const venue = token.trim().replace(/^'|'$/g, '');
      if (venue) checkVenues.add(venue);
    }
  }
  assert.deepEqual([...checkVenues].sort(), ['indices', 'stocks']);

  let writes = 0;
  for (const [name, sql] of sources) {
    const statements = sql.split(/;\s*$/m);
    for (const statement of statements) {
      if (!/insert\s+into\s+public\.scanner_refresh_queue/i.test(statement)) continue;
      writes += 1;
      // The column may be qualified: 021's seed reads `market_candles` as `candles`, because
      // its NOT EXISTS joins scanner_metrics on the same column names.
      const filter = statement.match(/where\s+(?:\w+\.)?venue\s+in\s*\(([^)]*)\)/i);
      assert.ok(
        filter,
        `${name}: a write into scanner_refresh_queue has no "where [alias.]venue in (...)" filter. ` +
          `Every deploy re-applies this file, so an unfiltered write fails the queue's CHECK ` +
          `once the lake holds a non-scanner venue.`
      );
      const filtered = filter[1]!
        .split(',')
        .map((token) => token.trim().replace(/^'|'$/g, ''))
        .filter(Boolean);
      for (const venue of filtered) {
        assert.ok(
          checkVenues.has(venue),
          `${name}: filter admits "${venue}", which scanner_refresh_queue_venue rejects`
        );
      }
    }
  }

  // 021 seeds and defines two trigger bodies; 026 replaces both bodies. Guards the guard.
  assert.ok(writes >= 5, `expected to inspect the known writes, saw ${writes}`);
});

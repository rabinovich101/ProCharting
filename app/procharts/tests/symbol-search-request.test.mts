import assert from 'node:assert/strict';

import {
  SYMBOL_SEARCH_DEBOUNCE_MS,
  SYMBOL_SEARCH_SUFFICIENT_RESULTS,
  coversLongTail,
  fetchSymbolSearchResults,
  forgetSymbolSearches,
  isSymbolSearchResolved,
  rememberSymbolSearch,
} from '../features/chart/lib/symbol-search-request.ts';

const originalFetch = globalThis.fetch;
const stubFetch = (handler: (url: string) => { status?: number; body: unknown }) => {
  globalThis.fetch = (async (input: unknown) => {
    const { status = 200, body } = handler(String(input));
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response;
  }) as typeof fetch;
};

// --- The debounce has to stay short enough to feel immediate -------------------------------------
assert.ok(SYMBOL_SEARCH_DEBOUNCE_MS <= 150, 'a keystroke path cannot wait a third of a second');
assert.ok(SYMBOL_SEARCH_SUFFICIENT_RESULTS > 0);

// --- Resolved-query memory ----------------------------------------------------------------------
{
  forgetSymbolSearches();
  assert.equal(isSymbolSearchResolved('AAPL'), false);

  rememberSymbolSearch('aapl');
  assert.equal(isSymbolSearchResolved('AAPL'), true, 'the memory is case insensitive');
  assert.equal(isSymbolSearchResolved('  AAPL  '), true, 'and whitespace insensitive');
  assert.equal(isSymbolSearchResolved('AAP'), false, 'a prefix is a different query');

  // Five minutes on, the catalog may have drifted and the query is worth asking again.
  const longAgo = Date.now() - 6 * 60_000;
  forgetSymbolSearches();
  rememberSymbolSearch('AAPL', longAgo);
  assert.equal(isSymbolSearchResolved('AAPL'), false);
}

// --- The memory is bounded ----------------------------------------------------------------------
{
  forgetSymbolSearches();
  for (let index = 0; index < 250; index += 1) rememberSymbolSearch(`Q${index}`);
  assert.equal(isSymbolSearchResolved('Q0'), false, 'the oldest entries are evicted');
  assert.equal(isSymbolSearchResolved('Q249'), true, 'the newest are kept');
}

// --- Response parsing ---------------------------------------------------------------------------
{
  stubFetch(() => ({
    body: {
      results: [
        { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', kind: 'stock', marketCap: 3.5e12 },
        { symbol: 'MISSING_NAME', exchange: 'NASDAQ' },
        null,
        'nope',
      ],
    },
  }));

  const response = await fetchSymbolSearchResults('/api/symbols/search', 'apple');
  assert.deepEqual(response.results, [
    { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', kind: 'stock', marketCap: 3.5e12 },
  ]);
  assert.equal(response.source, '', 'a response without a source is not assumed to cover anything');
}

// --- The long-tail hop is skipped only when it would add nothing ---------------------------------
{
  const one = [{ symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ' }];
  // The directory merged Yahoo itself, so asking again would pay for the same hop twice.
  assert.equal(coversLongTail({ results: one, source: 'directory+yahoo' }), true);
  assert.equal(coversLongTail({ results: one, source: 'yahoo' }), true);
  // A thin directory-only answer may still be missing an index or an international listing.
  assert.equal(coversLongTail({ results: one, source: 'directory' }), false);
  assert.equal(coversLongTail({ results: [], source: '' }), false);
  assert.equal(
    coversLongTail({
      results: Array.from({ length: SYMBOL_SEARCH_SUFFICIENT_RESULTS }, () => one[0]!),
      source: 'directory',
    }),
    true,
    'a full directory answer needs no second hop',
  );
}

// --- The query is encoded, not concatenated -----------------------------------------------------
{
  let seen = '';
  stubFetch((url) => {
    seen = url;
    return { body: { results: [] } };
  });

  await fetchSymbolSearchResults('/api/symbols/search', 'a&b c');
  assert.equal(seen, '/api/symbols/search?q=a%26b%20c');
}

// --- A failed lookup is empty, never a throw ----------------------------------------------------
{
  stubFetch(() => ({ status: 502, body: { error: 'nope' } }));
  assert.deepEqual(await fetchSymbolSearchResults('/api/symbols/search', 'apple'), {
    results: [],
    source: '',
  });

  stubFetch(() => ({ body: { error: 'nope' } }));
  assert.deepEqual(await fetchSymbolSearchResults('/api/symbols/search', 'apple'), {
    results: [],
    source: '',
  });
}

globalThis.fetch = originalFetch;
console.log('Symbol search request passed');

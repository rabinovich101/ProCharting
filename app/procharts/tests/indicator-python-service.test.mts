import assert from 'node:assert/strict';

// The module reads MARKET_DATA_URL once at import time, so the env has to be in
// place before the first `await import`.
process.env.MARKET_DATA_URL = 'http://market-data:8080/';

const {
  PYTHON_INDICATOR_MAX_SOURCE_CHARS,
  compilePythonIndicator,
  isPythonIndicatorCompilerConfigured,
} = await import('../lib/indicator-python-service.ts');

const originalFetch = globalThis.fetch;
const stubFetch = (handler: (input: RequestInfo | URL, init?: RequestInit) => Response) => {
  const calls: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return handler(input, init);
  }) as typeof fetch;
  return calls;
};

assert.equal(isPythonIndicatorCompilerConfigured(), true);

// Success: the trailing slash is normalised away and the lowered source comes back.
{
  const calls = stubFetch(() =>
    Response.json({ proscriptSource: 'indicator "Py"\nplot close', title: 'Py', pane: 'price' }),
  );
  const result = await compilePythonIndicator('indicator("Py")');
  assert.deepEqual(result, { status: 'compiled', proscriptSource: 'indicator "Py"\nplot close' });
  assert.deepEqual(calls, [
    { url: 'http://market-data:8080/indicators/compile', body: { source: 'indicator("Py")' } },
  ]);
}

// A 400 is the author's mistake and keeps its message.
{
  stubFetch(() =>
    Response.json({ error: 'Line 3: Add at least one plot() statement.' }, { status: 400 }),
  );
  assert.deepEqual(await compilePythonIndicator('indicator("Py")'), {
    status: 'invalid',
    message: 'Line 3: Add at least one plot() statement.',
  });
}

// Anything else is an outage, never reported as the author's mistake.
{
  stubFetch(() => Response.json({ error: 'Compiler is busy.' }, { status: 503 }));
  assert.deepEqual(await compilePythonIndicator('indicator("Py")'), {
    status: 'unavailable',
    message: 'Compiler is busy.',
  });
}

// A 200 carrying nothing usable is an outage too -- never a silent empty publish.
{
  stubFetch(() => Response.json({ proscriptSource: '   ' }));
  const result = await compilePythonIndicator('indicator("Py")');
  assert.equal(result.status, 'unavailable');
}

// A transport failure does not escape as a throw.
{
  globalThis.fetch = (async () => {
    throw new TypeError('connect ECONNREFUSED');
  }) as typeof fetch;
  const result = await compilePythonIndicator('indicator("Py")');
  assert.equal(result.status, 'unavailable');
}

// Oversized source is refused locally, without contacting the service.
{
  const calls = stubFetch(() => Response.json({ proscriptSource: 'indicator "Py"' }));
  const result = await compilePythonIndicator('x'.repeat(PYTHON_INDICATOR_MAX_SOURCE_CHARS + 1));
  assert.equal(result.status, 'invalid');
  assert.deepEqual(calls, []);
}

globalThis.fetch = originalFetch;
console.log('Python indicator compile service passed');

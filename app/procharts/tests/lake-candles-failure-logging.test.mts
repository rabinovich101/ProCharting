import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import { formatProjectLog } from '../lib/project-logger.ts';

interface LoggedEvent {
  level: string;
  event: string;
  context: Record<string, unknown>;
}

const logged: LoggedEvent[] = [];
Object.assign(globalThis, { __lakeCandlesFailureLog: logged });
const mocks: Record<string, string> = {
  '@/lib/project-logger':
    'export function logProjectEvent(level,event,message,context){globalThis.__lakeCandlesFailureLog.push({level,event,context});}',
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (mocks[specifier])
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`,
      };
    if (specifier.startsWith('@/'))
      return {
        shortCircuit: true,
        url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
      };
    return nextResolve(specifier, context);
  },
});
process.env.MARKET_DATA_URL = 'http://lake.test';
const { fetchLakeCandlesResult } = await import('../lib/market-data.ts');

const originalFetch = globalThis.fetch;
const answerWith = (respond: () => Response | Promise<Response>) => {
  globalThis.fetch = (async () => respond()) as typeof fetch;
};
const read = (symbol: string, endTime = 138_599_999) =>
  fetchLakeCandlesResult({ venue: 'stocks', symbol, interval: '1d', limit: 1000, endTime });

test('a lake rejection is logged once per series and cause, with the symbol, endTime and reason', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  logged.length = 0;
  answerWith(() => Response.json({ error: 'Invalid endTime.' }, { status: 400 }));

  assert.equal(await read('IBM'), null);
  assert.deepEqual(logged, [
    {
      level: 'error',
      event: 'lake_candles_failed',
      context: {
        venue: 'stocks',
        symbol: 'IBM',
        interval: '1d',
        limit: 1000,
        endTime: 138_599_999,
        startTime: undefined,
        refreshTail: false,
        upstreamStatus: 400,
        lakeError: 'Invalid endTime.',
      },
    },
  ]);

  // The same series failing the same way again stays quiet; another series is its own line.
  assert.equal(await read('IBM', 17_999_999), null);
  assert.equal(logged.length, 1);
  assert.equal(await read('KO'), null);
  assert.deepEqual(
    logged.map(({ context }) => context.symbol),
    ['IBM', 'KO'],
  );

  // A lake outage is a warning. A timeout or transport failure is still logged per series: a
  // slow page for one symbol must not be hidden behind another symbol's line.
  answerWith(() => Response.json({ error: 'Failed to fetch candles.' }, { status: 502 }));
  assert.equal(await read('GE'), null);
  assert.deepEqual(logged.at(-1)?.level, 'warn');
  assert.deepEqual(logged.at(-1)?.context.upstreamStatus, 502);
  answerWith(() => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  });
  assert.equal(await read('PG'), null);
  assert.equal(await read('XOM'), null);
  assert.equal(await read('XOM'), null);
  assert.deepEqual(
    logged.slice(-2).map(({ level, context }) => [level, context.symbol]),
    [
      ['warn', 'PG'],
      ['warn', 'XOM'],
    ],
  );
  answerWith(() => {
    throw new TypeError('fetch failed');
  });
  assert.equal(await read('PG'), null);
  assert.equal(logged.length, 6);
  assert.deepEqual(logged.at(-1)?.context, {
    venue: 'stocks',
    symbol: 'PG',
    interval: '1d',
    limit: 1000,
    endTime: 138_599_999,
    startTime: undefined,
    refreshTail: false,
    upstreamStatus: null,
    lakeError: 'TypeError: fetch failed',
  });
});

test('a caller that cancelled its own read is not a lake failure', async (t) => {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  logged.length = 0;
  const controller = new AbortController();
  answerWith(() => {
    controller.abort();
    return Response.json({ error: 'Invalid endTime.' }, { status: 400 });
  });

  const result = await fetchLakeCandlesResult({
    venue: 'stocks',
    symbol: 'MMM',
    interval: '1d',
    limit: 1000,
    endTime: 138_599_999,
    signal: controller.signal,
  });
  assert.equal(result, null, 'the null contract for a non-OK answer is unchanged');
  assert.deepEqual(logged, []);
});

test('the log line keeps every field the diagnosis needs through redaction', () => {
  const line = JSON.parse(
    formatProjectLog('error', 'lake_candles_failed', 'The market-data lake did not return candles.', {
      venue: 'stocks',
      symbol: 'IBM',
      interval: '1d',
      limit: 1000,
      endTime: 138_599_999,
      refreshTail: false,
      upstreamStatus: 400,
      lakeError: 'Invalid endTime.',
    }),
  );
  assert.deepEqual(line.context, {
    venue: 'stocks',
    symbol: 'IBM',
    interval: '1d',
    limit: 1000,
    endTime: 138_599_999,
    refreshTail: false,
    upstreamStatus: 400,
    lakeError: 'Invalid endTime.',
  });
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  readChartLayoutPresentation,
  writeChartLayoutPresentation,
} from '../features/chart/lib/chart-layout-presentation.ts';

const createStorage = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string): string | null => values.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      values.set(key, value);
    },
  };
};

const appearance = {
  theme: 'dark',
  chartStyle: 'line',
  timezone: 'Europe/Paris',
  panes: [{ symbol: 'STOCK:STRL', timeframe: '1d' }],
};

test('the versioned display cache contains only public appearance fields', () => {
  const storage = createStorage();
  assert.equal(
    writeChartLayoutPresentation(
      {
        ...appearance,
        id: 'layout-private',
        userId: 'account-private',
        name: 'Private title',
        layouts: ['private'],
        indicators: ['private'],
        drawings: ['private'],
        panes: [
          { ...appearance.panes[0], indicators: ['private'], drawings: ['private'], id: 'private' },
        ],
      },
      storage,
    ),
    true,
  );
  assert.deepEqual([...storage.values.keys()], ['procharting.chartPresentation:v1']);
  const stored = storage.values.values().next().value;
  assert.ok(stored);
  assert.deepEqual(JSON.parse(stored), appearance);
  assert.deepEqual(readChartLayoutPresentation(storage), appearance);
});

test('malformed display storage permits legacy or default fallback', () => {
  const storage = createStorage();
  for (const raw of ['{', 'null', '[]', '{}', '{"panes":[null,{},42]}']) {
    storage.setItem('procharting.chartPresentation:v1', raw);
    assert.equal(readChartLayoutPresentation(storage), null);
    assert.equal(readChartLayoutPresentation(storage) ?? appearance, appearance);
  }
  storage.setItem(
    'procharting.chartPresentation:v1',
    JSON.stringify({
      ...appearance,
      theme: 'invalid',
      chartStyle: 'invalid',
      timezone: 'Mars/Olympus_Mons',
      userId: 'private',
    }),
  );
  assert.deepEqual(readChartLayoutPresentation(storage), {
    ...appearance,
    theme: null,
    chartStyle: null,
    timezone: null,
  });
});

test('unavailable storage cannot break chart restoration or saving', () => {
  assert.equal(
    readChartLayoutPresentation({
      getItem: () => {
        throw new Error('denied');
      },
    }),
    null,
  );
  assert.equal(
    writeChartLayoutPresentation(appearance, {
      setItem: () => {
        throw new Error('quota');
      },
    }),
    false,
  );
});

test("an extended-hours pane's session rides the display cache; a regular pane's adds nothing", () => {
  const storage = createStorage();
  assert.equal(
    writeChartLayoutPresentation(
      {
        ...appearance,
        panes: [
          { symbol: 'STOCK:AAPL', timeframe: '5m', tradingHours: 'extended' },
          { symbol: 'STOCK:MSFT', timeframe: '5m', tradingHours: 'regular' },
          { symbol: 'STOCK:NVDA', timeframe: '5m', tradingHours: 'overnight' },
        ],
      },
      storage,
    ),
    true,
  );
  assert.deepEqual(readChartLayoutPresentation(storage)?.panes, [
    { symbol: 'STOCK:AAPL', timeframe: '5m', tradingHours: 'extended' },
    { symbol: 'STOCK:MSFT', timeframe: '5m' },
    { symbol: 'STOCK:NVDA', timeframe: '5m' },
  ]);
});

import assert from 'node:assert/strict';
import test from 'node:test';

import { computeIndicatorSeries, getIndicatorDefinition } from '../lib/indicators.ts';
import { fetchMarketCandleBatch } from '../features/chart/services/market-data.ts';
import {
  loadSupportResistanceHistory,
  SUPPORT_RESISTANCE_HISTORY_PAGE_SIZE,
} from '../features/chart/services/support-resistance-history.ts';
import type { Candle } from '../features/chart/types/market.ts';
import { aggregateSupportResistanceCandles } from '../../../packages/scanner-core/src/multi-timeframe-support-resistance.ts';

const candle = (index: number): Candle => ({
  time: Date.UTC(2020, 0, index + 1),
  open: 20,
  high: 25,
  low: 15,
  close: 21,
  volume: 100,
});

test('SNR draws six independent normal lines through the existing indicator contract', () => {
  const definition = getIndicatorDefinition('sr-multi-timeframe');
  assert.equal(definition.shortName, 'SNR');
  assert.equal(definition.defaults.period, 34);
  const candles = [candle(1), candle(2)];
  const indicator = {
    id: 'snr',
    definitionId: definition.id,
    visible: true,
    settings: {
      ...definition.defaults,
      period: 35,
      senaryColor: '#123456',
      lineVisibility: { secondaryColor: false },
    },
  };
  const computed = computeIndicatorSeries(indicator, candles, {
    supportResistanceSources: { '1D': candles, '1W': candles, '1M': candles },
    timeframe: '1d',
    live: true,
  });
  assert.deepEqual(
    computed.lines.map((line) => line.label),
    [
      'Resistance Daily',
      'Support Daily',
      'Resistance Weekly',
      'Support Weekly',
      'Resistance Monthly',
      'Support Monthly',
    ],
  );
  assert.ok(computed.lines.every((line) => line.style === 'line' && line.lineWidth === 1));
  assert.equal(computed.lines[1]!.hidden, true);
  assert.equal(computed.lines[0]!.hidden, false);
  assert.equal(computed.lines[5]!.color, '#123456');
  assert.deepEqual(computeIndicatorSeries(indicator, candles), { lines: [], noData: true });
});

test('SNR plot style and price-line settings are independent and preserve every calculated level', () => {
  const definition = getIndicatorDefinition('sr-multi-timeframe');
  const candles = Array.from({ length: 400 }, (_, index) => ({
    ...candle(index),
    high: 25 + (index % 13),
    low: 15 - (index % 7),
  }));
  const context = {
    supportResistanceSources: {
      '1D': candles,
      '1W': aggregateSupportResistanceCandles(candles, '1W'),
      '1M': aggregateSupportResistanceCandles(candles, '1M'),
    },
    timeframe: '1d',
    live: true,
  };
  const indicator = {
    id: 'snr',
    definitionId: definition.id,
    visible: true,
    settings: { ...definition.defaults },
  };
  const original = computeIndicatorSeries(indicator, candles, context);
  assert.ok(
    original.lines.every((line) =>
      line.values.some((value) => value !== null && Number.isFinite(value)),
    ),
  );
  const styled = computeIndicatorSeries(
    {
      ...indicator,
      settings: {
        ...indicator.settings,
        lineStyles: {
          color: 'area',
          secondaryColor: 'line-breaks',
          tertiaryColor: 'step-diamonds',
          quaternaryColor: 'columns',
          quinaryColor: 'cross',
          senaryColor: 'dots',
        },
        linePriceLines: { color: true, tertiaryColor: false, senaryColor: true },
        lineVisibility: { quaternaryColor: false },
      },
    },
    candles,
    context,
  );

  assert.deepEqual(
    styled.lines.map((line) => line.values),
    original.lines.map((line) => line.values),
  );
  assert.deepEqual(
    styled.lines.map((line) => line.style),
    ['area', 'line-breaks', 'step-diamonds', 'columns', 'cross', 'dots'],
  );
  assert.deepEqual(
    styled.lines.map((line) => line.priceLine),
    [true, false, false, false, false, true],
  );
  assert.deepEqual(
    styled.lines.map((line) => line.hidden),
    [false, false, false, true, false, false],
  );
  assert.equal(styled.lines[0]?.connectNulls, true);
  assert.equal(styled.lines[1]?.connectNulls, false);
  assert.ok(original.lines.every((line) => line.style === 'line' && line.priceLine === false));
});

test('SNR history walks every page to inception and preserves ascending order', async () => {
  const history = Array.from({ length: 2017 }, (_, index) => candle(index));
  const ends: Array<number | undefined> = [];
  const loaded = await loadSupportResistanceHistory(async (endTime) => {
    ends.push(endTime);
    return {
      confirmed: endTime === undefined,
      candles: history.filter((row) => endTime === undefined || row.time <= endTime).slice(-1000),
    };
  }, new AbortController().signal);
  assert.deepEqual(loaded, history);
  assert.deepEqual(ends, [
    undefined,
    history[1017]!.time - 1,
    history[17]!.time - 1,
    history[0]!.time - 1,
  ]);
});

test('SNR rejects stale and non-progressing history, and cancellation wins late responses', async () => {
  await assert.rejects(
    loadSupportResistanceHistory(
      async () => ({ candles: [], confirmed: false }),
      new AbortController().signal,
    ),
    /confirmation/,
  );
  const fullPage = Array.from({ length: 1000 }, (_, index) => candle(index));
  await assert.rejects(
    loadSupportResistanceHistory(
      async () => ({ candles: fullPage, confirmed: true }),
      new AbortController().signal,
    ),
    /backwards/,
  );
  const controller = new AbortController();
  await assert.rejects(
    loadSupportResistanceHistory(async () => {
      controller.abort();
      return { confirmed: true, candles: [candle(1)] };
    }, controller.signal),
    { name: 'AbortError' },
  );
});

const DAY_MS = 86_400_000;
// The lake stores every pre-1970 listing from 1970-01-02T14:30Z, so the page before it is 138599999.
const FIRST_LAKE_DAY = Date.UTC(1970, 0, 2, 14, 30);

/** /api/stocks as the lake answers it: only the latest confirm=true read is confirmed. */
const installStockRouteFetch = (firstDayBySymbol: Record<string, number>, days: number) => {
  const originalFetch = globalThis.fetch;
  const requests: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(rawUrl, 'https://procharting.test');
    requests.push(url);
    const symbol = url.searchParams.get('symbol')!;
    const endTime = url.searchParams.get('endTime');
    const price = symbol === 'IBM' ? 20 : 10;
    const rows = Array.from({ length: days }, (_, index) => FIRST_LAKE_DAY + index * DAY_MS)
      .filter((time) => time >= firstDayBySymbol[symbol]!)
      .filter((time) => endTime === null || time <= Number(endTime))
      .slice(-Number(url.searchParams.get('limit')))
      .map((time) => [time, String(price), String(price + 2), String(price - 2), String(price), '100']);
    return new Response(JSON.stringify(rows), {
      headers: {
        'content-type': 'application/json',
        'x-candle-confirmed': String(endTime === null && url.searchParams.get('confirm') === 'true'),
      },
      status: 200,
    });
  }) as typeof fetch;
  return {
    requests,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
};

const loadRatioHistory = (symbol: string) =>
  loadSupportResistanceHistory(
    (endTime) =>
      fetchMarketCandleBatch(symbol, '1d', {
        limit: SUPPORT_RESISTANCE_HISTORY_PAGE_SIZE,
        endTime,
        requireConfirmation: endTime === undefined,
      }),
    new AbortController().signal,
  );

test('SNR history on a ratio with stock legs walks to the empty page before inception', async () => {
  const days = 2_500;
  const sameInception = installStockRouteFetch({ IBM: FIRST_LAKE_DAY, KO: FIRST_LAKE_DAY }, days);
  try {
    const loaded = await loadRatioHistory('STOCK:IBM/STOCK:KO');
    assert.equal(loaded.length, days);
    assert.equal(loaded[0]!.time, FIRST_LAKE_DAY);
    assert.ok(loaded.every((row) => row.close === 2));
    assert.equal(sameInception.requests[0]!.searchParams.get('confirm'), 'true');
    assert.equal(sameInception.requests.at(-1)!.searchParams.get('endTime'), '138599999');
  } finally {
    sameInception.restore();
  }

  // KO lists later, so IBM still answers a full page when the ratio runs out.
  const koFirstDay = FIRST_LAKE_DAY + 1_234 * DAY_MS;
  const laterInception = installStockRouteFetch({ IBM: FIRST_LAKE_DAY, KO: koFirstDay }, days);
  try {
    const loaded = await loadRatioHistory('STOCK:IBM/STOCK:KO');
    assert.equal(loaded.length, days - 1_234);
    assert.equal(loaded[0]!.time, koFirstDay);
    assert.equal(laterInception.requests.at(-1)!.searchParams.get('endTime'), String(koFirstDay - 1));
  } finally {
    laterInception.restore();
  }
});

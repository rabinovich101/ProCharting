import assert from 'node:assert/strict';
import test from 'node:test';

import { computeIndicatorSeries, getIndicatorDefinition } from '../lib/indicators.ts';
import { loadSupportResistanceHistory } from '../features/chart/services/support-resistance-history.ts';
import type { Candle } from '../features/chart/types/market.ts';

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

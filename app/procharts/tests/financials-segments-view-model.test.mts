import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { TradingViewSegmentBreakdown } from '../../../packages/scanner-core/src/financials/document.ts';
import {
  SEGMENT_REVENUE_COPY,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '../features/financials/lib/overview/overview-copy.ts';
import {
  buildSegmentBlock,
  buildSegmentsTabModel,
} from '../features/financials/lib/segments-view-model.ts';
import type { SegmentBlockId } from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

/**
 * The Segments tab's view model (design/DESIGN.md § Financials view, Segments tab), against the
 * committed quote documents and financials-segments.html's cells.
 */

const DASH = '—';

const buildModel = (response: FinancialsReady, isPolling = false) =>
  buildSegmentsTabModel({ response, isPolling });

const readReadyBlock = (name: string, id: SegmentBlockId) => {
  const model = buildModel(loadReadyFixture(name));
  assert.equal(model.kind, 'ready', name);
  if (model.kind !== 'ready') throw new Error(`${name} has no segments`);
  const block = model.blocks.find((entry) => entry.id === id);
  if (block?.status !== 'ready') throw new Error(`${name} ${id} is not ready`);
  return block;
};

/** A row's printed cells by year label. */
const readCells = (name: string, id: SegmentBlockId, label: string) => {
  const block = readReadyBlock(name, id);
  const row = block.table.rows.find((entry) => entry.label === label);
  assert.ok(row, `${name} ${id} ${label}`);
  return Object.fromEntries(
    block.columns.map((column, index) => [column.label, row.cells[index].text.replace(/\s/g, ' ')]),
  );
};

/** A fixture whose quote document's segments are replaced. */
const withSegments = (
  name: string,
  segments: { bySource?: TradingViewSegmentBreakdown; byCountry?: TradingViewSegmentBreakdown },
): FinancialsReady => {
  const response = loadReadyFixture(name);
  const quote = response.quote!;
  return {
    ...response,
    quote: { ...quote, segments: { ...quote.segments!, ...segments } },
  };
};

const ABSENT: TradingViewSegmentBreakdown = { status: 'absent', periods: [], series: [] };

describe('series and colours', () => {
  test("AAOI: TradingView's order, colours 1–5, every year a column", () => {
    const block = readReadyBlock('aaoi', 'source');
    assert.equal(block.title, 'By source');
    assert.equal(block.currency, 'USD');
    assert.deepEqual(
      block.series.map((entry) => [entry.label, entry.colorVar]),
      [
        ['Cable Television', '--viz-series-1'],
        ['Data Center', '--viz-series-2'],
        ['Telecom', '--viz-series-3'],
        // Before Other: AAOI 2024 lists it first, at 3.00 K.
        ['Fiber-to-the-Home and Other', '--viz-series-4'],
        ['Other', '--viz-series-5'],
      ],
    );
    assert.equal(block.columns.length, 16);
    assert.deepEqual(block.columns[0], { id: 'FY2010', label: '2010' });
    assert.deepEqual(block.columns.at(-1), { id: 'FY2025', label: '2025' });
    assert.deepEqual(
      readReadyBlock('aaoi', 'country').series.map((entry) => entry.label),
      ['China', 'Taiwan', 'United States'],
    );
  });

  test('AAPL By source: 13 series over 20 years, historic segments kept', () => {
    const block = readReadyBlock('aapl', 'source');
    assert.equal(block.columns.length, 20);
    assert.equal(block.columns[0].label, '2006');
    assert.deepEqual(
      block.series.map((entry) => entry.label),
      [
        'iPhone',
        'Services',
        'Wearables, Home and Accessories',
        'Mac',
        'iPad',
        'Other Products',
        'Accessories',
        'iPod',
        'Mac Portables',
        'Other Music Related Products and Services',
        'Mac Desktops',
        'Software, Service, and Other Net Sales',
        'Peripherals and Other Hardware',
      ],
    );
    assert.deepEqual(
      block.series.map((entry) => entry.colorVar),
      Array.from({ length: 13 }, (_, index) => `--viz-series-${index + 1}`),
    );
  });

  test('JPM By source: 12 series, Reconciling Items 8th through its one positive year', () => {
    const block = readReadyBlock('jpm', 'source');
    assert.equal(block.series.length, 12);
    assert.equal(block.series[7].label, 'Reconciling Items');
    assert.equal(block.series[7].colorVar, '--viz-series-8');
  });

  test('KO By country: 14 series, the 14th takes viz-series-14', () => {
    const block = readReadyBlock('ko', 'country');
    assert.equal(block.series.length, 14);
    assert.deepEqual(
      [block.series[13].label, block.series[13].colorVar],
      ['East, South Asia and Pacific Rim', '--viz-series-14'],
    );
  });

  test('series ids are by index, the chart and the table share them', () => {
    const block = readReadyBlock('aaoi', 'country');
    assert.deepEqual(
      block.series.map((entry) => entry.rowId),
      ['country-1', 'country-2', 'country-3'],
    );
    assert.deepEqual(
      block.table.rows.map((row) => [row.id, row.colorVar]),
      block.series.map((entry) => [entry.rowId, entry.colorVar]),
    );
  });
});

describe('the table', () => {
  test('every row charted, every year a column, compact figures, no unit note', () => {
    const block = readReadyBlock('aaoi', 'source');
    assert.equal(block.table.ariaLabel, 'Revenue by source');
    assert.equal(readReadyBlock('aaoi', 'country').table.ariaLabel, 'Revenue by country');
    assert.equal(block.table.currency, 'USD');
    assert.equal(block.table.unitNote, null);
    assert.deepEqual(block.table.columns, block.columns);
    assert.ok(block.table.rows.every((row) => row.colorVar !== null));
    assert.ok(block.table.rows.every((row) => row.cells.every((cell) => cell.tone === null)));
  });

  test("AAOI's cells as the gallery prints them", () => {
    const fiber = readCells('aaoi', 'source', 'Fiber-to-the-Home and Other');
    assert.equal(fiber['2017'], '490.00 K');
    assert.equal(fiber['2024'], '3.00 K');
    assert.equal(fiber['2025'], '1.21 M');
    assert.equal(readCells('aaoi', 'source', 'Cable Television')['2025'], '245.12 M');
    assert.equal(readCells('aaoi', 'source', 'Data Center')['2010'], DASH);
    assert.equal(readCells('aaoi', 'source', 'Data Center')['2011'], '14.00 K');
    assert.equal(readCells('aaoi', 'source', 'Other')['2025'], DASH);
    const country2015 = ['China', 'Taiwan', 'United States'].map(
      (label) => readCells('aaoi', 'country', label)['2015'],
    );
    assert.deepEqual(country2015, ['20.64 M', '115.27 M', '54.00 M']);
  });

  test('a negative value prints —, as no value', () => {
    const reconciling = readCells('jpm', 'source', 'Reconciling Items');
    assert.equal(reconciling['2025'], DASH);
    assert.equal(reconciling['2012'], '2.86 B');
    assert.equal(readCells('jpm', 'source', 'Corporate Segment')['2021'], DASH);
    const block = readReadyBlock('jpm', 'source');
    assert.equal(block.series[7].values.at(-1), null);
  });

  test('zero is a value: "0.00"', () => {
    const block = buildSegmentBlock(
      'source',
      {
        status: 'ok',
        periods: ['2024', '2025'],
        series: [
          { label: 'Products', values: [5, 0] },
          { label: 'Gone', values: [-2, -1] },
        ],
      },
      'EUR',
    );
    assert.equal(block.status, 'ready');
    if (block.status !== 'ready') return;
    // A label with no value ≥ 0 has no row.
    assert.deepEqual(
      block.table.rows.map((row) => [row.label, row.cells.map((cell) => cell.text)]),
      [['Products', ['5.00', '0.00']]],
    );
    assert.equal(block.table.currency, 'EUR');
  });
});

describe('states', () => {
  test('ready: both blocks, By source first', () => {
    const model = buildModel(loadReadyFixture('aaoi'));
    assert.equal(model.kind, 'ready');
    if (model.kind !== 'ready') return;
    assert.deepEqual(
      model.blocks.map((block) => [block.id, block.title, block.status]),
      [
        ['source', 'By source', 'ready'],
        ['country', 'By country', 'ready'],
      ],
    );
  });

  test('the quote pending: loading while the hook polls, the TradingView line after', () => {
    const response = loadReadyFixture('aaoi');
    const pending: FinancialsReady = {
      ...response,
      refreshing: true,
      sections: { ...response.sections, quote: 'pending' },
      quote: null,
    };
    assert.deepEqual(buildModel(pending, true), { kind: 'loading' });
    assert.deepEqual(buildModel(pending, false), {
      kind: 'unavailable',
      message: TRADINGVIEW_UNAVAILABLE_COPY,
    });
  });

  test('a revision-1 document: loading while refreshed under the poll, then not stored yet', () => {
    const revisionOne = loadReadyFixture('aaoi-quote-revision-1');
    assert.equal(revisionOne.quote?.segments, undefined);
    assert.deepEqual(buildModel({ ...revisionOne, refreshing: true }, true), { kind: 'loading' });
    const notStored = { kind: 'unavailable', message: SEGMENT_REVENUE_COPY.notStoredYet };
    assert.deepEqual(buildModel({ ...revisionOne, refreshing: true }, false), notStored);
    assert.deepEqual(buildModel(revisionOne, true), notStored);
    assert.equal(
      SEGMENT_REVENUE_COPY.notStoredYet,
      "Segment revenue isn't available for this company yet.",
    );
  });

  test('the quote unavailable: the TradingView line', () => {
    const response = loadReadyFixture('aaoi');
    const unavailable: FinancialsReady = {
      ...response,
      sections: { ...response.sections, quote: 'unavailable' },
      quote: null,
    };
    assert.deepEqual(buildModel(unavailable), {
      kind: 'unavailable',
      message: "TradingView data isn't available for this company right now.",
    });
  });

  test('one breakdown missing: its block is a line, the other renders', () => {
    const model = buildModel(withSegments('aaoi', { byCountry: ABSENT }));
    assert.equal(model.kind, 'ready');
    if (model.kind !== 'ready') return;
    assert.equal(model.blocks[0].status, 'ready');
    assert.deepEqual(model.blocks[1], {
      status: 'unavailable',
      id: 'country',
      title: 'By country',
      message: "Revenue by country isn't in this company's TradingView figures.",
    });
    const noSource = buildModel(withSegments('aaoi', { bySource: { ...ABSENT, status: 'none' } }));
    assert.equal(noSource.kind, 'ready');
    if (noSource.kind !== 'ready') return;
    assert.deepEqual(noSource.blocks[0], {
      status: 'unavailable',
      id: 'source',
      title: 'By source',
      message: "Revenue by source isn't in this company's TradingView figures.",
    });
    assert.equal(noSource.blocks[1].status, 'ready');
  });

  test('a breakdown whose every value is negative is missing too', () => {
    const negative: TradingViewSegmentBreakdown = {
      status: 'ok',
      periods: ['2025'],
      series: [{ label: 'Eliminations', values: [-4] }],
    };
    const model = buildModel(withSegments('aaoi', { bySource: negative }));
    assert.equal(model.kind, 'ready');
    if (model.kind !== 'ready') return;
    assert.equal(model.blocks[0].status, 'unavailable');
  });

  test('both breakdowns missing: the tab line', () => {
    assert.deepEqual(buildModel(withSegments('aaoi', { bySource: ABSENT, byCountry: ABSENT })), {
      kind: 'unavailable',
      message: "Segment revenue isn't in this company's TradingView figures.",
    });
  });
});

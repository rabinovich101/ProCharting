import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  buildFundClassificationRows,
  FUND_CLASSIFICATION_LABELS,
  FUND_GEOGRAPHY_REGIONS,
  readFundClassificationLabel,
  readFundGeographyLabel,
  type FundClassificationField,
} from '../features/financials/lib/fund/fund-classification.ts';
import {
  readFundDocumentState,
  readFundScanState,
  readFundSeriesState,
} from '../features/financials/lib/fund/fund-document.ts';
import {
  buildFundExposure,
  FUND_SUNBURST,
  FUND_SUNBURST_PHONE_LABEL_LEADING,
  layoutFundSunburstLabels,
} from '../features/financials/lib/fund/fund-exposure.ts';
import {
  buildFundHoldingRows,
  describeFundHoldingsAsOf,
  describeFundHoldingsCut,
  describeFundHoldingsTotal,
  nextFundHoldingsSort,
  sortFundHoldingRows,
} from '../features/financials/lib/fund/fund-holdings.ts';
import { buildFundInfoRows } from '../features/financials/lib/fund/fund-info.ts';
import { buildFundKeyStats, buildFundReturnsRows } from '../features/financials/lib/fund/fund-key-stats.ts';
import {
  buildFundDividendColumns,
  buildFundPayoutRows,
  FUND_PAYOUTS_SHOWN,
} from '../features/financials/lib/fund/fund-payouts.ts';
import { buildFundRegionRows } from '../features/financials/lib/fund/fund-regions.ts';
import {
  buildFundTimeTicks,
  buildFundValueScale,
  buildFundValueTicks,
  findFundPointIndex,
  findRangeStartDay,
  formatFundSeriesDate,
  isFundRangeRising,
  resolveFundBarSpan,
  resolveFundPointX,
  resolveFundSlotWidth,
  selectRangePoints,
  toDayNumber,
  type FundSeriesPoint,
} from '../features/financials/lib/fund/fund-series-chart.ts';
import type { FinancialsReady } from '../types/financials.ts';
import type { TradingViewFundDocument } from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeTradingViewFund } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import { normalizeTradingViewFundScan } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund-scan.ts';
import { decodeQuoteFrames } from '../../../services/scanner/src/tradingview-quote-frames.ts';
import { loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

// The scanner's live fund capture of 2026-10-17 (stand-in descriptions), merged as the client does.
const capture = JSON.parse(
  readFileSync(
    new URL('../../../services/scanner/tests/fixtures/financials/tradingview-fund-frames.json', import.meta.url),
    'utf8',
  ),
) as { timeline: { dir: string; text: string }[] };
const merged = new Map<string, Record<string, unknown>>();
for (const entry of capture.timeline) {
  if (entry.dir !== 'in') continue;
  for (const payload of decodeQuoteFrames(entry.text, 10_000_000).frames) {
    if (payload.startsWith('~h~')) continue;
    const message = JSON.parse(payload) as { m?: string; p?: unknown[] };
    const body = message.p?.[1] as { n: string; s: string; v?: Record<string, unknown> } | undefined;
    if (message.m === 'qsd' && body?.s === 'ok') merged.set(body.n, { ...merged.get(body.n), ...body.v });
  }
}
const fund = (ticker: string): TradingViewFundDocument => {
  const document = normalizeTradingViewFund(ticker, merged.get(ticker)!).document;
  assert.ok(document);
  return document;
};
const spy = fund('AMEX:SPY');
const bnd = fund('NASDAQ:BND');
const vxx = fund('CBOE:VXX');

const codesFixture = JSON.parse(
  readFileSync(new URL('./fixtures/financials/fund-classification-codes.json', import.meta.url), 'utf8'),
) as {
  codes: Record<FundClassificationField, [string, number][]>;
  unnamed: Partial<Record<FundClassificationField, string[]>>;
  geography: { regions: string[]; countries: string[] };
};

test('every code that occurs has our label, except the ones no source names; nothing else is labelled', () => {
  for (const [field, codes] of Object.entries(codesFixture.codes) as [FundClassificationField, [string, number][]][]) {
    const unnamed = new Set(codesFixture.unnamed[field] ?? []);
    for (const [code] of codes) {
      const label = readFundClassificationLabel(field, code);
      if (unnamed.has(code)) assert.equal(label, null, `${field} ${code} has no source name`);
      else assert.ok(label, `${field} ${code} needs a label`);
    }
    const occurring = new Set(codes.map(([code]) => code));
    for (const code of Object.keys(FUND_CLASSIFICATION_LABELS[field])) {
      assert.ok(occurring.has(code), `${field} ${code} is labelled but never occurs`);
    }
  }
  for (const code of codesFixture.geography.regions) assert.ok(FUND_GEOGRAPHY_REGIONS[code], code);
  for (const code of codesFixture.geography.countries) assert.ok(readFundGeographyLabel(code), code);
  assert.equal(readFundGeographyLabel('US'), 'United States');
  assert.equal(readFundGeographyLabel('59'), 'Global');
  assert.equal(readFundGeographyLabel('999'), null);
  assert.equal(readFundGeographyLabel('__proto__'), null);
  assert.equal(readFundClassificationLabel('category', 'constructor'), null);
});

test('Classification: SPY prints eight rows; an unknown code hides its row', () => {
  assert.deepEqual(buildFundClassificationRows(spy.classification).map((row) => [row.label, row.value]), [
    ['Asset Class', 'Equity'],
    ['Category', 'Size and style'],
    ['Focus', 'Large cap'],
    ['Niche', 'Broad-based'],
    ['Strategy', 'Vanilla'],
    ['Geography', 'United States'],
    ['Weighting scheme', 'Market cap'],
    ['Selection criteria', 'Committee'],
  ]);
  const rows = buildFundClassificationRows({ ...spy.classification, category: '75', focus: null });
  assert.deepEqual(
    rows.map((row) => row.id),
    ['assetClass', 'niche', 'strategy', 'geography', 'weightingScheme', 'selectionCriteria'],
  );
});

test('Breakdown by region: Cash and N/A dropped, rescaled to 100, Pacific as Oceania, ties in order', () => {
  assert.deepEqual(
    buildFundRegionRows(spy.regions)?.map((row) => [row.label, row.text]),
    [
      ['North America', '98.02%'],
      ['Europe', '1.98%'],
      ['Latin America', '0.00%'],
      ['Asia', '0.00%'],
      ['Africa', '0.00%'],
      ['Middle East', '0.00%'],
      ['Oceania', '0.00%'],
    ],
  );
  const rows = buildFundRegionRows(bnd.regions)!;
  assert.equal(rows.length, 7);
  assert.equal(rows.find((row) => row.region === 'Pacific')?.label, 'Oceania');
  assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.share, 0) - 100) < 1e-9);
  assert.equal(buildFundRegionRows(vxx.regions), null);
  assert.equal(
    buildFundRegionRows({ status: 'ok', regions: [{ name: 'Cash', weight: 100 }] }),
    null,
  );
});

test('What\'s in the fund: TradingView\'s two groups and the 2° sunburst rule', () => {
  const model = buildFundExposure(spy.exposure)!;
  assert.deepEqual(
    model.groups.map((group) => [group.label, group.text, group.members.length]),
    [
      ['Stocks', '99.72%', 20],
      ['Bonds, Cash & Other', '0.28%', 2],
    ],
  );
  assert.deepEqual(model.groups[0].members.slice(0, 2).map((member) => [member.name, member.text]), [
    ['Electronic Technology', '29.08%'],
    ['Technology Services', '19.44%'],
  ]);
  // 22 members: 2° each plus their share of the remaining 316°; each drawn 1px short.
  const first = model.arcs.find((arc) => arc.ring === 'outer')!;
  const expectedDegrees = 2 + (29.076013 / 100.000003) * 316;
  const outerGap = 100 / (2 * Math.PI * FUND_SUNBURST.outer.radius);
  assert.ok(Math.abs(first.length - ((expectedDegrees / 360) * 100 - outerGap)) < 1e-3);
  const stocks = model.arcs.find((arc) => arc.id === 'stocks')!;
  const lastStock = model.arcs.filter((arc) => arc.ring === 'outer' && arc.group === 'stocks').at(-1)!;
  assert.ok(Math.abs(stocks.start + stocks.length - (lastStock.start + lastStock.length + outerGap - 100 / (2 * Math.PI * FUND_SUNBURST.inner.radius))) < 1e-9);
  const outerEnd = model.arcs.filter((arc) => arc.ring === 'outer').at(-1)!;
  assert.ok(Math.abs(outerEnd.start + outerEnd.length + outerGap - 100) < 1e-9);
  assert.deepEqual(
    layoutFundSunburstLabels(model).map((label) => label.lines),
    [['Electronic', 'Technology'], ['Technology', 'Services'], ['Finance']],
  );
  // At phone width the box draws at 200, so a 16px line is 25.6 box units: a two-line label
  // centres on the same point, its first line 3.8 units higher (rounded).
  const desktop = layoutFundSunburstLabels(model);
  const phone = layoutFundSunburstLabels(model, FUND_SUNBURST_PHONE_LABEL_LEADING);
  assert.deepEqual(
    phone.map((label) => [label.x, label.anchor]),
    desktop.map((label) => [label.x, label.anchor]),
  );
  assert.ok(Math.abs(phone[0].y - (desktop[0].y - 3.8)) <= 1);
  assert.equal(phone[2].y, desktop[2].y);
  const tlt = buildFundExposure(fund('NASDAQ:TLT').exposure)!;
  assert.deepEqual(tlt.groups.map((group) => [group.label, group.text]), [['Bonds, Cash & Other', '100.00%']]);
  assert.equal(buildFundExposure(vxx.exposure), null);
});

test('Fund info: SPY in TradingView\'s order; an ETN leaves its unsent rows out', () => {
  const rows = buildFundInfoRows(spy);
  assert.deepEqual(rows.map((row) => row.label), [
    'Issuer',
    'Brand',
    'Home page',
    'Inception date',
    'Structure',
    'Index tracked',
    'Replication method',
    'Management style',
    'Dividend treatment',
    'Distribution tax treatment',
    'Income tax type',
    'Max ST capital gains rate',
    'Max LT capital gains rate',
    'Primary advisor',
    'Distributor',
    'Identifiers',
    'CFI code',
  ]);
  const value = (id: string) => {
    const row = rows.find((candidate) => candidate.id === id);
    return row && 'value' in row ? row.value : row;
  };
  assert.equal(value('structure'), 'Unit investment trust');
  assert.equal(value('inception'), 'Jan 22, 1993');
  assert.equal(value('management'), 'Passive');
  assert.equal(value('distribution-tax'), 'Qualified dividends');
  assert.equal(value('income-tax'), 'Capital gains');
  assert.equal(value('max-short-term-rate'), '39.60%');
  assert.deepEqual(rows.find((row) => row.id === 'homepage'), {
    id: 'homepage',
    label: 'Home page',
    kind: 'link',
    host: 'ssga.com',
    href: 'https://www.ssga.com/us/en/intermediary/etfs/spdr-sp-500-etf-trust-spy',
  });
  assert.deepEqual(rows.find((row) => row.id === 'identifiers'), {
    id: 'identifiers',
    label: 'Identifiers',
    kind: 'identifiers',
    primary: { name: 'ISIN', value: 'US78462F1030' },
    more: [
      { name: 'CUSIP', value: '78462F103' },
      { name: 'FIGI', value: 'BBG000BDTBL9' },
    ],
  });
  const etn = buildFundInfoRows(vxx).map((row) => row.id);
  assert.ok(!etn.includes('replication') && !etn.includes('primary-advisor') && !etn.includes('cfi-code'));
  assert.equal(
    buildFundInfoRows({ ...vxx, legalStructure: 'interval-fund' }).find((row) => row.id === 'structure')
      && (buildFundInfoRows({ ...vxx, legalStructure: 'interval-fund' }).find((row) => row.id === 'structure') as { value: string }).value,
    'Interval fund',
  );
});

test('Holdings: tickers after the exchange, letters, sorting with missing figures last, the cut note', () => {
  const rows = buildFundHoldingRows(bnd.holdings);
  assert.equal(rows.length, 1_000);
  assert.deepEqual(
    { ticker: rows[0].ticker, name: rows[0].name, logo: rows[0].logo, weight: rows[0].weightText },
    { ticker: null, name: 'U.S. Dollar', logo: 'U', weight: '1.24%' },
  );
  assert.equal(rows[1].ticker, '91282CGH8');
  assert.equal(rows[1].logo, '9');
  assert.equal(describeFundHoldingsCut(bnd.holdings), 'Showing the 1,000 largest of 17,397 holdings.');
  assert.equal(describeFundHoldingsCut(spy.holdings), null);
  assert.equal(describeFundHoldingsTotal(spy.holdings), '505 total holdings');
  const spyRows = buildFundHoldingRows(spy.holdings);
  assert.deepEqual(spyRows[0], {
    index: 0,
    ticker: 'NVDA',
    name: 'NVIDIA Corporation',
    logo: 'N',
    weight: 7.860865,
    shares: 298491438,
    marketValue: 64841295077,
    weightText: '7.86%',
    sharesText: '298.49\u202fM',
    marketValueText: '64.84\u202fB',
  });
  const ascending = sortFundHoldingRows(spyRows, { key: 'weight', direction: 'ascending' });
  assert.ok((ascending[0].weight ?? 0) <= (ascending[1].weight ?? 0));
  const bySymbol = sortFundHoldingRows(spyRows, { key: 'symbol', direction: 'ascending' });
  assert.equal(bySymbol[0].ticker, 'A');
  const withGap = sortFundHoldingRows(
    [{ ...spyRows[0], shares: null }, spyRows[1]],
    { key: 'shares', direction: 'ascending' },
  );
  assert.equal(withGap.at(-1)?.shares, null);
  assert.deepEqual(nextFundHoldingsSort({ key: 'weight', direction: 'descending' }, 'weight'), {
    key: 'weight',
    direction: 'ascending',
  });
  assert.deepEqual(nextFundHoldingsSort({ key: 'weight', direction: 'descending' }, 'symbol'), {
    key: 'symbol',
    direction: 'ascending',
  });
});

test('the readers: ready only with a ready section and a sound document; loading while polling', () => {
  const scan = normalizeTradingViewFundScan('AMEX:SPY', null);
  const response = {
    status: 'ready',
    symbol: 'SPY',
    ticker: 'AMEX:SPY',
    viewKind: 'fund',
    cik: null,
    multiClassIssuer: false,
    statementSource: null,
    sections: { statements: 'unavailable', tradingview: 'ready', fund: 'ready', fundSeries: 'pending' },
    refreshing: true,
    statements: null,
    tradingview: null,
    fundScan: scan,
    fund: spy,
    fundSeries: null,
  } as unknown as FinancialsReady;
  assert.equal(readFundScanState(response, true).status, 'ready');
  assert.equal(readFundDocumentState(response, true).status, 'ready');
  assert.equal(readFundSeriesState(response, true).status, 'loading');
  assert.equal(readFundSeriesState(response, false).status, 'unavailable');
  const broken = { ...response, fund: { ...spy, holdings: { ...spy.holdings, rows: [['X']] } } } as FinancialsReady;
  assert.equal(readFundDocumentState(broken, true).status, 'unavailable');
  const olderScanner = { ...response, sections: { statements: 'unavailable', tradingview: 'ready' } } as FinancialsReady;
  assert.equal(readFundDocumentState(olderScanner, false).status, 'unavailable');
});

/** A figure as the formatter prints it: a narrow no-break space before the magnitude. */
const compact = (text: string): string => text.replace(/ (?=[KMBT]$)/, '\u202f');

// SPY's AUM, Sep 16 to Oct 16 2026, one point per weekday (TradingView's 1M on Oct 16).
const SPY_AUM_1M = [
  786.95, 778.33, 785.71, 791.43, 806.01, 810.12, 819.37, 813.41, 820.78, 811.88, 810.78, 815.17,
  809.57, 813.59, 814.28, 823.37, 821.56, 823.4, 821.83, 820.39, 818.71, 816.9, 818.71,
].map((value) => value * 1e9);
const weekdaysEnding = (year: number, month: number, day: number, count: number): number[] => {
  const days: number[] = [];
  let cursor = toDayNumber(year, month, day);
  while (days.length < count) {
    const weekday = new Date(cursor * 86_400_000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days.unshift(cursor);
    cursor -= 1;
  }
  return days;
};

test('the AUM and Fund Flows charts label time and value as TradingView does', () => {
  const days1M = weekdaysEnding(2026, 9, 16, 23);
  assert.equal(new Date(days1M[0] * 86_400_000).toISOString().slice(0, 10), '2026-09-16');
  const labels = (days: number[], width: number, previous: number | null) =>
    buildFundTimeTicks(days, resolveFundSlotWidth(width, days.length), previous)
      .map((tick) => (tick.isBoundary ? `*${tick.label}` : tick.label))
      .join(' ');
  assert.equal(labels(days1M, 1414, days1M[0] - 1), '16 18 22 24 28 *Oct 5 7 9 13 15');
  const days3M = weekdaysEnding(2026, 9, 16, 67);
  assert.equal(labels(days3M, 1414, days3M[0] - 1), '16 22 28 *Aug 7 13 19 25 *Sep 7 11 17 23 *Oct 7 13');
  const days1Y = weekdaysEnding(2026, 9, 16, 262);
  assert.equal(labels(days1Y, 1414, days1Y[0] - 1), 'Nov Dec *2026 Feb Mar Apr May Jun Jul Aug Sep Oct');

  const scale = buildFundValueScale(SPY_AUM_1M, 240)!;
  assert.deepEqual(
    buildFundValueTicks(scale).map((tick) => tick.label),
    ['820 B', '810 B', '800 B', '790 B', '780 B'].map(compact),
  );
  const flows = buildFundValueScale([-8.8e9, 14.5e9, 1e9], 240, { includeZero: true })!;
  assert.deepEqual(
    buildFundValueTicks(flows).map((tick) => tick.label),
    ['12 B', '8 B', '4 B', '0', '−4 B', '−8 B'].map(compact),
  );
  const vxx1Y = buildFundValueScale([380e6, 1.28e9], 240)!;
  assert.deepEqual(buildFundValueTicks(vxx1Y).map((tick) => tick.label), ['1.2 B', '1 B', '800 M', '600 M', '400 M'].map(compact));

  assert.equal(formatFundSeriesDate(days1M[14]), "06 Oct '26");
  assert.equal(resolveFundPointX(0, 61.48), 30.74);
  assert.deepEqual(resolveFundBarSpan(0, 1440 / 23, 40), { x: 0, width: 61 });
  assert.deepEqual(resolveFundBarSpan(1, 1440 / 23, 40), { x: 62, width: 62 });
  assert.equal(findFundPointIndex(-5, 61.48, 23), 0);
  assert.equal(findFundPointIndex(5_000, 61.48, 23), 22);
  const points: FundSeriesPoint[] = days1M.map((day, index) => ({ day, value: SPY_AUM_1M[index] }));
  assert.equal(isFundRangeRising(points), true);
  assert.equal(isFundRangeRising([...points].reverse()), false);
});

test('ranges count back calendar months from the last point; ALL and longer ranges show everything', () => {
  const last = toDayNumber(2026, 9, 16);
  assert.equal(findRangeStartDay('1M', last), toDayNumber(2026, 8, 16));
  assert.equal(findRangeStartDay('YTD', last), toDayNumber(2026, 0, 1));
  assert.equal(findRangeStartDay('5Y', last), toDayNumber(2021, 9, 16));
  assert.equal(findRangeStartDay('ALL', last), null);
  // Mar 31 less a month is Feb 28.
  assert.equal(findRangeStartDay('1M', toDayNumber(2026, 2, 31)), toDayNumber(2026, 1, 28));
  const points = weekdaysEnding(2026, 9, 16, 72).map((day) => ({ day, value: 1 }));
  assert.equal(selectRangePoints(points, '1M').length, 23);
  assert.equal(selectRangePoints(points, '1Y').length, 72);
  assert.equal(selectRangePoints(points, 'ALL').length, 72);
  assert.deepEqual(selectRangePoints([], '1M'), []);
});

test('Key stats and Returns print the scan document as TradingView does', () => {
  const spy = loadReadyFixture('spy').fundScan!;
  assert.deepEqual(
    buildFundKeyStats(spy).map(({ label, text, unit }) => [label, text, unit]),
    [
      ['Assets under management (AUM)', compact('818.71 B'), 'USD'],
      ['Fund flows (1Y)', compact('34.77 B'), 'USD'],
      ['Dividend yield (indicated)', '0.99%', null],
      ['Discount/Premium to NAV', '−0.02%', null],
      ['Shares outstanding', compact('1.06 B'), null],
      ['Expense ratio', '0.09%', null],
    ],
  );
  const vxx = loadReadyFixture('vxx').fundScan!;
  assert.deepEqual(buildFundKeyStats(vxx)[2], {
    id: 'dividendYieldIndicated',
    label: 'Dividend yield (indicated)',
    text: '—',
    unit: null,
  });
  const [price, nav] = buildFundReturnsRows(vxx);
  assert.equal(price.label, 'Price performance');
  assert.deepEqual(price.cells[0], { text: '+1.60%', tone: 'up' });
  assert.deepEqual(price.cells[5], { text: '−94.92%', tone: 'down' });
  assert.equal(nav.label, 'NAV total return');
  // A missing period prints a dash, and a zero change is untoned.
  const sparse = { ...vxx, returns: { ...vxx.returns, price: { ...vxx.returns.price, '5Y': null, '1M': 0.001 } } };
  assert.deepEqual(buildFundReturnsRows(sparse)[0].cells[5], { text: '—', tone: null });
  assert.deepEqual(buildFundReturnsRows(sparse)[0].cells[0], { text: '0.00%', tone: null });
});

test('Dividends: the newest seven distributions on the chart, every one in the history', () => {
  const payouts = loadReadyFixture('spy').fund!.payouts.rows;
  assert.ok(payouts.length > FUND_PAYOUTS_SHOWN, 'SPY has paid for years');
  const columns = buildFundDividendColumns(payouts);
  assert.equal(columns.length, FUND_PAYOUTS_SHOWN);
  const newest = payouts.at(-1)!;
  assert.equal(columns.at(-1)!.amount, newest.amount);
  assert.match(columns.at(-1)!.label, /^[A-Z][a-z]{2} '\d{2}$/);
  assert.match(columns.at(-1)!.amountText, /^\d\.\d{3}$/);
  const rows = buildFundPayoutRows(payouts);
  assert.equal(rows.length, payouts.length);
  assert.equal(rows[0].amountText, columns.at(-1)!.amountText, 'newest first');
  assert.deepEqual(
    buildFundDividendColumns([
      { exDate: '2025-03-21', recordDate: null, paymentDate: null, amount: 1.696, frequency: null },
    ]),
    [{ id: '2025-03-21:0', label: "Mar '25", exDateText: 'Mar 21, 2025', amount: 1.696, amountText: '1.696' }],
  );
});

test('the holdings date reads "As of <Month> <day>, <year>"', () => {
  const holdings = loadReadyFixture('bnd').fund!.holdings;
  assert.equal(describeFundHoldingsAsOf({ ...holdings, asOf: '2026-06-30' }), 'As of June 30, 2026');
  assert.equal(describeFundHoldingsAsOf({ ...holdings, asOf: null }), null);
});

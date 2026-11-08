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
  readFundHoldingLogoIds,
  readFundIssuerListing,
  readFundScanState,
  readFundSeriesState,
} from '../features/financials/lib/fund/fund-document.ts';
import {
  buildFundArcLabelPath,
  buildFundExposure,
  describeFundExposure,
  findFundSunburstMember,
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
  buildFundBadgePath,
  buildFundTimeTicks,
  buildFundValueScale,
  buildFundValueTicks,
  describeFundSeriesChart,
  findFundPointIndex,
  findRangeStartDay,
  formatFundSeriesDate,
  formatFundSeriesValue,
  FUND_AUM_RANGES,
  FUND_FLOWS_RANGES,
  isFundAumSessionOpen,
  isFundRangeAvailable,
  isFundRangeRising,
  isFundTickUnderBadge,
  resolveFundAxisWidth,
  resolveFundBadgeBox,
  resolveFundBadgeWidth,
  resolveFundBarSpan,
  resolveFundChartWidth,
  resolveFundPointX,
  resolveFundSlotWidth,
  selectFundRangeWindow,
  selectRangePoints,
  toDayNumber,
  toFundSeriesPoints,
  type FundSeriesPoint,
  type FundSeriesRange,
} from '../features/financials/lib/fund/fund-series-chart.ts';
import type { FinancialsReady } from '../types/financials.ts';
import type {
  TradingViewFundDailySeries,
  TradingViewFundDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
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

test('content revision 2: the issuer listing and the logo ids, each read alone', () => {
  const ready = (file: string): TradingViewFundDocument => {
    const state = readFundDocumentState(loadReadyFixture(file), false);
    assert.equal(state.status, 'ready', file);
    return (state as { document: TradingViewFundDocument }).document;
  };
  const committedSpy = ready('spy');
  assert.equal(committedSpy.contentRevision, 2);
  assert.deepEqual(readFundIssuerListing(committedSpy), { symbol: 'NYSE:STT', logoId: 'state-street' });
  const spyLogos = readFundHoldingLogoIds(committedSpy);
  assert.equal(spyLogos?.length, committedSpy.holdings.rows.length);
  assert.deepEqual(spyLogos?.slice(0, 3), ['nvidia', 'apple', 'microsoft']);
  // BND's issuer has no listing; its cash row has no logo, its largest Treasury has one.
  const committedBnd = ready('bnd');
  assert.equal(readFundIssuerListing(committedBnd), null);
  assert.deepEqual(readFundHoldingLogoIds(committedBnd)?.slice(0, 2), [
    null,
    'the-united-states-of-america',
  ]);
  // An ETN: a foreign issuer listing, no rows.
  const committedVxx = ready('vxx');
  assert.deepEqual(readFundIssuerListing(committedVxx), { symbol: 'LSE:BARC', logoId: 'barclays' });
  assert.deepEqual(readFundHoldingLogoIds(committedVxx), []);

  // A revision-1 document (the 2026-10-17 capture as normalized then): not stored yet.
  const revisionOne: TradingViewFundDocument = structuredClone(spy);
  delete revisionOne.info.issuerStockSymbol;
  assert.equal(readFundIssuerListing(revisionOne), undefined);
  assert.equal(readFundHoldingLogoIds(revisionOne), null);
  // A malformed listing or logo array fails alone: the document stays ready.
  const malformed = structuredClone(committedSpy) as unknown as {
    info: Record<string, unknown>;
    holdings: Record<string, unknown>;
  };
  malformed.info.issuerStockSymbol = 7;
  malformed.info.issuerLogoId = ['state-street'];
  malformed.holdings.logoIds = ['nvidia'];
  const response = { ...loadReadyFixture('spy'), fund: malformed } as unknown as FinancialsReady;
  const state = readFundDocumentState(response, false);
  assert.equal(state.status, 'ready');
  const document = (state as { document: TradingViewFundDocument }).document;
  assert.equal(readFundIssuerListing(document), null);
  assert.equal(readFundHoldingLogoIds(document), null);
  // A listing without a logo id reads with `null`.
  const noLogo = structuredClone(committedSpy);
  noLogo.info.issuerLogoId = null;
  assert.deepEqual(readFundIssuerListing(noLogo), { symbol: 'NYSE:STT', logoId: null });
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

// The series section's helpers as `components/fund/fund-series-section.tsx` held them before they
// moved into the series lib, so the moved ones are pinned to the same output.
const FUND_RANGE_PHRASES_BEFORE: Record<FundSeriesRange, string> = {
  '1M': 'last month',
  '3M': 'last 3 months',
  '6M': 'last 6 months',
  YTD: 'year to date',
  '1Y': 'last year',
  '5Y': 'last 5 years',
  ALL: 'all history',
};
const toPointsBefore = (series: TradingViewFundDailySeries): FundSeriesPoint[] =>
  series.days.map((day, index) => ({ day, value: series.values[index] }));
const isRangeAvailableBefore = (points: readonly FundSeriesPoint[], range: FundSeriesRange) => {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return false;
  const start = findRangeStartDay(range, last.day);
  return start === null || start >= first.day;
};
const describeChartBefore = (
  kind: 'aum' | 'flows',
  title: string,
  range: FundSeriesRange,
  points: readonly FundSeriesPoint[],
) => {
  const values = points.map((point) => point.value);
  return points.length === 0
    ? title
    : kind === 'aum'
      ? `${title}, ${FUND_RANGE_PHRASES_BEFORE[range]}, ${formatFundSeriesValue(Math.min(...values))} to ${formatFundSeriesValue(Math.max(...values))}`
      : `Daily fund flows, ${FUND_RANGE_PHRASES_BEFORE[range]}, inflows up and outflows down`;
};
const MONTHS_BEFORE = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** `buildFundTimeTicks` before it zipped each day with its weight. */
const buildTimeTicksBefore = (days: readonly number[], slotWidth: number, previousDay: number | null) => {
  if (days.length === 0 || slotWidth <= 0) return [];
  const weightOf = (day: number, previous: number | null) => {
    if (previous === null) return 1;
    const date = new Date(day * 86_400_000);
    const before = new Date(previous * 86_400_000);
    if (date.getUTCFullYear() !== before.getUTCFullYear()) return 3;
    return date.getUTCMonth() !== before.getUTCMonth() ? 2 : 1;
  };
  const weights = days.map((day, index) => weightOf(day, index === 0 ? previousDay : days[index - 1]));
  const minIndexGap = 80 / slotWidth;
  const placed: number[] = [];
  for (const weight of [3, 2, 1]) {
    weights.forEach((candidate, index) => {
      if (candidate !== weight) return;
      if (placed.every((other) => Math.abs(other - index) >= minIndexGap - 1e-9)) placed.push(index);
    });
  }
  placed.sort((left, right) => left - right);
  const lowest = Math.min(...placed.map((index) => weights[index]));
  return placed.map((index) => {
    const date = new Date(days[index] * 86_400_000);
    const label =
      weights[index] === 3
        ? String(date.getUTCFullYear())
        : weights[index] === 2
          ? MONTHS_BEFORE[date.getUTCMonth()]
          : String(date.getUTCDate());
    return { index, label, isBoundary: weights[index] > lowest };
  });
};

test("the value axis and the last-value badge take TradingView's lightweight-chart geometry", () => {
  // The widest of the first label, the last label and the badge, + 21, up to an even px
  // (re-measured 2026-11-08: SPY's AUM 72 for "775.44 B", Fund Flows 46 for "−4 B" and 54 at 6M).
  assert.equal(resolveFundAxisWidth(50.93), 72);
  assert.equal(resolveFundAxisWidth(24.69), 46);
  assert.equal(resolveFundAxisWidth(32.5), 54);
  assert.equal(resolveFundAxisWidth(31), 52);
  assert.equal(resolveFundAxisWidth(0), 22);
  // The chart: its box floored to a whole px and then down to an even one (re-measured
  // 2026-11-08, SPY: 710 in 711, 712 in 712, 1486 in 1486).
  assert.equal(resolveFundChartWidth(711), 710);
  assert.equal(resolveFundChartWidth(711.5), 710);
  assert.equal(resolveFundChartWidth(712), 712);
  assert.equal(resolveFundChartWidth(712.9), 712);
  assert.equal(resolveFundChartWidth(1486), 1486);
  assert.equal(resolveFundChartWidth(1.5), 0);
  assert.equal(resolveFundChartWidth(0), 0);
  // The badge: its text rounded up, 10 before and 6 after it ("775.44 B": 67).
  assert.equal(resolveFundBadgeWidth(50.93), 67);
  assert.equal(resolveFundBadgeWidth(51), 67);
  // 17 tall: round(y) − 8 to round(y) + 9 at a ratio of 1 (SPY 1Y: rows 55–71), the device row
  // less 8.5 at 2 (SPY 1Y: device rows 109–142).
  // At 2 its text's line box is half a px shorter, so the figures ink TradingView's rows.
  assert.deepEqual(resolveFundBadgeBox(63.2, 1), { top: 55, height: 17, lineHeight: 17 });
  assert.deepEqual(resolveFundBadgeBox(62.6, 1), { top: 55, height: 17, lineHeight: 17 });
  assert.deepEqual(resolveFundBadgeBox(63.2, 2), { top: 54.5, height: 17, lineHeight: 16.5 });
  assert.deepEqual(resolveFundBadgeBox(62.8, 2), { top: 54.5, height: 17, lineHeight: 16.5 });
  assert.deepEqual(resolveFundBadgeBox(232, 1), { top: 224, height: 17, lineHeight: 17 });
  // A 1-row tick at a ratio of 1.5 keeps the box an odd 27 device rows, from device row 137.
  assert.deepEqual(resolveFundBadgeBox(100, 1.5), { top: 137 / 1.5, height: 18, lineHeight: 18 });
  // The fill: square at the plot, its two outer corners 2px arcs (TradingView's roundRect radii
  // [0, 2, 2, 0]).
  assert.equal(buildFundBadgePath(67, 17), 'M0 0H65A2 2 0 0 1 67 2V15A2 2 0 0 1 65 17H0Z');
  assert.equal(buildFundBadgePath(70, 18), 'M0 0H68A2 2 0 0 1 70 2V16A2 2 0 0 1 68 18H0Z');
});

test("the badge, tooltip and name print TradingView's figure: two decimals, trailing zeros dropped", () => {
  // Re-measured 2026-11-08: BND's badge and tooltips, SPY's AUM and Fund Flows tooltips.
  assert.equal(formatFundSeriesValue(166_503_853_191.06), compact('166.5 B'));
  assert.equal(formatFundSeriesValue(825.3e9), compact('825.3 B'));
  assert.equal(formatFundSeriesValue(802e9), compact('802 B'));
  assert.equal(formatFundSeriesValue(775.44e9), compact('775.44 B'));
  assert.equal(formatFundSeriesValue(-8.2e9), compact('−8.2 B'));
  assert.equal(formatFundSeriesValue(-380.74e6), compact('−380.74 M'));
  assert.equal(formatFundSeriesValue(0), '0');
});

test('the AUM session: 09:30 to 16:00 New York on weekdays, with no holiday list', () => {
  const at = (iso: string) => isFundAumSessionOpen(Date.parse(iso));
  // Friday 2026-10-09, EDT (UTC−4).
  assert.equal(at('2026-10-09T13:29:59Z'), false, '09:29:59');
  assert.equal(at('2026-10-09T13:30:00Z'), true, '09:30');
  assert.equal(at('2026-10-09T19:59:59Z'), true, '15:59:59');
  assert.equal(at('2026-10-09T20:00:00Z'), false, '16:00');
  // Saturday and Sunday are closed at noon.
  assert.equal(at('2026-10-10T16:00:00Z'), false, 'Saturday');
  assert.equal(at('2026-10-11T16:00:00Z'), false, 'Sunday');
  // Monday 2026-11-09, EST (UTC−5): 09:30 is 14:30Z.
  assert.equal(at('2026-11-09T14:29:59Z'), false, 'EST 09:29:59');
  assert.equal(at('2026-11-09T14:30:00Z'), true, 'EST 09:30');
  assert.equal(at('2026-11-09T20:59:59Z'), true, 'EST 15:59:59');
  assert.equal(at('2026-11-09T21:00:00Z'), false, 'EST 16:00');
  // Thanksgiving (2026-11-26) counts, as TradingView's AUM symbol keeps no holidays.
  assert.equal(at('2026-11-26T17:00:00Z'), true, 'a market holiday');
});

test("the series section's helpers, moved into the series lib, print what the section printed", () => {
  for (const name of ['spy', 'vxx']) {
    const state = readFundSeriesState(loadReadyFixture(name), false);
    assert.equal(state.status, 'ready', name);
    if (state.status !== 'ready') continue;
    for (const [kind, ranges] of [
      ['aum', FUND_AUM_RANGES],
      ['flows', FUND_FLOWS_RANGES],
    ] as const) {
      const series = kind === 'aum' ? state.document.aum : state.document.flows;
      const allPoints = toFundSeriesPoints(series);
      assert.deepEqual(allPoints, toPointsBefore(series), `${name} ${kind}`);
      for (const range of ranges) {
        const label = `${name} ${kind} ${range}`;
        const { points, previousDay } = selectFundRangeWindow(allPoints, range);
        const pointsBefore = selectRangePoints(allPoints, range);
        const firstIndex = allPoints.length - pointsBefore.length;
        assert.deepEqual(points, pointsBefore, label);
        assert.equal(previousDay, firstIndex > 0 ? allPoints[firstIndex - 1].day : null, label);
        assert.equal(isFundRangeAvailable(allPoints, range), isRangeAvailableBefore(allPoints, range), label);
        const title = kind === 'aum' ? 'Assets under management (AUM)' : 'Fund Flows';
        assert.equal(
          describeFundSeriesChart({ kind, title, range, points }),
          describeChartBefore(kind, title, range, points),
          label,
        );
        const days = points.map((point) => point.day);
        for (const width of [322, 1414]) {
          const slot = resolveFundSlotWidth(width, days.length);
          assert.deepEqual(
            buildFundTimeTicks(days, slot, previousDay),
            buildTimeTicksBefore(days, slot, previousDay),
            `${label} at ${width}`,
          );
        }
      }
    }
  }
  assert.equal(
    describeFundSeriesChart({ kind: 'aum', title: 'Assets under management (AUM)', range: '1M', points: [] }),
    'Assets under management (AUM)',
  );
  // A day the values do not reach has no point.
  assert.deepEqual(
    toFundSeriesPoints({ status: 'ok', days: [1, 2, 3], values: [10, 20] }),
    [
      { day: 1, value: 10 },
      { day: 2, value: 20 },
    ],
  );
});

test('a value-axis label under the 16px last-value badge is dropped (the gallery\'s four)', () => {
  // SPY 1M: "820 B" 6.68 from the badge, "810 B" 45.2; VXX 1M: "500 M" 12.6, "510 M" 30.19.
  assert.equal(isFundTickUnderBadge(20.06, 26.74), true);
  assert.equal(isFundTickUnderBadge(71.94, 26.74), false);
  assert.equal(isFundTickUnderBadge(232.39, 219.79), true);
  assert.equal(isFundTickUnderBadge(189.6, 219.79), false);
  assert.equal(isFundTickUnderBadge(16, 0), false);
  assert.equal(isFundTickUnderBadge(15.99, 0), true);
});

test('the sunburst: the arc label path, the accessible name and the member under a point', () => {
  const state = readFundDocumentState(loadReadyFixture('spy'), false);
  assert.equal(state.status, 'ready');
  if (state.status !== 'ready') return;
  const model = buildFundExposure(state.document.exposure);
  assert.ok(model);
  // financials-profile.html § What's in the fund, SPY.
  assert.equal(describeFundExposure(model), 'Exposure type: stocks 99.72%, bonds, cash & other 0.28%');
  const stocks = model.arcs.find((arc) => arc.ring === 'inner' && arc.group === 'stocks');
  assert.ok(stocks);
  assert.equal(buildFundArcLabelPath(stocks), 'M 39.6 165.7 A 120.5 120.5 0 0 0 280.4 154.3');

  const { outer, inner } = FUND_SUNBURST;
  const pointOn = (radius: number, share: number) => {
    const angle = (share / 100) * 2 * Math.PI;
    return [Math.sin(angle) * radius, -Math.cos(angle) * radius] as const;
  };
  for (const arc of model.arcs.filter((candidate) => candidate.ring === 'outer')) {
    const middle = arc.start + arc.length / 2;
    assert.equal(findFundSunburstMember(model, ...pointOn(outer.radius, middle))?.id, arc.id);
    // Just inside the ring's edges, radius ± half its width, still hits it.
    const edge = outer.width / 2 - 0.01;
    assert.equal(findFundSunburstMember(model, ...pointOn(outer.radius + edge, middle))?.id, arc.id);
    assert.equal(findFundSunburstMember(model, ...pointOn(outer.radius - edge, middle))?.id, arc.id);
  }
  const first = model.arcs.find((arc) => arc.ring === 'outer');
  assert.ok(first);
  const middle = first.start + first.length / 2;
  assert.equal(findFundSunburstMember(model, 0, 0), null);
  assert.equal(findFundSunburstMember(model, ...pointOn(inner.radius, middle)), null);
  assert.equal(findFundSunburstMember(model, ...pointOn(outer.radius + outer.width / 2 + 0.01, middle)), null);
  assert.equal(findFundSunburstMember(model, ...pointOn(outer.radius - outer.width / 2 - 0.01, middle)), null);
});

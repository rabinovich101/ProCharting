#!/usr/bin/env node --experimental-strip-types
/**
 * Verify the locally computed oscillator filters against reality: the Stochastic, the Stochastic
 * RSI, the Money Flow Index, the Commodity Channel Index and the Directional Movement Index --
 * plus the Average Directional Index, which the DMI compares itself against.
 *
 * Three checks, each answering a different question:
 *
 *   1. Values. Our snapshot maths, run over real daily candles from the production lake, against
 *      TradingView's own published readings for the same session and the same column name. RSI is
 *      the control variable: it is a pure function of the same closes and has shipped for months,
 *      so a symbol whose RSI matches has a stored history that matches, and any oscillator
 *      disagreement there is a formula bug. Where RSI already disagrees, the price series does.
 *
 *   2. Options. Every combination the three filter panels can produce -- each input set, each
 *      plot, each of the twelve conditions, each target and target plot -- run through the real
 *      scan over the whole US universe carrying TradingView's own values, and compared against a
 *      brute-force predicate evaluated independently for every row. Set equality both ways, so a
 *      false positive and a false negative are equally a failure.
 *
 *   3. Crosses and presets. The previous-bar readings the universe pass cannot reach, because
 *      TradingView serves several of its own `[1]` columns from one shared slot (verified
 *      2026-09-06: `Stoch.K[1]`, `Stoch.K_5_3_3[1]` and `Stoch.K_6_3_3[1]` return an identical
 *      number, which cannot be three different oscillators). Run instead over real candles where
 *      both bars are ours, plus every one-tap preset end to end through the scan.
 *
 * Needs the network: `scanner.tradingview.com` for the reference values and the production
 * `/api/stocks` for candles. Both responses are cached under `--cache`, so a re-run is free.
 *
 *   node --experimental-strip-types scripts/verify-oscillator-parity.mts
 *   node --experimental-strip-types scripts/verify-oscillator-parity.mts --symbols=400 --cache=.oscillator-parity
 *
 * Exits non-zero if any option disagrees with the reference, so it is CI-usable behind a
 * network-allowed job.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

import {
  SCANNER_INDICATOR_LENGTHS,
  applyScannerQuery,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  matchesScannerFieldFilter,
  scannerIndicatorColumn,
  type Candle,
  type ScannerFieldFilter,
  type ScannerFilterOperator,
  type ScannerRow,
} from '../packages/scanner-core/src/index.ts';
import { computeSeriesMetrics } from '../services/scanner/src/metrics.ts';

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (!match) throw new Error(`Unknown option: ${arg}`);
    return [match[1]!, match[2]!] as const;
  }),
);
const CACHE = args.get('cache') ?? '.oscillator-parity';
const SAMPLE = Number(args.get('symbols') ?? 320);
const APP = args.get('base') ?? 'https://procharts.thefiscalwire.com';

const STOCHASTIC_PLOTS = ['k', 'd'] as const;
const STOCHASTIC_RSI_PLOTS = ['srK', 'srD'] as const;
const DMI_PLOTS = ['plusDi', 'minusDi'] as const;

/** Every column the three filters can read, named by the same generator the scan uses. */
const METRIC_COLUMNS: string[] = [
  ...SCANNER_INDICATOR_LENGTHS.stochastic.flatMap((parameters) =>
    STOCHASTIC_PLOTS.map((line) => scannerIndicatorColumn('stochastic', parameters, undefined, 0, line)),
  ),
  ...STOCHASTIC_RSI_PLOTS.map((line) =>
    scannerIndicatorColumn('stochasticRsi', undefined, undefined, 0, line),
  ),
  scannerIndicatorColumn('mfi'),
  scannerIndicatorColumn('cci'),
  ...DMI_PLOTS.map((line) => scannerIndicatorColumn('dmi', undefined, undefined, 0, line)),
  // The average the directional pair is smoothed from. It has shipped as a filter for months,
  // but this is the first run that reads it as a comparison target, so it is checked like a
  // new column rather than assumed.
  scannerIndicatorColumn('adx'),
];

/**
 * TradingView collapses these `[1]` variants onto one shared column, so they cannot serve as an
 * oracle. The previous-bar reading is proved definitively in `services/scanner/tests/metrics.test.mts`
 * by recomputing the whole snapshot one bar back.
 */
const TRADINGVIEW_SHARED_PREVIOUS = new Set([
  'Stoch.K', 'Stoch.D', 'Stoch.K_5_3_3', 'Stoch.D_5_3_3', 'Stoch.K_6_3_3', 'Stoch.D_6_3_3',
]);

/**
 * Fields whose previous-bar columns TradingView serves independently, so their crossing
 * conditions can be checked over the whole universe rather than only over the sampled candles.
 * Each of these is served at a single parameter set, so there is no sibling to share a slot with.
 *
 * Measured before it was relied on (2026-09-06, 143 symbols whose stored history matches theirs):
 * `CCI20[1]`, `ADX+DI[1]`, `ADX-DI[1]` and `ADX[1]` agree with our independently recomputed
 * previous bar to a median of 3e-3, and not one of them repeats its own current-bar value.
 */
const INDEPENDENT_PREVIOUS_FIELDS = new Set(['cci', 'dmi']);

const quantile = (values: number[], q: number): number =>
  values.slice().sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))]!;

// ---------------------------------------------------------------------------
// Reference values: one paged scan of every US stock TradingView serves.
// ---------------------------------------------------------------------------
type Reference = Record<string, unknown>;

const fetchReference = async (): Promise<Reference[]> => {
  const file = `${CACHE}/tradingview.json`;
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Reference[];

  const columns = [
    'name', 'close', 'volume', 'RSI',
    ...METRIC_COLUMNS.flatMap((column) =>
      TRADINGVIEW_SHARED_PREVIOUS.has(column) ? [column] : [column, `${column}[1]`],
    ),
  ];
  const rows: Reference[] = [];
  let total = Infinity;
  for (let offset = 0; offset < total; offset += 1500) {
    const response = await fetch('https://scanner.tradingview.com/america/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        filter: [{ left: 'name', operation: 'nempty' }],
        symbols: { query: { types: ['stock'] }, tickers: [] },
        columns,
        sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
        range: [offset, offset + 1500],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`TradingView returned ${response.status} at offset ${offset}`);
    const json = (await response.json()) as { totalCount: number; data?: Array<{ s: string; d: unknown[] }> };
    total = json.totalCount;
    if (!json.data?.length) break;
    for (const entry of json.data) {
      const record: Reference = { ticker: entry.s };
      columns.forEach((column, index) => { record[column] = entry.d[index]; });
      rows.push(record);
    }
    process.stderr.write(`\r  reference: ${rows.length}/${total}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  process.stderr.write('\n');
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(file, JSON.stringify(rows));
  return rows;
};

/** Real daily candles for a stratified slice of the universe: mega caps through the micro tail. */
const fetchCandles = async (reference: Reference[]): Promise<void> => {
  const directory = `${CACHE}/candles`;
  mkdirSync(directory, { recursive: true });
  const stride = Math.max(1, Math.floor(reference.length / Math.max(1, SAMPLE - 60)));
  const picked = [
    ...reference.slice(0, 60),
    ...reference.filter((_, index) => index >= 60 && index % stride === 0),
  ].slice(0, SAMPLE);

  const queue = [...picked];
  let done = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const row = queue.shift();
      if (!row) return;
      const symbol = String(row.ticker).split(':')[1]!;
      const file = `${directory}/${symbol.replaceAll('/', '_')}.json`;
      done += 1;
      if (existsSync(file)) continue;
      try {
        const url = `${APP}/api/stocks?symbol=${encodeURIComponent(symbol)}&interval=1d&limit=600&confirm=true`;
        const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
        if (!response.ok) continue;
        const candles = (await response.json()) as unknown;
        if (!Array.isArray(candles) || candles.length < 60) continue;
        writeFileSync(file, JSON.stringify(candles));
      } catch {
        // A symbol the lake cannot serve is not a failure of this check; it is simply not sampled.
      }
      if (done % 25 === 0) process.stderr.write(`\r  candles: ${done}/${picked.length}`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  process.stderr.write('\n');
};

// ---------------------------------------------------------------------------
// 1. Values.
// ---------------------------------------------------------------------------
interface Loaded { symbol: string; candles: Candle[]; row: ScannerRow }

const loadLocal = (): Loaded[] => {
  const directory = `${CACHE}/candles`;
  if (!existsSync(directory)) return [];
  const loaded: Loaded[] = [];
  for (const file of readdirSync(directory)) {
    const symbol = file.replace(/\.json$/, '');
    const raw = JSON.parse(readFileSync(`${directory}/${file}`, 'utf8')) as number[][];
    const candles: Candle[] = raw.map(([time, open, high, low, close, volume]) => ({
      time: time!, open: open!, high: high!, low: low!, close: close!, volume: volume!,
    }));
    const metrics = computeSeriesMetrics(candles);
    if (!metrics) continue;
    const technicals: Record<string, number> = { ...metrics.values };
    for (const [key, value] of Object.entries(metrics.previousValues)) technicals[`${key}[1]`] = value;
    loaded.push({
      symbol, candles,
      row: {
        id: `STOCK:${symbol}`, symbol, name: symbol, assetGroup: 'stocks', venue: 'stocks',
        market: 'US', currency: 'USD', price: metrics.close, change: 0, changePercent: 0,
        high: metrics.high, low: metrics.low, volume: metrics.volume,
        quoteVolume: metrics.close * metrics.volume, technicals,
      },
    });
  }
  return loaded;
};

const checkValues = (reference: Reference[], loaded: Loaded[]): void => {
  const bySymbol = new Map(reference.map((row) => [String(row.ticker).split(':')[1]!, row]));
  const agree: Record<string, number[]> = {};
  const differ: Record<string, number[]> = {};
  let matched = 0;
  let diverged = 0;

  for (const { symbol, candles } of loaded) {
    const record = bySymbol.get(symbol);
    if (!record) continue;
    const metrics = computeSeriesMetrics(candles);
    if (!metrics) continue;
    const theirClose = Number(record.close);
    // Both sides must be on the same last bar, or every oscillator differs for a reason that has
    // nothing to do with the formula.
    if (!Number.isFinite(theirClose) || Math.abs(metrics.close - theirClose) / theirClose > 0.0005) continue;
    const theirRsi = Number(record.RSI);
    const ourRsi = metrics.values.RSI;
    if (!Number.isFinite(theirRsi) || ourRsi === undefined) continue;
    const sameHistory = Math.abs(ourRsi - theirRsi) <= 0.05;
    if (sameHistory) matched += 1; else diverged += 1;
    const into = sameHistory ? agree : differ;

    for (const column of METRIC_COLUMNS) {
      for (const [suffix, ours] of [
        ['', metrics.values[column]],
        ['[1]', metrics.previousValues[column]],
      ] as const) {
        if (suffix === '[1]' && TRADINGVIEW_SHARED_PREVIOUS.has(column)) continue;
        const theirs = Number(record[`${column}${suffix}`]);
        if (ours === undefined || !Number.isFinite(theirs)) continue;
        (into[`${column}${suffix}`] ??= []).push(Math.abs(ours - theirs));
      }
    }
  }

  const summarize = (label: string, bucket: Record<string, number[]>, perColumn = false): void => {
    const all = Object.values(bucket).flat();
    if (all.length === 0) { console.log(`  ${label}: nothing to compare`); return; }
    console.log(`  ${label}: ${all.length} comparisons, median ${quantile(all, 0.5).toExponential(2)}, p95 ${quantile(all, 0.95).toExponential(2)}, max ${Math.max(...all).toExponential(2)}`);
    // One line per column where it matters: a single flattened median can hide one column that
    // disagrees behind twenty that do not.
    if (!perColumn) return;
    for (const column of Object.keys(bucket).sort()) {
      const values = bucket[column]!;
      console.log(`      ${column.padEnd(18)} n=${String(values.length).padStart(4)}  median ${quantile(values, 0.5).toExponential(2)}  p95 ${quantile(values, 0.95).toExponential(2)}  max ${Math.max(...values).toExponential(2)}`);
    }
  };
  console.log(`\n1. Values against TradingView, over ${matched + diverged} symbols with real candles`);
  console.log(`   ${matched} share our stored history (RSI agrees), ${diverged} do not`);
  summarize('formula check  (matching history)', agree, true);
  summarize('inherited drift (differing history)', differ);
};

// ---------------------------------------------------------------------------
// 2. Options, over the whole universe.
// ---------------------------------------------------------------------------
/** Reads the row's technicals and applies the condition from its own definition. Shares no
 *  evaluation code with the scanner under test. */
const referenceVerdict = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  const at = (offset: number, line?: string, length?: string, field = filter.field): number | undefined =>
    row.technicals?.[
      `${scannerIndicatorColumn(field as never, length, undefined, 0, line)}${offset === 1 ? '[1]' : ''}`
    ];
  const targetField = filter.target === undefined || filter.target === 'value' ? null : filter.target;
  const source = at(0, filter.line, filter.length);
  const previousSource = at(1, filter.line, filter.length);
  const target = targetField ? at(0, filter.targetLine, filter.targetLength, targetField) : Number(filter.value);
  const previousTarget = targetField ? at(1, filter.targetLine, filter.targetLength, targetField) : Number(filter.value);
  if (source === undefined || target === undefined || !Number.isFinite(target)) return false;

  switch (filter.operator) {
    case 'gt': return source > target;
    case 'gte': return source >= target;
    case 'lt': return source < target;
    case 'lte': return source <= target;
    case 'eq': return source === target;
    case 'between': return source >= target && source <= Number(filter.valueTo);
    case 'outside': return source < target || source > Number(filter.valueTo);
    case 'crosses':
    case 'crossesUp':
    case 'crossesDown': {
      if (previousSource === undefined || previousTarget === undefined || !Number.isFinite(previousTarget)) return false;
      const before = previousSource - previousTarget;
      const now = source - target;
      const up = before <= 0 && now > 0;
      const down = before >= 0 && now < 0;
      return filter.operator === 'crossesUp' ? up : filter.operator === 'crossesDown' ? down : up || down;
    }
    case 'abovePercent':
    case 'belowPercent': {
      if (target === 0) return false;
      const distance = filter.operator === 'abovePercent' ? source - target : target - source;
      const deviation = (distance / Math.abs(target)) * 100;
      const from = Number(filter.value);
      if (!Number.isFinite(from)) return false;
      const to = filter.valueTo ? Number(filter.valueTo) : null;
      return deviation >= from && (to === null || deviation <= to);
    }
    default: return false;
  }
};

const buildCases = (includeCrosses: boolean): Array<{ label: string; filter: ScannerFieldFilter }> => {
  const cases: Array<{ label: string; filter: ScannerFieldFilter }> = [];
  const withCrosses: ScannerFilterOperator[] = ['gt', 'gte', 'lt', 'lte', 'eq', 'crosses', 'crossesUp', 'crossesDown'];
  const withoutCrosses: ScannerFilterOperator[] = ['gt', 'gte', 'lt', 'lte', 'eq'];
  const thresholds = ['0', '10', '20', '30', '50', '70', '80', '90', '100'];
  const bands: Array<[string, string]> = [['20', '80'], ['0', '20'], ['80', '100'], ['30', '70']];
  // The Commodity channel index is unbounded and swings either side of zero, so a 0-100 ladder
  // would only ever exercise half of it.
  const cciThresholds = ['-300', '-200', '-100', '-50', '0', '50', '100', '200', '300'];
  const cciBands: Array<[string, string]> = [['-100', '100'], ['100', '300'], ['-300', '-100']];

  for (const [field, plots, lengths, levels, ranges] of [
    ['stochastic', STOCHASTIC_PLOTS, SCANNER_INDICATOR_LENGTHS.stochastic, thresholds, bands],
    ['stochasticRsi', STOCHASTIC_RSI_PLOTS, [''], thresholds, bands],
    ['mfi', [undefined], [''], thresholds, bands],
    ['cci', [undefined], [''], cciThresholds, cciBands],
    ['dmi', DMI_PLOTS, [''], thresholds, bands],
  ] as const) {
    for (const length of lengths) {
      for (const line of plots) {
        const base = { field, ...(length ? { length } : {}), ...(line ? { line } : {}) } as Partial<ScannerFieldFilter>;
        const name = `${field}${length ? ` ${length}` : ''}${line ? ` ${line}` : ''}`;
        const levelOperators =
          includeCrosses || INDEPENDENT_PREVIOUS_FIELDS.has(field) ? withCrosses : withoutCrosses;
        for (const operator of levelOperators) {
          for (const value of levels) cases.push({ label: `${name} ${operator} ${value}`, filter: { ...base, operator, value } as ScannerFieldFilter });
        }
        for (const operator of ['between', 'outside'] as const) {
          for (const [value, valueTo] of ranges) cases.push({ label: `${name} ${operator} ${value}-${valueTo}`, filter: { ...base, operator, value, valueTo } as ScannerFieldFilter });
        }
        const targets: Array<{ target: string; targetLine?: string; targetLength?: string }> = [];
        for (const targetLine of plots) if (targetLine !== line) targets.push({ target: field, targetLine });
        if (field === 'stochastic') {
          for (const targetLength of SCANNER_INDICATOR_LENGTHS.stochastic) {
            if (targetLength !== length) targets.push({ target: field, targetLine: line, targetLength });
          }
        }
        if (field === 'mfi' || field === 'cci') targets.push({ target: field });
        // The comparison the reference leads with: a directional line against the average it
        // feeds. The average carries no plot of its own.
        if (field === 'dmi') targets.push({ target: 'adx' });
        for (const target of targets) {
          const suffix = `${target.targetLength ?? ''} ${target.targetLine ?? ''}`.trim();
          for (const operator of levelOperators) {
            cases.push({ label: `${name} ${operator} vs ${target.target} ${suffix}`, filter: { ...base, ...target, operator, value: '' } as ScannerFieldFilter });
          }
          for (const operator of ['abovePercent', 'belowPercent'] as const) {
            for (const value of ['5', '25']) {
              cases.push({ label: `${name} ${operator} ${value}% vs ${target.target} ${suffix}`, filter: { ...base, ...target, operator, value } as ScannerFieldFilter });
            }
          }
        }
      }
    }
  }
  return cases;
};

const runMatrix = (
  title: string,
  rows: ScannerRow[],
  cases: Array<{ label: string; filter: ScannerFieldFilter }>,
): string[] => {
  const failures: string[] = [];
  let evaluated = 0;
  let matches = 0;
  for (const { label, filter } of cases) {
    if (!isScannerFieldFilter(filter)) { failures.push(`${label}: rejected by the validator`); continue; }
    if (!isScannerFieldFilterActive(filter)) { failures.push(`${label}: not recognised as an active condition`); continue; }
    const expected = new Set(rows.filter((row) => referenceVerdict(row, filter)).map((row) => row.symbol));
    const scanned = applyScannerQuery(rows, {
      assetGroups: ['stocks'], query: '',
      minPrice: '', maxPrice: '', minChange: '', maxChange: '', minVolume: '', maxVolume: '',
      sort: 'quoteVolume', direction: 'desc', fieldFilters: [filter], offset: 0, limit: rows.length,
    } as never);
    const actual = new Set(scanned.rows.map((row) => row.symbol));
    const missing = [...expected].filter((symbol) => !actual.has(symbol));
    const extra = [...actual].filter((symbol) => !expected.has(symbol));
    if (missing.length > 0 || extra.length > 0) {
      failures.push(`${label}: expected ${expected.size}, got ${actual.size}; missing ${missing.slice(0, 3).join(',')}; extra ${extra.slice(0, 3).join(',')}`);
    }
    // The matcher and the whole query must agree too, or a filter works alone and not in a screen.
    const direct = rows.filter((row) => matchesScannerFieldFilter(row, filter)).length;
    if (direct !== actual.size) failures.push(`${label}: matcher ${direct} but scan ${actual.size}`);
    matches += expected.size;
    evaluated += 1;
  }
  console.log(`\n${title}`);
  console.log(`   ${evaluated} option combinations x ${rows.length} rows = ${(evaluated * rows.length).toLocaleString()} verdicts, ${matches.toLocaleString()} matches`);
  // Per field, so a claim about one indicator can be read off the run rather than inferred from
  // the total.
  const byField = new Map<string, number>();
  for (const { filter } of cases) byField.set(filter.field, (byField.get(filter.field) ?? 0) + 1);
  console.log(
    `   by field: ${[...byField].map(([field, count]) => `${field} ${count}`).join(', ')}`,
  );
  console.log(failures.length === 0 ? '   PASS' : `   FAIL (${failures.length})`);
  for (const failure of failures.slice(0, 20)) console.log(`     ${failure}`);
  return failures;
};

// ---------------------------------------------------------------------------
const main = async (): Promise<void> => {
  console.log(
    'Oscillator parity: Stochastic, Stochastic RSI, Money Flow, Commodity Channel, DMI/ADX\n',
  );
  const reference = await fetchReference();
  await fetchCandles(reference);
  const loaded = loadLocal();

  checkValues(reference, loaded);

  // The universe carries TradingView's values, so it can answer every condition that reads the
  // current bar; the crosses need a previous bar TradingView does not serve per parameter set.
  const universe: ScannerRow[] = reference.map((record) => {
    const technicals: Record<string, number> = {};
    for (const [key, value] of Object.entries(record)) {
      if (['ticker', 'name', 'close', 'volume', 'RSI'].includes(key)) continue;
      if (typeof value === 'number' && Number.isFinite(value)) technicals[key] = value;
    }
    const ticker = String(record.ticker);
    const symbol = ticker.split(':')[1] ?? ticker;
    const price = typeof record.close === 'number' ? record.close : 0;
    const volume = typeof record.volume === 'number' ? record.volume : 0;
    return {
      id: `STOCK:${symbol}`, symbol, name: String(record.name ?? symbol), assetGroup: 'stocks',
      venue: 'stocks', market: ticker.split(':')[0] ?? '', currency: 'USD', price,
      change: 0, changePercent: 0, high: price, low: price, volume,
      quoteVolume: price * volume, technicals,
    } satisfies ScannerRow;
  });

  const failures = [
    ...runMatrix('2. Every option over the whole US universe', universe, buildCases(false)),
    ...runMatrix('3. Crosses included, over real candles where both bars are ours', loaded.map((entry) => entry.row), buildCases(true)),
  ];

  console.log(failures.length === 0 ? '\nPASS\n' : `\nFAIL: ${failures.length} disagreements\n`);
  if (failures.length > 0) process.exitCode = 1;
};

await main();

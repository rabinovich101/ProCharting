// Fetches the full US-listed symbol universe from NASDAQ Trader's symbol
// directory (nasdaqtraded.txt covers NASDAQ, NYSE, NYSE American, ... in one
// file) and writes a Yahoo-compatible list, one symbol per line.
//
//   node scripts/fetch-us-symbols.mjs [--output=symbols/us-stocks.txt]
//   node scripts/fetch-us-symbols.mjs --input=fixture.txt --output=out.txt
//
// Filtering: test issues are dropped; symbols are normalized for Yahoo
// (`BRK.B` -> `BRK-B`) and anything outside [A-Z0-9-] (warrants/rights/units
// with $ + / separators that Yahoo does not serve) is skipped. ETFs are kept.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SYMBOL_DIRECTORY_URL = 'https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt';

// "Symbol" and "Test Issue" column indexes in nasdaqtraded.txt.
const SYMBOL_COL = 1;
const TEST_ISSUE_COL = 7;
const MIN_COLS = 12;

const normalizeSymbol = (raw) => raw.trim().toUpperCase().replace(/\./g, '-');

const sleep = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

export const downloadNasdaqTraded = async (fetchImpl = fetch, retryBaseMs = 500) => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(SYMBOL_DIRECTORY_URL, {
        headers: { 'user-agent': 'ProChartingMarketData/1.0' },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (attempt === 2) throw error;
      await sleep(retryBaseMs * 2 ** attempt);
      continue;
    }

    const transient = response.status === 429 || response.status >= 500;
    if (transient && attempt < 2) {
      const retryAfterSeconds = Number(response.headers.get('retry-after'));
      const delayMs =
        Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
          ? Math.min(retryAfterSeconds * 1000, 30_000)
          : retryBaseMs * 2 ** attempt;
      await sleep(delayMs);
      continue;
    }
    if (!response.ok) {
      throw new Error(`Symbol directory download failed: HTTP ${response.status}`);
    }
    try {
      return await response.text();
    } catch (error) {
      if (attempt === 2) throw error;
      await sleep(retryBaseMs * 2 ** attempt);
    }
  }

  throw new Error('Symbol directory download failed after three attempts.');
};

export const parseNasdaqTraded = (text) => {
  const symbols = new Set();

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('File Creation Time')) continue;

    const cols = trimmed.split('|');
    if (cols.length < MIN_COLS) continue;
    if (cols[0] === 'Nasdaq Traded') continue; // header
    if (cols[TEST_ISSUE_COL] !== 'N') continue;

    const symbol = normalizeSymbol(cols[SYMBOL_COL] ?? '');
    if (/^[A-Z0-9-]{1,12}$/.test(symbol)) symbols.add(symbol);
  }

  return [...symbols].sort();
};

export const writeFileAtomically = (
  output,
  contents,
  { write = writeFileSync, rename = renameSync, remove = rmSync } = {},
) => {
  const temporaryOutput = `${output}.tmp-${process.pid}`;
  try {
    write(temporaryOutput, contents);
    rename(temporaryOutput, output);
  } finally {
    remove(temporaryOutput, { force: true });
  }
};

const main = async () => {
  const options = new Map();
  for (const arg of process.argv.slice(2)) {
    const match = /^--(input|output)=(.*)$/.exec(arg);
    if (!match) throw new Error(`Unknown or malformed option: ${arg}.`);
    if (options.has(match[1])) throw new Error(`Duplicate option: --${match[1]}.`);
    options.set(match[1], match[2]);
  }

  const defaultOutput = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../symbols/us-stocks.txt',
  );
  const output = options.get('output') ?? defaultOutput;

  const isFixture = options.has('input');
  const text = isFixture
    ? readFileSync(options.get('input'), 'utf8')
    : await downloadNasdaqTraded();

  const symbols = parseNasdaqTraded(text);
  if (symbols.length === 0) throw new Error('Parsed zero symbols; refusing to write.');
  if (!isFixture && (!text.startsWith('Nasdaq Traded|') || !text.includes('File Creation Time:'))) {
    throw new Error('Symbol directory is missing its expected header or footer.');
  }
  if (!isFixture && symbols.length < 5_000) {
    throw new Error(`Parsed only ${symbols.length} symbols; refusing a likely partial download.`);
  }

  mkdirSync(dirname(output), { recursive: true });
  writeFileAtomically(
    output,
    `# US-listed symbols (Yahoo-normalized), ${symbols.length} total\n${symbols.join('\n')}\n`,
  );
  console.log(`[symbols] wrote ${symbols.length} symbols to ${output}`);
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error('[symbols] failed:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// @ts-expect-error plain-JS script without type declarations
import {
  downloadNasdaqTraded,
  parseNasdaqTraded,
  writeFileAtomically,
} from '../scripts/fetch-us-symbols.mjs';

const FIXTURE = `Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue|Financial Status|CQS Symbol|NASDAQ Symbol|NextShares
Y|AAPL|Apple Inc. - Common Stock|Q|G|N|100|N|N|AAPL|AAPL|N
Y|BRK.B|Berkshire Hathaway Inc. Class B|N| |N|100|N| |BRK.B|BRK.B|N
Y|HEI.A|HEICO Corporation Class A|N| |N|100|N| |HEI.A|HEI.A|N
Y|SPY|SPDR S&P 500 ETF Trust|P| |Y|100|N|N|SPY|SPY|N
Y|ZVZZT|NASDAQ OMX Global Index Test Stock|Q| |N|100|Y|N|ZVZZT|ZVZZT|N
Y|AC+A|Some Warrant|Q| |N|100|N|N|AC+A|AC+A|N
Y|LOW$PR|Some Preferred|Q| |N|100|N|N|LOW$PR|LOW$PR|N
File Creation Time: 0101202601:01|||||||
`;

test('parseNasdaqTraded keeps real symbols, normalizes for Yahoo, drops junk', () => {
  const symbols = parseNasdaqTraded(FIXTURE);

  assert.ok(symbols.includes('AAPL'), 'common stock kept');
  assert.ok(symbols.includes('BRK-B'), 'class share dot normalized to dash');
  assert.ok(symbols.includes('HEI-A'), 'second class share normalized');
  assert.ok(symbols.includes('SPY'), 'ETF kept');
  assert.ok(!symbols.includes('ZVZZT'), 'test issue dropped');
  assert.ok(!symbols.some((s) => s.includes('+')), 'warrant separator dropped');
  assert.ok(!symbols.some((s) => s.includes('$')), 'preferred separator dropped');
});

test('parseNasdaqTraded dedupes and sorts', () => {
  const symbols = parseNasdaqTraded(
    `${FIXTURE}Y|aapl|Apple duplicate lower-case|Q|G|N|100|N|N|AAPL|AAPL|N\n`,
  );

  assert.equal(symbols.filter((s) => s === 'AAPL').length, 1);
  const sorted = [...symbols].sort();
  assert.deepEqual(symbols, sorted);
});

test('parseNasdaqTraded returns an empty list for an empty/garbage file', () => {
  assert.deepEqual(parseNasdaqTraded(''), []);
  assert.deepEqual(parseNasdaqTraded('File Creation Time: x\n'), []);
});

test('downloadNasdaqTraded retries a transient response before succeeding', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    if (attempts === 1) return new Response('', { status: 503 });
    return new Response(FIXTURE, { status: 200 });
  };

  assert.equal(await downloadNasdaqTraded(fetchImpl, 0), FIXTURE);
  assert.equal(attempts, 2);
});

test('downloadNasdaqTraded retries when the response body disconnects', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    if (attempts === 1) {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => {
          throw new Error('socket closed while reading');
        },
      };
    }
    return new Response(FIXTURE, { status: 200 });
  };

  assert.equal(await downloadNasdaqTraded(fetchImpl, 0), FIXTURE);
  assert.equal(attempts, 2);
});

test('writeFileAtomically removes its temporary file after write or rename failure', () => {
  const directory = mkdtempSync(join(tmpdir(), 'procharting-symbol-write-'));
  try {
    for (const failingOperation of ['write', 'rename'] as const) {
      const output = join(directory, `${failingOperation}.txt`);
      const temporaryOutput = `${output}.tmp-${process.pid}`;
      const error = new Error(`${failingOperation} failed`);

      assert.throws(
        () =>
          writeFileAtomically(output, 'symbols\n', {
            write: (path: string, contents: string) => {
              writeFileSync(path, failingOperation === 'write' ? 'partial' : contents);
              if (failingOperation === 'write') throw error;
            },
            rename: () => {
              throw error;
            },
          }),
        (thrown) => thrown === error,
      );
      assert.equal(existsSync(temporaryOutput), false);
      assert.equal(existsSync(output), false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

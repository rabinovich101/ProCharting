#!/usr/bin/env -S node --experimental-strip-types
/** Reproducible bounded stress comparison; no network, browser, or account state is accessed. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  calculateAutomaticTrendLines,
  normalizeAutomaticTrendLineOptions,
  type Candle,
} from '../../packages/scanner-core/src/indicators.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const baselineRevision = '80c3230a3e21e123ae25842ef26117a942acfb52';
const output = join(root, 'docs/benchmarks/auto-trend-generalization-2026-09-12/performance.json');
const rounds = 5;
const rounded = (value: number) => Number(value.toFixed(3));
const candles: Candle[] = Array.from({ length: 1500 }, (_, index) => {
  const close = 100 + 0.005 * index + 5 * Math.sin(index * 0.45) + 2 * Math.sin(index * 0.016);
  return {
    time: Date.UTC(2020, 0, 1) + index * 86_400_000,
    open: close - 0.2,
    high: close + 3,
    low: close - 3,
    close,
    volume: 1000,
  };
});

const temporary = await mkdtemp(join(tmpdir(), 'auto-trend-performance-'));
try {
  const baselinePath = join(temporary, 'indicators.mts');
  await writeFile(
    baselinePath,
    execFileSync(
      'rtk',
      ['proxy', 'git', 'show', `${baselineRevision}:packages/scanner-core/src/indicators.ts`],
      { cwd: root, encoding: 'utf8', maxBuffer: 4_000_000 },
    ),
  );
  const baseline = (await import(
    pathToFileURL(baselinePath).href
  )) as typeof import('../../packages/scanner-core/src/indicators.ts');
  const cases = [];
  for (const atrTolerance of [0.1, 0.35, 1, 3])
    for (const pivotBars of [2, 5, 20]) {
      const options = normalizeAutomaticTrendLineOptions({
        pivotBars,
        lookbackBars: 1500,
        minTouches: 2,
        maxLinesPerSide: 8,
        atrTolerance,
        minLengthBars: 0,
        maxLengthBars: 0,
      });
      assert.equal(
        options.atrTolerance,
        atrTolerance,
        'every tested ATR tolerance is inside supported limits',
      );
      baseline.calculateAutomaticTrendLines(candles, options);
      calculateAutomaticTrendLines(candles, options);
      const durations = { baseline: [] as number[], revised: [] as number[] };
      const lineCounts = { baseline: 0, revised: 0 };
      for (let round = 0; round < rounds; round += 1) {
        const calculations = [
          ['baseline', baseline.calculateAutomaticTrendLines],
          ['revised', calculateAutomaticTrendLines],
        ] as const;
        // Alternate execution order to reduce systematic first/second measurement bias.
        for (const [name, calculate] of round % 2 ? [...calculations].reverse() : calculations) {
          const start = performance.now();
          const lines = calculate(candles, options);
          durations[name].push(performance.now() - start);
          lineCounts[name] = lines.length;
          assert(lines.length <= 16);
          assert(
            lines.every((line) =>
              line.values.filter((value) => value !== null).every(Number.isFinite),
            ),
          );
        }
      }
      const summary = (values: number[]) => ({
        meanMs: rounded(values.reduce((sum, value) => sum + value, 0) / values.length),
        medianMs: rounded(
          [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)],
        ),
        maximumMs: rounded(Math.max(...values)),
      });
      cases.push({
        pivotBars,
        atrTolerance,
        baseline: { ...summary(durations.baseline), lines: lineCounts.baseline },
        revised: { ...summary(durations.revised), lines: lineCounts.revised },
      });
    }
  const result = {
    generatedAt: new Date().toISOString(),
    baselineRevision,
    revisedSourceSha256: createHash('sha256')
      .update(await readFile(join(root, 'packages/scanner-core/src/indicators.ts')))
      .digest('hex'),
    runtime: process.version,
    architecture: process.arch,
    method:
      'Deterministic 1500-bar oscillating history, lookback 1500, minTouches 2, maxLinesPerSide 8, automatic lengths. One warmup per version per case, then five timed rounds with alternating order. Times are local diagnostics, not a cross-machine performance guarantee.',
    rounds,
    caseCount: cases.length,
    cases,
  };
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(result, null, 2) + '\n');
  console.log(
    `Automatic trend line performance: ${cases.length} cases; ${rounds} timed rounds after warmup; baseline ${baselineRevision.slice(0, 7)}`,
  );
  for (const row of cases)
    console.log(
      `pivot=${row.pivotBars} ATR=${row.atrTolerance}: mean ${row.baseline.meanMs} -> ${row.revised.meanMs} ms; max ${row.baseline.maximumMs} -> ${row.revised.maximumMs} ms; lines ${row.baseline.lines} -> ${row.revised.lines}`,
    );
} finally {
  await rm(temporary, { recursive: true, force: true });
}

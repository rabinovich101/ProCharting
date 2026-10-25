import { defineConfig } from '@playwright/test';

const port = Number(process.env.EXPO_E2E_PORT ?? 8087);

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  globalSetup: './tests/global-setup.ts',
  fullyParallel: true,
  // Playwright's default is half the logical cores. On a large machine that is seven
  // browsers racing one Metro dev server for the same cold 3.4 MB bundle, and the first
  // test in every worker then failed -- seven at a time, about half of all runs. Only
  // the top end is capped; below it the default sizing still applies, so a four-core CI
  // runner keeps its two workers. Measured green across repeated cold runs at this cap.
  // The core count comes from `navigator`, not `node:os`: this project has no
  // @types/node, and `pnpm typecheck` covers this file.
  workers: Math.min(4, Math.max(1, Math.floor(navigator.hardwareConcurrency / 2))),
  // CI keeps its default `dot` output and adds a JSON report inside test-results/, which the
  // workflow uploads when the specs fail: per-test durations and workers survive the runner.
  // Local runs keep Playwright's default reporter.
  reporter: process.env.CI
    ? [['dot'], ['json', { outputFile: 'test-results/report.json' }]]
    : undefined,
  use: {
    baseURL: `http://localhost:${port}`,
    viewport: { width: 402, height: 874 },
    isMobile: true,
    hasTouch: true,
    trace: 'retain-on-failure',
  },
  webServer: {
    // The local bin rather than `pnpm exec`: CI runs this suite inside the
    // Playwright image, which ships Node but no pnpm. Same binary either way.
    command: `node_modules/.bin/expo start --web --port ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});

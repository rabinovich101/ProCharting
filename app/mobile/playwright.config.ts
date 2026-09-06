import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  use: {
    baseURL: 'http://localhost:8087',
    viewport: { width: 402, height: 874 },
    isMobile: true,
    hasTouch: true,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'pnpm exec expo start --web --port 8087',
    url: 'http://localhost:8087',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});

import { defineConfig } from '@playwright/test';

const port = Number(process.env.EXPO_E2E_PORT ?? 8087);

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  use: {
    baseURL: `http://localhost:${port}`,
    viewport: { width: 402, height: 874 },
    isMobile: true,
    hasTouch: true,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `pnpm exec expo start --web --port ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});

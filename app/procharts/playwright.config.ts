import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';

import { E2E_BASE_URL, E2E_SUPABASE_PUBLISHABLE_KEY, E2E_SUPABASE_URL } from './tests/e2e/support/session';

// The origin lives in the session helper because it doubles as the Supabase URL,
// and the helper derives the GoTrue storage key from it.
const baseURL = E2E_BASE_URL;
const PORT = Number(new URL(baseURL).port);
const adminCredentialsFile = path.join(process.cwd(), 'test-results', 'admin-credentials.json');

process.env.PROCHARTS_ADMIN_CREDENTIALS_FILE = adminCredentialsFile;

// `next dev` compiles each route on first request and keeps the compiler resident. On the
// former CI runner (VM 104, 3.76 GiB, no swap) `next-server` held 1.2-1.4 GiB for the whole spec and
// the container 2.3 GiB, which left the guest 8 MiB (CI run 36383295194).
// `E2E_NEXT_SERVER=production` builds once and serves the build with `next start`, so the
// compile ends before Chromium starts and the tests run against a small server; the
// measurements are in infra/github-runner/README.md. CI sets it; local runs keep `next dev`.
// `next start` warns that it "does not work with output: standalone" and serves the build
// anyway. Linting is off because the app does not install ESLint.
const useProductionServer = process.env.E2E_NEXT_SERVER === 'production';
const serverAddress = `--hostname 127.0.0.1 --port ${PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  // This suite needs the isolated token store configured in playwright.health-tokens.config.ts.
  testIgnore: ['**/admin-health-tokens.spec.ts'],
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  workers: 1,
  webServer: {
    command: useProductionServer
      ? `sh -c "./node_modules/.bin/next build --no-lint && exec ./node_modules/.bin/next start ${serverAddress}"`
      : `./node_modules/.bin/next dev ${serverAddress}`,
    url: baseURL,
    reuseExistingServer: false,
    // The build took about 2 minutes on the former CI runner (VM 104).
    timeout: useProductionServer ? 360_000 : 120_000,
    env: {
      // Read by next.config.ts, and only by `next build`.
      NEXT_WEBPACK_BUILD_WORKER: '1',
      // Its own build directory, so an e2e run and a dev server on another port stop
      // overwriting each other's manifests in `.next`. Set here rather than only in
      // `pretest:e2e` so a bare `playwright test` gets it too.
      NEXT_DIST_DIR: '.next-e2e',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
      // Give the browser a real GoTrue client so specs can hand it a session and
      // clear the account walls (`AuthGate`, the guest timeframe/indicator locks).
      // The URL is the app's own origin, so every Supabase call is same-origin and
      // `signInAsTestUser()` can intercept it — nothing reaches a real project.
      // The server-side keys below stay empty, so `/api/*` and `/admin` keep
      // reporting Supabase as unconfigured exactly as they did before.
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: E2E_SUPABASE_PUBLISHABLE_KEY,
      NEXT_PUBLIC_SUPABASE_URL: E2E_SUPABASE_URL,
      NEXT_TELEMETRY_DISABLED: '1',
      PROCHARTS_ADMIN_CREDENTIALS_FILE: adminCredentialsFile,
      PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY:
        process.env.PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY === '1' ? '1' : '0',
      PROCHARTS_ADMIN_PASSWORD: 'test-password',
      PROCHARTS_ADMIN_USERNAME: 'test-admin',
      PROCHARTS_PUBLIC_ORIGIN: E2E_BASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: '',
      SUPABASE_URL: '',
    },
  },
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});

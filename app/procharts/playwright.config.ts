import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';

import { E2E_BASE_URL, E2E_SUPABASE_PUBLISHABLE_KEY, E2E_SUPABASE_URL } from './tests/e2e/support/session';

// The origin lives in the session helper because it doubles as the Supabase URL,
// and the helper derives the GoTrue storage key from it.
const baseURL = E2E_BASE_URL;
const PORT = Number(new URL(baseURL).port);
const adminCredentialsFile = path.join(process.cwd(), 'test-results', 'admin-credentials.json');

process.env.PROCHARTS_ADMIN_CREDENTIALS_FILE = adminCredentialsFile;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  workers: 1,
  webServer: {
    command: `./node_modules/.bin/next dev --hostname 127.0.0.1 --port ${PORT}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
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

import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';

const PORT = 3100;
const baseURL = `http://127.0.0.1:${PORT}`;
const adminCredentialsFile = path.join(process.cwd(), 'test-results', 'admin-credentials.json');
const useFakeAuth = process.env.PLAYWRIGHT_FAKE_AUTH === '1';
const fakeSupabaseUrl = 'https://playwright.supabase.invalid';
const fakeSupabasePublicKey = 'playwright-public-key';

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
      NEXT_PUBLIC_SUPABASE_ANON_KEY: useFakeAuth ? fakeSupabasePublicKey : '',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: useFakeAuth ? fakeSupabasePublicKey : '',
      NEXT_PUBLIC_SUPABASE_URL: useFakeAuth ? fakeSupabaseUrl : '',
      NEXT_TELEMETRY_DISABLED: '1',
      PROCHARTS_ADMIN_CREDENTIALS_FILE: adminCredentialsFile,
      PROCHARTS_ADMIN_PASSWORD: 'test-password',
      PROCHARTS_ADMIN_USERNAME: 'test-admin',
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

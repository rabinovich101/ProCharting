import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config';
import {
  HEALTH_TOKEN_FIXTURE_KEY,
  HEALTH_TOKEN_FIXTURE_URL,
} from './tests/e2e/support/health-token-store';

const webServer = baseConfig.webServer;
if (!webServer || Array.isArray(webServer)) {
  throw new Error('Health token verification requires the single local app server.');
}

export default defineConfig({
  ...baseConfig,
  testMatch: 'admin-health-tokens.spec.ts',
  testIgnore: [],
  webServer: {
    ...webServer,
    env: {
      ...webServer.env,
      // Only server-side table requests use this disposable PostgREST fixture.
      // Browser actions, admin sessions, API authorization and MCP stay real.
      SUPABASE_URL: HEALTH_TOKEN_FIXTURE_URL,
      SUPABASE_SERVICE_ROLE_KEY: HEALTH_TOKEN_FIXTURE_KEY,
      OBSERVABILITY_URL: '',
    },
  },
});

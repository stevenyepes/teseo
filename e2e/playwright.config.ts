import path from 'node:path';

import { defineConfig, devices } from '@playwright/test';

import { repoRoot, resolveTarget } from './lib/target';

const target = resolveTarget();
const WEB_PORT = Number(process.env.TESEO_E2E_WEB_PORT ?? 8091);

export default defineConfig({
  testDir: './tests',
  // The tests share one backend and one test user; run them one at a time.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 20_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
  },
  webServer: {
    // A static export, like the deployed web app, built against the target backend.
    command: `npx expo export --platform web --clear && npx expo serve --port ${WEB_PORT}`,
    cwd: path.join(repoRoot, 'apps', 'app'),
    url: `http://localhost:${WEB_PORT}`,
    timeout: 300_000,
    reuseExistingServer: false,
    env: {
      EXPO_PUBLIC_SUPABASE_URL: target.supabaseUrl,
      EXPO_PUBLIC_SUPABASE_ANON_KEY: target.anonKey,
      EXPO_PUBLIC_POWERSYNC_URL: target.powersyncUrl,
    },
  },
});

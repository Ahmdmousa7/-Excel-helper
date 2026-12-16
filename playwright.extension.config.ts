import { defineConfig } from '@playwright/test';

/**
 * The Chrome extension (dist-extension/, `npm run build:extension` first),
 * loaded into Chromium. Zoho and the Rewaa platform are fakes served by
 * Playwright routes — synthetic data only, no network. `npm run e2e:extension`.
 */
export default defineConfig({
  testDir: './e2e/extension',
  outputDir: './test-results/extension',
  timeout: 180_000,
  workers: 1,
  retries: 0,
  reporter: [['list']],
});

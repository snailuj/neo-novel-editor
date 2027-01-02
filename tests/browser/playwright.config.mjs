// The desktop's specs, against the page server/main.ts serves, in Chromium at a desktop's size.
//   npm run test:browser
//   NEO_SPECS=tests/e2e npx playwright test -c tests/browser/playwright.config.mjs <file>   (specs not moved yet)
import { defineConfig } from '@playwright/test';
import path from 'node:path';

// read by tests/support/launch.mjs, in this process and in each worker, which loads this file too
process.env.NEO_TESTS = 'browser';

export default defineConfig({
  testDir: process.env.NEO_SPECS ? path.resolve(import.meta.dirname, '../..', process.env.NEO_SPECS) : '.',
  globalSetup: './global-setup.mjs',
  outputDir: '../../test-results/browser',
  timeout: 45_000,
  workers: Number(process.env.NEO_WORKERS) || 4,
  fullyParallel: false,
  reporter: [['list']],
});

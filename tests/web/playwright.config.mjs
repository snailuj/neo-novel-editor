// The phone browser's pages, in Chromium. The root config covers the desktop app only.
//   npm run test:web -- --trace off
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  outputDir: '../../test-results/web', // where git already ignores it
  timeout: 45_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
});

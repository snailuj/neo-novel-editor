// The browser the PDF tests print with: this computer's own, or else the one Playwright brought.
import { findBrowser, type FoundBrowser } from '../../server/print/find.ts';

export async function testBrowser(): Promise<FoundBrowser | null> {
  const { chromium } = await import('@playwright/test');
  // Chromium refuses to start as root unless its sandbox is prepared for it, which a cloud container's does when asked
  if (process.getuid?.() === 0) process.env.CHROMIUM_CONFINE ??= 'full';
  const found = await findBrowser({ setting: process.env.NEO_TEST_BROWSER }) ?? await findBrowser({ setting: chromium.executablePath() });
  // GitHub's computers have Chrome, and Edge on Windows
  if (!found && process.env.CI) throw new Error('no browser to print with');
  return found;
}

// The cases of tests/browser/notes-screen.spec.mjs that only the desktop app has.
import { test, expect } from '@playwright/test';
import { launchVault, showing } from '../support/notes-vault.mjs';

// Rule: with no plugin to fill the screen, NEO is as it was: the shelf, no switch, and the first
// run's questions at once, whatever this device used last.
test('when there is no plugin NEO opens on the shelf with no switch', async () => {
  const vault = await launchVault({ library: null });
  try {
    const { app, page } = vault;
    await expect.poll(() => showing(page)).toBe('notes');
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeAllListeners('plugins:list');
      ipcMain.on('plugins:list', (e) => { e.returnValue = []; });
    });
    await page.evaluate(() => { localStorage.setItem('neo.place', 'notes'); });
    await page.reload();
    await expect.poll(() => showing(page)).toBe('books');
    await expect(page.locator('#places')).toBeHidden();
    await expect(page.locator('#firstrun')).toBeVisible();
    expect(await page.evaluate(() => typeof window.hoard)).toBe('undefined');
    // F6 is the shelf's
    await page.evaluate(() => { document.getElementById('firstrun').hidden = true; });
    await page.keyboard.press('F6');
    expect(await page.evaluate(() => document.getElementById('bookshelf-view').contains(document.activeElement))).toBe(true);
  } finally {
    await vault.fixture.close();
  }
});

// Rule: the pointer reaches every pixel of every scrollbar the Notes screen shows. Nothing is laid
// over one, the edge that drags the list wider among them, so a thumb taken hold of scrolls.
// (The phone's page in a desktop browser: tests/web/scrollbars.)
import { expect, test } from '@playwright/test';
import { VAULT, launchVault, note, unfold } from '../support/notes-vault.mjs';
import { NOTES_SCREENS, mouseOnEdge, rightly, scrollbarFaults, showNotesScreen } from '../support/scrollbars.mjs';

// more notes than fit, each with the word searched for and a suggestion for Ripple to list
const NOTES = {
  ...VAULT,
  ...Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`lore/Buoys/Buoy ${i + 1}.html`,
    note(`Buoy ${i + 1}`, `<p>Buoy ${i + 1} marks the shoal, {author="Crispus" date="2026-12-01"++it is said++}.</p>`)])),
};

let vault;
test.beforeAll(async () => {
  vault = await launchVault({ notes: NOTES });
  await size(1440, 900);
  await unfold(vault.page, 'Lore', 'Buoys');
});
test.afterAll(async () => { await vault?.fixture.close(); });

async function size(width, height) {
  await vault.app.evaluate(({ BrowserWindow }, [w, h]) => { BrowserWindow.getAllWindows()[0].setContentSize(w, h); }, [width, height]);
  await expect.poll(() => vault.page.evaluate(() => innerWidth)).toBe(width);
}
const reading = (dir) => vault.page.evaluate((dir) => { document.documentElement.dir = dir; }, dir);

for (const dir of ['ltr', 'rtl']) {
  for (const screen of NOTES_SCREENS) {
    test(`${screen.name}, ${dir}: nothing lies over a scrollbar, and the thumb scrolls while the edge resizes`, async () => {
      const { page } = vault;
      await size(1440, 900);
      await reading(dir);
      try {
        await showNotesScreen(page, screen);
        expect(await scrollbarFaults(page, [screen.scroller])).toEqual([]);
        const done = await mouseOnEdge(page, screen.scroller, { rtl: dir === 'rtl' });
        expect(done).toEqual(rightly(done));
        // a narrower window, which still has both sides
        await size(700, 800);
        expect(await scrollbarFaults(page, [screen.scroller])).toEqual([]);
      } finally {
        await reading('ltr');
      }
    });
  }
}

test('a strip of something laid over a scrollbar is reported, with what it is', async () => {
  const { page } = vault;
  await size(1440, 900);
  await showNotesScreen(page, NOTES_SCREENS[0]);
  await page.evaluate(() => {
    const over = document.body.appendChild(document.createElement('div'));
    over.id = 'laid-over';
    const { right } = document.querySelector('#notes-list .hoard-tree-body').getBoundingClientRect();
    over.style.cssText = `position: fixed; z-index: 99; top: 400px; left: ${right - 2}px; width: 30px; height: 20px`;
  });
  try {
    expect(await scrollbarFaults(page)).toEqual(['div.hoard-tree-body: the right scrollbar is covered by #laid-over']);
  } finally {
    await page.evaluate(() => document.getElementById('laid-over').remove());
  }
});

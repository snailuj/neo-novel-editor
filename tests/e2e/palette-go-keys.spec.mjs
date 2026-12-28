import { test, expect } from '@playwright/test';
import { GO, GO_CHOSEN, GO_FIELD, goClosed, goRows, launchGo, openGo } from '../support/go-to.mjs';
import { contrast } from '../support/looks.mjs';
import { note, PAGE } from '../support/notes-vault.mjs';
import { CHOSEN, FIELD, openPalette } from '../support/palette.mjs';

// Rules for "Go to a note or book" (src/palette/go-to.ts) as a command and as a dialog:
// - it is a row of the command palette, and its key is the writer's to change there: the new one does
//   all that Ctrl+O did, and Ctrl+O does nothing more, or what it was given to;
// - all of it can be read, reached and hit: 4.5 to 1 by day and by night, 44 px, whole in the window at
//   any size, a long name in full, and a name and a role for each part.

/** Keeps the keys the page keeps from the browser. */
const heard = (page) => page.evaluate(() => {
  window.kept = [];
  const real = Event.prototype.preventDefault;
  Event.prototype.preventDefault = function () { if (this.type === 'keydown') window.kept.push(this.key); real.call(this); };
});
async function giveKey(page, words, ...keys) {
  await openPalette(page);
  await page.locator(FIELD).fill(words);
  await expect(page.locator(`${CHOSEN} .palette-words`)).toHaveText(words);
  await page.keyboard.press('Control+Enter');
  for (const key of keys) await page.keyboard.press(key);
  await expect(page.locator('#command-palette .palette-told')).toBeVisible();
  await page.keyboard.press('Escape');
}

test('its row in the palette shows its key, and a key the writer gives it does all that Ctrl+O did', async () => {
  const { page, fixture } = await launchGo('notes');
  try {
    await openPalette(page);
    await page.locator(FIELD).fill('go to a note');
    await expect(page.locator(CHOSEN)).toContainText('Go to a note or book Ctrl+O');
    await page.keyboard.press('Escape');
    await giveKey(page, 'Go to a note or book', 'Control+Alt+g');
    await page.keyboard.press('Control+Alt+g');
    await expect(page.locator(GO_FIELD)).toBeFocused();
    await expect(page.locator(`${GO} .palette-top kbd`)).toHaveText('Ctrl+Alt+G');
    await expect(page.locator(`${GO} .palette-row`)).not.toHaveCount(0);
    await page.keyboard.press('Control+o');
    await expect(page.locator(GO), 'the old one is nothing here').toHaveCount(1);
    await page.keyboard.press('Control+Alt+g');
    await goClosed(page);
    // from the palette, in place of it
    await openPalette(page);
    await page.keyboard.press('Control+Alt+g');
    await expect(page.locator(GO_FIELD)).toBeFocused();
    await expect(page.locator('#command-palette')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await heard(page);
    await page.keyboard.press('Control+o');
    await expect(page.locator(GO)).toHaveCount(0);
    expect(await page.evaluate(() => window.kept), 'and the browser hears nothing of it').toEqual(['o']);
    // held down it opens and stays
    for (const key of ['Control', 'Alt', 'g', 'g', 'g', 'g']) await page.keyboard.down(key);
    for (const key of ['g', 'Alt', 'Control']) await page.keyboard.up(key);
    await expect(page.locator(GO)).toHaveCount(1);
    await page.keyboard.press('Escape');
  } finally {
    await fixture.close();
  }
});

test('Ctrl+O given to another command is that command\'s, and the switcher is still in the list, with no key', async () => {
  const { page, fixture } = await launchGo('shelf');
  try {
    await giveKey(page, 'About NEO', 'Control+o', 'Enter');
    await page.keyboard.press('Control+o');
    await expect(page.locator('.modal-backdrop:not([hidden])')).toHaveCount(1);
    await expect(page.locator(GO)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await openPalette(page);
    await page.locator(FIELD).fill('go to a note');
    await expect(page.locator(`${CHOSEN} .palette-key`)).toHaveText('Set key');
    await page.keyboard.press('Enter');
    await expect(page.locator(GO_FIELD)).toBeFocused();
    await expect(page.locator(`${GO} .palette-top kbd`)).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

const LONG = 'The lighthouse keeper’s almanac of unusual weather and other signs, with an index of the winds and a list of all who kept it';
test('all of it can be read, reached and hit, by day and by night, in a wide window, a narrow one and with large type', async () => {
  const { app, page, fixture } = await launchGo('notes', { notes: {
    'lore/Coast/Bell.html': note('Bell', '<p>The bell on the buoy.</p>').replace('</title>', '</title>\n<meta name="aliases" content="Low water times">'),
    [`lore/A folder with a long name of its own/${LONG}.html`]: note(LONG, '<p>Fog first.</p>'),
  } });
  try {
    for (const theme of ['night', 'light']) {
      await page.evaluate((theme) => document.body.classList.toggle('light', theme === 'light'), theme);
      for (const [width, height, zoom] of [[1440, 900, 1], [690, 800, 1], [480, 800, 1], [1440, 900, 2], [480, 800, 2]]) {
        await app.evaluate(({ BrowserWindow }, size) => { const w = BrowserWindow.getAllWindows()[0]; w.setMinimumSize(300, 300); w.setContentSize(...size); }, [width, height]);
        await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
        await page.evaluate((zoom) => document.documentElement.style.setProperty('--ui-zoom', String(zoom)), zoom);
        for (const typed of ['', 'lo wa', 'zzz']) {
          const at = `${theme} ${width}x${height} at ${zoom}, "${typed}"`;
          await openGo(page, typed);
          const looks = await contrast(page, GO);
          expect(looks.faint, at).toEqual([]);
          const seen = await page.evaluate((go) => {
            const box = (el) => el.getBoundingClientRect();
            const all = (selector) => [...document.querySelectorAll(`${go} :is(${selector})`)].filter((el) => el.checkVisibility());
            const whole = box(document.querySelector(`${go} .palette`));
            const under = (a, b) => a.top >= b.bottom - 1;
            return {
              low: all('.palette-row, input, button').filter((el) => box(el).height < 44).map((el) => el.outerHTML),
              wide: all('.palette-row, .palette-list, .palette').filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className),
              inside: whole.left >= 0 && whole.top >= 0 && whole.right <= innerWidth + 1 && whole.bottom <= innerHeight + 1,
              column: all('.go-row').map((el) => under(box(el.querySelector('.palette-place')), box(el.querySelector('.palette-words')))),
              rows: all('.go-row').length,
            };
          }, GO);
          expect(seen, at).toMatchObject({ low: [], wide: [], inside: true });
          expect(seen.rows, at).toBeGreaterThan(0);
          expect(new Set(seen.column), `${at}: the place is under the name in a narrow window`).toEqual(new Set([width < 700]));
          await page.keyboard.press('Escape');
        }
      }
    }
    await page.evaluate(() => document.documentElement.style.setProperty('--ui-zoom', '1'));
    await openGo(page, 'almanac');
    await expect(page.getByRole('dialog', { name: 'Go to a note or book' })).toBeVisible();
    const field = page.getByRole('combobox', { name: 'Go to a note or book' });
    await expect(field).toBeFocused();
    const option = page.getByRole('listbox', { name: 'Go to a note or book' }).getByRole('option', { selected: true });
    await expect(option).toHaveAccessibleName(`${LONG} Lore / A folder with a long name of its own`);
    await expect(field).toHaveAttribute('aria-activedescendant', await option.getAttribute('id'));
    await page.keyboard.press('ArrowDown');
    await expect(option).toHaveAccessibleName('Make a new note called “almanac” In Inbox');
    await expect(page.locator(GO_CHOSEN)).toHaveCount(1);
    // Close is there in a narrow window, and Tab goes round
    await page.keyboard.press('Tab');
    await expect(page.locator(`${GO} .m-cancel`)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(field).toBeFocused();
    await page.locator(`${GO} .m-cancel`).click();
    await goClosed(page);
    expect(await page.locator(PAGE).count()).toBe(1);
    expect(await goRows(page)).toEqual([]);
  } finally {
    await fixture.close();
  }
});

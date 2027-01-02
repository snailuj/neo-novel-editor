// The command palette (src/palette) as the specs open it, read it and run from it.
import { expect } from '@playwright/test';
import { seedBook } from './electron-profile.mjs';
import { launchVault, note, openNote, placeButton } from './notes-vault.mjs';

export const PALETTE = '#command-palette';
export const FIELD = '#palette-field';
export const CHOSEN = `${PALETTE} .palette-row[aria-selected="true"]`;

export async function openPalette(page) {
  await page.keyboard.press('Control+p');
  await expect(page.locator(FIELD)).toBeFocused();
}

/** The rows shown: their words, where each works, its key, and whether it can run here. */
export const rows = (page) => page.locator(`${PALETTE} .palette-row`).evaluateAll((els) => els.map((el) => ({
  words: el.querySelector('.palette-words').textContent, place: el.querySelector('.palette-place')?.textContent ?? '',
  key: el.querySelector('kbd')?.textContent ?? '', works: el.querySelector('.palette-words').getAttribute('aria-disabled') !== 'true',
})));

/** A command run as a writer runs one: by the palette, its words and Enter. */
export async function run(page, words) {
  await openPalette(page);
  await page.locator(FIELD).fill(words);
  await expect(page.locator(`${CHOSEN} .palette-words`)).toHaveText(words);
  await page.keyboard.press('Enter');
  await expect(page.locator(PALETTE)).toHaveCount(0);
}

const TABLE = '<table><thead><tr><th>Day</th><th>Strokes</th></tr></thead><tbody><tr><td>Monday</td><td>stroke</td></tr></tbody></table>';
const NOTES = { 'lore/Bells.html': note('Bells', `<p>One <b>bold</b> stroke at dawn.</p>\n${TABLE}\n<p>Below the table.</p>`), 'lore/Strokes.html': note('Strokes', '<p>One, two.</p>') };
const BOOK = '<p>The harbour floods twice a day.</p><p>A second line about ropes.</p>';

/** The caret or a selection put in an element's words, backwards when `to` is before `from`. */
export const choose = (page, selector, from, to = from) => page.evaluate(({ selector, from, to }) => {
  const el = document.querySelector(selector);
  const at = (n) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let text = walk.nextNode(); text; text = walk.nextNode()) {
      if (n <= text.length) return [text, n];
      n -= text.length;
    }
    throw new Error(`no letter ${n} in ${selector}`);
  };
  el.closest('[contenteditable="true"]').focus();
  getSelection().setBaseAndExtent(...at(from), ...at(to));
}, { selector, from, to });

/** NEO on the shelf, in a book or in a note of the vault. */
export async function launch(side, options = {}) {
  const vault = await launchVault({ notes: NOTES, ...options });
  await vault.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1440, 900); });
  if (side === 'notes') {
    await openNote(vault.page, 'Bells', 'Lore');
    // the note is drawn once more when the notes it can link to have been read (note-edit.ts), and words chosen by a script just then are let go
    await vault.page.waitForTimeout(1500);
  }
  else {
    await placeButton(vault.page, 'books').click();
    if (side === 'book') { await seedBook(vault.page, BOOK); await expect(vault.page.locator('#chapters .chapter-body')).toContainText('harbour'); }
  }
  return vault;
}

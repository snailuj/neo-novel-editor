// "Go to a note or book" (src/palette/go-to.ts) as the specs open it and read it.
import { expect } from '@playwright/test';
import { launchVault, note, placeButton, VAULT } from './notes-vault.mjs';
import { seedBook } from './electron-profile.mjs';

export const GO = '#go-to';
export const GO_FIELD = '#go-field';
export const GO_CHOSEN = `${GO} .palette-row[aria-selected="true"]`;

/** The vault's notes, one of them with an old name, and two more by the name of another. */
export const NOTES = {
  ...VAULT,
  'lore/Coast/Tide tables.html': VAULT['lore/Coast/Tide tables.html'].replace('</title>', '</title>\n<meta name="aliases" content="Low water times">'),
  'lore/Bell.html': note('Bell', '<p>The bell in the tower.</p>'),
  'lore/Coast/Bell.html': note('Bell', '<p>The bell on the buoy.</p>'),
  // a name that would read otherwise as HTML
  'inbox/Rope &amp; tar.html': note('Rope &amp;amp; tar', '<p>What the boat needs.</p>'),
};
const FIRST = '<p>The harbour floods twice a day.</p><p>A second line about ropes.</p>';

/** NEO on a vault with two books, on the shelf, in the first book or on the Notes screen. */
export async function launchGo(side, options = {}) {
  const vault = await launchVault({ notes: NOTES, ...options });
  await vault.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1440, 900); });
  await placeButton(vault.page, 'books').click();
  vault.other = await seedBook(vault.page, '<p>Lamps along the wall.</p>', { title: 'Harbour lights' });
  await vault.page.evaluate(() => backToShelf());
  vault.first = await seedBook(vault.page, FIRST, { title: 'Low Water' });
  await vault.page.evaluate(async () => { library.shelves = (await neo.readLibrary()).shelves; });
  if (side !== 'book') await vault.page.evaluate(() => backToShelf());
  if (side === 'notes') await placeButton(vault.page, 'notes').click();
  return vault;
}

export const goClosed = (page) => expect(page.locator(GO)).toHaveCount(0);
/** Opened by its key, with its rows there. */
export async function openGo(page, typed = '') {
  await page.keyboard.press('Control+o');
  await expect(page.locator(GO_FIELD)).toBeFocused();
  await expect(page.locator(`${GO} .palette-row`)).not.toHaveCount(0);
  if (typed) await page.keyboard.type(typed);
}
/** Each row as a writer reads it: its name, whose it is where it is an old one, and its place. */
export const goRows = (page, box = GO) => page.locator(`${box} .palette-row`).evaluateAll((els) => els.map((el) => {
  const words = el.querySelector('.palette-words');
  const under = words.querySelector('small')?.textContent;
  return [under ? words.textContent.slice(0, -under.length).trim() : words.textContent, under, el.querySelector('.palette-place').textContent].filter(Boolean).join(' | ');
}));
/** Goes there as a writer does: the key, the name and Enter. */
export async function goTo(page, name) {
  await openGo(page, name);
  await page.keyboard.press('Enter');
  await goClosed(page);
}

// A book with its hub beside it, for the specs of the hub's row, its fields and the statuses in its
// table: a made-up vault, a book that names the hub, and the left pane pinned on its Pages tab.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { seedBook } from './electron-profile.mjs';
import { columnSettled } from './library-pages.mjs';
import { launchVault } from './notes-vault.mjs';

export const meta = (name, content) => `<meta name="${name}" content="${content}">`;
export const noteOf = (title, tags, body) => `<!doctype html>\n<meta charset="utf-8">\n<title>${title}</title>\n${tags.map((tag) => `${tag}\n`).join('')}<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;

export const HUB = 'projects/Low Water.html';
export const OTHER_HUB = 'projects/Salt road.html';
export const HUB_NOTE = noteOf('Low Water', [meta('type', 'project'), meta('stage', 'adult')], '<p>The one about the chain across the harbour mouth.</p>');
export const NOTES = {
  [HUB]: HUB_NOTE,
  [OTHER_HUB]: noteOf('Salt road', [meta('type', 'project')], '<p>The one about the carts.</p>'),
  'lore/Harbour.html': noteOf('Harbour', [meta('type', 'lore')], '<p>Two boats share one rope.</p>'),
};

/** NEO on these notes with a book open, `book` being what its book.json holds besides; the hub is Low Water unless it says otherwise. */
export async function launchBook({ notes = NOTES, book = {}, html = '<p>Ness reached the harbour wall as the light went.</p>', width = 1440, ...launch } = {}) {
  const vault = await launchVault({ notes, ...launch });
  try {
    const { app, page, library } = vault;
    await app.evaluate(({ BrowserWindow }, width) => { BrowserWindow.getAllWindows()[0].setContentSize(width, 900); }, width);
    await page.waitForFunction((width) => innerWidth === width, width);
    const bookId = await seedBook(page, html, { title: 'Low Water', hub: HUB, ...book });
    await page.evaluate(() => saveMeta()); // NEO fills in the empty parts of a book.json as it saves one for the first time
    await showTab(page);
    return { ...vault, bookId, bookOnDisk: () => JSON.parse(readFileSync(path.join(library, bookId, 'book.json'), 'utf8')) };
  } catch (err) {
    await vault.fixture.close();
    throw err;
  }
}

/** The left pane pinned open on its Pages tab, with its list read. */
export async function showTab(page) {
  await page.evaluate(() => { pinPane('nav', true); return window.hoard.wiki.pane.tree.show(); });
  await page.waitForFunction(() => {
    const pane = document.getElementById('nav-pane');
    return pane.classList.contains('open') && pane.getAnimations().length === 0 && pane.getBoundingClientRect().left >= -0.5;
  });
}

/** NEO's own tallies move with every save, so they say nothing of what a hub changed. */
export const facts = ({ modified, lastPosition, wordCount, dailyCounts, ...rest }) => rest;

/** The list a hub is chosen from (src/palette/choose.ts), which is drawn as "Go to a note or book" is. */
export const CHOOSE = '#choose-note';
export const CHOOSE_FIELD = '#choose-field';

const HUB_BOX = '#nav-pane .hoard-hub';
export const hubBox = (page) => page.locator(HUB_BOX);
export const hubRow = (page) => page.locator(`${HUB_BOX} .hoard-hub-name`);
export const hubMenu = (page) => page.locator('.pop-menu').getByRole('menuitem');
export const COLUMN = '#split-column';
export const columnTitle = (page) => page.locator(`${COLUMN} .hoard-wiki-title`);
/** The hub opened from its row, and drawn. */
export async function openHub(page, title = 'Low Water') {
  await hubRow(page).click();
  await expect(columnTitle(page)).toHaveText(title);
  await columnSettled(page);
}

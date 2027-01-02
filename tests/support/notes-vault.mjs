// A made-up notes vault opened with no book open, for the specs of the Notes screen
// (notes-screen.js): the notes, NEO launched on them, and the screen's parts as a writer reaches them.
import { expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchProfile } from './electron-profile.mjs';

export const note = (title, body) => `<!doctype html>\n<meta charset="utf-8">\n<title>${title}</title>\n<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;

export const TIDES = 'lore/Coast/Tide tables.html';
export const LAMPS = 'lore/Coast/Lamp keepers.html';
/** One of NEO's own pages, which is typed in as it stands. */
export const ADA = 'wiki/Ada Vell.html';
export const VAULT = {
  [TIDES]: note('Tide tables', '<p>The harbour floods twice a day.</p>\n<p>The <a href="Lamp%20keepers.html">lamp keepers</a> write the hours down.</p>'),
  [LAMPS]: note('Lamp keepers', '<p>Two keepers share one lamp.</p>'),
  'lore/The old wall.html': note('The old wall', '<p>Nobody knows who built it.</p>'),
  'inbox/A thought about ropes.html': note('A thought about ropes', '<p>Rope remembers the last knot.</p>'),
  'projects/Low Water.html': note('Low Water', '<p>A book about the harbour.</p>'),
  'writing/First pages.html': note('First pages', '<p>The tide was out.</p>'),
  [ADA]: '<p data-block="b1">Ada keeps the harbour lamp.</p>',
};
/** A long note, for the specs of the scroll. */
export const LONG = note('Long note', Array.from({ length: 80 }, (_, i) => `<p>Line ${i + 1} of the long note, about the harbour.</p>`).join('\n'));

/** A profile whose library holds these notes and no books; `library` adds to library.json. */
export async function vaultProfile(notes = VAULT, library = {}) {
  const profile = await mkdtemp(path.join(tmpdir(), 'neo-test-'));
  const dir = path.join(profile, 'documents', 'NEO Library');
  await mkdir(dir, { recursive: true });
  if (library) {
    await writeFile(path.join(dir, 'library.json'), JSON.stringify({
      firstRunDone: true, authorName: 'Test author', penNames: [], pageTheme: 'night', outlineView: 'list',
      hintShown: true, shelves: [{ id: 'shelf-1', name: 'Synthetic shelf', bookIds: [] }], ...library,
    }));
  }
  for (const [id, html] of Object.entries(notes)) {
    await mkdir(path.dirname(path.join(dir, id)), { recursive: true });
    await writeFile(path.join(dir, id), html);
  }
  return { profile, library: dir };
}

/** Options > Interface size, as chosen there. */
export const interfaceSize = (page, size) => page.evaluate((size) => { library.uiZoom = size; applyFonts(); }, size);

export const PLACES = { books: 'Books', notes: 'Notes' };
/** The switch's button for a place, wherever the switch is. */
export const placeButton = (page, place) => page.locator('#places').getByRole('button', { name: PLACES[place], exact: true });
/** Which of NEO's three views show; one of 'books', 'notes' or 'book'. */
export const showing = (page) => page.evaluate(() => [['books', 'bookshelf-view'], ['notes', 'notes-view'], ['book', 'editor-view']]
  .filter(([, id]) => !document.getElementById(id).hidden).map(([name]) => name).join('+'));

/** NEO on a vault, once the plugin is there and the library has been read. */
export async function launchVault(options = {}) {
  const { notes, library: lib, profile: existing, ...launch } = options;
  const made = existing ? { profile: existing, library: path.join(existing, 'documents', 'NEO Library') } : await vaultProfile(notes, lib);
  const fixture = await launchProfile(made.profile, launch);
  await fixture.page.waitForFunction(() => !!window.hoard && !!library);
  return { ...fixture, ...made, fixture };
}

const LIST = '#notes-list .hoard-tree';
export const PAGE = '#notes-page .hoard-page-column';
export const EDITOR = `${PAGE} .hoard-note-editor .cm-content`;
/** The lines of what is shown, a note in its editor or one of NEO's own pages, as the writer reads them. */
export const LINES = `${PAGE} :is(.hoard-wiki-page > p, .hoard-note-editor .cm-line)`;

export const row = (page, name) => page.locator(`${LIST} .hoard-tree-name`, { has: page.locator('.hoard-tree-label', { hasText: new RegExp(`^${name}$`) }) });
/** A folder of the list opened by a click, if it is closed. */
export async function unfold(page, ...names) {
  for (const name of names) {
    const folder = row(page, name);
    if (await folder.getAttribute('aria-expanded') !== 'true') await folder.click();
    await expect(folder).toHaveAttribute('aria-expanded', 'true');
  }
}
/** A note opened by clicking down to its row. */
export async function openNote(page, title, ...folders) {
  await unfold(page, ...folders);
  await row(page, title).click();
  await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText(title);
}
/** The caret at the end of the note's line holding `words`. */
export async function editAt(page, words) {
  await page.locator(`${EDITOR} .cm-line`, { hasText: words }).last().click();
  await page.keyboard.press('End');
}

/** The file of a note as it is on disk. */
export const onDisk = (library, id) => readFileSync(path.join(library, ...id.split('/')), 'utf8');

/**
 * What becomes of the window's calls to the plugin's main half from now on, by channel: 'fail',
 * 'hang', which never answers, 'hold' and 'fail late', which are made or fail once `release` is called,
 * 'made late', which is made at once and answers then, 'lost', which is made and fails, or an
 * object, which has the answer changed by it.
 * The others go through, and with `only` so do those for a page whose id does not begin so.
 */
export const answers = (app, how) => app.evaluate(({ ipcMain }, how) => {
  const handlers = ipcMain._invokeHandlers; // Electron keeps them in ipcMain's own map
  const real = (globalThis.__real ??= handlers.get('plugin:invoke'));
  handlers.set('plugin:invoke', (e, id, channel, payload) => {
    if (how.only && !(payload?.page ?? payload?.id)?.startsWith(how.only)) return real(e, id, channel, payload);
    // held on to, for Electron answers an invoke whose promise is garbage
    if (how[channel] === 'hang') return new Promise((resolve) => { (globalThis.__hanging ??= []).push(resolve); });
    if (how[channel] === 'fail') throw new Error('the disk could not be reached');
    if (how[channel] === 'refuse') return Promise.resolve({ result: { ok: false, reason: 'refused', findings: [{ message: 'A tag is left open.' }] } });
    if (how[channel] === 'fail late') return new Promise((_resolve, reject) => { (globalThis.__held ??= []).push(() => reject(new Error('the disk could not be reached'))); });
    if (how[channel] === 'made late') return Promise.resolve(real(e, id, channel, payload)).then((answer) => new Promise((resolve) => { (globalThis.__held ??= []).push(() => resolve(answer)); }));
    if (how[channel] === 'lost') return Promise.resolve(real(e, id, channel, payload)).then(() => { throw new Error('the disk could not be reached'); });
    if (typeof how[channel] === 'object') return Promise.resolve(real(e, id, channel, payload)).then(({ result }) => ({ result: { ...result, ...how[channel] } }));
    if (how[channel] === 'hold') return new Promise((resolve) => { (globalThis.__held ??= []).push(() => resolve(real(e, id, channel, payload))); });
    return real(e, id, channel, payload);
  });
}, how);
/** The calls held so far, made. */
export const release = (app) => app.evaluate(() => { for (const make of globalThis.__held.splice(0)) make(); });
/** How many calls wait to be made. */
export const holding = (app) => app.evaluate(() => globalThis.__held?.length ?? 0);
/** Every file of the vault as it is on disk, by its id. */
export const vaultOnDisk = (library, notes = VAULT) => Object.fromEntries(Object.keys(notes).map((id) => [id, onDisk(library, id)]));

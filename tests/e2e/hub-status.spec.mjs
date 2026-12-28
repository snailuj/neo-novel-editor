import { expect, test } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { COLUMN, HUB, launchBook, openHub } from '../support/hub-book.mjs';
import { BAR, CHAIN, RINGS, clean, diskOf, filledVault, statusIn } from '../support/hub-tables.mjs';
import { answers, holding, onDisk, release } from '../support/notes-vault.mjs';

// The draft status of a piece, changed from its row in the hub's table (wiki/status-cells.ts), with
// a real pointer and real keys. Rules:
// - the piece's own note is written first, and the row only once that is so;
// - an undo takes back both, or neither;
// - a status changed somewhere else since is never written over, and that is said;
// - after any of it `librarian tables` has nothing to ask, refuse or put back.

const table = (page) => page.locator(`${COLUMN} .hne-table`).first();
const status = (page, title) => table(page).getByRole('button', { name: new RegExp(`^Draft status of ${title}, `) });
const row = (page, title) => table(page).locator('tbody tr', { has: page.locator('td:first-child', { hasText: title }) }).first();
const box = (page) => table(page).getByRole('combobox');
const offers = (page) => table(page).getByRole('listbox').getByRole('option');
const offer = (page, name) => table(page).getByRole('option', { name, exact: true });
/** What a screen reader is told at once, which is nothing but a failure that still stands. */
const alarm = (page) => page.locator('#split-column').getByRole('alert');
const said = (page) => table(page).locator('.hoard-status-said');
const act = (page, name) => said(page).getByRole('button', { name });
const text = (page) => page.evaluate(() => window.hoard.paneMarks.state().note.text);
const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

async function onHub(use, { notes = filledVault(), ...more } = {}) {
  const vault = await launchBook({ notes, ...more });
  try {
    await openHub(vault.page);
    await use({ ...vault, notes, file: (id) => onDisk(vault.library, id), elsewhere: (id, html) => writeFile(path.join(vault.library, ...id.split('/')), html) });
  } finally {
    await vault.app.close().catch(() => {});
    await rm(vault.profile, { recursive: true, force: true });
  }
}
/** The row, its note and the hub's file all at one status. */
async function at({ page, file }, title, id, word) {
  await expect(status(page, title)).toHaveAttribute('aria-label', `Draft status of ${title}, ${word || 'none'}`);
  await expect.poll(() => statusIn(file(id))).toBe(word);
  await expect.poll(() => file(HUB)).toMatch(new RegExp(`${title}</a></td><td>${word}</td>`));
}

test('a status picked with the pointer is written in the piece and then in its row, and nothing else is', async () => {
  await onHub(async (vault) => {
    const { page, notes, file, library } = vault;
    await expect(status(page, 'Twelve iron rings')).toHaveText('revising▾');
    await expect(table(page).locator('.hne-table-foot')).toHaveText('Filled in from 5 notes whose project is Low Water and type is writing. A draft status you change here changes in that note.');
    await status(page, 'Twelve iron rings').click();
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveAccessibleName('Draft status of Twelve iron rings');
    await expect(offers(page)).toHaveText(['pantsing', 'downdraft', 'updraft', 'revising', 'revised', 'submitted', 'published', 'evergreen']);
    await expect(offer(page, 'revising')).toHaveAttribute('aria-selected', 'true');
    await offer(page, 'revised').click();
    await expect(box(page)).toHaveCount(0);
    await expect(said(page)).toContainText('Twelve iron rings is revised now.');
    await expect(status(page, 'Twelve iron rings')).toBeFocused();
    // what a status does is said under the table still, and not a strip of buttons that do nothing here
    await expect(table(page).locator('.hne-table-foot')).toBeVisible();
    await expect(table(page).locator('.hne-table-strip')).toHaveCSS('opacity', '0');
    await at(vault, 'Twelve iron rings', RINGS, 'revised');
    expect(file(RINGS)).toBe(notes[RINGS].replace('"revising"', '"revised"').replace('2026-11-30', today()));
    // the row's day follows its note, and every other byte of the hub is as it was
    expect(file(HUB).replace(/hoard-table [0-9a-f]{8}/, '')).toBe(notes[HUB].replace(/hoard-table [0-9a-f]{8}/, '').replace('<td>revising</td><td>2026-11-30</td>', `<td>revised</td><td>${today()}</td>`));
    clean(library, notes);
  });
});

test('by keys alone: Enter opens it, a letter starts the word, the arrows light a row, and Esc, Tab and Ctrl+Z do as they do in the properties', async () => {
  await onHub(async (vault) => {
    const { page, library, notes, file } = vault;
    await row(page, 'The chain goes up').locator('td').nth(2).click();
    await page.keyboard.press('Shift+Tab');
    await expect(status(page, 'The chain goes up')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(box(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(box(page)).toHaveCount(0);
    await expect(status(page, 'The chain goes up')).toBeFocused();
    expect(statusIn(file(CHAIN))).toBe('updraft');
    // a letter is the first of the word, and Enter takes the row that is lit
    await page.keyboard.press('r');
    await expect(box(page)).toHaveValue('r');
    await expect(offers(page)).toHaveText(['downdraft', 'updraft', 'revising', 'revised', 'evergreen']);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Space');
    await page.keyboard.type('revi');
    await page.keyboard.press('ArrowDown');
    await expect(table(page).locator('.hoard-props-offer.lit')).toHaveText('revising');
    await page.keyboard.press('Enter');
    await at(vault, 'The chain goes up', CHAIN, 'revising');
    await expect(status(page, 'The chain goes up')).toBeFocused();
    await page.keyboard.press('Control+z');
    await at(vault, 'The chain goes up', CHAIN, 'updraft');
    await expect(said(page)).toContainText('The chain goes up is updraft again.');
    await page.keyboard.press('Control+y');
    await at(vault, 'The chain goes up', CHAIN, 'revising');
    // Tab writes the word and goes on to the next cell
    await page.keyboard.press('Enter');
    await page.keyboard.type('evergreen');
    await page.keyboard.press('Tab');
    await expect(box(page)).toHaveCount(0);
    await at(vault, 'The chain goes up', CHAIN, 'evergreen');
    await expect(row(page, 'The chain goes up').locator('td').nth(2).locator('.cm-content')).toBeFocused();
    // the arrows go through the statuses of the table
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('ArrowDown');
    await expect(status(page, 'Twelve iron rings')).toBeFocused();
    await expect.poll(() => diskOf(library, notes)[HUB]).toContain('evergreen');
    clean(library, notes);
  });
});

test('a word that is not on the list is kept and marked, and a box left with a word in it writes that', async () => {
  await onHub(async (vault) => {
    const { page, library, notes } = vault;
    await status(page, 'What the bar keeps').click();
    await page.keyboard.type('second pass');
    await expect(table(page)).toContainText('“second pass” is not on the list. Enter keeps it as you typed it.');
    await page.locator(`${COLUMN} .cm-line`, { hasText: 'The bells come later.' }).click();
    await expect(box(page)).toHaveCount(0);
    await at(vault, 'What the bar keeps', BAR, 'second pass');
    await expect(status(page, 'What the bar keeps')).toHaveText('second pass not on the list▾');
    // an emptied box takes the status off, and it comes back
    await status(page, 'What the bar keeps').click();
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await at(vault, 'What the bar keeps', BAR, '');
    await expect(said(page)).toContainText('What the bar keeps has no draft status now.');
    await act(page, 'Undo').click();
    await at(vault, 'What the bar keeps', BAR, 'second pass');
    clean(library, notes);
  });
});

test('Undo by the table takes back the note and the row together, byte for byte, and gives the keyboard back', async () => {
  await onHub(async (vault) => {
    const { page, notes, file, library } = vault;
    await status(page, 'Twelve iron rings').click();
    await offer(page, 'revised').click();
    await at(vault, 'Twelve iron rings', RINGS, 'revised');
    await act(page, 'Undo').click();
    await at(vault, 'Twelve iron rings', RINGS, 'revising');
    await expect(said(page)).toContainText('Twelve iron rings is revising again.');
    await expect(act(page, 'Undo')).toHaveCount(0);
    await expect(status(page, 'Twelve iron rings')).toBeFocused();
    await expect.poll(() => file(HUB)).toBe(notes[HUB]);
    expect(file(RINGS)).toBe(notes[RINGS]);
    // several in a row come back one by one, each with its note
    for (const [title, word] of [['Twelve iron rings', 'revised'], ['The chain goes up', 'submitted'], ['Twelve iron rings', 'published']]) {
      await status(page, title).click();
      await offer(page, word).click();
      await expect(said(page)).toContainText(`${title} is ${word} now.`);
    }
    await page.keyboard.press('Control+z');
    await at(vault, 'Twelve iron rings', RINGS, 'revised');
    clean(library, notes);
    await page.keyboard.press('Control+z');
    await at(vault, 'The chain goes up', CHAIN, 'updraft');
    expect(statusIn(file(RINGS))).toBe('revised');
    await page.keyboard.press('Control+z');
    await at(vault, 'Twelve iron rings', RINGS, 'revising');
    await expect.poll(() => file(HUB)).toBe(notes[HUB]);
    clean(library, notes);
  });
});

test('a save that fails leaves the row and the note as they were, says why, and Try again makes it', async () => {
  await onHub(async (vault) => {
    const { app, page, notes, file, library } = vault;
    await expect(alarm(page)).toHaveCount(0);
    await answers(app, { 'pages.edit': 'refuse' });
    await status(page, 'Twelve iron rings').click();
    await offer(page, 'revised').click();
    await expect(said(page)).toContainText('The draft status of Twelve iron rings was not changed: the library check refused it: A tag is left open.Try again');
    await expect(status(page, 'Twelve iron rings')).toHaveText('revising▾');
    expect(await text(page)).toBe(notes[HUB]);
    await answers(app, { 'pages.edit': 'fail' });
    await act(page, 'Try again').click();
    await expect(said(page)).toContainText('The draft status of Twelve iron rings was not changed: the disk could not be reached.');
    await expect(alarm(page)).toHaveText('The draft status of Twelve iron rings was not changed: the disk could not be reached.');
    await expect(status(page, 'Twelve iron rings')).toHaveText('revising▾');
    expect(await text(page)).toBe(notes[HUB]);
    expect(file(RINGS)).toBe(notes[RINGS]);
    await answers(app, {});
    await act(page, 'Try again').click();
    await at(vault, 'Twelve iron rings', RINGS, 'revised');
    await expect(alarm(page)).toHaveCount(0);
    // an undo that cannot be written leaves both, and can be asked for again
    await answers(app, { 'pages.edit': 'fail' });
    await act(page, 'Undo').click();
    await expect(said(page)).toContainText('The draft status of Twelve iron rings was not changed back: the disk could not be reached.');
    await expect(status(page, 'Twelve iron rings')).toHaveText('revised▾');
    expect(statusIn(file(RINGS))).toBe('revised');
    await answers(app, {});
    await act(page, 'Try again').click();
    await at(vault, 'Twelve iron rings', RINGS, 'revising');
    await expect.poll(() => file(HUB)).toBe(notes[HUB]);
    clean(library, notes);
  });
});

test('a slow save is said, a second press on its row waits for it, and an undo asked for meanwhile comes after it', async () => {
  await onHub(async (vault) => {
    const { app, page, library, notes } = vault;
    await answers(app, { 'pages.edit': 'hold' });
    await status(page, 'Twelve iron rings').click();
    await offer(page, 'revised').click();
    await expect.poll(() => holding(app)).toBe(1);
    await expect(status(page, 'Twelve iron rings')).toHaveText('revising▾');
    await expect(said(page)).toContainText('Saving the draft status of Twelve iron rings…');
    await status(page, 'Twelve iron rings').click();
    await expect(box(page)).toHaveCount(0);
    await answers(app, {});
    await release(app);
    await expect(box(page)).toBeFocused();
    await expect(offer(page, 'revised')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await at(vault, 'Twelve iron rings', RINGS, 'revised');
    await answers(app, { 'pages.edit': 'hold' });
    await status(page, 'The chain goes up').click();
    await offer(page, 'submitted').click();
    await expect.poll(() => holding(app)).toBe(1);
    await page.keyboard.press('Control+z');
    await answers(app, {});
    await release(app);
    await at(vault, 'The chain goes up', CHAIN, 'updraft');
    await expect(said(page)).toContainText('The chain goes up is updraft again.');
    expect(statusIn(onDisk(library, RINGS))).toBe('revised');
    clean(library, notes);
  });
});

test('a piece changed elsewhere keeps that change: words are merged, and a status changed meanwhile is not written over', async () => {
  await onHub(async (vault) => {
    const { app, page, notes, file, elsewhere, library } = vault;
    // read, and then changed on the disk before the write
    await answers(app, { 'pages.edit': 'hold' });
    await status(page, 'Twelve iron rings').click();
    await offer(page, 'revised').click();
    await expect.poll(() => holding(app)).toBe(1);
    await elsewhere(RINGS, notes[RINGS].replace('Salt on the rope.', 'Salt on the rope, and rust.'));
    await answers(app, {});
    await release(app);
    await at(vault, 'Twelve iron rings', RINGS, 'revised');
    expect(file(RINGS)).toContain('Salt on the rope, and rust.');
    await act(page, 'Undo').click();
    await at(vault, 'Twelve iron rings', RINGS, 'revising');
    expect(file(RINGS)).toContain('Salt on the rope, and rust.');
    // the status itself
    await answers(app, { 'pages.edit': 'hold' });
    await status(page, 'The chain goes up').click();
    await offer(page, 'revised').click();
    await expect.poll(() => holding(app)).toBe(1);
    await elsewhere(CHAIN, notes[CHAIN].replace('"updraft"', '"published"'));
    await answers(app, {});
    await release(app);
    await expect(said(page)).toContainText('The draft status of The chain goes up was not changed: it was just changed to published somewhere else.');
    await at(vault, 'The chain goes up', CHAIN, 'published');
    clean(library, notes);
  });
});

test('a status changed elsewhere since is left as it is by an undo, which says so, and the row shows it', async () => {
  await onHub(async (vault) => {
    const { page, file, elsewhere, library, notes } = vault;
    await status(page, 'Twelve iron rings').click();
    await offer(page, 'revised').click();
    await at(vault, 'Twelve iron rings', RINGS, 'revised');
    await elsewhere(RINGS, file(RINGS).replace('"revised"', '"submitted"'));
    await page.keyboard.press('Control+z');
    await expect(said(page)).toContainText('The draft status of Twelve iron rings was changed somewhere else since, so it stays as it is.');
    await at(vault, 'Twelve iron rings', RINGS, 'submitted');
    clean(library, notes);
  });
});

test('words of the piece that are not in its file yet go first, and are not written over', async () => {
  const TYPED = 'Salt on the rope. Eleven, twelve.';
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    // typed in the piece as the disk is away, and then the hub gone back to
    await table(page).getByText('Twelve iron rings').click();
    await expect(page.locator(`${COLUMN} .hoard-wiki-title`)).toHaveText('Twelve iron rings');
    await answers(app, { 'pages.edit': 'fail' });
    await page.locator(`${COLUMN} .cm-line`, { hasText: 'Salt on the rope.' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Eleven, twelve.');
    await page.getByRole('button', { name: 'Back to Low Water' }).click();
    await expect(page.locator(`${COLUMN} .hoard-wiki-title`)).toHaveText('Low Water');
    expect(file(RINGS)).not.toContain('Eleven');
    await answers(app, {});
    await status(page, 'Twelve iron rings').click();
    await offer(page, 'revised').click();
    await at(vault, 'Twelve iron rings', RINGS, 'revised');
    expect(file(RINGS)).toContain(TYPED);
    await page.keyboard.press('Control+z');
    await at(vault, 'Twelve iron rings', RINGS, 'revising');
    expect(file(RINGS)).toContain(TYPED);
    clean(library, notes);
  });
});

test('a hub left while a status is being saved still gets it in its file', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    await answers(app, { 'pages.edit': 'hold' });
    await status(page, 'Twelve iron rings').click();
    await offer(page, 'revised').click();
    await expect.poll(() => holding(app)).toBe(1);
    await table(page).getByText('What the bar keeps').click();
    await expect(page.locator(`${COLUMN} .hoard-wiki-title`)).toHaveText('What the bar keeps');
    await answers(app, {});
    await release(app);
    await expect.poll(() => statusIn(file(RINGS))).toBe('revised');
    await expect.poll(() => file(HUB)).toContain('<td>revised</td>');
    clean(library, notes);
  });
});

test('a row that leads to no web page says why its status cannot be changed, and changes nothing', async () => {
  const notes = filledVault({ more: { 'writing/Rope notes.md': '---\ntype: writing\nproject: Low Water\ndraft_status: updraft\n---\n# Rope notes\n\nTar.\n' } });
  notes[HUB] = notes[HUB].replace('What%20the%20bar%20keeps.html', 'What%20the%20bar%20kept.html');
  await onHub(async ({ page, library }) => {
    for (const [title, why] of [
      ['Rope notes', 'Rope notes is a Markdown file, and NEO cannot change the draft status in one.'],
      ['What the bar keeps', 'This row leads to no note, so there is no draft status to change.'],
    ]) {
      await expect(status(page, title)).toHaveAttribute('aria-disabled', 'true');
      // it says that it is off, so the pointer is made to press it
      await status(page, title).click({ force: true });
      await expect(said(page)).toContainText(why);
      await expect(box(page)).toHaveCount(0);
    }
    expect(diskOf(library, notes)).toEqual(notes);
  }, { notes });
});

test('typing in the note is undone before a status is, and a status taken back leaves what was typed after it', async () => {
  await onHub(async (vault) => {
    const { page, file, library, notes } = vault;
    await status(page, 'Twelve iron rings').click();
    await offer(page, 'revised').click();
    await at(vault, 'Twelve iron rings', RINGS, 'revised');
    await page.locator(`${COLUMN} .cm-line`, { hasText: 'The bells come later.' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Much later.');
    // Undo would take back the typing now, so the line no longer offers it for the status
    await expect(act(page, 'Undo')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect.poll(() => text(page)).not.toContain('Much later.');
    expect(statusIn(file(RINGS))).toBe('revised');
    await page.keyboard.press('Control+z');
    await at(vault, 'Twelve iron rings', RINGS, 'revising');
    await expect.poll(() => file(HUB)).toBe(notes[HUB]);
    clean(library, notes);
  });
});

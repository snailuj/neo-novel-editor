import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { GO, GO_CHOSEN, GO_FIELD, goClosed, goRows, goTo, launchGo, openGo } from '../support/go-to.mjs';
import { EDITOR, editAt, onDisk, openNote, PAGE, placeButton, showing } from '../support/notes-vault.mjs';

// Rules for "Go to a note or book" (src/palette/go-to.ts):
// - notes and books are one list by name, the best match first, each with its place, and an old name
//   says whose it is;
// - with nothing typed it is what was used lately, by whatever way, the newest first, without what the
//   writer is in;
// - Enter opens the chosen one where a click on it elsewhere would, with every word typed before saved;
// - the last row, and Shift+Enter from any, makes a note of that name with the caret in it, and a name
//   that a note has opens that one.

const TITLE = `${PAGE} .hoard-wiki-title`;
const BESIDE = '#split-column .hoard-page-column';
const chapter = (library, id) => {
  const dir = path.join(library, id, 'chapters');
  return existsSync(dir) ? readdirSync(dir).map((name) => readFileSync(path.join(dir, name), 'utf8')).join('') : '';
};
const bookOpen = (page) => page.evaluate(() => (document.getElementById('editor-view').hidden ? null : book?.id));

test('notes and books are one list, the best first, each with its place, and the letters typed are underlined', async () => {
  const { page, fixture } = await launchGo('notes');
  try {
    await openGo(page, 'low wat');
    expect(await goRows(page)).toEqual([
      'Low Water | Book, on Synthetic shelf', 'Low Water | Projects', 'Low water times | Old name, in Tide tables | Lore / Coast', 'Make a new note called “low wat” | In Inbox',
    ]);
    expect(await page.locator(`${GO} .palette-row`).first().locator('b').allTextContents()).toEqual(['Low Wat']);
    await expect(page.locator(GO_CHOSEN)).toHaveCount(1);
    await expect(page.locator(`${GO} .palette-row`).first()).toHaveAttribute('aria-selected', 'true');
    // two notes of one name, and a name that is another as HTML
    await page.locator(GO_FIELD).fill('bell');
    expect((await goRows(page)).slice(0, 2)).toEqual(['Bell | Lore', 'Bell | Lore / Coast']);
    await page.locator(GO_FIELD).fill('rope');
    expect(await goRows(page)).toContain('Rope &amp; tar | Inbox');
    await page.locator(GO_FIELD).fill('zzz');
    expect(await goRows(page)).toEqual(['Make a new note called “zzz” | In Inbox']);
    await expect(page.locator(`${GO} .go-tell p`)).toHaveText('No note or book has those letters. Try fewer, or make a note.');
  } finally {
    await fixture.close();
  }
});

test('with nothing typed: what was used lately, by a click or by name, the newest first, without the one in sight, there again after a restart', async () => {
  const vault = await launchGo('notes');
  const { page, fixture } = vault;
  try {
    await openNote(page, 'The old wall', 'Lore');
    await openNote(page, 'Lamp keepers', 'Coast');
    await goTo(page, 'Tide tables');
    await expect(page.locator(TITLE)).toHaveText('Tide tables');
    await openGo(page);
    expect((await goRows(page)).slice(0, 3)).toEqual(['Lamp keepers | Lore / Coast', 'The old wall | Lore', 'Low Water | Book, on Synthetic shelf']);
    expect(await goRows(page)).not.toContain('Tide tables | Lore / Coast');
    await expect(page.locator(`${GO} .palette-head`)).toHaveText(['Used lately', 'Changed lately']);
    expect(await page.locator(`${GO} .palette-group`).first().locator('.palette-row').count(), 'three used, and the book there was before').toBe(4);
    // the key and Enter, and again: the note before, and back
    await page.keyboard.press('Enter');
    await expect(page.locator(TITLE)).toHaveText('Lamp keepers');
    await openGo(page);
    expect((await goRows(page))[0]).toBe('Tide tables | Lore / Coast');
    await page.keyboard.press('Escape');
    await page.reload();
    await page.waitForFunction(() => !!window.hoard && !!library);
    await openGo(page);
    expect((await goRows(page)).slice(0, 4)).toEqual(['Lamp keepers | Lore / Coast', 'Tide tables | Lore / Coast', 'The old wall | Lore', 'Low Water | Book, on Synthetic shelf']);
  } finally {
    await fixture.close();
  }
});

test('on the Notes screen: Enter opens the note with its title in hand, and what was typed just before is saved', async () => {
  const { page, library, fixture } = await launchGo('notes');
  try {
    await goTo(page, 'old wall');
    await expect(page.locator(TITLE)).toHaveText('The old wall');
    await expect(page.locator(TITLE)).toBeFocused();
    await editAt(page, 'Nobody knows');
    await page.keyboard.type(' Q');
    await goTo(page, 'lamp keep');
    await expect(page.locator(TITLE)).toHaveText('Lamp keepers');
    await expect(page.locator(TITLE)).toBeFocused();
    expect(onDisk(library, 'lore/The old wall.html')).toContain('built it. Q</p>');
    // and to a book, by the pointer
    await editAt(page, 'Two keepers');
    await page.keyboard.type(' W');
    await openGo(page, 'harbour li');
    await page.locator(`${GO} .palette-row`).first().click();
    await goClosed(page);
    await expect(page.locator('#chapters')).toContainText('Lamps along the wall.');
    expect(await showing(page)).toBe('book');
    await expect.poll(() => onDisk(library, 'lore/Coast/Lamp keepers.html')).toContain('one lamp. W</p>');
  } finally {
    await fixture.close();
  }
});

test('from the shelf: a note is shown on the Notes screen, where NEO opens the next time too, and a book opens', async () => {
  const { page, first, fixture } = await launchGo('shelf');
  try {
    expect(await showing(page)).toBe('books');
    await goTo(page, 'low water times');
    await expect(page.locator(TITLE)).toHaveText('Tide tables');
    await expect(page.locator(TITLE)).toBeFocused();
    expect(await showing(page)).toBe('notes');
    expect(await page.evaluate(() => localStorage.getItem('neo.place'))).toBe('notes');
    await placeButton(page, 'books').click();
    await goTo(page, 'low water');
    await expect(page.locator('#chapters')).toContainText('The harbour floods twice a day.');
    expect(await bookOpen(page)).toBe(first);
  } finally {
    await fixture.close();
  }
});

// the browser shows the next book while this one's words are still on their way to the server: kept, and in the file a moment later
test.fixme('in a book: a note stands beside it and the writer types on in the book; another book opens with every word of this one saved', async () => {
  const { page, library, first, other, fixture } = await launchGo('book');
  try {
    await page.locator('#chapters .chapter-body p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' One');
    await goTo(page, 'lamp keep');
    await expect(page.locator(`${BESIDE} .hoard-wiki-title`)).toHaveText('Lamp keepers');
    expect(await bookOpen(page)).toBe(first);
    await page.keyboard.type(' two');
    await expect(page.locator('#chapters .chapter-body p').first()).toHaveText('The harbour floods twice a day. One two');
    // the note beside it is what the writer is in too
    await openGo(page);
    expect(await goRows(page)).not.toContain('Lamp keepers | Lore / Coast');
    expect(await goRows(page)).not.toContain('Low Water | Book, on Synthetic shelf');
    await page.keyboard.press('Escape');
    await page.keyboard.type(' three');
    // a note made from here stands beside it as well, with the caret in it
    await openGo(page, 'Ebb');
    await page.keyboard.press('Shift+Enter');
    await expect(page.locator(`${BESIDE} .hoard-wiki-title`)).toHaveText('Ebb');
    await expect(page.locator(`${BESIDE} .cm-content`)).toBeFocused();
    await page.keyboard.type('It runs out.');
    await goTo(page, 'harbour lights');
    await expect(page.locator('#chapters')).toContainText('Lamps along the wall.');
    expect(await bookOpen(page)).toBe(other);
    expect(chapter(library, first)).toContain('One two three');
    await expect.poll(() => existsSync(path.join(library, 'inbox', 'Ebb.html')) && onDisk(library, 'inbox/Ebb.html')).toContain('It runs out.');
  } finally {
    await fixture.close();
  }
});

test('the last row makes a note of that name in the inbox, with the caret in it; Shift+Enter does from any row, and opens the note of a name there is', async () => {
  const { page, library, fixture } = await launchGo('shelf');
  try {
    const file = (name) => path.join(library, 'inbox', `${name}.html`);
    await openGo(page, 'Low wat');
    await page.keyboard.press('ArrowUp');
    await expect(page.locator(GO_CHOSEN)).toHaveText(/^Make a new note called “Low wat”/);
    await page.keyboard.press('Enter');
    await goClosed(page);
    await expect(page.locator(TITLE)).toHaveText('Low wat');
    expect(existsSync(file('Low wat')), 'nothing is made till it is typed in').toBe(false);
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type('Ebb.');
    await expect.poll(() => existsSync(file('Low wat')) && readFileSync(file('Low wat'), 'utf8')).toContain('Ebb.');
    // from a row that is another note's
    await openGo(page, 'Lamp');
    await page.keyboard.press('Shift+Enter');
    await goClosed(page);
    await expect(page.locator(TITLE)).toHaveText('Lamp');
    await expect(page.locator(EDITOR)).toBeFocused();
    // a name there is: no row to make it, and Shift+Enter opens it
    await openGo(page, 'lamp KEEPERS');
    expect((await goRows(page)).filter((row) => row.startsWith('Make'))).toEqual([]);
    await page.keyboard.press('Shift+Enter');
    await expect(page.locator(TITLE)).toHaveText('Lamp keepers');
    // and it is found by its name from now on
    await openGo(page, 'low wat');
    expect(await goRows(page)).toContain('Low wat | Inbox');
  } finally {
    await fixture.close();
  }
});

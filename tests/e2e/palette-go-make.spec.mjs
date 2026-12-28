import { test, expect } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { GO, GO_CHOSEN, GO_FIELD, goClosed, goRows, launchGo, openGo } from '../support/go-to.mjs';
import { answers, EDITOR, editAt, holding, LAMPS, onDisk, openNote, PAGE, placeButton, release } from '../support/notes-vault.mjs';
import { choose, FIELD, openPalette, PALETTE } from '../support/palette.mjs';

// Rules for making a note from "Go to a note or book" (src/palette/go-to.ts):
// - from the Enter on, nothing typed reaches the text it was made from: it is in the new note, whole,
//   a word being composed too;
// - a note that does not show gives the keyboard and what was chosen back, and says why;
// - a second quick Enter does nothing, whatever is held with it;
// - no note is made till the notes and the books have both been read, and none by a name that a note
//   or a book goes by.

const FIRST = '#chapters .chapter-body p';
const BESIDE = '#split-column .hoard-page-column';
const TELL = `${GO} .go-tell p`;
const HINT = '#hint';
const READING = 'Reading the notes and books…';
/** Both have been read since the dialog opened. */
const bothRead = (page) => expect(page.locator(TELL)).not.toHaveText(READING);
const lines = (page, at) => page.locator(`${at} .cm-line`).evaluateAll((all) => all.map((el) => el.textContent));
const chosenWords = (page) => page.evaluate(() => String(getSelection()));
const chapter = (page) => page.locator('#chapters').evaluate((el) => [...el.querySelectorAll('p')].map((p) => p.innerText));
const inbox = (library) => readdirSync(path.join(library, 'inbox'));
/** The library's own answer for the books: held back till `release`, failing, or as it is. */
const books = ({ app }, how) => app.evaluate(({ ipcMain }, how) => {
  const real = (globalThis.__books ??= ipcMain._invokeHandlers.get('library:listBooks'));
  ipcMain._invokeHandlers.set('library:listBooks', {
    hold: (...all) => new Promise((resolve) => { (globalThis.__held ??= []).push(() => resolve(real(...all))); }),
    fail: () => { throw new Error('the disk could not be reached'); }, real,
  }[how]);
}, how);
/** The key, and then the letters at a writer's pace. */
const makeAndType = async (page, key, typed) => {
  await page.keyboard.press(key);
  await goClosed(page);
  for (const part of typed.split('\n').flatMap((words, i) => (i ? [null, words] : [words]))) {
    if (part === null) await page.keyboard.press('Enter');
    else await page.keyboard.type(part, { delay: 30 });
  }
};
/** The list a new note asks for first, kept waiting, and what comes of it. */
const kept = async (app, during) => {
  await answers(app, { 'pages.list': 'hold' });
  await during();
  expect(await holding(app), 'the note has not shown yet').toBeGreaterThan(0);
  await answers(app, {});
  await release(app);
};

test('a second quick Shift+Enter does nothing, on the row that makes a note and on a note\'s; one pressed later is the writer\'s', async () => {
  const { page, fixture } = await launchGo('book');
  try {
    const before = await chapter(page);
    const twice = async (first, second) => { await page.keyboard.press(first); await page.waitForTimeout(100); await page.keyboard.press(second); };
    for (const [name, title, first, second] of [
      ['Ebb', 'Ebb', 'Shift+Enter', 'Shift+Enter'], ['Flow', 'Flow', 'Enter', 'Shift+Enter'], ['Neap', 'Neap', 'Shift+Enter', 'Enter'],
      ['lamp keep', 'Lamp keepers', 'Enter', 'Shift+Enter'], ['tide tables', 'Tide tables', 'Shift+Enter', 'Shift+Enter'], ['old wall', 'The old wall', 'Enter', 'Control+Enter'],
    ]) {
      await choose(page, FIRST, 4, 11);
      await openGo(page, name);
      await bothRead(page);
      await page.waitForTimeout(100);
      await twice(first, second);
      await goClosed(page);
      await expect(page.locator(`${BESIDE} .hoard-wiki-title`)).toHaveText(title);
      await page.waitForTimeout(400);
      expect(await chapter(page), `${name}: ${first}, ${second}`).toEqual(before);
      if (name === title) expect((await lines(page, BESIDE)).filter((line) => !line).length, `${name}: ${first}, ${second}`).toBeLessThan(2);
    }
    // the twin: once the quiet is over it breaks the line, as anywhere
    await choose(page, FIRST, 4, 11);
    await page.keyboard.press('Shift+Enter');
    await expect.poll(() => chapter(page)).not.toEqual(before);
  } finally {
    await fixture.close();
  }
});

test('in the palette, a second quick Ctrl+Enter is not taken for the key being set, and one pressed later is', async () => {
  const { page, fixture } = await launchGo('book');
  try {
    const input = page.locator('#palette-record');
    await openPalette(page);
    await page.locator(FIELD).fill('Go to a note or book');
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Control+Enter');
    await page.waitForTimeout(400);
    await expect(input).toHaveCount(1);
    await expect(input).toHaveValue('');
    await expect(page.locator('#palette-warns')).toHaveText('');
    await page.keyboard.press('Control+Enter');
    await expect.poll(async () => (await input.count()) === 0 || (await input.inputValue()) !== '').toBe(true);
    await expect(page.locator(PALETTE)).toHaveCount(1);
  } finally {
    await fixture.close();
  }
});


import { test, expect } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { GO, GO_CHOSEN, GO_FIELD, goClosed, goRows, launchGo, openGo } from '../support/go-to.mjs';
import { answers, EDITOR, editAt, holding, LAMPS, onDisk, openNote, PAGE, placeButton, release, row } from '../support/notes-vault.mjs';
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

test('in a book: what is typed from the Enter on is in the new note, whole, and the words chosen in the chapter stay', async () => {
  const { page, app, library, fixture } = await launchGo('book');
  try {
    const before = await chapter(page);
    for (const [name, key] of [['Ebb', 'Shift+Enter'], ['Flow', 'Enter']]) {
      await choose(page, FIRST, 4, 11);
      await openGo(page, name);
      await expect(page.locator(GO_CHOSEN)).toHaveText(new RegExp(`^Make a new note called “${name}”`));
      await kept(app, async () => {
        await page.waitForTimeout(350); // the reads the dialog itself makes are done
        await makeAndType(page, key, `She ran <${name}>`);
        await page.waitForTimeout(300); // an Enter now is the writer's, not the first one pressed twice
        await page.keyboard.press('Enter');
        await page.keyboard.type('& home', { delay: 30 });
        expect(await chapter(page), name).toEqual(before);
      });
      await expect(page.locator(`${BESIDE} .hoard-wiki-title`)).toHaveText(name);
      await expect(page.locator(`${BESIDE} .cm-content`)).toBeFocused();
      await page.keyboard.type(' again');
      await expect.poll(() => existsSync(path.join(library, 'inbox', `${name}.html`)) && onDisk(library, `inbox/${name}.html`))
        .toContain(`<p>She ran &lt;${name}></p>\n<p>&amp; home again</p>`);
      expect(await chapter(page), name).toEqual(before);
    }
  } finally {
    await fixture.close();
  }
});

test('on the Notes screen and from the shelf: the letters are in the new note, and the note it was made from is as it was', async () => {
  const { page, app, library, fixture } = await launchGo('notes');
  try {
    const from = onDisk(library, LAMPS);
    await openNote(page, 'Lamp keepers', 'Lore', 'Coast');
    await editAt(page, 'Two keepers');
    await page.keyboard.press('Shift+Home');
    await openGo(page, 'Ebb');
    await kept(app, () => makeAndType(page, 'Shift+Enter', 'She ran'));
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type(' on');
    await expect.poll(() => existsSync(path.join(library, 'inbox/Ebb.html')) && onDisk(library, 'inbox/Ebb.html')).toContain('<p>She ran on</p>');
    expect(onDisk(library, LAMPS)).toBe(from);
    await placeButton(page, 'books').click();
    await openGo(page, 'Flow');
    await kept(app, () => makeAndType(page, 'Enter', 'She ran'));
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type(' on');
    await expect.poll(() => existsSync(path.join(library, 'inbox/Flow.html')) && onDisk(library, 'inbox/Flow.html')).toContain('<p>She ran on</p>');
  } finally {
    await fixture.close();
  }
});

test('a word being composed as the new note shows is not broken: it is in the note once it is done', async () => {
  const { page, app, fixture } = await launchGo('book');
  try {
    const before = await chapter(page);
    await choose(page, FIRST, 4, 11);
    await openGo(page, 'Ebb');
    const cdp = await page.context().newCDPSession(page);
    const compose = (text) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    await kept(app, async () => {
      await makeAndType(page, 'Shift+Enter', 'a ');
      await compose('so');
    });
    await expect(page.locator(`${BESIDE} .hoard-wiki-title`)).toHaveText('Ebb');
    await page.waitForTimeout(300);
    await compose('soo');
    await cdp.send('Input.insertText', { text: 'soon' });
    await expect(page.locator(`${BESIDE} .cm-content`)).toBeFocused();
    await page.keyboard.type('er');
    await expect.poll(async () => (await lines(page, BESIDE)).at(-1)).toBe('a sooner');
    expect(await chapter(page)).toEqual(before);
  } finally {
    await fixture.close();
  }
});

test('a note that does not show gives the keyboard and the words chosen back, and says why, with what was typed since', async () => {
  const { page, app, fixture } = await launchGo('book');
  try {
    const before = await chapter(page);
    await choose(page, FIRST, 4, 11);
    await openGo(page, 'lamp keepers');
    await expect(page.locator(TELL)).toBeHidden();
    await answers(app, { 'pages.read': 'fail late' });
    await makeAndType(page, 'Shift+Enter', 'She ran');
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await release(app);
    await expect(page.locator(HINT)).toContainText('the disk could not be reached');
    await expect(page.locator(HINT)).toContainText('She ran');
    expect(await chosenWords(page)).toBe('harbour');
    expect(await chapter(page)).toEqual(before);
    await page.keyboard.type('Z');
    await expect(page.locator(FIRST).first()).toHaveText('The Z floods twice a day.');
  } finally {
    await fixture.close();
  }
});

test('a note that is slow to show is said to be, and what is typed meanwhile is still its own', async () => {
  const { page, app, fixture } = await launchGo('book');
  try {
    const before = await chapter(page);
    await choose(page, FIRST, 4, 11);
    await openGo(page, 'Ebb');
    await bothRead(page);
    await kept(app, async () => {
      await makeAndType(page, 'Shift+Enter', 'She');
      await expect(page.locator(HINT)).toHaveText('The note is taking a while to show. What you type goes in it.', { timeout: 6000 });
      await page.keyboard.type(' ran');
    });
    await expect.poll(async () => (await lines(page, BESIDE)).at(-1)).toBe('She ran');
    expect(await chapter(page)).toEqual(before);
  } finally {
    await fixture.close();
  }
});

test('a second quick Shift+Enter does nothing, on the row that makes a note and on a note\'s; one pressed later is the writer\'s', async () => {
  const { page, app, fixture } = await launchGo('book');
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
    // on Close, which a touch screen has, and a small window, too
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setMinimumSize(300, 300); w.setContentSize(620, 700); });
    await choose(page, FIRST, 4, 11);
    await openGo(page, 'Ebb');
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator(`${GO} .m-cancel`)).toBeFocused();
    await twice('Enter', 'Shift+Enter');
    await goClosed(page);
    expect(await chapter(page), 'Close').toEqual(before);
    await page.waitForTimeout(400);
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

test('while either is being read the dialog says so, and a note waits for both: one that is a book\'s name, or an old name, is not made', async () => {
  const vault = await launchGo('notes');
  const { page, app, library, fixture } = vault;
  try {
    const before = inbox(library);
    await openGo(page, 'zzz');
    await expect(page.locator(TELL)).toHaveText('No note or book has those letters. Try fewer, or make a note.');
    await page.keyboard.press('Escape');
    await page.evaluate(async () => { const { id } = await neo.createBook({ title: 'Crossing', author: 'X' }); library.shelves[0].bookIds.push(id); await writeLibrary(); });
    for (const key of ['Enter', 'Shift+Enter']) {
      if (key === 'Shift+Enter') await page.evaluate(async () => { const { id } = await neo.createBook({ title: 'Passage', author: 'X' }); library.shelves[0].bookIds.push(id); await writeLibrary(); });
      const name = key === 'Enter' ? 'Crossing' : 'Passage';
      await books(vault, 'hold');
      await openGo(page, name);
      await expect(page.locator(TELL)).toHaveText('Reading the notes and books…');
      await page.keyboard.press(key);
      await expect(page.locator('#go-why')).toHaveText('The note is made as soon as the notes and books are read. What you type goes in it.');
      await page.waitForTimeout(300);
      await expect(page.locator(GO)).toHaveCount(1);
      await books(vault, 'real');
      await release(app);
      await expect(page.locator(GO_CHOSEN)).toHaveText(new RegExp(`^${name}`));
      await expect(page.locator('#go-why')).toHaveText(`There is a book called “${name}”. Enter opens it.`);
      expect((await goRows(page)).filter((row) => row.startsWith('Make'))).toEqual([]);
      await page.keyboard.press('Escape');
    }
    // the notes, with an old name; and the twin, a name that is free
    await openGo(page, 'Low water times');
    await expect(page.locator(TELL)).toBeHidden();
    await page.keyboard.press('Shift+Enter');
    await expect(page.locator(GO_CHOSEN)).toHaveText(/^Low water times/);
    await expect(page.locator('#go-why')).toHaveText('“Low water times” is an old name of Tide tables. Enter opens it.');
    await page.keyboard.press('Escape');
    await answers(app, { 'pages.names': 'hold' });
    await openGo(page, 'Ebb');
    await expect(page.locator(TELL)).toHaveText('Reading the notes and books…');
    await page.keyboard.press('Enter');
    await answers(app, {});
    await release(app);
    await goClosed(page);
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Ebb');
    expect(inbox(library)).toEqual(before);
  } finally {
    await fixture.close();
  }
});

test('a note that waits is let go of by a letter of its name taken away, by another row chosen, and by a read that fails; none is made', async () => {
  const vault = await launchGo('notes');
  const { page, app, library, fixture } = vault;
  try {
    const before = inbox(library);
    await openGo(page, 'x');
    await page.keyboard.press('Escape');
    for (const [how, letGo] of [['a letter less', () => page.keyboard.press('Backspace')], ['another row', () => page.keyboard.press('ArrowUp')], ['a failure', null]]) {
      await books(vault, letGo ? 'hold' : 'fail');
      await openGo(page, 'lam');
      await page.keyboard.press('Shift+Enter');
      if (letGo) await expect(page.locator('#go-why'), how).toHaveText('The note is made as soon as the notes and books are read. What you type goes in it.');
      await letGo?.();
      await books(vault, 'real');
      if (letGo) await release(app);
      else await expect(page.locator('#go-why')).toHaveText('No note can be made till the books are read.');
      if (letGo) await expect(page.locator(TELL), how).toBeHidden();
      await page.waitForTimeout(400);
      await expect(page.locator(GO), how).toHaveCount(1);
      await expect(page.locator(GO_FIELD)).toBeFocused();
      await page.keyboard.press('Escape');
    }
    expect(inbox(library)).toEqual(before);
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('');
  } finally {
    await fixture.close();
  }
});

test('a note renamed in the list while another is in sight keeps its place in what was used lately', async () => {
  const { page, fixture } = await launchGo('notes');
  try {
    await openNote(page, 'The old wall', 'Lore');
    await openNote(page, 'Lamp keepers', 'Coast');
    await openNote(page, 'Tide tables');
    await openNote(page, 'Low Water', 'Projects');
    await row(page, 'Lamp keepers').focus();
    await page.keyboard.press('F2');
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Keepers');
    await page.keyboard.press('Enter');
    await expect(row(page, 'Keepers')).toHaveCount(1);
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Low Water');
    await openGo(page);
    await expect.poll(async () => (await goRows(page)).slice(0, 3)).toEqual(['Tide tables | Lore / Coast', 'Keepers | Lore / Coast', 'The old wall | Lore']);
  } finally {
    await fixture.close();
  }
});

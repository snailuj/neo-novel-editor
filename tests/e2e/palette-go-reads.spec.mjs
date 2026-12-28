import { test, expect } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GO, GO_CHOSEN, GO_FIELD, goClosed, goRows, goTo, launchGo, openGo } from '../support/go-to.mjs';
import { answers, holding, note, PAGE, release } from '../support/notes-vault.mjs';

// Rules for how "Go to a note or book" (src/palette/go-to.ts) has the names it lists:
// - letters typed before they are there count, and an Enter then waits for them: it opens the best
//   match, and never makes a note;
// - a read that is slow or fails is said, with a way to try again, and what the other read gave can be
//   gone to meanwhile; no note is made while the notes are not known;
// - the names from last time are there at once, and what is new since joins them with the same row chosen;
// - with three thousand notes each key is answered in under 50 ms of work.

const TITLE = `${PAGE} .hoard-wiki-title`;
const TELL = `${GO} .go-tell p`;
const AGAIN = `${GO} .go-tell button`;
const names = (how) => ({ 'pages.names': how });
/** What becomes of the call for the books from now on. */
const booksAnswer = ({ app }, how) => app.evaluate(({ ipcMain }, how) => {
  const real = (globalThis.__books ??= ipcMain._invokeHandlers.get('library:listBooks'));
  ipcMain._invokeHandlers.set('library:listBooks', { fail: () => { throw new Error('the disk could not be reached'); }, none: () => [], real }[how]);
}, how);
const inbox = (library) => (existsSync(path.join(library, 'inbox')) ? readdirSync(path.join(library, 'inbox')) : []);
/** Opened with no rows to wait for. */
const openBare = async (page) => { await page.keyboard.press('Control+o'); await expect(page.locator(GO_FIELD)).toBeFocused(); };

test('letters and an Enter before the names are there: the best match opens once they are, and no note is ever made so', async () => {
  const { page, app, library, fixture } = await launchGo('notes');
  try {
    const before = inbox(library);
    await answers(app, names('hold'));
    await openBare(page);
    await expect(page.locator(TELL)).toHaveText('Reading the notes and books…');
    await expect(page.locator(`${GO} .palette-row`)).toHaveCount(0);
    await page.keyboard.type('lamp keep');
    await page.keyboard.press('Enter');
    await expect(page.locator('#go-why')).toHaveText('The best match opens as soon as the list is here.');
    await expect(page.locator(GO)).toHaveCount(1);
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await release(app);
    await goClosed(page);
    await expect(page.locator(TITLE)).toHaveText('Lamp keepers');

    // the rest from a window that has no names yet
    const anew = async () => {
      await page.reload();
      await answers(app, names('hold'));
      await page.waitForFunction(() => !!window.hoard && !!library);
      await openBare(page);
    };
    // letters that no name has: the row that makes a note is there, and waits to be chosen
    await anew();
    await page.keyboard.type('zzz');
    await page.keyboard.press('Enter');
    await release(app);
    await expect(page.locator(GO_CHOSEN)).toHaveText(/^Make a new note called “zzz”/);
    await page.waitForTimeout(300);
    await expect(page.locator(GO)).toHaveCount(1);
    // a letter typed after the Enter lets go of it, and Shift+Enter does nothing and says why
    await anew();
    await page.keyboard.type('lam');
    await page.keyboard.press('Shift+Enter');
    await expect(page.locator('#go-why')).toHaveText('The note is made as soon as the notes and books are read. What you type goes in it.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('p');
    await expect(page.locator('#go-why')).toHaveText('');
    await release(app);
    await expect(page.locator(GO_CHOSEN)).toHaveText(/^Lamp keepers/);
    await page.waitForTimeout(300);
    await expect(page.locator(GO)).toHaveCount(1);
    await expect(page.locator(TITLE)).toHaveText('');
    expect(inbox(library)).toEqual(before);
  } finally {
    await fixture.close();
  }
});

test('notes that do not load, or are slow to, are said to be, with a way to try again; the books can be gone to meanwhile, and no note is made', async () => {
  const vault = await launchGo('notes');
  const { page, app, fixture } = vault;
  try {
    await answers(app, names('fail'));
    await openBare(page);
    await expect(page.locator(TELL)).toHaveText('The notes did not load: the disk could not be reached.');
    await expect(page.locator(TELL)).toHaveAttribute('role', 'alert');
    expect(await goRows(page)).toEqual(['Low Water | Book, on Synthetic shelf', 'Harbour lights | Book, on Synthetic shelf']);
    await page.keyboard.type('zzz');
    await expect(page.locator(`${GO} .palette-row`)).toHaveCount(0);
    await expect(page.locator(TELL), 'and not that no note has the letters').toHaveText('The notes did not load: the disk could not be reached.');
    for (const key of ['Enter', 'Shift+Enter']) await page.keyboard.press(key);
    await expect(page.locator('#go-why')).toHaveText('No note can be made till the notes are read.');
    await expect(page.locator(GO)).toHaveCount(1);
    // the same again by the button, by the keyboard, and then it loads
    await page.keyboard.press('Tab');
    await expect(page.locator(AGAIN)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator(TELL)).toHaveText('The notes did not load: the disk could not be reached.');
    await answers(app, {});
    await page.locator(AGAIN).click();
    await expect(page.locator(TELL)).toHaveText('No note or book has those letters. Try fewer, or make a note.');
    await expect(page.locator(AGAIN)).toBeHidden();
    await expect(page.locator(GO_FIELD)).toBeFocused();
    await page.locator(GO_FIELD).fill('lamp');
    await expect(page.locator(GO_CHOSEN)).toHaveText(/^Lamp keepers/);
    await page.keyboard.press('Escape');

    await page.reload();
    await answers(app, names('hang'));
    await page.waitForFunction(() => !!window.hoard && !!library);
    await openBare(page);
    await expect(page.locator(TELL)).toHaveText('Reading the notes and books…');
    await expect(page.locator(TELL)).toHaveText('Reading the notes is taking a while.', { timeout: 5000 });
    await expect(page.locator(TELL)).toHaveAttribute('role', 'status');
    await answers(app, {});
    await page.locator(AGAIN).click();
    await expect(page.locator(`${GO} .go-tell`)).toBeHidden();
    expect(await goRows(page)).toContain('Lamp keepers | Lore / Coast');
    await page.keyboard.press('Escape');

    // the books, too, and a library that answers with none though its shelves hold some
    for (const [how, why] of [['fail', 'the disk could not be reached'], ['none', 'the library could not be read']]) {
      await booksAnswer(vault, how);
      await openBare(page);
      await expect(page.locator(TELL)).toHaveText(`The books did not load: ${why}.`);
      expect(await goRows(page), 'the books of last time are there').toContain('Harbour lights | Book, on Synthetic shelf');
      await page.keyboard.press('Escape');
    }
    await booksAnswer(vault, 'real');
  } finally {
    await fixture.close();
  }
});

test('the names from last time are there at once, and a note made meanwhile joins them with the same row chosen', async () => {
  const { page, app, library, fixture } = await launchGo('notes');
  try {
    await openGo(page, 'lamp');
    await page.keyboard.press('Escape');
    await answers(app, names('hang'));
    await openBare(page);
    expect(await goRows(page), 'with the call never answered').toContain('Lamp keepers | Lore / Coast');
    await page.keyboard.type('old wall');
    await page.keyboard.press('Enter');
    await expect(page.locator(TITLE)).toHaveText('The old wall');
    await answers(app, {});

    // made by another program, which the notes find a moment after they have answered
    await writeFile(path.join(library, 'lore', 'Barge.html'), note('Barge', '<p>Flat, and slow.</p>'));
    await openGo(page, 'b');
    expect(await goRows(page)).not.toContain('Barge | Lore');
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => goRows(page)).toContain('Barge | Lore');
    await expect(page.locator(GO_CHOSEN)).toHaveText('Bell Lore / Coast');
  } finally {
    await fixture.close();
  }
});

test('a book that is no longer there says so in words, and the shelf shows', async () => {
  const { page, library, other, fixture } = await launchGo('shelf');
  try {
    await openGo(page, 'harbour li');
    await rename(path.join(library, other), path.join(library, 'gone'));
    await page.keyboard.press('Enter');
    await expect(page.locator('#hint')).toHaveText('Go to a note or book did not work: the book could not be read. Try again.');
    await goTo(page, 'low water');
    await expect(page.locator('#chapters')).toContainText('The harbour floods twice a day.');
  } finally {
    await fixture.close();
  }
});

test('with three thousand notes each key is answered in under 50 ms of work, and the list is there at once the second time', async () => {
  const words = ['Harbour', 'Lantern', 'Tide', 'Rope', 'Gull', 'Weather', 'Keeper', 'Bell', 'Chain', 'Ferry'];
  const many = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => {
    const title = `${words[i % 10]} ${words[Math.floor(i / 10) % 10]} and the ${words[Math.floor(i / 100) % 10]} ${i}`;
    return [`lore/${words[i % 7]}/${title}.html`, note(title, '<p>Short.</p>').replace('</title>', `</title>\n<meta name="aliases" content="Old ${words[(i + 3) % 10]} ${i}">`)];
  }));
  const { page, fixture } = await launchGo('notes', { notes: many });
  try {
    await openBare(page);
    await expect(page.locator(`${GO} .palette-row`)).toHaveCount(20, { timeout: 30_000 });
    await page.keyboard.press('Escape');
    await openGo(page);
    /** What a key does, and the drawing of it, timed in the page; the letter goes the way a typed one does.
        The best of three rounds is the work: another program having the processor adds to one of them, not to all. */
    const took = await page.evaluate((field) => {
      const input = document.querySelector(field);
      const key = (inputType, data) => {
        const start = performance.now();
        input.dispatchEvent(new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true }));
        document.querySelector('#go-to').getBoundingClientRect();
        return performance.now() - start;
      };
      const all = {};
      const best = (name, ms) => { all[name] = Math.min(ms, all[name] ?? Infinity); };
      for (const typed of Array(3).fill(['harbour bell', 'the 2', 'hbr 12', 'zzz']).flat()) {
        for (const letter of typed) best(`${input.value}${letter}`, key('insertText', letter));
        while (input.value) best(`${input.value} less one`, key('deleteContentBackward', null));
      }
      return all;
    }, GO_FIELD);
    const [[slowest, ms]] = Object.entries(took).sort((a, b) => b[1] - a[1]);
    console.log(JSON.stringify({ event: 'go-to.keys', keys: Object.keys(took).length, slowest, ms: Math.round(ms) }));
    expect(ms, `"${slowest}"`).toBeLessThan(50);
    await page.keyboard.type('rope gull 243');
    await expect(page.locator(GO_CHOSEN)).toHaveText('Rope Gull and the Tide 243 Lore / Weather');
  } finally {
    await fixture.close();
  }
});

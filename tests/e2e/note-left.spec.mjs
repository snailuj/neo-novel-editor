import { test, expect } from '@playwright/test';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { goClosed, launchGo, openGo } from '../support/go-to.mjs';
import { answers, editAt, holding, launchVault, note, onDisk, openNote, PAGE, release, row } from '../support/notes-vault.mjs';
import { run } from '../support/palette.mjs';
import { LINKED, way } from '../support/unwritten.mjs';

// Rule: a writer who goes to another page, by whatever way, while a new note is awaited has gone from
// that note at once. What they typed till then is in a note of its own; no letter after is in it, or in
// the page left; and the keyboard is on the page asked for. Real keys, and the files read after.

const NOTES = { ...LINKED, 'lore/Alder.html': note('Alder', '<p>First alder line.</p>'), 'lore/Birch.html': note('Birch', '<p>First birch line.</p>') };
const FIELD = '.typed-ahead';
const HINT = '#hint:not([hidden])';
const TITLE = `${PAGE} .hoard-wiki-title`;
const inbox = (library) => { try { return readdirSync(path.join(library, 'inbox')).sort(); } catch { return []; } };
const newNote = (page) => page.locator('#notes-list').getByRole('button', { name: 'New note', exact: true });
const every = (library) => readdirSync(library, { recursive: true }).filter((id) => id.endsWith('.html')).map((id) => onDisk(library, id.split(path.sep).join('/'))).join('');
const goTo = async (page, name) => {
  await openGo(page, name);
  await expect(page.locator('#go-to .go-tell p')).not.toHaveText(/^Reading/);
  await page.keyboard.press('Enter');
};

/** Every way of going, the title there then is, and whether it is gone by keys, so that the title has the keyboard. */
const WAYS = {
  'Ctrl+O': [(page) => goTo(page, 'Ferry Tolls'), 'Ferry Tolls', true],
  'Ctrl+O, to the note they were in': [(page) => goTo(page, 'Alder'), 'Alder', true],
  'the command for names not written yet': [(page) => run(page, 'Show names not written yet'), /^Not written yet/, true],
  'Alt+Left': [(page) => page.keyboard.press('Alt+ArrowLeft'), 'Birch', true],
  'the Back button': [(page) => page.locator(`${PAGE} .hoard-wiki-back`).click(), 'Birch', false],
  'the row for names not written yet': [(page) => way(page).click(), /^Not written yet/, false],
  'the row for the front page': [(page) => page.locator('#notes-list').getByRole('button', { name: 'Recently changed', exact: true }).click(), '', false],
  'a note in the list': [(page) => row(page, 'Birch').click(), 'Birch', false],
};
/** What is slow: the list a new note asks for first, or the save of the note it is asked for from. */
for (const slow of ['pages.list', 'pages.edit']) {
  test(`gone to another page while a new note waits for ${slow}: its words are in a note, no letter after is, and the page has the keyboard`, async () => {
    test.setTimeout(100_000);
    const { page, app, library, fixture } = await launchVault({ notes: NOTES });
    try {
      let n = 0;
      for (const [name, [go, there, byKeys]] of Object.entries(WAYS)) {
        const [mine, late] = [`mine${++n}x`, `late${n}x`];
        await openNote(page, 'Birch', 'Lore');
        await openNote(page, 'Alder', 'Lore');
        await editAt(page, 'First alder');
        await page.waitForTimeout(1500); // it reads the notes to link to once more
        const before = inbox(library);
        await answers(app, { [slow]: 'hold' });
        await page.keyboard.type(` old${n}`);
        await newNote(page).click();
        await page.keyboard.type(mine);
        await expect(page.locator(FIELD), name).toBeFocused();
        await expect.poll(() => holding(app)).toBeGreaterThan(0);
        await go(page);
        await page.keyboard.type(late);
        await expect(page.locator(FIELD), name).toHaveCount(0);
        await answers(app, {});
        await release(app);
        await expect(page.locator(TITLE), name).toHaveText(there);
        await expect.poll(() => inbox(library).filter((file) => !before.includes(file))).toEqual([`${mine}.html`]);
        await expect(page.locator(HINT)).toHaveText(`What you typed is in a new note, “${mine}”, in inbox.`);
        await page.waitForTimeout(500);
        await expect(page.locator(TITLE)).toHaveText(there);
        // one pressed has it where a press leaves it (app/startup.js)
        if (byKeys) await expect(page.locator(TITLE)).toBeFocused();
        else await expect(page.locator('body')).not.toBeFocused();
        expect(every(library)).not.toContain(late);
        expect(onDisk(library, 'lore/Alder.html')).toContain(`old${n}`);
        if (byKeys && name !== 'Alt+Left' && there !== 'Alder') {
          await page.keyboard.press('Alt+ArrowLeft');
          await expect(page.locator(TITLE)).toHaveText('Alder');
        }
      }
    } finally {
      await fixture.close();
    }
  });
}

for (const [name, [go, there]] of Object.entries(WAYS).filter(([, [, , byKeys]]) => byKeys)) {
  test(`gone by ${name} while two new notes are awaited: each has its own words, and neither a letter after`, async () => {
    const { page, app, library, fixture } = await launchVault({ notes: NOTES });
    try {
      await openNote(page, 'Birch', 'Lore');
      await openNote(page, 'Alder', 'Lore');
      await editAt(page, 'First alder');
      await page.waitForTimeout(1500); // it reads the notes to link to once more
      await answers(app, { 'pages.list': 'hold', 'pages.edit': 'hold' });
      await page.keyboard.type(' old');
      await newNote(page).click();
      await page.keyboard.type('mine');
      await openGo(page, 'Second');
      await expect(page.locator('#go-to .go-tell p')).not.toHaveText(/^Reading/);
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('other');
      await expect(page.locator(FIELD)).toHaveCount(1);
      await expect(page.locator(FIELD)).toBeFocused();
      await go(page);
      await page.keyboard.type('q9late');
      await expect(page.locator(FIELD)).toHaveCount(0);
      await answers(app, {});
      await release(app);
      await expect(page.locator(TITLE)).toHaveText(there);
      await expect.poll(() => inbox(library)).toEqual(['Second.html', 'mine.html']);
      expect(onDisk(library, 'inbox/Second.html')).toContain('<p>other</p>');
      await page.waitForTimeout(500);
      await expect(page.locator(TITLE)).toBeFocused();
      expect(every(library)).not.toContain('q9late');
      expect(onDisk(library, 'lore/Alder.html')).toContain('old');
    } finally {
      await fixture.close();
    }
  });
}

test('a book gone to by Ctrl+O while a new note is awaited has the keyboard where it has it with none awaited', async () => {
  test.setTimeout(100_000);
  const vault = await launchGo('book');
  const { page, app, library, fixture } = vault;
  try {
    const where = () => page.evaluate(() => { const el = document.activeElement; return `${el.localName}#${el.id}.${el.className}`; });
    const places = [];
    // once round first, for a book opened again goes to where the writer was in it
    for (const waits of [false, false, true].flatMap((is) => [is, is, is])) {
      const book = places.length % 3 === 1 ? 'Harbour lights' : 'Low Water';
      const chapter = page.locator('#chapters .chapter-body p').first();
      await chapter.click();
      await page.keyboard.press('End');
      const name = `Ebb ${places.length}`;
      if (waits) {
        await openGo(page, name);
        await expect(page.locator('#go-to .go-tell p')).not.toHaveText(/^Reading/);
        await answers(app, { 'pages.list': 'hold' });
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('mine');
        await expect(page.locator(FIELD)).toBeFocused();
      }
      await goTo(page, book);
      await goClosed(page);
      await expect(page.locator(FIELD)).toHaveCount(0);
      await expect(page.locator('#chapters .chapter-body')).toContainText(book === 'Low Water' ? 'harbour' : 'Lamps');
      await page.waitForTimeout(400);
      places.push(await where());
      if (waits) {
        await answers(app, {});
        await release(app);
        await expect.poll(() => { try { return onDisk(library, `inbox/${name}.html`); } catch { return ''; } }).toContain('<p>mine</p>');
      }
      expect(await where()).toBe(places.at(-1));
    }
    expect(places.slice(6)).toEqual(places.slice(3, 6));
  } finally {
    await fixture.close();
  }
});

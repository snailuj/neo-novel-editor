import { test, expect } from '@playwright/test';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { seedBook } from '../support/electron-profile.mjs';
import { columnSettled } from '../support/library-pages.mjs';
import { ADA, EDITOR, PAGE, VAULT, answers, editAt, holding, launchVault, note, onDisk, openNote, placeButton, release, row, showing } from '../support/notes-vault.mjs';

// The window that turns a page into a book (src/hoard/book/window.ts), with a real pointer and real
// keys. Rules: the book holds the words of the ticked chapters and no others, the page's file never
// changes, and a book is made once or not at all; whatever stops it is said in the window, with
// every choice kept; while the window is up the keyboard stays in it, and goes back after.

const ROAD = 'writing/The Salt Road.html';
const ROAD_HTML = `<!doctype html>
<meta charset="utf-8">
<title>The Salt Road</title>
<meta name="project" content="salt-road">
<body>
<h1>The Salt Road</h1>
<h2>Act I: The Harbour</h2>
<h3>Nine crates of salt</h3>
<h4>Dawn, the quay</h4>
<p>The boat came in low, with <a href="../lore/Coast/Tide%20tables.html">nine crates</a> where the letter had said ten.</p>
<p>Wen counted them <em>twice</em> from the wall.</p>
<h3>The chandler’s daughter</h3>
<p>She sold rope by the fathom and gossip by the yard.</p>
<ul>
<li>Two coils of tarred line</li>
<li>One lamp, dented</li>
</ul>
<h2>Act II: Inland</h2>
<p>The road went up from here.</p>
<h3>Paying the toll</h3>
<p>The toll was one crate, or the truth.</p>
<h3>The dry well</h3>
<table><tr><td>Day</td><td>Water</td></tr></table>
<h2>Old drafts</h2>
<h3>Two letters home</h3>
<p>Dear sister, the salt is dry.</p>
</body>
`;
const NOTES = {
  ...VAULT,
  [ROAD]: ROAD_HTML,
  'projects/salt-road-(project).html': note('salt-road-(project)', '<p>All about the road.</p>'),
};

const dialog = (page) => page.getByRole('dialog', { name: 'Turn page into book' });
const box = (page, name) => dialog(page).getByRole('checkbox', { name });
const makeButton = (page) => dialog(page).getByRole('button', { name: /^(Make the book|Making the book…)$/ });
const total = (page) => dialog(page).getByRole('status');
const alert = (page) => dialog(page).getByRole('alert');
const became = (page) => page.locator('.hoard-book-became');
const beside = (page) => page.locator(`${PAGE} .hoard-note-beside`);
const actions = (page) => page.locator(PAGE).getByRole('button', { name: 'Page actions' });

/** The page's menu, and the window from it. `level`: the heading a new chapter starts at, chosen in it. */
async function openWindow(page, { level = '' } = {}) {
  await actions(page).click();
  await page.getByRole('menuitem', { name: 'Turn into book…' }).click();
  await expect(dialog(page)).toBeVisible();
  if (level) await dialog(page).getByLabel(`Heading ${level}`).click();
}
/** A press where a control is, whether or not it answers one. */
const press = (locator) => locator.click({ force: true });
const command = (app, name = 'turn-into-book') => app.evaluate(({ BrowserWindow }, name) => {
  BrowserWindow.getAllWindows()[0].webContents.send('menu', { type: 'plugin-command', plugin: 'hoard', command: name });
}, name);

/** The books on disk that were made from a page, each with its chapters as they are in their files. */
const madeBooks = (library) => readdirSync(library).filter((name) => existsSync(path.join(library, name, 'book.json'))).map((folder) => {
  const meta = JSON.parse(readFileSync(path.join(library, folder, 'book.json'), 'utf8'));
  return { ...meta, folder, chapters: meta.chapterOrder.map((id) => readFileSync(path.join(library, folder, 'chapters', `${id}.html`), 'utf8')) };
}).filter((meta) => meta.madeFrom).toSorted((a, b) => (a.created < b.created ? -1 : 1));
const shelves = (library) => JSON.parse(readFileSync(path.join(library, 'library.json'), 'utf8')).shelves;
const errorLog = (library) => readFileSync(path.join(library, 'neo-errors.log'), 'utf8');

/** One of NEO's own channels made to fail, or, with null, put back. */
const breakChannel = (app, channel, message) => app.evaluate(({ ipcMain }, [channel, message]) => {
  const handlers = ipcMain._invokeHandlers;
  const real = (globalThis.__channels ??= new Map());
  if (!real.has(channel)) real.set(channel, handlers.get(channel));
  handlers.set(channel, message === null ? real.get(channel) : async () => { throw new Error(message); });
}, [channel, message]);

/** NEO on the Notes screen with the page open. `changed`: the test itself changes the page's file. */
async function onRoad(run, { changed = false, road = ROAD_HTML, ...options } = {}) {
  const vault = await launchVault({ notes: { ...NOTES, [ROAD]: road }, ...options });
  try {
    await expect.poll(() => showing(vault.page)).toBe('notes');
    await openNote(vault.page, 'The Salt Road', 'Writing');
    await run(vault);
    // whatever happened, the page is as it was
    if (!changed) expect(onDisk(vault.library, ROAD)).toBe(road);
  } finally {
    await vault.fixture.close();
  }
}

test('a page on the Notes screen becomes a book of its ticked chapters, open to write in, and the page says so', async () => {
  await onRoad(async ({ page, library }) => {
    await expect(became(page)).toBeHidden();
    await openWindow(page);
    await expect(dialog(page).getByLabel('Book title')).toHaveValue('The Salt Road');
    await expect(dialog(page).getByLabel('Book title')).toBeFocused();
    await dialog(page).getByLabel('Heading 3 (5)').click();
    await expect(total(page)).toHaveText('5 chapters in 3 parts, 60 words.1 chapter stays on the page only.');
    await box(page, /^Two letters home/).click();
    await expect(total(page)).toHaveText('4 chapters in 2 parts, 54 words.2 chapters stay on the page only.');
    await dialog(page).getByLabel('Book title').fill('  Salt  ');
    await makeButton(page).click();

    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => showing(page)).toBe('book');
    const [book, ...others] = madeBooks(library);
    expect(others).toEqual([]);
    expect(book).toMatchObject({ title: 'Salt', author: 'Test author', madeFrom: ROAD, hub: 'projects/salt-road-(project).html', tabNames: { notes: 'Notes', outline: 'Outline' } });
    expect(book.chapterOrder.map((id) => [book.chapterKinds[id] ?? 'chapter', book.chapterTitles[id] ?? ''])).toEqual([
      ['part', ''], ['chapter', 'Nine crates of salt'], ['chapter', 'The chandler’s daughter'], ['part', ''], ['unnumbered', ''], ['chapter', 'Paying the toll'],
    ]);
    // every word of the ticked chapters as the page has it, in its order, and not one more; the flag
    // is where a smaller heading was
    expect(book.chapters.map((html) => html.replaceAll('</p>', '\n').replace(/<[^>]+>/g, '').trim())).toEqual([
      'Act I: The Harbour',
      '\u2691The boat came in low, with nine crates where the letter had said ten.\nWen counted them twice from the wall.',
      'She sold rope by the fathom and gossip by the yard.\n• Two coils of tarred line\n• One lamp, dented',
      'Act II: Inland',
      'The road went up from here.',
      'The toll was one crate, or the truth.',
    ]);
    expect(book.chapters[1]).toContain('Wen counted them <i>twice</i> from the wall.');
    expect(shelves(library)[0].bookIds).toEqual([book.folder]);
    // it is the book that is open, and what is typed goes in it
    await expect(page.locator('#chapters .chapter-body', { hasText: 'The toll was one crate' })).toBeVisible();

    await page.locator('#back-to-shelf').click();
    await expect(page.locator(`#shelves .book[data-book-id="${book.folder}"]`)).toBeVisible();
    await placeButton(page, 'notes').click();
    await expect(became(page)).toContainText('This page became a book, Salt. Changes here don’t reach the book.');
    await became(page).getByRole('button', { name: 'Open the book' }).click();
    await expect.poll(() => showing(page)).toBe('book');
    await expect.poll(() => page.evaluate(() => book.id)).toBe(book.folder);
  });
});

test('from the column beside a book, the command turns the page there into a book and opens it in the other\'s place', async () => {
  const vault = await launchVault({ notes: NOTES });
  const { app, page, library } = vault;
  try {
    const before = await seedBook(page, '<p>A line of the book.</p>');
    await command(app);
    await expect(page.locator('#counters .plugin-status')).toContainText('Open a page from your writing folder first.');
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), ROAD);
    await columnSettled(page);
    await command(app);
    await expect(dialog(page)).toBeVisible();
    await makeButton(page).click();
    await expect(dialog(page)).toHaveCount(0);
    const [book] = madeBooks(library);
    await expect.poll(() => page.evaluate(() => window.book?.id ?? book.id)).toBe(book.folder);
    expect(book.folder).not.toBe(before);
    // the page beside its own book says so, with nothing to press
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), ROAD);
    await columnSettled(page);
    await expect(became(page).getByRole('status')).toHaveText('This page became the book you have open. Changes here don’t reach it.');
    await expect(became(page).getByRole('button')).toHaveCount(0);
    expect(onDisk(library, ROAD)).toBe(ROAD_HTML);
  } finally {
    await vault.fixture.close();
  }
});

const FIVE = '5 chapters in 3 parts, 60 words.1 chapter stays on the page only.';
const FOUR = '4 chapters in 2 parts, 54 words.2 chapters stay on the page only.';
/** What holds the keyboard, by the name it is read out under. */
const focused = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return el.getAttribute('aria-label') ?? (el.labels?.[0] ?? el).textContent.trim();
});
/** A page with this body, which `onRoad` opens as the road. */
const road = (body) => note('The Salt Road', body);

test('the keyboard opens the window, goes round in it alone, and is back where it was once Esc or Cancel closes it', async () => {
  await onRoad(async ({ page, library }) => {
    await actions(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menu')).toBeVisible();
    for (let i = 0; i < 6 && await focused(page) !== 'Turn into book…'; i += 1) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toBeVisible();
    expect(await focused(page)).toBe('Book title');
    // NEO's guess is the level there; the arrow goes to the next
    await page.keyboard.press('Tab');
    expect(await focused(page)).toBe('Heading 2 (3)');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+Tab');

    const stops = [];
    for (let i = 0; i < 12; i += 1) {
      stops.push(await focused(page));
      await page.keyboard.press('Tab');
    }
    // the radios are one stop, and the chapter with a table in it is none
    expect(stops).toEqual(['Book title', 'Heading 3 (5)', 'Part: Act I: The Harbour33 words', 'Nine crates of salt22 words', 'The chandler’s daughter19 words',
      'Part: Act II: Inland13 words', 'Words before the first chapter6 words', 'Paying the toll8 words', 'Part: Old drafts6 words', 'Two letters home6 words', 'Cancel', 'Make the book']
      .map((name) => expect.stringContaining(name.replace(/\d+ words$/, ''))));
    expect(await focused(page)).toBe('Book title');
    await page.keyboard.press('Shift+Tab');
    expect(await focused(page)).toBe('Make the book');

    // each kind of control answers its own keys
    await box(page, /^Nine crates/).focus();
    await page.keyboard.press('Space');
    await expect(box(page, /^Nine crates/)).not.toBeChecked();
    await dialog(page).getByLabel('Heading 3 (5)').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(dialog(page).getByLabel('Heading 2 (3)')).toBeChecked();
    await expect(box(page, /^Act I: The Harbour/)).toBeChecked();

    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(actions(page)).toBeFocused();
    await expect.poll(() => showing(page)).toBe('notes');

    await openWindow(page);
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(actions(page)).toBeFocused();
    expect(madeBooks(library)).toEqual([]);
  });
});

test('the window opened and closed leaves nothing behind it: no words are kept beside the note as typed and not saved', async () => {
  await onRoad(async ({ page }) => {
    const stored = () => page.evaluate(() => JSON.stringify({ ...localStorage }));
    const before = await stored();
    await openWindow(page);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(beside(page)).toBeHidden();
    expect(await stored()).toBe(before);
  });
});

test('a press outside closes a window nothing was changed in, and leaves one with work in it', async () => {
  await onRoad(async ({ page }) => {
    await openWindow(page);
    await page.mouse.click(8, 300);
    await expect(dialog(page)).toHaveCount(0);
    for (const change of [
      () => dialog(page).getByLabel('Book title').press('x'),
      () => box(page, /^Old drafts/).click(),
      () => dialog(page).getByLabel('Heading 4 (1)').click(),
    ]) {
      await openWindow(page);
      await change();
      await page.mouse.click(8, 300);
      await page.waitForTimeout(150);
      await expect(dialog(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toHaveCount(0);
    }
  });
});

test('while the window is up no command of the menu is taken, its own among them', async () => {
  await onRoad(async ({ app, page }) => {
    await openWindow(page);
    await dialog(page).getByLabel('Book title').fill('Kept');
    await command(app);
    for (const type of ['settings', 'help', 'new-book']) await app.evaluate(({ BrowserWindow }, type) => { BrowserWindow.getAllWindows()[0].webContents.send('menu', { type }); }, type);
    await page.waitForTimeout(300);
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(dialog(page).getByLabel('Book title')).toHaveValue('Kept');
    // once it has gone they are taken again
    await page.keyboard.press('Escape');
    await command(app);
    await expect(dialog(page).getByLabel('Book title')).toHaveValue('The Salt Road');
  });
});

test("another window of NEO's keeps this one from coming up under it, and the sync mark's box closes for it", async () => {
  const vault = await launchVault({ notes: NOTES });
  const { app, page } = vault;
  try {
    await seedBook(page, '<p>A line of the book.</p>');
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), ROAD);
    await columnSettled(page);
    const windows = page.locator('.modal-backdrop:visible');
    await page.evaluate(() => { showAbout(); });
    await expect(windows).toHaveCount(1);
    await command(app);
    await page.waitForTimeout(400);
    await expect(taken(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(windows).toHaveCount(0);

    await page.locator('#sync-mark').click();
    await expect(page.locator('#sync-pop')).toBeVisible();
    await command(app);
    await expect(dialog(page).getByLabel('Book title')).toBeFocused();
    await expect(page.locator('#sync-pop')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(taken(page)).toHaveCount(0);
  } finally {
    await vault.close();
  }
});

test('a heading level chosen draws its own list with its own ticks, and chosen again changes nothing', async () => {
  await onRoad(async ({ page }) => {
    await openWindow(page, { level: '3' });
    const names = () => dialog(page).getByRole('listitem').locator('.hoard-book-name').allTextContents();
    await box(page, /^Part: Old drafts/).click();
    await expect(total(page)).toHaveText(FOUR);
    await dialog(page).getByLabel('Heading 3 (5)').click();
    await expect(total(page)).toHaveText(FOUR);
    await dialog(page).getByLabel('Heading 2 (3)').click();
    expect(await names()).toEqual(['Act I: The Harbour', 'Act II: Inland Has a table', 'Old drafts']);
    await expect(total(page)).toHaveText('2 chapters, 46 words.1 chapter stays on the page only.');
    await dialog(page).getByLabel('Heading 3 (5)').click();
    await expect(total(page)).toHaveText(FIVE);
  });
});

test('a part\'s box takes its chapters with it, and says so when only some are in', async () => {
  await onRoad(async ({ page }) => {
    await openWindow(page, { level: '3' });
    const part = box(page, /^Part: Act I: The Harbour/);
    const mixed = () => part.evaluate((node) => node.indeterminate);
    await box(page, /^Nine crates/).click();
    expect(await mixed()).toBe(true);
    await part.click();
    expect(await mixed()).toBe(false);
    await expect(part).toBeChecked();
    await expect(box(page, /^Nine crates/)).toBeChecked();
    await part.click();
    await expect(box(page, /^Nine crates/)).not.toBeChecked();
    await expect(box(page, /^The chandler/)).not.toBeChecked();
    await expect(box(page, /^Paying the toll/)).toBeChecked();
  });
});

const KEPT_OUT = {
  'a table': ['<table><tr><td>Day</td></tr></table>', 'Has a table'],
  'a picture': ['<p><img src="quay.png" alt="The quay"></p>', 'Has a picture'],
  'a suggestion': ['<p>The salt was {++very ++}dry.</p>', 'Has suggestions you haven’t answered'],
  'a fold': ['<details><summary>More</summary><p>Salt.</p></details>', 'Has <details>, which a chapter can’t hold'],
};
test('a chapter with what a book cannot hold says why and cannot be ticked, and the rest can go', async () => {
  const bodies = Object.entries(KEPT_OUT);
  await onRoad(async ({ page, library }) => {
    await openWindow(page);
    for (const [name, [, why]] of bodies) {
      const row = box(page, new RegExp(`^With ${name}`));
      await expect(row).toBeDisabled();
      await expect(row).not.toBeChecked();
      await expect(dialog(page).getByRole('listitem').filter({ hasText: `With ${name}` })).toContainText(why);
      // a press on the row is no press on its box
      await press(dialog(page).getByText(`With ${name}`));
      await expect(row).not.toBeChecked();
    }
    await expect(total(page)).toHaveText('1 chapter, 2 words.4 chapters stay on the page only.');
    await makeButton(page).click();
    await expect.poll(() => showing(page)).toBe('book');
    expect(madeBooks(library).map((book) => Object.values(book.chapterTitles))).toEqual([['Plain']]);
  }, { road: road(`<h2>Plain</h2>\n<p>Dry salt.</p>\n${bodies.map(([name, [html]]) => `<h2>With ${name}</h2>\n${html}`).join('\n')}`) });
});

test('a page with nothing a book can hold says so, and Make the book does nothing', async () => {
  await onRoad(async ({ page, library }) => {
    await openWindow(page);
    await expect(total(page)).toHaveText('Nothing on this page can go in a book.');
    await expect(makeButton(page)).toHaveAttribute('aria-disabled', 'true');
    await press(makeButton(page));
    await page.waitForTimeout(200);
    await expect(dialog(page)).toBeVisible();
    expect(madeBooks(library)).toEqual([]);
  }, { road: road('<table><tr><td>Day</td></tr></table>') });
});

test('with no chapter ticked or no title the window says what is missing, and makes nothing', async () => {
  await onRoad(async ({ page, library }) => {
    await openWindow(page, { level: '3' });
    const title = dialog(page).getByLabel('Book title');
    await title.fill('   ');
    await expect(total(page)).toHaveText('5 chapters in 3 parts, 60 words.Give the book a title to make it.');
    await expect(title).toHaveAttribute('aria-invalid', 'true');
    await press(makeButton(page));
    await expect(title).toBeFocused();
    await title.fill('Salt');
    await expect(title).toHaveAttribute('aria-invalid', 'false');
    for (const part of [/^Part: Act I:/, /^Part: Act II:/, /^Part: Old/]) await box(page, part).click();
    await expect(total(page)).toHaveText('Tick at least one chapter to make a book.');
    await press(makeButton(page));
    await expect(dialog(page)).toBeVisible();
    expect(madeBooks(library)).toEqual([]);
  });
});

test('a page NEO does not read as a browser does is refused whole, with the words it is near', async () => {
  await onRoad(async ({ page, library }) => {
    await openWindow(page);
    await expect(alert(page)).toContainText('NEO can’t read all of this page safely, so it won’t make a book from it.');
    await expect(alert(page)).toContainText('It is near these words: “one two three”');
    await expect(dialog(page).getByRole('button')).toHaveText(['Close']);
    await expect(dialog(page).getByRole('button', { name: 'Close' })).toBeFocused();
    expect(errorLog(library)).toContain('is not read as a browser reads it');
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toHaveCount(0);
    await expect(actions(page)).toBeFocused();
    expect(madeBooks(library)).toEqual([]);
  }, { road: road('<p>one</br>two three</p>') });
});

test('only a note in the writing folder has the menu item, and the command says what to do on any other page', async () => {
  const own = 'writing/A page of blocks.html';
  await onRoad(async ({ app, page }) => {
    const first = 'Open a page from your writing folder first.';
    const items = async () => {
      await actions(page).click();
      const names = await page.getByRole('menuitem').allTextContents();
      await page.keyboard.press('Escape');
      return names;
    };
    expect(await items()).toContain('Turn into book…');
    await openNote(page, 'The old wall', 'Lore');
    expect(await items()).not.toContain('Turn into book…');
    await command(app);
    await expect(page.locator('#notes-status')).toContainText(first);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // one of NEO's own pages in that folder: the command can be asked for, and says why not
    await openNote(page, 'A page of blocks', 'Writing');
    expect(await items()).not.toContain('Turn into book…');
    await command(app);
    await expect(alert(page)).toHaveText('Only an ordinary note can become a book, and this page is not one.');
    await page.keyboard.press('Escape');
    // on the shelf, which has no line to say it on
    await placeButton(page, 'books').click();
    await command(app);
    await expect(alert(page)).toHaveText(first);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
  }, { notes: { ...NOTES, [own]: VAULT[ADA] } });
});

test('words typed a moment ago are in the book, and words that did not save stop the window', async () => {
  await onRoad(async ({ app, page, library }) => {
    await editAt(page, 'said ten');
    await page.keyboard.type(' Or eleven.');
    await answers(app, { 'pages.edit': 'fail' });
    await actions(page).click();
    await page.getByRole('menuitem', { name: 'Turn into book…' }).click();
    await expect(alert(page)).toHaveText('This page has words that aren’t saved yet, so it can’t become a book. Save them first.');
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await expect(page.locator(EDITOR)).toContainText('Or eleven.');
    expect(madeBooks(library)).toEqual([]);

    await answers(app, {});
    await openWindow(page);
    await expect(alert(page)).toHaveText('');
    await makeButton(page).click();
    await expect.poll(() => showing(page)).toBe('book');
    expect(madeBooks(library)[0].chapters.join('\n')).toContain('said ten. Or eleven.');
    expect(onDisk(library, ROAD)).toContain('said ten. Or eleven.');
  }, { changed: true });
});

const UNSAVED = 'This page has words that aren’t saved yet, so it can’t become a book. Save them first.';
const CHANGED = 'This page changed while you were choosing. Look at the list again.';
const GONE_PAGE = 'This page has been moved or deleted, so NEO can’t make a book from it.';
/** The window as it takes the keyboard, seen or not. */
const taken = (page) => page.locator('.hoard-book');
/** Words typed in the page's editor behind the window, which no key of the writer's reaches. */
const typeBehind = async (page, text) => {
  await page.locator(EDITOR).focus();
  await page.keyboard.type(text);
};
/** The first call held is made, and the others wait on. */
const releaseFirst = (app) => app.evaluate(() => { globalThis.__held.shift()(); });

test('from when the page is read for it the window holds the keyboard, so nothing typed reaches the page, and Esc still ends it', async () => {
  await onRoad(async ({ app, page }) => {
    await editAt(page, 'said ten');
    const text = await page.locator(EDITOR).textContent();
    const reading = async () => {
      await answers(app, { 'pages.read': 'hold' });
      await command(app);
      await expect.poll(() => holding(app)).toBe(1);
      await answers(app, {});
    };
    await reading();
    // nor does Tab take it out of a window that has nothing to stop at yet
    for (const key of ['Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      await expect(taken(page)).toBeFocused();
    }
    await page.keyboard.type(' Or eleven.');
    await expect(dialog(page)).toHaveCount(0);
    await release(app);
    await expect(dialog(page).getByLabel('Book title')).toBeFocused();
    await expect(page.locator(EDITOR)).toHaveText(text);
    await page.keyboard.press('Escape');
    await expect(page.locator(EDITOR)).toBeFocused();

    await reading();
    await page.keyboard.press('Escape');
    await expect(taken(page)).toHaveCount(0);
    await expect(page.locator(EDITOR)).toBeFocused();
    await release(app);
    await page.waitForTimeout(400);
    await expect(taken(page)).toHaveCount(0);
    // and it can be asked for again
    await command(app);
    await expect(dialog(page)).toBeVisible();
  });
});

test('a word typed while the page is saved for the window is saved too, and does not stop it', async () => {
  await onRoad(async ({ app, page, library }) => {
    await editAt(page, 'said ten');
    await page.keyboard.type(' Or eleven.');
    await answers(app, { 'pages.edit': 'hold' });
    await command(app);
    await expect.poll(() => holding(app)).toBe(1);
    await page.keyboard.type(' Or twelve.');
    await answers(app, {});
    await release(app);
    await expect(dialog(page).getByLabel('Book title')).toBeFocused();
    await expect(alert(page)).toHaveText('');
    expect(onDisk(library, ROAD)).toContain('said ten. Or eleven. Or twelve.');
  }, { changed: true });
});

test('words that reach the page after the window is up are in the book or stop it, with every choice kept', async () => {
  await onRoad(async ({ app, page, library }) => {
    await editAt(page, 'said ten');
    await openWindow(page, { level: '3' });
    await dialog(page).getByLabel('Book title').fill('Salt');
    await box(page, /^Two letters home/).click();
    const kept = async () => {
      await expect(dialog(page).getByLabel('Book title')).toHaveValue('Salt');
      await expect(box(page, /^Two letters home/)).not.toBeChecked();
      expect(madeBooks(library)).toEqual([]);
    };
    await answers(app, { 'pages.edit': 'fail' });
    await typeBehind(page, ' Or eleven.');
    await makeButton(page).click();
    await expect(alert(page)).toHaveText(UNSAVED);
    await kept();
    await answers(app, {});
    // saved now, so the page is no longer the one the list was drawn from
    await makeButton(page).click();
    await expect(alert(page)).toHaveText(CHANGED);
    await kept();
    expect(onDisk(library, ROAD)).toContain('said ten. Or eleven.');
    await makeButton(page).click();
    await expect.poll(() => showing(page)).toBe('book');
    expect(madeBooks(library).map((book) => book.chapters.join('\n').includes('said ten. Or eleven.'))).toEqual([true]);
  }, { changed: true });
});

test('with another page shown in its place, only words of the page the window is about hold its book back', async () => {
  const other = 'writing/First pages.html';
  await onRoad(async ({ app, page, library }) => {
    const swap = async (id, title) => {
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), id);
      await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText(title);
    };
    await editAt(page, 'said ten');
    await openWindow(page);
    await answers(app, { 'pages.edit': 'fail' });
    await typeBehind(page, ' Or eleven.');
    await swap(other, 'First pages');
    await makeButton(page).click();
    await expect(alert(page)).toHaveText(UNSAVED);
    expect(madeBooks(library)).toEqual([]);
    await page.keyboard.press('Escape');

    // the road's words saved, and the other page's not
    await answers(app, {});
    await openNote(page, 'The Salt Road');
    await expect.poll(() => onDisk(library, ROAD)).toContain('Or eleven.');
    await openWindow(page);
    await swap(other, 'First pages');
    await page.locator(PAGE).getByRole('button', { name: 'Edit this note' }).evaluate((node) => { node.click(); });
    await expect(page.locator(EDITOR)).toBeFocused();
    await answers(app, { 'pages.edit': 'fail' });
    await page.keyboard.type('Low');
    expect(await page.evaluate((id) => window.hoard.paneMarks.unsaved(id), other)).toBe(true);
    await makeButton(page).click();
    await expect.poll(() => madeBooks(library).map((book) => book.madeFrom)).toEqual([ROAD]);
  }, { changed: true });
});

test('a page moved or deleted, before the window is asked for or while it is up, is said to be, and nothing is made', async () => {
  await onRoad(async ({ page, library }) => {
    const file = path.join(library, ROAD);
    rmSync(file);
    await openWindow(page);
    await expect(alert(page)).toHaveText(GONE_PAGE);
    await dialog(page).getByRole('button', { name: 'Close' }).click();

    writeFileSync(file, ROAD_HTML);
    await openWindow(page);
    await dialog(page).getByLabel('Book title').fill('Salt');
    renameSync(file, path.join(library, 'writing/The Pepper Road.html'));
    await makeButton(page).click();
    await expect(alert(page)).toHaveText(GONE_PAGE);
    expect(madeBooks(library)).toEqual([]);
    // put back, it can still be made
    writeFileSync(file, ROAD_HTML);
    await expect(dialog(page).getByLabel('Book title')).toHaveValue('Salt');
    await makeButton(page).click();
    await expect.poll(() => showing(page)).toBe('book');
    expect(madeBooks(library).map((book) => book.title)).toEqual(['Salt']);
  });
});

// where the writer has gone to the other page: the held calls, in the order they are asked for
const LEFT = {
  'while its words are saved, though they did not save': async (app, page, shown) => {
    await answers(app, { 'pages.read': 'hold' });
    await row(page, 'First pages').click();
    await expect.poll(() => holding(app)).toBe(1);
    await typeBehind(page, ' Or eleven.');
    await answers(app, { 'pages.edit': 'fail late' });
    await command(app);
    await expect.poll(() => holding(app)).toBe(2);
    await releaseFirst(app);
    await shown();
  },
  'while it is read': async (app, page, shown) => {
    await typeBehind(page, ' Or eleven.');
    await answers(app, { 'pages.edit': 'hold' });
    await command(app);
    await expect.poll(() => holding(app)).toBe(1);
    await row(page, 'First pages').click();
    await answers(app, { 'pages.read': 'hold' });
    await releaseFirst(app);
    await expect.poll(() => holding(app)).toBe(2);
    // the page gone to is read first
    await app.evaluate(() => { globalThis.__held.pop()(); });
    await shown();
  },
  'while it is read, though it could not be': async (app, page, shown) => {
    await answers(app, { 'pages.read': 'fail late' });
    await command(app);
    await expect.poll(() => holding(app)).toBe(1);
    await answers(app, {});
    // not by a press, which the window takes: as a link followed from elsewhere does
    await row(page, 'First pages').dispatchEvent('click');
    await shown();
  },
};
for (const [when, go] of Object.entries(LEFT)) {
  test(`a writer who goes to another page ${when} gets no window for the one they left`, async () => {
    await onRoad(async ({ app, page }) => {
      await editAt(page, 'said ten');
      const up = () => page.evaluate(() => window.hoard.book.state().up);
      await go(app, page, () => expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('First pages'));
      expect(await up()).toBe(true);
      await release(app);
      await expect.poll(up).toBe(false);
      await expect(taken(page)).toHaveCount(0);
      // where nobody has gone away, the same command brings one
      await answers(app, {});
      await command(app);
      await expect(dialog(page).getByLabel('Book title')).toHaveValue('First pages');
    }, { changed: true });
  });
}

test('a book that lost a word on its way from the page is never made, and the window says why', async () => {
  await onRoad(async ({ page, library }) => {
    await openWindow(page, { level: '3' });
    // the browser's own joining of a chapter's paragraphs drops two words, so the loss is in no code of NEO's
    const spoil = () => page.evaluate(() => {
      const arrays = Array.prototype;
      const { join } = arrays;
      window.__lost = 0;
      arrays.join = function (...args) {
        const whole = join.apply(this, args);
        if (!String(this[0]).startsWith('<p>') || !whole.includes(' or the truth')) return whole;
        window.__lost += 1;
        return whole.replace(' or the truth', '');
      };
      window.__mend = () => { arrays.join = join; };
    });
    await spoil();
    await makeButton(page).click();
    await expect(alert(page)).toHaveText('NEO stopped, because some words would not have reached the book. Nothing was made.');
    expect(await page.evaluate(() => window.__lost)).toBeGreaterThan(0);
    expect(madeBooks(library)).toEqual([]);
    expect(errorLog(library)).toContain('words would be missing from');
    await page.evaluate(() => { window.__mend(); });
    await makeButton(page).click();
    await expect.poll(() => showing(page)).toBe('book');
    expect(madeBooks(library).map((book) => book.chapters.join('').includes('or the truth'))).toEqual([true]);
  });
});

test("the title starts as the browser reads the page's own", async () => {
  await onRoad(async ({ page }) => {
    await openWindow(page);
    await expect(dialog(page).getByLabel('Book title')).toHaveValue('Notes on <The Café>');
  }, { road: ROAD_HTML.replace('<title>The Salt Road</title>', '<title>Notes on <The Caf&eacute;></title>') });
});

test('a page changed while the window was up is read again: the list is new, what was chosen is kept, and nothing is made until it is asked for again', async () => {
  await onRoad(async ({ page, library }) => {
    await openWindow(page, { level: '3' });
    await dialog(page).getByLabel('Book title').fill('Salt');
    await box(page, /^Two letters home/).click();
    writeFileSync(path.join(library, ROAD), ROAD_HTML.replace('<h2>Old drafts</h2>', '<h3>A new well</h3>\n<p>This one had water.</p>\n<h2>Old drafts</h2>'));
    await makeButton(page).click();
    await expect(alert(page)).toHaveText('This page changed while you were choosing. Look at the list again.');
    await expect(box(page, /^A new well/)).toBeChecked();
    await expect(box(page, /^Two letters home/)).not.toBeChecked();
    await expect(dialog(page).getByLabel('Book title')).toHaveValue('Salt');
    await expect(dialog(page).getByLabel('Heading 3 (6)')).toBeChecked();
    expect(madeBooks(library)).toEqual([]);
    await makeButton(page).click();
    await expect.poll(() => showing(page)).toBe('book');
    const [book, ...others] = madeBooks(library);
    expect(others).toEqual([]);
    expect(book.title).toBe('Salt');
    expect(book.chapters.join('\n')).toContain('This one had water.');
    expect(book.chapters.join('\n')).not.toContain('Dear sister');
  }, { changed: true });
});

test('a book that does not save makes nothing, says so, and can be tried again with every choice kept', async () => {
  await onRoad(async ({ app, page, library }) => {
    await openWindow(page, { level: '3' });
    await dialog(page).getByLabel('Book title').fill('Salt');
    await box(page, /^Two letters home/).click();
    await breakChannel(app, 'book:make', 'no room on the disk');
    await makeButton(page).click();
    await expect(alert(page)).toHaveText('The book could not be saved, so nothing was made. Your choices are still here to try again.');
    await expect(total(page)).toHaveText(FOUR);
    await expect(dialog(page).getByLabel('Book title')).toHaveValue('Salt');
    expect(errorLog(library)).toContain('no room on the disk');
    expect(madeBooks(library)).toEqual([]);
    await expect(became(page)).toBeHidden();
    await breakChannel(app, 'book:make', null);
    await makeButton(page).click();
    await expect.poll(() => showing(page)).toBe('book');
    expect(madeBooks(library).map((book) => book.title)).toEqual(['Salt']);
  });
});

test('a book that is made but not put on a shelf is made once, and the window offers it and nothing else', async () => {
  await onRoad(async ({ app, page, library }) => {
    await openWindow(page);
    await breakChannel(app, 'library:write', 'no room on the disk');
    await makeButton(page).click();
    await expect(alert(page)).toHaveText('The book was made, but it isn’t on a shelf. Open it, then File > Reshelve a Book… puts it there. '
      + 'If your File menu doesn’t have it, turn on “Pen names and bound shelves” in Options first.');
    // as NEO itself names them: the menu's item comes and goes with that option
    const said = await alert(page).textContent();
    const inFile = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((menu) => menu.label.replace('&', '') === 'File').submenu.items.map((item) => item.label));
    const option = (on) => page.evaluate((now) => {
      library.features = { ...library.features, penNames: now };
      reportFeatures();
      return FEATURES.find((feature) => feature.key === 'penNames').label;
    }, on);
    expect(said).toContain(`“${await option(true)}”`);
    await expect.poll(inFile).toContain('Reshelve a Book…');
    await option(false);
    await expect.poll(inFile).not.toContain('Reshelve a Book…');
    await expect(dialog(page).getByRole('button')).toHaveText(['Close', 'Open the book']);
    await breakChannel(app, 'library:write', null);
    expect(shelves(library)[0].bookIds).toEqual([]);
    await dialog(page).getByRole('button', { name: 'Open the book' }).click();
    await expect.poll(() => showing(page)).toBe('book');
    await expect(dialog(page)).toHaveCount(0);
    expect(madeBooks(library)).toHaveLength(1);
  });
});

test('a book that is made but does not open is made once, and can be opened from the window when it can be read', async () => {
  await onRoad(async ({ app, page, library }) => {
    await openWindow(page);
    await breakChannel(app, 'book:readMeta', 'the disk went to sleep');
    await makeButton(page).click();
    await expect(alert(page)).toHaveText('The book was made and is on your shelf, but NEO couldn’t open it.');
    const open = dialog(page).getByRole('button', { name: 'Open the book' });
    await open.click();
    await expect(alert(page)).toHaveText('NEO still couldn’t open the book. It is safe in your library.');
    await breakChannel(app, 'book:readMeta', null);
    await open.click();
    await expect.poll(() => showing(page)).toBe('book');
    expect(madeBooks(library)).toHaveLength(1);
  });
});

test('while the book is being made nothing closes the window or changes a choice, and Make the book pressed again makes no second one', async () => {
  await onRoad(async ({ app, page, library }) => {
    await openWindow(page);
    await answers(app, { 'pages.read': 'hold' });
    await makeButton(page).evaluate((node) => { node.click(); node.click(); });
    await expect(makeButton(page)).toHaveText('Making the book…');
    await expect.poll(() => holding(app)).toBe(1);
    await press(makeButton(page));
    await page.keyboard.press('Escape');
    await page.mouse.click(8, 300);
    await command(app);
    await page.waitForTimeout(200);
    await expect(dialog(page)).toHaveCount(1);
    expect(await dialog(page).evaluate((node) => [...node.querySelectorAll('input')].every((input) => !!input.closest('[inert]')))).toBe(true);
    expect(await holding(app)).toBe(1);
    await answers(app, {});
    await release(app);
    await expect.poll(() => showing(page)).toBe('book');
    expect(madeBooks(library)).toHaveLength(1);
  });
});

test('a page that has become a book can become another, the first is offered, and the page names the newest', async () => {
  await onRoad(async ({ page, library }) => {
    const make = async (title) => {
      await openWindow(page);
      await dialog(page).getByLabel('Book title').fill(title);
      await makeButton(page).click();
      await expect.poll(() => showing(page)).toBe('book');
      await page.locator('#back-to-shelf').click();
      await placeButton(page, 'notes').click();
      await expect(became(page)).toContainText(`This page became a book, ${title}.`);
    };
    await make('First salt');
    await openWindow(page);
    await expect(dialog(page)).toContainText('You already made a book from this page: First salt.');
    await page.keyboard.press('Escape');
    await make('Second salt');
    expect(madeBooks(library).map((book) => book.title)).toEqual(['First salt', 'Second salt']);
    await openWindow(page);
    await expect(dialog(page)).toContainText('You already made a book from this page: Second salt.');
    await dialog(page).getByRole('button', { name: 'Open it' }).click();
    await expect.poll(() => showing(page)).toBe('book');
    await expect.poll(() => page.evaluate(() => book.title)).toBe('Second salt');
    await expect(dialog(page)).toHaveCount(0);
    expect(madeBooks(library)).toHaveLength(2);
  });
});

/** Each word and edge in the window against what is behind it, by how far apart they are (WCAG). */
const contrasts = (page, words, edges) => page.evaluate(([words, edges]) => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  // drawn over each other from the back, as the screen does, so a see-through colour counts as it looks
  const over = (colours) => {
    canvas.clearRect(0, 0, 1, 1);
    for (const colour of colours) {
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
    }
    return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const light = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [hi, lo] = [light(a), light(b)].toSorted((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const behind = (el) => { const all = []; for (let at = el; at; at = at.parentElement) all.unshift(getComputedStyle(at).backgroundColor); return all; };
  const each = (selector, of) => [...document.querySelectorAll(selector)].filter((el) => el.checkVisibility()).map((el) => [selector, of(el)]);
  return [
    ...words.flatMap((s) => each(s, (el) => ratio(over([...behind(el), getComputedStyle(el).color]), over(behind(el))) / 4.5)),
    ...edges.flatMap((s) => each(s, (el) => ratio(over([...behind(el.parentElement), getComputedStyle(el).borderTopColor]), over(behind(el.parentElement))) / 3)),
  ];
}, [words, edges]);

for (const pageTheme of ['night', 'paper', 'light']) {
  test(`in the ${pageTheme} look every word of the window and of the line after reaches 4.5 to 1 on what is behind it, and every edge of a control 3 to 1`, async () => {
    await onRoad(async ({ page, library }) => {
      await openWindow(page, { level: '3' });
      await box(page, /^Part: Old drafts/).click();
      writeFileSync(path.join(library, ROAD), ROAD_HTML.replace('Dear sister', 'Dear brother'));
      await makeButton(page).click();
      await expect(alert(page)).not.toHaveText('');
      const words = ['h2', '.hoard-book-about', '.hoard-book-form label', '.hoard-book-label', '.hoard-book-hint', 'input[type="text"]', 'h3', '.hoard-book-cols span',
        '.hoard-book-name', '.hoard-book-reason', '.hoard-book-words', '.hoard-book-way li', '.hoard-book-alert', '.hoard-book-total span', '.btn-quiet', '.btn-gold'];
      const reach = async (words, edges) => {
        const seen = await contrasts(page, words, edges);
        // each of them is there to be looked at
        expect(new Set(seen.map(([name]) => name))).toEqual(new Set([...words, ...edges]));
        expect(seen.filter(([, part]) => part < 1)).toEqual([]);
      };
      await reach(words.map((s) => `.hoard-book ${s}`), ['.hoard-book input[type="text"]', '.hoard-book .fr-choice']);
      await makeButton(page).click();
      await expect.poll(() => showing(page)).toBe('book');
      await page.locator('#back-to-shelf').click();
      await placeButton(page, 'notes').click();
      await expect(became(page)).toBeVisible();
      await reach(['.hoard-book-became p', '.hoard-book-became button'], ['.hoard-book-became button']);
      await openWindow(page);
      await reach(['.hoard-book-earlier p', '.hoard-book-earlier button'], ['.hoard-book-earlier button']);
    }, { library: { pageTheme }, changed: true });
  });
}

test('in a window 700 wide, and in the smallest at the largest interface size, all of it can be reached, nothing goes off the side, and each control is 44 high', async () => {
  await onRoad(async ({ app, page }) => {
    await openWindow(page, { level: '3' });
    for (const [width, height, zoom] of [[1440, 900, 1], [700, 800, 1], [700, 600, 1], [700, 600, 1.5], [700, 600, 3]]) {
      await app.evaluate(({ BrowserWindow }, [w, h]) => { BrowserWindow.getAllWindows()[0].setContentSize(w, h); }, [width, height]);
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
      await page.evaluate((zoom) => { library.uiZoom = zoom; applyFonts(); }, zoom);
      const at = await dialog(page).evaluate((node) => {
        const box = node.getBoundingClientRect();
        const targets = [...node.querySelectorAll('button, label:has(input), input[type="text"]')].filter((el) => el.checkVisibility());
        return {
          inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
          sideways: [node, ...node.querySelectorAll('*')].filter((el) => el.scrollWidth > el.clientWidth + 1 && !el.matches('.hoard-book-unseen, span, input')).map((el) => el.className),
          small: targets.filter((el) => el.getBoundingClientRect().height < 43.5).map((el) => el.textContent),
          targets: targets.length,
        };
      });
      expect(at, `${width} by ${height} at ${zoom}`).toEqual({ inside: true, sideways: [], small: [], targets: 15 });
      await makeButton(page).scrollIntoViewIfNeeded();
      await expect(makeButton(page)).toBeInViewport({ ratio: 1 });
      await box(page, /^Two letters/).scrollIntoViewIfNeeded();
      await expect(box(page, /^Two letters/)).toBeInViewport({ ratio: 1 });
    }
  });
});

test('a page of 250,000 letters has its window up in under half a second, and a tick is drawn in under a tenth', async () => {
  // 3 parts of 67 chapters, each with links, a smaller heading and a list, as a long draft has
  const chapter = (i) => `<h3>Chapter ${i}</h3>\n${Array.from({ length: 8 }, (_, n) => `<p>The <i>boat</i> came in low, with <a href="../lore/Coast/Tide%20tables.html">nine crates</a> of salt ${n}, and nobody on the quay would say who had sent for them or why.</p>`).join('\n')}\n<h4>Dawn</h4>\n<ul>\n<li>Rope</li>\n<li>Lamp</li>\n</ul>`;
  const long = road(Array.from({ length: 3 }, (_, part) => `<h2>Part ${part + 1}</h2>\n${Array.from({ length: 67 }, (_, i) => chapter(part * 67 + i + 1)).join('\n')}`).join('\n'));
  expect(long.length).toBeGreaterThan(250_000);
  await onRoad(async ({ page, library }) => {
    // from the press to the frame it is drawn in, as the writer sees it
    const timed = (press, done) => page.evaluate(async ([press, done]) => {
      const find = (text) => [...document.querySelectorAll('[role="menuitem"], .hoard-book-row')].find((el) => el.textContent.startsWith(text));
      const said = document.querySelector('.hoard-book-total')?.textContent;
      const ready = () => (done === 'up' ? !!document.querySelector('.hoard-book-row') : document.querySelector('.hoard-book-total').textContent !== said);
      const from = performance.now();
      find(press).click();
      while (!ready()) await new Promise((resolve) => { setTimeout(resolve, 0); });
      await new Promise((resolve) => { requestAnimationFrame(() => { setTimeout(resolve, 0); }); });
      return performance.now() - from;
    }, [press, done]);
    await actions(page).click();
    const up = await timed('Turn into book…', 'up');
    await expect(total(page)).toContainText('201 chapters in 3 parts');
    const ticks = [];
    for (const row of ['Chapter 7', 'Part: Part 3', 'Chapter 7', 'Part: Part 3']) ticks.push(await timed(row, 'ticked'));
    await expect(total(page)).toContainText('201 chapters in 3 parts');
    console.log(JSON.stringify({ letters: long.length, upMs: Math.round(up), tickMs: ticks.map(Math.round) }));
    expect(up).toBeLessThan(500);
    expect(Math.max(...ticks)).toBeLessThan(100);
    await makeButton(page).click();
    await expect.poll(() => showing(page)).toBe('book');
    expect(madeBooks(library)[0].chapterOrder).toHaveLength(204);
  }, { road: long });
});

// each with the keyboard on the button, which goes with the line
const GONE = {
  'the button is pressed, and says so': async (page, open) => {
    await open.press('Enter');
    await expect(page.locator('#notes-status')).toContainText('That book is no longer in your library.');
  },
  'the writer comes back to NEO': async (page, open) => {
    await open.focus();
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  },
};
for (const [when, act] of Object.entries(GONE)) {
  test(`a book gone from the library takes its line with it once ${when}, and the keyboard goes to the page`, async () => {
    await onRoad(async ({ page, library }) => {
      await openWindow(page);
      await makeButton(page).click();
      await expect.poll(() => showing(page)).toBe('book');
      await page.locator('#back-to-shelf').click();
      await placeButton(page, 'notes').click();
      const open = became(page).getByRole('button', { name: 'Open the book' });
      await expect(open).toBeVisible();
      rmSync(path.join(library, madeBooks(library)[0].folder), { recursive: true });
      await act(page, open);
      await expect(became(page)).toBeHidden();
      await expect(page.locator('#notes-page')).toBeFocused();
      expect(await showing(page)).toBe('notes');
    });
  });
}

test('the line is of the page shown and no other, even while its books are slow to be read', async () => {
  await onRoad(async ({ app, page }) => {
    await openWindow(page);
    await makeButton(page).click();
    await expect.poll(() => showing(page)).toBe('book');
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await expect(became(page)).toBeVisible();
    await openNote(page, 'The old wall', 'Lore');
    await expect(became(page)).toBeHidden();
    await openNote(page, 'The Salt Road');
    await expect(became(page)).toBeVisible();
    await answers(app, { 'book.made-from': 'hold' });
    await openNote(page, 'First pages');
    await expect(became(page)).toBeHidden();
    // back on the page before the answers come, the later one first: that is the one drawn
    await openNote(page, 'The Salt Road');
    await expect.poll(() => holding(app)).toBe(2);
    await app.evaluate(async () => { for (const make of globalThis.__held.splice(0).toReversed()) { make(); await new Promise((resolve) => { setTimeout(resolve, 200); }); } });
    await expect(became(page)).toBeVisible();
    // and the window does not wait for them
    await answers(app, { 'book.made-from': 'hang' });
    await openWindow(page);
    await expect(total(page)).not.toHaveText('');
  });
});

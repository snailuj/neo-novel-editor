import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { seedBook } from '../support/electron-profile.mjs';
import { ADA, EDITOR, PAGE, TIDES, VAULT, editAt, launchVault, onDisk, openNote, placeButton, row, showing, vaultOnDisk } from '../support/notes-vault.mjs';

// Rule: with the Notes screen showing, what acts on a book does nothing, however it is asked for:
// no file of the library changes, no window or message of NEO's opens, the place, the note, its
// words and the focus stay as they are, and no error is thrown. The menu shows it in grey.

const { forWholeApp } = createRequire(import.meta.url)('../../notes-screen.js');
const print = readFileSync(new URL('../../app/print.js', import.meta.url), 'utf8');
/** The menu's messages the window answers (app/print.js) that are the open book's. */
const BOOKS = [...new Set([...print.matchAll(/msg\.type === '([\w-]+)'/g)].map((m) => m[1]))].filter((type) => !forWholeApp(type));

/** Where the keyboard can be on the screen, each reached as a writer would. */
const SPOTS = {
  'in the note\'s editor': async (page) => { await editAt(page, 'floods twice a day'); },
  'on the note, being read': async (page) => { await page.locator(`${PAGE} .hoard-wiki-title`).click(); },
  'on a row of the list': async (page) => { await row(page, 'Tide tables').focus(); },
  'on the switch': async (page) => { await placeButton(page, 'notes').focus(); },
  'in the filter': async (page) => { await page.locator('#notes-list .hoard-tree-filter-input').click(); },
};

/** Every file of the library but the logs, the history's and the sync's own, by its path. */
const files = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && !/[\\/]\.(?:git|neo|neo-sync)(?:[\\/]|$)/.test(entry.parentPath + path.sep) && !/^(?:neo-errors\.log|\.gitignore|\.gitattributes)$/.test(entry.name))
  .map((entry) => path.join(entry.parentPath, entry.name)).toSorted()
  .map((file) => [path.relative(dir, file), createHash('sha1').update(readFileSync(file)).digest('hex')]));
/** What a book command could have changed in the window. */
const seen = (page) => page.evaluate(() => ({
  windows: [...document.querySelectorAll('.modal-backdrop:not([hidden]), .pop-menu, .spell-menu')].map((el) => el.id || el.className),
  message: [...document.querySelectorAll('#toast, .toast')].filter((el) => getComputedStyle(el).opacity !== '0' && !el.hidden).map((el) => el.textContent.trim()).filter(Boolean),
  findBar: !document.getElementById('searchbar').hidden,
  focusMode: [...document.body.classList].filter((name) => /focus|typewriter|full-screen/.test(name)),
  focus: document.activeElement.id || document.activeElement.className || document.activeElement.tagName,
  note: document.querySelector('#notes-page .hoard-note-editor .cm-content, #notes-page .hoard-wiki-page').textContent,
  undoable: { lastShelfMove: !!lastShelfMove },
  kept: { ...localStorage },
}));

/** Whether NEO holds something it set in the book as the writer typed, for the Ctrl+Z that follows. */
const pending = (page) => page.evaluate(() => !!(mdJustSet || dashJustSet || capJustSet));

/** A vault with a book that has been open, on the Notes screen with a note open. */
async function onNote(run, { typed = null } = {}) {
  const vault = await launchVault();
  const { page } = vault;
  const errors = [];
  page.on('pageerror', (err) => { errors.push(err.message); });
  try {
    await seedBook(page, '<p>A line of the book.</p>');
    if (typed) {
      await page.locator('.chapter-body p').first().click();
      await page.keyboard.press('End');
      await page.keyboard.type(typed);
      expect(await pending(page), 'Ctrl+Z in the book would take it back').toBe(true);
    }
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await page.waitForTimeout(1500); // the book's own saves and the plugin's first writes land
    await run(vault);
    expect(errors).toEqual([]);
  } finally {
    await vault.fixture.close();
  }
}
/** `ask` changes nothing. `may`: what of `seen` the note's own keys may change. */
async function changesNothing({ page, library }, what, ask, may = () => ({})) {
  const [before, disk] = [await seen(page), files(library)];
  await ask();
  await page.waitForTimeout(250);
  const after = await seen(page);
  expect({ ...after, ...may(before) }, what).toEqual({ ...before, ...may(before) });
  expect(await showing(page), what).toBe('notes');
  expect(files(library), what).toEqual(disk);
}

test('a book\'s menu command does nothing on the Notes screen, wherever the keyboard is', async () => {
  test.setTimeout(120_000);
  expect(BOOKS.length).toBeGreaterThan(20);
  await onNote(async (vault) => {
    const { app, page } = vault;
    const send = (msg) => app.evaluate(({ BrowserWindow }, msg) => { BrowserWindow.getAllWindows()[0].webContents.send('menu', msg); }, msg);
    for (const [spot, go] of Object.entries(SPOTS)) {
      await go(page);
      await changesNothing(vault, `every message, ${spot}`, async () => {
        for (const type of BOOKS) {
          for (const more of [{}, { value: 1 }, { value: 'page', checked: true, format: 'txt', dir: 1, delta: 1 }]) await send({ type, ...more });
        }
      });
    }
    // the negative twin: one that acts on NEO as a whole is answered
    await send({ type: 'about' });
    await expect(page.locator('.modal-backdrop:not([hidden])')).toHaveCount(1);
  });
});

const NEEDS = {
  'add-comment': 'Open a book to add a comment to it',
  'toggle-comments': 'Open a book to show or hide its comments',
  'follow-link': 'Put the caret in a [[link]]',
  'stop-flagging': 'Put the caret in one of the librarian\'s comments',
  'flag-again': 'Put the caret in one of the librarian\'s comments',
  'turn-into-book': 'Open a page from your writing folder first.',
};
test('a plugin\'s command about a book does nothing on the Notes screen but say at the foot of the list what it needs', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    const run = (command) => app.evaluate(({ BrowserWindow }, command) => {
      BrowserWindow.getAllWindows()[0].webContents.send('menu', { type: 'plugin-command', plugin: 'hoard', command });
    }, command);
    await SPOTS['in the note\'s editor'](page);
    const said = page.locator('#notes-status .plugin-status');
    for (const [command, words] of Object.entries(NEEDS)) {
      await changesNothing(vault, command, () => run(command));
      await expect(said, command).toBeVisible();
      await expect(said, command).toContainText(words);
    }
    // the one that is about a page is about the note shown, and says what it did in its own section
    await run('ripple-page');
    await expect(page.locator('#notes-section .hoard-ripple .hoard-status').first()).toContainText('The packet for Tide tables');
  });
});

const CHORDS = ['Control+s', 'Control+f', 'Control+g', 'Control+h', 'Control+d', 'Control+e', 'Control+Shift+O', 'Control+Shift+X', 'Control+Shift+D',
  'Control+Shift+N', 'Control+Shift+K', 'Control+Shift+U', 'Control+Shift+L', 'Control+Shift+M', 'Control+Shift+S', 'Control+Shift+F', 'Control+Shift+T',
  'Control+Alt+ArrowDown', 'Control+Alt+ArrowUp', 'Control+Alt+ArrowRight', 'Control+Alt+ArrowLeft', 'Control+PageDown', 'Control+PageUp',
  'Control+=', 'Control++', 'Control+-', 'Control+0', 'Control+\\', 'Control+;', 'F7', 'Control+Shift+Z', 'Control+y', 'Control+z'];

test('a book\'s keys do nothing on the Notes screen, wherever the keyboard is', async () => {
  test.setTimeout(120_000);
  await onNote(async (vault) => {
    const { page } = vault;
    for (const [spot, go] of Object.entries(SPOTS)) {
      await go(page);
      // Down in the filter goes to the list, whatever is held with it
      const chords = spot === 'in the filter' ? CHORDS.filter((chord) => !chord.endsWith('ArrowDown')) : CHORDS;
      await changesNothing(vault, `every chord, ${spot}`, async () => {
        const before = await seen(page);
        for (const chord of chords) {
          await page.keyboard.press(chord);
          expect(await seen(page), `${chord}, ${spot}`).toEqual(before);
        }
        await page.waitForTimeout(1000); // a save, had one been asked for
      });
    }
    // the negative twin: the note's own undo is the note's
    await SPOTS['in the note\'s editor'](page);
    await page.keyboard.type(' Kelp.');
    await expect(page.locator(EDITOR)).toContainText('twice a day. Kelp.');
    await page.keyboard.press('Control+z');
    await expect(page.locator(EDITOR)).not.toContainText('Kelp');
  });
});

for (const [what, typed] of [['a dash', ' one - '], ['a capital', ' Then. a']]) {
  test(`Ctrl+Z on the Notes screen never takes back ${what} NEO set in a book left a moment ago`, async () => {
    await onNote(async (vault) => {
      const { page, library } = vault;
      const book = Object.keys(files(library)).find((file) => file.endsWith('chapter-synthetic.html'));
      const words = readFileSync(path.join(library, book), 'utf8');
      expect(await pending(page), 'the first Ctrl+Z here is the note\'s').toBe(false);
      // the caret put in a page by a click: this is the first key since the book's
      await openNote(page, 'Ada Vell', 'Wiki');
      await page.locator(`${PAGE} .hoard-wiki-page > p`).click();
      await changesNothing(vault, 'the first key pressed since', () => page.keyboard.press('Control+z'));
      expect(readFileSync(path.join(library, book), 'utf8')).toBe(words);
      expect(onDisk(library, TIDES)).toBe(VAULT[TIDES]);
    }, { typed });
  });
}

test('Ctrl+Z and Esc on the Notes screen leave a book moved on the shelf where it was put', async () => {
  await onNote(async (vault) => {
    const { page } = vault;
    // as a book dropped on another name's shelf leaves it (app/shelf.js)
    const moved = () => page.evaluate(() => {
      const [shelf] = library.shelves;
      lastShelfMove = { bookId: shelf.bookIds[0], title: 'Synthetic book', author: 'Another name', shelfId: shelf.id, index: 0, authorId: null, at: Date.now() };
    });
    for (const [spot, go] of Object.entries(SPOTS)) {
      // Esc goes to the row, so each starts from the spot again
      for (const key of ['Control+z', 'Escape']) {
        await go(page);
        await moved();
        await changesNothing(vault, `${key}, ${spot}`, () => page.keyboard.press(key), (before) => ({ focus: before.focus, note: before.note }));
        await page.evaluate(() => { lastShelfMove = null; });
      }
    }
  });
});

// Rule: while the notes show, the menu greys every item that would send the window a book's message
// and no other, with every feature of NEO's on; the shelf gets its menu back.
test('the menu greys what acts on a book while the notes show, and gives it back on the shelf', async () => {
  await onNote(async ({ app, page }) => {
    // each menu as it is built: every item that messages the window, what it says, and whether it is live
    await app.evaluate(({ Menu }) => {
      const build = Menu.buildFromTemplate;
      const leaves = (items, on) => items.flatMap((item) => {
        const live = on && item.enabled !== false;
        if (item.submenu) return leaves(item.submenu, live);
        const says = /sendToWindow\(\{\s*type: '([\w-]+)'/.exec(String(item.click ?? ''));
        return says ? [{ name: item.label, says: says[1], live }] : [];
      });
      Menu.buildFromTemplate = (template) => {
        // the bar itself: Electron builds each submenu with this too
        if (template.length > 4 && template.every((item) => item.submenu)) globalThis.__menu = leaves(template, true);
        return build.call(Menu, template);
      };
    });
    const menu = () => app.evaluate(() => globalThis.__menu ?? []);
    await page.evaluate(async () => {
      library.features = Object.fromEntries(FEATURES.map((f) => [f.key, true]));
      reportFeatures();
    });
    await placeButton(page, 'books').click();
    await expect.poll(async () => (await menu()).some((item) => item.says === 'align')).toBe(true);
    const shelf = await menu();
    expect(shelf.length).toBeGreaterThan(50);
    await placeButton(page, 'notes').click();
    await expect.poll(async () => (await menu()).find((item) => item.says === 'find').live).toBe(false);
    const notes = await menu();
    expect(notes.filter((item) => item.live === BOOKS.includes(item.says)).map((item) => `${item.name}: ${item.says}`)).toEqual([]);
    await placeButton(page, 'books').click();
    await expect.poll(menu).toEqual(shelf);
  });
});

test('a right-click on the Notes screen offers the words\' own menu and nothing of a book\'s', async () => {
  await onNote(async (vault) => {
    const { app, page } = vault;
    await app.evaluate(({ Menu }) => {
      globalThis.__popped = [];
      Menu.prototype.popup = function popup() { globalThis.__popped.push(this.items.filter((item) => item.type !== 'separator').map((item) => item.label)); };
    });
    const popped = () => app.evaluate(() => globalThis.__popped.splice(0));
    // words only read, and words typed in
    const title = page.locator(`${PAGE} .hoard-wiki-title`);
    await title.dblclick({ position: { x: 30, y: 10 } });
    await title.click({ button: 'right', position: { x: 30, y: 10 } });
    await expect.poll(popped).toEqual([['Copy', 'Select All']]);
    await editAt(page, 'floods twice a day');
    await page.locator(`${EDITOR} .cm-line`, { hasText: 'floods twice a day' }).last().click({ button: 'right' });
    await expect.poll(popped).toEqual([['Cut', 'Copy', 'Paste', 'Select All']]);
    expect((await seen(page)).windows).toEqual([]);
    expect(vaultOnDisk(vault.library)[ADA]).toBe(VAULT[ADA]);
  });
});

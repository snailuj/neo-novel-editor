import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { seedBook } from '../support/electron-profile.mjs';
import { ADA, EDITOR, LINES, PAGE, VAULT, editAt, launchVault, note, onDisk, openNote, placeButton, row } from '../support/notes-vault.mjs';

// Rule (wiki/page-undo.ts), on the Notes screen as beside a book (undo-places.spec.mjs): from the
// list, its rows and menus, its filter, + New page, the edge and the Books | Notes switch no key and
// no Edit menu item changes the note shown, one shown before or a book closed since. The page, the
// place on it and the keyboard stay, and the writer is told, where they are looking, where the change
// was made. From the note's own side, an undo of the note shows its line.

const LONG_PAGE = 'wiki/Sea wall.html';
const LONG_NOTE = 'lore/Harbour.html';
const long = (one, between = '') => Array.from({ length: 60 }, (_, i) => one(i)).join(between);
const NOTES = {
  ...VAULT,
  [LONG_PAGE]: long((i) => `<p data-block="b${i}">Line ${i} of the wall.</p>`),
  [LONG_NOTE]: note('Harbour', long((i) => `<p>Line ${i} of the wall.</p>`, '\n')),
};
const BOOK = '#chapters .chapter-body';
const LIST = '#notes-list .hoard-tree';
const SAYS = { list: `${LIST} .hoard-tree-status`, page: `${PAGE} .hoard-pane-marks > .hoard-status` };
const SAID = { undo: 'Nothing was undone: the last change was made', redo: 'Nothing was put back: the last change undone was made' };
const GET_BACK = { undo: 'Click where you made it to undo it.', redo: 'Click where you made it to put it back.' };

const KINDS = {
  'one of NEO\'s own pages': {
    id: LONG_PAGE,
    open: (page) => openNote(page, 'Sea wall', 'Wiki'),
    line: (page, i = 1) => page.locator(LINES).nth(i),
  },
  'a note in its editor': {
    id: LONG_NOTE,
    open: async (page) => { await openNote(page, 'Harbour', 'Lore'); await editAt(page, /^Line 1 of/); },
    line: (page, i = 1) => page.locator(`${EDITOR} .cm-line`, { hasText: new RegExp(`^Line ${i} of`) }),
  },
};
const menu = (page) => page.locator('.pop-menu');
const PLACES = {
  'the filter': { go: (page) => page.locator(`${LIST} .hoard-tree-filter-input`).click(), holder: '.hoard-tree-filter-input', says: SAYS.list },
  'a row, reached with the arrows': {
    go: async (page) => { await page.locator(`${LIST} .hoard-tree-filter-input`).click(); for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowDown'); },
    holder: '.hoard-tree-name',
    says: SAYS.list,
  },
  'a row\'s menu': { go: async (page) => { await row(page, 'Sources').click({ button: 'right' }); await expect(menu(page)).toBeVisible(); }, holder: '.pop-menu button', says: SAYS.list },
  'a press on a row': { go: (page) => row(page, 'Sources').click(), holder: '.hoard-tree-name', says: SAYS.list },
  '+ New page': { go: (page) => page.locator(`${LIST} .hoard-tree-new`).focus(), holder: '.hoard-tree-new', says: SAYS.list },
  'the edge': { go: async (page) => { await page.locator('#notes-edge').focus(); await page.keyboard.press('ArrowRight'); }, holder: '#notes-edge', says: SAYS.list },
  'the switch': { go: (page) => placeButton(page, 'notes').click(), holder: '#places button', says: SAYS.list },
  'the page menu': { go: async (page) => { await page.locator(`${PAGE} .hoard-col-actions`).click(); await expect(menu(page)).toBeVisible(); await page.keyboard.press('ArrowDown'); }, holder: '.pop-menu button', says: SAYS.page },
};
const byMenu = (what) => ({ app }) => app.evaluate(({ BrowserWindow }, name) => { BrowserWindow.getAllWindows()[0].webContents[name](); }, what);
const byKey = (key) => ({ page }) => page.keyboard.press(key);
const ASKS = {
  undo: { 'Ctrl+Z': byKey('Control+z'), 'the Edit menu\'s Undo': byMenu('undo') },
  redo: { 'Ctrl+Shift+Z': byKey('Control+Shift+Z'), 'Ctrl+Y': byKey('Control+y'), 'the Edit menu\'s Redo': byMenu('redo') },
};

/** The Notes screen, a book typed in and closed a moment ago. */
async function onNotes(run) {
  const vault = await launchVault({ notes: NOTES });
  const { page, library } = vault;
  try {
    await seedBook(page, '<p>A line of the book.</p>');
    await page.locator(`${BOOK} p`).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Later');
    const file = path.join(library, await page.evaluate(() => book.id), 'chapters', 'chapter-synthetic.html');
    vault.bookFile = () => readFileSync(file, 'utf8');
    await expect.poll(vault.bookFile).toContain('Later');
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await run(vault);
  } finally {
    await vault.fixture.close();
  }
}
const typeIn = async (page, line, words = '') => {
  await line.click();
  await page.keyboard.press('End');
  if (words) await page.keyboard.type(words);
};
/** Whether nothing lies over the line, at its top or its foot. */
const uncovered = (line) => line.evaluate((el) => {
  const { left, top, bottom } = el.getBoundingClientRect();
  return [top + 1, bottom - 1].every((y) => el.contains(document.elementFromPoint(left + 5, y)));
});
/** The wheel over the note, until the line typed in is out of sight. */
async function wheelDown(page, line) {
  const { x, y, width, height } = await page.locator('#notes-page').boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.wheel(0, 900);
  await expect(line).not.toBeInViewport();
  await page.waitForTimeout(200);
}

/** Asks from a place, each way there is, and checks that nothing changed and the writer was told `where`. */
async function changesNothing(at, place, what, where, { told = true, files = [ADA, LONG_PAGE, LONG_NOTE] } = {}) {
  const { page, library } = at;
  await place.go(page);
  const now = () => page.evaluate(([book, shown, holder]) => ({
    book: document.querySelector(book).textContent,
    shown: document.querySelector(`${shown} .hoard-wiki-page`).textContent + (document.querySelector(`${shown} .cm-content`)?.textContent ?? ''),
    scrolled: document.querySelector(`${shown} .hoard-col-scroll`).scrollTop,
    keyboard: document.activeElement.matches(holder),
  }), [BOOK, PAGE, place.holder]);
  const disk = () => [at.bookFile(), ...files.map((id) => onDisk(library, id))];
  const [was, had] = [await now(), disk()];
  expect(was.keyboard, 'the keyboard got there').toBe(true);
  for (const [by, ask] of Object.entries(ASKS[what])) {
    await page.evaluate((s) => { document.querySelector(s).textContent = ''; }, place.says);
    await ask(at);
    if (told) {
      await expect.soft(page.locator(place.says), `${by} says where`).toHaveText(`${SAID[what]} ${where}`, { timeout: 1000 });
      await expect.soft(page.locator(place.says), `${by} says it in sight`).toBeInViewport({ ratio: 1, timeout: 1000 });
    }
    expect.soft(await now(), by).toEqual(was);
  }
  await page.waitForTimeout(1000); // longer than the wait before a save
  expect.soft(await now(), 'once saved').toEqual(was);
  expect.soft(disk(), 'on disk').toEqual(had);
  if (await menu(page).count()) await page.keyboard.press('Escape');
}

for (const [name, kind] of Object.entries(KINDS)) {
  for (const [spot, place] of Object.entries(PLACES)) {
    test(`from ${spot}, undo and redo leave ${name} and a closed book as they are`, async () => {
      await onNotes(async (at) => {
        const { page, library } = at;
        await kind.open(page);
        await changesNothing(at, place, 'undo', 'in a book that is closed now.');
        const line = kind.line(page);
        await typeIn(page, line, ' Kelpword');
        await expect.poll(() => onDisk(library, kind.id)).toContain('Kelpword');
        await wheelDown(page, line);
        await changesNothing(at, place, 'undo', `on the page. ${GET_BACK.undo}`);
        await typeIn(page, line);
        await page.keyboard.press('Control+z');
        await expect(line, 'the page\'s own undo is still there').toHaveText('Line 1 of the wall.');
        await expect.poll(() => onDisk(library, kind.id)).not.toContain('Kelpword');
        await wheelDown(page, line);
        // the note editor's own history, which alone holds what it undid, never hears of the press
        await changesNothing(at, place, 'redo', `on the page. ${GET_BACK.redo}`, { told: kind.id === LONG_PAGE });
        await typeIn(page, line);
        await page.keyboard.press('Control+Shift+Z');
        await expect(line, 'and its redo').toHaveText('Line 1 of the wall. Kelpword');
      });
    });
  }

  test(`from a button of the note's side, an undo takes back the last change of ${name} and shows its line`, async () => {
    await onNotes(async ({ page, library }) => {
      await kind.open(page);
      const line = kind.line(page);
      await typeIn(page, line, ' Kelpword');
      await expect.poll(() => onDisk(library, kind.id)).toContain('Kelpword');
      await wheelDown(page, line);
      // a change after it, further down, is taken back first, and leaves the caret there
      const later = kind.line(page, 30);
      await typeIn(page, later, ' Rope');
      await page.locator(`${PAGE} .hoard-col-actions`).focus();
      await page.keyboard.press('Control+z');
      await expect(later).toHaveText('Line 30 of the wall.');
      await page.waitForTimeout(200);
      await expect(line).not.toBeInViewport();
      await page.keyboard.press('Control+z');
      await expect(line).toHaveText('Line 1 of the wall.');
      await expect.poll(() => uncovered(line), 'the line can be read, and not from under the toolbar').toBe(true);
      await expect.poll(() => onDisk(library, kind.id)).not.toContain('Kelpword');
    });
  });
}

test('Esc from the text and Ctrl+Z at once: nothing is undone, the list says where it was made, and F6 and Ctrl+Z undo it', async () => {
  await onNotes(async ({ page, library }) => {
    await openNote(page, 'Sea wall', 'Wiki');
    const line = page.locator(LINES).nth(1);
    await typeIn(page, line, ' Kelpword');
    await page.keyboard.press('Escape');
    await expect(row(page, 'Sea wall')).toBeFocused();
    await page.keyboard.press('Control+z');
    await expect(page.locator(SAYS.list)).toHaveText(`${SAID.undo} on the page. ${GET_BACK.undo}`);
    await expect(page.locator(SAYS.list)).toBeInViewport({ ratio: 1 });
    await expect(row(page, 'Sea wall')).toBeInViewport({ ratio: 1 });
    const left = (selector) => page.evaluate((s) => { const r = document.createRange(); r.selectNodeContents(document.querySelector(s)); return Math.round(r.getBoundingClientRect().left); }, selector);
    expect(await left(SAYS.list), 'its words start where the names of the folders do').toBe(await left(`${LIST} .hoard-tree-label`));
    await page.waitForTimeout(1000);
    expect(onDisk(library, LONG_PAGE)).toContain('Kelpword');
    await page.keyboard.press('F6');
    await page.keyboard.press('Control+z');
    await expect(line).toHaveText('Line 1 of the wall.');
    await expect(page.locator(SAYS.list), 'what was said goes once it no longer holds').toHaveText('');
    await expect.poll(() => onDisk(library, LONG_PAGE)).toBe(NOTES[LONG_PAGE]);
  });
});

test('a note shown before keeps its words, whatever is asked for from the list', async () => {
  await onNotes(async (at) => {
    const { page, library } = at;
    await openNote(page, 'Ada Vell', 'Wiki');
    await typeIn(page, page.locator(LINES).last(), ' Kelpword');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Rope.');
    await expect.poll(() => onDisk(library, ADA)).toContain('Rope.');
    await openNote(page, 'Sea wall', 'Wiki');
    await changesNothing(at, PLACES['a press on a row'], 'undo', 'in a book that is closed now.');
    await expect(page.locator(LINES)).toHaveCount(60);
  });
});

test('undo and redo in a note never bring in the words of the note shown before', async () => {
  await onNotes(async ({ page, library }) => {
    // the wall's last two lines joined, and a line made after them, which an undo and a redo would each put at a page's end
    await openNote(page, 'Sea wall', 'Wiki');
    await page.locator(LINES).last().click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Rope.');
    await expect.poll(() => onDisk(library, LONG_PAGE)).toContain('Rope.');
    const wall = onDisk(library, LONG_PAGE);
    await openNote(page, 'Ada Vell', 'Wiki');
    await typeIn(page, page.locator(LINES), ' Kelpword');
    const said = [];
    for (const key of ['z', 'z', 'z', 'z', 'z', 'y', 'y', 'y', 'y', 'y']) {
      await page.keyboard.press(`Control+${key}`);
      said.push(await page.locator(LINES).allTextContents());
    }
    const [bare, typed] = ['Ada keeps the harbour lamp.', 'Ada keeps the harbour lamp. Kelpword'];
    expect(said).toEqual([...Array(5).fill([bare]), ...Array(5).fill([typed])]);
    await expect.poll(() => onDisk(library, ADA)).toBe(VAULT[ADA].replace('lamp.', 'lamp. Kelpword'));
    expect(onDisk(library, LONG_PAGE)).toBe(wall);
  });
});

test('what is said on the note is in sight on a long one, and goes with the next words typed', async () => {
  await onNotes(async ({ page }) => {
    await openNote(page, 'Sea wall', 'Wiki');
    await page.keyboard.press('Control+z');
    await expect(page.locator(SAYS.list)).toHaveText(`${SAID.undo} in a book that is closed now.`);
    await page.locator(`${PAGE} .hoard-wiki-title`).click();
    await page.keyboard.press('Control+z');
    await expect(page.locator(SAYS.list), 'said in one place at a time').toHaveText('');
    const said = page.locator(SAYS.page);
    await expect(said).toHaveText(`${SAID.undo} in a book that is closed now.`);
    await expect(said).toBeInViewport({ ratio: 1 });
    await typeIn(page, page.locator(LINES).first(), ' Kelpword');
    await expect(said).toHaveText('');
  });
});

for (const [name, kind] of Object.entries(KINDS)) {
  test(`with the keyboard in the text of ${name}, scrolled away, undo and redo bring the changed line into view`, async () => {
    await onNotes(async (at) => {
      const { page, library } = at;
      await kind.open(page);
      const line = kind.line(page);
      for (const what of ['undo', 'redo']) {
        for (const [by, ask] of Object.entries(ASKS[what])) {
          // the note editor's own history alone holds what it undid, and the Edit menu does not reach it
          if (kind.id === LONG_NOTE && by === 'the Edit menu\'s Redo') continue;
          await typeIn(page, line, ' Kelpword');
          await expect.poll(() => onDisk(library, kind.id)).toContain('Kelpword');
          if (what === 'redo') {
            await page.keyboard.press('Control+z');
            await expect(line).toHaveText('Line 1 of the wall.');
          }
          await wheelDown(page, line);
          await ask(at);
          await expect(line).toHaveText(`Line 1 of the wall.${what === 'redo' ? ' Kelpword' : ''}`);
          await expect.poll(() => uncovered(line), 'the line can be read').toBe(true);
          if (what === 'redo') await page.keyboard.press('Control+z');
          await expect(line).toHaveText('Line 1 of the wall.');
          await expect.poll(() => onDisk(library, kind.id)).not.toContain('Kelpword');
        }
      }
    });
  });
}

test('a paragraph longer than the window stays where it is as an undo in sight changes it, and is scrolled to a change out of sight', async () => {
  const vault = await launchVault({ notes: { ...VAULT, [ADA]: `<p data-block="b1">${'Ada keeps the harbour lamp. '.repeat(400)}End.</p>` } });
  try {
    const { page } = vault;
    await openNote(page, 'Ada Vell', 'Wiki');
    const { x, y } = await page.locator('#notes-page').boundingBox();
    await page.mouse.move(x + 300, y + 400);
    await page.mouse.wheel(0, 1500);
    await page.waitForTimeout(300);
    await page.mouse.click(x + 300, y + 400);
    await page.keyboard.type('Kelpword');
    const scrolled = () => page.locator(`${PAGE} .hoard-col-scroll`).evaluate((el) => Math.round(el.scrollTop));
    const was = await scrolled();
    expect(was).toBeGreaterThan(1000);
    await page.keyboard.press('Control+z');
    await expect(page.locator(LINES)).not.toContainText('Kelpword');
    await page.waitForTimeout(200);
    expect(Math.abs(await scrolled() - was)).toBeLessThan(40);

    const changed = () => page.evaluate(() => {
      const { left, top, bottom } = getSelection().getRangeAt(0).getBoundingClientRect();
      return !!document.elementFromPoint(left, (top + bottom) / 2)?.closest('.hoard-wiki-page');
    });
    for (const away of [-1200, 1400]) {
      await page.keyboard.type('Kelpword');
      await page.mouse.wheel(0, away);
      await expect.poll(changed).toBe(false);
      await page.keyboard.press('Control+z');
      await expect(page.locator(LINES)).not.toContainText('Kelpword');
      await expect.poll(changed, 'the words changed can be read').toBe(true);
    }
  } finally {
    await vault.fixture.close();
  }
});

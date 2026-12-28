import { test, expect } from '@playwright/test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { EDITOR, PAGE, placeButton } from '../support/notes-vault.mjs';
import { choose, CHOSEN, FIELD, launch, openPalette, PALETTE, run } from '../support/palette.mjs';

// Rules for what the command palette (src/palette) leaves behind it:
// - no key that was down as it closed reaches the page, however long it is held, whichever way the
//   command is carried out; nor does a second quick Enter, or the second click of a double click;
// - in every field, words typed before it opened are saved as they are when the window is left, no
//   redraw under it drops them, and the writer goes on typing where they were; and one emptied after
//   it has been open does what it would have done;
// - a dialog that comes up under it closes it with nothing run, and has the keyboard;
// - should it fail as it opens, nothing of it stays, and the log says so.

const FIRST = '#chapters .chapter-body p';
const words = (page) => page.locator('#chapters').evaluate((el) => [el.textContent, el.querySelectorAll('p, .chapter').length]);
const closed = (page) => expect(page.locator(PALETTE)).toHaveCount(0);
async function hold(page, key, times = 6) {
  for (let i = 0; i < times; i++) await page.keyboard.down(key);
  await page.keyboard.up(key);
}
const width = async ({ app, page }, wide, zoom = 1) => {
  await app.evaluate(({ BrowserWindow }, wide) => { const w = BrowserWindow.getAllWindows()[0]; w.setMinimumSize(300, 300); w.setContentSize(...wide); }, wide);
  await page.waitForFunction((wide) => innerWidth === wide[0] && innerHeight === wide[1], wide);
  await page.evaluate((zoom) => document.documentElement.style.setProperty('--ui-zoom', String(zoom)), zoom);
};

test('book: Enter held on a command, by a menu message, by a call or by a key it presses, leaves the chosen words', async () => {
  const vault = await launch('book');
  const { page } = vault;
  try {
    for (const [how, command] of [['message', 'Page: Paper'], ['message', 'Copy'], ['call', 'Hide Comments'], ['key', 'Bold'], ['key', 'Italic'], ['key', 'Insert a placeholder note']]) {
      await choose(page, FIRST, 4, 11);
      const [, blocks] = await words(page);
      await openPalette(page);
      await page.locator(FIELD).fill(command);
      if (!(await page.locator(`${CHOSEN} .palette-words`).innerText()).includes(command)) throw new Error(`${command} is not the first row`);
      await hold(page, 'Enter');
      await closed(page);
      const after = await words(page);
      expect(after[0], `${command}, by a ${how}`).toContain('harbour');
      expect(after[1], `${command}, by a ${how}`).toBe(blocks);
    }
  } finally {
    await vault.fixture.close();
  }
});

for (const [side, target] of [['book', FIRST], ['notes', `${EDITOR} .cm-line`]]) {
  test(`${side}: Enter held on Undo and Redo, or pressed twice, does the command once and nothing else; a later Enter types its line`, async () => {
    const vault = await launch(side);
    const { page } = vault;
    try {
      const text = () => page.locator(side === 'book' ? '#chapters' : EDITOR).evaluate((el) => [...el.querySelectorAll('p, .cm-line')].map((p) => p.textContent));
      const written = await text();
      await choose(page, target, 3);
      await page.keyboard.type(' old');
      const typed = await text();
      expect(typed).not.toEqual(written);
      for (const [command, left] of [['Undo', written], ['Redo', typed], ['Undo', written]]) {
        await openPalette(page);
        await page.locator(FIELD).fill(command);
        await hold(page, 'Enter');
        await closed(page);
        await page.waitForTimeout(100);
        expect(await text(), `${command}, held`).toEqual(left);
      }
      await run(page, 'Redo');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(400);
      expect(await text(), 'a second quick Enter').toEqual(typed);
      // the twin: Enter pressed once the writer has seen it close is theirs
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await text()).length).toBe(typed.length + 1);
    } finally {
      await vault.fixture.close();
    }
  });
}

test('what is typed straight after a command arrives whole: a space, a line, a space first of all', async () => {
  const vault = await launch('book');
  const { page } = vault;
  try {
    // one that asks nothing of the menu, which can keep the keys waiting
    await page.evaluate(() => {
      window.NeoPalette.add(() => [{ id: 'test.at-once', words: 'Done at once', key: null, place: '', blocked: null, run() { window.took = performance.now(); } }]);
      window.addEventListener('keyup', (e) => { window.lastKey = e.timeStamp; }, true);
    });
    const lines = () => page.locator('#chapters').evaluate((el) => [...el.querySelectorAll('.chapter-body p')].map((p) => p.textContent));
    for (const [keys, first] of [[['a', ' ', 'b'], 'Thea b harbour'], [[' ', 'a'], 'The a harbour'], [['a', 'Enter', 'b'], 'Thea'], [[' ', 'Enter', 'b'], 'The ']]) {
      await choose(page, FIRST, 3);
      const before = await lines();
      await openPalette(page);
      await page.locator(FIELD).fill('done at once');
      for (const key of ['Enter', ...keys]) await page.keyboard.press(key);
      expect(await page.evaluate(() => window.lastKey - window.took), 'typed within the quiet time').toBeLessThan(300);
      await expect.poll(async () => (await lines())[0], { message: keys.join('') }).toContain(first);
      expect((await lines()).length, keys.join('')).toBe(before.length + (keys.includes('Enter') ? 1 : 0));
      await page.waitForTimeout(300);
      for (let i = 0; i < 8 && JSON.stringify(await lines()) !== JSON.stringify(before); i++) await page.keyboard.press('Control+z');
      expect(await lines()).toEqual(before);
    }
  } finally {
    await vault.fixture.close();
  }
});

test('an Enter that a command presses itself reaches the page, though the Enter that ran it is still down', async () => {
  const vault = await launch('shelf');
  const { page } = vault;
  try {
    await page.evaluate(() => {
      window.heard = [];
      document.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.heard.push(e.isTrusted ? 'the held key' : 'its own'); });
      const pressEnter = () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })); };
      window.NeoPalette.add(() => [{ id: 'test.press-enter', words: 'Press Enter for me', key: null, place: '', blocked: null, run: pressEnter }]);
    });
    await openPalette(page);
    await page.locator(FIELD).fill('Press Enter for me');
    await hold(page, 'Enter');
    await closed(page);
    expect(await page.evaluate(() => window.heard)).toEqual(['its own']);
  } finally {
    await vault.fixture.close();
  }
});

test('Enter or Space held on Close, or pressed twice, in a narrow window, leaves the chosen words; a later one types over them', async () => {
  const vault = await launch('book');
  const { page } = vault;
  try {
    await width(vault, [480, 800]);
    for (const key of ['Enter', ' ']) {
      await choose(page, FIRST, 4, 11);
      const before = await words(page);
      await openPalette(page);
      await page.keyboard.press('Shift+Tab');
      await expect(page.locator(`${PALETTE} .m-cancel`)).toBeFocused();
      await hold(page, key);
      await page.keyboard.press(key);
      await closed(page);
      await page.waitForTimeout(400);
      expect(await words(page), `${key} held, and once more`).toEqual(before);
      await page.keyboard.press(key);
      await expect.poll(async () => (await words(page))[0]).not.toContain('harbour');
      await page.keyboard.press('Control+z');
      await expect.poll(() => words(page)).toEqual(before);
    }
  } finally {
    await vault.fixture.close();
  }
});

test('the second click of a double click on a row, on Close or beside the palette does nothing to what lies under it', async () => {
  const vault = await launch('shelf');
  const { page } = vault;
  try {
    // all of the window is a thing to press, under wherever the row is
    await page.evaluate(() => {
      const under = document.createElement('button');
      under.id = 'under';
      Object.assign(under.style, { position: 'fixed', inset: '0', opacity: '0', zIndex: '40' });
      window.pressed = [];
      for (const name of ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick']) under.addEventListener(name, () => { window.pressed.push(name); });
      document.body.append(under);
    });
    await width(vault, [600, 800]);
    const twice = async (box) => page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    for (const what of [`${PALETTE} .palette-row:has-text("Page: Light")`, `${PALETTE} .m-cancel`]) {
      await openPalette(page);
      await page.locator(FIELD).fill('page light');
      const box = await page.locator(what).boundingBox();
      await twice(box);
      await closed(page);
      expect(await page.evaluate(() => window.pressed), what).toEqual([]);
      // the twin: a press of its own, once that is over
      await page.waitForTimeout(700);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      expect(await page.evaluate(() => window.pressed.splice(0))).toContain('click');
    }
    await width(vault, [1440, 900]);
    await openPalette(page);
    await page.mouse.dblclick(8, 890);
    await closed(page);
    expect(await page.evaluate(() => window.pressed)).toEqual([]);
  } finally {
    await vault.fixture.close();
  }
});

test('in a small window and with large type it is all in the window, fills one that is narrow, and shows whole rows and whole words', async () => {
  const vault = await launch('shelf');
  const { page } = vault;
  try {
    for (const [wide, zoom] of [[[1440, 900], 1], [[1440, 900], 2], [[800, 450], 2], [[641, 600], 1.5], [[480, 800], 1], [[480, 800], 2]]) {
      await width(vault, wide, zoom);
      await openPalette(page);
      const seen = await page.evaluate(() => {
        const box = (el) => { const { left, top, right, bottom } = el.getBoundingClientRect(); return { left, top, right, bottom }; };
        const list = box(document.querySelector('.palette-list'));
        const broken = [...document.querySelectorAll('.palette-words')].flatMap((el) => {
          const text = el.firstChild;
          return [...text.data.matchAll(/[^\s-]+/g)].filter(({ 0: word, index }) => {
            const range = document.createRange();
            range.setStart(text, index);
            range.setEnd(text, index + word.length);
            return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1;
          }).map(([word]) => word);
        });
        return { broken, palette: box(document.querySelector('.palette')), rows: [...document.querySelectorAll('.palette-row')].map(box).filter((r) => r.top >= list.top - 1 && r.bottom <= list.bottom + 1).length, sideways: document.querySelector('.palette-list').scrollWidth > document.querySelector('.palette-list').clientWidth };
      });
      await page.keyboard.press('Escape');
      const at = `${wide} at ${zoom}`;
      const { left, top, right, bottom } = seen.palette;
      expect([left >= 0, top >= 0, right <= wide[0] + 1, bottom <= wide[1] + 1], at).toEqual([true, true, true, true]);
      if (wide[0] <= 640) expect([left, top, Math.round(right), Math.round(bottom)], at).toEqual([0, 0, ...wide]);
      expect(seen.rows, at).toBeGreaterThanOrEqual(wide[1] / zoom < 300 ? 1 : 2);
      expect(seen.sideways, at).toBe(false);
      expect(seen.broken, at).toEqual([]);
    }
  } finally {
    await vault.fixture.close();
  }
});

// ---- a dialog that comes up while it is open --------------------------------------------------
const DIALOGS = {
  'a choice to make': [() => { optionModal('Which?', null, [{ label: 'This', value: 'this' }]).then((v) => { window.answer = v; }); }, 'this'],
  'a name to give': [() => { askInput('A name', '').then((v) => { window.answer = v ?? 'none'; }); }, null],
  'one that was in the page, hidden': [() => {
    const bd = document.createElement('div');
    bd.className = 'modal-backdrop';
    bd.hidden = true;
    bd.innerHTML = '<div class="modal"><h2>Waiting</h2><button class="m-ok">Fine</button></div>';
    bd.querySelector('button').onclick = () => { window.answer = 'fine'; bd.remove(); };
    document.body.append(bd);
    setTimeout(() => { bd.hidden = false; }, 50);
  }, 'fine'],
  // a plugin's, with no mark on it but what the browser knows
  'the browser\'s own, to be answered': [() => {
    const el = document.createElement('dialog');
    el.innerHTML = '<p>Waiting</p><button>Fine</button>';
    el.querySelector('button').onclick = () => { window.answer = 'fine'; el.close(); el.remove(); };
    document.body.append(el);
    setTimeout(() => { el.showModal(); }, 50);
  }, 'fine'],
  'the browser\'s own, with a field': [() => {
    const el = document.createElement('dialog');
    el.innerHTML = '<input>';
    el.onkeydown = (e) => { e.stopPropagation(); };
    el.onclose = () => { el.remove(); };
    document.body.append(el);
    el.showModal();
  }, null],
};
test('a dialog that comes up while it is open closes it with nothing run, and has the keys', async () => {
  const { page, fixture } = await launch('book');
  try {
    for (const [name, [show, answer]] of Object.entries(DIALOGS)) {
      await choose(page, FIRST, 4, 11);
      const before = await words(page);
      await openPalette(page);
      await page.keyboard.type('cut');
      await page.evaluate(show);
      await closed(page);
      const dialog = page.locator('.modal-backdrop:not([hidden]), dialog[open]');
      await expect(dialog, name).toHaveCount(1);
      expect(await dialog.evaluate((el) => el.contains(document.activeElement)), `${name} has the keyboard`).toBe(true);
      // the letters and the Enter that were on their way to the palette answer nothing
      if (answer) await page.keyboard.press('t');
      await page.keyboard.press('Enter');
      await expect(dialog, name).toHaveCount(1);
      await page.waitForTimeout(400);
      if (answer) {
        await page.keyboard.press('Enter');
        await expect.poll(() => page.evaluate(() => window.answer), name).toBe(answer);
        await page.evaluate(() => { window.answer = null; });
      } else {
        await page.keyboard.type('Rope');
        await expect(dialog.locator('input')).toHaveValue('Rope');
        await page.keyboard.press('Escape');
      }
      await expect(dialog, name).toHaveCount(0);
      expect(await words(page), name).toEqual(before);
      // the browser hands the focus back as its own goes, and so the palette does for it
      if (/browser/.test(name)) expect(await page.evaluate(() => [document.activeElement.className, String(getSelection())]), name).toEqual([expect.stringContaining('chapter-body'), 'harbour']);
      expect(await page.evaluate(() => localStorage.getItem('neo.palette.lately'))).toBe(null);
    }
  } finally {
    await fixture.close();
  }
});

test('a box of the browser\'s that waits for nothing neither closes it nor keeps it from opening', async () => {
  const { page, fixture } = await launch('shelf');
  try {
    await openPalette(page);
    await page.evaluate(() => { const el = document.createElement('dialog'); el.textContent = 'By the way'; document.body.append(el); el.show(); });
    await page.waitForTimeout(100);
    await expect(page.locator(PALETTE)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await closed(page);
    await openPalette(page);
  } finally {
    await fixture.close();
  }
});

test('should it fail as it opens, it goes, says so and is in the log, and the writer types on; it opens once it can', async () => {
  const vault = await launch('book');
  const { page, library } = vault;
  try {
    const log = path.join(library, 'neo-errors.log');
    await choose(page, FIRST, 3);
    await page.evaluate(() => {
      window.broken = true;
      window.NeoPalette.add(() => [{ id: 'test.no-words', words: window.broken ? undefined : 'Mended', key: null, place: '', blocked: null, run() {} }]);
    });
    await page.keyboard.press('Control+p');
    await expect(page.locator('#hint')).toContainText('Run a command did not work');
    await closed(page);
    expect(await page.evaluate(() => Object.hasOwn(document, 'activeElement'))).toBe(false);
    await expect.poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : '')).toContain('palette: opening it');
    await page.keyboard.type('Q');
    await expect(page.locator(FIRST).first()).toContainText('TheQ harbour');
    await page.evaluate(() => { window.broken = false; });
    await openPalette(page);
    await page.keyboard.type('mended');
    await expect(page.locator(`${CHOSEN} .palette-words`)).toHaveText('Mended');
  } finally {
    await vault.fixture.close();
  }
});

// ---- words typed before it opened -------------------------------------------------------------
const files = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && /\.(json|html)$/.test(e.name) && !e.parentPath.includes('.git')).map((e) => path.join(e.parentPath, e.name));
const onDisk = (library, words) => files(library).some((file) => readFileSync(file, 'utf8').includes(words));
/** Another device writes: the first of these words that a file of the library holds become the second. */
async function elsewhere({ library, page }, from, to) {
  const file = files(library).find((f) => readFileSync(f, 'utf8').includes(from));
  writeFileSync(file, readFileSync(file, 'utf8').replace(from, to));
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
}
const outline = (view) => async (page) => {
  await page.evaluate(async (view) => { library.features = { ...library.features, cards: true }; library.outlineView = view; await switchTab('outline'); renderOutline(); }, view);
};
const paneOpen = (id) => (page) => page.evaluate((id) => document.getElementById(id).classList.add('open'), id);

/** Every field that is saved when the focus leaves it, or that a redraw could take: how the writer gets there, and whether its words are in a file once the palette is open. */
const FIELDS = {
  book: {
    'the text of a chapter': [(page) => choose(page, FIRST, 31), 'file'],
    'a chapter\'s title': [(page) => page.locator('.ch-title').first().focus(), 'file'],
    'a chapter\'s outline note in the Chapters pane': [async (page) => { await paneOpen('nav-pane')(page); await page.locator('#nav-list .nav-note').first().focus(); }, 'file'],
    'the book\'s title': [(page) => choose(page, '#tp-title', 14), 'file'],
    'the book\'s subtitle': [(page) => page.locator('#tp-subtitle').focus(), 'file'],
    'the book\'s author': [(page) => choose(page, '#tp-author', 11), 'file'],
    'a line of the Outline': [async (page) => { await outline('list')(page); await page.locator('.ol-text').first().focus(); }, 'file'],
    'a card of the Outline': [async (page) => { await outline('cards')(page); await page.evaluate(() => openCard(document.querySelector('.ob-cell[data-kind="chapter"]'))); }, 'file'],
    'a new card of the Outline': [async (page) => { await outline('cards')(page); await page.evaluate(() => newCardAfter(document.querySelector('.ob-cell[data-kind="chapter"]'))); }, 'file'],
    'a card beside the page': [async (page) => {
      await page.evaluate(() => { library.features = { ...library.features, cards: true }; });
      await choose(page, FIRST, 3);
      await paneOpen('side-pane')(page);
      await page.evaluate(() => sideCardsUpdate(true));
      await page.locator('.side-card textarea').first().focus();
    }, 'file'],
    'a footnote': [async (page) => {
      await page.evaluate(() => { library.features = { ...library.features, footnotes: true }; });
      await choose(page, FIRST, 11);
      await page.keyboard.press('Control+Shift+N');
      await expect(page.locator('.fn-text')).toBeFocused();
    }, 'file, and the box goes'],
    'a placeholder\'s note': [async (page) => {
      await choose(page, FIRST, 11);
      await page.keyboard.press('Control+Shift+X');
      await page.locator('#sticky-list textarea').first().focus();
    }, 'file'],
    'the book\'s notes': [async (page) => { await page.evaluate(() => switchTab('notes')); await page.locator('#aux-editor').click(); }, 'file'],
    'a chapter\'s outline note beside its notes': [async (page) => {
      await page.evaluate(async () => { library.features = { ...library.features, notesPages: true }; await switchTab('notes'); await openNotesPage(book.chapterOrder[0]); });
      await paneOpen('side-pane')(page);
      await page.locator('.ns-outline').focus();
    }, 'file'],
  },
  shelf: {
    'a shelf\'s name': [(page) => choose(page, '.shelf-label', 15), 'file'],
    'the name of a shelf bound as one book': [async (page) => {
      await page.evaluate(async () => {
        const [shelf] = library.shelves;
        await placeTitle(shelf, (await neo.createBook({ title: 'Synthetic book', author: 'Test author' })).id);
        await bindShelf(shelf);
      });
      await expect(page.locator('.shelf.bound .shelf-label')).toHaveCount(1);
      await page.waitForTimeout(500);
      await choose(page, '.shelf-label', 15);
    }, 'file'],
  },
  notes: {
    'the text of a note': [(page) => choose(page, `${EDITOR} .cm-line`, 24), 'file'],
    'a cell of a table': [async (page) => { await page.locator(`${EDITOR} td`, { hasText: 'stroke' }).click(); await page.keyboard.press('End'); }, 'file'],
    'the HTML of a note': [async (page) => {
      await run(page, 'Show raw HTML');
      await page.locator(`${EDITOR} .cm-line`, { hasText: 'dawn' }).click();
      await page.keyboard.press('End');
    }, 'file'],
    // these are kept by a button of their own, so what counts is that they are still there
    'a comment being written': [async (page) => { await choose(page, `${EDITOR} .cm-line`, 4, 8); await page.locator(`${PAGE} .hoard-pane-add`).click(); await expect(page.locator('#hoard-pane-compose-text')).toBeFocused(); }, 'field'],
    'a note\'s new name in the list': [async (page) => {
      await page.locator('#notes-list .hoard-tree-name', { hasText: 'Strokes' }).click({ button: 'right' });
      await page.locator('.pop-menu button', { hasText: 'Rename' }).click();
      await expect(page.locator('#notes-list .hoard-tree-input')).toBeFocused();
      await page.keyboard.press('End');
    }, 'field'],
  },
};

const twoChapters = (page) => page.evaluate(async () => {
  const meta = await neo.readBookMeta(book.id);
  meta.chapterOrder.push('chapter-two');
  await neo.writeChapter(book.id, 'chapter-two', '<p>Second chapter.</p>');
  await neo.writeBookMeta(book.id, meta);
  const { id } = book;
  await backToShelf();
  await openBook(id);
});
/** What the field with the focus holds, and what stands before its caret. */
const inField = (page) => page.evaluate(() => {
  const el = document.querySelector(':focus');
  if (!el) return null;
  if ('value' in el) return { all: el.value, before: el.value.slice(0, el.selectionStart) };
  const range = document.createRange();
  range.selectNodeContents(el);
  const { focusNode, focusOffset } = getSelection();
  range.setEnd(focusNode, focusOffset);
  return { all: el.textContent, before: range.toString() };
});

for (const [side, fields] of Object.entries(FIELDS)) {
  for (const [field, [go, kept]] of Object.entries(fields)) {
    test(`${side}: ${field}: words typed there are kept through the palette and a change from another device, and the next letter follows them`, async () => {
      const vault = await launch(side);
      const { page, library } = vault;
      try {
        if (side === 'book') { await twoChapters(page); await expect(page.locator('#chapters .chapter')).toHaveCount(2); await page.waitForTimeout(500); }
        await go(page);
        await page.keyboard.type('lantern');
        const before = await inField(page);
        expect(before.before.endsWith('lantern'), JSON.stringify(before)).toBe(true);
        await openPalette(page);
        await page.keyboard.type('bo');
        if (kept !== 'field') await expect.poll(() => onDisk(library, 'lantern'), { message: 'saved while the palette is open', timeout: 4000 }).toBe(true);
        if (side === 'book') {
          await elsewhere(vault, 'Second chapter.', 'Second chapter, from elsewhere.');
          await expect(page.locator('#chapters')).toContainText('from elsewhere');
        } else if (side === 'notes') {
          await elsewhere(vault, 'Below the table.', 'Below the table, from elsewhere.');
          await page.evaluate(() => window.hoard.wiki.pane.reload());
          await expect(page.locator(EDITOR).first()).toContainText('from elsewhere');
        } else {
          await elsewhere(vault, '"shelves": [', '"shelves": [ { "id": "shelf-9", "name": "From elsewhere", "bookIds": [] }, ');
          await expect(page.locator('.shelf-label').first()).toHaveText('From elsewhere');
        }
        await page.waitForTimeout(300);
        // what is typed is still the palette's
        await expect(page.locator(FIELD)).toBeFocused();
        await expect(page.locator(FIELD)).toHaveValue('bo');
        await page.keyboard.press('Escape');
        await closed(page);
        // with or without the palette, a chapter drawn again takes the footnote's box away
        if (/box goes/.test(kept)) { expect(onDisk(library, 'lantern')).toBe(true); return; }
        await page.keyboard.type('Q');
        const after = await inField(page);
        expect({ ...after, all: after?.all.replace(', from elsewhere', '') }).toEqual({ all: before.all.replace('lantern', 'lanternQ'), before: `${before.before}Q` });
        if (kept === 'field') return;
        await page.evaluate(() => { document.activeElement.blur(); });
        await expect.poll(() => onDisk(library, 'lanternQ')).toBe(true);
      } finally {
        await vault.fixture.close();
      }
    });
  }
}

test('to the page the palette is as another window over it: what had the focus hears it leave, and is the active element still', async () => {
  const { page, fixture } = await launch('notes');
  try {
    await page.locator('#notes-list input').first().focus();
    const seen = () => page.evaluate(() => document.activeElement.className);
    const before = await seen();
    expect(before).toMatch(/hoard/);
    await page.evaluate(() => {
      window.told = [];
      for (const name of ['blur', 'focusout', 'focus', 'focusin']) document.addEventListener(name, (e) => window.told.push(`${e.type} ${e.target.className} ${document.activeElement.className}`), true);
    });
    await openPalette(page);
    expect(await seen()).toBe(before);
    await page.keyboard.press('Escape');
    expect(await seen()).toBe(before);
    expect(await page.evaluate(() => window.told)).toEqual(['blur', 'focusout', 'focus', 'focusin'].map((name) => `${name} ${before} ${before}`));
    await placeButton(page, 'books').click();
    expect(await page.evaluate(() => Object.hasOwn(document, 'activeElement'))).toBe(false);
  } finally {
    await fixture.close();
  }
});

/** Cards of the Outline, each opened, typed in and emptied: how it is opened, and what is pressed on it then. */
const EMPTIED = {
  'a new card, put down with Esc': ['section', ['Escape']],
  'a new card, put down with Enter': ['section', ['Enter']],
  'a new card, Backspace once more': ['section', ['Backspace', 'Escape']],
  'a new card, on to a new chapter': ['section', ['Alt+Enter', 'Escape']],
  'a new card, with other words after all': ['section', ['r', 'o', 'p', 'e', 'Escape']],
  'a loose card, put down with Esc': ['loose', ['Escape']],
  'a loose card, with other words after all': ['loose', ['r', 'o', 'p', 'e', 'Escape']],
};
test('a card of the Outline typed in and then emptied is the same with the palette opened over it in between', async () => {
  test.setTimeout(90_000);
  const became = [];
  for (const palette of [false, true]) {
    const vault = await launch('book');
    const { page, library } = vault;
    try {
      await outline('cards')(page);
      const board = () => page.evaluate(() => ({
        cards: [...document.querySelectorAll('.ob-cell')].map((c) => `${c.dataset.kind} ${c.classList.contains('open') ? 'open ' : ''}${c.querySelector('.ob-letter')?.textContent ?? ''} ${c.querySelector('.ob-text').textContent}`),
        kept: [book.chapterNotes, book.sectionNotes, book.looseCards].map((all) => JSON.stringify(Object.values(all ?? {}).flat().map((note) => note.text ?? note).filter((note) => typeof note === 'string'))),
        page: [...document.querySelectorAll('#chapters .chapter-body')].map((body) => [...body.children].map((p) => `${p.className} ${p.textContent}`)),
      }));
      for (const [name, [kind, keys]] of Object.entries(EMPTIED)) {
        await page.evaluate((kind) => (kind === 'loose' ? addLooseCard() : newCardAfter(document.querySelector('.ob-cell[data-kind="chapter"]'))), kind);
        await page.keyboard.type('lantern');
        const over = async () => { await openPalette(page); await page.waitForTimeout(100); await page.keyboard.press('Escape'); await closed(page); };
        if (palette) {
          await over();
          await expect.poll(() => onDisk(library, 'lantern'), name).toBe(true);
        }
        for (let i = 0; i < 7; i++) await page.keyboard.press('Backspace');
        // emptied, it is still the writer's to go on with
        if (palette) await over();
        for (const key of keys) await page.keyboard.press(key);
        await page.waitForTimeout(400);
        became.push([palette, name, await board()]);
      }
      await expect.poll(() => onDisk(library, 'lantern')).toBe(false);
      expect(onDisk(library, 'rope')).toBe(true);
    } finally {
      await vault.fixture.close();
    }
  }
  const of = (way) => became.filter(([palette]) => palette === way).map(([, name, board]) => [name, board]);
  expect(of(true)).toEqual(of(false));
  // the baseline itself: no card without words is kept, and the words that were are there
  for (const [name, { kept }] of of(false)) expect(kept.join(), name).not.toContain('""');
  expect(of(false).at(-1)[1].kept).toEqual([expect.any(String), '["rope"]', '["rope"]']);
});

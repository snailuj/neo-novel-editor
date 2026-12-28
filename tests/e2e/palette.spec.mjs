import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { launchProfile } from '../support/electron-profile.mjs';
import { EDITOR, LINES, launchVault } from '../support/notes-vault.mjs';
import { choose, CHOSEN, FIELD, launch, openPalette, PALETTE, rows, run } from '../support/palette.mjs';

// Rules for the command palette (src/palette), Ctrl+P:
// - wherever the writer is, closing it puts the focus and the caret back exactly, and nothing else of
//   the page hears that the focus moved (what it leaves behind it: palette-leaves.spec.mjs);
// - each item of the menu that can be used is in it once, and does what the menu's item does;
// - a command that can't work here says why, and does nothing;
// - it does not open over a dialog, and its keys and letters are its own.

/** Where the writer is: the element with the focus, its caret, and what is chosen, each by its place in the page. */
const here = (page) => page.evaluate(() => {
  const way = (node) => { const out = []; for (let n = node; n?.parentNode; n = n.parentNode) out.unshift([...n.parentNode.childNodes].indexOf(n)); return out.join('.'); };
  const el = document.activeElement;
  const s = getSelection();
  return {
    focus: way(el), field: 'selectionStart' in el ? [el.selectionStart, el.selectionEnd, el.selectionDirection, el.value] : null,
    chosen: el.matches('input') ? null : [way(s.anchorNode), s.anchorOffset, way(s.focusNode), s.focusOffset],
    view: ['bookshelf-view', 'notes-view', 'editor-view'].filter((id) => !document.getElementById(id).hidden),
    scrolled: [...document.querySelectorAll('#paper-scroll, .hoard-col-scroll')].map((e) => e.scrollTop),
  };
});

/** Every place to open it from, by how the writer gets there. */
const PLACES = {
  notes: {
    'no field at all': () => {},
    'the filter, some of it chosen': async (page) => {
      await page.locator('#notes-list input').first().fill('bells');
      await page.locator('#notes-list input').first().evaluate((el) => el.setSelectionRange(1, 3, 'backward'));
    },
    'a row of the list': (page) => page.locator('#notes-list .hoard-tree-name').first().focus(),
    'the caret in a note': (page) => choose(page, `${EDITOR} .cm-line`, 2),
    'the end of bold words': async (page) => { await choose(page, `${EDITOR} .cm-line`, 7); await page.keyboard.press('ArrowRight'); },
    'the start of bold words': async (page) => { await choose(page, `${EDITOR} .cm-line`, 3); await page.keyboard.press('ArrowRight'); },
    'words of a note chosen backwards': (page) => choose(page, `${EDITOR} .cm-line`, 15, 4),
    'a cell of a table': async (page) => { await page.locator(`${EDITOR} td`, { hasText: 'stroke' }).click(); await page.keyboard.press('End'); await page.keyboard.press('ArrowLeft'); },
    'words of a cell': async (page) => { await page.locator(`${EDITOR} td`, { hasText: 'Monday' }).click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+ArrowRight'); },
  },
  book: {
    'the caret in the book': (page) => choose(page, '#chapters .chapter-body p', 4),
    'words of the book chosen backwards': (page) => choose(page, '#chapters .chapter-body p', 11, 4),
    'the find bar': async (page) => { await page.evaluate(() => { openSearch(); }); await page.locator('#searchbar input').first().fill('ropes'); },
  },
};
const CLOSED_BY = { Esc: (page) => page.keyboard.press('Escape'), 'Ctrl+P': (page) => page.keyboard.press('Control+p'), 'a click beside it': (page) => page.mouse.click(8, 890) };

for (const [side, places] of Object.entries(PLACES)) {
  test(`${side}: closing it puts the focus, the caret and what is chosen back, and no other part of the page hears of it`, async () => {
    const { page, fixture } = await launch(side);
    try {
      for (const [place, go] of Object.entries(places)) {
        for (const [how, close] of Object.entries(CLOSED_BY)) {
          await test.step(`${place}, closed by ${how}`, async () => {
            await go(page);
            const before = await here(page);
            await page.evaluate(() => {
              window.left = [];
              const at = document.activeElement;
              const names = ['blur', 'focusout', 'focus', 'focusin', 'input'];
              for (const name of names) document.removeEventListener(name, window.hears, true);
              window.hears = (e) => { if (e.type === 'input' || e.target !== at) window.left.push(`${e.type} ${e.target.id || e.target.className}`); };
              for (const name of names) document.addEventListener(name, window.hears, true);
            });
            await openPalette(page);
            await page.keyboard.type('bo');
            await expect(page.locator(FIELD)).toHaveValue('bo');
            await close(page);
            await expect(page.locator(PALETTE)).toHaveCount(0);
            expect(await here(page)).toEqual(before);
            expect(await page.evaluate(() => window.left)).toEqual([]);
          });
        }
      }
    } finally {
      await fixture.close();
    }
  });
}

test('what is typed next is what it would have been without the palette, at the edges of bold and in a cell too', async () => {
  const { page, fixture } = await launch('notes');
  try {
    const text = () => page.evaluate(() => window.hoard.paneMarks.state().note.text);
    const written = await text();
    expect(written).toContain('<b>bold</b>');
    for (const [place, go] of Object.entries(PLACES.notes).slice(3)) {
      const typed = [];
      for (const palette of [false, true]) {
        await go(page);
        if (palette) { await openPalette(page); await page.keyboard.press('Escape'); }
        await page.keyboard.type('q');
        await expect.poll(text).not.toBe(written);
        typed.push(await text());
        await page.keyboard.press('Control+z');
        await expect.poll(text).toBe(written);
      }
      expect(typed[1], place).toBe(typed[0]);
    }
  } finally {
    await fixture.close();
  }
});

/** What the menu's items ask of the window and of the system from now on is written down, and not done. */
async function record({ app, page }) {
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const asked = globalThis.asked = [];
    for (const name of ['showOpenDialog', 'showMessageBox']) dialog[name] = async () => { asked.push(name); return { canceled: true, response: 0 }; };
    const [win] = BrowserWindow.getAllWindows();
    win.setFullScreen = () => { asked.push('full screen'); };
    BrowserWindow.getFocusedWindow = () => win; // the tests' window is out of sight, and never has the keyboard
    const send = win.webContents.send.bind(win.webContents);
    win.webContents.send = (channel, message) => { if (channel === 'menu') asked.push(message); else send(channel, message); };
  });
  // from the palette the same comes back as the answer, and is handed to whoever listens for the menu
  await page.evaluate(() => { window.heard = []; window.neo.onMenu((message) => { window.heard.push(message); }); });
}
/** What was asked since the last time this was. */
const asked = async ({ app, page }) => [...await app.evaluate(() => globalThis.asked.splice(0)), ...await page.evaluate(() => window.heard.splice(0))];
/** The next thing asked. */
async function next(vault, words) {
  const all = [];
  await expect.poll(async () => all.push(...await asked(vault)), { message: words }).toBeGreaterThan(0);
  return all;
}

/** The menu as it stands: each item's words, with the submenu's before them, and whether it can be used. */
const menuItems = (app) => app.evaluate(({ Menu }) => {
  const list = (items, above, open) => items.filter((i) => i.visible && i.type !== 'separator').flatMap((i) => {
    const words = [...above, i.label.replace(/&&/g, '&')];
    return i.submenu ? list(i.submenu.items, words, open && i.enabled) : [{ id: i.id, words: (['Close', 'Zoom'].includes(i.label) ? words : words.slice(1)).join(': '), role: i.role ?? null, enabled: open && i.enabled }];
  });
  return list(Menu.getApplicationMenu().items, [], true);
});

for (const side of ['shelf', 'book', 'notes']) {
  test(`${side}: each item of the menu is in the palette once, and does what a click on it does`, async () => {
    test.setTimeout(90_000);
    const vault = await launch(side);
    const { app, page } = vault;
    try {
      if (side !== 'shelf') await choose(page, side === 'book' ? '#chapters .chapter-body p' : `${EDITOR} .cm-line`, 4);
      await record(vault);
      const items = await menuItems(app);
      expect(items.length).toBeGreaterThan(50);
      await openPalette(page);
      const shown = await rows(page);
      await page.keyboard.press('Escape');
      let ran = 0;
      for (const { id, words, role, enabled } of items) {
        const mine = shown.filter((row) => row.words === words);
        expect(mine.length, `${words} in the palette`).toBe(1);
        if (!enabled) expect(mine[0].works, words).toBe(false);
        if (!enabled || !mine[0].works || role || id.startsWith('plugin:')) continue;
        await app.evaluate(({ Menu }, id) => Menu.getApplicationMenu().getMenuItemById(id).click(), id);
        const clicked = await next(vault, words);
        await run(page, words);
        expect(await next(vault, words), words).toEqual(clicked);
        ran += 1;
      }
      expect(ran).toBeGreaterThan(side === 'notes' ? 15 : 25);
    } finally {
      await vault.fixture.close();
    }
  });

  test(`${side}: a command that can't work here says why, and neither Enter nor a click runs it`, async () => {
    const vault = await launch(side);
    const { page } = vault;
    try {
      await record(vault);
      await openPalette(page);
      const before = await rows(page);
      const dead = before.map((row, i) => [row, i]).filter(([row]) => !row.works);
      expect(dead.length).toBeGreaterThan(side === 'book' ? 0 : 20);
      const option = page.locator(`${PALETTE} .palette-row`);
      for (const [row, i] of dead) {
        await option.nth(i).click({ force: true });
        await expect(page.locator('#palette-why'), row.words).not.toBeEmpty();
        await page.keyboard.press('Enter');
        await expect(page.locator(FIELD)).toBeFocused();
      }
      expect(await rows(page)).toEqual(before);
      await page.keyboard.press('Escape');
      expect(await asked(vault)).toEqual([]);
      expect(await page.evaluate(() => localStorage.getItem('neo.palette.lately'))).toBe(null);
      // the twin: one that can work here runs from the same list, by a click
      await openPalette(page);
      await page.locator(`${PALETTE} .palette-words`, { hasText: /^About NEO$/ }).click();
      expect(await next(vault, 'About NEO')).toEqual([{ type: 'about' }]);
    } finally {
      await vault.fixture.close();
    }
  });
}

test('NEO\'s own keys: each one in the shortcuts window is in the palette, or is one that only the hands use', async () => {
  const { page, fixture } = await launch('book');
  try {
    await choose(page, '#chapters .chapter-body p', 4);
    await openPalette(page);
    const inPalette = new Set((await rows(page)).map((row) => row.key).filter(Boolean));
    await page.keyboard.press('Escape');
    const keys = await page.evaluate(() => bookShortcutSections().flatMap((s) => s.rows.map((r) => ({ keys: [r[0]].flat(), does: r[1] }))));
    // moving about by the keyboard, a second key for the same thing, and what typing itself does
    const HANDS = new Set(['F6', 'Ctrl+P']);
    const missing = keys.filter(({ keys }) => keys.some((k) => /^(?:Ctrl|Shift)\+(?!Tab)/.test(k)) && !keys.some((k) => inPalette.has(k) || HANDS.has(k)));
    expect(keys.length).toBeGreaterThan(20);
    expect(missing).toEqual([]);
    expect(keys).toContainEqual({ keys: ['Ctrl+P'], does: 'Run a command' });
  } finally {
    await fixture.close();
  }
});

test('the commands of the book\'s text act where the caret was: undo, redo, cut, paste and bold', async () => {
  const { page, fixture } = await launch('book');
  try {
    const first = page.locator('#chapters .chapter-body p').first();
    const html = () => first.evaluate((el) => el.innerHTML);
    await choose(page, '#chapters .chapter-body p', 3);
    await page.keyboard.type(' old');
    await expect(first).toHaveText('The old harbour floods twice a day.');
    await run(page, 'Undo');
    await expect(first).toHaveText('The harbour floods twice a day.');
    // letters typed in the palette are not typing in the book, which would end the redo
    await run(page, 'Redo');
    await expect(first).toHaveText('The old harbour floods twice a day.');
    await choose(page, '#chapters .chapter-body p', 4, 8);
    await run(page, 'Cut');
    await expect(first).toHaveText('The harbour floods twice a day.');
    await run(page, 'Paste');
    await expect(first).toHaveText('The old harbour floods twice a day.');
    await choose(page, '#chapters .chapter-body p', 4, 7);
    await run(page, 'Bold');
    expect(await html()).toMatch(/The <(b|strong)>old<\/\1> harbour/);
  } finally {
    await fixture.close();
  }
});

/** The note's own commands as the palette has them now. */
const noteRows = async (page) => { await openPalette(page); const all = await rows(page); await page.keyboard.press('Escape'); return all.filter((row) => row.place === 'In a note'); };
const noteText = (page) => page.evaluate(() => window.hoard.paneMarks.state().note.text);
/** All that a command could change: the text, what has the keyboard, a list of notes to link to, what NEO says, and whether the HTML shows. */
const noteNow = (page) => page.evaluate(() => {
  const words = (what) => [...document.querySelectorAll(what)].filter((el) => el.checkVisibility()).map((el) => el.textContent).join(' ');
  return { text: window.hoard.paneMarks.state().note.text, focus: document.activeElement.className, links: words('.hne-hanging'), said: words('#hint'), mode: words('.hoard-note-mode'), properties: document.querySelector('.hoard-props-fold')?.ariaExpanded, picker: !!document.getElementById('template-choose'), panel: !!words('.hoard-note-panel') };
});
/** A command that works wherever the caret is and however the note is shown. */
const PANEL = 'Show or hide outline and backlinks';
/** The note as it was written again, with the caret where `go` puts it. */
async function again(page, go, written) {
  if (await page.locator('.hne-chooser, .hne-words-strip, #template-choose').count()) await page.keyboard.press('Escape');
  if (!/^cm-content/.test((await noteNow(page)).focus)) await choose(page, `${EDITOR} .cm-line`, 0);
  for (let i = 0; i < 4 && await noteText(page) !== written; i++) await page.keyboard.press('Control+z');
  expect(await noteText(page)).toBe(written);
  await go();
  await page.evaluate(() => { document.getElementById('hint').hidden = true; });
}
/** All the words of a table's cell chosen. */
async function chooseCell(page, tag, words) {
  await page.locator(`${EDITOR} ${tag}`, { hasText: words }).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
}

test('a note\'s commands: each with a key does what the key does, and a table\'s what its button does', async () => {
  const { page, fixture } = await launch('notes');
  try {
    const written = await noteText(page);
    const cell = () => chooseCell(page, 'td', 'stroke');
    const inWords = () => choose(page, `${EDITOR} .cm-line`, 9, 15);
    const strip = async (words) => {
      const button = page.locator(`${EDITOR} .hne-table-act`).and(page.locator(`[aria-label="${words}"], :text-is("${words}")`));
      if (!await button.isVisible()) await page.locator(`${EDITOR} .hne-table-more`).click();
      await button.click();
    };
    const ways = [];
    await inWords();
    for (const { words, key } of (await noteRows(page)).filter((row) => row.works && row.key && !/HTML/.test(row.words))) {
      ways.push([words, inWords, () => page.keyboard.press(key.replace('Ctrl', 'Control'))]);
    }
    expect(ways.length).toBe(13);
    await cell();
    for (const { words } of (await noteRows(page)).filter((row) => row.works && /row|column/i.test(row.words))) ways.push([words, cell, () => strip(words)]);
    expect(ways.length).toBe(18);
    for (const [words, go, itself] of ways) {
      const became = [];
      for (const act of [itself, () => run(page, words)]) {
        await again(page, go, written);
        const before = await noteNow(page);
        await act();
        if (words !== 'Plain paragraph' || act !== itself) await expect.poll(() => noteNow(page), { message: words }).not.toEqual(before);
        became.push(await noteNow(page));
      }
      // a key with nothing to do is silent, and a command that was asked for by name is not
      const said = words === 'Plain paragraph' ? 'Plain paragraph: There is nothing here for it to change. Put the caret somewhere else.' : '';
      expect(became[1], words).toEqual({ ...became[0], said });
    }
  } finally {
    await fixture.close();
  }
});

test('a note\'s commands: wherever the caret is, one that can be run changes something or says why not, and the others say why', async () => {
  const { page, fixture } = await launch('notes');
  try {
    const written = await noteText(page);
    const spots = {
      'the text': () => choose(page, `${EDITOR} .cm-line`, 9, 15),
      'a cell': () => chooseCell(page, 'td', 'stroke'),
      'the headings of a table': () => chooseCell(page, 'th', 'Strokes'),
      'the list of notes': () => page.locator('#notes-list .hoard-tree-name').first().focus(),
    };
    for (const [spot, go] of Object.entries(spots)) {
      await go();
      const offered = await noteRows(page);
      expect(offered.length, spot).toBeGreaterThan(18);
      const works = offered.filter((row) => row.works).map((row) => row.words);
      if (/list/.test(spot)) expect(works.sort()).toEqual(['Add a property', 'Comment on selection', PANEL, 'Show or hide properties', 'Show raw HTML']);
      else expect(works).toEqual(expect.arrayContaining(['Bold', 'Code', 'Comment on selection']));
      for (const words of works) {
        const before = await noteNow(page);
        await run(page, words);
        await expect.poll(() => noteNow(page), { message: `${words} in ${spot}` }).not.toEqual(before);
        if (words === 'Show raw HTML') {
          expect((await noteRows(page)).filter((row) => row.works).map((row) => row.words).sort()).toEqual(['Add a property', 'Comment on selection', 'Show live preview', PANEL, 'Show or hide properties']);
          await run(page, 'Show live preview');
        }
        await again(page, go, written);
      }
    }
  } finally {
    await fixture.close();
  }
});

test('it does not open over a dialog, and does once that is closed', async () => {
  const { page, fixture } = await launch('book');
  try {
    const DIALOGS = {
      'the shortcuts': () => showHelp(), about: () => showAbout(), options: () => openOptions(), goals: () => openStats(),
      'a name to give': () => { askInput('A name', ''); }, 'a choice to make': () => { optionModal('Which?', null, [{ label: 'This', value: 1 }]); },
    };
    for (const [name, show] of Object.entries(DIALOGS)) {
      await page.evaluate(show);
      await expect(page.locator('.modal-backdrop:not([hidden])')).toHaveCount(1);
      await page.keyboard.press('Control+p');
      await expect(page.locator(PALETTE), name).toHaveCount(0);
      await page.evaluate(() => { for (const el of document.querySelectorAll('.modal-backdrop:not([hidden])')) { const b = el.querySelector('.m-cancel, .m-ok, .shortcuts-close'); if (b) b.click(); if (el.isConnected && !el.hidden) el.remove(); } });
      await openPalette(page);
      await page.keyboard.press('Escape');
    }
  } finally {
    await fixture.close();
  }
});

test('a key held as it closes does nothing more: Esc leaves the book open, and Enter types no line', async () => {
  const { page, fixture } = await launch('book');
  try {
    await choose(page, '#chapters .chapter-body p', 4);
    const before = await page.locator('#chapters').innerText();
    await openPalette(page);
    for (let i = 0; i < 4; i++) await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    await expect(page.locator('#editor-view')).toBeVisible();
    await openPalette(page);
    await page.keyboard.type('page paper');
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(page.locator(PALETTE)).toHaveCount(0);
    expect(await page.locator('#chapters').innerText()).toBe(before);
    await page.keyboard.down('Control');
    for (let i = 0; i < 5; i++) await page.keyboard.down('p');
    await page.keyboard.up('p');
    await page.keyboard.up('Control');
    await expect(page.locator(FIELD)).toBeFocused();
    // the menu runs a key that the page lets through: only those of the field's text, and to close NEO
    const kept = await page.evaluate((field) => [...'febszacvxqw'].filter((key) => !document.querySelector(field)
      .dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }))), FIELD);
    expect(kept.join('')).toBe('febsz');
    // the twin: Esc let go and pressed again is the book's
    await page.keyboard.press('Escape');
    await expect(page.locator(PALETTE)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('#bookshelf-view')).toBeVisible();
  } finally {
    await fixture.close();
  }
});

test('the keys move over the whole list and keep the chosen row in sight; no letters found says so', async () => {
  const { page, fixture } = await launch('notes');
  try {
    await openPalette(page);
    const count = (await rows(page)).length;
    const at = async () => {
      const seen = await page.evaluate((chosen) => {
        const el = document.querySelector(chosen);
        const [a, b] = [el.getBoundingClientRect(), el.closest('[role="grid"]').getBoundingClientRect()];
        return { inSight: a.top >= b.top - 1 && a.bottom <= b.bottom + 1, active: document.querySelector(':focus').getAttribute('aria-activedescendant') === el.id, i: [...document.querySelectorAll('.palette-row')].indexOf(el), only: el.closest('[role="grid"]').querySelectorAll('[aria-selected="true"]').length };
      }, CHOSEN);
      expect(seen).toMatchObject({ inSight: true, active: true, only: 1 });
      return seen.i;
    };
    expect(await at()).toBe(0);
    for (const [key, to] of [['ArrowUp', count - 1], ['ArrowDown', 0], ['ArrowDown', 1], ['End', count - 1], ['Home', 0]]) {
      await page.keyboard.press(key);
      expect(await at(), key).toBe(to);
    }
    await page.keyboard.press('PageDown');
    const paged = await at();
    expect(paged).toBeGreaterThan(5);
    await page.keyboard.press('PageUp');
    expect(await at()).toBe(0);
    for (let i = 1; i < count; i++) { await page.keyboard.press('ArrowDown'); if (i % 9 === 0) expect(await at()).toBe(i); }
    await page.keyboard.type('qqqq');
    await expect(page.locator(`${PALETTE} .palette-none`)).toHaveText('No command has those letters. Try fewer.');
    await expect(page.locator(`${PALETTE} .palette-count`)).toHaveText('No command has those letters. Try fewer.');
    for (const key of ['ArrowDown', 'End', 'Enter']) await page.keyboard.press(key);
    await expect(page.locator(FIELD)).toBeFocused();
    for (const [typed, said] of [['about neo', /^1 command$/], ['page', /^\d+ commands$/]]) {
      await page.locator(FIELD).fill(typed);
      await expect(page.locator(`${PALETTE} .palette-count`)).toHaveText(said);
    }
  } finally {
    await fixture.close();
  }
});

test('what is typed, deleted, chosen, cut and pasted in its field comes out as in any field', async () => {
  const { page, fixture } = await launch('shelf');
  try {
    const KEYS = ['f', 'o', 'c', 'u', 's', ' ', 'm', 'o', 'd', 'Backspace', 'ArrowLeft', 'x', 'Delete', 'Control+Backspace', 'Shift+ArrowLeft', 'Shift+ArrowLeft', 'z', 'Control+Delete', 'e', 'x', 'p',
      'Control+a', 'Control+c', 'ArrowRight', ' ', 'Control+v', 'Control+ArrowLeft', 'Delete', 'Shift+ArrowRight', 'Control+x', 'Control+v', 'Control+a', 'Backspace', 'Backspace', 'q'];
    const press = async () => {
      const read = () => page.evaluate(() => { const el = document.querySelector(':focus'); return [el.value, el.selectionStart, el.selectionEnd]; });
      const seen = [];
      for (const key of KEYS) { await page.keyboard.press(key); seen.push([key, ...await read()]); }
      return seen;
    };
    await page.evaluate(() => { const el = document.createElement('input'); el.id = 'plain'; document.body.append(el); el.focus(); });
    const plain = await press();
    await page.evaluate(() => { document.getElementById('plain').remove(); });
    await openPalette(page);
    expect(await press()).toEqual(plain);
    expect(new Set(plain.map(([, value]) => value)).size).toBeGreaterThan(20);
  } finally {
    await fixture.close();
  }
});

test('used lately: the last five run, the latest first, there again after a restart', async () => {
  const vault = await launch('notes');
  const lately = (page) => page.locator(`${PALETTE} [role="rowgroup"][aria-label="Used lately"] .palette-words`).allInnerTexts();
  let again;
  try {
    const ran = ['Page: Paper', 'Page: Light', 'Page: Night', 'Brighter Interface', 'Page: Paper', 'Page: Light', 'About NEO'];
    for (const words of ran) await run(vault.page, words);
    await expect(vault.page.locator('.modal-backdrop:not([hidden])')).toHaveCount(1);
    await vault.fixture.close({ remove: false });
    again = await launchVault({ profile: vault.profile });
    await openPalette(again.page);
    expect(await lately(again.page)).toEqual(['About NEO', 'Page: Light', 'Page: Paper', 'Brighter Interface', 'Page: Night']);
    expect(await again.page.evaluate(() => document.body.classList.contains('light'))).toBe(true);
  } finally {
    await again?.fixture.close();
  }
});

test('each command the hoard declares is in the palette once, by its title', async () => {
  const { commands } = JSON.parse(readFileSync(new URL('../../src/hoard/plugin.json', import.meta.url), 'utf8'));
  expect(commands.length).toBeGreaterThan(9);
  const { page, fixture } = await launch('notes');
  try {
    await openPalette(page);
    const words = (await rows(page)).map((row) => row.words);
    for (const { title } of commands) expect(words.filter((w) => w === title), title).toHaveLength(1);
  } finally {
    await fixture.close();
  }
});

test('a plugin\'s command is there from the moment it is bound, and one that fails says so in words', async () => {
  const { page, close } = await launchProfile(undefined, { env: { NEO_PLUGIN_DIRS: 'tests/fixtures/plugins/commands' } });
  try {
    await page.waitForFunction(() => !!window.tide);
    const tide = async () => { await openPalette(page); const all = await rows(page); await page.keyboard.press('Escape'); return all.map((r) => r.words).filter((w) => w.startsWith('Tide')); };
    expect(await tide()).toEqual(['Tide Breaks', 'Tide Now']);
    await page.evaluate(() => window.bindLater());
    expect(await tide()).toEqual(['Tide Breaks', 'Tide Later', 'Tide Now']);
    await run(page, 'Tide Later');
    await expect.poll(() => page.evaluate(() => window.tide)).toEqual(['later']);
    await run(page, 'Tide Breaks');
    await expect(page.locator('#hint')).toHaveText('Tide Breaks did not work: the gauge is stuck. Try again.');
    // NEO's own too, when what the menu asks of the window goes wrong
    await page.evaluate(() => { window.showAbout = () => { throw new Error('the page is stuck'); }; });
    await run(page, 'About NEO');
    await expect(page.locator('#hint')).toHaveText('About NEO did not work: the page is stuck. Try again.');
  } finally {
    await close();
  }
});

test('each row and button is 44px and all words stand out from what is behind them, by day and by night, wide and narrow, and while a key is set', async () => {
  const { app, page, fixture } = await launch('notes');
  try {
    for (const theme of ['night', 'light']) {
      await page.evaluate((theme) => document.body.classList.toggle('light', theme === 'light'), theme);
      for (const width of [1440, 480]) {
        await app.evaluate(({ BrowserWindow }, width) => { const w = BrowserWindow.getAllWindows()[0]; w.setMinimumSize(300, 300); w.setContentSize(width, 800); }, width);
        await page.waitForFunction((width) => innerWidth === width, width);
        await openPalette(page);
        const measure = () => page.evaluate(() => {
          const ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
          const over = (layers) => { ctx.clearRect(0, 0, 1, 1); for (const c of layers) { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); } return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
          const light = (rgb) => rgb.map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
          const behind = (el) => { const out = []; for (let e = el; e && !e.matches('#command-palette'); e = e.parentElement) out.unshift(getComputedStyle(e).backgroundColor); return out; };
          const texts = [...document.querySelectorAll('.palette :is(label, button, input, .palette-head, .palette-words, .palette-place, kbd, .palette-hints, .palette-why, .palette-warns, .palette-says, .palette-told)')].filter((el) => el.checkVisibility());
          return {
            heights: Math.min(...[...document.querySelectorAll('.palette-row, .palette input, .palette button')].filter((el) => el.checkVisibility()).map((el) => el.getBoundingClientRect().height)),
            overflow: [...document.querySelectorAll('.palette-row')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
            faint: texts.map((el) => { const back = behind(el); const [a, b] = [light(over([...back, getComputedStyle(el).color])), light(over(back))].sort((x, y) => y - x); return [(a + 0.05) / (b + 0.05), el.textContent]; }).filter(([ratio]) => ratio < 4.5),
            checked: texts.length, close: document.querySelector('.palette .m-cancel').getBoundingClientRect().height,
          };
        });
        const STATES = { list: null, listening: 'Control+Enter', taken: 'Control+i', refused: 'Control+c', set: 'Alt+q', 'listening again': 'Control+Enter', cleared: 'Backspace' };
        await page.keyboard.press('ArrowDown');
        for (const [state, key] of Object.entries(STATES)) {
          if (key) await page.keyboard.press(key);
          await expect(page.locator({ list: '.palette-hints', taken: '.palette-acts .first', refused: '#palette-record[aria-invalid="true"]', set: '.palette-told', cleared: '.palette-told' }[state] ?? '#palette-record')).toBeAttached();
          const seen = await measure();
          expect(seen, `${theme} ${width} ${state}`).toMatchObject({ overflow: [], faint: [] });
          expect(seen.heights, state).toBeGreaterThanOrEqual(44);
          expect(seen.checked).toBeGreaterThan(100);
          expect(seen.close >= 44).toBe(width === 480);
        }
        if (width === 480) await page.locator(`${PALETTE} .m-cancel`).click();
        else await page.keyboard.press('Escape');
        await expect(page.locator(PALETTE)).toHaveCount(0);
      }
    }
    expect(await page.locator(LINES).count()).toBeGreaterThan(0);
  } finally {
    await fixture.close();
  }
});

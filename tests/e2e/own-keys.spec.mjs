import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { seedBook } from '../support/electron-profile.mjs';
import { EDITOR, launchVault, placeButton, row } from '../support/notes-vault.mjs';
import { choose, launch, openPalette, rows, run } from '../support/palette.mjs';

// Rules for the writer's own keys, as they are pressed (src/palette/own-keys.ts). How they are set: set-key.spec.mjs.
// - a command's own key does what choosing it in the palette does, where the caret is, and once;
// - where the command can't work, the key says why and changes nothing;
// - the key it had does nothing any more, wherever it is pressed, and nothing of the browser's shows behind it;
// - what the writer set for no command here, or can't be read, changes no key.

/** The writer's keys as if they had been read from the library now. */
const give = (page, ownKeys) => page.evaluate((ownKeys) => { library.ownKeys = ownKeys; window.NeoPalette.readKeys(); }, ownKeys);
const said = (page) => page.locator('#hint:not([hidden])');
const hush = (page) => page.evaluate(() => { document.getElementById('hint').hidden = true; });
const bookText = (page) => page.evaluate(() => [...document.querySelectorAll('#chapters .chapter-body p')].map((p) => p.innerHTML).join('|'));
const noteText = (page) => page.evaluate(() => window.hoard.paneMarks.state().note.text);

/** Every key there is to give away, none of them NEO's: Alt or Ctrl+Alt with a letter, and those with Shift. */
const FREE = ['Alt+', 'Alt+Shift+', 'CmdOrCtrl+Alt+', 'CmdOrCtrl+Alt+Shift+'].flatMap((held) => [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => held + letter));
const asPress = (accelerator) => accelerator.replace('CmdOrCtrl', 'Control').replace(/[A-Z]$/, (letter) => letter.toLowerCase());

/** What each command asked of the window or of the system since the last time this was called. */
async function record({ app, page }) {
  await app.evaluate(({ BrowserWindow, dialog }) => {
    const asked = globalThis.asked = [];
    for (const name of ['showOpenDialog', 'showMessageBox']) dialog[name] = async () => { asked.push(name); return { canceled: true, response: 0 }; };
    const [win] = BrowserWindow.getAllWindows();
    for (const name of ['setFullScreen', 'minimize', 'maximize', 'close']) win[name] = () => { asked.push(name); };
    BrowserWindow.getFocusedWindow = () => win;
  });
  await page.evaluate(() => { window.heard = []; window.neo.onMenu((message) => { window.heard.push(message); }); });
}
const asked = async ({ app, page }) => [...await app.evaluate(() => globalThis.asked.splice(0)), ...await page.evaluate(() => window.heard.splice(0))];
async function next(vault, words) {
  const all = [];
  await expect.poll(async () => all.push(...await asked(vault)), { message: words }).toBeGreaterThan(0);
  return all;
}

for (const side of ['shelf', 'book', 'notes']) {
  test(`${side}: each item of the menu that can be used does by its own key what it does from the palette, once`, async () => {
    test.setTimeout(90_000);
    const vault = await launch(side);
    const { app, page } = vault;
    try {
      if (side !== 'shelf') await choose(page, side === 'book' ? '#chapters .chapter-body p' : `${EDITOR} .cm-line`, 4);
      await record(vault);
      const items = (await page.evaluate(() => neo.menuCommands())).filter(({ id, role }) => !id.startsWith('plugin:') && (!role || ['minimize', 'zoom', 'close'].includes(role)));
      const own = Object.fromEntries(items.map(({ id }, i) => [id, FREE[i]]));
      await give(page, own);
      await openPalette(page);
      const works = new Set((await rows(page)).filter((r) => r.works).map((r) => r.words));
      await page.keyboard.press('Escape');
      let ran = 0;
      for (const { id, words, key } of items) {
        const press = () => page.keyboard.press(asPress(own[id]));
        if (!works.has(words)) {
          await hush(page);
          await press();
          await expect(said(page), words).toContainText(`${words}: `);
          expect(await asked(vault), words).toEqual([]);
          continue;
        }
        await run(page, words);
        const chosen = await next(vault, words);
        await press();
        expect(await next(vault, words), `${words} by ${own[id]}`).toEqual(chosen);
        // held, one that had no key till now is not done again and again, as nothing without a key ever was
        if (!key) {
          await page.keyboard.down('Alt');
          const [last, held] = [own[id].at(-1), own[id].split('+').slice(0, -1).filter((k) => k !== 'Alt').map(asPress)];
          for (const k of held) await page.keyboard.down(k);
          for (let i = 0; i < 3; i++) await page.keyboard.down(`Key${last}`);
          await page.keyboard.up(`Key${last}`);
          for (const k of [...held, 'Alt']) await page.keyboard.up(k);
          expect(await next(vault, words), `${words}, held`).toEqual(chosen);
        }
        ran += 1;
      }
      await page.waitForTimeout(100);
      expect(await asked(vault), 'and nothing came late').toEqual([]);
      expect(ran).toBeGreaterThan(side === 'notes' ? 15 : 25);
      const menu = await app.evaluate(({ Menu }, ids) => ids.map((id) => Menu.getApplicationMenu().getMenuItemById(id)?.accelerator), Object.keys(own));
      expect(menu).toEqual(Object.values(own));
    } finally {
      await vault.fixture.close();
    }
  });
}

test('in a book: its text commands by their own keys act on the chosen words, and one undo takes each back', async () => {
  const { page, fixture } = await launch('book');
  try {
    const first = page.locator('#chapters .chapter-body p').first();
    const html = () => first.evaluate((el) => el.innerHTML);
    await give(page, { 'key/bold': 'Alt+B', 'key/italic': 'F9', pasteAndMatchStyle: 'Alt+V', 'key/placeholder': 'CmdOrCtrl+Alt+H' });
    await choose(page, '#chapters .chapter-body p', 4, 11);
    await page.keyboard.press('Alt+b');
    expect(await html()).toMatch(/^The <(b|strong)>harbour<\/\1> floods/);
    expect(await page.evaluate(() => getSelection().toString())).toBe('harbour');
    await page.keyboard.press('F9');
    expect(await html()).toMatch(/<(i|em)>/);
    await page.keyboard.press('Control+z');
    expect(await html(), 'one undo takes back what one key did').not.toMatch(/<(i|em)>/);
    await choose(page, '#chapters .chapter-body p', 0, 4);
    await page.keyboard.press('Control+x');
    await choose(page, '#chapters .chapter-body p', 27);
    await page.keyboard.press('Alt+v');
    await expect(first).toHaveText(/^harbour floods twice a day\. ?The\s*$/);
    await page.keyboard.press('Control+Alt+h');
    await expect(first.locator('.ph-mark')).toHaveCount(1);
  } finally {
    await fixture.close();
  }
});

test('in a note: each of its commands by its own key does what its first key or the palette does, in the text and in a cell', async () => {
  test.setTimeout(90_000);
  const { page, fixture } = await launch('notes');
  try {
    const written = await noteText(page);
    const SPOTS = {
      text: () => choose(page, `${EDITOR} .cm-line`, 9, 15),
      cell: async () => { await page.locator(`${EDITOR} td`, { hasText: 'stroke' }).click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); },
    };
    /** The block of properties over the words: whether it is unfolded, and whether a field of it is open. */
    const block = () => page.evaluate(() => ({ unfolded: document.querySelector('.hoard-props-fold').ariaExpanded, field: !!document.querySelector('.hoard-prop.on') }));
    const atFirst = await block();
    const again = async (go) => {
      if ((await block()).field) await page.keyboard.press('Escape');
      if ((await block()).unfolded !== atFirst.unfolded) await page.locator('.hoard-props-fold').click();
      expect(await block()).toEqual(atFirst);
      if (await page.locator('.hoard-panel-close').isVisible()) await page.locator('.hoard-panel-close').click();
      if (await page.locator('.hne-chooser, .hne-words-strip, #template-choose').count()) await page.keyboard.press('Escape');
      if (!await page.evaluate(() => /^cm-content/.test(document.activeElement.className))) await choose(page, `${EDITOR} .cm-line`, 0);
      for (let i = 0; i < 4 && await noteText(page) !== written; i++) await page.keyboard.press('Control+z');
      expect(await noteText(page)).toBe(written);
      await go();
      await hush(page);
    };
    let tried = 0;
    for (const [spot, go] of Object.entries(SPOTS)) {
      await go();
      await openPalette(page);
      const offered = await page.evaluate(() => [...document.querySelectorAll('.palette-row')].filter((el) => /^note\//.test(el.dataset.id) && !el.querySelector('[aria-disabled]')).map((el) => [el.dataset.id, el.querySelector('.palette-words').textContent]));
      await page.keyboard.press('Escape');
      const own = Object.fromEntries(offered.map(([id], i) => [id, FREE[i]]));
      for (const [id, words] of offered.filter(([id]) => !/raw|comment|suggest/.test(id))) {
        const became = [];
        for (const act of [() => run(page, words), () => page.keyboard.press(asPress(own[id]))]) {
          await give(page, {});
          await again(go);
          await give(page, own);
          await act();
          const seen = await page.evaluate(() => ({ text: window.hoard.paneMarks.state().note.text, strip: !!document.querySelector('.hne-words-strip'), picker: !!document.getElementById('template-choose'), panel: !document.querySelector('.hoard-note-panel').hidden, said: document.getElementById('hint').hidden ? '' : document.getElementById('hint').textContent }));
          became.push({ ...seen, ...await block() });
        }
        const { text, strip, picker, panel, said, unfolded, field } = became[0];
        expect(text !== written || strip || picker || panel || said || unfolded !== atFirst.unfolded || field, `${words} did something`).toBeTruthy();
        expect(became[1], `${words} in the ${spot}`).toEqual(became[0]);
        tried += 1;
      }
      await give(page, {});
      await again(go);
    }
    expect(tried).toBeGreaterThan(18);
  } finally {
    await fixture.close();
  }
});

/** Where a key can be pressed, by how the writer gets there, and all that could have changed for it. */
const EVERYWHERE = {
  book: {
    'the text of the book': (page) => choose(page, '#chapters .chapter-body p', 4, 11),
    'the find bar': async (page) => { await page.evaluate(() => { openSearch(); }); await page.locator('#search-input').fill('ropes'); await page.keyboard.press('Control+a'); },
    'the book\'s notes': async (page) => { await page.evaluate(() => { switchTab('notes'); }); await page.locator('#aux-editor').click(); await page.keyboard.type('plain'); await page.keyboard.press('Control+a'); },
  },
  notes: {
    'the text of a note': (page) => choose(page, `${EDITOR} .cm-line`, 9, 15),
    'a cell': async (page) => { await page.locator(`${EDITOR} td`, { hasText: 'stroke' }).click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); },
    'the list of notes': (page) => row(page, 'Bells').focus(),
    'the filter': async (page) => { await page.locator('#notes-list input').first().fill('b'); await page.keyboard.press('Control+a'); },
  },
};
const state = (page) => page.evaluate(() => ({
  editable: [...document.querySelectorAll('[contenteditable="true"]')].filter((el) => !el.closest('[hidden]')).map((el) => el.innerHTML.replace(/ class="[^"]*"| style=""/g, '')),
  fields: [...document.querySelectorAll('input')].map((el) => el.value), dialogs: document.querySelectorAll('.modal-backdrop:not([hidden])').length,
  size: getComputedStyle(document.documentElement).getPropertyValue('--editor-size') + (library.editorFontSize ?? ''), said: document.getElementById('hint').hidden ? '' : document.getElementById('hint').textContent,
}));

for (const [side, places] of Object.entries(EVERYWHERE)) {
  test(`${side}: a key taken off its command does nothing wherever it is pressed, and the page never hears of it`, async () => {
    const vault = await launch(side);
    const { page, fixture } = vault;
    try {
      // not those whose key is fixed: Undo, Copy and their like
      const commands = (await page.evaluate(() => neo.menuCommands())).filter(({ role }) => !/^(?:undo|redo|cut|copy|paste|selectAll)$/.test(role ?? ''));
      const keyed = [...commands.map(({ id, key }) => [id, key]), ['key/bold', 'CmdOrCtrl+B'], ['key/italic', 'CmdOrCtrl+I'], ['key/underline', 'CmdOrCtrl+U'], ['key/strikethrough', 'CmdOrCtrl+Shift+S'],
        ['key/placeholder', 'CmdOrCtrl+Shift+X'], ['key/darling', 'CmdOrCtrl+Shift+D'], ['key/page-column', 'CmdOrCtrl+\\'], ['note/bold', 'CmdOrCtrl+B'], ['note/italic', 'CmdOrCtrl+I'], ['note/code', 'CmdOrCtrl+E'],
        ['note/strike', 'CmdOrCtrl+Shift+X'], ['note/heading1', 'CmdOrCtrl+Alt+1'], ['note/quote', 'CmdOrCtrl+Shift+.'], ['note/raw-html', 'CmdOrCtrl+Shift+H'], ['note/link', 'CmdOrCtrl+K']].filter(([, key]) => key);
      expect(keyed.length).toBeGreaterThan(30);
      const presses = [...new Set(keyed.map(([, key]) => key.split(/[+-](?=.)/).map((part) => ({ CmdOrCtrl: 'Control', CommandOrControl: 'Control', Plus: 'Equal', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight' }[part] ?? (/^[A-Z]$/.test(part) ? part.toLowerCase() : part))).join('+')))];
      await page.evaluate(() => { window.passed = []; document.addEventListener('keydown', (e) => { if (!/^(?:Control|Alt|Shift)$/.test(e.key)) window.passed.push(e.key); }, true); });
      for (const [place, go] of Object.entries(places)) {
        await give(page, {});
        await go(page);
        await hush(page);
        await give(page, Object.fromEntries(keyed.map(([id]) => [id, null])));
        const before = await state(page);
        await page.evaluate(() => { window.passed = []; });
        const typing = place !== 'the text of the book' ? ['Shift+Enter'] : [];
        for (const press of presses.filter((one) => !typing.includes(one))) {
          await page.keyboard.press(press);
          expect(await state(page), `${press} in ${place}`).toEqual(before);
        }
        expect(await page.evaluate(() => window.passed), place).toEqual([]);
        // the twin: with nothing taken off, the same key is heard again
        await give(page, {});
        await page.keyboard.press('Control+b');
        if (/text|cell|the book's notes/.test(place)) expect(await state(page), place).not.toEqual(before);
        else expect(await page.evaluate(() => window.passed), place).toEqual(['b']);
        await page.keyboard.press('Control+b');
      }
    } finally {
      await fixture.close();
    }
  });
}

test('a key NEO gives to a book\'s command and to a note\'s goes from the one it was taken off, and stays the other\'s', async () => {
  const { page, fixture } = await launch('notes');
  try {
    const written = await noteText(page);
    await choose(page, `${EDITOR} .cm-line`, 9, 15);
    await give(page, { 'key/bold': null, 'File/Email Draft to Myself': 'Alt+E' });
    await page.keyboard.press('Control+b');
    await expect.poll(() => noteText(page)).not.toBe(written);
    await page.keyboard.press('Control+z');
    await expect.poll(() => noteText(page)).toBe(written);
    // nor does the book's own act on a note
    await give(page, { 'key/bold': 'Alt+B' });
    await page.keyboard.press('Alt+b');
    await expect(said(page)).toHaveText('Bold: Open a book first.');
    expect(await noteText(page)).toBe(written);
    await give(page, { 'note/bold': 'Alt+B' });
    await page.keyboard.press('Control+b');
    expect(await noteText(page)).toBe(written);
    await page.keyboard.press('Alt+b');
    await expect.poll(() => noteText(page)).not.toBe(written);
  } finally {
    await fixture.close();
  }
});

test('an own key stands back for an input method and for AltGr, and over a dialog it says why not', async () => {
  const { page, fixture } = await launch('book');
  try {
    await give(page, { 'Help/About NEO': 'CmdOrCtrl+Alt+E', 'key/bold': 'Alt+B', pasteAndMatchStyle: 'Alt+V' });
    const about = page.locator('.modal-backdrop:not([hidden])');
    const cdp = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      window.passed = [];
      const real = KeyboardEvent.prototype.getModifierState;
      KeyboardEvent.prototype.getModifierState = function (state) { return state === 'AltGraph' && window.altGr ? true : real.call(this, state); };
      document.addEventListener('keydown', (e) => { if (e.isTrusted && !/^(?:Control|Alt|Shift)$/.test(e.key)) window.passed.push(e.key); }, true);
    });
    await choose(page, '#chapters .chapter-body p', 27);
    await page.evaluate(() => { window.altGr = true; });
    await page.keyboard.press('Control+Alt+e');
    await page.evaluate(() => { window.altGr = false; });
    await expect(about).toHaveCount(0);
    // a key the input method has taken, and one pressed while a word is being composed
    const before = await bookText(page);
    await choose(page, '#chapters .chapter-body p', 4, 11);
    for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key: 'b', code: 'KeyB', modifiers: 1, windowsVirtualKeyCode: 229 });
    expect(await bookText(page)).toBe(before);
    await choose(page, '#chapters .chapter-body p', 27);
    await cdp.send('Input.imeSetComposition', { text: 'so', selectionStart: 2, selectionEnd: 2 });
    await page.keyboard.press('Control+Alt+e');
    await expect(about).toHaveCount(0);
    expect(await page.evaluate(() => window.passed)).toEqual(['e', 'b', 'e']);
    await cdp.send('Input.insertText', { text: 'so' });
    // the twin of each
    await page.keyboard.press('Control+Alt+e');
    await expect(about).toHaveCount(1);
    expect(await page.evaluate(() => window.passed)).toEqual(['e', 'b', 'e']);
    // over a dialog nothing but what belongs to a field runs, and the writer hears why
    const under = await bookText(page);
    await page.keyboard.press('Control+Alt+e');
    await expect(said(page)).toHaveText('About NEO: Close the window that is open first.');
    await expect(about).toHaveCount(1);
    await page.keyboard.press('Alt+b');
    await expect(said(page)).toHaveText('Bold: Close the window that is open first.');
    expect(await bookText(page)).toBe(under);
  } finally {
    await fixture.close();
  }
});

test('what is in the file for no command here, or can\'t be read, changes no key and stays in the file; the rest is there after a restart', async () => {
  const ownKeys = { 'key/bold': 'Alt+B', 'key/italic': 'Hyper+Q', 'key/underline': 7, 'plugin:gone.away': 'Alt+G', undo: 'Alt+U', 'File/Email Draft to Myself': null };
  let vault = await launch('book', { library: { ownKeys } });
  try {
    for (let i = 0; i < 2; i++) {
      const { page, app } = vault;
      const html = () => page.locator('#chapters .chapter-body p').first().innerHTML();
      if (i) { await placeButton(page, 'books').click(); await seedBook(page, '<p>The harbour floods twice a day.</p>'); }
      await choose(page, '#chapters .chapter-body p', 4, 11);
      await page.keyboard.press('Alt+g');
      await page.keyboard.press('Control+b');
      expect(await html()).toBe('The harbour floods twice a day.');
      await page.keyboard.press('Alt+b');
      expect(await html()).toMatch(/<(b|strong)>harbour/);
      await page.keyboard.press('Alt+u');
      expect(await html()).toMatch(/<(b|strong)>harbour/);
      await page.keyboard.press('Control+z');
      expect(await html()).not.toMatch(/<(b|strong)>/);
      for (const [key, made] of [['Control+u', /<u>harbour/], ['Control+i', /<(i|em)>harbour/]]) {
        await page.keyboard.press(key);
        expect(await html()).toMatch(made);
        await page.keyboard.press('Control+z');
        expect(await html()).not.toMatch(made);
      }
      const menu = await app.evaluate(({ Menu }) => ['File/Email Draft to Myself', 'undo'].map((id) => Menu.getApplicationMenu().getMenuItemById(id)?.accelerator));
      expect(menu).toEqual(['', 'CommandOrControl+Z']);
      await page.evaluate(() => { library.uiZoom = 1; return writeLibrary(); });
      expect(JSON.parse(readFileSync(path.join(vault.library, 'library.json'), 'utf8')).ownKeys).toEqual(ownKeys);
      if (!i) { await vault.fixture.close({ remove: false }); vault = await launchVault({ profile: vault.profile }); }
    }
  } finally {
    await vault.fixture.close();
  }
});

test('in a window that is shown, where the menu hears keys as well: an own key does its command once, and the old key does nothing', async () => {
  const vault = await launch('book', { visible: true });
  const { app, page, fixture } = vault;
  try {
    await choose(page, '#chapters .chapter-body p', 4, 11);
    await page.evaluate(() => { window.heard = []; window.neo.onMenu((message) => { window.heard.push(message); }); });
    /** The key as the system hands it to the window, before the page and the menu. */
    const press = async (keyCode, ...modifiers) => {
      await app.evaluate(({ BrowserWindow }, { keyCode, modifiers }) => {
        const [win] = BrowserWindow.getAllWindows();
        win.focus();
        for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers });
      }, { keyCode, modifiers });
      await page.waitForTimeout(250);
      return page.evaluate(() => window.heard.splice(0).map((message) => (typeof message === 'string' ? message : JSON.stringify(message))));
    };
    const commands = await page.evaluate(() => neo.menuCommands());
    const typewriter = commands.find((c) => c.key === 'CmdOrCtrl+Shift+T');
    const light = commands.find((c) => c.words === 'Page: Light');
    expect(light.key).toBeNull();
    const first = await press('t', 'control', 'shift');
    expect(first, 'the menu hears it').toHaveLength(1);
    await give(page, { [typewriter.id]: 'Alt+G', [light.id]: 'CmdOrCtrl+Alt+L' });
    expect(await press('t', 'control', 'shift')).toEqual([]);
    expect(await press('g', 'alt')).toEqual(first);
    expect(await press('l', 'control', 'alt')).toHaveLength(1);
    // given to another, the old key is that one's
    await give(page, { [typewriter.id]: null, [light.id]: 'CmdOrCtrl+Shift+T' });
    const other = await press('t', 'control', 'shift');
    expect(other).toHaveLength(1);
    expect(other).not.toEqual(first);
    expect(await press('g', 'alt')).toEqual([]);
    await give(page, undefined);
    expect(await press('t', 'control', 'shift')).toEqual(first);
  } finally {
    await fixture.close();
  }
});

test('the shortcuts window shows the writer\'s key in the row of its command, and in a part of their own those of the rest', async () => {
  const { page, fixture } = await launch('book', { library: { vimKeys: true } });
  try {
    const read = async () => {
      await page.evaluate(() => { showHelp(); });
      const sections = await page.locator('#keyboard-shortcuts .shortcuts-section').evaluateAll((all) => Object.fromEntries(all.map((el) => [el.querySelector('h3').textContent,
        Object.fromEntries([...el.querySelectorAll('.shortcut-row')].map((row) => [row.querySelector('dt').firstChild.textContent, row.querySelector('dd').textContent + (row.querySelector('small') ? '' : '.')]))])));
      await page.keyboard.press('Escape');
      return sections;
    };
    const before = await read();
    expect(before['Your own keys']).toBe(undefined);
    expect(Object.keys(before)).toContain('Vim keys');
    await give(page, {
      'key/underline': 'Alt+U', 'key/strikethrough': null, 'key/next-chapter': 'F9', 'View/Full Screen': 'CmdOrCtrl+Alt+F', 'key/bold': 'Alt+B', 'key/italic': null,
      'note/strike': 'Alt+X', 'Help/About NEO': 'CmdOrCtrl+S', 'plugin:gone.away': 'Alt+G',
    });
    const after = await read();
    expect(after).toEqual({
      ...before,
      Formatting: { ...before.Formatting, Underline: 'Alt+U.', Strikethrough: before.Formatting.Strikethrough.replace('Ctrl+Shift+S', 'No key') },
      'View & window': { ...before['View & window'], 'Go to the next chapter': 'F9orCtrl+Page Down.', 'Toggle full screen': before['View & window']['Toggle full screen'].replace('Ctrl+Shift+F', 'Ctrl+Alt+F') },
      // taken by another
      'App & files': { ...before['App & files'], 'Take a snapshot of the book': 'No key' },
      'Your own keys': { Bold: 'Alt+B', Strikethrough: 'Alt+X', 'About NEO': 'Ctrl+S.' },
    });
    expect(after['Your own keys']).toEqual({ Bold: 'Alt+B', Strikethrough: 'Alt+X', 'About NEO': 'Ctrl+S.' });
  } finally {
    await fixture.close();
  }
});

test('with a menu open, an own key does its command as with the menu closed, and the menu goes', async () => {
  const { page, fixture } = await launch('notes');
  try {
    const menu = page.locator('.pop-menu');
    const about = page.locator('.modal-backdrop:not([hidden])');
    await give(page, { 'Help/About NEO': 'CmdOrCtrl+Alt+E', 'note/bold': 'Alt+B' });
    const written = await noteText(page);
    await choose(page, `${EDITOR} .cm-line`, 9, 15);
    for (const key of ['Control+Alt+e', 'Control+b']) {
      await row(page, 'Sources').click({ button: 'right' });
      await expect(menu).toBeVisible();
      await page.keyboard.press(key);
      // the twin: a key taken off its command does nothing to a menu either
      await expect(menu).toHaveCount(key === 'Control+b' ? 1 : 0);
      await expect(about).toHaveCount(key === 'Control+b' ? 0 : 1);
      await page.keyboard.press('Escape');
      await expect(about).toHaveCount(0);
    }
    expect(await noteText(page)).toBe(written);
  } finally {
    await fixture.close();
  }
});

const PLAIN = 'The harbour floods twice a day.';
test('straight after NEO has put typing right, a command is what the next undo takes back, and what was typed stays right', async () => {
  const { app, page, fixture } = await launch('book');
  try {
    const html = () => page.locator('#chapters .chapter-body p').first().innerHTML();
    await page.evaluate(() => { delete library.markdownOff; });
    await give(page, { pasteAndMatchStyle: 'Alt+V' });
    await app.evaluate(({ clipboard }) => { clipboard.writeText(' ropes'); });
    for (const [way, act] of [['its own key', () => page.keyboard.press('Alt+v')], ['the palette', () => run(page, 'Paste and Match Style')]]) {
      await choose(page, '#chapters .chapter-body p', 31);
      // with nothing in between, the next undo is of the italic
      await page.keyboard.type(' So *very*');
      await page.keyboard.press('Control+z');
      expect(await html()).toMatch(/ So \*very\*$/);
      for (let i = 0; i < 12 && await html() !== PLAIN; i++) await page.keyboard.press('Control+z');
      await page.keyboard.type(' So *very*');
      const written = await html();
      expect(written, way).toMatch(/ So <(i|em)>very<\/\1>$/);
      await act();
      await expect.poll(html, { message: way }).toContain('ropes');
      await page.keyboard.press('Control+z');
      expect(await html(), way).toBe(written);
      for (let i = 0; i < 12 && await html() !== PLAIN; i++) await page.keyboard.press('Control+z');
      expect(await html()).toBe(PLAIN);
    }
  } finally {
    await fixture.close();
  }
});

test('Vim keys: an own key is a command\'s while they move about too, and one taken off Underline still moves half a screen', async () => {
  const { page, fixture } = await launch('book', { library: { vimKeys: true } });
  try {
    await give(page, { 'key/underline': 'Alt+U', 'key/bold': 'CmdOrCtrl+D' });
    await choose(page, '#chapters .chapter-body p', 4, 11);
    const html = () => page.locator('#chapters .chapter-body p').first().innerHTML();
    await page.keyboard.press('Control+u');
    expect(await html(), 'writing, it does nothing').toBe('The harbour floods twice a day.');
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => vimNav)).toBe(true);
    await page.evaluate(() => { window.half = []; window.vimHalfPage = (way) => { window.half.push(way); }; });
    await page.keyboard.press('Control+u');
    expect(await page.evaluate(() => window.half), 'moving, it is Vim\'s').toEqual([-1]);
    await choose(page, '#chapters .chapter-body p', 4, 11);
    await page.keyboard.press('Alt+u');
    expect(await html()).toMatch(/<u>harbour<\/u>/);
    await choose(page, '#chapters .chapter-body p', 4, 11);
    await page.keyboard.press('Control+d');
    expect(await html()).toMatch(/<(b|strong)>/);
    expect(await page.evaluate(() => [vimNav, window.half])).toEqual([true, [-1]]);
  } finally {
    await fixture.close();
  }
});

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pressOn } from '../support/layouts.ts';
import { EDITOR, launchVault } from '../support/notes-vault.mjs';
import { choose, CHOSEN, FIELD, launch, openPalette, PALETTE, rows } from '../support/palette.mjs';

// Rules for giving a command a key in the palette (src/palette/recorder.ts). What the keys do then: own-keys.spec.mjs.
// - each way in opens the same row; Esc goes back to the list as it was, and a second Esc to the writer's place;
// - a key that is set works at once, is in the menu, the list and library.json, and Undo leaves each as it was;
// - a key another command has is taken from it only when the writer says so;
// - a key NEO uses for what is no command says what that is, and is had all the same;
// - a key that can't be had changes nothing and says why, and so does a key that could not be kept;
// - one press does one thing: a key held, pressed twice, or a double click goes no further.

const KEYS = '#palette-record';
const STATE = `${PALETTE} .palette-record`;
const kept = (vault) => JSON.parse(readFileSync(path.join(vault.library, 'library.json'), 'utf8')).ownKeys;
const hints = (page) => page.locator('.palette-hints').innerText().then((text) => text.replace(/\s+/g, ' ').trim());
const words = (page) => page.locator(`${CHOSEN} .palette-words`).innerText();
const button = (page, name) => page.locator(PALETTE).getByRole('button', { name, exact: true });
const find = async (page, name) => { await page.locator(FIELD).fill(name); await expect.poll(() => words(page)).toBe(name); };
const keyOf = async (page, name) => (await rows(page)).find((row) => row.words === name)?.key;
const inMenu = ({ app }, id) => app.evaluate(({ Menu }, id) => { const { accelerator, registerAccelerator } = Menu.getApplicationMenu().getMenuItemById(id); return [accelerator, registerAccelerator]; }, id);
const first = (page) => page.locator('#chapters .chapter-body p').first();
const LIST = '↑ ↓ Move Enter Run Ctrl+Enter Set its key Esc Close';

test('its key, "Set key" and Ctrl+Enter each open the row; Esc goes back to the list, and a second one to the writer\'s place', async () => {
  const { page, fixture } = await launch('book');
  try {
    await choose(page, '#chapters .chapter-body p', 4, 11);
    const WAYS = {
      'Ctrl+Enter': async (name) => { await find(page, name); await page.keyboard.press('Control+Enter'); },
      'a click': (name) => page.locator(`${PALETTE} .palette-row`, { has: page.locator('.palette-words', { hasText: new RegExp(`^${name}$`) }) }).locator('.palette-key').click(),
      'Tab and Enter': async (name) => { await find(page, name); await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); },
      'Tab and Space': async (name) => { await find(page, name); await page.keyboard.press('Tab'); await page.keyboard.press('Space'); },
    };
    for (const [way, go] of Object.entries(WAYS)) {
      for (const [name, says] of [['Bold', 'It has Ctrl+B now. The new keys take its place.'], ['About NEO', 'Hold Ctrl or Alt, and press another key.']]) {
        await openPalette(page);
        expect(await hints(page), way).toBe(LIST);
        await go(name);
        await expect(page.locator(KEYS), `${name} by ${way}`).toBeFocused();
        expect(await words(page)).toBe(name);
        await expect(page.locator(`${CHOSEN} ${KEYS}`)).toHaveValue('');
        await expect(page.getByLabel('Press the keys you want')).toHaveCount(1);
        await expect(page.locator(STATE)).toContainText(says);
        expect(await hints(page)).toBe(name === 'Bold' ? 'Ctrl or Alt, and a key Set it Backspace Clear the key Esc Cancel' : 'Ctrl or Alt, and a key Set it Esc Cancel');
        await page.keyboard.press('Escape');
        await expect(page.locator(FIELD)).toBeFocused();
        await expect(page.locator(STATE)).toHaveCount(0);
        expect(await words(page)).toBe(name);
        expect(await hints(page)).toBe(LIST);
        await page.keyboard.press('Escape');
        await expect(page.locator(PALETTE)).toHaveCount(0);
        expect(await page.evaluate(() => getSelection().toString())).toBe('harbour');
      }
    }
    expect(await first(page).innerHTML()).toBe('The harbour floods twice a day.');
    // a press anywhere else in the palette goes back too, and runs nothing
    for (const at of [FIELD, `${PALETTE} .palette-row:has-text("Page: Light") .palette-words`]) {
      await openPalette(page);
      await page.locator(`${PALETTE} .palette-row:has-text("Page: Night") .palette-key`).click();
      await page.locator(at).click();
      await expect(page.locator(FIELD)).toBeFocused();
      await expect(page.locator(STATE)).toHaveCount(0);
      await page.keyboard.press('Escape');
    }
    expect(await page.evaluate(() => document.body.classList.contains('light'))).toBe(false);
  } finally {
    await fixture.close();
  }
});

test('a key that is free works at once, is in the list, the menu and the file, and is there after a restart; Undo leaves no trace', async () => {
  let vault = await launch('book');
  try {
    const { page } = vault;
    await choose(page, '#chapters .chapter-body p', 4, 11);
    await openPalette(page);
    await find(page, 'Page: Light');
    await page.keyboard.press('Control+Enter');
    await page.keyboard.down('Control');
    await expect(page.locator(KEYS)).toHaveValue('Ctrl+…');
    await page.keyboard.down('Alt');
    await expect(page.locator(KEYS)).toHaveValue('Ctrl+Alt+…');
    await page.keyboard.up('Alt');
    await expect(page.locator(KEYS)).toHaveValue('Ctrl+…');
    // let go in another window
    await page.evaluate(() => { window.dispatchEvent(new FocusEvent('blur')); });
    await expect(page.locator(KEYS)).toHaveValue('');
    await page.keyboard.up('Control');
    await expect(page.locator(KEYS)).toHaveValue('');
    await page.keyboard.press('Control+Alt+l');
    await expect(page.locator(`${CHOSEN} .palette-told`)).toContainText('It runs with Ctrl+Alt+L now.');
    await expect(page.locator(FIELD)).toBeFocused();
    await expect(page.locator(FIELD)).toHaveValue('Page: Light');
    expect(await keyOf(page, 'Page: Light')).toBe('Ctrl+Alt+L');
    await expect(page.locator(`${CHOSEN} .palette-key`)).toHaveText('Ctrl+Alt+L (yours)');
    const id = await page.locator(CHOSEN).getAttribute('data-id');
    expect(kept(vault)).toEqual({ [id]: 'CmdOrCtrl+Alt+L' });
    expect(await inMenu(vault, id)).toEqual(['CmdOrCtrl+Alt+L', false]);
    const light = () => page.evaluate(() => document.body.classList.contains('light'));
    await button(page, 'Undo').click();
    await expect(page.locator(`${CHOSEN} .palette-told`)).toHaveCount(0);
    expect(await keyOf(page, 'Page: Light')).toBe('');
    expect(kept(vault)).toBe(undefined);
    expect(await inMenu(vault, id)).toEqual([null, true]);
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Control+Alt+l');
    await expect(page.locator('.palette-told')).toBeVisible();
    expect(await light()).toBe(false);
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => getSelection().toString())).toBe('harbour');
    await page.keyboard.press('Control+Alt+l');
    await expect.poll(light).toBe(true);
    await vault.fixture.close({ remove: false });
    vault = await launchVault({ profile: vault.profile });
    expect(await inMenu(vault, id)).toEqual(['CmdOrCtrl+Alt+L', false]);
    await openPalette(vault.page);
    expect(await keyOf(vault.page, 'Page: Light')).toBe('Ctrl+Alt+L');
  } finally {
    await vault.fixture.close();
  }
});

test('a key another command has: it is named, Cancel leaves both, Replace takes it, and Undo gives it back', async () => {
  const vault = await launch('book');
  const { page } = vault;
  try {
    const ids = {};
    await choose(page, '#chapters .chapter-body p', 4, 11);
    await openPalette(page);
    for (const row of await page.locator('.palette-row').all()) ids[await row.locator('.palette-words').innerText()] = await row.getAttribute('data-id');
    const HAD = { 'Move selected text to Darlings': 'Ctrl+Shift+D', Bold: 'Ctrl+B', Italic: 'Ctrl+I' };
    const all = async () => { await page.locator(FIELD).fill(''); return Object.fromEntries((await rows(page)).filter(({ words }) => words in HAD || words === 'Underline').map(({ words, key }) => [words, key])); };
    const before = await all();
    for (const [back, way] of [['Esc', () => page.keyboard.press('Escape')], ['Cancel', () => button(page, 'Cancel').click()]]) {
      await find(page, 'Underline');
      await page.keyboard.press('Control+Enter');
      await page.keyboard.press('Control+Shift+d');
      await expect(page.locator(KEYS)).toHaveValue('Ctrl+Shift+D');
      await expect(page.locator(STATE).getByRole('alert')).toHaveText('Ctrl+Shift+D already runs Move selected text to Darlings.');
      await expect(page.locator(STATE).getByRole('status')).toHaveText('If you replace it, Move selected text to Darlings will have no key. You can undo this.');
      expect(await hints(page)).toBe('Enter Replace Esc Cancel Other keys Try again');
      await way();
      expect(await all(), back).toEqual(before);
      expect(kept(vault)).toBe(undefined);
    }
    let press = 0;
    for (const [name, key] of Object.entries(HAD)) {
      await find(page, 'Underline');
      await page.keyboard.press('Control+Enter');
      await page.keyboard.press(key.replace('Ctrl', 'Control').replace(/[A-Z]$/, (c) => c.toLowerCase()));
      await expect(page.locator(`[data-id="${ids[name]}"].palette-clash`)).toHaveCount(0); // it is not in the list just now
      if (press++ % 2) await button(page, 'Replace').click(); else await page.keyboard.press('Enter');
      await expect(page.locator(`${CHOSEN} .palette-told`)).toContainText(`It runs with ${key} now. ${name} has no key.`);
      expect(await all()).toEqual({ ...before, Underline: key, [name]: '' });
      expect(kept(vault)).toMatchObject({ 'key/underline': key.replace('Ctrl', 'CmdOrCtrl'), [ids[name]]: null });
      await find(page, 'Underline');
      if (press % 2) await button(page, 'Undo').click(); else { await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); }
      await expect(page.locator('.palette-told')).toHaveCount(0);
      expect(await all()).toEqual(before);
      expect(kept(vault)).toBe(undefined);
    }
    // the clash is shown in the list too, where it is in it
    await page.locator('.palette-row[data-id="key/underline"] .palette-key').click();
    await page.keyboard.press('Control+i');
    await expect(page.locator('.palette-row.palette-clash .palette-words')).toHaveText(['Italic']);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+u');
    expect(await first(page).innerHTML()).toBe('The harbour floods twice a day.');
    await page.keyboard.press('Control+i');
    expect(await first(page).innerHTML()).toBe('The <u>harbour</u> floods twice a day.');
  } finally {
    await vault.fixture.close();
  }
});

test('a key that can\'t be had says why and changes nothing, and the next one is taken all the same', async () => {
  const vault = await launch('book');
  const { page } = vault;
  try {
    await openPalette(page);
    await find(page, 'About NEO');
    await page.keyboard.press('Control+Enter');
    const REFUSED = {
      'Control+c': 'Ctrl+C is Copy everywhere in NEO, so it can’t be changed. Choose others.',
      'Control+Shift+z': 'Ctrl+Shift+Z is Redo everywhere in NEO, so it can’t be changed. Choose others.',
      'Control+p': 'Ctrl+P is Run a command everywhere in NEO, so it can’t be changed. Choose others.',
      'Alt+F4': 'Your computer uses Alt+F4 itself. Choose others.',
      'Meta+e': 'Your computer uses Win+E itself. Choose others.',
      'Control+Tab': 'Ctrl+Tab moves you about the window, so it can’t be changed. Choose others.',
      'Control+ArrowLeft': 'Ctrl+← moves the caret or deletes as you type. Choose others.',
      g: 'G is for typing. Add Ctrl or Alt.',
      'Shift+7': 'Shift+7 is for typing. Add Ctrl or Alt.',
      Backspace: 'Backspace is for typing. Add Ctrl or Alt.',
      Enter: 'Enter is for typing. Add Ctrl or Alt.',
    };
    for (const [key, why] of Object.entries(REFUSED)) {
      await page.keyboard.press(key);
      await expect(page.locator(STATE).getByRole('alert'), key).toHaveText(why);
      await expect(page.locator(KEYS)).toHaveAttribute('aria-invalid', 'true');
      await expect(page.locator(KEYS)).toBeFocused();
      expect(await page.locator(KEYS).inputValue()).toBe((/\S+\+\S+/.exec(why) ?? /^\S+/.exec(why))[0]);
      expect(await hints(page)).toBe('Ctrl or Alt, and a key Try again Esc Cancel');
    }
    await page.evaluate(() => { const real = KeyboardEvent.prototype.getModifierState; KeyboardEvent.prototype.getModifierState = function (state) { return state === 'AltGraph' || real.call(this, state); }; window.noAltGr = () => { KeyboardEvent.prototype.getModifierState = real; }; });
    await page.keyboard.press('Control+Alt+e');
    await expect(page.locator(STATE).getByRole('alert')).toHaveText('AltGr+E is for typing. Choose others.');
    await page.evaluate(() => { window.noAltGr(); });
    expect(kept(vault)).toBe(undefined);
    await page.keyboard.press('Control+Alt+e');
    await expect(page.locator('.palette-told')).toContainText('It runs with Ctrl+Alt+E now.');
    // a command that keeps its key says so, and has no button
    for (const name of ['Undo', 'Copy']) {
      await find(page, name);
      await expect(page.locator(`${CHOSEN} button`)).toHaveCount(0);
      await page.keyboard.press('Control+Enter');
      await expect(page.locator('#palette-why')).toHaveText(new RegExp(`^Ctrl\\+[ZC] is ${name} everywhere in NEO, so it can’t be changed\\.$`));
      await expect(page.locator(STATE)).toHaveCount(0);
    }
  } finally {
    await vault.fixture.close();
  }
});

test('a key NEO uses for what is no command says what it does, and where; replaced, it is the command\'s and does that no more', async () => {
  const vault = await launch('book', { library: { vimKeys: true } });
  const { page } = vault;
  try {
    const about = page.locator('.modal-backdrop:not([hidden])');
    const shown = () => page.evaluate(() => { showHelp(); const all = document.querySelector('#keyboard-shortcuts .shortcuts-content').textContent.replace(/\s+/g, ''); document.querySelector('#keyboard-shortcuts .m-ok').click(); return all; });
    await page.evaluate(() => setFeature('poetry', false)); // on, it is a command with this key
    expect(await shown()).toMatch(/GotothenextchapterCtrl\+Alt\+↓orCtrl\+PageDown/);
    const USES = {
      'Control+Shift+Enter': 'Ctrl+Shift+Enter is for poetry, once it is turned on in Options.', 'Alt+Enter': 'Alt+Enter adds a card in the Outline.', 'Control+1': 'Ctrl+1 sets what a line of a script is.',
      'Control+d': 'Ctrl+D moves half a screen with Vim keys on.', 'Control+PageDown': 'Ctrl+Page Down goes to the next chapter.',
    };
    for (const [press, use] of Object.entries(USES)) {
      await choose(page, '#chapters .chapter-body p', 4);
      const before = await page.evaluate(() => document.getElementById('chapters').innerHTML);
      await openPalette(page);
      await find(page, 'About NEO');
      await page.keyboard.press('Control+Enter');
      await page.keyboard.press(press);
      await expect(page.locator(STATE).getByRole('alert')).toHaveText(use);
      await expect(page.locator(STATE).getByRole('status')).toHaveText('If you replace it, it no longer does that. You can undo this.');
      await page.waitForTimeout(350); // a second Enter at once is not meant for it
      await page.keyboard.press('Enter');
      await expect(page.locator('.palette-told')).toContainText(`It runs with ${use.split(' ').slice(0, use.startsWith('Ctrl+Page') ? 2 : 1).join(' ')} now.`);
      await page.keyboard.press('Escape');
      await page.keyboard.press(press);
      await expect(about, press).toHaveCount(1);
      await page.keyboard.press('Escape');
      expect(await page.evaluate(() => document.getElementById('chapters').innerHTML), press).toBe(before);
    }
    expect(await shown()).toMatch(/GotothenextchapterCtrl\+Alt\+↓(?!or)/);
    // a command's key and another use of it are both told; and one that can't be had says why
    await openPalette(page);
    await find(page, 'About NEO');
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Control+u');
    await expect(page.locator(STATE).getByRole('alert')).toHaveText('Ctrl+U already runs Underline. Ctrl+U moves half a screen with Vim keys on.');
    for (const [press, why] of [['Control+y', 'Ctrl+Y is Redo'], ['F11', 'F11 is Full Screen']]) {
      await page.keyboard.press(press);
      await expect(page.locator(STATE).getByRole('alert')).toHaveText(`${why} everywhere in NEO, so it can’t be changed. Choose others.`);
    }
  } finally {
    await vault.fixture.close();
  }
});

test('on a German and a Dvorak keyboard a key is recorded by its letter, shown so in the menu, and runs by it', async () => {
  const vault = await launch('book');
  const { page } = vault;
  try {
    const cdp = await page.context().newCDPSession(page);
    const press = async (layout, keys) => {
      const { key, code, ctrlKey, shiftKey } = pressOn(layout, keys);
      for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key, code, modifiers: (ctrlKey ? 2 : 0) + (shiftKey ? 8 : 0), windowsVirtualKeyCode: 0 });
    };
    const about = page.locator('.modal-backdrop:not([hidden])');
    await openPalette(page);
    await find(page, 'About NEO');
    for (const [layout, keys, shows, does] of [['German', 'Ctrl+Shift+-', 'Ctrl+Shift+−', 'free'], ['German', 'Ctrl+ß', 'Ctrl+ß', 'free'], ['German', 'Ctrl+Ö', 'Ctrl+Ö', /^Ctrl\+Ö already runs [^,]*[Ss]pell[^,]*\.$/], ['Dvorak', 'Ctrl+S', 'Ctrl+S', /^Ctrl\+S already runs [^,]*[Ss]napshot[^,]*\.$/]]) {
      await page.keyboard.press('Control+Enter');
      await press(layout, keys);
      if (does !== 'free') { await expect(page.locator(STATE).getByRole('alert')).toHaveText(does); await page.keyboard.press('Enter'); }
      await expect(page.locator('.palette-told')).toContainText(`It runs with ${shows} now.`);
      await page.keyboard.press('Escape');
      expect((await inMenu(vault, 'Help/About NEO'))[1]).toBe(false);
      await press(layout, keys);
      await expect(about, keys).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(about).toHaveCount(0);
      await openPalette(page);
      await find(page, 'About NEO');
    }
  } finally {
    await vault.fixture.close();
  }
});

test('a key can be cleared, and put back to NEO\'s, taken from whoever has it by then', async () => {
  const vault = await launch('book');
  const { page } = vault;
  try {
    const record = async (name) => { await find(page, name); await page.keyboard.press('Control+Enter'); };
    const told = (text) => expect(page.locator(`${CHOSEN} .palette-told`)).toContainText(text);
    await openPalette(page);
    for (const clear of [() => page.keyboard.press('Backspace'), () => button(page, 'Clear the key').click()]) {
      await record('Bold');
      await clear();
      await told('It has no key now.');
      expect(kept(vault)).toEqual({ 'key/bold': null });
      expect(await keyOf(page, 'Bold')).toBe('');
      await record('Bold');
      await expect(button(page, 'Clear the key')).toHaveCount(0);
      await button(page, 'Put back Ctrl+B').click();
      await told('It runs with Ctrl+B now.');
      expect(kept(vault)).toBe(undefined);
    }
    // one that NEO gives no key goes back to none, with nothing left in the file
    await record('About NEO');
    await page.keyboard.press('F9');
    await told('It runs with F9 now.');
    await record('About NEO');
    await expect(button(page, /Put back/)).toHaveCount(0);
    await page.keyboard.press('Backspace');
    await told('It has no key now.');
    expect(kept(vault)).toBe(undefined);
    // NEO's key for it, pressed, is as good as the button; and the key it has already changes nothing
    await record('Bold');
    await page.keyboard.press('Alt+b');
    await told('It runs with Alt+B now.');
    await record('Bold');
    await page.keyboard.press('Alt+b');
    await expect(page.locator(FIELD)).toBeFocused();
    expect(kept(vault)).toEqual({ 'key/bold': 'Alt+B' });
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Control+b');
    await told('It runs with Ctrl+B now.');
    expect(kept(vault)).toBe(undefined);
    // taken meanwhile
    await record('Italic');
    await page.keyboard.press('Control+b');
    await page.keyboard.press('Enter');
    await told('Bold has no key.');
    await record('Bold');
    await button(page, 'Put back Ctrl+B').click();
    await expect(page.locator(STATE).getByRole('alert')).toHaveText('Ctrl+B already runs Italic.');
    await page.keyboard.press('Enter');
    await told('It runs with Ctrl+B now. Italic has no key.');
    expect(kept(vault)).toEqual({ 'key/italic': null });
  } finally {
    await vault.fixture.close();
  }
});

test('one press does one thing: held or pressed twice, by Enter, Esc, the new key or a click', async () => {
  const vault = await launch('book');
  const { page } = vault;
  const hold = async (key, times = 5) => { for (let i = 0; i < times; i++) await page.keyboard.down(key); await page.keyboard.up(key); };
  try {
    await choose(page, '#chapters .chapter-body p', 4, 11);
    await openPalette(page);
    await find(page, 'Italic');
    await page.keyboard.down('Control');
    await hold('Enter');
    await page.keyboard.up('Control');
    await expect(page.locator(KEYS)).toBeFocused();
    await expect(page.locator(STATE).getByRole('alert')).toBeEmpty();
    await hold('Escape');
    await expect(page.locator(FIELD)).toBeFocused();
    await page.keyboard.press('Control+Enter');
    // let go in the wrong order, the letter goes nowhere
    await page.keyboard.down('Alt');
    for (let i = 0; i < 3; i++) await page.keyboard.down('i');
    await page.keyboard.up('Alt');
    for (let i = 0; i < 3; i++) await page.keyboard.down('i');
    await page.keyboard.up('i');
    await expect(page.locator('.palette-told')).toContainText('It runs with Alt+I now.');
    await expect(page.locator(FIELD)).toHaveValue('Italic');
    for (const [go, key] of [[async () => { await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); }, 'Ctrl+U'], [() => hold('Enter'), 'Ctrl+B'], [() => button(page, 'Replace').dblclick(), 'Ctrl+Shift+S']]) {
      await page.keyboard.press('Control+Enter');
      await page.keyboard.press(key.replace('Ctrl', 'Control').replace(/[A-Z]$/, (c) => c.toLowerCase()));
      await go();
      await expect(page.locator('.palette-told')).toContainText(`It runs with ${key} now.`);
      await expect(page.locator(FIELD)).toBeFocused();
    }
    await page.locator(`${CHOSEN} .palette-key`).dblclick();
    await expect(page.locator(KEYS)).toBeFocused();
    expect(await first(page).innerHTML()).toBe('The harbour floods twice a day.');
    // the second click of a double one is on what the first one brought: nothing, a row, or another button
    for (const name of ['Cancel', 'Clear the key']) {
      await button(page, name).dblclick();
      await expect(page.locator(FIELD), name).toBeFocused();
      if (name === 'Cancel') await page.locator(`${CHOSEN} .palette-key`).click();
    }
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Control+b');
    await expect(page.locator('.palette-told')).toContainText('It runs with Ctrl+B now.');
    await find(page, 'Bold');
    await page.keyboard.press('Control+Enter');
    await button(page, 'Put back Ctrl+B').dblclick();
    await expect(page.locator(STATE).getByRole('alert')).toHaveText('Ctrl+B already runs Italic.');
    await page.keyboard.press('Escape');
    await page.locator(FIELD).fill('');
    for (const row of (await page.locator('.palette-row').filter({ has: page.locator('button') }).all()).slice(0, 10)) {
      await row.locator('.palette-key').click();
      await button(page, 'Cancel').dblclick();
      await expect(page.locator(FIELD)).toBeFocused();
    }
    await find(page, 'Italic');
    // the twin: a later Enter runs it
    await page.waitForTimeout(350);
    await page.keyboard.press('Enter');
    await expect(page.locator(PALETTE)).toHaveCount(0);
    expect(await first(page).innerHTML()).toMatch(/<(i|em)>harbour/);
  } finally {
    await vault.fixture.close();
  }
});

test('the keyboard reaches each control and never leaves the palette', async () => {
  const { page, fixture } = await launch('notes');
  try {
    await choose(page, `${EDITOR} .cm-line`, 9, 15);
    const ring = async (key) => {
      const seen = [];
      for (let i = 0; i < 12; i++) {
        const at = await page.evaluate(() => { const el = document.querySelector('#command-palette :focus'); return el && (el.id || el.textContent); });
        if (seen.includes(at)) { expect(at).toBe(seen[0]); break; }
        seen.push(at);
        await page.keyboard.press(key);
      }
      return seen;
    };
    await openPalette(page);
    await find(page, 'Bold');
    expect(await ring('Tab')).toEqual(['palette-field', 'Ctrl+B']);
    await page.keyboard.press('Control+Enter');
    expect(await ring('Tab')).toEqual(['palette-record', 'Cancel', 'Clear the key']);
    expect(await ring('Shift+Tab')).toEqual(['palette-record', 'Clear the key', 'Cancel']);
    // a key pressed on a button is one for the command too, and the button may go for it
    await page.keyboard.press('Tab');
    await page.keyboard.press('Control+c');
    await expect(page.locator(KEYS)).toHaveValue('Ctrl+C');
    await expect(page.locator(KEYS)).toBeFocused();
    await page.keyboard.press('Control+i');
    expect(await ring('Tab')).toEqual(['palette-record', 'Replace', 'Cancel']);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator(STATE)).toHaveCount(0);
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Alt+b');
    await expect(page.locator('.palette-told')).toBeVisible();
    expect(await ring('Tab')).toEqual(['palette-field', 'Alt+B (yours)', 'Undo']);
  } finally {
    await fixture.close();
  }
});

test('a key that could not be kept: the writer hears why, every key is as it was, and it can be tried again', async () => {
  const vault = await launch('book');
  const { page } = vault;
  try {
    await openPalette(page);
    await find(page, 'Bold');
    const real = await page.evaluateHandle(() => { const real = window.writeLibrary; window.writeLibrary = () => Promise.reject(new Error('the disk is full')); return real; });
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Alt+b');
    await expect(page.locator(STATE).getByRole('alert')).toHaveText('The key was not kept: the disk is full. Try again.');
    await expect(page.locator(KEYS)).toBeFocused();
    expect(await inMenu(vault, 'File/Email Draft to Myself')).toEqual(['CmdOrCtrl+E', true]);
    expect(await page.evaluate(() => library.ownKeys)).toBe(undefined);
    // slow to fail, and the palette closed by then: the writer hears all the same, and the next palette is left alone
    await page.evaluate(() => { window.writeLibrary = () => new Promise((_resolve, reject) => { window.failNow = () => reject(new Error('the disk is slow')); }); });
    await page.keyboard.press('Alt+b');
    await page.keyboard.press('Alt+c');
    await page.locator(PALETTE).click({ position: { x: 5, y: 5 } });
    await expect(page.locator(PALETTE)).toHaveCount(0);
    await openPalette(page);
    await page.evaluate(() => { window.failNow(); });
    await expect(page.locator('#hint')).toHaveText('The key was not kept: the disk is slow. Try again.');
    expect(await page.evaluate(() => library.ownKeys)).toBe(undefined);
    await expect(page.locator(FIELD)).toBeFocused();
    await page.evaluate((real) => { window.writeLibrary = real; }, real);
    await find(page, 'Bold');
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Alt+b');
    await expect(page.locator('.palette-told')).toContainText('It runs with Alt+B now.');
    await page.evaluate(() => { window.writeLibrary = () => Promise.reject(new Error('the disk is full')); });
    await button(page, 'Undo').click();
    await expect(page.locator('#hint')).toHaveText('Undo did not work: the disk is full. Try again.');
    expect(await page.evaluate(() => library.ownKeys)).toEqual({ 'key/bold': 'Alt+B' });
    await page.evaluate((real) => { window.writeLibrary = real; }, real);
    await button(page, 'Undo').click();
    await expect(page.locator('.palette-told')).toHaveCount(0);
    expect(kept(vault)).toBe(undefined);
  } finally {
    await vault.fixture.close();
  }
});

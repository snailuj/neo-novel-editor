import { test, expect } from '@playwright/test';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { goTo } from '../support/go-to.mjs';
import { answers, editAt, EDITOR, LAMPS, launchVault, LONG, onDisk, openNote, PAGE, release, TIDES, VAULT } from '../support/notes-vault.mjs';
import { pressOnCard } from '../support/save-card.mjs';

// What the app tells the writer of a note's saving (wiki/save-line.ts, save-card.ts), with real keys.
// Rules, for each thing that can come of a save:
// - it is said beside the note, in sight, and the file is as it says;
// - the line being typed stays where it is on the screen, and nothing lies over it;
// - the keyboard stays where it was, whichever button is pressed;
// - of two texts that cannot both be had, neither is lost, whichever is chosen;
// - of a note gone from, nothing is left beside what comes in its place, but for words that are in no
//   file: those are said to be, by the list, until they are.

const LONG_ID = 'lore/Long note.html';
const NOTES = { ...VAULT, [LONG_ID]: LONG };
const word = (page) => page.locator(`${PAGE} .hoard-note-save`);
const card = (page) => page.locator(`${PAGE} .hoard-note-card`);
const button = (page, name) => page.locator(PAGE).getByRole('button', { name, exact: true });
const beside = (page) => page.locator(`${PAGE} .hoard-note-beside-words`);
const put = (library, id, text) => writeFileSync(path.join(library, ...id.split('/')), text);
const change = (library, id, from, to) => put(library, id, onDisk(library, id).replace(from, to));

const narrow = async ({ app, page }) => {
  await app.evaluate(({ BrowserWindow }) => { const [w] = BrowserWindow.getAllWindows(); w.setMinimumSize(300, 300); w.setContentSize(420, 800); });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(420);
};

/** The line the caret is in, on the screen, and whether anything but it is what a press there would hit. */
const typedLine = (page) => page.evaluate((editor) => {
  const at = getSelection().focusNode;
  const line = (at instanceof Element ? at : at.parentElement).closest('.cm-line');
  const { top, bottom, left } = line.getBoundingClientRect();
  const hit = document.elementFromPoint(left + 4, (top + bottom) / 2);
  return { top: Math.round(top), clear: line.contains(hit), typing: !!document.activeElement.closest(editor) };
}, EDITOR);

async function onVault(run, more = {}) {
  const vault = await launchVault({ notes: { ...NOTES, ...more } });
  try { await run(vault); } finally { await vault.fixture.close(); }
}
const tides = async ({ page }) => {
  await openNote(page, 'Tide tables', 'Lore', 'Coast');
  await editAt(page, 'floods twice');
};

test('Saved shows with its time once the file has the words, and goes with the next key', () => onVault(async (vault) => {
  const { page, library } = vault;
  await tides(vault);
  await expect(word(page)).toHaveText('');
  await page.keyboard.type(' Bells ring.');
  await expect(word(page)).toHaveText('Editing');
  await expect(word(page)).toHaveText(/^Saved \d{1,2}[:.]\d\d/);
  expect(onDisk(library, TIDES)).toContain('floods twice a day. Bells ring.</p>');
  await page.keyboard.press('x');
  expect(await word(page).textContent()).toBe('Editing');
  // back to what the file has, it is saved as it was
  await page.keyboard.press('Backspace');
  await expect(word(page)).toHaveText(/^Saved/);
  await expect(card(page)).toBeHidden();
}));

test('a save refused says why, with Save again, which leaves the keyboard in the text; the words are there after a restart', () => onVault(async (vault) => {
  const { app, page, library } = vault;
  await tides(vault);
  const { top } = await typedLine(page);
  await answers(app, { 'pages.edit': 'fail' });
  await page.keyboard.type(' Bells ring.');
  await expect(card(page).getByRole('alert')).toHaveText('Your change was not saved: the disk could not be reached. Your words are kept on this computer.');
  await expect(word(page)).toHaveText('Not saved');
  expect(await typedLine(page)).toEqual({ top, clear: true, typing: true });
  await pressOnCard(button(page, 'Save again'));
  await expect(word(page)).toHaveText('Not saved');
  await page.keyboard.type(' Twice.');
  expect(onDisk(library, TIDES)).toBe(NOTES[TIDES]);

  await page.reload();
  await page.waitForFunction(() => !!window.hoard && !!library);
  await page.locator('#places').getByRole('button', { name: 'Notes', exact: true }).click();
  await openNote(page, 'Tide tables', 'Lore', 'Coast');
  // the last save went out as the window closed, and nobody heard what came of it, so the writer is asked
  await expect(card(page).locator('.hoard-note-text').first()).toHaveText('The harbour floods twice a day. Bells ring. Twice.');
  await expect(page.locator(EDITOR)).toContainText('floods twice a day. Bells ring. Twice.');
  await pressOnCard(button(page, 'Keep what I typed'));
  await expect(word(page)).toHaveText('Not saved');
  await answers(app, {});
  await button(page, 'Save again').focus();
  await page.keyboard.press('Enter');
  await expect(word(page)).toHaveText(/^Saved/);
  await expect(card(page)).toBeHidden();
  expect(onDisk(library, TIDES)).toContain('floods twice a day. Bells ring. Twice.</p>');
  // the button pressed by a key has gone, so the keyboard goes on in the text
  await expect(page.locator(EDITOR)).toBeFocused();
}));

test('a change made elsewhere in another place is joined in, and said in the line under the title', () => onVault(async (vault) => {
  const { page, library } = vault;
  await tides(vault);
  const { top } = await typedLine(page);
  change(library, TIDES, 'write the hours down', 'write the hours in chalk');
  // a paragraph more above the one being typed
  change(library, TIDES, '<p>The harbour', '<p>It is an old harbour.</p>\n<p>The harbour');
  await page.keyboard.type(' Bells ring.');
  await expect(page.locator(`${PAGE} .hoard-note-meta`)).toContainText(/Saved .*A change made elsewhere was added\.$/);
  expect(onDisk(library, TIDES)).toMatch(/It is an old harbour\.[^]*floods twice a day\. Bells ring\.[^]*write the hours in chalk/);
  await expect(page.locator(EDITOR)).toContainText('in chalk');
  expect(await typedLine(page)).toEqual({ top, clear: true, typing: true });
  // what the keyboard is in is all that undo changes
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator(EDITOR)).not.toContainText('Bells ring.');
  await expect(page.locator(EDITOR)).toContainText('in chalk');
}));

for (const [chosen, back, inIt, out] of [
  ['Keep what I typed', 'Put back the file\'s text', 'The harbour floods twice a day. Bells ring.', 'The harbour never floods.'],
  ['Use the file\'s text', 'Put back what I typed', 'The harbour never floods.', 'The harbour floods twice a day. Bells ring.'],
]) {
  test(`both texts show, and after ${chosen} the other is put back by a button, or is there after a restart`, () => onVault(async (vault) => {
    const { page, library } = vault;
    await tides(vault);
    const { top } = await typedLine(page);
    change(library, TIDES, 'The harbour floods twice a day.', 'The harbour never floods.');
    await page.keyboard.type(' Bells ring.');
    await expect(word(page)).toHaveText(/^Not saved/);
    await expect(card(page).locator('.hoard-note-text')).toHaveText(['The harbour floods twice a day. Bells ring.', 'The harbour never floods.']);
    expect(await typedLine(page)).toEqual({ top, clear: true, typing: true });
    expect(onDisk(library, TIDES)).toContain('The harbour never floods.');
    await pressOnCard(button(page, chosen));
    await expect.poll(() => onDisk(library, TIDES)).toContain(`<p>${inIt}</p>`);
    await expect(word(page)).toHaveText(/^Saved/);
    await expect(beside(page)).toHaveText(out);
    expect(await typedLine(page)).toEqual({ top, clear: true, typing: true });

    await button(page, back).click();
    await expect.poll(() => onDisk(library, TIDES)).toContain(`<p>${out}</p>`);
    expect(onDisk(library, TIDES)).not.toContain(inIt);
    await expect(beside(page)).toHaveText(inIt);
    expect((await typedLine(page)).top).toBe(top);

    await page.reload();
    await page.waitForFunction(() => !!window.hoard && !!library);
    await page.locator('#places').getByRole('button', { name: 'Notes', exact: true }).click();
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await expect(beside(page)).toHaveText(inIt);
    expect(onDisk(library, TIDES)).toContain(`<p>${out}</p>`);
  }));
}

test('a note moved elsewhere keeps its text here, and Save as a new note makes a file beside the moved one', () => onVault(async (vault) => {
  const { page, library } = vault;
  await tides(vault);
  const { top } = await typedLine(page);
  rmSync(path.join(library, ...TIDES.split('/')));
  put(library, 'lore/Tide tables.html', NOTES[TIDES]);
  await page.keyboard.type(' Bells ring.');
  await expect(word(page)).toHaveText('Not saved');
  await expect(card(page)).toContainText('This is the last text NEO read, with anything you typed since.');
  expect(await typedLine(page)).toEqual({ top, clear: true, typing: true });
  await pressOnCard(button(page, 'Save as a new note'));
  await expect(card(page)).toBeHidden();
  await expect.poll(() => { try { return onDisk(library, 'lore/Coast/Tide tables 2.html'); } catch { return ''; } }).toContain('floods twice a day. Bells ring.</p>');
  expect(onDisk(library, 'lore/Tide tables.html')).toBe(NOTES[TIDES]);
  // the column scrolls by whole pixels, so by less than one it may be off
  expect(Math.abs((await typedLine(page)).top - top)).toBeLessThanOrEqual(1);
}));

test('in a narrow window the word rests in one place, however far the line it stands in is scrolled under the toolbar', () => onVault(async (vault) => {
  const { page } = vault;
  await openNote(page, 'Long note', 'Lore');
  await narrow(vault);
  await editAt(page, 'Line 3 of');
  await page.keyboard.type(' Bells.');
  await expect(word(page)).toHaveText(/^Saved/);
  const [places, restless] = await page.evaluate(async (column) => {
    const frame = () => new Promise((resolve) => { requestAnimationFrame(resolve); });
    const scroller = document.querySelector(`${column} .hoard-col-scroll`);
    const now = () => { const { parentElement } = document.querySelector(`${column} .hoard-note-save`); return parentElement.closest('.hoard-col-bar') ? 'toolbar' : 'line'; };
    const [seen, moving] = [new Set(), []];
    for (let to = 0; to < 200; to++) {
      scroller.scrollTop = to;
      for (let n = 0; n < 4; n++) await frame();
      const rests = [];
      for (let n = 0; n < 6; n++) { await frame(); rests.push(`${now()} ${scroller.scrollTop}`); }
      seen.add(now());
      if (new Set(rests).size > 1) moving.push(to);
    }
    return [[...seen], moving];
  }, PAGE);
  expect(places).toEqual(['line', 'toolbar']);
  expect(restless).toEqual([]);
}));

test('far down a long note the word is in the toolbar, and a card leaves the last line where it is and in sight', () => onVault(async (vault) => {
  const { app, page, library } = vault;
  await openNote(page, 'Long note', 'Lore');
  await page.locator(EDITOR).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' The');
  await expect(page.locator(`${PAGE} .hoard-col-bar .hoard-note-save`)).toHaveText(/^Saved/);
  await expect(word(page)).toBeInViewport({ ratio: 1 });
  const { top } = await typedLine(page);
  await answers(app, { 'pages.edit': 'fail' });
  await page.keyboard.type(' very');
  await expect(card(page)).toBeInViewport({ ratio: 1 });
  expect(await typedLine(page)).toEqual({ top, clear: true, typing: true });
  await answers(app, {});
  change(library, LONG_ID, 'Line 80 of', 'Row 80 of');
  change(library, LONG_ID, /harbour\. The<\/p>\n<\/body>/, 'sea.</p>\n</body>');
  await page.keyboard.type(' end.');
  await expect(card(page).locator('.hoard-note-text')).toHaveCount(2);
  expect(await typedLine(page)).toEqual({ top, clear: true, typing: true });
  await pressOnCard(button(page, 'Use the file\'s text'));
  // the lines left out are far above, so it is said where they are
  await expect(card(page)).toHaveText(/The lines you did not choose are above the text\.$/);
  expect((await typedLine(page)).typing).toBe(true);
}));

/** A word half composed at the end of the text; `under`: what the lines around it came to read while it was. */
async function composeIn(page) {
  const ime = await page.context().newCDPSession(page);
  await page.evaluate((editor) => {
    window.__under = [];
    let composing = false;
    document.addEventListener('compositionstart', () => { composing = true; }, true);
    document.addEventListener('compositionend', () => { composing = false; }, true);
    const around = () => [...document.querySelectorAll(`${editor} .cm-line`)].map((el) => el.textContent).filter((text) => !text.startsWith('The harbour')).join();
    const was = around();
    new MutationObserver(() => { if (composing && around() !== was) window.__under.push(around()); }).observe(document.querySelector(editor), { childList: true, characterData: true, subtree: true });
  }, EDITOR);
  await page.keyboard.type(' ');
  await ime.send('Input.imeSetComposition', { text: 'かね', selectionStart: 2, selectionEnd: 2 });
  return { ime, under: () => page.evaluate(() => window.__under) };
}

test('a change made elsewhere waits for a word being composed, and is joined in after it', () => onVault(async (vault) => {
  const { page, library } = vault;
  await tides(vault);
  change(library, TIDES, 'write the hours down', 'write the hours in chalk');
  const { ime, under } = await composeIn(page);
  await expect.poll(() => onDisk(library, TIDES)).toContain('in chalk');
  await expect.poll(() => onDisk(library, TIDES)).toContain('かね');
  await page.waitForTimeout(700);
  expect(await under()).toEqual([]);
  await expect(page.locator(EDITOR)).toContainText('write the hours down');
  await expect(word(page)).not.toHaveText(/^Saved/);
  await ime.send('Input.insertText', { text: '鐘' });
  await expect(page.locator(EDITOR)).toContainText('write the hours in chalk');
  await expect(word(page)).toHaveText(/^Saved/);
  expect(onDisk(library, TIDES)).toMatch(/twice a day\. 鐘<\/p>[^]*in chalk/);
}));

test('a note shown again while a word is composed takes the word as it stands before anything else changes', () => onVault(async (vault) => {
  const { page, library } = vault;
  await tides(vault);
  const { under } = await composeIn(page);
  change(library, TIDES, 'write the hours down', 'write the hours in chalk');
  await page.evaluate(() => window.hoard.wiki.pane.reload());
  await expect(page.locator(EDITOR)).toContainText('write the hours in chalk');
  expect(await under()).toEqual([]);
  await expect(page.locator(EDITOR)).toContainText('twice a day. かね');
  await expect(page.locator(EDITOR)).toBeFocused();
  await page.keyboard.type('!');
  await expect.poll(() => onDisk(library, TIDES)).toMatch(/twice a day\. かね!<\/p>[^]*in chalk/);
}));

const reload = (page) => page.evaluate(() => window.hoard.wiki.pane.reload());
const screenIs = (page) => page.evaluate(() => window.hoard.paneMarks.editor().getDoc());
const undo = (page) => page.keyboard.press('ControlOrMeta+z');
async function restart(page) {
  await page.reload();
  await page.waitForFunction(() => !!window.hoard && !!library);
  await page.locator('#places').getByRole('button', { name: 'Notes', exact: true }).click();
  await openNote(page, 'Tide tables', 'Lore', 'Coast');
}

for (const isShownAgain of [false, true]) {
  test(`a file changed once more before Use the file's text${isShownAgain ? ', with the note shown again,' : ''} is asked about anew, and Saved is said of that text`, () => onVault(async (vault) => {
    const { page, library } = vault;
    await tides(vault);
    change(library, TIDES, 'The harbour floods twice a day.', 'The harbour never floods.');
    await page.keyboard.type(' Bells ring.');
    await expect(card(page).locator('.hoard-note-text')).toHaveCount(2);
    change(library, TIDES, 'The harbour never floods.', 'NEWEST TEXT.');
    if (isShownAgain) await reload(page);
    else await pressOnCard(button(page, 'Use the file\'s text'));
    await expect(card(page).locator('.hoard-note-text')).toHaveText(['The harbour floods twice a day. Bells ring.', 'NEWEST TEXT.']);
    await expect(word(page)).toHaveText(/^Not saved/);
    await expect(page.locator(EDITOR)).toContainText('Bells ring.');
    await pressOnCard(button(page, 'Use the file\'s text'));
    await expect(word(page)).toHaveText(/^Saved/);
    expect(await screenIs(page)).toBe(onDisk(library, TIDES));
    expect(onDisk(library, TIDES)).toContain('<p>NEWEST TEXT.</p>');
    await expect(beside(page)).toHaveText('The harbour floods twice a day. Bells ring.');
  }));
}

test('two texts that differ in formatting alone show their HTML, and the one not chosen is there after a restart', () => onVault(async (vault) => {
  const { page, library } = vault;
  await openNote(page, 'Tide tables', 'Lore', 'Coast');
  await editAt(page, 'write the hours');
  for (let n = 0; n < 2; n++) await page.keyboard.press('Shift+ControlOrMeta+ArrowLeft');
  change(library, TIDES, 'the hours down.', '<em>the hours down.</em>');
  await page.keyboard.press('ControlOrMeta+b');
  await expect(card(page).locator('.hoard-note-text')).toHaveText([/<strong>down\.<\/strong>/, /<em>the hours down\.<\/em>/]);
  await expect(card(page)).toContainText('only the formatting, a link or a tag differs');
  await pressOnCard(button(page, 'Use the file\'s text'));
  await expect(word(page)).toHaveText(/^Saved/);
  await expect(beside(page)).toHaveText(/<strong>down\.<\/strong>/);
  await restart(page);
  await expect(beside(page)).toHaveText(/<strong>down\.<\/strong>/);
  expect(onDisk(library, TIDES)).toContain('<em>the hours down.</em>');
}));

test('with no room to keep words, a failed save says they are only in the window, and that they are kept once there is room', () => onVault(async (vault) => {
  const { app, page } = vault;
  await tides(vault);
  await page.evaluate(() => {
    for (let size = 2 ** 20; size >= 1; size /= 2) {
      try { for (let n = 0; ; n++) localStorage.setItem(`filler ${size} ${n}`, 'x'.repeat(size)); } catch { /* full for this size */ }
    }
  });
  await answers(app, { 'pages.edit': 'fail' });
  await page.keyboard.type(' Bells ring.');
  await expect(card(page).getByRole('alert')).toHaveText('Your change was not saved: the disk could not be reached. Your words are only in this window, so keep it open until they are saved.');
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('filler')) localStorage.removeItem(key); });
  await expect(card(page).getByRole('alert')).toHaveText(/Your words are kept on this computer\.$/);
  await answers(app, {});
  await page.evaluate(() => localStorage.clear());
}));

// ---- undo after a text from outside: it takes back the writer's own words, and no others -------
test('undo after Use the file\'s text leaves that text whole, and so does undo after Put back', () => onVault(async (vault) => {
  const { page, library } = vault;
  await tides(vault);
  change(library, TIDES, 'The harbour floods twice a day.', 'The harbour never floods at all.');
  await page.keyboard.type(' Bells ring.');
  await pressOnCard(button(page, 'Use the file\'s text'));
  await expect(word(page)).toHaveText(/^Saved/);
  const theirs = onDisk(library, TIDES);
  for (let n = 0; n < 3; n++) await undo(page);
  expect(await screenIs(page)).toBe(theirs);
  await button(page, 'Put back what I typed').click();
  await expect.poll(() => onDisk(library, TIDES)).toContain('<p>The harbour floods twice a day. Bells ring.</p>');
  const back = await screenIs(page);
  for (let n = 0; n < 3; n++) await undo(page);
  expect(await screenIs(page)).toBe(back);
  await page.keyboard.press('End');
  await page.keyboard.type(' More.');
  await undo(page);
  expect(await screenIs(page)).toBe(back);
  await page.waitForTimeout(1200);
  expect(onDisk(library, TIDES)).toBe(back);
}));

test('undo after letters taken out leaves the word the file went on with, and undoes typing elsewhere', () => onVault(async (vault) => {
  const { page, library } = vault;
  await openNote(page, 'Tide tables', 'Lore', 'Coast');
  await editAt(page, 'write the hours down.');
  await page.keyboard.type(' In ink.');
  await expect.poll(() => onDisk(library, TIDES)).toContain('In ink.');
  await editAt(page, 'floods twice a day.');
  change(library, TIDES, 'twice a day.', 'twice a day or so.');
  for (let n = 0; n < 4; n++) await page.keyboard.press('Backspace');
  await pressOnCard(button(page, 'Use the file\'s text'));
  await expect(word(page)).toHaveText(/^Saved/);
  const theirs = onDisk(library, TIDES);
  expect(theirs).toMatch(/twice a day or so\.<\/p>[^]*In ink\./);
  await undo(page);
  expect(await screenIs(page)).toBe(theirs.replace(' In ink.', ''));
}));

test('undo in the raw HTML after a class was changed elsewhere puts no letters beside it', () => onVault(async (vault) => {
  const { page, library } = vault;
  put(library, TIDES, onDisk(library, TIDES).replace('<p>The harbour', '<p class="lamps">The harbour'));
  await tides(vault);
  await page.keyboard.press('ControlOrMeta+Shift+h');
  await expect(page.locator(`${PAGE} .hne-source`)).toBeVisible();
  await page.evaluate(() => {
    const { view, getDoc } = window.hoard.paneMarks.editor();
    view.dispatch({ selection: { anchor: getDoc().indexOf('class="lamps') + 'class="lamps'.length } });
    view.focus();
  });
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await expect.poll(() => onDisk(library, TIDES)).toContain('class="lam"');
  change(library, TIDES, 'class="lam"', 'class="keepers"');
  await reload(page);
  await expect.poll(() => screenIs(page)).toContain('class="keepers"');
  const theirs = onDisk(library, TIDES);
  await undo(page);
  expect(await screenIs(page)).toBe(theirs);
}));

const offer = (page) => page.locator('.hoard-unmade-note');
const inList = (page, name) => page.locator('#notes-list').getByRole('button', { name });
/** What stands in a note's place once it is gone from, each reached as a writer does. */
const AWAY = {
  'the front page': { go: (page) => inList(page, 'Recently changed').click(), there: (page) => page.locator(`${PAGE} .hoard-front`) },
  'the names not written yet': { go: (page) => inList(page, /^Not written yet/).click(), there: (page) => page.locator(`${PAGE} .hoard-unwritten`) },
  'another note, by Ctrl+O': { go: (page) => goTo(page, 'Lamp keepers'), there: (page) => page.locator(`${PAGE} .hoard-wiki-title`, { hasText: 'Lamp keepers' }) },
};
const OUT = { [LAMPS]: NOTES[LAMPS].replace('one lamp', 'one [[Lens]]') };

for (const [place, { go, there }] of Object.entries(AWAY)) {
  test(`gone to ${place}, a note whose save failed or waits for a choice is said not to be saved, and one that is saved is not`, () => onVault(async (vault) => {
    const { app, page, library } = vault;
    const leave = async () => {
      await go(page);
      await expect(there(page)).toBeVisible();
      await expect(card(page)).toBeHidden();
      await expect(word(page).filter({ hasText: /./ })).toHaveCount(0);
    };
    await tides(vault);
    await page.keyboard.type(' Bells ring.');
    await leave();
    expect(onDisk(library, TIDES)).toContain('twice a day. Bells ring.</p>');
    await expect(offer(page)).toHaveCount(0);

    // gone from before the pause that a save waits for
    await goTo(page, 'Tide tables');
    await answers(app, { 'pages.edit': 'fail' });
    await editAt(page, 'floods twice');
    await page.keyboard.type(' Twice.');
    await leave();
    await expect(offer(page)).toHaveText(/^Tide tables is not saved\. What you typed is kept\./);
    expect(onDisk(library, TIDES)).not.toContain('Twice.');
    change(library, TIDES, 'The harbour floods twice a day. Bells ring.', 'The harbour never floods.');
    await answers(app, {});
    await offer(page).getByRole('button', { name: 'Open it' }).click();
    await expect(card(page).locator('.hoard-note-text')).toHaveText(['The harbour floods twice a day. Bells ring. Twice.', 'The harbour never floods.']);
    await expect(offer(page)).toBeHidden();

    await leave();
    await expect(offer(page)).toHaveText(/^Tide tables is not saved\./);
    await goTo(page, 'Tide tables');
    await pressOnCard(button(page, 'Keep what I typed'));
    await expect(word(page)).toHaveText(/^Saved/);
    expect(onDisk(library, TIDES)).toContain('<p>The harbour floods twice a day. Bells ring. Twice.</p>');
    await expect(offer(page)).toHaveCount(0);
  }, OUT));
}

const comeBack = (page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
const drafts = (page) => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('hoard-note-drafts')).map((key) => localStorage.getItem(key)).join());

for (const [seen, look] of [['once the window is come back to', comeBack], ['once another note is opened', (page) => goTo(page, 'The old wall')]]) {
  test(`words not saved that another hand has put in the file are let go ${seen}, but not while the file has one line too few of them`, () => onVault(async (vault) => {
    const { app, page, library } = vault;
    const LINE = '<p>The harbour floods twice a day.</p>';
    await tides(vault);
    await answers(app, { 'pages.edit': 'fail' });
    // the line that is there already, typed once more
    await page.keyboard.type('\nThe harbour floods twice a day.');
    await goTo(page, 'Lamp keepers');
    await expect(offer(page)).toHaveText(/^Tide tables is not saved\. What you typed is kept\./);
    const kept = await drafts(page);
    expect(kept.split('floods twice').length).toBeGreaterThan(2);

    change(library, TIDES, 'the hours down.', 'the hours down, twice.');
    await comeBack(page);
    await goTo(page, 'A thought about ropes');
    await page.waitForTimeout(700);
    await expect(offer(page)).toHaveText(/^Tide tables is not saved\. What you typed is kept\./);
    expect(await drafts(page)).toBe(kept);

    change(library, TIDES, LINE, `${LINE}\n${LINE}`);
    await look(page);
    await expect(offer(page)).toHaveCount(0);
    expect(await drafts(page)).toBe('');
  }));
}

test('the text of a note stays where it is when it is known late that it is not the librarian\'s', () => onVault(async (vault) => {
  const { app, page } = vault;
  await answers(app, { 'review.owners': 'hold' });
  // with enough words in it that nothing else is said there
  await openNote(page, 'Long note', 'Lore');
  await editAt(page, 'Line 3 of');
  const mode = page.locator(`${PAGE} .hoard-note-mode`);
  const was = await typedLine(page);
  await expect(mode.locator('p:visible')).toHaveText(['']);
  const room = await mode.evaluate((el) => el.getBoundingClientRect().height);
  // the note is the writer's own: the room for the line stays
  await answers(app, {});
  await release(app);
  await page.waitForTimeout(400);
  expect(await typedLine(page)).toEqual(was);
  expect(room).toBeGreaterThan(10);
  await expect(mode).toBeVisible();
  // the next, with whose it is known at once, has no such room
  await goTo(page, 'The old wall');
  await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The old wall');
  await expect(mode.locator('[data-room]')).toHaveCount(0);
}));

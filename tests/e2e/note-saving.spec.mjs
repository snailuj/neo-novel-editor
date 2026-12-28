import { test, expect } from '@playwright/test';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { answers, editAt, EDITOR, launchVault, LONG, onDisk, openNote, PAGE, TIDES, VAULT } from '../support/notes-vault.mjs';

// What the app tells the writer of a note's saving (wiki/save-line.ts, save-card.ts), with real keys.
// Rules, for each thing that can come of a save:
// - it is said beside the note, in sight, and the file is as it says;
// - the line being typed stays where it is on the screen, and nothing lies over it;
// - the keyboard stays where it was, whichever button is pressed;
// - of two texts that cannot both be had, neither is lost, whichever is chosen.

const LONG_ID = 'lore/Long note.html';
const NOTES = { ...VAULT, [LONG_ID]: LONG };
const word = (page) => page.locator(`${PAGE} .hoard-note-save`);
const card = (page) => page.locator(`${PAGE} .hoard-note-card`);
const button = (page, name) => page.locator(PAGE).getByRole('button', { name, exact: true });
const beside = (page) => page.locator(`${PAGE} .hoard-note-beside-words`);
const put = (library, id, text) => writeFileSync(path.join(library, ...id.split('/')), text);
const change = (library, id, from, to) => put(library, id, onDisk(library, id).replace(from, to));

/** The line the caret is in, on the screen, and whether anything but it is what a press there would hit. */
const typedLine = (page) => page.evaluate((editor) => {
  const at = getSelection().focusNode;
  const line = (at instanceof Element ? at : at.parentElement).closest('.cm-line');
  const { top, bottom, left } = line.getBoundingClientRect();
  const hit = document.elementFromPoint(left + 4, (top + bottom) / 2);
  return { top: Math.round(top), clear: line.contains(hit), typing: !!document.activeElement.closest(editor) };
}, EDITOR);

async function onVault(run) {
  const vault = await launchVault({ notes: NOTES });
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
  await button(page, 'Save again').click();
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
  await button(page, 'Keep what I typed').click();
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
    await button(page, chosen).click();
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
  await expect(word(page)).toHaveText('No longer in your vault');
  await expect(card(page)).toContainText('This is the last text NEO read, with anything you typed since.');
  expect(await typedLine(page)).toEqual({ top, clear: true, typing: true });
  await button(page, 'Save as a new note').click();
  await expect(card(page)).toBeHidden();
  await expect.poll(() => { try { return onDisk(library, 'lore/Coast/Tide tables 2.html'); } catch { return ''; } }).toContain('floods twice a day. Bells ring.</p>');
  expect(onDisk(library, 'lore/Tide tables.html')).toBe(NOTES[TIDES]);
  expect((await typedLine(page)).top).toBe(top);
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
  await button(page, 'Use the file\'s text').click();
  // the lines left out are far above, so it is said where they are
  await expect(card(page)).toHaveText(/The lines you did not choose are kept above the text\.$/);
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

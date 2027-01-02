// A phone added with its passkey, locked and unlocked, and someone writing on it: for the specs of the sign-in and of the devices.
import { expect } from '@playwright/test';
import { note } from './support.mjs';

export const HARBOUR = 'lore/Lamp Harbour.html';
export const BELL = 'lore/Bell.html';
const LINES = Array.from({ length: 40 }, (_, i) => `<p>Line ${i + 1} about the shingle.</p>`).join('\n');
const TEXT = note('Lamp Harbour', `<p>A harbour of nine lamps.</p>\n${LINES}\n<p>The last line.</p>`);
/** The notes a vault of these specs holds. */
export const FILES = { [HARBOUR]: TEXT, [BELL]: note('Bell', '<p>It rings twice.</p>') };

export const cover = (page) => page.locator('#sign-in');
export const unlockButton = (page) => cover(page).getByRole('button', { name: 'Unlock' });
export const row = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
export const editor = (page) => page.locator('#notes-page .hoard-note-editor');
export const chapter = (page) => page.locator('.chapter-body').first();

export async function unlock(page) {
  await unlockButton(page).tap();
  await expect(cover(page)).toHaveCount(0);
}
/** The server lets go of the session, as it does once nobody has used it for a while. The page is not told. */
export async function runOut(page) {
  expect(await page.evaluate(() => fetch('/v1/sign-in/out', { method: 'POST' }).then((res) => res.status))).toBe(204);
}
/** And the page hears of it, with whatever is being typed typed on. */
export const hears = (page) => page.evaluate(() => { window.neoSignIn.look(); });

export async function openNote(page, key = HARBOUR) {
  await expect(row(page, 'lore')).toBeVisible();
  if (!await row(page, key).isVisible()) await row(page, 'lore').tap();
  await row(page, key).tap();
  await expect(editor(page)).toBeVisible();
}
export async function edit(page, line) {
  await openNote(page);
  await page.locator('#notes-page').getByRole('button', { name: 'Edit', exact: true }).tap();
  await editor(page).getByText(line, { exact: true }).tap();
  await page.keyboard.press('End');
}
export async function newChapter(page) {
  await expect(row(page, 'lore')).toBeVisible(); // with no book yet the page opens at the notes
  await page.locator('#places button[data-place="books"]').tap();
  await expect(page.locator('.new-book, #fr-name').first()).toBeVisible();
  if (await page.locator('#firstrun').isVisible()) {
    await page.locator('#fr-name').fill('Wren Ashby');
    await page.locator('.fr-choice[data-style=pantser]').tap();
    await page.locator('#fr-done').tap();
    await expect(page.locator('#firstrun')).toBeHidden();
  }
  await page.locator('.new-book').first().tap();
  await expect(page.locator('#tp-title')).toBeFocused();
  await page.keyboard.type('Crossing');
  await page.keyboard.press('Enter');
  await chapter(page).tap();
}
/** The words of every chapter the server has. */
export const chaptersOf = (v) => v.git('ls-files', '--others', '--cached', '--', '*/chapters/*.html').split('\n').filter(Boolean).map((name) => v.read(name)).join('\n');
/** The app tells its log of a save it did not get through, as it does of one with no connection. */
export const others = (errors) => errors.filter((e) => !/^save:? (refused|kept the unconfirmed words)/.test(e));
export const times = (text = '', words) => text.split(words).length - 1;

/** Where the writer is: the caret and what is chosen, and how far every part of the page is scrolled. */
export const standing = (page) => page.evaluate(() => {
  const at = document.activeElement;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection();
  // a scroll bar shows for as long as it moves, and the other classes after the first come and go
  const part = (el) => `${el.tagName}#${el.id}.${[...el.classList].find((name) => name !== 'show-scrollbar') ?? ''}`;
  return {
    focus: part(at), caret: 'selectionStart' in at ? [at.selectionStart, at.selectionEnd] : null,
    chosen: [anchorNode?.textContent, anchorOffset, focusNode?.textContent, focusOffset],
    scrolled: [window.scrollY, ...[...document.querySelectorAll('*')].filter((el) => el.scrollTop || el.scrollLeft).map((el) => `${part(el)} ${Math.round(el.scrollTop)} ${Math.round(el.scrollLeft)}`)],
  };
});

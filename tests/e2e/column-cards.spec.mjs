import { test, expect } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LINES, PAGE, pageBeside, pageFile, readMarks, selectIn, VELL } from '../support/pane-page.mjs';

// The cards in the page column, worked with a real pointer and real keys. Rules:
// - an answer half typed on a comment's card is sent or kept, never dropped, whatever draws
//   the card again;
// - drawing the column again never leaves the keyboard outside it, and Space never presses
//   again a button the pointer clicked;
// - what a card can do is in sight before the pointer comes to it.

const TEXT = '<p data-block="b1">The harbour of Vell faces west.</p><p data-block="b2">Its keeper rows at dawn.</p>';
const OTHER = 'wiki/Other.html';
const NOTE = 'lore/Tides.html';
const NEXT = 'lore/Wells.html';
const noteOf = (title, n) => `<!doctype html>\n<title>${title}</title>\n<body>\n${Array.from({ length: n }, (_, i) => `<p>Line ${i} goes on {author="Quill" date="2026-11-02"++words ${i}++} here.</p>`).join('\n')}\n</body>\n`;
const alertLine = '.hoard-pane-marks > .hoard-alert';

async function beside(run, { librarian = false, html = TEXT, opens = [VELL] } = {}) {
  const extra = { [OTHER]: '<p data-block="o1">Another page.</p>', [NOTE]: noteOf('Tides', 3), [NEXT]: noteOf('Wells', 2) };
  const at = await pageBeside(html, { extra, tracked: false, librarian });
  try {
    for (const id of opens) await openPage(at.page, id);
    await run(at);
  } finally {
    await at.fixture.close();
    await rm(at.profile, { recursive: true, force: true });
  }
}
const openPage = (page, id) => page.evaluate((at) => window.hoard.wiki.pane.open(at), id);

/** A press of the pointer where a control is, as a hand makes it. */
async function press(page, control) {
  await control.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await control.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.up();
}
const cards = (page) => page.locator('.hoard-pane-marks > .hoard-list > .hoard-mark');
const on = (card, name) => card.getByRole('button', { name, exact: true });
const answerBox = (card) => card.locator('textarea');

async function comment(page, words, body) {
  const before = await cards(page).count();
  await selectIn(page, words);
  await press(page, page.locator('.hoard-pane-add'));
  await page.keyboard.type(body);
  await press(page, page.locator('.hoard-pane-composer').getByRole('button', { name: 'Add comment' }));
  await expect(cards(page)).toHaveCount(before + 1);
}
async function halfTyped(page, card, words) {
  await press(page, answerBox(card));
  await page.keyboard.type(words);
}
/** Saves of the page's comments fail, or no longer do. */
const refuseMarks = (fixture, on) => fixture.app.evaluate((_electron, on) => {
  const fs = process.mainModule.require('node:fs');
  globalThis.realRename ??= fs.renameSync;
  const { realRename } = globalThis;
  fs.renameSync = !on ? realRename : (from, to) => {
    if (String(to).endsWith('Vell.html.json')) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    return realRename(from, to);
  };
}, on);

const keyboardIn = (page) => page.evaluate(() => document.querySelector('#split-body').contains(document.activeElement));
/** Esc from where the keyboard is goes to the book, not to the shelf. */
async function escReachesTheBook(page) {
  await page.keyboard.press('Escape');
  await expect(page.locator('#chapters .chapter-body')).toBeFocused();
  expect(await page.evaluate(() => document.querySelector('#editor-view').hidden)).toBe(false);
}

test('after a click on Done, Space does not open the editor again and Back keeps the keyboard', async () => {
  await beside(async ({ page }) => {
    const edit = page.getByRole('button', { name: 'Edit this note' });
    const editor = page.locator('.hoard-note-editor .cm-content');
    await press(page, edit);
    await expect(editor).toBeFocused();
    await press(page, page.getByRole('button', { name: 'Done' }));
    await expect(edit).toBeVisible();
    await page.waitForTimeout(300);
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    await expect(editor).toHaveCount(0);
    expect(await keyboardIn(page)).toBe(true);
    // from the keyboard the button has it, and is drawn over by a page with none
    await edit.focus();
    await page.keyboard.press('Enter');
    await expect(editor).toBeFocused();
    await page.getByRole('button', { name: 'Done' }).focus();
    await page.keyboard.press('Enter');
    await expect(editor).toHaveCount(0);
    await expect(edit).toBeFocused();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page.locator(PAGE)).toHaveText('Another page.');
    await expect.poll(() => keyboardIn(page)).toBe(true);
    await escReachesTheBook(page);
  }, { opens: [OTHER, NOTE] });
});

test('a button reached with Tab and then clicked is not pressed again by Space', async () => {
  await beside(async ({ page }) => {
    await comment(page, 'keeper', 'Which keeper?');
    await page.locator('.hoard-wiki-back').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(page.locator('.hoard-wiki-back')).toBeFocused();
    await press(page, page.locator('.hoard-wiki-back'));
    await expect(page.locator(PAGE)).toHaveText('Another page.');
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    await expect(page.locator(PAGE)).toHaveText('Another page.');
  }, { opens: [NOTE, OTHER, VELL] });
});

// ---- suggestions typed in a note -------------------------------------------------------------

const typedCards = (page) => page.locator('.hoard-typed-card');
const choice = (card, name) => card.getByRole('button', { name: new RegExp(`^${name}`) });

test('after a click on a suggestion\'s choice the next card has the keyboard, and after the last the way on', async () => {
  await beside(async ({ page }) => {
    await press(page, choice(typedCards(page).nth(1), 'Accept'));
    await expect(typedCards(page)).toHaveCount(2);
    await expect(typedCards(page).nth(1)).toBeFocused();
    await expect(typedCards(page).nth(1)).toHaveAccessibleName(/2 of 2/);
    // Space and Enter settle nothing from there
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await expect(typedCards(page)).toHaveCount(2);
    await page.keyboard.press('Tab');
    await expect(choice(typedCards(page).nth(1), 'Accept')).toBeFocused();

    await press(page, page.locator('.hoard-typed-undo'));
    await expect(typedCards(page)).toHaveCount(3);
    await expect(typedCards(page).nth(1)).toBeFocused();
    for (const left of [2, 1]) {
      await press(page, choice(typedCards(page).first(), 'Decline'));
      await expect(typedCards(page)).toHaveCount(left);
      await expect(typedCards(page).first()).toBeFocused();
    }
    await press(page, choice(typedCards(page).first(), 'Accept'));
    await expect(typedCards(page)).toHaveCount(0);
    await expect(page.locator('.hoard-typed-next')).toBeFocused();
    await escReachesTheBook(page);
  }, { opens: [NOTE] });
});

test('from the keyboard the same choice on the next card has it', async () => {
  await beside(async ({ page }) => {
    await choice(typedCards(page).first(), 'Decline').focus();
    await page.keyboard.press('Enter');
    await expect(typedCards(page)).toHaveCount(2);
    await expect(choice(typedCards(page).first(), 'Decline')).toBeFocused();
  }, { opens: [NOTE] });
});


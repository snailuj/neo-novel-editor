import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { GO, GO_CHOSEN, GO_FIELD, goClosed, openGo } from '../support/go-to.mjs';
import { EDITOR, PAGE } from '../support/notes-vault.mjs';
import { choose, FIELD, launch, openPalette, PALETTE, run } from '../support/palette.mjs';

// Rules for "Go to a note or book" (src/palette/go-to.ts) as another window over NEO's:
// - opened and closed again, whichever way, it changes nothing: no file, no word, no undo, and the
//   writer types on where they were, a link half typed and a word being composed too;
// - one press does one thing: its Enter, held or pressed twice, never reaches what is under it;
// - of the two dialogs one is open at a time, and each one's key brings it up in place of the other;
// - it does not come up over a dialog that waits for an answer, gives way to one that comes up, and
//   the browser never hears its key.

const FIRST = '#chapters .chapter-body p';
const files = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && /\.(json|html)$/.test(e.name) && !/[\\/]\.(?:git|neo-sync)/.test(e.parentPath)).map((e) => path.join(e.parentPath, e.name)).map((f) => [f, readFileSync(f, 'utf8')]));
/** Everything the writer could see change: what has the keyboard, the caret and what is chosen, the words, and what hangs at the caret. */
const seen = (page) => page.evaluate(() => {
  const el = document.querySelector(':focus');
  const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection();
  return {
    focus: [el?.id, el?.className, el?.value, el?.selectionStart, el?.selectionEnd, el?.selectionDirection],
    chosen: [anchorNode?.textContent, anchorOffset, focusNode?.textContent, focusOffset],
    words: [document.getElementById('chapters').textContent, document.getElementById('tp-title')?.textContent, window.hoard.paneMarks.state()?.note?.text, document.querySelector('#notes-page')?.innerText],
    hangs: [...document.querySelectorAll('.hne-hanging')].map((row) => row.innerText),
  };
});
const inCell = async (page) => { await page.locator(`${EDITOR} td`, { hasText: 'stroke' }).click(); await page.keyboard.press('End'); };
const press = async (page, ...keys) => { for (const key of keys) await page.keyboard.press(key); };

const PLACES = {
  book: {
    'words chosen in a chapter, from the end back': (page) => choose(page, FIRST, 11, 4),
    'the book\'s title': (page) => choose(page, '#tp-title', 9, 14),
  },
  notes: {
    'a note\'s text': (page) => choose(page, `${EDITOR} .cm-line`, 24),
    'a cell of a table': inCell,
    'a link half typed': async (page) => { await choose(page, `${EDITOR} .cm-line`, 24); await press(page, ' ', '[', 'S', 't', 'r', 'o', 'ArrowDown'); await expect(page.locator('.hne-hanging')).toHaveCount(1); },
    'a link half typed in a cell': async (page) => { await inCell(page); await press(page, ' ', '[', 'S', 't', 'r'); await expect(page.locator('.hne-hanging')).toHaveCount(1); },
    'a comment being written': async (page) => { await choose(page, `${EDITOR} .cm-line`, 4, 8); await page.locator(`${PAGE} .hoard-pane-add`).click(); await page.keyboard.type('Louder?'); },
    'the raw HTML': async (page) => { await run(page, 'Show raw HTML'); await page.locator(`${EDITOR} .cm-line`, { hasText: 'dawn' }).click(); await press(page, 'End'); },
  },
};
const CLOSED_BY = {
  Esc: (page) => page.keyboard.press('Escape'), 'its own key': (page) => page.keyboard.press('Control+o'), 'a press beside it': (page) => page.mouse.click(8, 890),
};

for (const [side, places] of Object.entries(PLACES)) {
  test(`${side}: opened and closed, whichever way, it changes nothing and the writer types on where they were`, async () => {
    const { page, library, fixture } = await launch(side);
    try {
      for (const [where, go] of Object.entries(places)) {
        await go(page);
        await page.waitForTimeout(1200); // what was typed to get there is in its file
        const [before, disk] = [await seen(page), files(library)];
        for (const [how, close] of Object.entries(CLOSED_BY)) {
          await openGo(page, 'str');
          await page.keyboard.press('ArrowDown');
          await close(page);
          await goClosed(page);
          expect(await seen(page), `${where}, closed by ${how}`).toEqual(before);
        }
        // a link half typed is in the file as it would be were it left now
        if (!/half/.test(where)) expect(files(library), where).toEqual(disk);
        await page.keyboard.type('Z');
        const after = await seen(page);
        expect(JSON.stringify(after), where).toContain('Z');
        expect(after.focus.slice(0, 2), where).toEqual(before.focus.slice(0, 2));
        await press(page, 'Backspace');
        if (/half/.test(where)) await press(page, 'Escape'); // in a book it goes to the shelf
      }
    } finally {
      await fixture.close();
    }
  });
}

test('a word being composed is left alone: the key brings nothing up till the word is there, and the browser does not hear it', async () => {
  const { page, fixture } = await launch('notes');
  try {
    await heard(page);
    await choose(page, `${EDITOR} .cm-line`, 24);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'so', selectionStart: 2, selectionEnd: 2 });
    await page.keyboard.press('Control+o');
    await expect(page.locator(GO)).toHaveCount(0);
    expect(await page.evaluate(() => window.kept)).toEqual(['o']);
    await cdp.send('Input.insertText', { text: 'so' });
    await expect(page.locator(`${EDITOR} .cm-line`).first()).toContainText('dawn.so');
    await openGo(page);
    await page.keyboard.press('Escape');
    await page.keyboard.type('Z');
    await expect(page.locator(`${EDITOR} .cm-line`).first()).toContainText('dawn.soZ');
  } finally {
    await fixture.close();
  }
});

/** Keeps the keys the page keeps from the browser. */
const heard = (page) => page.evaluate(() => {
  window.kept = [];
  const real = Event.prototype.preventDefault;
  Event.prototype.preventDefault = function () { if (this.type === 'keydown') window.kept.push(this.key); real.call(this); };
});

test('Enter held on a note, or pressed twice, opens it and leaves the words chosen in the book; so does a double click', async () => {
  const { page, fixture } = await launch('book');
  try {
    const text = () => page.locator('#chapters').evaluate((el) => [el.textContent, el.querySelectorAll('p').length]);
    const before = await text();
    const title = page.locator('#split-column .hoard-wiki-title');
    await choose(page, FIRST, 4, 11);
    await openGo(page, 'strokes');
    for (let i = 0; i < 6; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.keyboard.press('Enter');
    await goClosed(page);
    await expect(title).toHaveText('Strokes');
    expect(await text()).toEqual(before);
    await openGo(page, 'bells');
    const box = await page.locator(GO_CHOSEN).boundingBox();
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await goClosed(page);
    await expect(title).toHaveText('Bells');
    expect(await text()).toEqual(before);
    // the twin: the words are still the ones chosen, for the next letter
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => String(getSelection()))).toBe('harbour');
    await page.keyboard.type('Z');
    await expect(page.locator(FIRST).first()).toContainText('The Z floods');
  } finally {
    await fixture.close();
  }
});

test('one of the two is open at a time, each one\'s key brings it up in place of the other, and Esc goes back past both', async () => {
  const { page, fixture } = await launch('book');
  try {
    await choose(page, FIRST, 11, 4);
    const before = await seen(page);
    await openPalette(page);
    await openGo(page);
    await expect(page.locator(PALETTE)).toHaveCount(0);
    await page.keyboard.press('Control+p');
    await expect(page.locator(FIELD)).toBeFocused();
    await goClosed(page);
    // by its row there
    await page.keyboard.type('go to a note');
    await page.keyboard.press('Enter');
    await expect(page.locator(GO_FIELD)).toBeFocused();
    await expect(page.locator(PALETTE)).toHaveCount(0);
    // the Enter that chose it is not one for the note that is first
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    await expect(page.locator(GO)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await goClosed(page);
    expect(await seen(page)).toEqual(before);
  } finally {
    await fixture.close();
  }
});

test('it does not come up over a dialog that waits, gives way to one that comes up, and the browser never hears its key', async () => {
  const { page, fixture } = await launch('book');
  try {
    await heard(page);
    const dialog = page.locator('.modal-backdrop:not([hidden])');
    const show = () => page.evaluate(() => { optionModal('Which?', null, [{ label: 'This', value: 'this' }]).then((v) => { window.answer = v; }); });
    await show();
    await expect(dialog).toHaveCount(1);
    // however short a time it is up
    await page.evaluate(() => {
      window.came = 0;
      new MutationObserver((all) => { for (const { addedNodes } of all) for (const el of addedNodes) if (el.id === 'go-to') window.came++; }).observe(document.body, { childList: true });
    });
    await page.keyboard.press('Control+o');
    expect(await page.evaluate(() => [window.came, window.kept])).toEqual([0, ['o']]);
    await page.locator('.modal-backdrop button', { hasText: 'This' }).click();
    await expect.poll(() => page.evaluate(() => window.answer)).toBe('this');
    await openGo(page, 'strokes');
    expect(await page.evaluate(() => window.came)).toBe(1);
    await show();
    await goClosed(page);
    await expect(dialog).toHaveCount(1);
    await page.keyboard.press('Enter'); // meant for the note
    await page.waitForTimeout(400);
    await expect(dialog).toHaveCount(1);
    await expect(page.locator('#split-column .hoard-wiki-title')).not.toHaveText('Strokes');
  } finally {
    await fixture.close();
  }
});

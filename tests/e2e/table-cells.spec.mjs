import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LINES, pageBeside, pageFile, paneSettled } from '../support/pane-page.mjs';

// Typing in the cells of a table in an HTML note (src/note-editor/cells.ts), with a real
// pointer, real keys and a real input method. Rules: only the words of the cell typed into
// change in the file; the caret goes where the pointer or the key says; one undo history
// runs through the cells and the text; a word being composed is never disturbed; a table
// the librarian fills in keeps its page names and its markers.

const NOTE = 'lore/Bell signals.html';
const BELL = `<!doctype html>
<meta charset="utf-8">
<title>Bell signals</title>
<body>
<p>Above.</p>
<table>
<thead>
<tr><th>Day</th><th>High</th><th>Low</th></tr>
</thead>
<tbody>
<tr><td>Monday</td><td>05:10</td>  <td class=x >11:20</td></tr>
<tr><td>Tuesday</td><td>05:58, and the <b>bell</b> rings from the north wall when the chain is up for the night, three strokes and then one</td><td></td></tr>
<tr><td>Wednesday</td><td>06:47<td>12:58
</table>
<p>Below.</p>
</body>
`;
const FILLED = `<!doctype html>
<meta charset="utf-8">
<title>Tide pieces</title>
<body>
<p>Above.</p>
<!-- hoard-table
where:
  project: tide
columns: [page, stage]
-->
<table>
<thead>
<tr><th>Page</th><th>Stage</th></tr>
</thead>
<tbody>
<tr><td><a href="../lore/Bell%20signals.html">Bell signals</a></td><td>baby</td></tr>
</tbody>
</table>
<!-- /hoard-table 0123abcd -->
<p>Below.</p>
</body>
`;
const HUB = 'projects/Tide pieces.html';
const LISTS = `<!doctype html>
<meta charset="utf-8">
<title>Bell lists</title>
<body>
<p>Above.</p>
<table>
<tr><td>Monday</td><td><ul><li>one stroke</li></ul></td><td><ol><li>two strokes</li></ol></td></tr>
</table>
<p>Below.</p>
</body>
`;
const LIST = 'lore/Bell lists.html';
const EDITOR = '.hoard-note-editor';

async function withNote(id, run) {
  const beside = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra: { [NOTE]: BELL, [HUB]: FILLED, [LIST]: LISTS } });
  const { fixture, page, library } = beside;
  try {
    await page.evaluate((note) => window.hoard.wiki.pane.open(note), id);
    await expect(page.locator(LINES).first()).toHaveText('Above.');
    await page.getByRole('button', { name: 'Edit this note' }).click();
    await expect(page.locator(`${EDITOR} .cm-content`).first()).toBeFocused();
    await run({ page, file: () => pageFile(library, id), elsewhere: (text) => writeFile(path.join(library, ...id.split('/')), text) });
  } finally {
    await fixture.close();
  }
}

const cell = (page, row, col) => page.locator(`${EDITOR} .hne-table tr`).nth(row).locator('th, td').nth(col);
/** The cell with the keyboard, as [row, column], and the letters before the caret there. */
const where = (page) => page.evaluate(() => {
  const td = document.activeElement.closest('td, th');
  if (!td) return document.activeElement.className.includes('cm-content') ? 'the text' : 'elsewhere';
  const at = getSelection();
  const before = document.createRange();
  before.setStart(td, 0);
  if (td.contains(at.focusNode)) before.setEnd(at.focusNode, at.focusOffset);
  return [td.parentElement.rowIndex, td.cellIndex, before.toString()];
});
/** Clicks just before the first letter of some words, wherever the line wraps. */
async function clickBefore(page, words) {
  await paneSettled(page);
  await page.locator(`${EDITOR} td`, { hasText: words }).scrollIntoViewIfNeeded();
  const at = await page.evaluate((words) => {
    const walker = document.createTreeWalker(document.querySelector('.hoard-note-editor'), NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const i = node.textContent.indexOf(words);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const box = range.getBoundingClientRect();
      return { x: box.left + 1, y: box.top + box.height / 2 };
    }
    return null;
  }, words);
  await page.mouse.click(at.x, at.y);
}

test('a click and the keys put the caret where they say, and only the words typed change', async () => {
  await withNote(NOTE, async ({ page, file }) => {
    await expect(page.locator(`${EDITOR} .hne-table`)).toHaveCount(1);
    await clickBefore(page, 'chain is up');
    const before = '05:58, and the bell rings from the north wall when the ';
    expect(await where(page)).toEqual([2, 1, before]);
    // up and down stay in the cell until its first and last lines on screen
    const lines = await page.evaluate(() => {
      const box = document.activeElement.getBoundingClientRect();
      return Math.round(box.height / parseFloat(getComputedStyle(document.activeElement).lineHeight));
    });
    expect(lines).toBeGreaterThan(1);
    const seen = [];
    for (let i = 0; i < lines && (await where(page))[0] === 2; i++) {
      seen.push((await where(page))[2].length);
      await page.keyboard.press('ArrowUp');
    }
    expect(seen.length).toBeGreaterThan(1);
    expect((await where(page)).slice(0, 2)).toEqual([1, 1]);
    await page.keyboard.press('ArrowDown');
    expect((await where(page)).slice(0, 2)).toEqual([2, 1]);

    await cell(page, 1, 2).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' & <late>');
    await page.keyboard.press('Tab');
    expect((await where(page)).slice(0, 2)).toEqual([2, 0]);
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    expect((await where(page)).slice(0, 2)).toEqual([2, 2]);
    await page.keyboard.type('noon');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('or so');
    const after = BELL.replace('11:20', '11:20 &amp; &lt;late>').replace('<td></td>', '<td>noon<br>or so</td>');
    await expect.poll(file).toBe(after);

    // out by Esc, back in by the arrows, and one history through all of it
    await page.keyboard.press('Escape');
    expect(await where(page)).toBe('the text');
    await page.keyboard.press('Home');
    await page.keyboard.type('Far ');
    await expect.poll(file).toBe(after.replace('Below.', 'Far Below.'));
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowUp');
    expect((await where(page))[0]).toBe(3);
    for (let i = 0; i < 6; i++) await page.keyboard.press('Control+z');
    await expect.poll(file).toBe(BELL);
    expect((await where(page)).slice(0, 2)).toEqual([1, 2]);
    await page.keyboard.press('Control+y');
    expect((await where(page))).toEqual([1, 2, '11:20 & <late>']);
    await page.keyboard.press('Control+z');

    // Esc once for the cell and once for the note
    await expect.poll(file).toBe(BELL);
    await page.keyboard.press('Escape');
    expect(await where(page)).toBe('the text');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Edit this note' })).toBeFocused();
    expect(file()).toBe(BELL);
  });
});

test('a press moves the focus to its cell once, and a locked cell keeps it when the mouse goes up', async () => {
  await withNote(HUB, async ({ page }) => {
    await page.evaluate(() => {
      window.moves = [];
      document.addEventListener('focusin', (e) => { window.moves.push(e.target.closest('td, th')?.textContent ?? 'the text'); }, true);
    });
    const moves = () => page.evaluate(() => window.moves.splice(0));
    // from the text to a cell, from cell to cell, and again where the caret is already
    for (const [row, col, locked] of [[1, 1, false], [1, 0, true], [0, 1, true], [1, 1, false]]) {
      const words = await cell(page, row, col).innerText();
      await cell(page, row, col).click({ position: { x: 3, y: 3 } });
      expect((await where(page)).slice(0, 2)).toEqual([row, col]);
      // NEO drops the focus of a locked one as the mouse goes up, and it is given back
      expect(await moves()).toEqual(locked ? [words, words] : [words]);
      await cell(page, row, col).click({ position: { x: 3, y: 3 } });
      expect((await where(page)).slice(0, 2)).toEqual([row, col]);
      // a second press never sends the focus through the text either
      expect(await moves()).toEqual(locked ? [words] : []);
    }
    // and the locked ones still pass the keys on
    await cell(page, 1, 0).click({ position: { x: 3, y: 3 } });
    await page.keyboard.press('Tab');
    expect((await where(page)).slice(0, 2)).toEqual([1, 1]);
  });
});

test('a word being composed in a cell is left alone, also while the file changes round it', async () => {
  await withNote(NOTE, async ({ page, file, elsewhere }) => {
    await cell(page, 1, 1).click();
    await page.keyboard.press('End');
    const line = await page.evaluateHandle(() => document.activeElement.querySelector('.cm-line'));
    const ime = await page.context().newCDPSession(page);
    const compose = (text) => ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    for (const text of ['し', 'しお', '潮']) await compose(text);
    expect(await where(page)).toEqual([1, 1, '05:10潮']);
    // another hand puts a row in above
    const theirs = BELL.replace('<tr><td>Monday', '<tr><td>Sunday</td><td>04:20</td><td>10:31</td></tr>\n<tr><td>Monday');
    await elsewhere(theirs);
    await expect(cell(page, 1, 0)).toHaveText('Sunday');
    expect(await where(page)).toEqual([2, 1, '05:10潮']);
    expect(await line.evaluate((el) => el.isConnected && el.contains(getSelection().focusNode))).toBe(true);
    await compose('潮が');
    await ime.send('Input.insertText', { text: '潮が' });
    await page.keyboard.type('.');
    await expect.poll(file).toBe(theirs.replace('05:10', '05:10潮が.'));
    expect(await where(page)).toEqual([2, 1, '05:10潮が.']);
    // the word is undone as one, and what the other hand did stays
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect.poll(file).toBe(theirs);
    expect(await where(page)).toEqual([2, 1, '05:10']);
    // a composition given up leaves nothing
    await page.keyboard.press('Tab');
    await compose('x');
    expect(await where(page)).toEqual([2, 2, '11:20x']);
    await compose('');
    expect(await where(page)).toEqual([2, 2, '11:20']);
    await page.keyboard.press('Tab');
    await page.keyboard.type('!');
    await expect.poll(file).toBe(theirs.replace('Tuesday', 'Tuesday!'));
  });
});

for (const [side, key, holds] of [
  ['before', 'End', (word) => [`05:10${word}`, `at 05:10${word}`]],
  ['behind', 'Home', (word) => [`${word}05:10`, `${word}05:10 or so`]],
]) {
  test(`a word being composed goes in once, also while the file changes words ${side} it in the same cell`, async () => {
    await withNote(NOTE, async ({ page, file, elsewhere }) => {
      await cell(page, 1, 1).click();
      await page.keyboard.press(key);
      const ime = await page.context().newCDPSession(page);
      const compose = (text) => ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      const ours = (word) => BELL.replace('05:10', holds(word)[0]);
      const both = (word) => BELL.replace('05:10', holds(word)[1]);
      for (const text of ['a', 'ab', 'abc']) await compose(text);
      await expect.poll(file).toBe(ours('abc'));
      // what another hand wrote comes in with the next save
      await elsewhere(both('abc'));
      await compose('abcd');
      await expect(cell(page, 1, 1)).toHaveText(holds('abcd')[1]);
      expect((await where(page))[2]).toMatch(/abcd$/);
      await compose('abcde');
      await ime.send('Input.insertText', { text: 'abcde' });
      await page.keyboard.type('.');
      await expect.poll(file).toBe(both('abcde.'));
    });
  });
}

// The row keeps a word of its first cell, or the save would take it for another row and ask
// (src/hoard/wiki/note-merge.ts). The editor goes by all of the row's words, and loses the cell.
const RENAMED = 'Monday early';

for (const [what, row, change] of [
  ['its row has another name', 1, (doc) => doc.replace('Monday', RENAMED)],
  // with a row more than there was, above it
  ['its table is drawn again', 2, (doc) => doc.replace('Monday', RENAMED).replace('</thead>', '<tr><td>Sunday</td><td>04:20</td><td></td></tr>\n</thead>').replace('<table>', '<table class="tide">')],
]) {
  test(`a word being composed ends where it was when ${what} and the text changed too, and the rest of it goes nowhere`, async () => {
    await withNote(NOTE, async ({ page, file, elsewhere }) => {
      await cell(page, 1, 1).click();
      await page.keyboard.press('End');
      const ime = await page.context().newCDPSession(page);
      const compose = (text) => ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      for (const text of ['a', 'ab', 'abc']) await compose(text);
      const theirs = change(BELL).replace('Above.', 'Over it.');
      await elsewhere(theirs);
      await expect(cell(page, row, 0)).toHaveText(RENAMED);
      await compose('abcd');
      await ime.send('Input.insertText', { text: 'abcd' });
      expect(await where(page)).toBe('elsewhere');
      await expect.poll(file).toBe(theirs.replace('05:10', '05:10abc'));
      // letters that come as keys of their own are still of that word, up to the space
      await page.keyboard.type('de ');
      expect(await where(page)).toBe('the text');
      await page.keyboard.type('Now ');
      expect(await where(page)).toBe('the text');
      await expect.poll(file).toBe(theirs.replace('05:10', '05:10abc').replace('Below.', 'Now Below.'));
    });
  });
}

// Rule: after a word was cut short, a key goes nowhere only while it can still be of that word, or
// is meant to mend it. After a second without one the note has the keyboard again, and no key,
// and no going to another window and back, leaves it with neither.
const CUT_SHORT = BELL.replace('Monday', RENAMED).replace('Above.', 'Over it.');

/** The window goes to the back for a while and returns: Playwright keeps every page in front, so what Chrome does to the page is done here. */
async function toAnotherWindow({ page }, ms) {
  const say = (type) => page.evaluate((type) => {
    document.activeElement.dispatchEvent(new FocusEvent(type));
    window.dispatchEvent(new FocusEvent(type));
  }, type);
  await say('blur');
  await page.waitForTimeout(ms);
  await say('focus');
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
}

/** Holds a key down until it repeats. */
async function hold({ page }, name) {
  await page.keyboard.down(name);
  await page.keyboard.down(name);
  await page.keyboard.up(name);
  expect(await where(page)).toBe('the text');
}

const comesBack = ({ page }) => expect.poll(() => where(page)).toBe('the text');

for (const [what, then, words = 'Now '] of [
  ['Backspace, held', (on) => hold(on, 'Backspace')],
  ['Delete, held', (on) => hold(on, 'Delete')],
  ['Enter, held', (on) => hold(on, 'Enter')],
  ['a pause after more letters', async (on) => {
    for (let i = 0; i < 4; i++) {
      await on.page.keyboard.type('d');
      await on.page.waitForTimeout(400);
    }
    expect(await where(on.page)).toBe('elsewhere');
    await comesBack(on);
  }],
  ['a pause of three seconds and a dead key', async ({ page, ime }) => {
    await page.waitForTimeout(3000);
    // as the system sends it: the accent makes no letter until the next key
    for (const [key, code, text] of [['Dead', 'BracketLeft'], ['\u00ea', 'KeyE', '\u00ea']]) {
      await ime.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, ...(text && { text }) });
      await ime.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code });
    }
  }, '\u00eatre encore '],
  ['a moment in another window', async (on) => { await toAnotherWindow(on, 100); await comesBack(on); }],
  ['a longer time in another window', async (on) => { await toAnotherWindow(on, 1500); await comesBack(on); }],
]) {
  test(`after a word cut short the note has the keyboard again and types on whole: ${what}`, async () => {
    await withNote(NOTE, async ({ page, file, elsewhere }) => {
      await cell(page, 1, 1).click();
      await page.keyboard.press('End');
      const ime = await page.context().newCDPSession(page);
      for (const text of ['a', 'ab', 'abc']) await ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await elsewhere(CUT_SHORT);
      await expect(cell(page, 1, 0)).toHaveText(RENAMED);
      expect(await where(page)).toBe('elsewhere');
      await then({ page, ime });
      await page.keyboard.type(words.replace('\u00ea', ''));
      await expect.poll(file).toBe(CUT_SHORT.replace('05:10', '05:10abc').replace('Below.', `${words}Below.`));
    });
  });
}

test('Backspace beside a table goes into it from an empty line, and so do the arrows, and the file keeps the table', async () => {
  await withNote(NOTE, async ({ page, file }) => {
    const lines = page.locator(`${EDITOR} .cm-line`, { hasText: 'Below.' });
    for (const key of ['ArrowUp', 'ArrowLeft', 'Backspace']) {
      await lines.click();
      await page.keyboard.press('Home');
      await page.keyboard.press('Enter');
      await page.keyboard.press('ArrowLeft');
      expect(await where(page)).toBe('the text');
      await page.keyboard.press(key);
      expect((await where(page))[0], key).toBe(3);
      if (key !== 'Backspace') await page.keyboard.press('Control+z');
    }
    await page.keyboard.type('!');
    await expect.poll(file).toBe(BELL.replace('12:58', '12:58!'));
  });
});

test('in a table the librarian fills in, a value is typed over and a page name is not', async () => {
  await withNote(HUB, async ({ page, file }) => {
    const says = page.locator('.hne-table-say');
    await cell(page, 1, 1).dblclick();
    await page.keyboard.type('child');
    await expect.poll(file).toBe(FILLED.replace('baby', 'child'));
    await page.keyboard.press('Shift+Tab');
    expect((await where(page)).slice(0, 2)).toEqual([1, 0]);
    await expect(says).toHaveText('This name comes from another note. Rename that note to change it.');
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Tab');
    await expect(says).toHaveText('');
    await expect(cell(page, 1, 0)).toHaveText('Bell signals');
    expect(file()).toBe(FILLED.replace('baby', 'child'));

    // the whole table as HTML, from the dots under it, and back
    await page.getByRole('button', { name: 'More for this table' }).click();
    await page.getByRole('button', { name: 'Edit HTML' }).click();
    await expect(page.locator(`${EDITOR} .hne-source-block`).first()).toHaveText('<table>');
    await page.keyboard.press('Control+End');
    await expect(page.locator(`${EDITOR} .hne-table`)).toHaveCount(1);
    expect(file()).toBe(FILLED.replace('baby', 'child'));
  });
});

test('a list in a cell keeps its bullets and numbers inside that cell, and says how to change it', async () => {
  await withNote(LIST, async ({ page }) => {
    await cell(page, 0, 1).click();
    await expect(page.locator('.hne-table-say')).toHaveText('This cell holds a list or paragraphs. Change it with Edit HTML.');
    // a marker is drawn before its item, in about one letter's height of room
    const rooms = await page.locator(`${EDITOR} .hne-table li`).evaluateAll((items) => items.map((li) =>
      (li.getBoundingClientRect().left - li.closest('td').getBoundingClientRect().left) / parseFloat(getComputedStyle(li).fontSize)));
    expect(rooms).toHaveLength(2);
    for (const room of rooms) expect(room).toBeGreaterThan(1.4);
  });
});

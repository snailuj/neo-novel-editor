import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NOTE_LINES as LINES, pageBeside, pageFile, columnSettled as paneSettled } from '../support/pane-page.mjs';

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
/** A table of three rows and one of a single row, with words under each for a stray press to land on. */
const PLAIN = `<!doctype html>
<meta charset="utf-8">
<title>Bell hours</title>
<body>
<p>Above.</p>
<table>
<tr><th>Day</th><th>High</th></tr>
<tr><td>Monday</td><td>early</td></tr>
<tr><td>Tuesday</td><td>noon</td></tr>
<tr><td>Wednesday</td><td>late</td></tr>
</table>
<p>Words under the table, and more of them so that they reach across the page at every width there is.</p>
<table>
<tr><td>Saturday</td><td>never</td></tr>
</table>
<p>Words under the other table, and more of them so that they reach across the page at every width.</p>
<p>The last words.</p>
</body>
`;
const HOURS = 'lore/Bell hours.html';
/** Tables whose buttons are off for the shape they are in: a cell over two rows, and headings whose group has no end. */
const SHAPES = `<!doctype html>
<meta charset="utf-8">
<title>Bell shapes</title>
<body>
<p>Above.</p>
<table>
<tr><td rowspan="2">Monday</td><td>early</td></tr>
<tr><td>noon</td></tr>
</table>
<p>Between.</p>
<table>
<thead>
<tr><th>Day</th><th>High</th></tr>
</table>
<p>Below.</p>
</body>
`;
const SHAPE = 'lore/Bell shapes.html';
const EDITOR = '.hoard-note-editor';

/** Every way for a cell to hold nothing to see, a row of each, under blank headings. */
const BLANKS = ['', '\n  ', '&nbsp;', '<br>', '<b></b>', '<p></p>'];
const HOLLOWS = 'lore/Bell blanks.html';
const blankRows = BLANKS.map((blank) => `<tr><td>${blank}</td><td>${blank}</td></tr>\n`).join('');

async function withNote(id, run) {
  const beside = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra: { [NOTE]: BELL, [HUB]: FILLED, [LIST]: LISTS, [HOURS]: PLAIN, [SHAPE]: SHAPES, [HOLLOWS]: PLAIN.replace(/<tr><td>Tuesday.*\n/, blankRows).replace(/Day|High/g, '') } });
  const { fixture, page, library } = beside;
  try {
    await page.evaluate((note) => window.hoard.wiki.pane.open(note), id);
    await expect(page.locator(LINES).first()).toHaveText('Above.');
    await page.locator(`${EDITOR} .cm-content`).first().focus();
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

    // Esc once for the cell, and once for the note, which stays open
    await expect.poll(file).toBe(BELL);
    await page.keyboard.press('Escape');
    expect(await where(page)).toBe('the text');
    await page.keyboard.press('Escape');
    expect(await where(page)).toBe('elsewhere');
    await expect(cell(page, 0, 0)).toHaveText('Day');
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
    // (the second and third are locked). NEO takes the focus off what was pressed in its left and
    // right panes as the mouse goes up, and in the page column off buttons only, so no cell loses it
    for (const [row, col] of [[1, 1], [1, 0], [0, 1], [1, 1]]) {
      const words = await cell(page, row, col).innerText();
      await cell(page, row, col).click({ position: { x: 3, y: 3 } });
      expect((await where(page)).slice(0, 2)).toEqual([row, col]);
      expect(await moves()).toEqual([words]);
      await cell(page, row, col).click({ position: { x: 3, y: 3 } });
      expect((await where(page)).slice(0, 2)).toEqual([row, col]);
      // a second press never sends the focus through the text either
      expect(await moves()).toEqual([]);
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
    // which waits, though the word is saved as it stands
    await expect.poll(file).toContain('Sunday');
    await expect.poll(file).toContain('05:10潮');
    await page.waitForTimeout(500);
    await expect(cell(page, 1, 0)).toHaveText('Monday');
    expect(await where(page)).toEqual([1, 1, '05:10潮']);
    expect(await line.evaluate((el) => el.isConnected && el.contains(getSelection().focusNode))).toBe(true);
    await compose('潮が');
    await ime.send('Input.insertText', { text: '潮が' });
    await expect(cell(page, 1, 0)).toHaveText('Sunday');
    expect(await where(page)).toEqual([2, 1, '05:10潮が']);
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
      // what another hand wrote comes in with the next save, once the word is done
      await elsewhere(both('abc'));
      await compose('abcd');
      await expect.poll(file).toBe(both('abcd'));
      await page.waitForTimeout(500);
      await expect(cell(page, 1, 1)).toHaveText(holds('abcd')[0]);
      await compose('abcde');
      await ime.send('Input.insertText', { text: 'abcde' });
      await expect(cell(page, 1, 1)).toHaveText(holds('abcde')[1]);
      expect((await where(page))[2]).toMatch(/abcde$/);
      await page.keyboard.type('.');
      await expect.poll(file).toBe(both('abcde.'));
    });
  });
}

// NEO holds a change back until the word is done (src/hoard/wiki/note-edit.ts). The editor has a
// rule of its own for one that comes all the same, which is put in it here by hand.
/** Another hand's text, written to the file and put in the editor at once, with the letters composed so far. */
async function atOnce({ page, elsewhere }, theirs) {
  const withLetters = theirs.replace('05:10', '05:10abc');
  await elsewhere(withLetters);
  await page.evaluate((text) => { window.hoard.paneMarks.editor().update(text); }, withLetters);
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
      await atOnce({ page, elsewhere }, theirs);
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
      await atOnce({ page, elsewhere }, CUT_SHORT);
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
    await expect(says).toHaveText('This name comes from another note. Rename that note to change it. The librarian sets the rows and columns of this table.');
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Tab');
    await expect(says).toHaveText('The librarian sets the rows and columns of this table.');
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
    await expect(page.locator('.hne-table-say')).toHaveText('This cell holds a list or paragraphs. Edit HTML is behind the dots.');
    // a marker is drawn before its item, in about one letter's height of room
    const rooms = await page.locator(`${EDITOR} .hne-table li`).evaluateAll((items) => items.map((li) =>
      (li.getBoundingClientRect().left - li.closest('td').getBoundingClientRect().left) / parseFloat(getComputedStyle(li).fontSize)));
    expect(rooms).toHaveLength(2);
    for (const room of rooms) expect(room).toBeGreaterThan(1.4);
  });
});

// Rules for the strip under the caret's table: a press adds or takes out one row or column and
// no other byte of the file changes; the caret is in a cell with the keyboard after it; one
// Ctrl+Z takes it back; and nothing on the page moves for the strip's sake.
const act = (page, name) => page.locator(`${EDITOR} .hne-table-strip`).getByRole('button', { name, exact: true });
const WED = '<tr><td>Wednesday</td><td>06:47<td>12:58\n';
const EMPTY_ROW = '<tr><td></td><td></td><td></td></tr>\n';

test('rows and columns go in and come out where the caret is, and one undo each brings the file back', async () => {
  await withNote(NOTE, async ({ page, file }) => {
    const spots = () => page.locator(`${EDITOR} :is(.hne-table td, .hne-table th, .hne-gap ~ .cm-line), .hoard-pane-marks`).evaluateAll((all) => {
      const { x, y } = all[0].getBoundingClientRect();
      return all.map((el) => el.getBoundingClientRect()).map((r) => [r.x - x, r.y - y, r.width, r.height].map(Math.round));
    });
    await expect(act(page, 'Add a row below')).toHaveCount(0);
    await paneSettled(page);
    const shut = await spots();
    await cell(page, 1, 1).click();
    await expect(act(page, 'Add a row below')).toBeVisible();
    // the room for its buttons opens once, as the keyboard comes in, under the table and not in it
    const before = await spots();
    const cells = await page.locator(`${EDITOR} .hne-table :is(td, th)`).count();
    expect(before.slice(0, cells)).toEqual(shut.slice(0, cells));
    expect(before[cells][1]).toBeGreaterThan(shut[cells][1]);
    // one line of buttons in the pane as wide as it is, in the room kept for them
    const tops = await page.locator(`${EDITOR} .hne-table-strip button:visible`).evaluateAll((all) => all.map((b) => Math.round(b.getBoundingClientRect().top)));
    expect(tops).toEqual(Array.from({ length: 5 }, () => tops[0]));
    expect(await spots()).toEqual(before);
    // and the rest of it lies over what comes after the table
    await act(page, 'More for this table').click();
    await expect(act(page, 'Edit HTML')).toBeInViewport({ ratio: 0.95 });
    expect(await spots()).toEqual(before);
    await act(page, 'More for this table').click();
    await expect(act(page, 'Edit HTML')).toHaveCount(0);

    await act(page, 'Add a row below').click();
    expect(await where(page)).toEqual([2, 0, '']);
    await page.keyboard.type('Sunday');
    await page.keyboard.press('Tab');
    await page.keyboard.type('04:20');
    const sunday = BELL.replace('<tr><td>Tuesday', '<tr><td>Sunday</td><td>04:20</td><td></td></tr>\n<tr><td>Tuesday');
    await expect.poll(file).toBe(sunday);
    await act(page, 'Remove row').click();
    await expect(page.locator('.hne-table-say')).toHaveText('Row removed.');
    await expect.poll(file).toBe(BELL);
    expect((await where(page)).slice(0, 2)).toEqual([2, 1]);
    await page.keyboard.press('Control+z');
    await expect.poll(file).toBe(sunday);
    expect(await where(page)).toEqual([2, 1, '04:20']);
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
    await expect.poll(file).toBe(BELL);
    expect((await where(page)).slice(0, 2)).toEqual([1, 1]);

    await act(page, 'Add a column after').click();
    expect(await where(page)).toEqual([1, 2, '']);
    const wider = BELL.replace('<th>High</th>', '<th>High</th><th></th>').replace('05:10</td>', '05:10</td><td></td>')
      .replace('and then one</td>', 'and then one</td><td></td>').replace('06:47<td>', '06:47<td></td><td>');
    await expect.poll(file).toBe(wider);
    await act(page, 'Remove column').click();
    await expect(page.locator('.hne-table-say')).toHaveText('Column removed.');
    await expect.poll(file).toBe(BELL);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect.poll(file).toBe(BELL);
    expect((await where(page)).slice(0, 2)).toEqual([1, 1]);
  });
});

test('Tab and Enter past the last row add one, a held key one only, and a blank row goes when it is left', async () => {
  await withNote(NOTE, async ({ page, file }) => {
    const more = BELL.replace(WED, `${WED}${EMPTY_ROW}`);
    for (const [key, col] of [['Tab', 0], ['Enter', 2]]) {
      await cell(page, 3, 2).click();
      for (let i = 0; i < 6; i++) await page.keyboard.down(key);
      await page.keyboard.up(key);
      await expect.poll(file).toBe(more);
      expect(await where(page)).toEqual([4, col, '']);
      for (let i = 0; i < 6; i++) await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      expect(await where(page)).toBe('the text');
      await expect.poll(file).toBe(BELL);
      // one undo for the row that went, and one for the row that came
      await page.keyboard.press('Control+z');
      await expect.poll(file).toBe(more);
      expect(await where(page)).toEqual([4, col, '']);
      await page.keyboard.press('Control+z');
      await expect.poll(file).toBe(BELL);
    }
    await page.keyboard.press('Tab');
    await page.keyboard.type('Sunday');
    await expect.poll(file).toBe(more.replace(EMPTY_ROW, EMPTY_ROW.replace('<td>', '<td>Sunday')));
  });
});

// A key leaves the keyboard on the button, so that the same key again is for the button too.
test('the buttons are reached and used from the keyboard, a key again presses its button again, and Esc goes to the cell', async () => {
  await withNote(NOTE, async ({ page, file }) => {
    const says = page.locator('.hne-table-say');
    for (const [key, times] of [['Enter', 6], ['Space', 1]]) {
      // from the last row, where a key in the new cell would add a row, or leave the table
      await cell(page, 3, 0).click();
      await page.keyboard.press('Alt+F10');
      await expect(act(page, 'Add a row below')).toBeFocused();
      for (let n = 1; n <= 2; n++) {
        // Enter held on a button clicks it over and over
        for (let i = 0; i < times; i++) await page.keyboard.down(key);
        await page.keyboard.up(key);
        await expect.poll(file).toBe(BELL.replace(WED, `${WED}${EMPTY_ROW.repeat(n)}`));
        await expect(act(page, 'Add a row below')).toBeFocused();
        await expect(says).toHaveText('Row added. Press Esc to type in it.');
      }
      await page.keyboard.press('Escape');
      expect(await where(page)).toEqual([5, 0, '']);
      await page.keyboard.press('Alt+F10');
      for (const name of ['Add a column after', 'Remove row']) {
        await page.keyboard.press('Tab');
        await expect(act(page, name)).toBeFocused();
      }
      await page.keyboard.press(key);
      await page.keyboard.press(key);
      await expect.poll(file).toBe(BELL);
      await expect(says).toHaveText('Row removed.');
      // the note's undo works from here too
      await page.keyboard.press('Control+z');
      await expect.poll(file).toBe(BELL.replace(WED, `${WED}${EMPTY_ROW}`));
      await expect(act(page, 'Remove row')).toBeFocused();
      await page.keyboard.press('Control+y');
      await expect.poll(file).toBe(BELL);
      await page.keyboard.press('Escape');
      expect((await where(page)).slice(0, 2)).toEqual([3, 0]);
    }
    // one that is off can be found and does nothing
    await cell(page, 0, 0).click();
    await page.keyboard.press('Alt+F10');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(act(page, 'Remove row')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(act(page, 'Remove row')).toBeFocused();
    await expect(page.locator('.hne-table-say')).toHaveText('The heading row stays while the table does.');
    await page.keyboard.press('Escape');
    expect((await where(page)).slice(0, 2)).toEqual([0, 0]);
    expect(file()).toBe(BELL);
  });
});

test('a key pressed again does nothing once its button has gone, and the button stays in sight under a long table', async () => {
  await withNote(HOURS, async ({ page, file }) => {
    for (const key of ['Enter', 'Space']) {
      // two rows go, and Remove table stands in the place of the button for a third
      await cell(page, 1, 0).click();
      await inStrip(page, 'Remove row').focus();
      for (let i = 0; i < 4; i++) await page.keyboard.press(key);
      await expect(strip(page)).toBeFocused();
      await page.keyboard.press('Escape');
      expect(await where(page)).toEqual([1, 0, 'Wednesday']);
      for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z');

      await page.locator(`${EDITOR} td`, { hasText: 'Saturday' }).click();
      await inStrip(page, 'Remove table').focus();
      for (let i = 0; i < 2; i++) await page.keyboard.press(key);
      await expect.poll(file).toBe(PLAIN.replace(/<table>\n<tr><td>Saturday[^]*?<\/table>/, '<p></p>'));
      expect(await where(page)).toBe('the text');
      await page.keyboard.press('Control+z');

      await cell(page, 1, 0).click();
      await inStrip(page, 'More for this table').click();
      await inStrip(page, 'Edit HTML').focus();
      for (let i = 0; i < 2; i++) await page.keyboard.press(key);
      await expect(page.locator(`${EDITOR} .hne-source-block`).first()).toHaveText('<table>');
      await page.keyboard.press('Control+End');
      await expect(page.locator(`${EDITOR} .hne-table`)).toHaveCount(2);
      await expect.poll(file).toBe(PLAIN);
    }
    await cell(page, 1, 0).click();
    await page.keyboard.press('Alt+F10');
    for (let i = 0; i < 30; i++) await page.keyboard.press('Enter');
    await expect(inStrip(page, 'Add a row below')).toBeInViewport({ ratio: 0.95 });
    await page.keyboard.press('Escape');
    await page.keyboard.type('Z');
    await expect(cell(page, 31, 0)).toBeInViewport({ ratio: 0.95 });
    expect(await where(page)).toEqual([31, 0, 'Z']);
  });
});

test('a letter typed after a key has pressed a button goes in the cell, and so do those after it, spaces too', async () => {
  await withNote(HOURS, async ({ page, file }) => {
    for (const [i, [name, words, after]] of ONCE.entries()) {
      await page.locator(`${EDITOR} td`, { hasText: words }).click();
      await page.keyboard.press('End');
      if (!(await inStrip(page, name).isVisible())) await inStrip(page, 'More for this table').click();
      await inStrip(page, name).focus();
      await page.keyboard.press(i % 2 ? 'Space' : 'Enter');
      await page.keyboard.type('the tern (7)');
      await expect.poll(file, name).toBe(after.replace('|', 'the tern (7)'));
      for (let n = 0; n < 2; n++) await page.keyboard.press('Control+z');
      await expect.poll(file, name).toBe(PLAIN);
    }
  });
});

test('a word being composed stays in its cell when a button is pressed, and the next one goes in the new cell', async () => {
  await withNote(NOTE, async ({ page, file }) => {
    await cell(page, 1, 1).click();
    await page.keyboard.press('End');
    const ime = await page.context().newCDPSession(page);
    const compose = (text) => ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    for (const text of ['a', 'ab', 'abc']) await compose(text);
    await act(page, 'Add a row below').click();
    expect(await where(page)).toEqual([2, 0, '']);
    await compose('d');
    await compose('de');
    await ime.send('Input.insertText', { text: 'de' });
    await page.keyboard.type('.');
    await expect.poll(file).toBe(BELL.replace('05:10', '05:10abc').replace('<tr><td>Tuesday', '<tr><td>de.</td><td></td><td></td></tr>\n<tr><td>Tuesday'));
  });
});

/** Makes the pane as wide as a phone's screen: one that isn't pinned shuts when the window changes, and it is never this narrow in the app yet. */
async function narrow(page, width) {
  const screen = await page.context().newCDPSession(page);
  await screen.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
  await page.evaluate((width) => {
    const pane = document.getElementById('split-column');
    for (const w of ['width', 'min-width', 'max-width']) pane.style.setProperty(w, `${width}px`, 'important');
  }, width);
  await paneSettled(page);
}

const strip = (page) => page.locator(`${EDITOR} .hne-table:focus-within .hne-table-strip`);
const inStrip = (page, name) => strip(page).getByRole('button', { name, exact: true });
const dotsOpen = async (page) => (await strip(page).locator('.hne-table-more').getAttribute('aria-expanded')) === 'true';
/** The middle of a button of the caret's table, where a pointer stays while what is under it moves. */
async function spotOf(page, name) {
  await inStrip(page, name).scrollIntoViewIfNeeded();
  const { x, y, width, height } = await inStrip(page, name).boundingBox();
  return [x + width / 2, y + height / 2];
}

// Rule: a double click on a button does what one press of it does and nothing else anywhere,
// whatever the first press has brought under the pointer. What is typed next, `|` here, goes
// where one press has the caret go.
const TUESDAY = '<tr><td>Tuesday</td><td>noon</td></tr>\n';
const HOLLOW = '<tr><td>|</td><td></td></tr>\n';
const ONCE = [
  ['Add a row below', 'noon', PLAIN.replace(TUESDAY, `${TUESDAY}${HOLLOW}`)],
  ['Add a row above', 'noon', PLAIN.replace(TUESDAY, `${HOLLOW}${TUESDAY}`)],
  ['Remove row', 'noon', PLAIN.replace(TUESDAY, '').replace('late', 'late|')],
  ['Add a column after', 'Tuesday', PLAIN.replace('<th>High', '<th></th><th>High').replace('<td>early', '<td></td><td>early').replace('<td>noon', '<td>|</td><td>noon').replace('<td>late', '<td></td><td>late')],
  ['Add a column before', 'noon', PLAIN.replace('<th>High', '<th></th><th>High').replace('<td>early', '<td></td><td>early').replace('<td>noon', '<td>|</td><td>noon').replace('<td>late', '<td></td><td>late')],
  ['Remove column', 'Tuesday', PLAIN.replace('<th>Day</th>', '').replace('<td>Monday</td>', '').replace('<td>Tuesday</td><td>noon', '<td>noon|').replace('<td>Wednesday</td>', '')],
  ['Remove table', 'never', PLAIN.replace(/<table>\n<tr><td>Saturday[^]*?<\/table>/, '<p>|</p>')],
  ['More for this table', 'noon', PLAIN.replace('noon', 'noon|')],
];

for (const width of [560, 440, 390, 320]) {
  test(`a double click on any button in a pane ${width} pixels wide is one press of it, and two presses are two`, async () => {
    test.setTimeout(120_000);
    await withNote(HOURS, async ({ page, file }) => {
      await narrow(page, width);
      const done = [];
      const at = async (words, open) => {
        // what the dots opened lies over the table below until the keyboard leaves
        if (await strip(page).count()) await page.keyboard.press('Escape');
        await page.locator(`${EDITOR} td`, { hasText: words }).click();
        await page.keyboard.press('End');
        if (await dotsOpen(page) !== open) await inStrip(page, 'More for this table').click();
      };
      for (const open of [false, true]) {
        for (const [name, words, after] of ONCE) {
          await at(words, open);
          if (!open && !(await inStrip(page, name).isVisible())) continue;
          await page.mouse.dblclick(...await spotOf(page, name));
          const why = `${name}, dots ${open ? 'open' : 'closed'}`;
          expect(await page.evaluate(() => getSelection().toString()), why).toBe('');
          if (name === 'More for this table') expect(await dotsOpen(page), why).toBe(!open);
          await page.keyboard.type('Z');
          await expect.poll(file, why).toBe(after.replace('|', 'Z'));
          for (let i = 0; i < (name === 'More for this table' ? 1 : 2); i++) await page.keyboard.press('Control+z');
          done.push(name);
        }
      }
      expect(done.length).toBe(ONCE.length + (width < 400 ? 3 : 6));
      await expect.poll(file).toBe(PLAIN);

      await at('noon', true);
      await page.mouse.dblclick(...await spotOf(page, 'Edit HTML'));
      await expect(page.locator(`${EDITOR} .hne-source-block`).first()).toHaveText('<table>');
      expect(await page.evaluate(() => getSelection().toString())).toBe('');
      expect(await where(page)).toBe('the text');
      await page.keyboard.press('Control+End');
      await expect(page.locator(`${EDITOR} .hne-table`)).toHaveCount(2);

      await at('noon', false);
      const spot = await spotOf(page, 'Add a row below');
      await page.mouse.dblclick(...spot);
      // the button is where it was, one row further down, and the pointer goes after it
      await page.mouse.click(...await spotOf(page, 'Add a row below'));
      await page.keyboard.type('Z');
      await expect.poll(file).toBe(PLAIN.replace(TUESDAY, `${TUESDAY}${HOLLOW.replace('|', '')}${HOLLOW.replace('|', 'Z')}`));
    });
  });
}

// Rule: a double click that begins in the text picks out the word it began on, or none where that
// word has moved from under it, and presses nothing, whatever its first press shuts or moves.
const tops = (page) => page.locator(`${EDITOR} .hne-table tr`).evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().top)));
const picked = (page) => page.evaluate(() => getSelection().toString());

test('a double click on a word presses no button, also where a blank row or the HTML of a table is left for it', async () => {
  test.setTimeout(90_000);
  await withNote(HOURS, async ({ page, file }) => {
    await narrow(page, 440);
    const middle = async (words) => {
      const { x, y, width, height } = await page.locator(`${EDITOR} td`, { hasText: words }).boundingBox();
      return [words.length > 5 ? x + 30 : x + 20, y + height / 2, width];
    };
    for (const [from, words] of [['early', 'Tuesday'], ['early', 'noon'], ['noon', 'Wednesday'], ['noon', 'late'], ['late', 'Saturday']]) {
      await page.locator(`${EDITOR} td`, { hasText: from }).click();
      await inStrip(page, 'Add a row below').click();
      await expect(page.locator(`${EDITOR} .hne-table tr`)).toHaveCount(6);
      const [before, [x, y]] = [await tops(page), await middle(words)];
      await page.mouse.dblclick(x, y);
      expect([words, await picked(page), await tops(page)]).toEqual([words, words, before]);
      await expect.poll(file).toBe(PLAIN.replace(new RegExp(`(<td>${from}</td></tr>\n)`), `$1${HOLLOW.replace('|', '')}`));
      await page.keyboard.press('Control+z');
      await expect.poll(file).toBe(PLAIN);
    }
    for (const words of ['Saturday', 'never']) {
      await page.locator(`${EDITOR} td`, { hasText: 'noon' }).click();
      await inStrip(page, 'More for this table').click();
      await inStrip(page, 'Edit HTML').click();
      await expect(page.locator(`${EDITOR} .hne-table`)).toHaveCount(1);
      await page.locator(`${EDITOR} td`, { hasText: words }).scrollIntoViewIfNeeded();
      const [x, y] = await middle(words);
      await page.mouse.dblclick(x, y);
      await expect(page.locator(`${EDITOR} .hne-table`)).toHaveCount(2);
      expect([words, await picked(page), await dotsOpen(page)]).toEqual([words, '', false]);
      await page.keyboard.type('Z');
      await expect.poll(async () => (await cell(page, 4, words === 'never' ? 1 : 0).textContent()).replace('Z', '')).toBe(words);
      await expect.poll(() => file().replace('Z', '')).toBe(PLAIN);
      await page.keyboard.press('Control+z');
      await expect.poll(file).toBe(PLAIN);
    }
  });
});

test('a row of blank cells is a full line high, with the caret in it and without', async () => {
  await withNote(HOLLOWS, async ({ page }) => {
    const rows = page.locator(`${EDITOR} .hne-table`).first().locator('tr');
    await expect(rows).toHaveCount(3 + BLANKS.length);
    const heights = () => rows.evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height));
    const rest = await heights();
    expect(rest.filter((height) => height < rest[1] - 1)).toEqual([]);
    for (let row = 0; row < rest.length; row++) {
      for (const col of [0, 1]) {
        await cell(page, row, col).click();
        expect((await where(page)).slice(0, 2)).toEqual([row, col]);
        expect([row, col, await heights()]).toEqual([row, col, rest]);
      }
    }
  });
});

// Rule: until the dots are pressed, the strip is one line of buttons in the room kept for it and
// over no text, whatever it has to say, and the text stays where it is while that changes.
const atRest = (page, most = Infinity) => page.evaluate((most) => {
  const table = document.querySelector('.hoard-note-editor .hne-table:focus-within');
  const strip = table.querySelector('.hne-table-strip');
  const { bottom, right } = strip.getBoundingClientRect();
  const under = table.querySelector('.hne-table-frame').getBoundingClientRect().bottom;
  const text = [...document.querySelectorAll('.hoard-note-editor .cm-line')].map((line) => line.getBoundingClientRect().top).filter((top) => top >= under);
  const buttons = [...strip.querySelectorAll('button')].filter((b) => b.checkVisibility()).map((b) => [b.textContent, b.getBoundingClientRect(), b]);
  const line = strip.querySelector('.hne-table-say');
  const say = line.getBoundingClientRect();
  const words = (el) => { const all = document.createRange(); all.selectNodeContents(el); return all.getBoundingClientRect(); };
  return {
    names: buttons.map(([name]) => name),
    lines: new Set(buttons.map(([, r]) => Math.round(r.top))).size,
    small: buttons.filter(([, r]) => r.width < 44 || r.height < 32 || r.right > right + 0.5).map(([name]) => name),
    covers: !text.length || bottom > Math.min(...text) + 0.5 || say.bottom > bottom + 0.5 || say.right > right + 0.5,
    // what is said is under the buttons' words, and all of it can be read, or as many lines as are asked for
    hidden: !!line.textContent && (say.top < Math.max(...buttons.map(([, , b]) => words(b).bottom)) || say.height < Math.min(line.scrollHeight, most * parseFloat(getComputedStyle(line).lineHeight)) - 1),
    room: Math.round(Math.min(...text) - under),
  };
}, most);
const NARROW = ['+ Row', '+ Column', '\u22ef'];

for (const width of [320, 360, 390, 440, 560]) {
  test(`in a pane ${width} pixels wide the buttons stay on one line and over no text, whatever is said under them`, async () => {
    const names = width < 400 ? NARROW : ['+ Row', '+ Column', 'Remove row', 'Remove column', '\u22ef'];
    const heading = 'The heading row stays while the table does.';
    const oneButton = names.map((name) => name.replace('Remove row', 'Remove table'));
    const rests = async (page, wanted = names, most) => {
      const { room, ...rest } = await atRest(page, most);
      expect(rest).toEqual({ names: wanted, lines: 1, small: [], covers: false, hidden: false });
      return room;
    };
    await withNote(NOTE, async ({ page, file }) => {
      const says = page.locator('.hne-table:focus-within .hne-table-say');
      await narrow(page, width);
      await cell(page, 0, 0).click();
      const room = await rests(page);
      // the reason comes with the button it is for
      await expect(says).toHaveText(width < 400 ? '' : heading);
      await act(page, 'More for this table').click();
      await expect(says).toHaveText(heading);
      await act(page, 'More for this table').click();

      await cell(page, 2, 0).click();
      await expect(says).toHaveText('');
      expect(await rests(page)).toBe(room);
      const dots = () => act(page, 'More for this table').boundingBox();
      const before = await dots();
      await act(page, 'More for this table').click();
      expect(await dots()).toEqual(before);
      // a keyboard goes through them in the order they are seen
      await page.keyboard.press('Alt+F10');
      const takeOut = ['Remove row', 'Remove column'];
      for (const name of ['Add a column after', ...(width < 400 ? ['More for this table', ...takeOut] : [...takeOut, 'More for this table']), 'Add a row above', 'Add a column before', 'Edit HTML']) {
        await page.keyboard.press('Tab');
        await expect(act(page, name)).toBeFocused();
      }
      await act(page, 'Remove row').click();
      await expect.poll(file).toBe(BELL.replace(/<tr><td>Tuesday.*\n/, ''));
      // the dots stay open for the next one
      await expect(act(page, 'Remove row')).toBeVisible();
      await act(page, 'More for this table').click();
      await expect(says).toHaveText('Row removed.');
      expect(await rests(page)).toBe(room);
      expect((await where(page)).slice(0, 2)).toEqual([2, 0]);
    });
    // why a button is off, for the shape of the table
    await withNote(SHAPE, async ({ page }) => {
      await narrow(page, width);
      for (const [row, col, words, wanted] of [[0, 1, 'Joined cells here. Use Edit HTML.', names], [2, 1, 'Unusual HTML here. Use Edit HTML.', oneButton]]) {
        await cell(page, row, col).click();
        await expect(strip(page).locator('.hne-table-say')).toHaveText(words);
        await rests(page, wanted);
      }
    });
    // and why a cell is locked
    await withNote(LIST, async ({ page }) => {
      await narrow(page, width);
      await cell(page, 0, 0).click();
      const room = await rests(page, oneButton);
      await cell(page, 0, 1).click();
      await expect(strip(page).locator('.hne-table-say')).toHaveText('This cell holds a list or paragraphs. Edit HTML is behind the dots.');
      expect(await rests(page, oneButton)).toBe(room);
    });
    // the most it has to say, and less
    await withNote(HUB, async ({ page }) => {
      await narrow(page, width);
      const rooms = [];
      for (const [col, words] of [[0, 'This name comes from another note.'], [1, 'The librarian sets the rows and columns of this table.']]) {
        await cell(page, 1, col).click({ position: { x: 3, y: 3 } });
        await expect(page.locator('.hne-table-say')).toContainText(words);
        rooms.push(await rests(page, oneButton, 2));
      }
      expect(rooms[0]).toBe(rooms[1]);
      // what bold does to the whole table is not among the words that are cut
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+b');
      const warning = 'the librarian leaves this whole table alone.';
      await expect(page.locator('.hne-table-say')).toContainText(warning);
      rooms.push(await rests(page, oneButton, 2));
      expect(rooms[2]).toBe(rooms[0]);
      expect(await page.locator('.hne-table-say').evaluate((line, words) => {
        const range = document.createRange();
        range.setStart(line.firstChild, 0);
        range.setEnd(line.firstChild, line.textContent.indexOf(words) + words.length);
        return line.getBoundingClientRect().bottom - range.getBoundingClientRect().bottom;
      }, warning)).toBeGreaterThan(-1);
    });
  });
}

test('the buttons that take out go behind the dots before there is no room for them, however wide the pane', async () => {
  await withNote(NOTE, async ({ page }) => {
    const seen = new Set();
    for (const width of [400, 405, 410, 415, 420, 425, 430, 435, 440, 445, 450, 455, 460, 500, 640, 800, 960]) {
      await narrow(page, width);
      for (const row of [0, 2]) {
        await cell(page, row, 0).click();
        const { names, lines, small, covers, hidden } = await atRest(page);
        expect({ width, lines, small, covers, hidden }).toEqual({ width, lines: 1, small: [], covers: false, hidden: false });
        seen.add(names.length);
      }
    }
    expect([...seen]).toEqual([3, 5]);
  });
});

test('on a narrow screen a finger finds every button, 44 pixels or more, inside the page and with the cell keeping the keyboard', async () => {
  await withNote(NOTE, async ({ page, file }) => {
    const touch = await page.context().newCDPSession(page);
    const tap = async (target) => {
      await target.scrollIntoViewIfNeeded();
      // scrolled to the spot of the last tap, one that comes at once is the second half of a double one
      await page.waitForTimeout(400);
      const { x, y, width, height } = await target.boundingBox();
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await touch.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 1, mobile: false });
    // a pane that isn't pinned shuts when the window changes, and it is never this narrow in the app yet
    await page.evaluate(() => {
      const pane = document.getElementById('split-column');
      for (const w of ['width', 'min-width', 'max-width']) pane.style.setProperty(w, '320px', 'important');
    });
    await paneSettled(page);
    await tap(cell(page, 1, 1));
    await expect.poll(() => where(page)).toEqual(expect.arrayContaining([1, 1]));
    await page.evaluate(() => {
      window.lost = [];
      document.addEventListener('focusin', (e) => { if (!e.target.closest('td, th')) window.lost.push(e.target.className); }, true);
    });
    await tap(act(page, 'More for this table'));
    // what it opens can lie below the edge of what is in sight
    for (const name of ['Add a row above', 'Edit HTML']) await expect(act(page, name)).toBeInViewport({ ratio: 0.95 });
    const sizes = await page.locator(`${EDITOR} .hne-table-strip button:visible`).evaluateAll((all) => all.map((b) => {
      const [own, strip] = [b.getBoundingClientRect(), b.closest('.hne-table').getBoundingClientRect()];
      return own.width >= 44 && own.height >= 44 && own.left >= strip.left && own.right <= Math.min(strip.right, innerWidth) + 0.5;
    }));
    expect(sizes).toEqual(Array.from({ length: 8 }, () => true));
    await tap(act(page, 'Add a row above'));
    await expect.poll(file).toBe(BELL.replace('<tr><td>Monday', '<tr><td></td><td></td><td></td></tr>\n<tr><td>Monday'));
    expect(await where(page)).toEqual([1, 0, '']);
    // a finger that taps twice at one spot
    const { x, y, width, height } = await act(page, 'Add a row below').boundingBox();
    for (const type of ['touchStart', 'touchEnd', 'touchStart', 'touchEnd']) {
      await touch.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchStart' ? [{ x: x + width / 2, y: y + height / 2 }] : [] });
    }
    await page.keyboard.type('Z');
    await expect.poll(file).toBe(BELL.replace('<tr><td>Monday', '<tr><td></td><td></td><td></td></tr>\n<tr><td>Z</td><td></td><td></td></tr>\n<tr><td>Monday'));
    expect(await where(page)).toEqual([2, 0, 'Z']);
    expect(await page.evaluate(() => window.lost)).toEqual([]);
  });
});

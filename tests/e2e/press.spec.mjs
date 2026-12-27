import { test, expect } from '@playwright/test';
import { LINES, pageBeside, pageFile, columnSettled as paneSettled } from '../support/pane-page.mjs';

// Presses on the text of an HTML note (src/note-editor/press.ts), with a real pointer. A
// press can shut what is open as HTML above it, and move the text
// from under the pointer. A double click still picks out the word that was under it at the
// first press, a triple click that word's paragraph, and a single click puts the caret there.
//
// In a column scrolled to its end, CodeMirror holds the end of the note where it is as the HTML
// shuts, so the words under the HTML stay under the pointer. A note as short as these is scrolled
// to its end by the first scroll there is, so a test of words that move has the column at its top.

const NOTE = 'lore/Bell tides.html';
const EDITOR = '.hoard-note-editor';

const note = (block) => `<!doctype html>
<meta charset="utf-8">
<title>Bell tides</title>
<body>
<p>Above.</p>
<p>The alpha bravo tide, charlie.</p>
${block}
<p>delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa.</p>
<p>quebec romeo sierra tango.</p>
<p>uniform victor whiskey xray.</p>
<p>yankee zulu.</p>
<p>amber bronze copper.</p>
<p>Last.</p>
</body>
`;

/** What can be open as HTML above the words, each moving them as it shuts. */
const BLOCKS = {
  'a table with its HTML on one line': '<table><tr><th>Day</th><th>High</th></tr><tr><td>Monday</td><td>early</td></tr><tr><td>Tuesday</td><td>noon</td></tr></table>',
  'a table with a line per tag': '<table>\n<thead>\n<tr>\n<th>Day</th>\n<th>High</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>Monday</td>\n<td>early</td>\n</tr>\n<tr>\n<td>Tuesday</td>\n<td>noon</td>\n</tr>\n</tbody>\n</table>',
  'a details block': '<details>\n<summary>Harbour</summary>\n<p>Inside the harbour.</p>\n</details>',
};
const TABLE = BLOCKS['a table with a line per tag'];

async function withNote(doc, run) {
  const { fixture, page, library } = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra: { [NOTE]: doc } });
  try {
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
    await expect(page.locator(LINES).first()).toHaveText('Above.');
    await page.getByRole('button', { name: 'Edit this note' }).click();
    await expect(page.locator(`${EDITOR} .cm-content`).first()).toBeFocused();
    await paneSettled(page);
    await run({ page, file: () => pageFile(library, NOTE) });
  } finally {
    await fixture.close();
  }
}

/** Where a word of the note is on screen: its middle, the left of its first letter and the right of its last. With `show`, it is scrolled to first. */
const spot = (page, word, show = false) => page.evaluate(({ word, show }) => {
  const walker = document.createTreeWalker(document.querySelector('.hoard-note-editor .cm-content'), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const i = node.textContent.indexOf(word);
    if (i < 0) continue;
    const range = document.createRange();
    range.setStart(node, i);
    range.setEnd(node, i + word.length);
    if (show) node.parentElement.scrollIntoView({ block: 'center' });
    const box = range.getBoundingClientRect();
    return { x: box.left + box.width / 2, left: box.left + 1, right: box.right - 1, y: box.top + box.height / 2 };
  }
  throw new Error(`no word ${word} in the note`);
}, { word, show });

/** A word brought on screen, where the pointer can be put on it once it has come to rest. */
async function aim(page, word, show = true) {
  let at;
  await expect(async () => {
    at = await spot(page, word, show);
    await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
    expect(await spot(page, word)).toEqual(at);
  }).toPass();
  expect(at.y > 0 && at.y < await page.evaluate(() => innerHeight), `${word} is in the window`).toBe(true);
  return at;
}

const SCROLLER = '.hoard-col-scroll';
/** Has the column at its top for every word `aim` is asked for after, in a window tall enough for all of the note. */
async function atTop(page) {
  const screen = await page.context().newCDPSession(page);
  await screen.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 1100, deviceScaleFactor: 1, mobile: false });
  await page.waitForFunction(() => innerHeight === 1100);
  await paneSettled(page);
}
/** A word aimed at with the column at its top. */
async function aimAtTop(page, word) {
  await page.evaluate((scroller) => { document.querySelector(scroller).scrollTop = 0; }, SCROLLER);
  const at = await aim(page, word, false);
  expect(await page.evaluate((scroller) => document.querySelector(scroller).scrollTop, SCROLLER)).toBe(0);
  return at;
}

/** A press of the button that is the `clickCount`th of its run, with a hand that strays `by` pixels before it lets go. */
async function press(page, clickCount = 1, by = 0, at) {
  await page.mouse.down({ clickCount });
  if (by) await page.mouse.move(at.x + by, at.y);
  await page.mouse.up({ clickCount });
}

const GESTURES = {
  'a double click': (page, { x, y }) => page.mouse.dblclick(x, y),
  'a triple click': (page, { x, y }) => page.mouse.click(x, y, { clickCount: 3 }),
  'a click': (page, { left, y }) => page.mouse.click(left, y),
  'a click by a hand not quite still': async (page, { left, y }) => {
    await page.mouse.move(left, y);
    await press(page, 1, 2, { x: left, y });
  },
  'a double click by a hand not quite still': async (page, { x, y }) => {
    await page.mouse.move(x, y);
    await press(page);
    await press(page, 2, 2, { x, y });
  },
};

/** The note once `Zed` has been typed after each gesture on `word`. */
function typed(doc, gesture, word) {
  if (gesture === 'a triple click') return doc.replace(new RegExp(`<p>[^<]*\\b${word}\\b[^<]*</p>`), '<p>Zed</p>');
  return doc.replace(word, gesture.startsWith('a click') ? `Zed${word}` : 'Zed');
}

/** Types over what a gesture left, holds the saved note to it, and takes it back. */
async function typeAndUndo(page, file, doc, expected, why) {
  await page.keyboard.type('Zed');
  await expect.poll(file, why).toBe(expected);
  await page.keyboard.press('Control+z');
  await expect.poll(file, why).toBe(doc);
}

async function showHtml(page) {
  // a heading, as a press on a link would follow it
  const table = page.locator(`${EDITOR} .hne-table th`).first();
  if (await table.count()) {
    await table.click();
    await page.getByRole('button', { name: 'More for this table' }).click();
  }
  await page.getByRole('button', { name: 'Edit HTML' }).click();
  await expect(page.locator(`${EDITOR} .hne-source-block`).first()).toBeVisible();
}

for (const [what, block] of Object.entries(BLOCKS)) {
  test(`under ${what} shown as HTML, the pointer keeps to the words it was pressed on`, async () => {
    test.setTimeout(90_000);
    const doc = note(block);
    await withNote(doc, async ({ page, file }) => {
      await atTop(page);
      for (const [gesture, make] of Object.entries(GESTURES)) {
        for (const word of ['delta', 'romeo']) {
          const why = `${gesture} on ${word}`;
          await showHtml(page);
          const before = await aimAtTop(page, word);
          await make(page, before);
          // the HTML has shut, and the word is no longer under the pointer
          await expect(page.locator(`${EDITOR} .hne-source-block`), why).toHaveCount(0);
          expect(Math.abs((await spot(page, word)).y - before.y), why).toBeGreaterThan(10);
          await typeAndUndo(page, file, doc, typed(doc, gesture, word), why);
        }
      }
    });
  });

  test(`over ${what} shown as HTML, the pointer picks out what it was pressed on`, async () => {
    const doc = note(block);
    await withNote(doc, async ({ page, file }) => {
      for (const [gesture, make] of Object.entries(GESTURES)) {
        await showHtml(page);
        await make(page, await aim(page, 'bravo'));
        await expect(page.locator(`${EDITOR} .hne-source-block`), gesture).toHaveCount(0);
        await typeAndUndo(page, file, doc, typed(doc, gesture, 'bravo'), gesture);
      }
    });
  });
}

test('under HTML that shuts, in a column scrolled to its end, the words stay under the pointer', async () => {
  const doc = note(TABLE);
  await withNote(doc, async ({ page, file }) => {
    for (const [gesture, make] of Object.entries(GESTURES)) {
      await showHtml(page);
      const before = await aim(page, 'whiskey');
      const left = await page.evaluate((scroller) => { const at = document.querySelector(scroller); return [at.scrollTop, at.scrollHeight - at.clientHeight - at.scrollTop]; }, SCROLLER);
      expect(left[0], 'it is scrolled').toBeGreaterThan(0);
      expect(left[1], 'to its end').toBeLessThan(2);
      await make(page, before);
      await expect(page.locator(`${EDITOR} .hne-source-block`), gesture).toHaveCount(0);
      expect(Math.abs((await spot(page, 'whiskey')).y - before.y), gesture).toBeLessThan(2);
      await typeAndUndo(page, file, doc, typed(doc, gesture, 'whiskey'), gesture);
    }
  });
});

test('a table that comes under the pointer gets no click from the double one, so no link in it opens', async () => {
  // short as HTML and tall as drawn
  const doc = note(`<table><tr><th>Day</th></tr><tr><td><a href="../wiki/Vell.html">${Array(10).fill('harbour wall').join('<br>')}</a></td></tr></table>`);
  await withNote(doc, async ({ page, file }) => {
    await atTop(page);
    await showHtml(page);
    const { x, y } = await aimAtTop(page, 'delta');
    await page.mouse.dblclick(x, y);
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y).closest('[data-href]'), [x, y])).toBe(true);
    await typeAndUndo(page, file, doc, doc.replace('delta', 'Zed'), 'the word under the link now');
  });
});

test('under HTML that shuts, a second press that lands and strays a little way off keeps to its word', async () => {
  const doc = note(TABLE);
  await withNote(doc, async ({ page, file }) => {
    await atTop(page);
    await showHtml(page);
    const { x, y } = await aimAtTop(page, 'foxtrot');
    await page.evaluate(() => document.addEventListener('click', ({ detail }) => { window.clicks = [...window.clicks ?? [], detail]; }));
    await page.mouse.move(x, y);
    await press(page);
    expect(Math.abs((await spot(page, 'foxtrot')).y - y), 'the word has left the pointer').toBeGreaterThan(10);
    // 5 pixels from the first press, and 2 from its own
    await page.mouse.move(x + 3, y);
    await press(page, 2, 5, { x, y });
    await typeAndUndo(page, file, doc, doc.replace('foxtrot', 'Zed'), 'a second press that strays');
    expect(await page.evaluate(() => window.clicks), 'the first click goes on to the app').toEqual([1]);
  });
});

test('over HTML that shuts, a double tap by touch takes its word', async () => {
  const doc = note(TABLE);
  await withNote(doc, async ({ page, file }) => {
    await showHtml(page);
    const { x, y } = await aim(page, 'bravo');
    const touch = await page.context().newCDPSession(page);
    for (let tap = 0; tap < 2; tap += 1) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await expect(page.locator(`${EDITOR} .hne-source-block`)).toHaveCount(0);
    await typeAndUndo(page, file, doc, doc.replace('bravo', 'Zed'), 'a double tap');
  });
});

test('over HTML that shuts, a drag of under 4 pixels takes the narrow letter it crossed', async () => {
  const doc = note(TABLE);
  await withNote(doc, async ({ page, file }) => {
    await showHtml(page);
    const { left, y } = await aim(page, ',');
    await page.mouse.move(left - 0.6, y);
    await press(page, 1, 3.4, { x: left, y });
    await expect(page.locator(`${EDITOR} .hne-source-block`)).toHaveCount(0);
    await typeAndUndo(page, file, doc, doc.replace(',', 'Zed'), 'a short drag');
  });
});

for (const [where, near] of [['over', 'charlie'], ['under', 'romeo']]) {
  test(`${where} HTML that shuts, a double click on either edge of a right-to-left word or a sign takes it`, async () => {
    const word = '\u05e9\u05dc\u05d5\u05dd';
    const doc = note(TABLE).replace(near, `${near} &amp; so ${word} on`);
    await withNote(doc, async ({ page, file }) => {
      await atTop(page);
      for (const [shown, written] of [[word, word], ['&', '&amp;']]) {
        for (const edge of ['left', 'right']) {
          const why = `the ${edge} of ${shown}`;
          await showHtml(page);
          const at = await aimAtTop(page, shown);
          const under = (await spot(page, 'uniform')).y;
          await page.mouse.dblclick(at[edge], at.y);
          const by = Math.abs((await spot(page, 'uniform')).y - under);
          expect(by > 10, `${why}: the words under the HTML moved ${by}`).toBe(true);
          await page.keyboard.press('Delete');
          await expect.poll(file, why).toBe(doc.replace(written, ''));
          await page.keyboard.press('Control+z');
          await expect.poll(file, why).toBe(doc);
        }
      }
    });
  });
}

test('after the HTML has shut, a double click at the end of a word takes it, and one held and dragged takes whole words', async () => {
  const doc = note(TABLE);
  await withNote(doc, async ({ page, file }) => {
    await atTop(page);
    await showHtml(page);
    const { right, y } = await aimAtTop(page, 'lima');
    await page.mouse.dblclick(right, y);
    expect(Math.abs((await spot(page, 'lima')).y - y), 'the word has left the pointer').toBeGreaterThan(10);
    await typeAndUndo(page, file, doc, doc.replace('lima', 'Zed'), 'the end of a word');

    for (const [from, to, expected] of [['kilo', 'mike', doc.replace('kilo lima mike', 'Zed')], ['mike', 'kilo', doc.replace('kilo lima mike', 'Zed')]]) {
      await showHtml(page);
      const { x, y } = await aimAtTop(page, from);
      await page.mouse.move(x, y);
      await press(page);
      await page.mouse.down({ clickCount: 2 });
      const end = await spot(page, to);
      await page.mouse.move(end.x, end.y, { steps: 3 });
      await page.mouse.up({ clickCount: 2 });
      await typeAndUndo(page, file, doc, expected, `from ${from}`);
    }
  });
});

test('with nothing open, clicks, a drag, Shift+click, the other button and a press that began elsewhere do as ever', async () => {
  // long enough to scroll
  const doc = note(TABLE).replace('<p>Last.</p>', `<p>Last.</p>\n${'<p>ebb and flow and ebb and flow.</p>\n'.repeat(40)}`.trimEnd());
  await withNote(doc, async ({ page, file }) => {
    for (const [gesture, make] of Object.entries(GESTURES)) {
      // a wide first letter: 2 pixels across a narrow one take it, as anywhere
      await make(page, await aim(page, 'whiskey'));
      await typeAndUndo(page, file, doc, typed(doc, gesture, 'whiskey'), gesture);
    }
    const across = doc.replace('echo foxtrot golf', 'Zed');
    const ends = async () => [await aim(page, 'echo'), await spot(page, 'golf')];
    const drag = async () => {
      const [from, to] = await ends();
      await page.mouse.move(from.left, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x + (to.x - to.left) + 1, to.y, { steps: 4 });
      await page.mouse.up();
    };
    await drag();
    await typeAndUndo(page, file, doc, across, 'a drag');

    const [from, to] = await ends();
    await page.mouse.click(from.left, from.y);
    await page.keyboard.down('Shift');
    await page.mouse.click(to.x + (to.x - to.left) + 1, to.y);
    await page.keyboard.up('Shift');
    await typeAndUndo(page, file, doc, across, 'Shift+click');

    const aside = await aim(page, 'yankee');
    await page.mouse.click(aside.x, aside.y);
    await drag();
    const middle = await aim(page, 'foxtrot');
    await page.mouse.click(middle.x, middle.y, { button: 'right' });
    await typeAndUndo(page, file, doc, across, 'the other button on a selection');

    const other = await aim(page, 'tango');
    await page.mouse.click(other.left, other.y, { button: 'right', clickCount: 2 });
    await typeAndUndo(page, file, doc, doc.replace('tango', 'Zedtango'), 'the other button twice');

    await page.mouse.click(aside.x, aside.y);
    const [start, end] = await ends();
    await page.mouse.click(start.left, start.y);
    await page.keyboard.down('Shift');
    await page.mouse.dblclick(end.x, end.y);
    await page.keyboard.up('Shift');
    await typeAndUndo(page, file, doc, across, 'Shift+double click');

    // a second press whose first was elsewhere goes by what is under it
    const first = await aim(page, 'yankee');
    await page.mouse.click(first.x, first.y);
    const second = await aim(page, 'sierra');
    await page.mouse.move(second.x, second.y);
    await press(page, 2);
    await typeAndUndo(page, file, doc, doc.replace('sierra', 'Zed'), 'a stray second press');

    // a click on the text, the note scrolled, and a double click on the cell that is there now
    const under = await aim(page, 'Monday');
    const scroll = (by) => page.evaluate((by) => {
      for (let el = document.querySelector('.hoard-note-editor'); el; el = el.parentElement) if (el.scrollHeight > el.clientHeight + 5) return el.scrollBy(0, by);
    }, by);
    await scroll(200);
    await page.mouse.click(under.x, under.y);
    await scroll(-200);
    await page.mouse.dblclick(under.x, under.y);
    await typeAndUndo(page, file, doc, doc.replace('Monday', 'Zed'), 'a double click on a cell where the text was');
  });
});

test('once a link has closed the note, a second press is left to what it lands on', async () => {
  const doc = note('<p>See <a href="../wiki/Vell.html">the harbour page</a> today.</p>');
  await withNote(doc, async ({ page }) => {
    const { x, y } = await aim(page, 'harbour');
    await page.evaluate(() => document.addEventListener('mousedown', (event) => { window.lastPress = event.detail; }));
    await page.mouse.click(x, y);
    await expect(page.locator(`${EDITOR} .cm-content`)).toHaveCount(0);
    await press(page, 2);
    expect(await page.evaluate(() => window.lastPress)).toBe(2);
  });
});

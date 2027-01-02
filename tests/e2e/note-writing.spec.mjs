import { test, expect } from '@playwright/test';
import { readClipboard, writeClipboard } from '../support/launch.mjs';
import { EDITOR, launchVault, note, onDisk, openNote, PAGE, row } from '../support/notes-vault.mjs';
import { clickOn, dragOver, marked, readMarks } from '../support/pane-page.mjs';

// What a writer's own keys, pointer and clipboard do to an ordinary HTML note
// (marks/note-signs.ts, note-editor/clipboard.ts), read back from its file.

const BY = 'author="Quill" date="2026-11-02T08:15:00Z"';
const SWAP = `{${BY}~~timber~>stone~~}`;
const TABLE = '<table>\n<tr><th>Stone</th><th>From</th></tr>\n<tr><td>flint</td><td>inland</td></tr>\n</table>';
const LONE = '<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="tags" content="coast">\n<title>Marked file</title>\n</head>\n<body>\n<h1>Marked file</h1>\n<p>The tide is out.</p>\n</body>\n</html>\n';
const VAULT = {
  'lore/First.html': note('First', '<p>First line.</p>\n<p>Second line.</p>\n<p>Third line.</p>'),
  'lore/Wall.html': note('Wall', `<p>The ${SWAP} wall leans.</p>\n<p>End here.</p>`),
  'lore/Sums.html': note('Sums', '<p>If 5 < 6 and <b>bold</b> then words here.</p>\n<p>A {==marked==} word.</p>'),
  'lore/Quarry.html': note('Quarry', `<p>Before it.</p>\n${TABLE}\n<p>After it, <a href="Nowhere.html">nobody</a> or <a href="Wall.html">a wall</a>.</p>`),
  'lore/Marked file.html': `\ufeff${LONE}`,
};
const using = async (title, run) => {
  const vault = await launchVault({ notes: VAULT });
  try {
    const { page, app, library } = vault;
    await openNote(page, title, 'Lore');
    await expect(page.locator(EDITOR)).toBeVisible();
    const id = `lore/${title}.html`;
    await run({
      ...vault, id,
      file: () => onDisk(library, id),
      copyIn: (data) => writeClipboard(app, data),
      copied: () => readClipboard(app).then(({ text, html }) => ({ text, html: html.replace(/^<meta[^>]*>/, '') })),
    });
  } finally {
    await vault.fixture.close();
  }
};
const said = (page) => page.locator(`${PAGE} .hoard-pane-marks .hoard-status`);

test('the first line of a note is edited as its second is, under a title shown once', async () => {
  test.setTimeout(120_000);
  await using('First', async ({ page, file, copyIn }) => {
    const HEAD = VAULT['lore/First.html'].split('<p>')[0];
    const keys = (...presses) => async () => { for (const key of presses) await page.keyboard.press(key); };
    const typed = (text) => () => page.keyboard.type(text);
    const EDITS = {
      'Enter': [keys('Enter'), (words) => `<p></p>\n<p>${words}</p>`],
      'two paragraphs pasted': [async () => { await copyIn({ text: 'One\n\nTwo' }); await page.keyboard.press('Control+v'); }, (words) => `<p>One</p>\n<p>Two${words}</p>`],
      'Ctrl+Alt+2': [keys('Control+Alt+2'), (words) => `<h2>${words}</h2>`],
      'Ctrl+Shift+8': [keys('Control+Shift+8'), (words) => `<ul>\n<li>${words}</li>\n</ul>`],
      '## ': [typed('## '), (words) => `<h2>${words}</h2>`],
      '- ': [typed('- '), (words) => `<ul>\n<li>${words}</li>\n</ul>`],
      '> ': [typed('> '), (words) => `<blockquote><p>${words}</p></blockquote>`],
      'Delete on it emptied': [keys('Shift+End', 'Delete', 'Delete'), () => null],
    };
    for (const line of ['Second line.', 'First line.']) {
      for (const [name, [edit, want]] of Object.entries(EDITS)) {
        await clickOn(page, line);
        await page.keyboard.press('Home');
        await edit();
        const now = want(line);
        const wanted = VAULT['lore/First.html'].replace(now === null ? `\n<p>${line}</p>` : `<p>${line}</p>`, now ?? '');
        await expect.poll(file, `${name} on ${line}`).toBe(wanted);
        expect(file().startsWith(HEAD.trimEnd()), name).toBe(true);
        for (let i = 0; i < 6; i++) await page.keyboard.press('Control+z');
        await expect.poll(file, `${name} on ${line}, undone`).toBe(VAULT['lore/First.html']);
      }
    }
    await clickOn(page, 'Third');
    await page.keyboard.press('Control+a');
    await copyIn({ text: 'One\n\nTwo' });
    await page.keyboard.press('Control+v');
    await expect.poll(() => file().replace(/\n/g, '')).toBe(`${HEAD}<p>One</p><p>Two</p></body>`.replace(/\n/g, ''));
    // emptied, and the line gone from it with Backspace, the caret in the next
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('And ');
    await expect.poll(() => file().replace(/\n/g, '')).toBe(`${HEAD}<p>And Two</p></body>`.replace(/\n/g, ''));
  });
});

test('a page just made is written in from its first line', async () => {
  await using('First', async ({ page, library }) => {
    await row(page, 'Lore').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'New page here' }).click();
    await page.keyboard.type('Brand new');
    await page.keyboard.press('Enter');
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Brand new');
    await page.locator(EDITOR).click();
    await page.keyboard.type('## A heading');
    await page.keyboard.press('Enter');
    await page.keyboard.type('And words.');
    await expect(page.locator(`${EDITOR} .hne-h2`)).toHaveText('A heading');
    const id = await page.evaluate(() => window.hoard.wiki.pane.currentPage());
    await expect.poll(() => onDisk(library, id)).toContain('<h1>Brand new</h1>\n<h2>A heading</h2>\n<p>And words.</p>');
  });
});

test('words copied beside a suggestion are the words shown, and leave no signs where they are pasted', async () => {
  await using('Wall', async ({ page, file, copied }) => {
    const before = file();
    for (const [words, text, html] of [
      ['stone wall', 'stone wall', 'stone wall'],
      ['The timb', 'The timb', 'The timb'],
      ['timber', 'timber', 'timber'],
      ['The timberstone wall', 'The timberstone wall', `The ${SWAP.replace('~>', '~&gt;')} wall`],
    ]) {
      // a press on words still selected would drag them
      await clickOn(page, 'End here');
      await dragOver(page, words);
      await page.keyboard.press('Control+c');
      await expect.poll(async () => (await copied()).text, words).toBe(text);
      expect((await copied()).html.replace('~>', '~&gt;'), words).toBe(html);
    }
    await dragOver(page, 'stone wall');
    await page.keyboard.press('Control+c');
    await clickOn(page, 'End here');
    await page.keyboard.press('End');
    await page.keyboard.press('Control+v');
    await expect.poll(file).toBe(before.replace('End here.', 'End here.stone wall'));
  });
});

test('words dragged from beside a suggestion are the words shown, and leave both lines as they read', async () => {
  await using('Wall', async ({ page, file }) => {
    const before = file();
    await dragOver(page, 'stone wall');
    await page.evaluate(() => { document.addEventListener('dragstart', (e) => { window.taken = e.dataTransfer.getData('text'); }); });
    const { from, to } = await page.evaluate(() => {
      const [a, b] = [getSelection().getRangeAt(0).getBoundingClientRect(), [...document.querySelectorAll('.hoard-note-editor .cm-line')].at(-1).getBoundingClientRect()];
      return { from: { x: a.right - 8, y: a.top + a.height / 2 }, to: { x: b.left + 1, y: b.top + b.height / 2 } };
    });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 5, from.y + 5, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    expect(await page.evaluate(() => window.taken)).toBe('stone wall');
    // what would go is part of a suggestion's words, so the move is made whole or not at all, and says so
    await expect(said(page)).toHaveText(/cut a suggestion in two/);
    await page.waitForTimeout(1000);
    expect(file()).toBe(before);
  });
});

test('formatting over the end of a suggestion is refused and says why, and over all of it is made', async () => {
  await using('Wall', async ({ page, file }) => {
    const before = file();
    for (const key of ['b', 'i', 'e']) {
      await dragOver(page, 'one wall');
      await page.keyboard.press(`Control+${key}`);
      await expect(said(page)).toHaveText('That would leave a suggestion that cannot be accepted or declined. Accept or decline it first, or select other words.');
      await clickOn(page, 'End here');
      await page.keyboard.type('x');
      await expect.poll(file).toContain('x');
      expect(file()).toContain(`<p>The ${SWAP} wall leans.</p>`);
      await page.keyboard.press('Control+z');
      await expect.poll(file).toBe(before);
    }
    await dragOver(page, 'timberstone wall');
    await page.keyboard.press('Control+b');
    await expect.poll(file).toBe(before.replace(`${SWAP} wall`, `<strong>${SWAP} wall</strong>`));
    await page.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(file).toBe(before.replace(`${SWAP} wall`, '<strong>stone wall</strong>'));
  });
});

test('a comment marks its own words after a < typed as it is, and not the hidden signs beside them', async () => {
  await using('Sums', async ({ page, library, id }) => {
    const words = ['words here', 'marked'];
    for (const [i, on] of words.entries()) {
      await dragOver(page, on);
      await page.getByRole('button', { name: 'Comment on selection' }).click();
      await page.keyboard.type('Which?');
      await page.keyboard.press('Control+Enter');
      await expect.poll(() => readMarks(library, id).map((m) => m.anchor.exact)).toEqual(words.slice(0, i + 1));
      await expect.poll(() => marked(page, 'hoard-pane-comment')).toEqual(words.slice(0, i + 1));
    }
  });
});

test('all of a note cut and pasted back has its table, and the table is copied as rows', async () => {
  await using('Quarry', async ({ page, file, copied }) => {
    const before = file();
    await clickOn(page, 'Before');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+x');
    await expect.poll(file).not.toContain('<table>');
    expect((await copied()).text).toBe('Before it.\nStone\tFrom\nflint\tinland\nAfter it, nobody or a wall.');
    expect((await copied()).html).toContain(TABLE);
    await page.keyboard.press('Control+v');
    await expect(page.locator(`${EDITOR} table td`).first()).toHaveText('flint');
    await expect.poll(() => file().replace(/\n/g, '')).toBe(before.replace(/\n/g, ''));
    await page.keyboard.type(' Done.');
    await expect.poll(file).toContain('a wall</a>. Done.</p>');
  });
});

test('a file that starts with a byte order mark is shown as its words, and keeps every byte', async () => {
  await using('Marked file', async ({ page, file }) => {
    const lines = () => page.locator(`${EDITOR} .cm-line`).allTextContents();
    expect(await lines()).toEqual(['The tide is out.']);
    await clickOn(page, 'tide');
    await page.keyboard.press('End');
    await page.keyboard.type(' Far out.');
    await expect.poll(file).toBe(`\ufeff${LONE.replace('is out.', 'is out. Far out.')}`);
    await page.keyboard.press('Control+Shift+H');
    await expect(page.locator(EDITOR)).toContainText('<title>Marked file</title>');
    await page.keyboard.press('Control+Shift+H');
    expect(await lines()).toEqual(['The tide is out. Far out.']);
  });
});

test('a link to no note reads as easily as other text on every page look, and is not drawn as a live one', async () => {
  await using('Quarry', async ({ page }) => {
    for (const look of ['night', 'light', 'paper']) {
      const { missing, live } = await page.evaluate((look) => {
        for (const other of ['night', 'light']) document.body.classList.toggle(other, other === look);
        const ink = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const over = (colour, under, alpha) => {
          ink.globalAlpha = 1;
          ink.fillStyle = `rgb(${under.join(' ')})`;
          ink.fillRect(0, 0, 1, 1);
          ink.globalAlpha = alpha;
          ink.fillStyle = colour;
          ink.fillRect(0, 0, 1, 1);
          return [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const light = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const seen = (selector) => {
          const chain = [];
          for (let el = document.querySelector(`#notes-page .hoard-note-editor ${selector}`); el; el = el.parentElement) chain.push(getComputedStyle(el));
          const paper = chain.reverse().reduce((under, style) => over(style.backgroundColor, under, 1), [255, 255, 255]);
          const words = over(chain.at(-1).color, paper, chain.reduce((alpha, style) => alpha * Number(style.opacity), 1));
          const [a, b] = [light(words), light(paper)].sort((x, y) => y - x);
          return { ratio: (a + 0.05) / (b + 0.05), look: [chain.at(-1).color, chain.at(-1).textDecorationStyle].join(' ') };
        };
        return { missing: seen('.hne-link-missing'), live: seen('.hne-link:not(.hne-link-missing)') };
      }, look);
      expect(missing.ratio, `${look}: ${JSON.stringify(missing)}`).toBeGreaterThanOrEqual(4.5);
      expect(missing.look, look).not.toBe(live.look);
      expect(missing.look, look).toContain('dashed');
    }
  });
});

test('Esc leaves the text however soon after a letter it is pressed, and closes a list of notes first', async () => {
  await using('First', async ({ page }) => {
    const inText = () => page.evaluate(() => !!document.activeElement.closest('.cm-content'));
    for (const wait of [0, 0, 40, 90, 200]) {
      await clickOn(page, 'Second');
      await page.keyboard.press('End');
      await page.keyboard.press('x');
      if (wait) await page.waitForTimeout(wait);
      await page.keyboard.press('Escape');
      expect(await inText(), `${wait} ms after a letter`).toBe(false);
    }
    await clickOn(page, 'Third');
    await page.keyboard.press('End');
    await page.keyboard.type(' [Wal');
    await expect(page.getByRole('listbox', { name: 'Notes to link to' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox', { name: 'Notes to link to' })).toHaveCount(0);
    expect(await inText()).toBe(true);
    await page.keyboard.press('Escape');
    expect(await inText()).toBe(false);
  });
});

// Line ends: a line selected by its keys is the words shown, from the first letter to the last.
const LINE_ENDS = [
  ['Plain words stand here.', '<p>Plain words stand here.</p>'],
  ['A heading here', '<h2>A heading here</h2>'],
  ['A list item here', '<ul>\n<li>A list item here</li>\n</ul>'],
  ['Bold starts this one.', '<p><strong>Bold</strong> starts this one.</p>'],
  ['Linked starts this one.', '<p><a href="Wall.html">Linked</a> starts this one.</p>'],
  ['Both of the ends', '<p><em><strong>Both</strong></em> of the <em>ends</em></p>'],
  ['It ends in bold', '<p>It ends in <strong>bold</strong></p>'],
  ['It ends in a link', '<p>It ends in <a href="Wall.html">a link</a></p>'],
];
const WRAPPED = `${'The shore road goes on past the lamps '.repeat(8)}to its last stone.`;
const SUGGESTED = `${SWAP} is what it is made of.`;
VAULT['lore/Line ends.html'] = note('Line ends', [...LINE_ENDS.map(([, html]) => html), `<p>${SUGGESTED}</p>`, `<p>${WRAPPED}</p>`, TABLE].join('\n'));

test('a line selected with Home and End starts at its first shown letter, and takes no markup of another line', async () => {
  await using('Line ends', async ({ page, file, copied }) => {
    const view = await page.evaluateHandle((at) => document.querySelector(at).cmTile.view, EDITOR);
    const selected = () => view.evaluate(({ state }) => {
      const { from, to } = state.selection.main;
      return { from, source: state.sliceDoc(from, to) };
    });
    const line = (words) => page.locator(EDITOR).locator('.cm-line', { hasText: words });
    /** The writer's own click near the far end of a line, or of the last row of one that wraps, and then the keys. */
    const keys = async (words, ...presses) => {
      const target = typeof words === 'string' ? line(words) : words;
      // a press at a place reaches only what is in the window
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      await page.mouse.click(box.x + box.width - 3, box.y + box.height - Math.min(box.height / 2, 12));
      for (const key of presses) await page.keyboard.press(key);
    };
    const doc = await view.evaluate(({ state }) => state.sliceDoc());
    const shown = ({ from, source }) => ({ from, words: source.replace(/<\/?(?:a|strong|em)\b[^>]*>/g, '') });
    for (const [words, html] of LINE_ENDS) {
      // the first letter is the one after the tags that open the line
      const first = doc.indexOf(html) + html.indexOf(words.split(' ')[0]);
      const whole = { from: first, words };
      for (const presses of [['End', 'Shift+Home'], ['Home', 'Shift+End']]) {
        await keys(words, ...presses);
        expect(shown(await selected()), `${presses.join(' ')} on ${words}`).toEqual(whole);
      }
      await keys(words, 'Home', 'Shift+Home');
      expect((await selected()).source, `Home then Shift+Home on ${words}`).toBe('');
      await keys(words, 'Home', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'Shift+Home');
      expect(await selected(), `Shift+Home from the middle of ${words}`).toEqual({ from: first, source: words.slice(0, 3) });
      // and back again from the far end of a selection, on the same line
      await keys(words, 'Home', 'Shift+End', 'Shift+Home');
      const back = await selected();
      expect(back.source, `Shift+End then Shift+Home on ${words}`).toBe('');
      expect(back.from > first - html.length && back.from <= first, `Shift+End then Shift+Home stays on ${words}`).toBe(true);
    }
    // a suggestion that opens a line is in it whole, a cell's words are its own, and a line that wraps gives the row the caret is in
    const wrapped = line('The shore road');
    const cell = page.locator(EDITOR).locator('td', { hasText: 'inland' });
    const lastRow = () => page.evaluate(() => {
      const range = getSelection().getRangeAt(0);
      const { left } = range.startContainer.parentElement.closest('.cm-line').getBoundingClientRect();
      const rows = [...range.getClientRects()].filter(({ width }) => width > 0);
      return { rows: new Set(rows.map(({ top }) => Math.round(top))).size, fromLeft: Math.abs(rows[0].left - left) < 12, text: String(range) };
    });
    let row;
    for (const presses of [['End', 'Shift+Home'], ['Home', 'Shift+End']]) {
      const how = presses.join(' ');
      await keys(line('is what it is made of.'), ...presses);
      expect(await selected(), `${how} on a line begun by a suggestion`).toEqual({ from: doc.indexOf(SUGGESTED), source: SUGGESTED });
      await keys(cell, ...presses);
      expect(await selected(), `${how} in a table cell`).toEqual({ from: doc.indexOf('inland'), source: 'inland' });
      await keys(wrapped, ...presses);
      row = await selected();
      const { source } = row;
      expect(await lastRow(), `${how} on a line that wraps`).toEqual({ rows: 1, fromLeft: true, text: source });
      expect(WRAPPED.endsWith(source) && source.length < WRAPPED.length / 2, `${how} on a line that wraps: ${source}`).toBe(true);
    }
    const cut = async (at, before, from, to) => {
      const now = before.replace(from, to);
      expect(now).not.toBe(before);
      await keys(at, 'End', 'Shift+Home', 'Control+x');
      await expect.poll(file, `cut: ${from}`).toBe(now);
      await page.keyboard.press('Control+z');
      await expect.poll(file, `put back: ${from}`).toBe(before);
    };
    const whole = VAULT['lore/Line ends.html'];
    await cut(line('is what it is made of.'), whole, SUGGESTED, '');
    await cut(cell, whole, '<td>inland</td>', '<td></td>');
    await cut(wrapped, whole, WRAPPED, WRAPPED.slice(0, -row.source.length));
    await keys('Plain words', 'End', 'Shift+Home', 'Control+x');
    await expect.poll(async () => (await copied()).text).toBe('Plain words stand here.');
    await expect.poll(file).toBe(VAULT['lore/Line ends.html'].replace('<p>Plain words stand here.</p>', '<p></p>'));
    // the tags a line opens with go with all of their words, and leave none of themselves behind
    const emptied = VAULT['lore/Line ends.html'].replace('<p>Plain words stand here.</p>', '<p></p>');
    for (const [words, left] of [['Bold starts', emptied.replace('<strong>Bold</strong> starts this one.', '')], ['Linked starts', emptied.replace('<strong>Bold</strong> starts this one.', '').replace('<a href="Wall.html">Linked</a> starts this one.', '')]]) {
      await keys(words, 'End', 'Shift+Home', 'Control+x');
      await expect.poll(file, `${words}, cut`).toBe(left);
    }
  });
});

import { test, expect } from '@playwright/test';
import { EDITOR, launchVault, note, onDisk, openNote, PAGE } from '../support/notes-vault.mjs';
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
  'lore/Sums.html': note('Sums', '<p>If 5 < 6 and <b>bold</b> then words here.</p>'),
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
      copyIn: (data) => app.evaluate(({ clipboard }, data) => clipboard.write(data), data),
      copied: () => app.evaluate(({ clipboard }) => ({ text: clipboard.readText(), html: clipboard.readHTML().replace(/^<meta[^>]*>/, '') })),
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
    await page.locator('#notes-list .hoard-tree-new').first().click();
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
  await using('Wall', async ({ page, file, copied, library, id }) => {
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
    // a comment is on the words, not on the signs beside them
    await dragOver(page, 'timber');
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await page.keyboard.type('Oak?');
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => readMarks(library, id).map((m) => m.anchor.exact)).toEqual(['timber']);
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

test('a comment marks its own words after a < typed as it is', async () => {
  await using('Sums', async ({ page, library, id }) => {
    await dragOver(page, 'words here');
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await page.keyboard.type('Which?');
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => readMarks(library, id).map((m) => m.anchor.exact)).toEqual(['words here']);
    await expect.poll(() => marked(page, 'hoard-pane-comment')).toEqual(['words here']);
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
    await page.keyboard.type(' [[Wal');
    await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.cm-tooltip-autocomplete')).toHaveCount(0);
    expect(await inText()).toBe(true);
    await page.keyboard.press('Escape');
    expect(await inText()).toBe(false);
  });
});

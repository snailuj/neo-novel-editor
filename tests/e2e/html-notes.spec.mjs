import { test, expect } from '@playwright/test';
import { LINES, PAGE, pageBeside, pageFile, readMarks, selectIn } from '../support/pane-page.mjs';

// An ordinary HTML note of a notes vault (lore/Harbour.html) in the page column. Rules: each
// block of the note is one line, drawn as what it is, its words those the main side counts;
// a link to another note opens the page at that address, not one of the same title; the
// note is typed in through its own editor (note-edit.spec.mjs), while a comment or a suggestion on it still lands on
// the right line; accepting a change to a block changes that block's bytes alone.

const note = (title, body) => `<!doctype html>\n<meta charset="utf-8">\n<title>${title}</title>\n<meta name="type" content="lore">\n<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;
const HARBOUR = note('Harbour', `<blockquote data-callout="librarian">An agent has contributed to this file.</blockquote>
<h2>The wall</h2>
<p>The wall is <strong>timber</strong>, by <a href="../projects/Tide.html">the tide works</a> and <a href="Nowhere.html">nowhere</a>.</p>
<ul>
<li>Boats
<ol>
<li>come in</li>
<li>go out</li>
</ol>
</li>
</ul>
<table>
<tr><th>Tide</th><th>Hour</th></tr>
</table>
<pre>kept  as
written</pre>`);
const extra = {
  'lore/Harbour.html': HARBOUR,
  'lore/Tide.html': note('Tide', '<p>The tide itself.</p>'),
  'projects/Tide.html': note('Tide', '<p>The works, not the tide.</p>'),
};
const open = (page, id) => page.evaluate((i) => window.hoard.wiki.pane.open(i), id);

test('a note is drawn block by block, its links go to their own addresses, and its lines are not typed in', async () => {
  const { fixture, page, library } = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra });
  try {
    await open(page, 'lore/Harbour.html');
    await expect(page.locator(LINES)).toHaveCount(10);
    const lines = await page.locator(LINES).evaluateAll((ps) => ps.map((p) => [[...p.classList].filter((c) => c !== 'hoard-wiki-line').join(' '), p.dataset.depth ?? '', p.dataset.n ?? '', p.textContent]));
    expect(lines).toEqual([
      ['wiki-h1', '', '', 'Harbour'], ['wiki-callout', '', '', 'An agent has contributed to this file.'], ['wiki-h2', '', '', 'The wall'],
      ['', '', '', 'The wall is timber, by the tide works and nowhere.'],
      ['wiki-li', '0', '', 'Boats'], ['wiki-li', '1', '1', 'come in'], ['wiki-li', '1', '2', 'go out'],
      ['wiki-table', '', '', 'Tide'], ['wiki-table', '', '', 'Hour'], ['wiki-code', '', '', 'kept  as\nwritten'],
    ]);
    await expect(page.locator(`${PAGE} .hoard-wiki-missing`)).toHaveText('nowhere');
    await expect(page.locator(PAGE)).not.toHaveAttribute('contenteditable', 'true');
    await expect(page.getByRole('button', { name: 'Edit this note' })).toBeVisible();
    if (process.env.NOTE_SHOT) await page.screenshot({ path: process.env.NOTE_SHOT });

    await page.locator(`${PAGE} .hoard-wiki-link`, { hasText: 'the tide works' }).click();
    await expect.poll(() => page.evaluate(() => window.hoard.wiki.pane.currentPage())).toBe('projects/Tide.html');
    expect(pageFile(library, 'lore/Harbour.html')).toBe(HARBOUR);

    // NEO's own page is still typed in
    await open(page, 'wiki/Vell.html');
    await expect(page.locator(PAGE)).toHaveAttribute('contenteditable', 'true');
  } finally {
    await fixture.close();
  }
});

test('a suggestion on a line of a list is reviewed and changes that line\'s bytes alone', async () => {
  const { fixture, page, library } = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra });
  try {
    await open(page, 'lore/Harbour.html');
    await expect(page.locator(LINES)).toHaveCount(10);
    await selectIn(page, 'go out');
    const suggest = page.locator('.hoard-pane-suggest');
    await expect(suggest).toBeVisible();
    await suggest.click({ force: true });
    await page.locator('#hoard-pane-suggest-text').fill('sail away');
    await page.locator('#hoard-pane-suggest-text').press('Enter');
    await expect.poll(() => readMarks(library, 'lore/Harbour.html').map((m) => [m.kind, m.state, m.anchor.exact])).toEqual([['substitution', 'accepted', 'go out']]);
    expect(pageFile(library, 'lore/Harbour.html')).toBe(HARBOUR.replace('<li>go out</li>', '<li>sail away</li>'));
    await expect(page.locator(LINES).nth(6)).toHaveText('sail away');
  } finally {
    await fixture.close();
  }
});

test('one changed block of a note keeps its inline tags and every other byte', async () => {
  const { fixture, page } = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra });
  try {
    const edit = (at, expected, text) => page.evaluate((a) => window.hoard.paneMarks.editPage(...a), [HARBOUR, at, expected, text]);
    expect(await edit({ pIdx: 3, off: 14, len: 4 }, 'mber', 'le')).toBe(HARBOUR.replace('timber', 'tile'));
    expect(await edit({ pIdx: 7, off: 0, len: 4 }, 'Tide', 'Ebb')).toBe(HARBOUR.replace('<th>Tide', '<th>Ebb'));
    expect(await edit({ pIdx: 7, off: 0, len: 4 }, 'Hour', 'Ebb')).toBeNull();
  } finally {
    await fixture.close();
  }
});

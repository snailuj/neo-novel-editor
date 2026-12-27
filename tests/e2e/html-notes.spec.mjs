import { test, expect } from '@playwright/test';
import { dragOver, NOTE, NOTE_LINES as LINES, PAGE, pageBeside, pageFile, readMarks } from '../support/pane-page.mjs';

// An ordinary HTML note of a notes vault (lore/Harbour.html) in the page column. Rules: each
// block of the note is one line, drawn as what it is, and its title is said once;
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

test('a note is drawn block by block, its links go to their own addresses, and it is ready to type in', async () => {
  const { fixture, page, library } = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra });
  try {
    await open(page, 'lore/Harbour.html');
    await expect(page.locator(LINES)).toHaveCount(10);
    await expect(page.locator('.hoard-wiki-title')).toHaveText('Harbour');
    const lines = await page.locator(LINES).evaluateAll((ps) => ps.map((p) => [
      p.localName === 'div' ? [...p.classList].filter((c) => !/^(cm|hne)-line$/.test(c)).join(' ') : p.localName,
      p.style.getPropertyValue('--hne-depth').trim(), p.dataset.number ?? '', p.dataset.callout ?? '', p.textContent]));
    expect(lines).toEqual([
      ['hoard-callout hne-blockquote hne-quote', '', '', 'librarian', 'An agent has contributed to this file.'], ['hne-h2', '', '', '', 'The wall'],
      ['hne-p', '', '', '', 'The wall is timber, by the tide works and nowhere.'],
      ['hne-li hne-item hne-bullet', '1', '', '', 'Boats'], ['hne-li hne-item hne-number', '2', '1', '', 'come in'], ['hne-li hne-item hne-number', '2', '2', '', 'go out'],
      ['th', '', '', '', 'Tide'], ['th', '', '', '', 'Hour'], ['hne-pre', '', '', '', 'kept  as'], ['hne-pre', '', '', '', 'written'],
    ]);
    await expect(page.locator(`${NOTE} .hne-link-missing`)).toHaveText('nowhere');
    await expect(page.locator(PAGE)).not.toHaveAttribute('contenteditable', 'true');
    await expect(page.locator(NOTE)).toHaveAttribute('contenteditable', 'true');
    if (process.env.NOTE_SHOT) await page.screenshot({ path: process.env.NOTE_SHOT });
    // the arrows go past a callout's label as past any line
    const caretLine = () => page.evaluate(() => getSelection().anchorNode.parentElement.closest('.cm-line').textContent);
    await page.locator(`${NOTE} .hne-h2`).click();
    await page.keyboard.press('ArrowUp');
    expect(await caretLine()).toBe('An agent has contributed to this file.');
    await page.keyboard.press('ArrowDown');
    expect(await caretLine()).toBe('The wall');

    await page.locator(`${NOTE} .hne-link`, { hasText: 'the tide works' }).click();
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
    await dragOver(page, 'go out');
    const suggest = page.locator('.hoard-pane-suggest');
    await expect(suggest).toBeVisible();
    await suggest.click({ force: true });
    await page.locator('#hoard-pane-suggest-text').fill('sail away');
    await page.locator('#hoard-pane-suggest-text').press('Enter');
    await expect.poll(() => readMarks(library, 'lore/Harbour.html').map((m) => [m.kind, m.state, m.anchor.exact])).toEqual([['substitution', 'accepted', 'go out']]);
    expect(pageFile(library, 'lore/Harbour.html')).toBe(HARBOUR.replace('<li>go out</li>', '<li>sail away</li>'));
    await expect(page.locator(LINES).nth(5)).toHaveText('sail away');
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

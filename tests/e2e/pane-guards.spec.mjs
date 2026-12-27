import { test, expect } from '@playwright/test';
import { LINES, PAGE, pageBeside, pageFile, selectIn } from '../support/pane-page.mjs';

// The images of no width that give the caret a place beside a link or an image at a line's
// edge (wiki/pane-caret.ts) are the pane's own: they stand only at such an edge, no other
// program is given one, and words composed there are the words the writer chose.

const PIECES = {
  'a web link': '<a href="https://example.com/">the web</a>',
  'a missing page': '<a href="Nowhere.html">the mole</a>',
  'an image': '<img src="x.png" alt="pic">',
};
const html = (inner) => `<p data-block="m1">pre</p><p data-block="b1">${inner}</p><p data-block="n1">post</p>`;
const NOTE = '<!doctype html>\n<html><head><title>N</title></head>\n<body>\n<p>See <a href="Harbour.html">the light</a></p>\n</body></html>\n';
const EXTRA = { 'wiki/Harbour.html': '<p data-block="x1">The harbour.</p>', 'wiki/Note.html': NOTE };
const GUARDS = `${LINES} .hoard-wiki-guard:not([hidden])`;

async function withPage(page1, run, { extra = {}, librarian = false } = {}) {
  const { fixture, page, library } = await pageBeside(page1, { extra: { ...EXTRA, ...extra }, librarian, tracked: false });
  const clip = () => fixture.app.evaluate(({ clipboard }) => ({ html: clipboard.readHTML(), text: clipboard.readText() }));
  const clear = () => fixture.app.evaluate(({ clipboard }) => clipboard.clear());
  const open = async (id) => {
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), id);
    await expect(page.locator('.hoard-wiki-title')).toHaveText(id.split('/').pop().replace('.html', ''));
    // whose the page is has been read; a note is never edited as a page is
    await expect(page.locator(PAGE)).toHaveAttribute('contenteditable', id === 'wiki/Note.html' ? 'false' : 'true');
  };
  try {
    await run({ page, clip, clear, file: (id) => pageFile(library, id), open });
  } finally {
    await fixture.close();
  }
}

/** The paragraphs from one to another selected whole. */
const selectLines = (page, from, to = from) => page.evaluate(([page, from, to]) => {
  const body = document.querySelector(page);
  body.focus();
  getSelection().setBaseAndExtent(body.children[from], 0, body.children[to], body.children[to].childNodes.length);
}, [PAGE, from, to]);

const bare = ({ html }) => ({ guards: html.includes('hoard-wiki-guard'), images: (html.match(/<img/g) ?? []).length });
const NONE = { guards: false, images: 0 };

const words = (page) => page.locator(LINES).allTextContents();

test('a page is drawn with a guard only at a line\'s edge, first of a session, after a note and after a page alike', async () => {
  const link = PIECES['a web link'];
  const page1 = `<p data-block="a1">aa ${link} bb</p><p data-block="b1">${link} bb</p><p data-block="c1">aa ${link}<br>bb</p><p data-block="d1">(${link})</p>`;
  await withPage(page1, async ({ page, open }) => {
    const shown = () => page.locator(LINES).evaluateAll((lines) => lines.map((line) => line.querySelectorAll('.hoard-wiki-guard:not([hidden])').length));
    expect(await shown()).toEqual([0, 1, 1, 0]);
    for (const before of ['wiki/Note.html', 'wiki/Harbour.html']) {
      await open(before);
      await open('wiki/Vell.html');
      await expect(page.locator(LINES)).toHaveCount(4);
      expect(await shown(), `after ${before}`).toEqual([0, 1, 1, 0]);
    }
  });
});

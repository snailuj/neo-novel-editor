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

// [what the input method shows in turn, how it ends, what is typed next, the words then]
const COMPOSED = [
  [['k', 'か', '漢'], 'taken', '', '漢'],
  [['´', 'é'], 'taken', 'x', 'éx'],
  [['é'], 'taken', 'x', 'éx'],
  [['k', 'か'], 'given up', 'q', 'q'],
];
const SPOTS = [['zz P', 'End', 'zz P_'], ['P zz', 'Home', '_P zz'], ['zz P<br>yy', 'End', 'zz P_<br>yy'], ['yy<br>P zz', 'Home', 'yy<br>_P zz']];

for (const [name, piece] of Object.entries(PIECES)) {
  test(`words composed beside ${name} at a line's edge are written once, as chosen`, async () => {
    const cases = SPOTS.flatMap(([inner, key, then]) => COMPOSED.map(([steps, end, next, got]) => ({ inner, key, steps, end, next, then: then.replace('_', got) })));
    const extra = Object.fromEntries(cases.map(({ inner }, i) => [`wiki/S${i}.html`, html(inner.replace('P', piece))]));
    await withPage(html('zz'), async ({ page, file, open }) => {
      const cdp = await page.context().newCDPSession(page);
      for (const [i, { key, steps, end, next }] of cases.entries()) {
        await open(`wiki/S${i}.html`);
        await selectIn(page, 'zz');
        await page.keyboard.press(key);
        for (const text of steps) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
        if (end === 'taken') await cdp.send('Input.insertText', { text: steps.at(-1) });
        else await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
        if (next) await page.keyboard.type(next);
      }
      await open('wiki/Harbour.html');
      await expect(page.locator(LINES)).toHaveText(['The harbour.']);
      const wrong = cases.flatMap(({ inner, steps, end, then }, i) => {
        const got = file(`wiki/S${i}.html`).replaceAll('&nbsp;', ' ');
        return got === html(then.replace('P', piece)) ? [] : [`${inner}, ${steps} ${end}: ${got}`];
      });
      expect(wrong).toEqual([]);
    }, { extra });
  });
}

test('words composed over the last beside an image and given up leave the caret its place there', async () => {
  const image = PIECES['an image'];
  await withPage(html(`${image}zz`), async ({ page, file, open }) => {
    const cdp = await page.context().newCDPSession(page);
    await selectIn(page, 'zz');
    for (const text of ['k', 'か', '']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    expect(await words(page)).toEqual(['pre', '', 'post']);
    await page.keyboard.press('Home');
    await page.keyboard.press('End');
    await page.keyboard.type('q');
    await open('wiki/Harbour.html');
    expect(file()).toBe(html(`${image}q`));
  });
});

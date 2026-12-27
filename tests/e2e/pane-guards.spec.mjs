import { test, expect } from '@playwright/test';
import { ADA, VAULT, launchVault, openNote } from '../support/notes-vault.mjs';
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

// [the paragraph, P the piece, and its words with P as the piece's]
const PLACES = [['zz P', 'zz P'], ['P zz', 'P zz'], ['P', 'P'], ['aa<br>P<br>zz', 'aa\nP\nzz']];

for (const [name, piece] of Object.entries(PIECES)) {
  const said = name === 'an image' ? '' : piece.replace(/<[^>]*>/g, '');

  test(`${name} at a line's edge is copied and cut with no guard, and its words as they stand`, async () => {
    await withPage(html('zz'), async ({ page, clip, clear, file, open }) => {
      for (const [i, [inner, text]] of PLACES.entries()) {
        await open(`wiki/S${i}.html`);
        expect(await page.locator(GUARDS).count()).toBeGreaterThan(0);
        const want = text.replace('P', said);
        for (const key of ['Control+c', 'Control+x']) {
          await clear();
          await selectLines(page, 1);
          await page.keyboard.press(key);
          const got = await clip();
          expect(bare(got), `${inner} ${key}`).toEqual(NONE);
          expect(got.html).toContain(said || 'data-alt="pic"');
          expect(got.text.replaceAll('\r', ''), `${inner} ${key}`).toBe(want);
        }
        // the cut is undone, and the caret then finds its place beside the piece
        await expect.poll(async () => (await words(page))[1]).toBe('');
        await page.keyboard.press('Control+z');
        await expect.poll(async () => (await words(page))[1]).toBe(want.replaceAll('\n', ''));
        await selectLines(page, 1);
        await page.keyboard.press('Control+c');
        await page.keyboard.press('End');
        await page.keyboard.type('q');
        await open('wiki/Harbour.html');
        await expect(page.locator(LINES)).toHaveText(['The harbour.']);
        expect(file(`wiki/S${i}.html`).replaceAll('&nbsp;', ' ')).toBe(html(`${inner.replace('P', piece)}q`));
      }
    }, { extra: Object.fromEntries(PLACES.map(([inner], i) => [`wiki/S${i}.html`, html(inner.replace('P', piece))])) });
  });
}

test('a key pressed before a copy is over finds the caret\'s place beside the piece, and a cut leaves its paragraph', async () => {
  const image = PIECES['an image'];
  await withPage(html(`zz ${image}`), async ({ page, file, open }) => {
    // on a page that is slow, a timer set by the copy comes after the next key
    await page.evaluate(() => {
      const soon = window.setTimeout;
      window.addEventListener('copy', () => { window.setTimeout = (run) => soon(run, 1000); }, true);
      window.addEventListener('copy', () => { window.setTimeout = soon; });
    });
    await selectLines(page, 1);
    await page.keyboard.press('Control+c');
    await page.keyboard.press('End');
    await page.keyboard.type('q');
    await open('wiki/Harbour.html');
    await expect(page.locator(LINES)).toHaveText(['The harbour.']);
    expect(file()).toBe(html(`zz ${image}q`));
    await open('wiki/Vell.html');
    await expect(page.locator(LINES)).toHaveCount(3);
    await selectLines(page, 1);
    await page.keyboard.press('Control+x');
    await page.keyboard.type('new');
    await open('wiki/Harbour.html');
    await expect(page.locator(LINES)).toHaveText(['The harbour.']);
    expect(file()).toBe(html('new'));
  });
});

test('words dragged from a page carry no guard, and the plain words as they stand', async () => {
  await withPage(html(`words here ${PIECES['a web link']}`), async ({ page }) => {
    await page.evaluate(() => {
      // takes any drag, as another program's window would
      window.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); }, true);
      window.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); window.__drop = { html: e.dataTransfer.getData('text/html'), text: e.dataTransfer.getData('text/plain') }; }, true);
    });
    /** What is dropped outside the pane when the selection is dragged by the point of `on`. */
    const dragged = async (on, x) => {
      await page.evaluate(() => { window.__drop = null; });
      const from = await on.boundingBox();
      await page.mouse.move(from.x + x, from.y + 7);
      await page.mouse.down();
      await page.mouse.move(from.x + x + 20, from.y + 12, { steps: 5 });
      await page.mouse.move(from.x - 300, from.y, { steps: 8 });
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => window.__drop?.text)).toContain('the web');
      return page.evaluate(() => window.__drop);
    };
    expect(await page.locator(GUARDS).count()).toBe(1);
    await selectLines(page, 1);
    const got = await dragged(page.locator(LINES).nth(1), 20);
    expect(got.text).toBe('words here the web');
    expect(bare(got)).toEqual(NONE);
    expect(got.html).toContain('the web');
    // a selection that starts at the title is dragged by the title, outside the page's body
    await page.evaluate((lines) => {
      document.activeElement?.blur();
      const last = document.querySelectorAll(lines)[1];
      getSelection().setBaseAndExtent(document.querySelector('.hoard-wiki-title'), 0, last, last.childNodes.length);
    }, LINES);
    const titled = await dragged(page.locator('.hoard-wiki-title'), 8);
    expect(titled.text).toMatch(/^Vell[\s\S]*words here the web$/);
    expect(bare(titled)).toEqual(NONE);
    expect(titled.html).toContain('the web');
  });
});

test('a copy that takes in the title above the page carries no guard, and nor does one of a page that takes suggestions', async () => {
  for (const librarian of [false, true]) {
    await withPage(html(`zz ${PIECES['a web link']}`), async ({ page, clip }) => {
      expect(await page.locator(GUARDS).count()).toBe(1);
      await page.evaluate((lines) => {
        document.activeElement?.blur();
        const last = document.querySelectorAll(lines)[2];
        getSelection().setBaseAndExtent(document.querySelector('.hoard-wiki-title'), 0, last, last.childNodes.length);
      }, LINES);
      await page.keyboard.press('Control+c');
      const got = await clip();
      expect(got.text).toContain('zz the web');
      expect(bare(got)).toEqual(NONE);
      expect(await page.locator(GUARDS).count()).toBe(1);
    }, { librarian });
  }
});

test('a copy on the Notes screen, with no book open, carries no guard', async () => {
  const vault = await launchVault({ notes: { ...VAULT, [ADA]: html(`words here ${PIECES['a web link']}`) } });
  try {
    const { app, page } = vault;
    await openNote(page, 'Ada Vell', 'Wiki');
    await expect(page.locator(PAGE)).toHaveAttribute('contenteditable', 'true');
    expect(await page.locator(GUARDS).count()).toBe(1);
    await app.evaluate(({ clipboard }) => clipboard.clear());
    await selectLines(page, 1);
    await page.keyboard.press('Control+c');
    const got = await app.evaluate(({ clipboard }) => ({ html: clipboard.readHTML(), text: clipboard.readText() }));
    expect(got.text).toBe('words here the web');
    expect(bare(got)).toEqual(NONE);
    expect(got.html).toContain('the web');
    expect(await page.locator(GUARDS).count()).toBe(1);
  } finally {
    await vault.fixture.close();
  }
});

test('a copy in an HTML note, read or edited, changes nothing the pane shows', async () => {
  for (const edited of [false, true]) {
    await withPage(html('zz'), async ({ page, clip, open }) => {
      await open('wiki/Note.html');
      if (edited) {
        await page.getByRole('button', { name: 'Edit this note' }).click();
        await page.locator('.hoard-note-editor .cm-content').click();
        await page.keyboard.press('Control+a');
      } else {
        await expect(page.locator(LINES).filter({ hasText: 'the light' })).toBeVisible();
        await page.evaluate((body) => getSelection().selectAllChildren(document.querySelector(body)), PAGE);
      }
      await page.evaluate((body) => {
        window.__changes = [];
        new MutationObserver((all) => window.__changes.push(...all.map((m) => m.type)))
          .observe(document.querySelector(body), { childList: true, subtree: true, attributes: true });
      }, PAGE);
      await page.keyboard.press('Control+c');
      await expect.poll(async () => (await clip()).text).toContain('the light');
      await page.waitForTimeout(100);
      expect(await page.evaluate(() => window.__changes)).toEqual([]);
      expect(await page.locator('.hoard-wiki-guard').count()).toBe(0);
    });
  }
});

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

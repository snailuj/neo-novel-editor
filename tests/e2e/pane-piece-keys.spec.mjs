import { test, expect } from '@playwright/test';
import { readClipboard } from '../support/launch.mjs';
import { LINES, pageBeside, pageFile } from '../support/pane-page.mjs';

// Rule, one sentence for every path: a locked piece (a link, an image) is one letter to the
// caret, so a key or a click puts it on the side it came from or was sent to, and what is
// pressed next does there what it does beside a letter.

const PIECES = {
  'a note link': '<a href="Harbour.html">the light</a>',
  'a web link': '<a href="https://example.com/">the web</a>',
  'a missing page': '<a href="Nowhere.html">the mole</a>',
  'a typed link to a missing page': '[[Nowhere]]',
  'an image': '<img src="x.png" alt="pic">',
};
const EXTRA = { 'wiki/Harbour.html': '<p data-block="x1">The harbour.</p>' };
const page1 = (inner) => `<p data-block="m1">pre</p><p data-block="b1">${inner}</p><p data-block="n1">post</p>`;
const up = (inner) => `<p data-block="m1" data-alias="b1">pre${inner}</p><p data-block="n1">post</p>`;
const down = (inner) => `<p data-block="m1">pre</p><p data-block="b1" data-alias="n1">${inner}post</p>`;
const NEW = '</p><p data-block="new">';

// P is the piece. [paragraph, words the caret starts after, keys, the paragraph then]: a
// key of one letter is typed; `left` and `right` are clicks on that half of the piece.
const CASES = [
  // at the start of a paragraph
  ['P xx', 'xx', 'Home q', 'qP xx'],
  ['P xx', 'xx', 'Home Backspace', up('P xx')],
  ['P xx', 'xx', 'Home Delete', ' xx'],
  ['P xx', 'xx', 'Home ArrowRight q', 'Pq xx'],
  ['P xx', 'xx', 'Home ArrowRight Backspace', ' xx'],
  ['P xx', 'xx', 'Home ArrowRight ArrowLeft q', 'qP xx'],
  ['P xx', 'xx', 'Home ArrowRight ArrowLeft Backspace', up('P xx')],
  ['P xx', 'xx', 'Home Shift+ArrowRight q', 'q xx'],
  ['P xx', 'xx', 'Shift+Home q', 'q'],
  ['P xx', 'xx', 'ArrowLeft ArrowLeft ArrowLeft ArrowLeft q', 'qP xx'],
  ['P xx', 'xx', 'ArrowLeft ArrowLeft ArrowLeft q', 'Pq xx'],
  ['P xx', 'xx', 'ArrowLeft ArrowLeft ArrowLeft Shift+ArrowLeft q', 'q xx'],
  ['P xx', 'pre', 'ArrowRight q', 'qP xx'],
  ['P xx', 'pre', 'ArrowRight ArrowRight q', 'Pq xx'],
  ['P xx', 'pre', 'Delete', up('P xx')],
  ['<b>P</b> xx', 'xx', 'Home Backspace', up('<b>P</b> xx')],
  ['<b>P</b> xx', 'xx', 'Home Delete', ' xx'],
  ['P xx', 'xx', 'Home Delete ArrowRight q', ' qxx'],
  // in the middle
  ['aaP xx', 'xx', 'Home ArrowRight ArrowRight q', 'aaqP xx'],
  ['aaP xx', 'xx', 'Home ArrowRight ArrowRight ArrowRight q', 'aaPq xx'],
  ['aaP xx', 'xx', 'Home ArrowRight ArrowRight Backspace', 'aP xx'],
  ['aaP xx', 'xx', 'Home ArrowRight ArrowRight Delete', 'aa xx'],
  ['aaP xx', 'xx', 'Home ArrowRight ArrowRight Shift+ArrowRight Delete', 'aa xx'],
  ['aaP xx', 'xx', 'ArrowLeft ArrowLeft ArrowLeft Backspace', 'aa xx'],
  ['aaP xx', 'xx', 'ArrowLeft ArrowLeft ArrowLeft Delete', 'aaPxx'],
  ['aaP xx', 'xx', 'ArrowLeft ArrowLeft ArrowLeft ArrowLeft q', 'aaqP xx'],
  // at the end
  ['aa P', 'aa', 'End q', 'aa Pq'],
  ['aa P', 'aa', 'End Backspace', 'aa&nbsp;'],
  ['aa P', 'aa', 'End Delete', down('aa P')],
  ['aa P', 'aa', 'End ArrowLeft q', 'aa qP'],
  ['aa P', 'aa', 'End ArrowLeft Delete', 'aa&nbsp;'],
  ['aa P', 'aa', 'End ArrowLeft ArrowRight Delete', down('aa P')],
  ['aa P', 'aa', 'End Shift+ArrowLeft q', 'aa q'],
  ['aa P', 'aa', 'Shift+End q', 'aaq'],
  ['aa P', 'aa', 'End Enter q', `aa P${NEW}q`],
  ['aa P', 'aa', 'End Home q', 'qaa P'],
  // alone in a paragraph
  ['P', 'pre', 'ArrowRight q', 'qP'],
  ['P', 'pre', 'ArrowRight End q', 'Pq'],
  ['P', 'pre', 'ArrowRight End Home q', 'qP'],
  ['P', 'pre', 'ArrowRight End Home Backspace', up('P')],
  ['P', 'pre', 'ArrowRight Home End Delete', down('P')],
  ['P', 'pre', 'ArrowRight End Backspace q', 'q'],
  ['P', 'pre', 'ArrowRight Home Delete q', 'q'],
  ['P', 'pre', 'ArrowRight Home Shift+End q', 'q'],
  ['P', 'pre', 'ArrowRight End Shift+Home q', 'q'],
  // two together
  ['PP xx', 'xx', 'Home ArrowRight q', 'PqP xx'],
  ['PP xx', 'xx', 'Home ArrowRight Backspace', 'P xx'],
  ['aa PP', 'aa', 'End ArrowLeft q', 'aa PqP'],
  // beside a break, on the first line and later ones
  ['aa P<br>cc', 'aa', 'End q', 'aa Pq<br>cc'],
  ['aa P<br>cc', 'aa', 'End Backspace', 'aa&nbsp;<br>cc'],
  ['aa P<br>cc', 'aa', 'End Delete', 'aa Pcc'],
  ['aa P<br>cc', 'cc', 'Home Backspace', 'aa Pcc'],
  ['aa P<br>cc', 'cc', 'Home ArrowLeft q', 'aa Pq<br>cc'],
  ['P aa<br>cc', 'aa', 'Home Backspace', up('P aa<br>cc')],
  ['aa<br>P cc', 'cc', 'Home q', 'aa<br>qP cc'],
  ['aa<br>P cc', 'cc', 'Home Backspace', 'aaP cc'],
  ['aa<br>P cc', 'cc', 'Home Delete', 'aa<br> cc'],
  ['aa<br>P cc', 'cc', 'Shift+Home q', 'aa<br>q'],
  ['aa<br>P cc', 'aa', 'Delete', 'aaP cc'],
  ['aa<br>P cc', 'aa', 'ArrowRight q', 'aa<br>qP cc'],
  ['aa<br>P cc', 'cc', 'Home ArrowLeft q', 'aaq<br>P cc'],
  ['aa<br>P<br>cc', 'cc', 'ArrowUp Home q', 'aa<br>qP<br>cc'],
  ['aa<br>P<br>cc', 'cc', 'ArrowUp End q', 'aa<br>Pq<br>cc'],
  ['aa<br>P<br>cc', 'cc', 'ArrowUp Home Backspace', 'aaP<br>cc'],
  ['aa<br>P<br>cc', 'cc', 'ArrowUp End Delete', 'aa<br>Pcc'],
  ['aa<br>P<br>cc', 'cc', 'ArrowUp End Shift+Home q', 'aa<br>q<br>cc'],
  ['aa<br>bb P', 'bb', 'End q', 'aa<br>bb Pq'],
  ['aa<br>bb P', 'bb', 'End Delete', down('aa<br>bb P')],
  ['aa<br>P<br>cc', 'cc', 'ArrowUp q', 'aa<br>qP<br>cc'],
  // clicks
  ['P xx', 'xx', 'left q', 'qP xx'],
  ['P xx', 'xx', 'left Backspace', up('P xx')],
  ['P xx', 'xx', 'right q', 'Pq xx'],
  ['P xx', 'xx', 'right Backspace', ' xx'],
  ['aa P', 'aa', 'left q', 'aa qP'],
  ['aa P', 'aa', 'right q', 'aa Pq'],
  ['aa<br>P<br>cc', 'aa', 'left q', 'aa<br>qP<br>cc'],
  ['aa<br>P<br>cc', 'aa', 'right q', 'aa<br>Pq<br>cc'],
];

async function press(page, steps) {
  for (const step of steps.split(' ')) {
    if (step === 'left' || step === 'right') {
      const box = await page.locator(`${LINES} [contenteditable="false"]`).first().boundingBox();
      await page.mouse.click(box.x + (step === 'left' ? 0.2 : 0.8) * box.width, box.y + box.height / 2);
    } else if (step.length === 1) await page.keyboard.type(step);
    else await page.keyboard.press(step);
  }
}

/** Each case's keys pressed on a page of its own, and check run on what each page's file then holds. */
async function pressed(cases, piece, check, end = async () => {}) {
  const files = Object.fromEntries(cases.map(([inner], i) => [`wiki/S${i}.html`, page1(inner.replaceAll('P', piece))]));
  const { fixture, page, library } = await pageBeside(page1('zz'), { extra: { ...EXTRA, ...files }, tracked: false });
  try {
    for (const [i, [, words, steps]] of cases.entries()) {
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), `wiki/S${i}.html`);
      await expect(page.locator('.hoard-wiki-title')).toHaveText(`S${i}`);
      await expect(page.locator('.hoard-wiki-page')).toHaveAttribute('contenteditable', 'true');
      await page.evaluate((words) => {
        const walk = document.createTreeWalker(document.querySelector('.hoard-wiki-page'), NodeFilter.SHOW_TEXT);
        while (!walk.nextNode().data.includes(words));
        walk.root.focus();
        getSelection().collapse(walk.currentNode, walk.currentNode.data.indexOf(words) + words.length);
      }, words);
      await press(page, steps);
      await end(page);
    }
    // leaving a page saves it
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Harbour.html'));
    await expect(page.locator(LINES)).toHaveText(['The harbour.']);
    check(cases.map((_, i) => pageFile(library, `wiki/S${i}.html`)));
  } finally {
    await fixture.close();
  }
}

// a space at a line's edge may be written as one that holds
const plain = (html) => html.replace(/data-block="[0-9a-f]{6}"/, 'data-block="new"').replaceAll('&nbsp;', ' ');
/** The cases whose page is not as wanted, each with what it holds. */
const wrong = (cases, got, want) => cases.flatMap(([inner, words, steps], i) => (got[i] === want(i) ? [] : [`${inner}, after ${words}: ${steps}: ${got[i]}, not ${want(i)}`]));
const wanted = (then) => plain(then.startsWith('<p') ? then : page1(then));

for (const [name, piece] of Object.entries(PIECES)) {
  // a click on a link to a page there is opens that page
  const cases = CASES.filter(([, , steps]) => name !== 'a note link' || !/left|right/.test(steps));

  test(`${name} is one letter to the caret, at the start, middle and end of a paragraph, alone and beside a break`, async () => {
    await pressed(cases, piece, (files) => {
      expect(wrong(cases, files.map((html) => plain(html).replaceAll(piece, 'P')), (i) => {
        const [inner, , , then] = cases[i];
        // a paragraph with no words gives up its id to those joined into it, an image or not
        return name === 'an image' && inner === 'P' ? wanted(then).replace('data-block="b1" data-alias="n1"', 'data-block="n1" data-alias="b1"') : wanted(then);
      })).toEqual([]);
    });
  });
}

test('undo then redo beside a piece brings back the page as it was, then the words as they were left', async () => {
  const piece = PIECES['a web link'];
  // moves alone leave nothing to undo
  const cases = CASES.filter(([inner, , , then]) => then !== inner);
  const text = (page) => page.evaluate(() => [...document.querySelectorAll('.hoard-wiki-page > p')].map((p) => p.innerHTML.replace(/<img[^>]*>/g, '').replaceAll('&nbsp;', ' ')).join('|'));
  const undone = [];
  await pressed(cases, piece, (files) => {
    expect(undone).toEqual(cases.map(() => 'back'));
    expect(wrong(cases, files.map((html) => plain(html).replaceAll(piece, 'P')), (i) => wanted(cases[i][3]))).toEqual([]);
  }, async (page) => {
    const left = await text(page);
    let undos = 0;
    let now = left;
    for (let was = ''; was !== now && undos < 9; undos++) {
      was = now;
      await page.keyboard.press('Control+z');
      now = await text(page);
    }
    for (let i = 0; i < undos; i++) await page.keyboard.press('Control+Shift+z');
    undone.push(now !== left && await text(page) === left ? 'back' : `${left} undone to ${now}, redone to ${await text(page)}`);
  });
});

// Nothing shows where a comment stands, so the keys do there what they do without it.
const UNSEEN = [
  ['Pxx', 'xx', 'Home q', 'qxx'],
  ['Pxx', 'xx', 'Home Backspace', up('xx')],
  ['Pxx', 'xx', 'Home Delete', 'x'],
  ['Pxx', 'pre', 'ArrowRight ArrowRight q', 'xqx'],
  ['aaPxx', 'xx', 'ArrowLeft ArrowLeft ArrowLeft q', 'aqaxx'],
  ['aaPxx', 'aa', 'ArrowRight q', 'aaxqx'],
  ['aaPxx', 'aa', 'Delete', 'aax'],
  ['aaP', 'aa', 'Home End q', 'aaq'],
  ['aaP', 'aa', 'Home End Backspace', 'a'],
  ['aaP', 'aa', 'Home End Delete', down('aa')],
  ['P', 'pre', 'ArrowRight q', 'q'],
  ['P', 'pre', 'ArrowRight Backspace', '<p data-block="m1" data-alias="b1">pre</p><p data-block="n1">post</p>'],
  ['aaP<br>cc', 'aa', 'Home End q', 'aaq<br>cc'],
  ['aaP<br>cc', 'cc', 'Home Backspace', 'aacc'],
  ['aa<br>Pcc', 'cc', 'Home q', 'aa<br>qcc'],
  ['aa<br>Pcc', 'cc', 'Home Backspace', 'aacc'],
  ['aa<br>Pcc', 'aa', 'Delete', 'aacc'],
  ['aa<br>P<br>cc', 'cc', 'ArrowUp q', 'aa<br>q<br>cc'],
  ['aa<br>P<br>cc', 'cc', 'ArrowUp Backspace', 'aa<br>cc'],
];

test('a comment, which nothing shows, changes no key\'s effect on the words, wherever it stands', async () => {
  const piece = '<!-- a note -->';
  await pressed(UNSEEN, piece, (files) => {
    expect(wrong(UNSEEN, files.map((html) => plain(html).replace(piece, '')), (i) => wanted(UNSEEN[i][3]))).toEqual([]);
  });
});

test('words selected in a link to a missing page are copied as selected, and the page stays as it is', async () => {
  const html = page1(`${PIECES['a missing page']} xx`);
  const { fixture, page, library } = await pageBeside(html, { tracked: false });
  try {
    const link = page.locator(`${LINES} .hoard-wiki-missing`);
    const box = await link.boundingBox();
    await page.mouse.dblclick(box.x + 6, box.y + box.height / 2);
    await page.keyboard.press('Control+c');
    expect((await readClipboard(fixture.app)).text).toBe('the');
    expect(pageFile(library)).toBe(html);
  } finally {
    await fixture.close();
  }
});

test('a page read again leaves the caret on the side of the link it was on', async () => {
  const link = PIECES['a web link'];
  const cases = [[`${link} xx`, 'Home', `q${link} xx`], [`aa ${link}`, 'End', `aa ${link}q`]];
  for (const [inner, key, want] of cases) {
    const { fixture, page, library } = await pageBeside(page1(inner), { tracked: false });
    try {
      await page.evaluate(() => {
        document.querySelector('.hoard-wiki-page').focus();
        const words = [...document.querySelectorAll('.hoard-wiki-page > p')[1].childNodes].find((node) => node.nodeType === 3);
        getSelection().collapse(words, 1);
      });
      await page.keyboard.press(key);
      await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Vell.html'));
      await page.keyboard.type('q');
      await expect.poll(() => pageFile(library)).toBe(page1(want));
    } finally {
      await fixture.close();
    }
  }
});

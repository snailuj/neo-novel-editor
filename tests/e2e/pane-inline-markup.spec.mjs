import { test, expect } from '@playwright/test';
import { caretAt, LINES, pageBeside, pageFile, selectIn } from '../support/pane-page.mjs';

// Rule, one sentence for every path: typing in a paragraph of a page in the pane changes
// the words typed and nothing else in it, so every piece of inline markup the paragraph had
// is in the file afterwards, byte for byte where it was not touched.

const LINK = '<a href="Harbour.html">the harbour light</a>';
const SPAN = '<span class="place" data-x="1">at dawn</span>';
const B0 = '<p class="wiki-h1" data-block="h1">Vell</p>';
const WORDS = `Ada keeps ${LINK} and<br>rows ${SPAN} to H<sub>2</sub>O, x<sup class="n">2</sup> <mark>marked</mark> <small>small</small> <em lang="fr">bonsoir</em> end.`;
const B1 = `<p data-block="b1">${WORDS}</p>`;
const B2 = '<p data-block="b2">Then <b class="k">the keeper</b><br>sleeps in <a href="Harbour.html">the loft</a>.</p>';
const EXTRA = { 'wiki/Harbour.html': '<p data-block="x1">The harbour.</p>' };

async function withPane(fn, html = B0 + B1 + B2, options = {}) {
  const { fixture, page, library } = await pageBeside(html, { extra: EXTRA, ...options });
  try {
    await fn({
      page, library,
      file: () => pageFile(library),
      caret: (words, at) => caretAt(page, words, at),
      select: (words) => selectIn(page, words),
    });
  } finally {
    await fixture.close();
  }
}

test('one letter typed at a paragraph\'s end keeps every tag in it', async () => {
  await withPane(async ({ page, file, caret }) => {
    await caret(' end.', 'end');
    await page.keyboard.type('X');
    await expect.poll(() => file()).toBe(B0 + `<p data-block="b1">${WORDS}X</p>` + B2);
  });
});

test('typing before, inside, after and between marked-up words, and Backspace into them, changes only those words', async () => {
  await withPane(async ({ page, file, caret }) => {
    await caret('Ada keeps ', 'start');
    await page.keyboard.type('So ');
    await caret('at ');
    await page.keyboard.type('the ');
    // between a <sub> and a <sup>
    await caret(', x', 'end');
    await page.keyboard.type('!');
    await caret('marked');
    await page.keyboard.press('Backspace');
    await caret('bon');
    await page.keyboard.type('n');
    await caret(' end.', 'end');
    await page.keyboard.type(' Z');
    const want = `So Ada keeps ${LINK} and<br>rows <span class="place" data-x="1">at the dawn</span> to H<sub>2</sub>O, x!<sup class="n">2</sup> <mark>marke</mark> <small>small</small> <em lang="fr">bonnsoir</em> end. Z`;
    await expect.poll(() => file()).toBe(B0 + `<p data-block="b1">${want}</p>` + B2);
    // the break shows, the words after it starting a line lower, and a click on the link goes where it did
    const tops = await page.locator(LINES).nth(1).evaluate((line) => ['Ada keeps', 'rows '].map((words) => {
      const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        if (!node.textContent.includes(words)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects()[0].top;
      }
      return null;
    }));
    expect(tops[1]).toBeGreaterThan(tops[0] + 5);
    await page.locator(`${LINES} .hoard-wiki-link`, { hasText: 'the harbour light' }).click();
    await expect(page.locator(LINES)).toHaveText(['The harbour.']);
  });
});

test('Enter in marked-up words leaves the markup on both halves, undo mends it, and a join keeps both paragraphs\' markup', async () => {
  await withPane(async ({ page, file, caret }) => {
    await caret('at');
    await page.keyboard.press('Enter');
    const [head, tail] = [`Ada keeps ${LINK} and<br>rows <span class="place" data-x="1">at</span>`, `<span class="place" data-x="1"> dawn</span>${WORDS.split(SPAN)[1]}`];
    await expect.poll(() => file().replace(/data-block="[0-9a-f]{6}"/, 'data-block="new"'))
      .toBe(B0 + `<p data-block="b1">${head}</p><p data-block="new">${tail}</p>` + B2);
    await page.keyboard.press('Control+z');
    await expect.poll(() => file()).toBe(B0 + B1 + B2);

    await caret('Then ', 'start');
    await page.keyboard.press('Backspace');
    const joined = WORDS + B2.slice('<p data-block="b2">'.length, -4);
    await expect.poll(() => file()).toBe(B0 + `<p data-block="b1" data-alias="b2">${joined}</p>`);
  });
});

test('deleting all the words of a link or of a span takes it, and undo brings it back', async () => {
  await withPane(async ({ page, file, caret, select }) => {
    // the link is one piece: Backspace after it takes it whole
    await caret(' and', 'start');
    await page.keyboard.press('Backspace');
    await expect.poll(() => file()).toBe(B0 + `<p data-block="b1">${WORDS.replace(LINK, '')}</p>` + B2);
    await page.keyboard.press('Control+z');
    await expect.poll(() => file()).toBe(B0 + B1 + B2);
    await select('at dawn');
    await page.keyboard.press('Delete');
    await expect.poll(() => file()).toBe(B0 + `<p data-block="b1">${WORDS.replace(SPAN, '')}</p>` + B2);
  });
});

test('breaks at a paragraph\'s end, doubled and alone are kept, and typing into an empty paragraph leaves none behind', async () => {
  const html = '<p data-block="b1">one<br></p><p data-block="b2">two<br><br>three</p><p data-block="b3"><br></p><p data-block="b4"><br>four</p>';
  await withPane(async ({ page, file, caret }) => {
    await caret('one', 'end');
    await page.keyboard.type('!');
    await caret('three', 'end');
    await page.keyboard.type('!');
    await page.locator(LINES).nth(2).click();
    await page.keyboard.type('new');
    await caret('four', 'end');
    await page.keyboard.type('!');
    await expect.poll(() => file()).toBe('<p data-block="b1">one!<br></p><p data-block="b2">two<br><br>three!</p><p data-block="b3">new</p><p data-block="b4"><br>four!</p>');
    // Enter after a paragraph's last words makes an empty one, its break the engine's own
    await caret('four!', 'end');
    await page.keyboard.press('Enter');
    await expect.poll(() => file().replace(/data-block="[0-9a-f]{6}"/, 'data-block="new"')).toContain('<br>four!</p><p data-block="new"><br></p>');
  }, html);
});

// What could run or load stays in the file and does neither in the pane.
const UNSAFE = [
  '<span onclick="window.__ran=1" style="color: red">hot</span>',
  '<a href="javascript:window.__ran=2">bad</a>',
  '<script>window.__ran=3 < 4 && 5</script>',
  '<!-- a note -->',
  '<span id="anchor"></span>',
  '<img src="x.png" onerror="window.__ran=4">',
  '<BR/>',
  "<span class='odd'>odd</span>",
  '<b onmouseover="window.__ran=5">bold</b>',
  '<iframe src="javascript:window.__ran=6"></iframe>',
  '<svg onload="window.__ran=7"><circle r="1"/></svg>',
];

test('script, event attributes, style and javascript links are inert in the pane and kept in the file', async () => {
  const words = `one ${UNSAFE.join(' two ')} last`;
  await withPane(async ({ page, file, caret }) => {
    expect(await page.locator(LINES).evaluateAll((lines) => lines.flatMap((line) => [...line.querySelectorAll('*')]
      .filter((e) => /^(?:script|a|img|iframe|svg|circle|style)$/i.test(e.localName) || [...e.attributes].some((a) => a.name.startsWith('on') || a.name === 'style' || a.name === 'href' || a.name === 'src'))
      .map((e) => e.outerHTML)))).toEqual([]);
    await page.getByText('hot', { exact: true }).click({ force: true });
    await page.getByText('bad', { exact: true }).click({ force: true });
    await page.getByText('bold', { exact: true }).hover();
    await caret(' last', 'end');
    await page.keyboard.type('!');
    await expect.poll(() => file()).toBe(`<p data-block="b1">${words}!</p>`);
    expect(await page.evaluate(() => window.__ran)).toBeUndefined();
  }, `<p data-block="b1">${words}</p>`);
});

test('a suggestion accepted on the librarian\'s page changes its words and keeps every tag as written', async () => {
  const odd = "Ada<br/>rows <span class='place'>at dawn</span> in the <a href='Harbour.html'>harbour</a> to the west.";
  await withPane(async ({ page, file, select }) => {
    await select('west');
    await page.locator('.hoard-pane-suggest').click({ force: true });
    await page.locator('#hoard-pane-suggest-text').fill('east');
    await page.locator('#hoard-pane-suggest-text').press('Enter');
    await expect.poll(() => file()).toBe(`<p class='x' data-block="b1">${odd.replace('west', 'east')}</p>`);
  }, `<p class='x' data-block="b1">${odd}</p>`, { librarian: true });
});

// The engine takes formatting off a tag with attributes by making it a plain span.
test('Ctrl+B and Ctrl+I take bold and italic off a tag written with attributes, as off a plain one', async () => {
  await withPane(async ({ page, file, select }) => {
    await select('keeper');
    await page.keyboard.press('Control+b');
    await select('bonsoir');
    await page.keyboard.press('Control+i');
    await expect.poll(() => file()).toBe('<p data-block="b1">the keeper<b class="k"> bold</b>, bonsoir <span class="s">here</span></p>');
  }, '<p data-block="b1">the <b class="k">keeper bold</b>, <i lang="fr">bonsoir</i> <span class="s">here</span></p>');
});

// The engine carries an empty copy of the tag at the caret into the new paragraph.
test('words typed in the paragraph Enter makes after marked-up words are not put in their tag unseen', async () => {
  await withPane(async ({ page, file, caret }) => {
    await caret('two', 'end');
    await page.keyboard.press('Enter');
    await page.keyboard.type('after');
    await expect.poll(() => file().replace(/data-block="[0-9a-f]{6}"/, 'data-block="new"'))
      .toBe('<p data-block="a">one <sup class="n">two</sup></p><p data-block="new">after</p>');
  }, '<p data-block="a">one <sup class="n">two</sup></p>');
});

test('Enter just before a line break, or just after one, writes no break of the engine\'s own beside it', async () => {
  const made = (file) => file().replace(/data-block="(?!a")[0-9a-f]{6}"/, 'data-block="new"');
  for (const [words, at, want] of [
    ['three', 'end', '<p data-block="a">three</p><p data-block="new"><br/>four</p>'],
    ['four', 'start', '<p data-block="a">three<br/></p><p data-block="new">four</p>'],
  ]) {
    await withPane(async ({ page, file, caret }) => {
      await caret(words, at);
      await page.keyboard.press('Enter');
      await expect.poll(() => made(file)).toBe(want);
    }, '<p data-block="a">three<br/>four</p>');
  }
});

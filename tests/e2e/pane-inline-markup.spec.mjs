import { test, expect } from '@playwright/test';
import { writeClipboard } from '../support/launch.mjs';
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
      fixture, page, library,
      file: () => pageFile(library),
      caret: (words, at) => caretAt(page, words, at),
      select: (words) => selectIn(page, words),
    });
  } finally {
    await fixture.close();
  }
}

/** Each page shown in turn in one window, and fn run on it. */
async function onEachPage(pages, fn) {
  const extra = { ...EXTRA, ...Object.fromEntries(pages.map((html, i) => [`wiki/S${i}.html`, html])) };
  await withPane(async ({ page, library, caret }) => {
    for (const i of pages.keys()) {
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), `wiki/S${i}.html`);
      // whose the page is has been read, so typing is an edit
      await expect(page.locator('.hoard-wiki-title')).toHaveText(`S${i}`);
      await expect(page.locator('.hoard-wiki-page')).toHaveAttribute('contenteditable', 'true');
      await fn({ page, caret, file: () => pageFile(library, `wiki/S${i}.html`) }, i);
    }
  }, B1, { extra, tracked: false });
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
    expect(await page.locator(LINES).evaluateAll((lines) => lines.flatMap((line) => [...line.querySelectorAll(':not(img.hoard-wiki-guard:not([src]))')]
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

test('a suggestion accepted on the librarian\'s page changes the word after a break and keeps the break and every tag', async () => {
  const words = 'Ada<br>rows <span class="place">at dawn</span> in the <a href="Harbour.html">harbour</a>.';
  await withPane(async ({ page, file, select }) => {
    await select('rows');
    await page.locator('.hoard-pane-suggest').click({ force: true });
    await page.locator('#hoard-pane-suggest-text').fill('sails');
    await page.locator('#hoard-pane-suggest-text').press('Enter');
    await expect.poll(() => file()).toBe(`<p data-block="b1">${words.replace('rows', 'sails')}</p>`);
  }, `<p data-block="b1">${words}</p>`, { librarian: true });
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

// ---- the keys that move and select -----------------------------------------------------
// Rule: the caret goes through a paragraph's lines as through any text's, one line at a
// time and to that line's ends, whatever stands on them.

const ABOVE = '<p data-block="m1">pre one</p><p data-block="m2">pre two</p>';
const BELOW = '<p data-block="n1">post one</p><p data-block="n2">post two</p>';
const LIGHT = '<a href="Harbour.html">light</a>';
const between = (inner) => `${ABOVE}<p data-block="b1">${inner}</p>${BELOW}`;
// each paragraph as its lines, the breaks between them being the file's
const SHAPES = [
  ['aa bb', 'cc dd'], ['aa bb', '', 'cc dd'], ['aa bb', '', '', 'cc dd'], ['', 'aa bb'],
  ['aa bb', LIGHT, 'cc dd'], ['aa bb', LIGHT, LIGHT, 'cc dd'], ['aa bb', '[[Harbour]]', 'cc dd'],
  ['aa bb', '<a href="https://example.com/">web</a>', 'cc dd'], ['aa bb', '<img src="x.png" alt="pic">', 'cc dd'],
  ['aa bb', '<sup class="n">1</sup>', 'cc dd'], ['aa <mark>bb</mark>', '<!-- c -->cc', '<span id="x"></span>dd'],
];
const PLACE = () => {
  const sel = getSelection();
  const line = (sel.focusNode.closest ? sel.focusNode : sel.focusNode.parentElement).closest('p');
  const before = document.createRange();
  before.setStart(line, 0);
  before.setEnd(sel.focusNode, sel.focusOffset);
  return `${line.dataset.block}:${before.cloneContents().querySelectorAll('br').length}`;
};

test('Down and Up stop on every line of a paragraph with breaks, links and unseen pieces, once and in order', async () => {
  await onEachPage(SHAPES.map((lines) => between(lines.join('<br>'))), async ({ page, caret }, n) => {
    const lines = SHAPES[n];
    const want = ['m2:0', ...lines.map((_, i) => `b1:${i}`), 'n1:0'];
    const walk = async (key) => {
      const seen = [await page.evaluate(PLACE)];
      for (let i = 1; i < want.length; i++) {
        await page.keyboard.press(key);
        seen.push(await page.evaluate(PLACE));
      }
      return seen;
    };
    await caret('pre two', 'start');
    expect(await walk('ArrowDown'), `Down through ${lines.join('<br>')}`).toEqual(want);
    await caret('post one', 'start');
    expect(await walk('ArrowUp'), `Up through ${lines.join('<br>')}`).toEqual(want.toReversed());
  });
});

test('Home and End reach the ends of the line the caret is on, and Shift+Down and Shift+Up then Delete take no other paragraph', async () => {
  await onEachPage(SHAPES.map((lines) => between(lines.join('<br>'))), async ({ page, file, caret }, n) => {
    const lines = SHAPES[n];
    await caret('pre two', 'start');
    for (let i = 0; i < lines.length; i++) {
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Home');
      await page.keyboard.type('H');
      await page.keyboard.press('End');
      await page.keyboard.type('E');
    }
    // an unseen piece at a line's start may be on either side of the letter
    const unseen = (text) => text.replace(/H(<!-- c -->|<span id="x"><\/span>)/g, '$1H');
    await expect.poll(async () => unseen(file())).toBe(unseen(between(lines.map((line) => `H${line}E`).join('<br>'))));

    for (const [words, key, whole] of [['pre two', 'ArrowDown', BELOW], ['post one', 'ArrowUp', '<p data-block="m1">pre one</p>']]) {
      await caret(words, 'start');
      await page.keyboard.press(key);
      for (let i = 1; i < lines.length; i++) {
        await page.keyboard.press(`Shift+${key}`);
        expect((await page.evaluate(PLACE)).startsWith('b1:'), `${key} ${i} in ${lines.join('<br>')}`).toBe(true);
      }
      await page.keyboard.press('Delete');
      await page.keyboard.type('Z');
      await expect.poll(file).toContain('Z');
      expect(file()).toContain(whole);
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
    }
  });
});

// Rule: Backspace, Delete and Enter beside a piece do to the words what they do without it.
test('Backspace, Delete and Enter beside a break take the break, and beside an unseen piece a letter', async () => {
  const made = (file) => file().replace(/data-block="(?!b1|m|n)[0-9a-f]{6}"/, 'data-block="new"');
  const unseen = ['<!-- c -->', '<span id="x"></span>', '<wbr>'];
  const cases = [
    ['aa<br>cc', 'cc', 'start', 'Backspace', 'aacc'],
    ['aa<br>cc', 'aa', 'end', 'Delete', 'aacc'],
    ['aa<br><br>cc', 'cc', 'start', 'Backspace', 'aa<br>cc'],
    ['aa<br><br>cc', 'aa', 'end', 'Delete', 'aa<br>cc'],
    ['aa<br>cc', 'aa', 'end', 'Enter', 'aa</p><p data-block="new"><br>cc'],
    ['aa<br>', 'aa', 'end', 'Enter', 'aa<br></p><p data-block="new"><br>'],
    ...unseen.flatMap((piece) => [
      [`aa${piece}cc`, 'cc', 'start', 'Backspace', 'acc'],
      [`aa${piece}cc`, 'aa', 'end', 'Delete', 'aac'],
    ]),
  ];
  await onEachPage(cases.map(([inner]) => between(inner)), async ({ page, file, caret }, n) => {
    const [inner, words, at, key, want] = cases[n];
    await caret(words, at);
    await page.keyboard.press(key);
    // the engine may take an unseen piece along with the letter
    await expect.poll(() => unseen.reduce((html, piece) => html.replace(piece, ''), made(file)), `${key} at the ${at} of ${words} in ${inner}`).toBe(between(want));
  });
});

test('Enter before a paragraph\'s first words leaves its block id with them, past an unseen piece too', async () => {
  await onEachPage(['', '<!-- c -->', '<span id="x"></span>'].map((piece) => between(`${piece}words`)), async ({ page, file, caret }) => {
    await caret('words', 'start');
    await page.keyboard.press('Enter');
    await expect.poll(() => file()).toMatch(/<p data-block="[0-9a-f]{6}"><br><\/p><p data-block="b1">[^/]*(?:<\/span>)?words<\/p>/);
  });
});

test('words typed before a paragraph\'s first marked-up words and after its last stay outside their tag, which nothing shows', async () => {
  for (const tag of ['sup', 'mark']) {
    await withPane(async ({ page, file, caret }) => {
      await caret(`lamp${tag}`, 'end');
      await page.keyboard.type(' burns');
      await caret(`oil${tag}`, 'start');
      await page.keyboard.type('In ');
      await expect.poll(() => file()).toBe(between(`In <${tag}>oil${tag}</${tag}> the <${tag}>lamp${tag}</${tag}> burns`));
    }, between(`<${tag}>oil${tag}</${tag}> the <${tag}>lamp${tag}</${tag}>`), { tracked: false });
  }
});

test('an edit that puts the words back as they were leaves the paragraph\'s bytes', async () => {
  const inner = 'aa <sup class="n">word</sup> <b class="k">bold</b> zz';
  await withPane(async ({ page, file, caret, select }) => {
    await caret('wo');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Backspace');
    await select('bold');
    await page.keyboard.press('Control+x');
    await page.keyboard.press('Control+v');
    await caret('post one', 'end');
    await page.keyboard.type('!');
    await expect.poll(() => file()).toBe(between(inner).replace('post one', 'post one!'));
  }, between(inner), { tracked: false });
});

// Rule: what was copied or cut across breaks is pasted with those breaks, and makes no paragraph.
test('words cut or copied across breaks keep the breaks where they are pasted, in the words, at a line\'s edges and over others', async () => {
  // [paragraph, first and last words of the selection, words the caret is put after or null for where it was, the paragraph then]
  const cases = [
    ['aa bb<br>cc dd', 'bb', 'cc', null, 'aa bb<br>cc dd'],
    ['aa<br class="k">cc', 'aa', 'cc', null, 'aa<br class="k">cc'],
    ['aa<br/>cc<br><br>dd', 'cc', 'dd', null, 'aa<br/>cc<br><br>dd'],
    ['aa<br>bb<br>cc', 'aa', 'bb', null, 'aa<br>bb<br>cc'],
    ['aa bb<br>cc dd', 'bb', 'cc', 'aa b', 'aa bbb<br>ccb<br>cc dd'],
    ['aa bb<br>cc dd', 'bb', 'cc', 'dd', 'aa bb<br>cc ddbb<br>cc'],
    ['aa bb<br>cc dd', 'bb', 'cc', 'aa bb', 'aa bbbb<br>cc<br>cc dd'],
    // a selection from in a locked link starts behind it
    [`${LIGHT}<br>cc`, 'light', 'cc', null, `${LIGHT}<br>cc`],
  ];
  await onEachPage(cases.map(([inner]) => between(inner)), async ({ page, file }, n) => {
    const [inner, from, to, at, want] = cases[n];
    const select = (first, last) => page.evaluate(([first, last]) => {
      const find = (words, end) => {
        const walk = document.createTreeWalker(document.querySelectorAll('.hoard-wiki-page > p')[2], NodeFilter.SHOW_TEXT);
        while (!walk.nextNode().data.includes(words));
        return [walk.currentNode, walk.currentNode.data.indexOf(words) + (end ? words.length : 0)];
      };
      document.querySelector('.hoard-wiki-page').focus();
      getSelection().setBaseAndExtent(...find(first ?? last, !first), ...find(last, true));
    }, [first, last]);
    await select(from, to);
    await page.keyboard.press(at ? 'Control+c' : 'Control+x');
    if (at) await select(null, at);
    await page.keyboard.press('Control+v');
    await page.keyboard.type('Q');
    await page.keyboard.press('Backspace');
    const what = `${from} to ${to} of ${inner} pasted ${at ? `after ${at}` : 'back'}`;
    await expect.poll(() => file(), what).toBe(between(want));
    const shown = await page.locator(LINES).allTextContents();
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect.poll(() => file(), `${what}, undone`).toBe(between(inner));
    for (let i = 0; i < 4; i++) await page.keyboard.press('Control+Shift+z');
    expect(await page.locator(LINES).allTextContents()).toEqual(shown);
    await expect.poll(() => file(), `${what}, redone`).toBe(between(want));
  });
});

test('a break\'s tag from another program\'s clipboard comes in as a plain break', async () => {
  await withPane(async ({ fixture, page, file, caret }) => {
    await writeClipboard(fixture.app, { text: 'x', html: 'one<br data-hoard-source="&lt;script&gt;window.__ran=1&lt;/script&gt;">two<br data-hoard-source="&lt;br onclick=&quot;x&quot;&gt;">three' });
    await caret('post one', 'end');
    await page.keyboard.press('Control+v');
    await expect.poll(() => file()).toBe(between('aa').replace('post one', 'post oneone<br>two<br>three'));
  }, between('aa'), { tracked: false });
});

test('a page read again leaves the caret on the line it was on', async () => {
  await withPane(async ({ page, file, caret }) => {
    await caret('aa', 'end');
    await page.keyboard.type('!');
    await page.keyboard.press('ArrowDown');
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Vell.html'));
    await page.keyboard.type('Q');
    await expect.poll(() => file()).toBe(between('aa!<br>Q<br>cc'));
  }, between('aa<br><br>cc'), { tracked: false });
});

test('a join and a selection across paragraphs keep every break that is not selected', async () => {
  await withPane(async ({ page, file, caret }) => {
    await caret('dd', 'start');
    await page.keyboard.press('Backspace');
    await expect.poll(() => file()).toBe('<p data-block="a" data-alias="b">aa<br>bbdd<br>ee<br><br>ff</p><p data-block="c">gg<br>hh<br>ii</p>');
    await caret('ff', 'end');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Delete');
    await expect.poll(() => file()).toBe('<p data-block="a" data-alias="b c">aa<br>bbdd<br>ee<br><br>ffg<br>hh<br>ii</p>');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect.poll(() => file()).toBe('<p data-block="a">aa<br>bb</p><p data-block="b">dd<br>ee<br><br>ff</p><p data-block="c">gg<br>hh<br>ii</p>');
    // the breaks are the caret's to pass again
    await caret('ee', 'start');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('Q');
    await expect.poll(() => file()).toContain('ee<br>Q<br>ff');
  }, '<p data-block="a">aa<br>bb</p><p data-block="b">dd<br>ee<br><br>ff</p><p data-block="c">gg<br>hh<br>ii</p>', { tracked: false });
});

test('Backspace at a paragraph\'s start joins it to one that ends in a link, an image or marked-up words, and takes none of them', async () => {
  const lasts = [LIGHT, '<a href="https://example.com/">web</a>', '<img src="x.png" alt="pic">', '<sup class="n">1</sup>'];
  await onEachPage(lasts.map((last) => between(`aa ${last}`)), async ({ page, file, caret }, n) => {
    await caret('post one', 'start');
    await page.keyboard.press('Backspace');
    await expect.poll(() => file()).toBe(`${ABOVE}<p data-block="b1" data-alias="n1">aa ${lasts[n]}post one</p><p data-block="n2">post two</p>`);
  });
});

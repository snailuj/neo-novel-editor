import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pagesTab, rowMenu } from '../support/library-pages.mjs';
import { NOTE_LINES as LINES, PAGE, dragOver, pageAuthors, pageBeside, pageFile, readMarks } from '../support/pane-page.mjs';

// Typing in an ordinary HTML note in the page column (wiki/note-edit.ts), with real keys. Rules:
// only the bytes the writer changed change; opening and leaving writes nothing; the change
// is the writer's in the history, on the librarian's note too; a change made to the file
// elsewhere is merged in when it is in another place and waits for the writer when it is
// not, with nothing lost either way; the window's own chords leave the editor alone.

const NOTE = 'lore/Harbour.html';
const HARBOUR = `<!doctype html>
<meta charset="utf-8">
<title>Harbour</title>
<meta name="type" content="lore">
<body>
<h1>Harbour</h1>
<p>The wall is <strong>timber</strong> &amp; old.</p>
<ul>
<li>Boats</li>
<li>Ropes</li>
</ul>
<table>
<tr><td>Tide</td><td>Noon</td></tr>
</table>
</body>
`;
const extra = {
  [NOTE]: HARBOUR,
  'projects/Tide Works.html': HARBOUR.replaceAll('Harbour', 'Tide Works'),
};
const EDITOR = '.hoard-note-editor .cm-content';
const file = (library) => pageFile(library, NOTE);
/** The notes on offer for a link being typed. */
const offered = (page) => page.getByRole('listbox', { name: 'Notes to link to' });

async function withNote(run, options = {}) {
  const beside = await pageBeside(options.own ?? '<p data-block="b1">A page of NEO\'s own.</p>', { ...options, extra: { ...extra, ...options.extra } });
  const { fixture, page } = beside;
  try {
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
    await expect(page.locator(LINES)).toHaveCount(options.lines ?? 5);
    await run(beside);
  } finally {
    await fixture.close();
  }
}
/** The writer goes on from the note, and comes back to it. */
const leaveAndReturn = async (page, to = NOTE) => {
  await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Vell.html'));
  await expect(page.locator(PAGE)).toHaveAttribute('contenteditable', 'true');
  await page.evaluate((id) => window.hoard.wiki.pane.open(id), to);
  await expect(page.locator(EDITOR)).toBeVisible();
};
/** The caret put after `words`, by a click there and then keys, as a writer would. */
const caretAfter = async (page, words) => {
  await page.locator('.hoard-note-editor .cm-line', { hasText: words }).last().click();
  await page.keyboard.press('End');
};

test('typing changes only the words typed, as the writer\'s; opening and leaving changes nothing', async () => {
  await withNote(async ({ page, library }) => {
    await expect(page.locator(PAGE)).toBeHidden();
    await caretAfter(page, 'Boats');
    await expect(page.locator(EDITOR)).toBeFocused();
    await leaveAndReturn(page);
    await expect(page.locator(LINES).nth(0)).toHaveText('The wall is timber & old.');
    expect(file(library)).toBe(HARBOUR);
    expect(await page.evaluate(() => window.hoard.paneMarks.state().note.pending)).toBe(false);
    // the column is as wide as it was while the note was typed in, and stays once the pointer
    // has gone; the pane on the right was never opened
    const wide = () => page.locator('#split-column').evaluate((c) => c.getBoundingClientRect().width);
    const before = await wide();
    await caretAfter(page, 'Boats');
    expect(await wide()).toBe(before);
    await page.mouse.move(400, 400);
    await expect(page.locator('#editor-view')).toHaveClass(/split-open/);
    await expect(page.locator('#side-pane')).not.toHaveClass(/open|wide/);
    await page.evaluate(() => window.hoard.wiki.pane.open('lore/Harbour.html'));

    await caretAfter(page, 'Ropes');
    await page.keyboard.type(' & <nets>');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Bells');
    if (process.env.EDIT_SHOT) await page.screenshot({ path: process.env.EDIT_SHOT });
    const after = HARBOUR.replace('<li>Ropes</li>', '<li>Ropes &amp; &lt;nets></li>\n<li>Bells</li>');
    await expect.poll(() => file(library)).toBe(after);
    await leaveAndReturn(page);
    await expect(page.locator(LINES)).toHaveCount(6);
    await expect(page.locator(LINES).nth(3)).toHaveText('Bells');
    // the note is the librarian's (type lore), and the change is still the writer's
    await expect.poll(() => pageAuthors(library, NOTE)[0], { timeout: 10_000 }).toBe('Ada Author');
  });
});

test('the editor\'s own keys work beside an open book, and Esc goes to the book and closes nothing', async () => {
  await withNote(async ({ page, library }) => {
    const book = await page.locator('.chapter-body').innerHTML();
    await caretAfter(page, 'Boats');
    await page.keyboard.type(' ');
    await page.keyboard.press('Control+b');
    await page.keyboard.type('red');
    await page.keyboard.press('Control+b');
    await expect.poll(() => file(library)).toBe(HARBOUR.replace('Boats', 'Boats <strong>red</strong>'));
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect.poll(() => file(library)).toBe(HARBOUR);
    // Esc closes the list of notes and leaves the note open; a note picked from it is a real link
    await caretAfter(page, 'Boats');
    await page.keyboard.type(' [tide');
    await expect(offered(page).getByRole('option', { selected: true })).toContainText('Tide Works');
    await page.keyboard.press('Escape');
    await expect(offered(page)).toHaveCount(0);
    await expect(page.locator(EDITOR)).toBeFocused();
    await expect.poll(() => file(library)).toBe(HARBOUR.replace('Boats', 'Boats tide'));
    for (let i = 0; i < 'tide'.length; i++) await page.keyboard.press('Backspace');
    await page.keyboard.press('Control+k');
    await page.keyboard.type('tide');
    await expect(offered(page).getByRole('option', { selected: true })).toContainText('Tide Works');
    await page.keyboard.press('Enter');
    await expect.poll(() => file(library)).toContain('<li>Boats <a href="../projects/Tide%20Works.html">Tide Works</a></li>');
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => !!document.activeElement.closest('#chapters'))).toBe(true);
    await expect(page.locator(EDITOR)).toBeVisible();
    await expect(page.locator('#editor-view')).toBeVisible();
    expect(await page.locator('.chapter-body').innerHTML()).toBe(book);
    await expect(page.locator(`${EDITOR} .hne-link`)).toHaveText('Tide Works');
  });
});

test('a change made elsewhere is merged in, or waits for the writer when it is in the same place', async () => {
  await withNote(async ({ page, library }) => {
    const elsewhere = (text) => writeFile(path.join(library, ...NOTE.split('/')), text);
    // in another place
    await elsewhere(HARBOUR.replace('Noon', 'Dusk'));
    await caretAfter(page, 'Boats');
    await page.keyboard.type('!');
    const both = HARBOUR.replace('Noon', 'Dusk').replace('Boats', 'Boats!');
    await expect.poll(() => file(library)).toBe(both);
    await expect(page.locator(EDITOR)).toContainText('Dusk');
    // in the same place: nothing is written until the writer chooses
    const theirs = both.replace('Boats!', 'Boats? None.');
    await elsewhere(theirs);
    await page.keyboard.type('!!');
    await expect(page.getByRole('button', { name: 'Keep what I typed' })).toBeVisible();
    await expect(page.locator('.hoard-note-card').getByRole('alert')).toContainText('Nothing has been written over');
    expect(file(library)).toBe(theirs);
    // gone to another page and back, what was typed is still here
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Vell.html'));
    await expect(page.locator(PAGE)).toHaveAttribute('contenteditable', 'true');
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
    await expect(page.locator(EDITOR)).toContainText('Boats!!!');
    expect(file(library)).toBe(theirs);
    // and so it is after NEO's window starts again
    await page.reload();
    await page.waitForFunction(() => !!window.hoard?.wiki && typeof openBook === 'function');
    await page.evaluate(() => window.neo.readLibrary().then((l) => openBook(l.shelves[0].bookIds[0])));
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Vell.html'));
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
    await expect(page.locator(EDITOR)).toContainText('Boats!!!');
    expect(file(library)).toBe(theirs);
    await page.getByRole('button', { name: 'Keep what I typed' }).click();
    await expect.poll(() => file(library)).toBe(both.replace('Boats!', 'Boats!!!'));
    // and the other way
    await elsewhere(HARBOUR);
    await caretAfter(page, 'Boats');
    await page.keyboard.type('?');
    await page.getByRole('button', { name: 'Use the file\'s text' }).click();
    await expect(page.locator(EDITOR)).not.toContainText('Boats!');
    expect(file(library)).toBe(HARBOUR);
    await leaveAndReturn(page);
    await expect(page.locator(LINES).nth(1)).toHaveText('Boats');
  });
});

// Rule: what is typed goes in the paragraph it was typed in, though that is moved elsewhere
// meanwhile and the ones around it read alike.
test('a paragraph moved elsewhere takes the words typed in it along, and the caret', async () => {
  const lines = (...names) => HARBOUR.replace(/<h1>[^]*<\/table>/, names.map((name) => `<p>The ${name} is open.</p>`).join('\n'));
  const moved = lines('gate', 'quay', 'pier', 'dock', 'wall', 'boat');
  await withNote(async ({ page, library }) => {
    await caretAfter(page, 'The wall');
    await page.keyboard.type(' Mine.');
    await writeFile(path.join(library, ...NOTE.split('/')), moved);
    await expect.poll(() => file(library)).toBe(moved.replace('wall is open.', 'wall is open. Mine.'));
    await expect(page.locator('.hoard-note-editor .cm-line', { hasText: 'The wall is open. Mine.' })).toHaveCount(1);
    // the next words go on from there
    await page.keyboard.type(' More.');
    await expect.poll(() => file(library)).toBe(moved.replace('wall is open.', 'wall is open. Mine. More.'));
  }, { extra: { [NOTE]: lines('gate', 'wall', 'quay', 'pier', 'dock', 'boat') }, lines: 6 });
});

test('words still unsaved are saved when the pane moves on', async () => {
  await withNote(async ({ page, library }) => {
    await caretAfter(page, 'Ropes');
    await page.keyboard.type(' wet');
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Vell.html'));
    await expect.poll(() => file(library)).toBe(HARBOUR.replace('Ropes', 'Ropes wet'));
    expect(await page.evaluate(() => window.hoard.paneMarks.state().note)).toMatchObject({ editing: null, kept: [] });
  });
});

test('a comment follows its line while the note is typed in, and the page shown again leaves the writer typing', async () => {
  await withNote(async ({ page, library }) => {
    await dragOver(page, 'Ropes');
    await page.locator('.hoard-pane-add').click({ force: true });
    await page.locator('#hoard-pane-compose-text').fill('How many?');
    await page.locator('#hoard-pane-compose-text').press('Control+Enter');
    await expect.poll(() => readMarks(library, NOTE).length).toBe(1);
    const commented = () => page.evaluate((lines) => [...CSS.highlights.get('hoard-pane-comment') ?? []].map((r) => [r.toString(), [...document.querySelectorAll(lines)].findIndex((p) => p.contains(r.startContainer))]), LINES);
    await expect.poll(commented).toEqual([['Ropes', 2]]);
    await caretAfter(page, 'Boats');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Bells');
    await expect.poll(commented).toEqual([['Ropes', 3]]);
    await page.evaluate(() => window.hoard.wiki.pane.reload());
    await page.keyboard.type(' ring');
    await expect.poll(() => file(library)).toContain('<li>Bells ring</li>\n<li>Ropes</li>');
  });
});

test('a note is made, renamed and moved from the tree while it is typed in, and links to it follow', async () => {
  await withNote(async ({ page, library }) => {
    const tree = await pagesTab(page);
    const tide = () => pageFile(library, 'projects/Tide Works.html');
    // made in the folder the writer is in, as an ordinary note, and typed in at once
    await tree.locator('.hoard-tree-name[data-key="lore"]').click();
    await tree.getByRole('button', { name: 'New page' }).click();
    await tree.getByLabel('Title of the new page in lore').fill('Salt & Tar');
    await page.keyboard.press('Enter');
    await expect(page.locator('.hoard-wiki-title')).toHaveText('Salt & Tar');
    await expect(page.locator(EDITOR)).toBeVisible();
    await page.locator(`${EDITOR} .cm-line`).last().click();
    await page.keyboard.type('It smells of ');
    await page.keyboard.type('[harb');
    await expect(offered(page).getByRole('option', { selected: true })).toContainText('Harbour');
    await page.keyboard.press('Enter');
    const made = () => pageFile(library, 'lore/Salt & Tar.html');
    await expect.poll(made).toMatch(/^<!doctype html>\n<meta charset="utf-8">\n<title>Salt &amp; Tar<\/title>\n<meta name="created" content="\d{4}-\d\d-\d\d">\n<body>\n<h1>Salt &amp; Tar<\/h1>\n<p>It smells of <a href="Harbour\.html">Harbour<\/a><\/p>\n<\/body>\n$/);
    // the note it links to, renamed and then moved
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
    await caretAfter(page, 'Ropes');
    await page.keyboard.type(' too');
    await rowMenu(page, 'Harbour', 'Rename page…');
    await tree.getByLabel('New title for “Harbour”').fill('Quay');
    await page.keyboard.press('Enter');
    await expect(tree.getByRole('status')).toContainText('Renamed “Harbour” to “Quay”. Changed 1 link in 1 file. The heading in the note still reads “Harbour”');
    expect(made()).toContain('<a href="Quay.html">Quay</a>');
    const renamed = HARBOUR.replace('Ropes', 'Ropes too').replace('<title>Harbour', '<title>Quay');
    expect(pageFile(library, 'lore/Quay.html')).toBe(renamed);
    // the editor is still open on it, under its new name
    await caretAfter(page, 'Ropes');
    await page.keyboard.type('!');
    await expect.poll(() => pageFile(library, 'lore/Quay.html')).toBe(renamed.replace('Ropes too', 'Ropes too!'));
    await rowMenu(page, 'Salt & Tar', 'Move page…');
    await tree.getByLabel('Folder in lore to move “Salt & Tar” to').fill('Smells/Old');
    await page.keyboard.press('Enter');
    await expect(tree.getByRole('status')).toContainText('Moved “Salt & Tar”');
    expect(pageFile(library, 'lore/Smells/Old/Salt & Tar.html')).toContain('<a href="../../Quay.html">Quay</a>');
    expect(tide()).toBe(HARBOUR.replaceAll('Harbour', 'Tide Works'));
    await expect.poll(() => pageAuthors(library, 'lore/Quay.html')[0], { timeout: 10_000 }).toBe('Ada Author');
  });
});

const QUAY = 'lore/Quay.html';
const quay = (line) => `<!doctype html>\n<meta charset="utf-8">\n<title>Quay</title>\n<body>\n<p>${line}</p>\n</body>\n`;
const ALONG = '<a href="Harbour.html">the wall</a>';

/** The quay note open for editing, its line being `line`. */
async function withLine(line, run, options = {}) {
  await withNote(async (beside) => {
    const { page } = beside;
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), QUAY);
    await expect(page.locator(LINES)).toHaveCount(1);
    await page.locator(EDITOR).focus();
    await run(beside);
  }, { ...options, extra: { [QUAY]: quay(line) } });
}
/** The caret moved by keys to just after the `n`th visible thing of the first line. */
async function caretAt(page, n) {
  // by keys alone, since a click on a link opens it
  await page.locator(EDITOR).focus();
  await page.keyboard.press('Control+Home');
  for (let i = 0; i < n; i++) await page.keyboard.press('ArrowRight');
}
/** A word as a phone keyboard or an input method sends it: composed letter by letter, then kept. */
async function compose(page, word) {
  const cdp = await page.context().newCDPSession(page);
  for (let i = 1; i <= word.length; i++) {
    await cdp.send('Input.imeSetComposition', { text: word.slice(0, i), selectionStart: i, selectionEnd: i });
    await page.waitForTimeout(30);
  }
  await cdp.send('Input.insertText', { text: word });
  await page.waitForTimeout(80);
  await cdp.detach();
}
const BY_THE_WALL = 'By the wall'.length;

test('what is typed or composed at the end of a link stays outside it, but for a fix just made there', async () => {
  await withLine(`By ${ALONG} now`, async ({ page, library }) => {
    const holds = (line) => expect.poll(() => pageFile(library, QUAY)).toBe(quay(line));
    await caretAt(page, BY_THE_WALL);
    await page.keyboard.type('XY');
    await holds(`By ${ALONG}XY now`);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await holds(`By ${ALONG} now`);

    await caretAt(page, BY_THE_WALL);
    await compose(page, 'side');
    await holds(`By ${ALONG}side now`);
    for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
    await holds(`By ${ALONG} now`);

    await caretAt(page, BY_THE_WALL);
    await page.keyboard.press('Backspace');
    await compose(page, 'ls');
    await holds('By <a href="Harbour.html">the walls</a> now');
    await page.keyboard.type(' end');
    await holds('By <a href="Harbour.html">the walls</a> end now');
  });
});

// What input methods show before the word is done: a dead key, pinyin, a quote made round.
// None of the text on the way is all letters.
const INTERIM = [['\u00b4', '\u00e9'], ['n', 'ni', 'ni h', 'ni ha', '\u4f60\u597d'], ['"', '"a', '\u201ca']];
/** A stretch of the line's visible characters as an input method counts it: a picture is one, and hidden space counts. */
function offsetsOf([from, to]) {
  const content = document.querySelector('.hoard-note-editor .cm-content');
  const line = content.querySelector('.cm-line');
  const nodes = document.createTreeWalker(content, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let [seen, all, start, end] = [0, 0, -1, -1];
  while (nodes.nextNode()) {
    const node = nodes.currentNode;
    if (node.nodeName === 'IMG' || node.nodeName === 'BR') all += 1;
    // a block above the line counts too, and its end as one more; the title there is not shown
    else if (node.nodeType === Node.TEXT_NODE && !line.contains(node)) all += node.parentElement.checkVisibility() ? node.data.length + 1 : 0;
    else if (node.nodeType === Node.TEXT_NODE) {
      for (const char of node.data) {
        if (char !== '\u200b' && seen++ === from) start = all;
        all += 1;
        if (char !== '\u200b' && seen === to) end = all;
      }
    }
  }
  return [start, end];
}

/** `over` is what a phone keyboard picks to compose over: from one visible character of the line to another. */
async function composeThrough(page, texts, over) {
  const cdp = await page.context().newCDPSession(page);
  const picked = over && await page.evaluate(offsetsOf, over);
  for (const [step, text] of texts.entries()) {
    const replaced = picked && !step ? { replacementStart: picked[0], replacementEnd: picked[1] } : {};
    await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length, ...replaced });
    await page.waitForTimeout(40);
    // whole at every step: nothing of the text before it is left beside it
    const shown = await page.locator('.hoard-note-editor .cm-line').first().textContent();
    expect(shown.split(text).length - 1, `${text} in ${shown}`).toBe(1);
  }
  await cdp.send('Input.insertText', { text: texts.at(-1) });
  await page.waitForTimeout(80);
  await cdp.detach();
}

const selectBack = async (page, count) => {
  for (let i = 0; i < count; i++) await page.keyboard.press('Shift+ArrowLeft');
};
// `at` is how far the caret goes past the link's first letter; `gives` the link and what is round it.
const COMPOSED = [
  { where: 'after a Backspace at a link\'s end', at: 4, ready: (page) => page.keyboard.press('Backspace'), gives: (link, text) => ` ${link(`caf${text}`)} ` },
  { where: 'at a link\'s end', at: 4, gives: (link, text) => ` ${link('cafe')}${text} ` },
  { where: 'at a link\'s start', at: 0, gives: (link, text) => ` ${text}${link('cafe')} ` },
  { where: 'over the space after a link', at: 5, ready: (page) => selectBack(page, 1), gives: (link, text) => ` ${link('cafe')}${text}` },
  { where: 'over the space before a link', at: -1, ready: (page) => page.keyboard.press('Shift+ArrowRight'), gives: (link, text) => `${text}${link('cafe')} ` },
  { where: 'over a link\'s last letters', at: 4, ready: (page) => selectBack(page, 2), gives: (link, text) => ` ${link(`ca${text}`)} ` },
  { where: 'over all of a link\'s words', at: 4, ready: (page) => selectBack(page, 4), gives: (link, text) => ` ${link(text)} ` },
];
for (const [kind, link] of [['an address', (words) => `<a href="Harbour.html">${words}</a>`], ['a typed link', (words) => `[[${words}]]`]]) {
  for (const { where, at, ready, gives } of COMPOSED) {
    test(`text composed ${where} lands whole on one side: ${kind}`, async () => {
      const line = (part) => `By${INTERIM.map((_, i) => part(i)).join('or')}day`;
      const before = line(() => ` ${link('cafe')} `);
      await withLine(before, async ({ page, library }) => {
        // the last link first, so that the places of the others stay as they were
        for (let i = INTERIM.length - 1; i >= 0; i--) {
          await caretAt(page, 'By '.length + i * ' cafe or'.length + at);
          await ready?.(page);
          await composeThrough(page, INTERIM[i]);
        }
        await expect.poll(() => pageFile(library, QUAY)).toBe(quay(line((i) => gives(link, INTERIM[i].at(-1)))));
      });
    });
  }
}

const PICKED = [
  { what: 'a link\'s word made longer', line: (link) => `By ${link('old Quay')} now`, over: [7, 11], texts: ['Quay', 'Quays', 'Quaysi', 'Quayside'], gives: (link) => `By ${link('old Quay')}side now` },
  { what: 'all of a link\'s words made longer', line: (link) => `By ${link('Quay')} now`, over: [3, 7], texts: ['Quays', 'Quaysi', 'Quayside'], gives: (link) => `By ${link('Quay')}side now` },
  { what: 'a link\'s word put right', line: (link) => `By ${link('recieve')} now`, over: [3, 10], texts: ['recieve', 'receive'], gives: (link) => `By ${link('receive')} now` },
  { what: 'a word that runs on past a link', line: (link) => `By ${link('Quay')}s now`, over: [3, 8], texts: ['Quays', 'Quais'], gives: (link) => `By ${link('Quais')} now` },
  { what: 'the word after a link', line: (link) => `By ${link('Quay')}word on`, over: [7, 11], texts: ['w', 'zed', 'zed '], gives: (link) => `By ${link('Quay')}zed  on` },
  { what: 'the end of one link and the start of the next', line: (link) => `By ${link('Quay')}${link('Tar')} on`, over: [5, 9], texts: ['z', 'zed', 'ni h'], gives: (link) => `By ${link('Quni h')}${link('r')} on` },
];
for (const [kind, link] of [['an address', (words) => `<a href="Harbour.html">${words}</a>`], ['a typed link', (words) => `[[${words}]]`]]) {
  for (const { what, line, over, texts, gives } of PICKED) {
    test(`a phone keyboard composes over ${what}, and nothing is doubled or lost: ${kind}`, async () => {
      await withLine(line(link), async ({ page, library }) => {
        await caretAt(page, over[1]);
        await composeThrough(page, texts, over);
        await expect.poll(() => pageFile(library, QUAY)).toBe(quay(gives(link)));
        await page.keyboard.press('Control+z');
        await expect.poll(() => pageFile(library, QUAY)).toBe(quay(line(link)));
      });
    });
  }
}

test('a word in a link that a phone keyboard composes over keeps its bold, and left as it was changes nothing', async () => {
  const line = (last) => `By <a href="Harbour.html">old <strong>Qu<em>ay</em></strong></a> and [[Tar]]<strong>${last}</strong> now`;
  await withLine(line('red'), async ({ page, library }) => {
    await caretAt(page, 'By old Quay and Tarred'.length);
    await composeThrough(page, ['z', 'zed'], [19, 22]);
    await expect.poll(() => pageFile(library, QUAY)).toBe(quay(line('zed')));
    await caretAt(page, 'By old Quay'.length);
    await composeThrough(page, ['Quay'], [7, 11]);
    await page.keyboard.press('Control+End');
    await page.keyboard.type('!');
    await expect.poll(() => pageFile(library, QUAY)).toBe(quay(`${line('zed')}!`));
  });
});

test('signs composed after a Backspace at a typed link\'s end are not taken for its brackets', async () => {
  await withLine('By [[Quay]] now', async ({ page, library }) => {
    await caretAt(page, 'By Quay'.length);
    await page.keyboard.press('Backspace');
    await composeThrough(page, [']', ']x']);
    await expect.poll(() => pageFile(library, QUAY)).toBe(quay('By [[Qua]]]x now'));
    await expect(page.locator('.hoard-note-editor .cm-line').first()).toHaveText('By Qua]x now');
  });
});

test('over random words and places beside links, what is composed reads as it would in plain text, and undo takes it back', async () => {
  const [address, plain] = ['Harbour.html', (text) => text.replaceAll('\u200b', '')];
  const line = `by [[Keeper]]s and [[Quay|the wall]] or old<a href="${address}">road</a>way, <strong><a href="${address}">pier</a></strong>end [[Tar]][[Oak]] on`;
  const words = 'by Keepers and the wall or oldroadway, pierend TarOak on';
  const steps = ['zed', 'zed ', 'n', 'ni h', '\u4f60\u597d', '\u00e9', 'q'];
  let seed = 5;
  const pick = (n) => (seed = (seed * 48271) % 2147483647) % n;
  test.setTimeout(120_000);
  await withLine(line, async ({ page, library }) => {
    const first = page.locator('.hoard-note-editor .cm-line').first();
    const cdp = await page.context().newCDPSession(page);
    await expect(first).toHaveText(words);
    for (let round = 0; round < 60; round++) {
      const from = pick(words.length - 6);
      const to = from + 1 + pick(6);
      const old = words.slice(from, to);
      const texts = Array.from({ length: 1 + pick(3) }, () => [...steps, old, `${old}s`][pick(steps.length + 2)]);
      const told = `${words.slice(0, from)}<<${old}>>${words.slice(to)} + ${JSON.stringify(texts)}`;
      const picked = await page.evaluate(offsetsOf, [from, to]);
      for (const [step, text] of texts.entries()) {
        const replaced = step ? {} : { replacementStart: picked[0], replacementEnd: picked[1] };
        await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length, ...replaced });
        await page.waitForTimeout(30);
        expect(plain(await first.textContent()), told).toBe(words.slice(0, from) + text + words.slice(to));
      }
      await cdp.send('Input.insertText', { text: texts.at(-1) });
      await page.waitForTimeout(60);
      expect(plain(await first.textContent()), `${told}, kept`).toBe(words.slice(0, from) + texts.at(-1) + words.slice(to));
      for (let n = 0; n < 4; n++) await page.keyboard.press('Control+z');
      expect(plain(await first.textContent()), `${told}, undone`).toBe(words);
    }
    await page.keyboard.press('Control+End');
    await page.keyboard.type('!');
    await expect.poll(() => pageFile(library, QUAY)).toBe(quay(`${line}!`));
  });
});

// Rule: a newer file is taken in once a word composed beside a link is done, and not under it, so
// the word is there once, on its own side of the link.
const ROUND = { 'changed above and below': ['Top new.', 'End new.'], 'moved between the others': ['End.', 'Top.'] };
for (const [how, [above, below]] of Object.entries(ROUND)) {
  test(`a word composed beside a link stays whole when its paragraph is ${how} elsewhere`, async () => {
    const paragraphs = (...lines) => quay(lines.join('</p>\n<p>'));
    const beside = (words) => `By ${ALONG}${words} now`;
    await withNote(async ({ page, library }) => {
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), QUAY);
      await expect(page.locator(LINES)).toHaveCount(3);
      await page.locator(EDITOR).focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Home');
      for (let i = 0; i < BY_THE_WALL; i++) await page.keyboard.press('ArrowRight');
      const cdp = await page.context().newCDPSession(page);
      const compose = (text) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await compose('n');
      await compose('ni');
      await writeFile(path.join(library, ...QUAY.split('/')), paragraphs(above, beside(''), below));
      const first = page.locator(EDITOR).locator('.cm-line').first();
      await expect.poll(() => pageFile(library, QUAY)).toBe(paragraphs(above, beside('ni'), below));
      await expect(first).toHaveText('Top.');
      await compose('ni h');
      await cdp.send('Input.insertText', { text: '\u4f60\u597d' });
      await expect(first).toHaveText(above);
      await page.keyboard.type('!');
      await expect.poll(() => pageFile(library, QUAY)).toBe(paragraphs(above, beside('\u4f60\u597d!'), below));
    }, { extra: { [QUAY]: paragraphs('Top.', beside(''), 'End.') } });
  });
}

// Chrome on Android, where CodeMirror takes text in through an EditContext: the keyboard sees
// the note's source, and no composition is told of on the page. Text goes where it is sent there.
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const keyboardSees = (page) => page.locator(EDITOR).evaluate((content) => content.editContext?.text ?? '');
const shown = async (page) => (await page.locator('.hoard-note-editor .cm-line').allTextContents()).join('\n').replaceAll('\u200b', '');
const noteOf = (lines) => quay(lines.join('</p>\n<p>'));

/** What a reader sees of a source's lines, one entry a character, a line's end being "\n". */
function charactersOf(source) {
  const start = source.indexOf('<p>') + '<p>'.length;
  const body = source.slice(start, source.lastIndexOf('</p>'));
  return [...body.matchAll(/<\/p>\s*<p>|<[^>]*>|\[\[(?:[^\]|]*\|)?|\]\]|[^]/g)].flatMap(({ 0: found, index }) => {
    const char = found.startsWith('</p>') ? '\n' : found;
    return char.length > 1 ? [] : [{ char, from: start + index, to: start + index + found.length }];
  });
}
const wordsIn = (source) => charactersOf(source).map(({ char }) => char).join('');

/** A phone's keyboard, which does not wait for the page, and beside it what its keys do to plain text. */
async function phoneOn(page, stall) {
  const cdp = await page.context().newCDPSession(page);
  const sent = [];
  const send = async (method, params) => {
    sent.push(cdp.send(method, params));
    await page.waitForTimeout(35);
  };
  const key = async (name, code, text) => {
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: code, text });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
  };
  const phone = {
    text: await shown(page), from: 0, to: 0, did: [],
    put(text) {
      phone.text = phone.text.slice(0, phone.from) + text + phone.text.slice(phone.to);
      phone.from = phone.to = phone.from + text.length;
    },
    async select(from, to = from) {
      Object.assign(phone, { from, to });
      phone.did.push(`${JSON.stringify(phone.text.slice(0, from))} ${JSON.stringify(phone.text.slice(from, to))} ${JSON.stringify(phone.text.slice(to))}`);
      await caretAt(page, from);
      for (let i = from; i < to; i++) await page.keyboard.press('Shift+ArrowRight');
      await page.waitForTimeout(40);
    },
    /** Text shown one step after another and kept, or cancelled when the last is empty, over the selection or over `picked`. */
    async compose(texts, picked = null) {
      phone.did.push(`compose ${JSON.stringify(texts)}${picked ? ` over ${phone.text.slice(picked.from, picked.to)}` : ''}`);
      for (const [step, text] of texts.entries()) {
        const over = picked && !step ? { replacementStart: picked.start, replacementEnd: picked.end } : {};
        await send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length, ...over });
      }
      if (texts.at(-1)) await send('Input.insertText', { text: texts.at(-1) });
      if (picked) Object.assign(phone, { from: picked.from, to: picked.to });
      phone.put(texts.at(-1));
    },
    async space() {
      phone.did.push('space');
      await send('Input.insertText', { text: ' ' });
      phone.put(' ');
    },
    async backspace() {
      phone.did.push('Backspace');
      await key('Backspace', 8);
      if (phone.from === phone.to) phone.from = Math.max(0, phone.from - 1);
      phone.put('');
    },
    async enter() {
      phone.did.push('Enter');
      await key('Enter', 13, '\r');
      phone.put('\n');
    },
    /** The page kept busy for `stall` ms at a time while `run` goes on, and all it sent taken in. */
    async during(run) {
      await page.evaluate((ms) => {
        window.stalled = ms > 0;
        const busy = () => {
          for (const end = performance.now() + ms; performance.now() < end;);
          if (window.stalled) setTimeout(busy, 20);
        };
        if (ms) setTimeout(busy);
      }, stall);
      await run();
      await Promise.all(sent.splice(0));
      await page.evaluate(() => { window.stalled = false; });
      await page.waitForTimeout(120 + stall);
    },
  };
  return phone;
}

/** The letters just before the caret that a keyboard would take for a word: no markup is between them. */
function wordBefore(source, at) {
  const characters = charactersOf(source);
  let from = at;
  while (from > 0 && /\w/.test(characters[from - 1].char) && (from === at || characters[from - 1].to === characters[from].from)) from--;
  return from === at ? null : { from, to: at, start: characters[from].from, end: characters[at - 1].to };
}

/** True when a [[name]] would be cut in two just before the character `at`. */
const inName = (source, at) => {
  const characters = charactersOf(source);
  return characters[at] && characters[at].from === characters[at - 1].to && /\[\[[^\][]*$/.test(source.slice(0, characters[at].from));
};

/** How many characters before `from` can go before a [[name]] that ends by `at` has none left. */
function sparing(source, from, at) {
  const characters = charactersOf(source);
  const starts = characters.flatMap(({ from: here }, i) => (/\[\[(?:[^\][|]*\|)?$/.test(source.slice(0, here)) ? [i] : []));
  const spared = starts.filter((start) => start < at).map((start) => {
    let end = start + 1;
    while (characters[end]?.from === characters[end - 1].to) end++;
    return end <= at ? from - start - 1 : Infinity;
  });
  return Math.max(0, Math.min(Infinity, ...spared));
}

const isName = (source, word) => /\[\[(?:[^\][|]*\|)?$/.test(source.slice(0, word.start)) && source.startsWith(']]', word.end);

const LINE = 'by Quay and old Pier now';
const BESIDE = {
  'away from links': LINE,
  'beside address links': 'by <a href="Harbour.html">Quay</a> and <a href="Harbour.html">old Pier</a> now',
  'beside typed links': 'by [[Quay]] and [[Harbour|old Pier]] now',
  'beside links in bold and italic': 'by <strong>[[Quay]]</strong> and <a href="Harbour.html">old <em>Pier</em></a> now',
};
for (const [where, line] of Object.entries(BESIDE)) {
  for (const stall of [0, 150, 300]) {
    test(`on Android, text typed and composed ${where} reads as it would in plain text${stall ? `, the page stalling for ${stall} ms` : ''}`, async () => {
      test.setTimeout(180_000);
      let seed = 11;
      const pick = (of) => of[(seed = (seed * 48271) % 2147483647) % of.length];
      await withLine(line, async ({ page, library }) => {
        const phone = await phoneOn(page, stall);
        let spare;
        const actions = [
          () => phone.compose(pick([['s', 'se', 'sea'], ['sea', 'se', 'sew'], ['s', 'se', 's', ''], ['n', 'ni h', '\u4f60\u597d']])),
          () => phone.space(),
          async () => { for (let n = pick([1, 2, 3]); n && spare > 0; n--, spare--) await phone.backspace(); },
          () => phone.enter(),
        ];
        for (let round = 0; round < (stall ? 8 : 20); round++) {
          // After some Backspaces CodeMirror leaves the keyboard an older text than the note's, until it opens again.
          await leaveAndReturn(page, QUAY);
          await page.locator(EDITOR).focus();
          const at = 1 + pick([...phone.text].map((_, i) => i));
          const lineStart = phone.text.lastIndexOf('\n', at - 1) + 1;
          await phone.select(pick([at, Math.max(lineStart, at - 3)]), at);
          const source = await keyboardSees(page);
          const word = source && phone.from === at && wordBefore(source, at);
          spare = sparing(source, word ? word.from : phone.from, at);
          await phone.during(async () => {
            if (word) {
              const old = phone.text.slice(word.from, word.to);
              const texts = [[old, `${old}s`], [`${old}s`, old, `${old}z`], ['zed', 'ze', 'zest']];
              // Brackets with nothing between them are shown, so no name is emptied here but in the next test.
              if (!isName(source, word)) texts.push([old, old.slice(0, -1)], [old, old.slice(0, 1), ''], [old, '', 'zed']);
              await phone.compose(pick(texts), word);
            }
            // So are those of a name cut in two.
            const open = inName(source, at) ? actions.slice(0, -1) : actions;
            for (let n = pick([1, 2, 3]); n; n--) await pick(open)();
          });
          expect(await shown(page), phone.did.splice(0).join(', ')).toBe(phone.text);
        }
        await expect.poll(() => wordsIn(pageFile(library, QUAY))).toBe(phone.text);
        expect(await keyboardSees(page)).toContain('<body>');
        if (line === LINE) expect(pageFile(library, QUAY)).toBe(noteOf(phone.text.split('\n')));
      }, { userAgent: ANDROID });
    });
  }
}

// typed with no pause at all: the next key comes within the frame the last one is drawn in
test('on Android, what is typed straight after Enter goes where Enter led', async () => {
  const wall = '<p>The wall is <strong>timber</strong> &amp; old.</p>';
  const cases = [
    ['old.', ['Enter', 'O'], [wall, `${wall}\n<p>One</p>`]],
    ['old.', ['Enter', 'Enter', 'O'], [wall, `${wall}\n<p></p>\n<p>One</p>`]],
    ['old.', ['Shift+Enter', 'O'], [wall, wall.replace('</p>', '<br>One</p>')]],
    ['Ropes', ['Enter', 'O'], ['<li>Ropes</li>', '<li>Ropes</li>\n<li>One</li>']],
    ['Tide', ['Shift+Enter', 'O'], ['<td>Tide</td>', '<td>Tide<br>One</td>']],
    ['Tide', ['s', 'Enter', 'O'], ['<td>Tide</td><td>Noon</td></tr>\n<tr><td></td>', '<td>Tides</td><td>Noon</td></tr>\n<tr><td>One</td>']],
  ];
  const before = HARBOUR.replace('</tr>\n</table>', '</tr>\n<tr><td></td><td>Six</td></tr>\n</table>');
  for (const [words, keys, [was, is]] of cases) {
    await withNote(async ({ page, library }) => {
      expect(before).toContain(was);
      expect(await keyboardSees(page)).toContain('timber');
      await page.locator(EDITOR).first().getByText(words).last().click();
      await page.keyboard.press('End');
      for (const key of keys) await page.keyboard.press(key);
      await page.keyboard.type('ne');
      await expect.poll(() => file(library), `${keys} after ${words}`).toBe(before.replace(was, is));
    }, { userAgent: ANDROID, lines: 7, extra: { [NOTE]: before } });
  }
});

test('on Android, Enter in the words of a link cuts them where the caret is, and Backspace joins them again', async () => {
  const [address, line] = ['<a href="Harbour.html">', (cut) => `by [[Qu${cut}ay]] and <a href="Harbour.html">old Pier</a> now`];
  await withLine(line(''), async ({ page, library }) => {
    const phone = await phoneOn(page, 0);
    await phone.select('by Quay and old'.length);
    await phone.enter();
    await phone.select('by Qu'.length);
    await phone.enter();
    await expect.poll(() => pageFile(library, QUAY)).toBe(quay(line('</p>\n<p>').replace('old Pier', `old</a></p>\n<p>${address} Pier`)));
    await phone.backspace();
    await phone.compose(['a', 'ar']);
    const rest = (typed) => quay(typed.replace('old Pier', `old</a></p>\n<p>${address} Pier`));
    await expect.poll(() => pageFile(library, QUAY)).toBe(rest(line('ar')));
    // and the brackets stay for the next word when all of it is taken back
    await phone.select('by Quaray'.length);
    await phone.compose(['Quara', ''], wordBefore(await keyboardSees(page), 'by Quaray'.length));
    await phone.compose(['s', 'so']);
    await expect.poll(() => pageFile(library, QUAY)).toBe(rest(line('').replace('Quay', 'so')));
  }, { userAgent: ANDROID });
});

test('on Android, a note emptied and written anew holds only the new words', async () => {
  for (const line of Object.values(BESIDE)) {
    await withLine(line, async ({ page, library }) => {
      const phone = await phoneOn(page, 0);
      await phone.select(2);
      await phone.enter();
      await page.keyboard.press('Control+a');
      Object.assign(phone, { from: 0, to: phone.text.length });
      await phone.backspace();
      await phone.compose(['N', 'Ne', 'New']);
      await phone.enter();
      await phone.compose(['w', 'words']);
      await expect.poll(() => pageFile(library, QUAY)).toBe(noteOf(['New', 'words']).replace('<body>\n', '<body>').replace('\n</body>', '</body>'));
    }, { userAgent: ANDROID });
  }
});

test('on Android, a word begun just after a link stays outside it, and a word in it put right stays in', async () => {
  const link = { address: (words) => `<a href="Harbour.html">${words}</a>`, typed: (words) => `[[${words}]]` };
  await withLine(`by ${link.address('Quay')} and ${link.typed('Pier')} now`, async ({ page, library }) => {
    const phone = await phoneOn(page, 0);
    for (const at of ['by Quay and Pier'.length, 'by Quay'.length]) {
      await phone.select(at);
      await phone.compose(['s', 'se']);
      await phone.select(at);
      await phone.compose(['Quai', 'Quail'], wordBefore(await keyboardSees(page), at));
    }
    await expect.poll(() => pageFile(library, QUAY)).toBe(quay(`by ${link.address('Quail')}se and ${link.typed('Quail')}se now`));
  }, { userAgent: ANDROID });
});

test('text replacing a selection that only touches a link stays outside it, and a bar typed in a name is followed by the words', async () => {
  await withLine(`By [[Harbour]] now, ${ALONG} then, [[Quay Master]] end`, async ({ page, library }) => {
    const holds = (line) => expect.poll(() => pageFile(library, QUAY)).toBe(quay(line));
    await caretAt(page, 'By Harbour now, the wall then, Quay '.length);
    await page.keyboard.press('Backspace');
    await page.keyboard.type('|the old ');
    await holds(`By [[Harbour]] now, ${ALONG} then, [[Quay|the old Master]] end`);
    await caretAt(page, 'By Harbour now, the wall '.length);
    await selectBack(page, 1);
    await page.keyboard.type(', and ');
    await caretAt(page, 'By Harbour '.length);
    await selectBack(page, 1);
    await page.keyboard.type(', and ');
    await holds(`By [[Harbour]], and now, ${ALONG}, and then, [[Quay|the old Master]] end`);
    // all of a link's words, and the whole run typed over them
    await caretAt(page, 'By Harbour'.length);
    await selectBack(page, 'Harbour'.length);
    await page.keyboard.type('Old Pier, North');
    await holds(`By [[Old Pier, North]], and now, ${ALONG}, and then, [[Quay|the old Master]] end`);
  });
});

test('a typed [[link]] shows only its words, and opens on a click, on an empty note where there is none', async () => {
  const line = 'See [[harbour|the wall]] and [[Nobody Yet]] today';
  await withLine(line, async ({ page, library }) => {
    const first = page.locator('.hoard-note-editor .cm-line').first();
    await expect(first).toHaveText('See the wall and Nobody Yet today');
    await expect(first.locator('.hne-link-missing')).toHaveText('Nobody Yet');
    await first.locator('.hne-link-missing').click();
    await expect(page.locator('.hoard-wiki-title')).toHaveText('Nobody Yet');
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page.locator('.hoard-wiki-title')).toHaveText('Quay');
    await first.locator('.hne-link:not(.hne-link-missing)').click();
    await expect(page.locator('.hoard-wiki-title')).toHaveText('Harbour');
    expect(pageFile(library, QUAY)).toBe(quay(line));
  });
});

test('a web or email link opens outside NEO, from the page and from the editor, and nothing else does', async () => {
  const web = '<a href="https://example.org/tides">the tables</a>';
  const mail = '<a href="mailto:keeper@example.org">the keeper</a>';
  const disk = '<a href="file:///etc/hosts">the file</a>';
  await withNote(async ({ fixture, page }) => {
    // nothing really opens: what would have is written down
    await fixture.app.evaluate(({ shell }) => {
      globalThis.opened = [];
      shell.openExternal = async (url) => { globalThis.opened.push(url); };
    });
    const opened = () => fixture.app.evaluate(() => globalThis.opened);
    const WHY = 'This one goes to file:///etc/hosts';
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Vell.html'));
    const chip = (name) => page.locator(`${PAGE} .hoard-wiki-chip-link`, { hasText: name });
    await chip('the tables').click();
    await expect.poll(opened).toEqual(['https://example.org/tides']);
    await chip('the keeper').focus();
    await page.keyboard.press('Enter');
    await expect.poll(opened).toEqual(['https://example.org/tides', 'mailto:keeper@example.org']);
    await chip('the file').click();
    await expect(page.locator('.hoard-wiki-status')).toContainText(WHY);

    await page.evaluate((id) => window.hoard.wiki.pane.open(id), QUAY);
    const link = (name) => page.locator('.hoard-note-editor .hne-link', { hasText: name });
    await link('the tables').click();
    await expect.poll(opened).toEqual(['https://example.org/tides', 'mailto:keeper@example.org', 'https://example.org/tides']);
    await link('the file').click();
    await expect(page.locator('.hoard-status:not(.hoard-wiki-status)', { hasText: WHY })).toBeVisible();
    expect(await opened()).toHaveLength(3);
  }, { own: `<p data-block="b1">See ${web}, ${mail} and ${disk}.</p>`, extra: { [QUAY]: quay(`See ${web}, ${mail} and ${disk}.`) } });
});

// Rule: a key over a selection replaces what the editor has selected, though the browser can
// show no end of a selection beside a rule and puts its own in the next line. One undo gives
// back the text and the selection. `[` and `]` are the ends, and `|` is what goes in.
const RULED = [
  ['a heading between two rules', '<p>Before.</p>\n<hr>\n[<h2>Middle</h2>]\n<hr>\n<p>After one.</p>', '<p>Before.</p>\n<hr>\n<p>|</p>\n<hr>\n<p>After one.</p>'],
  ['two headings and the rule between', '<p>Before.</p>\n<hr>\n[<h2>One</h2>\n<hr>\n<h2>Two</h2>]\n<hr>\n<p>After one.</p>', '<p>Before.</p>\n<hr>\n<p>|</p>\n<hr>\n<p>After one.</p>'],
  ['the end of a paragraph and its tag', '<p>Before[ this.</p>]\n<hr>\n<p>After one.</p>', '<p>Before|</p>\n<hr>\n<p>After one.</p>'],
  ['a rule and the tag before it', '<p>Before.[</p>\n<hr>]\n<p>After one.</p>', '<p>Before.|</p>\n<p>After one.</p>'],
  ['a tag alone', '<ul>\n<li>One[</li>]\n</ul>\n<hr>\n<p>After one.</p>', '<ul>\n<li>One|</li>\n</ul>\n<hr>\n<p>After one.</p>'],
];
const composeSteps = async (page, ...texts) => {
  const ime = await page.context().newCDPSession(page);
  for (const text of texts) await ime.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await ime.send('Input.insertText', { text: texts.at(-1) });
};
// Shapes that three clicks or Ctrl+A select with an end outside the text, though no block beside is taken.
const WHOLE = [
  ['a list item with a list in it', '<ul>\n<li>[one two\n]<ul>\n<li>in</li>\n</ul>\n</li>\n</ul>', '<ul>\n<li>|\n<ul>\n<li>in</li>\n</ul>\n</li>\n</ul>'],
  ['a list item and the list in it', '<ul>\n<li>one [two\n<ul>\n<li>in</li>\n</ul>]\n</li>\n</ul>', '<ul>\n<li>one |\n</li>\n</ul>'],
  ['a paragraph on lines of its own', '<p>\n[one two\n]</p>\n<p>end</p>', '<p>\n|\n</p>\n<p>end</p>'],
  ['a quote on lines of its own', '<blockquote>\n[one two\n]</blockquote>\n<hr>\n<p>end</p>', '<blockquote>\n|\n</blockquote>\n<hr>\n<p>end</p>'],
  ['words with no tag, before a rule', '<p>top</p>\n[one two\n]<hr>\n<p>end</p>', '<p>top</p>\n|\n<hr>\n<p>end</p>'],
];

/** Opens each note, selects what is marked, acts, and undoes that once. */
async function replaces(shapes, put, act, note = (body) => `<!doctype html>\n<title>Rule</title>\n<body>\n${body}\n</body>\n`) {
  const names = shapes.map((_, i) => `lore/Rule ${i}.html`);
  const extra = Object.fromEntries(shapes.map(([, marked], i) => [names[i], note(marked.replace(/[[\]]/g, ''))]));
  await withNote(async ({ page, library }) => {
    for (const [i, [what, marked, after]] of shapes.entries()) {
      const source = extra[names[i]];
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), names[i]);
      await expect(page.locator('.hoard-wiki-title')).toHaveText(`Rule ${i}`);
      await page.locator(EDITOR).focus();
      const range = { anchor: note(marked).indexOf('['), head: note(marked).indexOf(']') - 1 };
      // no mouse or key makes these ends for certain, so the editor is told them
      const view = await page.evaluateHandle((at) => document.querySelector(at).cmTile.view, EDITOR);
      const selected = () => view.evaluate(({ state }) => ({ anchor: state.selection.main.anchor, head: state.selection.main.head }));
      await view.evaluate((v, selection) => v.dispatch({ selection }), range);
      await act(page);
      await expect.poll(() => pageFile(library, names[i]), what).toBe(note(after.replace('|', put)));
      await page.keyboard.press('Control+z');
      await expect.poll(() => pageFile(library, names[i]), what).toBe(source);
      expect(await selected(), what).toEqual(range);
    }
  }, { extra });
}

test('a word typed over a selection with an end outside the text replaces that and nothing else', async () => {
  await replaces([...RULED, ...WHOLE], 'hello', (page) => page.keyboard.type('hello'));
});

// The browser puts a composed word in itself. Where an end of the selection is in text, it does so over its own.
for (const [how, put, texts] of [['a dead key and its letter', 'é', ['´', 'é']], ['a word composed', '潮が', ['し', 'しお', '潮が']]]) {
  test(`${how} over whole blocks beside a rule replaces those and nothing after them`, async () => {
    await replaces(RULED.slice(0, 2), put, (page) => composeSteps(page, ...texts));
  });
}

test('a word typed over what three clicks or Ctrl+A select replaces that and nothing else', async () => {
  const head = '<!doctype html>\n<title>Picked</title>\n';
  const extra = {
    'lore/Nested.html': `${head}<ul>\n<li>one two\n<ul>\n<li>in</li>\n</ul>\n</li>\n</ul>\n`,
    'lore/Bare.html': `${head}one two\n`,
  };
  await withNote(async ({ page, library }) => {
    for (const [title, pick] of [['Nested', (line) => line.click({ clickCount: 3 })], ['Bare', () => page.keyboard.press('Control+a')]]) {
      const name = `lore/${title}.html`;
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), name);
      await expect(page.locator('.hoard-wiki-title')).toHaveText(title);
      await page.locator(EDITOR).focus();
      await pick(page.locator('.hoard-note-editor .cm-line', { hasText: 'one two' }));
      await page.keyboard.type('hello');
      await expect.poll(() => pageFile(library, name)).toBe(extra[name].replace('one two', 'hello'));
      await page.keyboard.press('Control+z');
      await expect.poll(() => pageFile(library, name)).toBe(extra[name]);
    }
  }, { extra });
});

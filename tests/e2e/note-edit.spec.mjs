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

async function withNote(run, options = {}) {
  const beside = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra: { ...extra, ...options.extra } });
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
const leaveAndReturn = async (page) => {
  await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Vell.html'));
  await expect(page.locator(PAGE)).toHaveAttribute('contenteditable', 'true');
  await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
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
    // a note picked after [[ is a real link
    await caretAfter(page, 'Boats');
    await page.keyboard.type(' [[tide');
    await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('Tide Works');
    await page.keyboard.press('Escape');
    await expect(page.locator('.cm-tooltip-autocomplete')).toHaveCount(0);
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type(' ');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Control+Space');
    await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('Tide Works');
    await page.waitForTimeout(150);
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
    await expect(page.locator('.hoard-pane-marks .hoard-alert')).toContainText('Nothing has been written over');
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
    await page.keyboard.type('[[harb');
    await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('Harbour');
    await page.waitForTimeout(150);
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
    expect(made()).toContain('<a href="Quay.html">Harbour</a>');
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
    expect(pageFile(library, 'lore/Smells/Old/Salt & Tar.html')).toContain('<a href="../../Quay.html">Harbour</a>');
    expect(tide()).toBe(HARBOUR.replaceAll('Harbour', 'Tide Works'));
    await expect.poll(() => pageAuthors(library, 'lore/Quay.html')[0], { timeout: 10_000 }).toBe('Ada Author');
  });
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
const compose = async (page, ...texts) => {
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
    await replaces(RULED.slice(0, 2), put, (page) => compose(page, ...texts));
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

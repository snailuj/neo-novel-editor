import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  caretAt, keptWords, LINES, PAGE, pageAuthors, pageBeside, pageFile, paneAlert, paneSettled, readMarks, selectIn, VELL,
} from '../support/pane-page.mjs';
import { mergeHtml } from '../../server/merge/html.ts';
import { addSuggestions } from '../../server/merge/marks.ts';

// The wiki pane edits and marks a stored page (wiki/Vell.html) beside another book. Rules:
// a change is made on a copy of the page and only its paragraph's bytes change; on the
// librarian's page, Suggest change in the pane goes to the librarian, who applies a clean
// change between the writer's commit and its own, or flags it; a flagged suggestion
// accepted anyway is the writer's edit; a change the library check refuses leaves the page
// as it was; typing on the writer's page is saved as theirs, block by block, and handed to
// the librarian to read; typing is saved before the pane moves on, and a change from
// elsewhere is never written over.

const TEXT = '<p data-block="b1">The harbour of Vell faces west.</p><p data-block="b2">Its keeper rows at dawn.</p>';

// Rule: a page's change is made on a copy of it, the paragraph's bytes alone change, the
// words there must still be what was read, and an element the change empties goes.
test('a page edit changes one paragraph\'s bytes and refuses words that are not there', async () => {
  const { fixture, page } = await pageBeside(TEXT);
  try {
    const edit = (html, at, expected, text) => page.evaluate((a) => window.hoard.paneMarks.editPage(...a), [html, at, expected, text]);
    // the other paragraph keeps bytes the serialiser would write otherwise
    expect(await edit('<p class="wiki-h1" data-block="b1">Fish &amp; chips</p><p>Tom&#39;s</p>', { pIdx: 0, off: 7, len: 5 }, 'chips', 'peas'))
      .toBe('<p class="wiki-h1" data-block="b1">Fish &amp; peas</p><p>Tom&#39;s</p>');
    expect(await edit('<p>An <b>old</b> quay.</p>', { pIdx: 0, off: 3, len: 8 }, 'old quay', '')).toBe('<p>An .</p>');
    expect(await edit('<p>An <b>old</b> quay.</p>', { pIdx: 0, off: 3, len: 3 }, 'old', '')).toBe('<p>An  quay.</p>');
    expect(await edit('<p>An <b>old</b> quay.</p>', { pIdx: 0, off: 3, len: 0 }, '', 'ancient ')).toBe('<p>An ancient <b>old</b> quay.</p>');
    expect(await edit('<p>One.</p><p><br></p>', { pIdx: 1, off: 0, len: 0 }, '', 'Two.')).toBe('<p>One.</p><p>Two.</p>');
    expect(await edit('<p>One.</p><p>Two.</p>', { pIdx: 1, off: 0, len: 4 }, 'Two.', '')).toBe('<p>One.</p><p><br></p>');
    expect(await edit('<p>One.</p>', { pIdx: 0, off: 0, len: 3 }, 'Two', 'Six')).toBeNull();
    expect(await edit('<p>One.</p>', { pIdx: 1, off: 0, len: 0 }, '', 'Six')).toBeNull();
  } finally {
    await fixture.close();
  }
});

// Rule: on the librarian's page, a change suggested in the pane is the librarian's to
// apply, between the writer's commit and its own, or to flag; the writer may accept a
// flagged one anyway, as their own edit.
test('the pane\'s suggestions on the librarian\'s page are reviewed and applied there', async () => {
  const { fixture, page, library } = await pageBeside(TEXT, { librarian: true });
  try {
    const suggest = page.locator('.hoard-pane-suggest');
    await expect(suggest).toBeVisible();

    await selectIn(page, 'west');
    await suggest.click({ force: true });
    await page.locator('#hoard-pane-suggest-text').fill('east');
    await page.locator('#hoard-pane-suggest-text').press('Enter');
    await expect.poll(() => readMarks(library).map((m) => [m.kind, m.state])).toEqual([['substitution', 'accepted']]);
    expect(pageFile(library)).toBe('<p data-block="b1">The harbour of Vell faces east.</p><p data-block="b2">Its keeper rows at dawn.</p>');
    expect(pageAuthors(library)[0]).toBe('Librarian');
    await expect(page.locator(LINES).nth(0)).toHaveText('The harbour of Vell faces east.');
    await expect(page.locator('.hoard-pane-marks .hoard-status')).toHaveText('The librarian accepted your suggestion.');
    // the book beside it was never touched
    await expect(page.locator('.chapter-body p').nth(0)).toHaveText('See [[Vell]] today.');

    // a link to no page is flagged, and the page stays as it was
    await selectIn(page, 'keeper');
    await suggest.click({ force: true });
    await page.locator('#hoard-pane-suggest-text').fill('[[Harbourmaster]]');
    await page.locator('#hoard-pane-suggest-text').press('Enter');
    await expect.poll(() => readMarks(library).at(-1)?.state).toBe('flagged');
    const flagged = readMarks(library).at(-1);
    expect(flagged.thread[0].body).toMatch(/\[\[Harbourmaster\]\] names no wiki page/);
    expect(pageFile(library)).toContain('Its keeper rows');

    // accepted anyway: the writer's edit, on the page and in its file
    await page.locator(`.hoard-pane-marks .hoard-mark[data-mark="${flagged.id}"] button[data-action="Accept anyway"]`).click({ force: true });
    await expect.poll(() => readMarks(library).at(-1)?.state).toBe('accepted');
    expect(pageFile(library)).toContain('Its [[Harbourmaster]] rows at dawn.');
    await expect(page.locator(LINES).nth(1)).toHaveText('Its [[Harbourmaster]] rows at dawn.');
    await expect.poll(() => pageAuthors(library)[0], { timeout: 10_000 }).toBe('Ada Author');
  } finally {
    await fixture.close();
  }
});

// Rule: a change the library check refuses leaves the page as it was, flagged with the
// check's reason.
test('a refused change leaves the page as it was', async () => {
  const bad = '<p data-block="not citable!">The harbour of Vell faces west.</p><p data-block="b2">Its keeper rows at dawn.</p>';
  const { fixture, page, library } = await pageBeside(bad, { librarian: true });
  try {
    await selectIn(page, 'west');
    await page.locator('.hoard-pane-suggest').click({ force: true });
    await page.locator('#hoard-pane-suggest-text').fill('east');
    await page.locator('#hoard-pane-suggest-text').press('Enter');
    await expect.poll(() => readMarks(library).map((m) => m.state), { timeout: 15_000 }).toEqual(['flagged']);
    expect(readMarks(library)[0].thread[0].body).toMatch(/library check refused it/);
    expect(pageFile(library)).toBe(bad);
    expect(pageAuthors(library)).not.toContain('Librarian');
    await expect(page.locator(LINES).nth(0)).toHaveText('The harbour of Vell faces west.');
  } finally {
    await fixture.close();
  }
});

// Rule: a clash of whole paragraphs is accepted into the page's file with its formatting,
// every other byte kept; a page that no longer reads as the card shows is left alone, and
// the card's paragraphs can be added at its end; a card answered can be opened again.
test('a clash on a page is accepted whole, opened again, and added where the page has changed', async () => {
  const page0 = (first, second) => `<p data-block="b1">${first}</p><p data-block="b2">${second}</p><p data-block="b3">Tom&#39;s  boat.</p>\n`;
  const server = page0('The harbour of Vell faces east.', 'Its keeper rows at noon.');
  const merged = mergeHtml(
    Buffer.from(page0('The harbour of Vell faces west.', 'Its keeper rows at dawn.')),
    Buffer.from(server),
    Buffer.from(page0('The harbour of <i>Vell</i> faces south.', 'Its keeper rows at dusk &amp; dawn.')),
  );
  const made = addSuggestions(null, merged, { path: VELL, id: 'save-1', device: 'laptop', head: null, at: '2026-12-23T09:00:00.000Z' });
  const { fixture, page, library } = await pageBeside(merged.bytes.toString(), { extra: { '.neo/marks/wiki/Vell.html.json': made.bytes.toString() } });
  try {
    const marks = readMarks(library);
    expect(marks).toHaveLength(2);
    expect(pageFile(library)).toBe(server);
    const card = (i) => page.locator(`.hoard-pane-marks .hoard-mark[data-mark="${marks[i].id}"]`);
    const press = (i, name) => card(i).getByRole('button', { name, exact: true }).click({ force: true });
    const stateOf = (i) => readMarks(library).find((m) => m.id === marks[i].id).state;

    await press(0, 'Accept');
    const first = server.replace('The harbour of Vell faces east.', 'The harbour of <i>Vell</i> faces south.');
    await expect.poll(() => stateOf(0)).toBe('accepted');
    expect(pageFile(library)).toBe(first);
    await expect(page.locator(LINES).nth(0)).toHaveText('The harbour of Vell faces south.');
    await expect(card(0).getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);

    // open again: the page has the card's words, so there is only the card to close
    await press(0, 'Open again');
    await expect.poll(() => stateOf(0)).toBe('open');
    await expect(card(0)).toContainText('The page reads like this already.');
    await press(0, 'Close card');
    await expect.poll(() => stateOf(0)).toBe('accepted');
    expect(pageFile(library)).toBe(first);

    // the writer rewrites the second paragraph, so the other card replaces nothing
    await caretAt(page, 'Its keeper rows at noon.');
    await page.keyboard.type(' Or later.');
    await expect.poll(() => pageFile(library), { timeout: 10_000 }).toContain('at noon. Or later.');
    const typed = pageFile(library);
    await expect(card(1)).toContainText('has changed or is no longer there');
    await expect(card(1).getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);
    await press(1, 'Add as new paragraph');
    await expect.poll(() => stateOf(1)).toBe('accepted');
    const after = pageFile(library);
    expect(after.startsWith(typed.trimEnd())).toBe(true);
    await expect(page.locator(LINES)).toHaveText(['The harbour of Vell faces south.', 'Its keeper rows at noon. Or later.', "Tom's  boat.", 'Its keeper rows at dusk & dawn.']);
    const ids = [...after.matchAll(/data-block="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size, 'no block id twice').toBe(ids.length);
  } finally {
    await fixture.close();
  }
});

// Rule: a clash in an ordinary HTML note is answered from its cards as on a page of NEO's own,
// each change is made to the words shown and to no other byte, and the file stays a note.
test('a clash in an ordinary note is accepted, closed and added from its cards', async () => {
  const id = 'lore/Harbour.html';
  const note = (wall, rope, bell) => `<!doctype html>\n<meta charset="utf-8">\n<title>Harbour</title>\n<body>\n<h1>Harbour</h1>\n\n<p>${wall}</p>\n\n<ul>\n<li>${rope}</li>\n<li>Nets &amp; cork</li>\n</ul>\n\n<p>${bell}</p>\n</body>\n`;
  const server = note('The wall is stone.<br>It leans.', 'Wet rope', 'The bell rings at noon.');
  const merged = mergeHtml(
    Buffer.from(note('The wall is timber.', 'Rope', 'The bell rings.')),
    Buffer.from(server),
    Buffer.from(note('The wall is <em>brick</em>.<br>It is old.', 'Dry rope', 'The bell rings at dusk.')),
  );
  const made = addSuggestions(null, merged, { path: id, id: 'save-1', device: 'laptop', head: null, at: '2026-12-23T09:00:00.000Z' });
  const { fixture, page, library } = await pageBeside(TEXT, { extra: { [id]: merged.bytes.toString(), [`.neo/marks/${id}.json`]: made.bytes.toString() } });
  try {
    await page.evaluate((x) => window.hoard.wiki.pane.open(x), id);
    const marks = readMarks(library, id);
    expect(marks).toHaveLength(3);
    const card = (i) => page.locator(`.hoard-pane-marks .hoard-mark[data-mark="${marks[i].id}"]`);
    const press = (i, name) => card(i).getByRole('button', { name, exact: true }).click({ force: true });
    const stateOf = (i) => readMarks(library, id).find((m) => m.id === marks[i].id).state;
    await expect(page.getByRole('button', { name: 'Edit this note' })).toBeVisible();

    await press(0, 'Accept');
    await expect.poll(() => stateOf(0)).toBe('accepted');
    await press(1, 'Accept');
    await expect.poll(() => stateOf(1)).toBe('accepted');
    const both = note('The wall is <em>brick</em>.<br>It is old.', 'Dry rope', 'The bell rings at noon.');
    expect(pageFile(library, id)).toBe(both);
    await expect(page.locator(LINES)).toHaveText(['Harbour', 'The wall is brick.It is old.', 'Dry rope', 'Nets & cork', 'The bell rings at noon.']);

    // opened again, a card over words that are there is only closed
    await press(1, 'Open again');
    await expect(card(1)).toContainText('The page reads like this already.');
    await press(1, 'Close card');
    await expect.poll(() => stateOf(1)).toBe('accepted');
    expect(pageFile(library, id)).toBe(both);

    // the words the last card would replace change in the file, so its own go in at the end
    const later = both.replace('at noon', 'at one');
    await writeFile(path.join(library, 'lore', 'Harbour.html'), later);
    await page.evaluate(() => window.hoard.wiki.pane.reload());
    await expect(card(2)).toContainText('has changed or is no longer there');
    await press(2, 'Add as new paragraph');
    await expect.poll(() => stateOf(2)).toBe('accepted');
    expect(pageFile(library, id)).toBe(later.replace('</body>', '<p>The bell rings at dusk.</p>\n</body>'));
  } finally {
    await fixture.close();
  }
});

// Rule: on the writer's own page, words typed in the pane are saved as the writer's, only
// their paragraph's bytes change, the saved page is handed to the librarian to read, and
// the pane is wider while the writer types in it.
test('typing in the pane on the writer\'s page is saved as theirs, and the pane widens meanwhile', async () => {
  const { fixture, page, library } = await pageBeside(TEXT);
  try {
    await expect(page.locator('.hoard-pane-mode')).toBeHidden();
    expect(await page.evaluate(() => window.hoard.companion.pagesHanded())).toEqual([]);

    await caretAt(page, 'west');
    await expect(page.locator('#side-pane')).not.toHaveClass(/\bwide\b/);
    await page.keyboard.type(' and south');
    await expect(page.locator('#side-pane')).toHaveClass(/\bwide\b/);
    await expect(page.locator(LINES).nth(0)).toHaveText('The harbour of Vell faces west and south.');
    await expect.poll(() => pageFile(library)).toBe('<p data-block="b1">The harbour of Vell faces west and south.</p><p data-block="b2">Its keeper rows at dawn.</p>');
    await expect.poll(() => pageAuthors(library)[0], { timeout: 10_000 }).toBe('Ada Author');
    // the main half took the page read (companion.read with {page, before, after})
    await page.evaluate(() => window.hoard.companion.settled());
    expect(await page.evaluate(() => window.hoard.companion.pagesHanded())).toEqual([{ page: VELL, read: 'taken' }]);

    // a second change in another paragraph, made over the first, with the page left as
    // it is under the caret
    await page.evaluate(() => { document.querySelectorAll('.hoard-wiki-page > p')[1].dataset.kept = 'yes'; });
    await caretAt(page, 'rows');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('ams');
    await expect.poll(() => pageFile(library)).toBe('<p data-block="b1">The harbour of Vell faces west and south.</p><p data-block="b2">Its keeper roams at dawn.</p>');
    await page.waitForTimeout(500);
    await expect(page.locator(`${PAGE} > p[data-kept]`)).toHaveCount(1);

    // the writer goes back to the book: the pane is narrow again
    await page.locator('.chapter-body p').first().click();
    await expect(page.locator('#side-pane')).not.toHaveClass(/\bwide\b/);
  } finally {
    await fixture.close();
  }
});

// Rule: the pane edits the page in full: Enter makes a paragraph, Backspace joins two,
// Ctrl+B formats, a paste of several lines makes paragraphs, and each is saved; a
// paragraph's words selected by a triple click are typed over and the paragraph stays.
test('the pane edits a page in full: paragraphs made and joined, formatting, pasting', async () => {
  const { fixture, page, library } = await pageBeside(TEXT);
  try {
    const lines = page.locator(LINES);
    await caretAt(page, 'west.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Gulls nest there.');
    await expect(lines).toHaveCount(3);
    await expect.poll(() => pageFile(library)).toMatch(/^<p data-block="b1">The harbour of Vell faces west\.<\/p><p data-block="[0-9a-f]{6}">Gulls nest there\.<\/p><p data-block="b2">Its keeper rows at dawn\.<\/p>$/);

    // Backspace at the start of the new paragraph joins it to the one above
    await caretAt(page, 'Gulls', 'start');
    await page.keyboard.press('Backspace');
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toHaveText('The harbour of Vell faces west.Gulls nest there.');
    // the joined block's id was made in the pane this session, so nothing cited it and no alias stays
    expect(await page.evaluate(() => document.querySelector('.hoard-wiki-page > p').hasAttribute('data-alias'))).toBe(false);

    // formatting
    await selectIn(page, 'keeper');
    await page.keyboard.press('Control+b');
    await expect(page.locator(`${PAGE} b`)).toHaveText('keeper');

    // a paste of two lines makes a paragraph of the second
    await caretAt(page, 'dawn.');
    await fixture.app.evaluate(({ clipboard }) => clipboard.write({ text: ' And dusk.\nThe lamp is lit.' }));
    await page.keyboard.press('Control+v');
    await expect(lines).toHaveCount(3);
    await expect(lines.nth(2)).toHaveText('The lamp is lit.');
    await expect.poll(() => pageFile(library)).toMatch(/^<p data-block="b1">The harbour of Vell faces west\.Gulls nest there\.<\/p><p data-block="b2">Its <b>keeper<\/b> rows at dawn\. And dusk\.<\/p><p data-block="[0-9a-f]{6}">The lamp is lit\.<\/p>$/);

    // a paragraph's words selected by a triple click are typed over, and the paragraph stays
    await lines.nth(0).click({ clickCount: 3 });
    await page.keyboard.type('Gone.');
    await expect(lines).toHaveCount(3);
    await expect.poll(() => pageFile(library)).toMatch(/^<p data-block="b1">Gone\.<\/p><p data-block="b2">Its <b>keeper<\/b>/);
  } finally {
    await fixture.close();
  }
});

// Rule: on the librarian's page a keystroke in the pane starts a suggestion with it and
// changes nothing; Edit directly lets typing through, saved as the writer's.
test('typing on the librarian\'s page suggests, until the writer edits it directly', async () => {
  const { fixture, page, library } = await pageBeside(TEXT, { librarian: true });
  try {
    await expect(page.locator('.hoard-pane-mode')).toBeVisible();
    await expect(page.locator('.hoard-pane-direct')).toHaveText('Edit directly');

    // NEO's typography answers a quotation mark with its own insert: it too suggests
    await selectIn(page, 'keeper');
    await page.keyboard.type('"');
    await expect(page.locator('#hoard-pane-suggest-text')).toHaveValue('"');
    await page.keyboard.press('Escape');
    await expect(page.locator('#hoard-pane-suggest-text')).toBeHidden();
    // so does a paste
    await selectIn(page, 'keeper');
    await fixture.app.evaluate(({ clipboard }) => clipboard.writeText('warden'));
    await page.keyboard.press('Control+v');
    await expect(page.locator('#hoard-pane-suggest-text')).toHaveValue('warden');
    await page.keyboard.press('Escape');
    await expect(page.locator('#hoard-pane-suggest-text')).toBeHidden();
    // and Enter makes no paragraph: it is direct editing's
    await caretAt(page, 'west');
    await page.keyboard.press('Enter');
    await expect(page.locator(LINES)).toHaveCount(2);
    await expect(page.locator(paneAlert)).toContainText('choose Edit directly');
    expect(pageFile(library)).toBe(TEXT);

    await selectIn(page, 'west');
    await page.keyboard.type('e');
    await expect(page.locator('#hoard-pane-suggest-text')).toBeVisible();
    await expect(page.locator('#hoard-pane-suggest-text')).toHaveValue('e');
    await page.keyboard.type('ast');
    await page.keyboard.press('Enter');
    await expect.poll(() => readMarks(library).map((m) => [m.kind, m.state])).toEqual([['substitution', 'accepted']]);
    await expect(page.locator(LINES).nth(0)).toHaveText('The harbour of Vell faces east.');
    expect(pageAuthors(library)[0]).toBe('Librarian');

    await page.locator('.hoard-pane-direct').click({ force: true });
    await expect(page.locator('.hoard-pane-direct')).toHaveText('Suggest instead');
    await caretAt(page, 'dawn');
    await page.keyboard.type(' and dusk');
    await expect.poll(() => pageFile(library)).toBe('<p data-block="b1">The harbour of Vell faces east.</p><p data-block="b2">Its keeper rows at dawn and dusk.</p>');
    await expect.poll(() => pageAuthors(library)[0], { timeout: 10_000 }).toBe('Ada Author');
    expect(readMarks(library)).toHaveLength(1);
  } finally {
    await fixture.close();
  }
});

// Rule: what was typed is saved before the pane leaves the page, and a change made
// elsewhere meanwhile is kept: the typing is made again on the page as it is now, or,
// where both changed the same paragraph, the page stays as the other change left it and
// the pane shows the writer what they typed.
test('typing is saved before the pane moves on, and a change from elsewhere is never written over', async () => {
  const other = '<p data-block="o1">Another page.</p>';
  const { fixture, page, library } = await pageBeside(TEXT, { extra: { 'wiki/Other.html': other } });
  try {
    const file = path.join(library, 'wiki', 'Vell.html');

    // the page shown again, with no pause after typing and the caret still in it
    await caretAt(page, 'west');
    await page.keyboard.type(' side');
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), VELL);
    expect(pageFile(library)).toContain('faces west side.');
    await expect(page.locator(LINES).nth(0)).toHaveText('The harbour of Vell faces west side.');
    await caretAt(page, ' side');
    for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace');
    await expect.poll(() => pageFile(library)).toBe(TEXT);

    // straight to another page, with no pause after typing
    await caretAt(page, 'west');
    await page.keyboard.type(' bay');
    await page.evaluate(() => window.hoard.wiki.pane.open('wiki/Other.html'));
    expect(pageFile(library)).toContain('faces west bay.');
    await expect(page.locator(LINES).nth(0)).toHaveText('Another page.');
    expect(pageFile(library, 'wiki/Other.html')).toBe(other);
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), VELL);
    await expect(page.locator(LINES).nth(0)).toHaveText('The harbour of Vell faces west bay.');

    // another device changes the second paragraph meanwhile
    await writeFile(file, '<p data-block="b1">The harbour of Vell faces west bay.</p><p data-block="b2">Its keeper sleeps at dawn.</p>');
    await caretAt(page, 'bay');
    await page.keyboard.type(' now');
    await expect.poll(() => pageFile(library)).toBe('<p data-block="b1">The harbour of Vell faces west bay now.</p><p data-block="b2">Its keeper sleeps at dawn.</p>');
    await expect(page.locator(LINES).nth(1)).toHaveText('Its keeper sleeps at dawn.');

    // both changed the same paragraph: the other device's words stay, and the writer's show
    const theirs = '<p data-block="b1">The harbour was moved east, the keeper says.</p><p data-block="b2">Its keeper sleeps at dawn.</p>';
    await writeFile(file, theirs);
    await caretAt(page, 'now');
    await page.keyboard.type(' still');
    await expect(page.locator(paneAlert)).toContainText('was not saved');
    await expect(page.locator(keptWords)).toHaveText('The harbour of Vell faces west bay now still.');
    expect(pageFile(library)).toBe(theirs);
    await expect(page.locator(LINES).nth(0)).toHaveText('The harbour was moved east, the keeper says.');
  } finally {
    await fixture.close();
  }
});

// NEO toggles fullscreen on any Ctrl+Enter that reaches the document (app.js), so a box
// that takes Ctrl+Enter to send must keep it from going further. These count the ones
// that got there, from a listener on the document beside NEO's.
const watchCtrlEnter = (page) => page.evaluate(() => {
  window.ctrlEnterReached = 0;
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) window.ctrlEnterReached += 1; });
});
const ctrlEnterReached = (page) => page.evaluate(() => window.ctrlEnterReached);

// Rule: the Wiki pane shows a stored page's comments on its lines and under it, and a
// comment made there on selected words is kept in the page's own marks sidecar,
// .neo/marks/<tree>/<path>.json.
test('a comment made in the Wiki pane is drawn there and kept in the page\'s marks sidecar', async () => {
  const { fixture, page, library } = await pageBeside(TEXT);
  try {
    expect(readMarks(library)).toEqual([]);
    // Esc in the composer stops composing, and the book stays open
    await selectIn(page, 'west');
    await page.locator('.hoard-pane-add').click({ force: true });
    await page.locator('#hoard-pane-compose-text').press('Escape');
    await expect(page.locator('#hoard-pane-compose-text')).toBeHidden();
    await expect(page.locator('#editor-view')).toBeVisible();

    await paneSettled(page);
    await selectIn(page, 'west');
    await watchCtrlEnter(page);
    await page.locator('.hoard-pane-add').click({ force: true });
    await page.locator('#hoard-pane-compose-text').fill('Why west?');
    await page.locator('#hoard-pane-compose-text').press('Control+Enter');
    await expect.poll(() => readMarks(library).map((m) => [m.kind, m.anchor.exact, m.thread[0]?.body])).toEqual([['comment', 'west', 'Why west?']]);
    await expect.poll(() => page.evaluate(() => [...(CSS.highlights.get('hoard-pane-comment') ?? [])].map((r) => r.toString()))).toEqual(['west']);
    // the manuscript beside it was never touched
    await expect(page.locator('.chapter-body p').nth(0)).toHaveText('See [[Vell]] today.');

    const [made] = readMarks(library);
    const cardIn = page.locator(`.hoard-pane-marks .hoard-mark[data-mark="${made.id}"]`);
    await cardIn.locator('textarea').fill('Because of the sunset.');
    await cardIn.locator('textarea').press('Control+Enter');
    await expect.poll(() => readMarks(library)[0].thread.map((e) => e.body)).toEqual(['Why west?', 'Because of the sunset.']);
    expect(await ctrlEnterReached(page)).toBe(0);
    await paneSettled(page);
    await page.locator(`.hoard-pane-marks .hoard-mark[data-mark="${made.id}"] button[data-action="Resolve"]`).click({ force: true });
    await expect.poll(() => readMarks(library)[0].state).toBe('resolved');
    await expect.poll(() => page.evaluate(() => CSS.highlights.has('hoard-pane-comment'))).toBe(false);

    // shown again, the page reads its comments from the sidecar
    await page.evaluate(() => window.hoard.wiki.pane.reload());
    await expect(page.locator(`.hoard-pane-marks .hoard-mark[data-mark="${made.id}"]`)).toContainText('resolved');
  } finally {
    await fixture.close();
  }
});

// Rule: what was typed in the page shown is saved before the Pages tree renames or moves
// that page, so it lands in the page under its new id and nothing typed is lost.
test('typing not yet saved goes with the page shown when the tree renames or moves it', async () => {
  const { fixture, page, library } = await pageBeside(TEXT);
  try {
    const tree = page.locator('.hoard-wiki-pane .hoard-tree');
    const row = (name) => tree.locator('.hoard-tree-name', { hasText: new RegExp(`^${name}`) }).first();
    await tree.getByRole('button', { name: 'Pages' }).click();
    await expect(row('Vell')).toBeVisible();

    // rename, straight after typing
    await caretAt(page, 'west');
    await page.keyboard.type(' bay');
    expect(await page.evaluate(() => window.hoard.paneMarks.state().editing.pending)).toBe(true);
    await page.evaluate(() => document.querySelector('.hoard-tree button[aria-label="Rename Vell"]').click());
    const field = tree.getByLabel('New title for “Vell”');
    await field.fill('Port');
    await field.press('Enter');
    await expect(tree.locator('.hoard-tree-status')).toHaveText(/^Renamed “Vell” to “Port”\./);
    expect(pageFile(library, 'wiki/Port.html')).toBe('<p data-block="b1">The harbour of Vell faces west bay.</p><p data-block="b2">Its keeper rows at dawn.</p>');
    await expect(page.locator(LINES).nth(0)).toHaveText('The harbour of Vell faces west bay.');
    expect(await page.evaluate(() => window.hoard.wiki.pane.currentPage())).toBe('wiki/Port.html');
    await expect(page.locator(paneAlert)).toHaveText('');

    // move, and type in the page while the move is under way
    await page.evaluate(() => document.querySelector('.hoard-tree button[aria-label="Move Port"]').click());
    const folder = tree.getByLabel(/^Folder in wiki to move/);
    await folder.fill('Places');
    await folder.press('Enter');
    await caretAt(page, 'keeper');
    await page.keyboard.type(' old');
    // saved at once, as a blur would, while the move may still be under way
    await page.evaluate(() => { window.hoard.paneMarks.flush(); });
    await expect(tree.locator('.hoard-tree-status')).toHaveText(/^Moved “Port”/);
    await expect.poll(() => pageFile(library, 'wiki/Places/Port.html')).toBe('<p data-block="b1">The harbour of Vell faces west bay.</p><p data-block="b2">Its keeper old rows at dawn.</p>');
    expect(await page.evaluate(() => window.hoard.wiki.pane.currentPage())).toBe('wiki/Places/Port.html');
    await expect(page.locator(paneAlert)).toHaveText('');

    // typing after the move is saved under the new id
    await caretAt(page, 'dawn');
    await page.keyboard.type(' and dusk');
    await expect.poll(() => pageFile(library, 'wiki/Places/Port.html')).toBe('<p data-block="b1">The harbour of Vell faces west bay.</p><p data-block="b2">Its keeper old rows at dawn and dusk.</p>');
  } finally {
    await fixture.close();
  }
});

// Holds every answer the window waits for on these channels until let through, so that a
// test can type at each point where a fast disk leaves no time to.
const holdReads = (fixture, channels) => fixture.app.evaluate(({ ipcMain }, channels) => {
  const real = ipcMain._invokeHandlers.get('plugin:invoke');
  globalThis.__waiting = [];
  ipcMain._invokeHandlers.set('plugin:invoke', async (e, id, channel, payload) => {
    const out = await real(e, id, channel, payload);
    if (channels.includes(channel)) await new Promise((resolve) => { globalThis.__waiting.push(resolve); });
    return out;
  });
}, channels);
const waiting = (fixture) => fixture.app.evaluate(() => globalThis.__waiting.length);
const letThrough = (fixture) => fixture.app.evaluate(() => { for (const go of globalThis.__waiting.splice(0)) go(); });

// Rule: letters typed in the page shown while the tree renames or moves it stay on the page,
// in order, and are saved: no redraw of the page writes over them, and nothing takes the
// keyboard from the writer.
for (const c of [
  { name: 'renames', press: 'Rename Vell', label: 'New title for “Vell”', to: 'Port', id: 'wiki/Port', told: /^Renamed “Vell”/ },
  { name: 'moves', press: 'Move Vell', label: /^Folder in wiki to move/, to: 'Places', id: 'wiki/Places/Vell', told: /^Moved “Vell”/ },
]) {
  test(`letters typed at every point while the tree ${c.name} the page stay on it, and so does the caret`, async () => {
    const { fixture, page, library } = await pageBeside(TEXT);
    try {
      const tree = page.locator('.hoard-wiki-pane .hoard-tree');
      await tree.getByRole('button', { name: 'Pages' }).click();
      await expect(tree.locator('.hoard-tree-name', { hasText: /^Vell/ }).first()).toBeVisible();
      await page.evaluate((name) => document.querySelector(`.hoard-tree button[aria-label="${name}"]`).click(), c.press);
      const field = tree.getByLabel(c.label);
      await field.fill(c.to);
      await holdReads(fixture, ['pages.list', 'pages.read']);
      await field.press('Enter');
      await caretAt(page, 'keeper');

      let typed = 0;
      const told = async () => c.told.test(await tree.locator('.hoard-tree-status').textContent());
      for (let turns = 0; !(await told()); turns++) {
        expect(turns, 'the change is done in the end').toBeLessThan(40);
        await expect.poll(async () => (await waiting(fixture)) > 0 || told()).toBe(true);
        if (typed < 6) await page.keyboard.type(' ahead'[typed++]);
        await letThrough(fixture);
      }
      expect(typed, 'there was a letter in more than one of the reads').toBeGreaterThan(2);
      // what is left of the words, and more, with no click in between
      await page.keyboard.type(' ahead'.slice(typed) + ' still');
      const words = 'Its keeper ahead still rows at dawn.';
      await expect(page.locator(LINES).nth(1)).toHaveText(words);
      const letting = setInterval(() => { letThrough(fixture).catch(() => {}); }, 50);
      try {
        await expect.poll(() => pageFile(library, `${c.id}.html`)).toBe(`<p data-block="b1">The harbour of Vell faces west.</p><p data-block="b2">${words}</p>`);
      } finally { clearInterval(letting); }
      await expect(page.locator(paneAlert)).toHaveText('');
    } finally {
      await fixture.close();
    }
  });
}

// Rule: the page is drawn again, to show a change made to its file elsewhere, only once
// every letter typed meanwhile is saved. Renaming a page it links to is such a change.
// `pause` is how long the writer stops at each read: past 0.8 s the letters' own save is due.
const LINKED = '<p data-block="b1">See [[Xray]] now.</p><p data-block="b2">Its keeper rows at dawn.</p>';
for (const c of [
  {
    name: 'a page it links to is renamed', to: 'See [[Yankee]] now.',
    ready: async (page) => {
      const tree = page.locator('.hoard-wiki-pane .hoard-tree');
      await tree.getByRole('button', { name: 'Pages' }).click();
      await expect(tree.locator('.hoard-tree-name', { hasText: /^Xray/ }).first()).toBeVisible();
      await page.evaluate(() => document.querySelector('.hoard-tree button[aria-label="Rename Xray"]').click());
      await tree.getByLabel('New title for “Xray”').fill('Yankee');
    },
    change: (page) => page.evaluate(() => document.querySelector('.hoard-tree-submit').click()),
  },
  {
    name: 'its file is changed elsewhere', to: 'See [[Xray]] then.',
    ready: async () => {},
    change: (_page, library) => writeFile(path.join(library, ...VELL.split('/')), LINKED.replace('now.', 'then.')),
  },
]) {
  for (const pause of [0, 1000]) {
    test(`letters typed while ${c.name} stay on the page, ${pause} ms at each read`, async () => {
      const { fixture, page, library } = await pageBeside(LINKED, { extra: { 'wiki/Xray.html': '<p data-block="x1">Xray.</p>' } });
      try {
        await c.ready(page);
        await holdReads(fixture, ['pages.list', 'pages.read']);
        await c.change(page, library);
        await caretAt(page, 'keeper');
        await page.keyboard.type(' ');
        // a letter at each read, until none comes: the page has been drawn with the letters in it
        let letters = '';
        const read = () => expect.poll(() => waiting(fixture), { timeout: 2000 }).toBeGreaterThan(0).then(() => true, () => false);
        while (letters.length < 8 && await read()) {
          await page.keyboard.type('abcdefgh'[letters.length]);
          letters = 'abcdefgh'.slice(0, letters.length + 1);
          await page.waitForTimeout(pause);
          await letThrough(fixture);
        }
        expect(letters.length, 'there was a letter in more than one of the reads').toBeGreaterThan(2);
        const letting = setInterval(() => { letThrough(fixture).catch(() => {}); }, 50);
        try {
          await expect(page.locator(LINES).nth(0)).toHaveText(c.to);
          await page.keyboard.type(' still');
          const words = `Its keeper ${letters} still rows at dawn.`;
          await expect(page.locator(LINES).nth(1)).toHaveText(words);
          await expect.poll(() => pageFile(library)).toBe(`<p data-block="b1">${c.to}</p><p data-block="b2">${words}</p>`);
        } finally { clearInterval(letting); }
        await expect(page.locator(paneAlert)).toHaveText('');
      } finally {
        await fixture.close();
      }
    });
  }
}

// Rule: a paragraph another device adds to the page stays in it, however much the writer
// types before the pane has shown it.
test('a paragraph added to the page elsewhere is kept by every save made here', async () => {
  const { fixture, page, library } = await pageBeside(TEXT);
  const NEW = '<p data-block="n1">New from elsewhere.</p>';
  const [first, second] = TEXT.split(/(?<=<\/p>)/);
  try {
    await holdReads(fixture, ['pages.list']);
    await writeFile(path.join(library, ...VELL.split('/')), first + NEW + second);
    await caretAt(page, 'keeper');
    await page.keyboard.type(' one');
    const has = (words) => first + NEW + second.replace('keeper', `keeper ${words}`);
    await expect.poll(() => pageFile(library), 'the first save').toBe(has('one'));
    // the pane is reading the page again, and does not show the new paragraph yet
    await expect.poll(() => waiting(fixture)).toBeGreaterThan(0);
    await expect(page.locator(LINES)).toHaveCount(2);
    await page.keyboard.type(' two');
    const letting = setInterval(() => { letThrough(fixture).catch(() => {}); }, 50);
    try {
      await expect.poll(() => pageFile(library), 'the second').toBe(has('one two'));
      await expect(page.locator(LINES)).toHaveText(['The harbour of Vell faces west.', 'New from elsewhere.', 'Its keeper one two rows at dawn.']);
      await page.keyboard.type(' three');
      await expect.poll(() => pageFile(library), 'one after it is shown').toBe(has('one two three'));
    } finally { clearInterval(letting); }
    await expect(page.locator(paneAlert)).toHaveText('');
  } finally {
    await fixture.close();
  }
});

// Rule: a save that is refused gives the writer back every word it did not write, however
// long the paragraph: the page is shown again as the file has it, so nothing else holds them.
test('a refused save gives a long paragraph back to its last word', async () => {
  const long = `<p data-block="b1">${'The harbour wall runs on past the boats. '.repeat(10)}West.</p>`;
  const { fixture, page, library } = await pageBeside(`${long}<p data-block="b2">Its keeper rows at dawn.</p>`);
  const theirs = `${long}<p data-block="b2">Its keeper sleeps at dawn.</p>`;
  try {
    await writeFile(path.join(library, ...VELL.split('/')), theirs);
    // typed at its end, and the paragraph changed elsewhere joined onto it, in one save
    await caretAt(page, 'West.');
    await page.keyboard.type(' Kiwi');
    await page.keyboard.press('Delete');
    await expect(page.locator(paneAlert)).toContainText('was not saved');
    await expect(page.locator(LINES).nth(1)).toHaveText('Its keeper sleeps at dawn.');
    expect(pageFile(library)).toBe(theirs);
    await expect(page.locator(keptWords)).toContainText(`${'The harbour wall runs on past the boats. '.repeat(10)}West. Kiwi`);
  } finally {
    await fixture.close();
  }
});

// Rule: the page shown drawn again, renamed here, leaves the box the writer is typing in as
// it is: its words, the keyboard in it, and what it is sent for.
for (const c of [
  {
    name: 'a comment', librarian: false, box: '#hoard-pane-compose-text',
    begin: async (page) => { await selectIn(page, 'dawn'); await page.locator('.hoard-pane-add').click({ force: true }); },
    kept: (marks) => marks.map((m) => [m.anchor.exact, m.thread[0].body]), is: (words) => [['dawn', words]],
  },
  {
    name: 'a reply', librarian: false, box: '.hoard-reply',
    begin: async (page) => {
      await selectIn(page, 'dawn');
      await page.locator('.hoard-pane-add').click({ force: true });
      await page.keyboard.type('First.');
      await page.keyboard.press('Control+Enter');
      await page.locator('.hoard-mark .hoard-reply').click();
    },
    kept: (marks) => marks[0].thread.map((t) => t.body), is: (words) => ['First.', words],
  },
  {
    name: 'a suggestion', librarian: true, box: '#hoard-pane-suggest-text',
    begin: async (page) => { await selectIn(page, 'dawn'); await page.locator('.hoard-pane-suggest').click({ force: true }); await page.keyboard.press('Control+a'); },
    kept: (marks) => marks.map((m) => [m.anchor.exact, m.proposed]), is: (words) => [['dawn', words]],
  },
]) {
  test(`${c.name} being typed while the page is renamed stays in its box, and is sent from there`, async () => {
    const { fixture, page, library } = await pageBeside(TEXT, { librarian: c.librarian });
    try {
      const tree = page.locator('.hoard-wiki-pane .hoard-tree');
      await tree.getByRole('button', { name: 'Pages' }).click();
      await expect(tree.locator('.hoard-tree-name', { hasText: /^Vell/ }).first()).toBeVisible();
      await page.evaluate(() => document.querySelector('.hoard-tree button[aria-label="Rename Vell"]').click());
      await tree.getByLabel('New title for “Vell”').fill('Port');
      await c.begin(page);
      await page.keyboard.type('noon');
      await expect(page.locator(c.box)).toHaveValue('noon');
      await page.evaluate(() => document.querySelector('.hoard-tree-submit').click());
      await expect(tree.locator('.hoard-tree-status')).toHaveText(/^Renamed “Vell”/);
      await expect(page.locator('.hoard-wiki-title')).toHaveText('Port');
      await expect(page.locator(c.box)).toBeFocused();
      await page.keyboard.type(' and later');
      await expect(page.locator(c.box)).toHaveValue('noon and later');
      await page.keyboard.press('Control+Enter');
      await expect.poll(() => { const marks = readMarks(library, 'wiki/Port.html'); return marks.length ? c.kept(marks) : []; }).toEqual(c.is('noon and later'));
      await expect(page.locator(c.box === '.hoard-reply' ? '.hoard-pane-marks .hoard-alert' : paneAlert)).toHaveText('');
    } finally {
      await fixture.close();
    }
  });
}

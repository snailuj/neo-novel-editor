import { test, expect } from '@playwright/test';
import { EDITOR, launchVault, note, onDisk, openNote } from '../support/notes-vault.mjs';
import { NOTE_LINES, clickOn, dragOver, marked, readMarks } from '../support/pane-page.mjs';

// Comments, suggestions and links on the words of a table's cells (marks/note-words.ts,
// marks/note-signs.ts, note-editor/cells.ts), with a real pointer and real keys. The rule: a
// cell's words are the note's words, so all that is done to a paragraph's is done to a
// cell's, on the words the writer chose and on no others.

const BY = 'author="Quill" date="2026-11-02T08:15:00Z"';
const ID = 'lore/Stones.html';
const FIRST = `{${BY}~~inland~>the north shore~~}`;
const SECOND = `{${BY}++ By boat.++}`;
const TABLE = `<table>
<tr><th>Stone</th><th>From</th></tr>
<tr><td>Grey stone here</td><td>From ${FIRST} quarry</td></tr>
<tr><td>[[Granite]] is hard</td><td>Grey stone here${SECOND}</td></tr>
<tr><td>Flint</td><td>The <b>chalk</b> pit</td></tr>
</table>`;
const BOX = '<div>A boxed <a href="Granite.html">note</a> on boats.</div>';
const NOTES = {
  [ID]: note('Stones', `<p>The keepers read the tide tables daily.</p>\n${TABLE}\n${BOX}\n<p>The last of it.</p>`),
  'lore/Granite.html': note('Granite', '<p>Hard.</p>'),
};
const COMMENT = 'hoard-pane-comment';
const PANE = '#notes-page';
const cell = (page, row, col) => page.locator(`${EDITOR} .hne-table tr`).nth(row).locator('td, th').nth(col);
const file = (library) => onDisk(library, ID);
/** The words of each comment but those that a test begins with. */
const exact = (library) => readMarks(library, ID).map(({ anchor }) => anchor.exact).filter((words) => words !== 'keepers').toSorted();
const cards = (page) => page.locator('.hoard-typed-card:visible');

/** Words of the note brought into sight first, as a writer would. */
const seen = (page, words) => page.locator(NOTE_LINES, { hasText: words }).filter({ visible: true }).first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
const drag = async (page, words) => { await seen(page, words); await dragOver(page, words); };
const click = async (page, words) => { await seen(page, words); await clickOn(page, words); };

async function withStones(run, notes = NOTES) {
  const vault = await launchVault({ notes });
  try {
    await openNote(vault.page, 'Stones', 'Lore');
    await expect(cell(vault.page, 0, 0)).toHaveText('Stone');
    await run(vault);
  } finally {
    await vault.fixture.close();
  }
}

/** The words selected in the note given a comment from the button. */
async function comment(page, said) {
  await page.locator(PANE).getByRole('button', { name: 'Comment on selection' }).click();
  await page.keyboard.type(said);
  await page.keyboard.press('Control+Enter');
}

/** The row and column of the cell that a highlight is drawn in. */
const drawnIn = (page, name) => page.evaluate((name) => [...CSS.highlights.get(name) ?? []].map((range) => {
  const td = range.startContainer.parentElement.closest('td, th');
  return td && [td.parentElement.rowIndex, td.cellIndex];
}), name);

const BEFORE = {
  'as the first act in the note': async () => {},
  'after a comment on words of the text': async (page) => { await drag(page, 'keepers'); await comment(page, 'Who?'); await expect.poll(() => marked(page, COMMENT)).toEqual(['keepers']); },
  'after a press in a Reply box': async (page) => {
    await drag(page, 'keepers');
    await comment(page, 'Who?');
    await page.locator(`${PANE} .hoard-mark textarea`).first().click();
  },
  'after words selected in another cell': async (page) => { await drag(page, 'pit'); },
};
for (const [when, before] of Object.entries(BEFORE)) {
  test(`${when}, a comment on words dragged over in a cell is on those words, in that cell`, async () => {
    await withStones(async ({ page, library }) => {
      await before(page);
      await drag(page, 'stone here');
      await comment(page, 'Which?');
      await expect.poll(() => exact(library)).toEqual(['stone here']);
      await expect.poll(async () => (await marked(page, COMMENT)).filter((words) => words !== 'keepers')).toEqual(['stone here']);
      expect((await drawnIn(page, COMMENT)).filter(Boolean)).toEqual([[1, 0]]);
      // and so is one on the words of a block shown whole
      await page.locator(`${EDITOR} .hne-block`).evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await dragOver(page, 'on boats');
      await comment(page, 'Which boats?');
      await expect.poll(() => exact(library)).toEqual(['on boats', 'stone here']);
      await drag(page, 'Flint');
      await comment(page, 'Where?');
      await expect.poll(() => exact(library)).toEqual(['Flint', 'on boats', 'stone here']);
      expect(file(library)).toBe(NOTES[ID]);
    });
  });
}

test('a comment is on the same words when they stand in two cells, when they are chosen from the keyboard, and stays on them as the cell is typed in', async () => {
  await withStones(async ({ page, library }) => {
    await click(page, 'By boat');
    await page.keyboard.press('Home');
    for (let i = 0; i < 'Grey stone'.length; i++) await page.keyboard.press('Shift+ArrowRight');
    await comment(page, 'Which?');
    await expect.poll(() => drawnIn(page, COMMENT)).toEqual([[2, 1]]);
    expect(await marked(page, COMMENT)).toEqual(['Grey stone']);
    await cell(page, 2, 1).click();
    await page.keyboard.press('Home');
    await page.keyboard.type('Pale ');
    await expect.poll(() => marked(page, COMMENT)).toEqual(['Grey stone']);
    await expect.poll(() => file(library)).toBe(NOTES[ID].replace('Grey stone here{', 'Pale Grey stone here{'));
    // the card shows its words from wherever the writer is, and its words show the card
    await click(page, 'The last');
    await page.locator(`${PANE} .hoard-mark`).getByRole('button', { name: /Grey stone/ }).click();
    await expect.poll(() => drawnIn(page, 'hoard-pane-active')).toEqual([[2, 1]]);
    // out of the cell its words are drawn afresh, and the comment is still on them
    await click(page, 'The last');
    await expect.poll(() => drawnIn(page, COMMENT)).toEqual([[2, 1]]);
    expect(await marked(page, COMMENT)).toEqual(['Grey stone']);
  });
});

test('a comment on words beside a cell\'s suggestion is drawn on them and on no sign beside them, with the cell typed in and not', async () => {
  await withStones(async ({ page, library }) => {
    const both = async (words) => {
      await expect.poll(() => exact(library)).toEqual(words);
      await expect.poll(async () => (await marked(page, COMMENT)).toSorted()).toEqual(words);
    };
    await drag(page, 'quarry');
    await comment(page, 'Which?');
    await both(['quarry']);
    await click(page, 'quarry');
    await expect(cell(page, 1, 1)).toHaveClass(/hne-cell-on/);
    await both(['quarry']);
    // from the end of the line to where the suggestion's own words begin
    await click(page, 'By boat');
    await page.keyboard.press('End');
    for (let i = 0; i < 'By boat.'.length; i++) await page.keyboard.press('Shift+ArrowLeft');
    await comment(page, 'Whose?');
    await both(['By boat.', 'quarry']);
    await click(page, 'Flint');
    await both(['By boat.', 'quarry']);
    // all of a cell that ends in one: the sign after its last word is left out, as in a paragraph
    await click(page, 'By boat');
    await page.keyboard.press('Control+a');
    await comment(page, 'All?');
    await expect.poll(() => exact(library)).toEqual(['By boat.', `Grey stone here{${BY}++ By boat.`, 'quarry']);
  });
});

test('a press on a block shown whole leaves no words of a cell chosen, so a comment asked for then is refused with words', async () => {
  await withStones(async ({ page, library }) => {
    await drag(page, 'pit');
    await page.locator(`${EDITOR} .hne-block`).click({ position: { x: 40, y: 20 } });
    await page.locator(PANE).getByRole('button', { name: 'Comment on selection' }).click();
    await expect(page.locator(PANE).getByRole('alert')).toHaveText('Select some words in the page above, then choose Comment on selection.');
    expect(exact(library)).toEqual([]);
  });
});

test('[[a name]] in a cell is a link, whether or not the cell is typed in, and one press follows it once', async () => {
  await withStones(async ({ page, library }) => {
    const link = cell(page, 2, 0).locator('.hne-link');
    await expect(link).toHaveText('[[Granite]]');
    await click(page, 'is hard');
    await expect(cell(page, 2, 0)).toHaveClass(/hne-cell-on/);
    await expect(link).toHaveText('[[Granite]]');
    await click(page, 'Granite');
    await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText('Granite');
    await openNote(page, 'Stones');
    await click(page, 'Granite');
    await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText('Granite');
    await openNote(page, 'Stones');
    // and from the keyboard
    await click(page, 'is hard');
    await page.keyboard.press('Home');
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText('Granite');
    expect(file(library)).toBe(NOTES[ID]);
  });
});

test('a suggestion in a cell is drawn without its signs, and Accept, Decline and Undo act on the one chosen', async () => {
  await withStones(async ({ page, library }) => {
    const drawn = async (row, col) => [(await cell(page, row, col).innerText()).trim(), await cell(page, row, col).locator('del, ins').allTextContents()];
    expect(await drawn(1, 1)).toEqual(['From inlandthe north shore quarry', ['inland', 'the north shore']]);
    expect(await drawn(2, 1)).toEqual(['Grey stone here By boat.', [' By boat.']]);
    // typed in, it is drawn the same
    await click(page, 'By boat');
    await expect(cell(page, 2, 1)).toHaveClass(/hne-cell-on/);
    expect(await drawn(2, 1)).toEqual(['Grey stone here By boat.', [' By boat.']]);
    // and so it is once the caret has gone elsewhere
    await click(page, 'Flint');
    await expect(cell(page, 2, 1)).not.toHaveClass(/hne-cell-on/);
    expect(await drawn(2, 1)).toEqual(['Grey stone here By boat.', [' By boat.']]);
    await expect(cards(page)).toHaveCount(2);
    await cards(page).nth(1).getByRole('button', { name: 'Accept' }).click();
    const accepted = NOTES[ID].replace(SECOND, ' By boat.');
    await expect.poll(() => file(library)).toBe(accepted);
    await expect(cell(page, 2, 1)).toHaveText('Grey stone here By boat.');
    await expect(cell(page, 1, 1).locator('ins')).toHaveText('the north shore');
    await page.locator(PANE).getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => file(library)).toBe(NOTES[ID]);
    await expect(cell(page, 2, 1).locator('ins')).toHaveText(' By boat.');
    await cards(page).nth(0).getByRole('button', { name: 'Decline' }).click();
    await expect.poll(() => file(library)).toBe(NOTES[ID].replace(FIRST, 'inland'));
    await expect(cell(page, 1, 1)).toHaveText('From inland quarry');
    await expect(cell(page, 2, 1).locator('ins')).toHaveText(' By boat.');
  });
});

test('keys beside and in a cell\'s suggestion keep its signs whole, and arrows pass them and leave the cell', async () => {
  await withStones(async ({ page, library }) => {
    await click(page, 'By boat');
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await expect.poll(() => file(library)).toMatch(/ By boat\.(?:!\+\+\}|\+\+\}!)<\/td>/);
    expect(file(library).replace('!<', '<').replace('!++}', '++}')).toBe(NOTES[ID]);
    for (let i = 0; i < 'By boat.!'.length; i++) await page.keyboard.press('Backspace');
    // its words gone, so is the suggestion
    await expect.poll(() => file(library)).toBe(NOTES[ID].replace(SECOND, ''));
    await click(page, 'north shore');
    await page.keyboard.press('Home');
    for (let i = 0; i < 'From inland'.length; i++) await page.keyboard.press('Delete');
    await expect.poll(() => file(library)).not.toContain('inland');
    await expect(cell(page, 1, 1)).toHaveText(/the north shore quarry$/);
    expect(await cell(page, 1, 1).innerText()).not.toMatch(/[{}~]|author/);
    expect(file(library)).toMatch(/<td>(?:\{author="Quill" date="[^"]*"~~~>the north shore~~\}|the north shore) quarry<\/td>|\+\+the north shore\+\+\} quarry/);
  });
});

test('an arrow goes on out of a cell that ends in a suggestion, and out of a line that ends in one into the table', async () => {
  const notes = { ...NOTES, [ID]: note('Stones', `<p>The keepers{${BY}++ read++}</p>\n<table>\n<tr><td>{${BY}++one++}</td><td>two</td></tr>\n</table>\n<p>{${BY}++End++}</p>`) };
  const at = (page) => page.evaluate(() => { const td = document.activeElement.closest('.hne-table td'); return td ? td.cellIndex : 'text'; });
  const vault = await launchVault({ notes });
  try {
    const { page, library } = vault;
    await openNote(page, 'Stones', 'Lore');
    await click(page, 'read');
    const seen = [];
    for (let i = 0; i < 16; i++) { await page.keyboard.press('ArrowRight'); seen.push(await at(page)); }
    expect(seen.filter((place, i) => place !== seen[i - 1])).toEqual(['text', 0, 1, 'text']);
    const back = [];
    for (let i = 0; i < 16; i++) { await page.keyboard.press('ArrowLeft'); back.push(await at(page)); }
    expect(back.filter((place, i) => place !== back[i - 1])).toEqual(['text', 1, 0, 'text']);
    expect(onDisk(library, ID)).toBe(notes[ID]);
  } finally {
    await vault.fixture.close();
  }
});

test('words copied from a cell are the words shown, with no half of a sign', async () => {
  await withStones(async ({ app, page, library }) => {
    const held = async () => { await page.keyboard.press('Control+c'); return app.evaluate(({ clipboard }) => ({ text: clipboard.readText(), html: clipboard.readHTML() })); };
    await seen(page, 'By boat');
    for (const text of ['the north', 'shore quarry', 'stone here By']) {
      await dragOver(page, text);
      const { text: got, html } = await held();
      expect(got).toBe(text);
      expect(html).not.toMatch(/[{}]|author|~/);
    }
    // a whole suggestion is copied with its signs, as in the text, and read without them
    await click(page, 'By boat');
    await page.keyboard.press('Control+a');
    const { text, html } = await held();
    expect(text).toBe('Grey stone here By boat.');
    expect(html).toContain(SECOND);
    expect(file(library)).toBe(NOTES[ID]);
  });
});

test('Ctrl+Z changes only the text the keyboard is in, cells included', async () => {
  await withStones(async ({ page, library }) => {
    await click(page, 'Flint');
    await page.keyboard.press('End');
    await page.keyboard.type(' too');
    const typed = NOTES[ID].replace('Flint', 'Flint too');
    await expect.poll(() => file(library)).toBe(typed);
    // from a comment's box, the note stays and the box's own words go
    await drag(page, 'chalk');
    await page.locator(PANE).getByRole('button', { name: 'Comment on selection' }).click();
    await page.keyboard.type('Why');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(1000);
    expect(file(library)).toBe(typed);
    await page.keyboard.press('Escape');
    // Accept is not typing, so Ctrl+Z in the cell takes back the words typed and leaves it
    await cards(page).nth(0).getByRole('button', { name: 'Accept' }).click();
    const accepted = typed.replace(FIRST, 'the north shore');
    await expect.poll(() => file(library)).toBe(accepted);
    await click(page, 'Flint');
    await page.keyboard.press('Control+z');
    await expect.poll(() => file(library)).toBe(accepted.replace('Flint too', 'Flint'));
    await page.keyboard.press('Control+y');
    await expect.poll(() => file(library)).toBe(accepted);
  });
});

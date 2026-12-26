import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LINES, PAGE, pageAuthors, pageBeside, pageFile, readMarks, selectIn } from '../support/pane-page.mjs';

// Suggestions typed in an ordinary HTML note (marks/typed-lines.ts, marks/typed-cards.ts,
// ripple/typed-notes.ts), with real keys and clicks. Rules: drawing them changes neither
// the text of a line nor the file; one settled changes only its own bytes, as the writer's;
// many are settled in a row from the keyboard, one press each; each choice has a way back;
// a note changed elsewhere is never written over; the notes that have some are listed,
// each with how many.

const NOTE = 'lore/Harbour.html';
const BY = 'author="Quill" date="2026-11-02T08:15:00Z"';
const HARBOUR = `<!doctype html>
<meta charset="utf-8">
<title>Harbour</title>
<body>
<h1>Harbour</h1>

<p>The wall is {${BY}~~timber~>stone from <a href="Quarry.html">the Quarry</a>~~} &amp; old.{${BY}++ It leans.++}</p>

<p>{${BY}++The bell rings at <em>every</em> tide.++}</p>

<p>The keeper {${BY}--never --}sleeps {${BY}==above the lamp==}{${BY}&gt;&gt;Below it, on the second page.&lt;&lt;}.</p>

<ul>
<li>Boats</li>
<li>Ropes{${BY}++</li>
<li>Nets, <a href="Quarry.html">weighted</a></li>
<li>Bells++}</li>
</ul>

<p>{${BY}++- Lamps++}</p>

<p>{${BY}++A <strong>red++} flag</strong> is flown.</p>
</body>
`;
const LANTERN = `<!doctype html>\n<title>Lantern</title>\n<body>\n<p>Lit at {${BY}++dusk++}.</p>\n</body>\n`;
const extra = {
  [NOTE]: HARBOUR,
  'lore/Quarry.html': '<!doctype html>\n<title>Quarry</title>\n<body>\n<p>Grey stone.</p>\n</body>\n',
  'projects/Lantern.html': LANTERN,
};
const CARDS = '.hoard-typed-card';
const file = (library, id = NOTE) => pageFile(library, id);
const card = (page, title) => page.locator(CARDS, { has: page.locator('.hoard-quote', { hasText: title }) });
/** What the reader sees on a line: its words that are not hidden. */
const seen = (page, line) => page.locator(LINES).nth(line).evaluate((p) => p.innerText);
const status = (page) => page.locator('.hoard-typed-said');

async function withNote(run, options = {}) {
  const beside = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra: { ...extra, ...options.extra } });
  const { fixture, page } = beside;
  try {
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), options.open ?? NOTE);
    await expect(page.locator(CARDS)).toHaveCount(options.cards ?? 9);
    // whose the page is has been read, so a choice can be saved
    await expect(page.getByRole('button', { name: 'Edit this note' })).toBeVisible();
    await run(beside);
  } finally {
    await fixture.close();
  }
}

test('suggestions are drawn without their signs, and neither a line\'s text nor the file changes', async () => {
  await withNote(async ({ page, library }) => {
    expect(await seen(page, 1)).toBe('The wall is timberstone from the Quarry & old. It leans.');
    expect(await seen(page, 2)).toBe('The bell rings at every tide.');
    // the text the comments are placed by is the file's, signs and all
    await expect(page.locator(LINES).nth(2)).toHaveText(`{${BY}++The bell rings at every tide.++}`);
    await expect(page.locator(`${LINES} del`)).toHaveText(['timber', 'never ']);
    await expect(page.locator(`${LINES} .hoard-wiki-link`)).toHaveText(['the Quarry', 'weighted']);
    await expect(page.locator(LINES).nth(2)).toHaveClass(/hoard-typed-added/);
    // the line whose suggestion is only a part of it is not drawn as a new one
    await expect(page.locator(LINES).nth(1)).not.toHaveClass(/hoard-typed-added/);
    await expect(page.locator(`${CARDS} .hoard-quote`)).toHaveText([
      'Replace', 'Insert', 'Insert paragraph', 'Delete', 'Highlight', 'Comment on “above the lamp”', 'Insert list item', 'Insert list item', 'Insert']);
    await expect(card(page, 'Replace').locator('.hoard-typed-change')).toHaveText('timber stone from the Quarry');
    await expect(card(page, 'Replace').locator('.hoard-who')).toContainText(/^Quill · .*2026/);
    await expect(card(page, 'Highlight').getByRole('button')).toHaveText(['Dismiss', 'Show']);
    if (process.env.TYPED_SHOT) {
      await page.evaluate(() => { document.body.classList.add('light'); document.querySelector('.hoard-wiki-title').scrollIntoView(); });
      await card(page, 'Replace').hover();
      await page.screenshot({ path: process.env.TYPED_SHOT });
    }
    // a comment of the app's own, made on that line, sits on the words it was made on
    await selectIn(page, 'every');
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await page.locator('#hoard-pane-compose-text').fill('Every one?');
    await page.locator('#hoard-pane-compose-text').press('Control+Enter');
    await expect.poll(() => readMarks(library, NOTE).map((m) => m.anchor.exact)).toEqual(['every']);
    await expect.poll(() => page.evaluate(() => [...CSS.highlights.get('hoard-pane-comment') ?? []].map(String))).toEqual(['every']);
    expect(file(library)).toBe(HARBOUR);
  });
});

test('a line with a raw closer before a tag, or an entity by name, is drawn as the rest are', async () => {
  const lines = '<p>The buoy {>>Red?<<} is <em>new</em>.</p>\n<p>The caf&eacute; {++ros&eacute; ++}opens {--late--}.</p>';
  await withNote(async ({ page }) => {
    expect(await seen(page, 0)).toBe('The buoy Red? is new.');
    expect(await seen(page, 1)).toBe('The caf\u00e9 ros\u00e9 opens late.');
    await expect(page.locator(`${LINES} ins`)).toHaveText(['ros\u00e9 ']);
    await expect(card(page, 'Insert').locator('.hoard-typed-change')).toHaveText('ros\u00e9');
  }, { open: 'lore/Buoy.html', cards: 3, extra: { 'lore/Buoy.html': `<!doctype html>\n<title>Buoy</title>\n<body>\n${lines}\n</body>\n` } });
});

test('accept and decline each change only the suggestion\'s own bytes, as the writer\'s, and Undo brings it back', async () => {
  await withNote(async ({ page, library }) => {
    await card(page, 'Replace').getByRole('button', { name: /^Accept: replace/ }).click();
    const one = HARBOUR.replace(`{${BY}~~timber~>stone from <a href="Quarry.html">the Quarry</a>~~}`, 'stone from <a href="Quarry.html">the Quarry</a>');
    await expect.poll(() => file(library)).toBe(one);
    await expect(page.locator(CARDS)).toHaveCount(8);
    await expect(status(page)).toHaveText('Accepted. 8 suggestions left.');
    expect(await seen(page, 1)).toBe('The wall is stone from the Quarry & old. It leans.');

    // a whole paragraph declined goes with its line and one blank line
    await card(page, 'Insert paragraph').getByRole('button', { name: /^Decline/ }).click();
    const two = one.replace(`<p>{${BY}++The bell rings at <em>every</em> tide.++}</p>\n\n`, '');
    await expect.poll(() => file(library)).toBe(two);
    await expect(page.locator(CARDS)).toHaveCount(7);

    // a highlight is dismissed and keeps its words, and its comment then stands alone
    await card(page, 'Highlight').getByRole('button', { name: /^Dismiss/ }).click();
    const three = two.replace(`{${BY}==above the lamp==}`, 'above the lamp');
    await expect.poll(() => file(library)).toBe(three);
    await expect(card(page, 'Comment').locator('.hoard-quote')).toHaveText('Comment');
    await card(page, 'Comment').getByRole('button', { name: /^Dismiss/ }).click();
    await expect.poll(() => file(library)).toBe(three.replace(`{${BY}&gt;&gt;Below it, on the second page.&lt;&lt;}`, ''));

    // each choice is undone in turn, back to the note as it was
    for (const before of [three, two, one, HARBOUR]) {
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect.poll(() => file(library)).toBe(before);
    }
    await expect(page.locator(CARDS)).toHaveCount(9);
    await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
    await expect.poll(() => pageAuthors(library, NOTE)[0], { timeout: 10_000 }).toBe('Ada Author');
  });
});

test('a list item asked for joins the list above it, and a suggestion across items keeps each item on its line', async () => {
  await withNote(async ({ page, library }) => {
    const items = card(page, 'Insert list item');
    await expect(items.nth(1).locator('.hoard-typed-change')).toHaveText('Lamps');
    await items.nth(1).getByRole('button', { name: /^Accept/ }).click();
    const lamps = HARBOUR.replace(`Bells++}</li>\n</ul>\n\n<p>{${BY}++- Lamps++}</p>`, 'Bells++}</li>\n<li>Lamps</li>\n</ul>');
    expect(lamps).not.toBe(HARBOUR);
    await expect.poll(() => file(library)).toBe(lamps);
    await expect(items).toHaveCount(1);
    await items.getByRole('button', { name: /^Accept/ }).click();
    const nets = lamps.replace(`Ropes{${BY}++</li>`, 'Ropes</li>').replace('Bells++}', 'Bells');
    await expect.poll(() => file(library)).toBe(nets);
    await expect(items).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(items).toHaveCount(1);
    await items.getByRole('button', { name: /^Decline/ }).click();
    await expect.poll(() => file(library)).toBe(nets.replace('<li>Nets, <a href="Quarry.html">weighted</a></li>\n<li>Bells</li>\n', ''));

    // a numbered one is drawn with its number, and starts a list where there is none to join
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), 'lore/Steps.html');
    await expect(page.locator(LINES).nth(1)).toHaveAttribute('data-n', '1');
    expect(await seen(page, 1)).toBe('Cast off');
    await items.getByRole('button', { name: /^Accept/ }).click();
    await expect.poll(() => file(library, 'lore/Steps.html')).toBe('<!doctype html>\n<title>Steps</title>\n<body>\n<p>In order.</p>\n<ol>\n<li>Cast off</li>\n</ol>\n</body>\n');
  }, { extra: { 'lore/Steps.html': '<!doctype html>\n<title>Steps</title>\n<body>\n<p>In order.</p>\n<p>{++1. Cast off++}</p>\n</body>\n' } });
});

test('many are settled in a row from the keyboard, one for each press, and the focus is never lost', async () => {
  await withNote(async ({ page, library }) => {
    const focused = () => page.evaluate(() => {
      const at = document.activeElement;
      return [at.dataset.action ?? at.className, at.closest('.hoard-typed-card')?.getAttribute('aria-label') ?? ''];
    });
    await card(page, 'Replace').getByRole('button', { name: /^Accept/ }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator(CARDS)).toHaveCount(8);
    await expect.poll(focused).toEqual(['Accept', 'Insert, 1 of 8']);
    // a key held down, and the second click of a double click, settle no more
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect.poll(focused).toEqual(['Accept', 'Insert paragraph, 1 of 7']);
    await card(page, 'Insert paragraph').getByRole('button', { name: /^Accept/ }).click();
    // after the pointer it is the next card that has it, not one of its choices
    const deleteCard = ['sticky hoard-mark hoard-typed-card', 'Delete, 1 of 6'];
    await expect.poll(focused).toEqual(deleteCard);
    // the second click lands once the next card has taken the first one's place
    const box = await card(page, 'Delete').getByRole('button', { name: /^Accept/ }).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await page.waitForTimeout(400);
    await expect(page.locator(CARDS)).toHaveCount(6);
    await expect.poll(focused).toEqual(deleteCard);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    // the highlight offers no Accept, so its card takes the focus and says what it is
    await expect.poll(focused).toEqual(['sticky hoard-mark hoard-typed-card', 'Highlight, 1 of 5']);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect.poll(focused).toEqual(['Dismiss', 'Comment on “above the lamp”, 1 of 4'].map((t) => t.replace(' on “above the lamp”', '')));
    await page.keyboard.press('Enter');
    await expect.poll(focused).toEqual(['sticky hoard-mark hoard-typed-card', 'Insert list item, 1 of 3']);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect.poll(focused).toEqual(['Accept', 'Insert list item, 1 of 2']);
    await page.keyboard.press('Enter');
    await expect.poll(focused).toEqual(['Accept', 'Insert, 1 of 1']);

    // one whose decline would break the note's formatting says why, changes nothing and leaves its card with the focus
    const before = file(library);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator('.hoard-typed-cards .hoard-typed-problem')).toContainText('This cannot be declined here');
    await expect.poll(focused).toEqual(['sticky hoard-mark hoard-typed-card', 'Insert, 1 of 1']);
    expect(file(library)).toBe(before);
    await page.keyboard.press('Tab');
    await expect.poll(focused).toEqual(['Accept', 'Insert, 1 of 1']);
    await page.keyboard.press('Enter');
    await expect.poll(() => file(library)).toContain('<p>A <strong>red flag</strong> is flown.</p>');
    await expect(page.locator(CARDS)).toHaveCount(0);
    await expect(page.locator('.hoard-typed-cards .hoard-typed-problem')).toHaveCount(0);

    // none left: the next note that has some is one press away
    await expect(page.getByRole('button', { name: 'Next note: Lantern (1)' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.hoard-wiki-title')).toHaveText('Lantern');
    await expect.poll(focused).toEqual(['sticky hoard-mark hoard-typed-card', 'Insert, 1 of 1']);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator('.hoard-typed-onward')).toHaveText('No other note has suggestions waiting.');
    await expect(page.locator('.hoard-typed-cards h4')).toBeFocused();
    expect(file(library, 'projects/Lantern.html')).toBe(LANTERN.replace(`{${BY}++dusk++}`, 'dusk'));
  });
});

test('a note changed elsewhere keeps that change, and one changed in the same place is shown again with nothing written', async () => {
  await withNote(async ({ page, library }) => {
    const elsewhere = (text) => writeFile(path.join(library, ...NOTE.split('/')), text);
    const grown = HARBOUR.replace('<li>Boats</li>', '<li>Boats and barges</li>');
    await elsewhere(grown);
    await card(page, 'Delete').getByRole('button', { name: /^Accept/ }).click();
    const settled = grown.replace(`{${BY}--never --}`, '');
    await expect.poll(() => file(library)).toBe(settled);
    await expect(page.locator(LINES).nth(4)).toHaveText('Boats and barges');

    const theirs = settled.replace(`{${BY}++The bell rings`, `{${BY}++The gong rings`);
    await elsewhere(theirs);
    await card(page, 'Insert paragraph').getByRole('button', { name: /^Accept/ }).click();
    await expect(page.locator('.hoard-typed-cards .hoard-typed-problem')).toContainText('changed somewhere else');
    expect(file(library)).toBe(theirs);
    await expect(card(page, 'Insert paragraph').locator('.hoard-typed-change')).toHaveText('The gong rings at every tide.');
    await card(page, 'Insert paragraph').getByRole('button', { name: /^Accept/ }).click();
    await expect.poll(() => file(library)).toBe(theirs.replace(`{${BY}++The gong rings at <em>every</em> tide.++}`, 'The gong rings at <em>every</em> tide.'));
    await expect(page.locator('.hoard-typed-cards .hoard-typed-problem')).toHaveCount(0);
  });
});

test('settling and Undo in a note changed elsewhere touch the suggestion chosen and no words written there', async () => {
  const mark = (n, words) => `{author="Quill" ripple="rp_${n}"++${words}++}`;
  const body = (...paragraphs) => `<!doctype html>\n<title>Tides</title>\n<body>\n${paragraphs.map((p) => `<p>${p}</p>`).join('\n\n')}\n</body>\n`;
  const [one, two] = [mark(1, 'one'), mark(2, 'two')];
  const id = 'lore/Tides.html';
  await withNote(async ({ page, library }) => {
    const elsewhere = (text) => writeFile(path.join(library, ...id.split('/')), text);
    const problem = page.locator('.hoard-typed-cards .hoard-typed-problem');
    const undo = page.getByRole('button', { name: 'Undo' });
    // the two suggestions are alike but for a number, and words come in right before the first
    await elsewhere(body(`Kept words. ${one}`, two, 'The bell rings.'));
    await card(page, 'Insert paragraph').first().getByRole('button', { name: /^Decline/ }).click();
    await expect.poll(() => file(library, id)).toBe(body('Kept words. ', two, 'The bell rings.'));
    await expect(page.locator(CARDS)).toHaveCount(1);
    await expect(page.locator(LINES).first()).toHaveText('Kept words.');

    // changed again, in another place: the suggestion goes back to its own
    await elsewhere(body('Kept words. ', two, 'The bell is still.'));
    await undo.click();
    await expect.poll(() => file(library, id)).toBe(body(`Kept words. ${one}`, two, 'The bell is still.'));
    await expect(page.locator(CARDS)).toHaveCount(2);
    await expect(undo).toHaveCount(0);

    // and changed where it was: it is not put back, and the note is shown as it is now
    await card(page, 'Insert').first().getByRole('button', { name: /^Accept/ }).click();
    await expect.poll(() => file(library, id)).toBe(body('Kept words. one', two, 'The bell is still.'));
    const theirs = body('Kept words. Won', two, 'The bell is still.');
    await elsewhere(theirs);
    await undo.click();
    await expect(problem).toContainText('have changed since');
    await expect(page.locator(LINES).first()).toHaveText('Kept words. Won');
    expect(file(library, id)).toBe(theirs);
  }, { open: id, cards: 2, extra: { [id]: body(one, two, 'The bell rings.') } });
});

test('the cards stand aside while the note is typed in, and show the words the writer left', async () => {
  await withNote(async ({ page, library }) => {
    await page.getByRole('button', { name: 'Edit this note' }).click();
    await expect(page.locator('.hoard-note-editor .cm-content')).toBeFocused();
    await expect(page.locator('.hoard-typed-cards')).toBeHidden();
    await page.locator('.hoard-note-editor .cm-line', { hasText: 'dusk' }).last().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Late.');
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.locator('.hoard-typed-cards')).toBeVisible();
    await card(page, 'Insert').getByRole('button', { name: /^Accept/ }).click();
    await expect.poll(() => file(library, 'projects/Lantern.html')).toBe(LANTERN.replace(`{${BY}++dusk++}.`, 'dusk. Late.'));
  }, { open: 'projects/Lantern.html', cards: 1 });
});

// Rule: the list of cards stays where it was on the screen when a choice makes the note above it shorter.
const TALL = `<!doctype html>\n<title>Tall</title>\n<body>\n${
  Array.from({ length: 10 }, (_, i) => `<p>Line ${i}.{${BY}++${(i === 4 ? ' The tide went out over the long grey flats.' : ' And more.').repeat(i === 4 ? 24 : 1)}++}</p>`).join('\n')}\n</body>\n`;
test('a suggestion settled takes lines out of the note above, and the list stays under the pointer', async () => {
  await withNote(async ({ page, library }) => {
    const top = () => page.locator(CARDS).last().evaluate((c) => c.closest('.hoard-typed-cards').getBoundingClientRect().top);
    const noteHeight = () => page.locator(PAGE).evaluate((p) => p.getBoundingClientRect().height);
    // Chromium's own scroll anchoring off: it hides the loss in most places, not in all
    await page.addStyleTag({ content: '* { overflow-anchor: none !important }' });
    await page.locator(CARDS).nth(4).evaluate((c) => c.scrollIntoView({ block: 'start' }));
    const [before, tall] = [await top(), await noteHeight()];
    await page.locator(CARDS).nth(4).getByRole('button', { name: /^Decline/ }).click();
    await expect.poll(() => file(library, 'projects/Tall.html')).toContain('<p>Line 4.</p>');
    await expect(page.locator(CARDS)).toHaveCount(9);
    expect(tall - await noteHeight(), 'the note above lost the words').toBeGreaterThan(100);
    expect(Math.abs(await top() - before)).toBeLessThan(2);
  }, { open: 'projects/Tall.html', cards: 10, extra: { 'projects/Tall.html': TALL } });
});

test('the notes that have suggestions are listed with how many, open at the first, and leave the list when done', async () => {
  await withNote(async ({ page }) => {
    await page.evaluate(() => window.hoard.ripple.draw());
    const notes = page.locator('.hoard-typed-notes');
    await expect(notes.locator('h4')).toHaveText('10 suggestions in the text of 2 notes');
    await expect(notes.locator('li')).toHaveText([/^Harbour\s*lore\s*9$/, /^Lantern\s*projects\s*1$/]);
    // the section does not say that nothing waits while these do
    await expect(page.locator('.hoard-ripple .hoard-wiki-empty')).toBeHidden();
    await notes.getByRole('button', { name: /^Lantern, 1 suggestion/ }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.hoard-wiki-title')).toHaveText('Lantern');
    await expect(page.locator(CARDS)).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(notes.locator('h4')).toHaveText('9 suggestions in the text of 1 note');
    await expect(notes.locator('li')).toHaveText([/^Harbour/]);
  });
});

test('a list that does not read says so and how to try again, and keeps the notes it had', async () => {
  await withNote(async ({ fixture, page }) => {
    await page.evaluate(() => window.hoard.ripple.draw());
    const notes = page.locator('.hoard-typed-notes');
    await expect(notes.locator('li')).toHaveCount(2);
    // the list is in the pane on the right, which the note no longer opens
    await page.evaluate(() => document.getElementById('side-pane').classList.add('open'));
    // main.js's own handler answers every plugin channel; this one fails while `broken` is set
    await fixture.app.evaluate(({ ipcMain }) => {
      const handlers = ipcMain._invokeHandlers;
      const answer = handlers.get('plugin:invoke');
      globalThis.broken = true;
      handlers.set('plugin:invoke', (e, id, channel, ...rest) => {
        if (globalThis.broken && channel === 'pages.typed') throw new Error('The disk is asleep.');
        return answer(e, id, channel, ...rest);
      });
    });
    await notes.getByRole('button', { name: /^Refresh/ }).click();
    await expect(notes.locator('.hoard-typed-problem')).toContainText(/could not be read: .*The disk is asleep\..* Choose Refresh to try again/);
    await expect(notes.locator('li')).toHaveCount(2);
    await fixture.app.evaluate(() => { globalThis.broken = false; });
    await notes.getByRole('button', { name: /^Refresh/ }).click();
    await expect(notes.locator('.hoard-typed-problem')).toHaveText('');
    await expect(notes.locator('li')).toHaveCount(2);
  });
});

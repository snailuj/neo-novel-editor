import { test, expect } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LINES, PAGE, pageBeside, pageFile, readMarks, selectIn, VELL } from '../support/pane-page.mjs';

// The cards in the page column, worked with a real pointer and real keys. Rules:
// - an answer half typed on a comment's card is sent or kept, never dropped, whatever draws
//   the card again;
// - drawing the column again never leaves the keyboard outside it, and Space never presses
//   again a button the pointer clicked;
// - what a card can do is in sight before the pointer comes to it.

const TEXT = '<p data-block="b1">The harbour of Vell faces west.</p><p data-block="b2">Its keeper rows at dawn.</p>';
const OTHER = 'wiki/Other.html';
const NOTE = 'lore/Tides.html';
const NEXT = 'lore/Wells.html';
const noteOf = (title, n) => `<!doctype html>\n<title>${title}</title>\n<body>\n${Array.from({ length: n }, (_, i) => `<p>Line ${i} goes on {author="Quill" date="2026-11-02"++words ${i}++} here.</p>`).join('\n')}\n</body>\n`;
const alertLine = '.hoard-pane-marks > .hoard-alert';

async function beside(run, { librarian = false, html = TEXT, opens = [VELL] } = {}) {
  const extra = { [OTHER]: '<p data-block="o1">Another page.</p>', [NOTE]: noteOf('Tides', 3), [NEXT]: noteOf('Wells', 2) };
  const at = await pageBeside(html, { extra, tracked: false, librarian });
  try {
    for (const id of opens) await openPage(at.page, id);
    await run(at);
  } finally {
    await at.fixture.close();
    await rm(at.profile, { recursive: true, force: true });
  }
}
const openPage = (page, id) => page.evaluate((at) => window.hoard.wiki.pane.open(at), id);

/** A press of the pointer where a control is, as a hand makes it. */
async function press(page, control) {
  await control.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await control.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.up();
}
const cards = (page) => page.locator('.hoard-pane-marks > .hoard-list > .hoard-mark');
const on = (card, name) => card.getByRole('button', { name, exact: true });
const answerBox = (card) => card.locator('textarea');

async function comment(page, words, body) {
  const before = await cards(page).count();
  await selectIn(page, words);
  await press(page, page.locator('.hoard-pane-add'));
  await page.keyboard.type(body);
  await press(page, page.locator('.hoard-pane-composer').getByRole('button', { name: 'Add comment' }));
  await expect(cards(page)).toHaveCount(before + 1);
}
async function halfTyped(page, card, words) {
  await press(page, answerBox(card));
  await page.keyboard.type(words);
}
/** Saves of the page's comments fail, or no longer do. */
const refuseMarks = (fixture, on) => fixture.app.evaluate((_electron, on) => {
  const fs = process.mainModule.require('node:fs');
  globalThis.realRename ??= fs.renameSync;
  const { realRename } = globalThis;
  fs.renameSync = !on ? realRename : (from, to) => {
    if (String(to).endsWith('Vell.html.json')) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    return realRename(from, to);
  };
}, on);

const keyboardIn = (page) => page.evaluate(() => document.querySelector('#split-body').contains(document.activeElement));
/** Esc from where the keyboard is goes to the book, not to the shelf. */
async function escReachesTheBook(page) {
  await page.keyboard.press('Escape');
  await expect(page.locator('#chapters .chapter-body')).toBeFocused();
  expect(await page.evaluate(() => document.querySelector('#editor-view').hidden)).toBe(false);
}

// ---- an answer half typed ----------------------------------------------------------------

test('Resolve sends the answer half typed on its card first, and Reopen the next one', async () => {
  await beside(async ({ page, library }) => {
    await comment(page, 'keeper', 'Which keeper?');
    const card = cards(page).first();
    await halfTyped(page, card, 'The old one.');
    await press(page, on(card, 'Resolve'));
    await expect(card).toHaveClass(/\bresolved\b/);
    await expect(answerBox(card)).toHaveValue('');
    await halfTyped(page, card, 'Or not.');
    await press(page, on(card, 'Reopen'));
    await expect(card).not.toHaveClass(/\bresolved\b/);
    const [mark] = readMarks(library);
    expect(mark.thread.map((e) => e.body)).toEqual(['Which keeper?', 'The old one.', 'Or not.']);
    expect(mark.state).toBe('open');
  });
});

test('an answer that cannot be sent stays in its box with the reason, and the comment is not resolved', async () => {
  await beside(async ({ fixture, page, library }) => {
    await comment(page, 'keeper', 'Which keeper?');
    const card = cards(page).first();
    await halfTyped(page, card, 'The old one.');
    await refuseMarks(fixture, true);
    for (const name of ['Resolve', 'Reply']) {
      await press(page, on(card, name));
      await expect(page.locator(alertLine)).toContainText('Your reply was not saved');
      await expect(page.locator(alertLine)).toContainText('ENOSPC');
      await expect(answerBox(card)).toHaveValue('The old one.');
      expect(await keyboardIn(page)).toBe(true);
    }
    expect(readMarks(library)[0]).toMatchObject({ state: 'open', thread: [{ body: 'Which keeper?' }] });
    await refuseMarks(fixture, false);
    await press(page, on(card, 'Resolve'));
    await expect(card).toHaveClass(/\bresolved\b/);
    await expect(page.locator(alertLine)).toHaveText('');
    expect(readMarks(library)[0].thread.map((e) => e.body)).toEqual(['Which keeper?', 'The old one.']);
  });
});

test('a suggestion\'s own choices send the answer half typed on its card first', async () => {
  await beside(async ({ fixture, page, library }) => {
    // a link to no page is flagged, and waits for the writer
    await selectIn(page, 'keeper');
    await press(page, page.locator('.hoard-pane-suggest'));
    await page.locator('#hoard-pane-suggest-text').fill('[[Harbourmaster]]');
    await press(page, page.getByRole('button', { name: 'Suggest', exact: true }));
    const mark = () => readMarks(library)[0];
    await expect.poll(() => mark()?.state).toBe('flagged');
    const card = cards(page).first();
    const flagged = mark().thread.map((e) => e.body);
    await halfTyped(page, card, 'Not yet.');
    await refuseMarks(fixture, true);
    await press(page, on(card, 'Accept anyway'));
    await expect(page.locator(alertLine)).toContainText('Your reply was not saved');
    await expect(answerBox(card)).toHaveValue('Not yet.');
    expect(pageFile(library), 'nothing else was done').toBe(TEXT);
    await refuseMarks(fixture, false);
    await press(page, on(card, 'Withdraw'));
    await expect.poll(() => mark().state).toBe('rejected');
    await expect(card).toBeFocused();
    await halfTyped(page, card, 'Or now.');
    await press(page, on(card, 'Open again'));
    await expect.poll(() => mark().state).toBe('open');
    expect(mark().thread.map((e) => e.body)).toEqual([...flagged, 'Not yet.', 'Or now.']);
    await expect(answerBox(card)).toHaveValue('');
  }, { librarian: true });
});

test('an answer half typed stays when the cards are drawn again for a change made elsewhere, or for another page and back', async () => {
  await beside(async ({ page, library }) => {
    await comment(page, 'keeper', 'Which keeper?');
    await comment(page, 'harbour', 'Which harbour?');
    const card = cards(page).filter({ hasText: 'Which keeper?' });
    await halfTyped(page, card, 'The old one.');
    // the page typed in and saved draws them again
    await press(page, page.locator(LINES).first());
    await page.keyboard.press('End');
    await page.keyboard.type(' Always.');
    await expect.poll(() => pageFile(library)).toContain('Always.');
    await expect(answerBox(card)).toHaveValue('The old one.');
    // so does a change to another card
    await press(page, on(cards(page).filter({ hasText: 'Which harbour?' }), 'Resolve'));
    await expect(cards(page).filter({ hasText: 'Which harbour?' })).toHaveClass(/\bresolved\b/);
    await expect(answerBox(card)).toHaveValue('The old one.');
    // and the page read again as another device left it
    await writeFile(path.join(library, ...VELL.split('/')), pageFile(library).replace('faces west', 'faces north'));
    await page.evaluate(() => window.hoard.wiki.pane.reload());
    await expect(page.locator(LINES).first()).toContainText('faces north');
    await expect(answerBox(card)).toHaveValue('The old one.');
    // with the keyboard in the box, another page is shown without the last one's cards
    await press(page, answerBox(card));
    await openPage(page, OTHER);
    await expect(page.locator(PAGE)).toHaveText('Another page.');
    await expect(cards(page)).toHaveCount(0);
    expect(await keyboardIn(page)).toBe(true);
    await openPage(page, VELL);
    await expect(answerBox(card)).toHaveValue('The old one.');
    expect(readMarks(library).flatMap((m) => m.thread.map((e) => e.body))).toEqual(['Which keeper?', 'Which harbour?']);
  });
});

test('words typed while an answer is being sent stay in its box', async () => {
  await beside(async ({ page, library }) => {
    await comment(page, 'keeper', 'Which keeper?');
    const card = cards(page).first();
    await halfTyped(page, card, 'The old one.');
    await page.evaluate(() => {
      const box = document.querySelector('.hoard-reply');
      // the letters come before the answer to the send can
      box.addEventListener('keydown', (e) => { if (e.key === 'Enter') queueMicrotask(() => document.execCommand('insertText', false, ' And')); });
    });
    await page.keyboard.press('Control+Enter');
    await expect(card.locator('.hoard-entry')).toHaveCount(2);
    await expect(answerBox(card)).toHaveValue(' And');
    await expect(answerBox(card)).toBeFocused();
    await page.keyboard.type(' more');
    await expect(answerBox(card)).toHaveValue(' And more');
    expect(readMarks(library)[0].thread.map((e) => e.body)).toEqual(['Which keeper?', 'The old one.']);
  });
});

// ---- the keyboard after a click ------------------------------------------------------------

const CLICKS = {
  Reply: async (page, card) => { await halfTyped(page, card, 'The old one.'); await press(page, on(card, 'Reply')); await expect(card.locator('.hoard-entry')).toHaveCount(2); },
  Resolve: async (page, card) => { await press(page, on(card, 'Resolve')); await expect(card).toHaveClass(/\bresolved\b/); },
};
for (const [name, click] of Object.entries(CLICKS)) {
  test(`after a click on ${name} the keyboard is on the card, and the column's keys work`, async () => {
    await beside(async ({ page, library }) => {
      await comment(page, 'keeper', 'Which keeper?');
      const card = cards(page).first();
      await click(page, card);
      await expect(card).toBeFocused();
      const was = JSON.stringify(readMarks(library));
      await page.keyboard.press('Space');
      await page.waitForTimeout(300);
      expect(JSON.stringify(readMarks(library)), 'Space presses nothing').toBe(was);
      // Tab goes on from there, not from the top of the column
      await page.keyboard.press('Tab');
      await expect(answerBox(card)).toBeFocused();
      // with nothing typed Reply sends nothing, and the keyboard is on the card again
      await press(page, on(card, 'Reply'));
      await expect(card).toBeFocused();
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(page.locator(PAGE)).toHaveText('Another page.');
      expect(await keyboardIn(page)).toBe(true);
      await page.keyboard.press('Alt+ArrowRight');
      await expect(page.locator(LINES)).toHaveCount(2);
      await escReachesTheBook(page);
    }, { opens: [OTHER, VELL] });
  });
}

test('F2 after a click on Resolve starts the page\'s rename', async () => {
  await beside(async ({ page }) => {
    await comment(page, 'keeper', 'Which keeper?');
    await CLICKS.Resolve(page, cards(page).first());
    await page.keyboard.press('F2');
    await expect(page.locator('#nav-pane .hoard-tree-input')).toBeFocused();
  });
});

test('from the keyboard, Reply keeps its button and Resolve leaves the keyboard on the card', async () => {
  await beside(async ({ page }) => {
    await comment(page, 'keeper', 'Which keeper?');
    const card = cards(page).first();
    await halfTyped(page, card, 'The old one.');
    await page.keyboard.press('Tab');
    await expect(on(card, 'Reply')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(card.locator('.hoard-entry')).toHaveCount(2);
    await expect(on(card, 'Reply')).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    await expect(card).toHaveClass(/\bresolved\b/);
    await expect(card).toBeFocused();
    await escReachesTheBook(page);
  });
});

test('after the page menu shows the raw HTML, Space does not open the menu again, and Back keeps the keyboard', async () => {
  await beside(async ({ page }) => {
    const editor = page.locator('.hoard-note-editor .cm-content');
    const raw = page.locator('.hoard-note-editor').getByText('<title>Tides</title>');
    const item = (name) => page.locator('.pop-menu').getByText(name);
    await press(page, page.locator('.hoard-col-actions'));
    await press(page, item('Show raw HTML'));
    await expect(raw).toBeVisible();
    await expect(editor).toBeFocused();
    await page.waitForTimeout(300);
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    await expect(page.locator('.pop-menu')).toHaveCount(0);
    await expect(raw).toBeVisible();
    expect(await keyboardIn(page)).toBe(true);
    // and from the keyboard
    await page.locator('.hoard-col-actions').focus();
    await page.keyboard.press('Enter');
    await expect(item('Show live preview')).toBeVisible();
    await item('Show live preview').focus();
    await page.keyboard.press('Enter');
    await expect(raw).toHaveCount(0);
    await expect(editor).toBeFocused();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page.locator(PAGE)).toHaveText('Another page.');
    await expect.poll(() => keyboardIn(page)).toBe(true);
    await escReachesTheBook(page);
  }, { opens: [OTHER, NOTE] });
});

test('a button reached with Tab and then clicked is not pressed again by Space', async () => {
  await beside(async ({ page }) => {
    await comment(page, 'keeper', 'Which keeper?');
    await page.locator('.hoard-wiki-back').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(page.locator('.hoard-wiki-back')).toBeFocused();
    await press(page, page.locator('.hoard-wiki-back'));
    await expect(page.locator(PAGE)).toHaveText('Another page.');
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    await expect(page.locator(PAGE)).toHaveText('Another page.');
  }, { opens: [NOTE, OTHER, VELL] });
});

// ---- suggestions typed in a note -------------------------------------------------------------

const typedCards = (page) => page.locator('.hoard-typed-card');
const choice = (card, name) => card.getByRole('button', { name: new RegExp(`^${name}`) });

test('after a click on a suggestion\'s choice the next card has the keyboard, and after the last the way on', async () => {
  await beside(async ({ page }) => {
    await press(page, choice(typedCards(page).nth(1), 'Accept'));
    await expect(typedCards(page)).toHaveCount(2);
    await expect(typedCards(page).nth(1)).toBeFocused();
    await expect(typedCards(page).nth(1)).toHaveAccessibleName(/2 of 2/);
    // Space and Enter settle nothing from there
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await expect(typedCards(page)).toHaveCount(2);
    await page.keyboard.press('Tab');
    await expect(choice(typedCards(page).nth(1), 'Accept')).toBeFocused();

    await press(page, page.locator('.hoard-typed-undo'));
    await expect(typedCards(page)).toHaveCount(3);
    await expect(typedCards(page).nth(1)).toBeFocused();
    for (const left of [2, 1]) {
      await press(page, choice(typedCards(page).first(), 'Decline'));
      await expect(typedCards(page)).toHaveCount(left);
      await expect(typedCards(page).first()).toBeFocused();
    }
    await press(page, choice(typedCards(page).first(), 'Accept'));
    await expect(typedCards(page)).toHaveCount(0);
    await expect(page.locator('.hoard-typed-next')).toBeFocused();
    await escReachesTheBook(page);
  }, { opens: [NOTE] });
});

test('from the keyboard the same choice on the next card has it', async () => {
  await beside(async ({ page }) => {
    await choice(typedCards(page).first(), 'Decline').focus();
    await page.keyboard.press('Enter');
    await expect(typedCards(page)).toHaveCount(2);
    await expect(choice(typedCards(page).first(), 'Decline')).toBeFocused();
  }, { opens: [NOTE] });
});

test('what a card can do is in sight with the pointer and the keyboard elsewhere', async () => {
  await beside(async ({ page }) => {
    // each control of a card, with how much of it is seen through what it is in
    const shown = () => page.evaluate(() => [...document.querySelectorAll('#split-column .hoard-mark :is(button, textarea, label)')].map((e) => {
      let seen = 1;
      for (let at = e; at; at = at.parentElement) seen *= Number(getComputedStyle(at).opacity);
      return seen;
    }));
    await page.mouse.move(200, 400);
    await expect.poll(shown).toEqual(Array(9).fill(1));
    await openPage(page, VELL);
    await comment(page, 'keeper', 'Which keeper?');
    await page.locator('#chapters .chapter-body p').first().click();
    await expect.poll(shown).toEqual(Array(4).fill(1));
  }, { opens: [NOTE] });
});

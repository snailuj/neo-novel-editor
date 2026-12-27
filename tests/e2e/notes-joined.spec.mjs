import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { seedBook } from '../support/electron-profile.mjs';
import { ADA, LINES, PAGE, VAULT, answers, editAt, launchVault, note, onDisk, openNote, placeButton, row, showing } from '../support/notes-vault.mjs';

// The page on the Notes screen keeps the page column's rules, with no book open and another
// element round it. Worked with a real pointer and real keys. Rules:
// - undo and redo there never reach a book, one left a moment ago included, and lift nothing;
// - an answer half typed on a comment's card is sent or kept, never dropped;
// - drawing the page again never leaves the keyboard outside its side of the screen, and Space
//   never presses again a button the pointer clicked;
// - what a card can do is in sight before the pointer comes to it.

const QUILL = (n) => Array.from({ length: n }, (_, i) => `<p>Line ${i} goes on {author="Quill" date="2026-11-02"++words ${i}++} here.</p>`).join('\n');
const NOTES = { ...VAULT, 'lore/Ebb.html': note('Ebb', QUILL(3)), 'lore/Wells.html': note('Wells', QUILL(2)), 'wiki/Reeds.html': '<p data-block="r1">Reeds by the wall.</p>' };
const SIDE = '#notes-page';
const BOOK = '#chapters .chapter-body';
const status = `${PAGE} .hoard-pane-marks > .hoard-status`;
const alertLine = `${PAGE} .hoard-pane-marks > .hoard-alert`;
const title = (page) => page.locator(`${PAGE} .hoard-wiki-title`);
// longer than the wait before a save, so a change would have reached its file
const settle = (page) => page.waitForTimeout(1100);

/** A vault with a book on its shelf that has just been typed in, on the Notes screen. */
async function onNotes(run) {
  const vault = await launchVault({ notes: NOTES });
  const { page } = vault;
  const errors = [];
  page.on('pageerror', (err) => { errors.push(err.message); });
  try {
    await seedBook(page, '<p>A line of the book.</p>');
    await typeInBook(page);
    const file = path.join(vault.library, await page.evaluate(() => book.id), 'chapters', 'chapter-synthetic.html');
    vault.bookFile = () => readFileSync(file, 'utf8');
    await expect.poll(vault.bookFile).toContain('Later');
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await run(vault);
    expect(errors).toEqual([]);
  } finally {
    await vault.fixture.close();
  }
}
async function typeInBook(page) {
  await page.locator(`${BOOK} p`).first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Later');
  await expect(page.locator(BOOK)).toHaveText('A line of the book. Later');
}
async function typeInAda(page, words) {
  await page.locator(LINES).click();
  await page.keyboard.press('End');
  await page.keyboard.type(words);
}

/** A press of the pointer where a control is, as a hand makes it. */
async function press(page, control) {
  await control.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await control.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.up();
}
const cards = (page) => page.locator(`${PAGE} .hoard-pane-marks > .hoard-list > .hoard-mark`);
const typedCards = (page) => page.locator(`${PAGE} .hoard-typed-card`);
const on = (within, name) => within.getByRole('button', { name, exact: true });
const answerBox = (card) => card.locator('textarea');
const keyboardIn = (page) => page.evaluate((side) => document.querySelector(side).contains(document.activeElement), SIDE);

/** A comment on the first word of Ada's page, or of the note shown, with an answer half typed if asked. */
async function comment(page, answer = '') {
  await page.locator(LINES).first().dblclick({ position: { x: 12, y: 10 } });
  await press(page, page.locator(`${PAGE} .hoard-pane-add`));
  await page.keyboard.type('Which one?');
  await press(page, page.locator(`${PAGE} .hoard-pane-composer`).getByRole('button', { name: 'Add comment' }));
  const card = cards(page).first();
  await expect(card).toContainText('Which one?');
  if (answer) {
    await press(page, answerBox(card));
    await page.keyboard.type(answer);
  }
  return card;
}

// ---- undo ---------------------------------------------------------------------------------

/** Where the keyboard can be on the screen when the last change NEO holds is the closed book's. */
const SPOTS = {
  'on a note, being read': async (page) => { await openNote(page, 'Tide tables', 'Lore', 'Coast'); await title(page).click(); },
  'in one of NEO\'s own pages': async (page) => { await openNote(page, 'Ada Vell', 'Wiki'); await page.locator(LINES).click(); },
  'in a note\'s editor': async (page) => { await openNote(page, 'Tide tables', 'Lore', 'Coast'); await editAt(page, 'floods twice a day'); },
  'on a row of the list': async (page) => { await row(page, 'Wiki').click(); },
  'on the switch': async (page) => { await placeButton(page, 'notes').focus(); },
  'in the filter': async (page) => { await page.locator('#notes-list .hoard-tree-filter-input').click(); },
};
for (const [spot, go] of Object.entries(SPOTS)) {
  test(`undo and redo ${spot} leave the book left a moment ago as it was`, async () => {
    await onNotes(async ({ page, bookFile }) => {
      const was = bookFile();
      await page.evaluate(() => {
        window.reached = [];
        document.querySelector('#editor-view').addEventListener('input', (e) => window.reached.push(e.inputType), true);
      });
      await go(page);
      for (const key of ['Control+z', 'Control+z', 'Control+Shift+z', 'Control+y']) await page.keyboard.press(key);
      await settle(page);
      expect(await page.locator(BOOK).textContent()).toBe('A line of the book. Later');
      expect(await page.evaluate(() => window.reached)).toEqual([]);
      expect(bookFile()).toBe(was);
      expect(await showing(page)).toBe('notes');
    });
  });
}

/** Counts each time the page is taken out of what holds it. */
const watchLifts = (page) => page.evaluate(() => {
  window.lifted = 0;
  new MutationObserver((all) => { window.lifted += all.filter((m) => m.removedNodes.length).length; }).observe(document.querySelector('.hoard-col-scroll'), { childList: true });
});
const lifted = (page) => page.evaluate(() => window.lifted);

test('an undo in the filter, or with the shelf over the notes, neither changes the page nor lifts it', async () => {
  await onNotes(async ({ page, library }) => {
    const typed = VAULT[ADA].replace('lamp.', 'lamp. Kelp.');
    await openNote(page, 'Ada Vell', 'Wiki');
    await typeInAda(page, ' Kelp.');
    await expect.poll(() => onDisk(library, ADA)).toBe(typed);
    await watchLifts(page);
    await page.locator('#notes-list .hoard-tree-filter-input').click();
    await page.keyboard.press('Control+z');
    // told where the writer is
    await expect(page.locator('#notes-list .hoard-tree-status')).toContainText('Nothing was undone');
    await placeButton(page, 'books').click();
    await page.evaluate(() => { document.activeElement.blur(); });
    await page.keyboard.press('Control+z');
    await settle(page);
    expect(onDisk(library, ADA)).toBe(typed);
    // and the page's own undo is still there
    await placeButton(page, 'notes').click();
    await expect(page.locator(LINES)).toHaveText('Ada keeps the harbour lamp. Kelp.');
    await typeInAda(page, ' Rope.');
    await page.keyboard.press('Control+z');
    await expect(page.locator(LINES)).toHaveText('Ada keeps the harbour lamp. Kelp.');
    expect(await lifted(page)).toBe(0);
  });
});

test('an undo after a click on one of the page\'s buttons is the page\'s own', async () => {
  await onNotes(async ({ page, library }) => {
    await openNote(page, 'Ada Vell', 'Wiki');
    await typeInAda(page, ' Kelp.');
    await expect.poll(() => onDisk(library, ADA)).toContain('Kelp.');
    await press(page, page.locator(`${PAGE} .hoard-col-actions`));
    await page.keyboard.press('Escape');
    await expect(page.locator(SIDE)).toBeFocused();
    await page.keyboard.press('Control+z');
    await expect(page.locator(LINES)).toHaveText('Ada keeps the harbour lamp.');
    await expect.poll(() => onDisk(library, ADA)).toBe(VAULT[ADA]);
  });
});

test('the page keeps its words from an undo in a book opened after, and each place is kept apart after the other', async () => {
  await onNotes(async ({ page, library }) => {
    const typed = VAULT[ADA].replace('lamp.', 'lamp. Kelp.');
    await openNote(page, 'Ada Vell', 'Wiki');
    await typeInAda(page, ' Kelp.');
    await expect.poll(() => onDisk(library, ADA)).toBe(typed);
    await placeButton(page, 'books').click();
    await page.locator('.book').first().click();
    await expect.poll(() => showing(page)).toBe('book');
    await expect(page.locator(BOOK)).toHaveText('A line of the book. Later');
    // the page beside the book, changed after it: the undo goes past it, lifting it once
    await page.locator(`${BOOK} p`).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Still');
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), ADA);
    await page.locator('#split-body .hoard-wiki-page > p').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Rope.');
    const both = typed.replace('Kelp.', 'Kelp. Rope.');
    await expect.poll(() => onDisk(library, ADA)).toBe(both);
    await watchLifts(page);
    await page.locator(`${BOOK} p`).first().click();
    await page.keyboard.press('Control+z');
    await expect(page.locator(BOOK)).toHaveText('A line of the book. Later');
    expect(await lifted(page)).toBe(1);
    // and on the notes again, undo in the page is told apart from the book's once more
    await page.keyboard.press('End');
    await page.keyboard.type(' Again');
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await expect(page.locator(LINES)).toHaveText('Ada keeps the harbour lamp. Kelp. Rope.');
    await page.locator(LINES).click();
    await page.keyboard.press('Control+z');
    await expect(page.locator(status)).toContainText('Nothing was undone');
    await settle(page);
    expect(await page.locator(BOOK).textContent()).toBe('A line of the book. Later Again');
    expect(onDisk(library, ADA)).toBe(both);
    expect(await lifted(page)).toBe(1);
  });
});

// ---- the keyboard after a click --------------------------------------------------------------

const CLICKS = {
  Reply: async (page) => { const card = await comment(page, 'The old one.'); await press(page, on(card, 'Reply')); await expect(card.locator('.hoard-entry')).toHaveCount(2); },
  Resolve: async (page) => { const card = await comment(page); await press(page, on(card, 'Resolve')); await expect(card).toHaveClass(/\bresolved\b/); },
};
for (const [name, click] of Object.entries(CLICKS)) {
  test(`after a click on ${name} the keyboard is on the card, and the page's keys work`, async () => {
    await onNotes(async ({ page }) => {
      await openNote(page, 'First pages', 'Writing');
      await openNote(page, 'Ada Vell', 'Wiki');
      await click(page);
      const card = cards(page).first();
      await expect(card).toBeFocused();
      const was = await card.getAttribute('class');
      await page.keyboard.press('Space');
      await page.waitForTimeout(300);
      expect(await card.getAttribute('class'), 'Space presses nothing').toBe(was);
      await page.keyboard.press('Tab');
      await expect(answerBox(card)).toBeFocused();
      await press(page, on(card, 'Reply'));
      await expect(card).toBeFocused();
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(title(page)).toHaveText('First pages');
      expect(await keyboardIn(page)).toBe(true);
      await page.keyboard.press('Alt+ArrowRight');
      await expect(title(page)).toHaveText('Ada Vell');
      expect(await keyboardIn(page)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(row(page, 'Ada Vell')).toBeFocused();
      expect(await showing(page)).toBe('notes');
      await press(page, on(cards(page).first(), 'Reply'));
      await page.keyboard.press('F2');
      await expect(page.locator('#notes-list .hoard-tree-input')).toBeFocused();
    });
  });
}

test('a button reached with Tab and then clicked is not pressed again by Space', async () => {
  await onNotes(async ({ page }) => {
    await openNote(page, 'First pages', 'Writing');
    await openNote(page, 'The old wall', 'Lore');
    await openNote(page, 'Ada Vell', 'Wiki');
    const back = page.locator(`${PAGE} .hoard-wiki-back`);
    await back.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(back).toBeFocused();
    await press(page, back);
    await expect(title(page)).toHaveText('The old wall');
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    await expect(title(page)).toHaveText('The old wall');
    expect(await keyboardIn(page)).toBe(true);
  });
});

test('a button that goes with the page it was on hands the keyboard to the page\'s side', async () => {
  await onNotes(async ({ app, page }) => {
    await openNote(page, 'Ada Vell', 'Wiki');
    await openNote(page, 'The old wall', 'Lore');
    const edit = page.locator(PAGE).getByRole('button', { name: 'Edit this note' });
    await edit.focus();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(title(page)).toHaveText('Ada Vell');
    await expect.poll(() => keyboardIn(page)).toBe(true);
    await page.keyboard.press('Alt+ArrowRight');
    await expect(title(page)).toHaveText('The old wall');
    // the same for Try again, pressed from the keyboard and gone once it is answered
    await answers(app, { 'marks.list': 'fail' });
    await openNote(page, 'Tide tables', 'Coast');
    const again = page.locator(PAGE).getByRole('button', { name: 'Try again' });
    await expect(again).toBeVisible();
    await answers(app, {});
    await again.focus();
    await page.keyboard.press('Enter');
    await expect(again).toBeHidden();
    await expect.poll(() => keyboardIn(page)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(row(page, 'Tide tables')).toBeFocused();
  });
});

test('after a click on a suggestion\'s choice the next card has the keyboard, and after the last the way on', async () => {
  await onNotes(async ({ page }) => {
    await openNote(page, 'Ebb', 'Lore');
    const choice = (card, name) => card.getByRole('button', { name: new RegExp(`^${name}`) });
    await press(page, choice(typedCards(page).nth(1), 'Accept'));
    await expect(typedCards(page)).toHaveCount(2);
    await expect(typedCards(page).nth(1)).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await expect(typedCards(page)).toHaveCount(2);
    await press(page, page.locator(`${PAGE} .hoard-typed-undo`));
    await expect(typedCards(page)).toHaveCount(3);
    await expect(typedCards(page).nth(1)).toBeFocused();
    for (const left of [2, 1]) {
      await press(page, choice(typedCards(page).first(), 'Decline'));
      await expect(typedCards(page)).toHaveCount(left);
      await expect(typedCards(page).first()).toBeFocused();
    }
    await press(page, choice(typedCards(page).first(), 'Accept'));
    await expect(typedCards(page)).toHaveCount(0);
    await expect(page.locator(`${PAGE} .hoard-typed-next`)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(title(page)).toHaveText('Wells');
    expect(await keyboardIn(page)).toBe(true);
  });
});

// ---- an answer half typed ---------------------------------------------------------------------

test('an answer half typed waits in its box past another page, the shelf, a book and a restart', async () => {
  const vault = await launchVault({ notes: NOTES });
  let { page } = vault;
  let { fixture } = vault;
  try {
    await seedBook(page, '<p>A line of the book.</p>');
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await openNote(page, 'Ada Vell', 'Wiki');
    await comment(page, 'The old one.');
    // with the keyboard in the box, another page is shown without the last one's cards
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), 'wiki/Reeds.html');
    await expect(title(page)).toHaveText('Reeds');
    await expect(cards(page)).toHaveCount(0);
    expect(await keyboardIn(page)).toBe(true);
    await placeButton(page, 'books').click();
    await placeButton(page, 'notes').click();
    await openNote(page, 'Ada Vell');
    await expect(answerBox(cards(page).first())).toHaveValue('The old one.');
    // the same answer waits beside a book
    await placeButton(page, 'books').click();
    await page.locator('.book').first().click();
    await expect.poll(() => showing(page)).toBe('book');
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), ADA);
    await expect(page.locator('#split-body .hoard-reply')).toHaveValue('The old one.');
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await expect(answerBox(cards(page).first())).toHaveValue('The old one.');

    await fixture.close({ remove: false });
    ({ fixture, page } = await launchVault({ profile: vault.profile }));
    await expect.poll(() => showing(page)).toBe('notes');
    await openNote(page, 'Ada Vell', 'Wiki');
    const card = cards(page).first();
    await expect(answerBox(card)).toHaveValue('The old one.');
    await press(page, on(card, 'Reply'));
    await expect(card.locator('.hoard-entry')).toHaveCount(2);
    // sent, it is done with
    await openNote(page, 'First pages', 'Writing');
    await openNote(page, 'Ada Vell');
    await expect(answerBox(card)).toHaveValue('');
  } finally {
    await fixture.close();
  }
});

test('an answer that cannot be sent stays in its box with the reason, and the comment is not resolved', async () => {
  await onNotes(async ({ app, page }) => {
    await openNote(page, 'Ada Vell', 'Wiki');
    const card = await comment(page, 'The old one.');
    await answers(app, { 'marks.reply': 'fail' });
    await press(page, on(card, 'Resolve'));
    await expect(page.locator(alertLine)).toContainText('Your reply was not saved');
    await expect(answerBox(card)).toHaveValue('The old one.');
    await expect(card).not.toHaveClass(/\bresolved\b/);
    expect(await keyboardIn(page)).toBe(true);
    await answers(app, {});
    await press(page, on(card, 'Resolve'));
    await expect(card).toHaveClass(/\bresolved\b/);
    await expect(card.locator('.hoard-entry')).toHaveCount(2);
  });
});

test('comments that cannot be read again leave the box being typed in, and its words', async () => {
  await onNotes(async ({ app, page }) => {
    await openNote(page, 'Ada Vell', 'Wiki');
    const card = await comment(page, 'The old');
    await answers(app, { 'marks.list': 'fail' });
    await page.evaluate(() => window.hoard.wiki.pane.reload());
    await expect(page.locator(PAGE).getByRole('button', { name: 'Try again' })).toBeVisible();
    await page.keyboard.type(' one.');
    await expect(answerBox(card)).toHaveValue('The old one.');
    await answers(app, {});
    await press(page, page.locator(PAGE).getByRole('button', { name: 'Try again' }));
    await expect(page.locator(PAGE).getByRole('button', { name: 'Try again' })).toBeHidden();
    await expect(answerBox(cards(page).first())).toHaveValue('The old one.');
  });
});

test('what a card can do is in sight with the pointer and the keyboard elsewhere', async () => {
  await onNotes(async ({ page }) => {
    // each control of a card, with how much of it is seen through what it is in
    const shown = () => page.evaluate((side) => [...document.querySelectorAll(`${side} .hoard-mark :is(button, textarea, label)`)].map((e) => {
      let seen = 1;
      for (let at = e; at; at = at.parentElement) seen *= Number(getComputedStyle(at).opacity);
      return seen;
    }), SIDE);
    await openNote(page, 'Ebb', 'Lore');
    await expect.poll(shown).toEqual(Array(9).fill(1));
    await openNote(page, 'Ada Vell', 'Wiki');
    await comment(page);
    await row(page, 'Ada Vell').click();
    await expect.poll(shown).toEqual(Array(4).fill(1));
  });
});

test('a note\'s words that would not save are said to be on the page, whichever place it is in', async () => {
  await onNotes(async ({ app, page }) => {
    const said = 'It is still on the page; type again to retry.';
    await openNote(page, 'Ada Vell', 'Wiki');
    await answers(app, { 'pages.edit': 'fail' });
    await typeInAda(page, ' Kelp.');
    await expect(page.locator(alertLine)).toContainText(said);
    await answers(app, {});
    await placeButton(page, 'books').click();
    await page.locator('.book').first().click();
    await expect.poll(() => showing(page)).toBe('book');
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), ADA);
    await answers(app, { 'pages.edit': 'fail' });
    await page.locator('#split-body .hoard-wiki-page > p').click();
    await page.keyboard.type('Rope ');
    await expect(page.locator('#split-body .hoard-pane-marks > .hoard-alert')).toContainText(said);
  });
});

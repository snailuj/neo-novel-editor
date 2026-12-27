import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { cp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { seedBook } from '../support/electron-profile.mjs';
import { ADA, EDITOR, LINES, PAGE, TIDES, VAULT, answers, editAt, holding, launchVault, onDisk, openNote, placeButton, release, row, showing, unfold, vaultOnDisk } from '../support/notes-vault.mjs';

// Rule: whatever takes the writer off a note on the Notes screen, however soon after the last key,
// every letter typed is in that note's file, once, and in no other. If the file cannot be written,
// the words are in the note's editor when it is next shown.

const TYPED = ' Kelp.';

/** The two kinds of page, each opened from the list with the caret at the end of its words. */
const KINDS = {
  'a note': {
    id: TIDES,
    async start(page) {
      await openNote(page, 'Tide tables', 'Lore', 'Coast');
      await editAt(page, 'floods twice a day');
    },
    typed: VAULT[TIDES].replace('twice a day.', `twice a day.${TYPED}`),
  },
  'a page of NEO\'s own': {
    id: ADA,
    async start(page) {
      await openNote(page, 'Ada Vell', 'Wiki');
      await page.locator(`${PAGE} .hoard-wiki-page > p`).click();
      await page.keyboard.press('End');
    },
    typed: VAULT[ADA].replace('lamp.', `lamp.${TYPED}`),
  },
};

const gone = (app, how) => {
  const closed = app.waitForEvent('close');
  return how().then(() => closed);
};
/** Each way off a note, by a real press where there is one. `back`: the way to the note again. */
const WAYS = {
  'chooses Books': async ({ page }) => {
    await placeButton(page, 'books').click();
    expect(await showing(page)).toBe('books');
  },
  'opens a book from the shelf': async ({ page }) => {
    await placeButton(page, 'books').click();
    await page.locator('.book').first().click();
    await expect.poll(() => showing(page)).toBe('book');
  },
  'chooses another note': async ({ page }) => {
    await row(page, 'The old wall').click();
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The old wall');
  },
  'goes back': async ({ page }) => {
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('First pages');
  },
  'closes the window': ({ app }) => gone(app, () => app.evaluate(({ app, BrowserWindow }) => {
    app.once('window-all-closed', () => app.quit());
    setImmediate(() => BrowserWindow.getAllWindows()[0].close());
  })),
  'quits NEO': ({ app }) => gone(app, () => app.evaluate(({ app }) => { setImmediate(() => app.quit()); })),
};
const CLOSES = ['closes the window', 'quits NEO'];

/** A vault with one book on its shelf, open on the Notes screen with one note behind the writer. */
async function onNotes(run) {
  const vault = await launchVault();
  const { page } = vault;
  /** NEO started again on the same files, once it has closed. */
  vault.again = async () => {
    const next = await launchVault({ profile: vault.profile });
    vault.app = next.app;
    return next.page;
  };
  try {
    await seedBook(page, '<p>A line of the book.</p>');
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await openNote(page, 'First pages', 'Writing');
    await unfold(page, 'Lore');
    await run(vault);
  } finally {
    await vault.app.close().catch(() => {}); // two of the ways have closed it
    await rm(vault.profile, { recursive: true, force: true });
  }
}

for (const [kind, { id, start, typed }] of Object.entries(KINDS)) {
  for (const [way, go] of Object.entries(WAYS)) {
    test(`words typed in ${kind} just before the writer ${way} are in its file alone`, async () => {
      await onNotes(async (vault) => {
        const { page, library } = vault;
        await start(page);
        await page.keyboard.type(TYPED);
        expect(vaultOnDisk(library), 'not saved yet, so leaving is what saves it').toEqual(VAULT);
        await go(vault);
        // what is typed from here is not meant for the note
        if (!CLOSES.includes(way)) await page.keyboard.type('zq');
        await expect.poll(() => vaultOnDisk(library)).toEqual({ ...VAULT, [id]: typed });
      });
    });
  }
}

for (const way of Object.keys(WAYS).filter((name) => !CLOSES.includes(name))) {
  test(`words the disk refuses as the writer ${way} are in the note's editor when it is shown again`, async () => {
    await onNotes(async (vault) => {
      const { app, page, library } = vault;
      await KINDS['a note'].start(page);
      await answers(app, { 'pages.edit': 'fail' });
      await page.keyboard.type(TYPED);
      await WAYS[way](vault);
      if (await showing(page) === 'book') await page.locator('#back-to-shelf').click();
      if (await showing(page) === 'books') await placeButton(page, 'notes').click();
      else await row(page, 'Tide tables').click();
      await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Tide tables');
      await expect(page.locator(EDITOR)).toContainText(`twice a day.${TYPED}`);
      expect(vaultOnDisk(library)).toEqual(VAULT);
      // the disk is back: the next key saves it all
      await answers(app, {});
      await editEnd(page);
      await page.keyboard.type(' Rope.');
      await expect.poll(() => vaultOnDisk(library)).toEqual({ ...VAULT, [TIDES]: VAULT[TIDES].replace('twice a day.', `twice a day.${TYPED} Rope.`) });
    });
  });
}

// The same for a page of NEO's own, which has no editor to keep them in: they stand above it, and
// where the writer is told is a page they can see.
const MINE = 'Ada keeps the harbour lamp. Kelp.';
const THEIRS = VAULT[ADA].replace('harbour lamp', 'east lamp');
const REASONS = {
  'the disk refuses': { stop: ({ app }) => answers(app, { 'pages.edit': 'fail' }), file: VAULT[ADA] },
  'a change made elsewhere shuts out': { stop: ({ library }) => writeFile(path.join(library, ...ADA.split('/')), THEIRS), file: THEIRS },
};
for (const [reason, { stop, file }] of Object.entries(REASONS)) {
  for (const [way, go] of Object.entries(WAYS)) {
    test(`words ${reason} in a page of NEO's own as the writer ${way} stand with it when it is shown again`, async () => {
      await onNotes(async (vault) => {
        let { page } = vault;
        await KINDS['a page of NEO\'s own'].start(page);
        await stop(vault);
        await page.keyboard.type(TYPED);
        await go(vault);
        if (CLOSES.includes(way)) page = await vault.again();
        const at = await showing(page);
        if (at === 'book') await page.locator('#back-to-shelf').click();
        if (at !== 'notes') await placeButton(page, 'notes').click();
        else if (!CLOSES.includes(way)) await expect(page.locator(`${PAGE} .hoard-pane-marks > .hoard-alert`)).toContainText(MINE);
        await openNote(page, 'Ada Vell', 'Wiki');
        await expect(page.locator(`${PAGE} .hoard-note-beside`)).toBeVisible();
        await expect(page.locator(`${PAGE} .hoard-note-beside [role=textbox]`)).toHaveText(MINE);
        expect(vaultOnDisk(vault.library)).toEqual({ ...VAULT, [ADA]: file });
      });
    });
  }
}

for (const [reason, { stop }] of Object.entries(REASONS)) {
  test(`words ${reason} as a book opens over the notes are told of on the page beside the book, once`, async () => {
    await onNotes(async (vault) => {
      const { page } = vault;
      // the book has a page of its own beside it
      await WAYS['opens a book from the shelf'](vault);
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), 'lore/The old wall.html');
      await expect(page.locator('#split-body .hoard-wiki-title')).toHaveText('The old wall');
      await page.locator('#back-to-shelf').click();
      await placeButton(page, 'notes').click();
      await KINDS['a page of NEO\'s own'].start(page);
      await stop(vault);
      await page.keyboard.type(TYPED);
      // opened from the notes themselves, as a plugin or a search does
      await page.evaluate(() => openBook(library.shelves[0].bookIds[0]));
      await expect(page.locator('#split-body .hoard-wiki-title')).toHaveText('The old wall');
      const said = page.locator('#split-body .hoard-pane-marks > .hoard-alert');
      await expect(said).toBeVisible();
      await expect(said).toContainText('Your change to “Ada Vell” was not saved');
      await expect(said).toContainText(MINE);
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), 'writing/First pages.html');
      await expect(page.locator('#split-body .hoard-wiki-title')).toHaveText('First pages');
      await expect(said).toHaveText('');
    });
  });
}

test('words refused on the page beside a book stand with it on the notes, once the book is closed', async () => {
  await onNotes(async (vault) => {
    const { app, page, library } = vault;
    await WAYS['opens a book from the shelf'](vault);
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), ADA);
    await answers(app, { 'pages.edit': 'fail' });
    await page.locator('#split-body .hoard-wiki-page > p').click();
    await page.keyboard.press('End');
    await page.keyboard.type(TYPED);
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await expect(page.locator(`${PAGE} .hoard-pane-marks > .hoard-alert`)).toContainText(MINE);
    await openNote(page, 'Ada Vell', 'Wiki');
    await expect(page.locator(`${PAGE} .hoard-note-beside [role=textbox]`)).toHaveText(MINE);
    expect(vaultOnDisk(library)).toEqual(VAULT);
  });
});

// Rule: a comment half written about a note is about that note alone and stays in its box, whatever
// takes the writer off it, past a restart too, until it is added or cancelled.
const COMPOSER = `${PAGE} #hoard-pane-compose-text`;
for (const [way, go] of Object.entries(WAYS)) {
  test(`a comment half written as the writer ${way} is in its box when the note is shown again, and nowhere else`, async () => {
    await onNotes(async (vault) => {
      let { page } = vault;
      await openNote(page, 'Tide tables', 'Lore', 'Coast');
      await page.locator(`${PAGE} .hoard-wiki-page > p`, { hasText: 'floods twice a day' }).dblclick({ position: { x: 30, y: 10 } });
      await page.getByRole('button', { name: 'Comment on selection' }).click();
      await expect(page.locator(COMPOSER)).toBeFocused();
      const about = await page.locator(`${PAGE} .hoard-pane-composer:not(.hoard-pane-suggester) .s-ch`).textContent();
      await page.keyboard.type('Ask about the moon');
      await go(vault);
      if (CLOSES.includes(way)) {
        page = await vault.again();
      } else {
        if (await showing(page) !== 'book') await expect(page.locator(COMPOSER)).toBeHidden();
        else await page.locator('#back-to-shelf').click();
        if (await showing(page) === 'books') await placeButton(page, 'notes').click();
      }
      await openNote(page, 'Ada Vell', 'Wiki');
      await expect(page.locator(COMPOSER)).toBeHidden();
      await openNote(page, 'Tide tables', 'Lore', 'Coast');
      await expect(page.locator(COMPOSER)).toHaveValue('Ask about the moon');
      await expect(page.locator(`${PAGE} .hoard-pane-composer:not(.hoard-pane-suggester) .s-ch`)).toHaveText(about);
      // added, it is done with
      await page.locator(COMPOSER).click();
      await page.keyboard.press('Control+Enter');
      await expect(page.locator(`${PAGE} .hoard-mark`)).toContainText('Ask about the moon');
      await openNote(page, 'Ada Vell', 'Wiki');
      await openNote(page, 'Tide tables', 'Lore', 'Coast');
      await expect(page.locator(COMPOSER)).toBeHidden();
    });
  });
}

const editEnd = async (page) => {
  await page.locator(`${EDITOR} .cm-line`, { hasText: 'floods twice a day' }).last().click();
  await page.keyboard.press('End');
};

// Rule: with no book open, Edit directly on a librarian's page lasts until the writer leaves that
// page (or closes NEO), and the words say so. What was typed just before leaving is still theirs.
const LIBRARIANS = { '.neo/pages/wiki/Ada Vell.html.json': JSON.stringify({
  version: 1, source: { path: '/synthetic/ada.md', name: 'Ada Vell', sha256: 'a'.repeat(64) }, frontmatter: { type: 'lore' }, imported: '2026-10-16T09:00:00.000Z',
}) };
const LEAVING = {
  'another note': async (page) => {
    await unfold(page, 'Lore');
    await row(page, 'The old wall').click();
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The old wall');
    await row(page, 'Ada Vell').click();
  },
  Books: async (page) => {
    await placeButton(page, 'books').click();
    await expect.poll(() => showing(page)).toBe('books');
    await placeButton(page, 'notes').click();
  },
};

for (const [way, leave] of Object.entries(LEAVING)) {
  test(`with no book open, Edit directly ends as the writer goes to ${way}, and what they had typed is saved`, async () => {
    const vault = await launchVault({ notes: { ...VAULT, ...LIBRARIANS } });
    try {
      const { page, library } = vault;
      await openNote(page, 'Ada Vell', 'Wiki');
      const direct = page.locator(`${PAGE} .hoard-pane-direct`);
      await expect(direct).toHaveText('Edit directly');
      await direct.click();
      await expect(page.locator(`${PAGE} .hoard-pane-marks .hoard-status`)).toHaveText('Editing this page directly until you leave it or close NEO.');
      await page.locator(`${PAGE} .hoard-wiki-page > p`).click();
      await page.keyboard.press('End');
      await page.keyboard.type(TYPED);
      await leave(page);
      await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Ada Vell');
      await expect.poll(() => onDisk(library, ADA)).toBe(VAULT[ADA].replace('lamp.', `lamp.${TYPED}`));
      await expect(direct).toHaveText('Edit directly');
      await expect(page.locator(`${PAGE} .hoard-pane-marks .hoard-status`), 'and is not said to go on').toHaveText('');
      // and the page takes suggestions again
      await page.locator(`${PAGE} .hoard-wiki-page > p`).click();
      await page.keyboard.press('End');
      await page.keyboard.type('s');
      await expect(page.locator('#hoard-pane-suggest-text')).toHaveValue('s');
    } finally {
      await vault.fixture.close();
    }
  });
}

// Rule: a comment, a suggestion or an answer whose send is slow is on its card as soon as it is saved, also
// where the writer left the note and came back meanwhile; and it is on no other note.
const CARDS = `${PAGE} .hoard-pane-marks .hoard-mark`;
const marksOf = (library, id) => JSON.parse(readFileSync(path.join(library, '.neo', 'marks', ...id.split('/')) + '.json', 'utf8')).marks;
const marksOfTides = (library) => marksOf(library, TIDES);
async function comment(page, words) {
  await page.locator(`${PAGE} .hoard-wiki-page > p`).first().dblclick({ position: { x: 45, y: 10 } });
  await page.locator(`${PAGE} .hoard-pane-add`).click();
  await page.keyboard.type(words);
  await page.keyboard.press('Control+Enter');
}
async function awayAndBack(page, to = 'Tide tables') {
  await unfold(page, 'Lore');
  await row(page, 'The old wall').click();
  await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The old wall');
  await row(page, to).click();
  await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText(to);
}

test('a comment whose send is slow has its card once it is saved, though the writer left the note and came back', async () => {
  const vault = await launchVault();
  try {
    const { app, page, library } = vault;
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await answers(app, { 'marks.add': 'hold' });
    await comment(page, 'Check the hours.');
    await expect.poll(() => holding(app)).toBe(1);
    await awayAndBack(page);
    await expect(page.locator(`${PAGE} .hoard-pane-marks .hoard-empty`)).toBeVisible(); // the list has been read
    await release(app);
    await expect(page.locator(CARDS)).toHaveCount(1);
    await expect(page.locator(`${CARDS} .hoard-body`)).toHaveText(['Check the hours.']);
    await expect(page.locator(`${PAGE} .hoard-pane-marks .hoard-empty`)).toBeHidden();
    await expect(page.locator('#hoard-pane-compose-text')).toBeHidden();
    expect(marksOfTides(library).map((m) => m.thread.map((e) => e.body))).toEqual([['Check the hours.']]);
    // answered while another note is shown, it is not that note's
    await comment(page, 'And the ebb.');
    await expect.poll(() => holding(app)).toBe(1);
    await row(page, 'The old wall').click();
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The old wall');
    await expect(page.locator(`${PAGE} .hoard-pane-marks .hoard-empty`)).toBeVisible();
    await release(app);
    await expect.poll(() => marksOfTides(library).length).toBe(2);
    await expect(page.locator(`${PAGE} .hoard-pane-marks .hoard-status`)).toHaveText('Comment added.');
    await expect(page.locator(CARDS)).toHaveCount(0);
  } finally {
    await vault.fixture.close();
  }
});

test('a suggestion whose send is slow has its card, reviewed, once it is saved, though the writer left the page and came back', async () => {
  const vault = await launchVault({ notes: { ...VAULT, ...LIBRARIANS } });
  try {
    const { app, page, library } = vault;
    const none = page.locator(`${PAGE} .hoard-pane-marks .hoard-empty`);
    // to a page nobody has made, so that the librarian flags it and the card stays open
    const suggest = async (words) => {
      await expect(page.locator(`${PAGE} .hoard-pane-suggest`)).toBeVisible();
      await page.locator(LINES).dblclick({ position: { x: 12, y: 10 } });
      await page.locator(`${PAGE} .hoard-pane-suggest`).click();
      await page.keyboard.press('Control+a');
      await page.keyboard.type(words);
      await page.keyboard.press('Enter');
      await expect.poll(() => holding(app)).toBe(1);
    };
    await openNote(page, 'Ada Vell', 'Wiki');
    await answers(app, { 'marks.add': 'hold' });
    await suggest('[[Harbourmaster]]');
    await awayAndBack(page, 'Ada Vell');
    await expect(none).toBeVisible(); // the list has been read
    await expect(page.locator(`${PAGE} .hoard-pane-mode`)).toBeVisible(); // and whose page it is
    await release(app);
    await expect(page.locator(CARDS)).toHaveCount(1);
    await expect(page.locator(CARDS)).toContainText('[[Harbourmaster]] names no wiki page');
    await expect(none).toBeHidden();
    await expect(page.locator('#hoard-pane-suggest-text')).toBeHidden();
    expect(marksOf(library, ADA).map((m) => [m.proposed, m.state])).toEqual([['[[Harbourmaster]]', 'flagged']]);
    // answered while another note is shown, it is not that note's
    await suggest('[[Lampwright]]');
    await row(page, 'The old wall').click();
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The old wall');
    await expect(none).toBeVisible();
    await release(app);
    await expect.poll(() => marksOf(library, ADA).length).toBe(2);
    await page.waitForTimeout(300);
    await expect(page.locator(CARDS)).toHaveCount(0);
    expect(onDisk(library, ADA)).toBe(VAULT[ADA]);
  } finally {
    await vault.fixture.close();
  }
});

test('an answer whose send is slow is on its card once it is saved, though the writer left the note and came back', async () => {
  const vault = await launchVault();
  try {
    const { app, page, library } = vault;
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await comment(page, 'Check the hours.');
    await expect(page.locator(CARDS)).toHaveCount(1);
    await answers(app, { 'marks.reply': 'hold' });
    await page.locator(`${CARDS} textarea.hoard-reply`).click();
    await page.keyboard.type('Done at noon.');
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => holding(app)).toBe(1);
    await awayAndBack(page);
    await expect(page.locator(`${CARDS} .hoard-body`)).toHaveText(['Check the hours.']);
    await release(app);
    await expect(page.locator(`${CARDS} .hoard-body`)).toHaveText(['Check the hours.', 'Done at noon.']);
    await expect(page.locator(`${CARDS} textarea.hoard-reply`)).toHaveValue('');
    expect(marksOfTides(library)[0].thread.map((e) => e.body)).toEqual(['Check the hours.', 'Done at noon.']);
  } finally {
    await vault.fixture.close();
  }
});

// Rule: what is kept of a note of one vault is never offered in another that has a note of the same name,
// and is there when the first vault is opened again.
test('words kept in one vault are not in another with the same pages, and are there when it is opened again', async () => {
  await onNotes(async (vault) => {
    const { app, library, profile } = vault;
    let { page } = vault;
    const two = path.join(profile, 'documents', 'Second Vault');
    const settings = path.join(profile, 'userData', 'settings.json');
    const inVault = async (dir) => {
      await gone(vault.app, () => vault.app.evaluate(({ app }) => { setImmediate(() => app.quit()); }));
      await writeFile(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, 'utf8')), libraryDir: dir }));
      page = await vault.again();
      if (await showing(page) !== 'notes') await placeButton(page, 'notes').click();
    };
    await cp(library, two, { recursive: true });
    // a comment half written, words a note's save refused, and words refused in a page of NEO's own
    const kept = async (there) => {
      await openNote(page, 'The old wall', 'Lore');
      await expect(page.locator(COMPOSER)).toBeVisible({ visible: there });
      if (there) await expect(page.locator(COMPOSER)).toHaveValue('Ask about the moon');
      await openNote(page, 'Tide tables', 'Lore', 'Coast');
      await expect(page.locator(EDITOR)).toBeVisible({ visible: there });
      if (there) await expect(page.locator(EDITOR)).toContainText(`twice a day.${TYPED}`);
      await openNote(page, 'Ada Vell', 'Wiki');
      await expect(page.locator(`${PAGE} .hoard-note-beside`)).toBeVisible({ visible: there });
      if (there) await expect(page.locator(`${PAGE} .hoard-note-beside [role=textbox]`)).toHaveText(MINE);
    };
    await openNote(page, 'The old wall', 'Lore');
    await page.locator(LINES, { hasText: 'Nobody knows' }).dblclick({ position: { x: 30, y: 10 } });
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await page.keyboard.type('Ask about the moon');
    await answers(app, { 'pages.edit': 'fail' });
    await KINDS['a note'].start(page);
    await page.keyboard.type(TYPED);
    await KINDS['a page of NEO\'s own'].start(page);
    await page.keyboard.type(TYPED);
    await inVault(two);
    await kept(false);
    await inVault(library);
    await kept(true);
  });
});

// Rule: what is being sent from a box, about a page or on a card, is not sent again until its answer
// comes, and the box says that it is being sent. Words typed there meanwhile stay in it. One not saved is
// said of where its box is, or by the name of its page.
const BOX = `${PAGE} .hoard-pane-composer:not([hidden])`;
const SENDS = {
  comment: {
    channel: 'marks.add',
    begin: async (page) => { await commentOn(page, 'Check the hours.'); },
    box: `${BOX} textarea`,
    button: 'Add comment',
    key: 'Control+Enter',
    stored: (marks) => marks.map((m) => m.thread.map((e) => e.body)),
    once: [['Check the hours.']],
    left: ' More.',
  },
  suggestion: {
    channel: 'marks.add',
    begin: async (page) => {
      await expect(page.locator(`${PAGE} .hoard-pane-suggest`)).toBeVisible();
      await page.locator(LINES).dblclick({ position: { x: 12, y: 10 } });
      await page.locator(`${PAGE} .hoard-pane-suggest`).click();
      await page.keyboard.press('Control+a');
      await page.keyboard.type('[[Harbourmaster]]');
    },
    box: `${BOX} #hoard-pane-suggest-text`,
    button: 'Suggest',
    key: 'Enter',
    stored: (marks) => marks.map((m) => m.proposed),
    once: ['[[Harbourmaster]]'],
    left: '[[Harbourmaster]] More.',
  },
  reply: {
    channel: 'marks.reply',
    begin: async (page) => {
      await commentOn(page, 'First.');
      await page.keyboard.press('Control+Enter');
      await expect(page.locator(CARDS)).toHaveCount(1);
      await page.locator(`${CARDS} textarea.hoard-reply`).click();
      await page.keyboard.type('Done at noon.');
    },
    box: `${CARDS} textarea.hoard-reply`,
    button: 'Reply',
    key: 'Control+Enter',
    stored: (marks) => marks.map((m) => m.thread.map((e) => e.body)),
    once: [['First.', 'Done at noon.']],
    left: ' More.',
  },
};
async function commentOn(page, words) {
  await page.locator(LINES).first().dblclick({ position: { x: 45, y: 10 } });
  await page.locator(`${PAGE} .hoard-pane-add`).click();
  await page.keyboard.type(words);
}
const showsPage = (page, title) => expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText(title);
const ANYWHERE = `${PAGE} .hoard-pane-marks`;

for (const [kind, { channel, begin, box, button, key, stored, once, left }] of Object.entries(SENDS)) {
  /** Ada's page, the librarian's for a suggestion, with the words in their box and what is sent held. */
  const sending = async (how, run) => {
    const vault = await launchVault({ notes: { ...VAULT, ...(kind === 'suggestion' ? LIBRARIANS : {}) } });
    const { app, page, library } = vault;
    try {
      await openNote(page, 'Ada Vell', 'Wiki');
      await unfold(page, 'Lore');
      await begin(page);
      await answers(app, { [channel]: how });
      const there = page.locator(PAGE).getByRole('button', { name: button, exact: true });
      const says = page.locator(PAGE).getByRole('button', { name: 'Sending…', exact: true });
      await expect(there).toBeEnabled();
      await page.keyboard.press(key);
      await expect.poll(() => holding(app)).toBe(1);
      await run({ app, page, there, says, onFile: () => stored(marksOf(library, ADA)) });
    } finally {
      await vault.fixture.close();
    }
  };

  test(`a ${kind} being sent is not sent again, there or after coming back, and its box says so`, async () => {
    await sending('hold', async ({ app, page, there, says, onFile }) => {
      await expect(says).toBeDisabled();
      await page.keyboard.press(key);
      await row(page, 'The old wall').click();
      await showsPage(page, 'The old wall');
      await expect(says).toHaveCount(0);
      await row(page, 'Ada Vell').click();
      await showsPage(page, 'Ada Vell');
      await expect(says).toBeDisabled();
      await page.locator(box).click();
      await page.keyboard.press(key);
      await says.dispatchEvent('click');
      await page.waitForTimeout(300);
      expect(await holding(app)).toBe(1);
      await answers(app, {});
      await release(app);
      await expect(page.locator(CARDS)).toHaveCount(1);
      await expect(says).toHaveCount(0);
      if (kind === 'reply') await expect(there).toBeEnabled();
      else await expect(page.locator(BOX)).toHaveCount(0);
      await expect.poll(onFile).toEqual(once);
      await page.waitForTimeout(500);
      expect(onFile()).toEqual(once);
    });
  });

  test(`words typed in the box while a ${kind} is sent stay there`, async () => {
    await sending('hold', async ({ app, page, there, onFile }) => {
      await page.keyboard.type(' More.');
      await answers(app, {});
      await release(app);
      await expect(page.locator(CARDS)).toHaveCount(1);
      await expect(there).toBeEnabled();
      await expect(page.locator(box)).toHaveValue(left);
      await expect(page.locator(box)).toBeFocused();
      expect(onFile()).toEqual(once);
      // and past another page
      await row(page, 'The old wall').click();
      await showsPage(page, 'The old wall');
      await row(page, 'Ada Vell').click();
      await showsPage(page, 'Ada Vell');
      await expect(page.locator(box)).toHaveValue(left);
    });
  });

  test(`a ${kind} that fails while another page shows is said of by its own page's name`, async () => {
    await sending('fail late', async ({ app, page, there }) => {
      const typed = await page.locator(box).inputValue();
      await row(page, 'The old wall').click();
      await showsPage(page, 'The old wall');
      await commentOn(page, 'About the wall.');
      await answers(app, {});
      await release(app);
      await expect(page.locator(`${ANYWHERE} > .hoard-alert`)).toHaveText(`Your ${kind} was not saved on “Ada Vell”: the disk could not be reached. Open that page to try again.`);
      await expect(page.locator(COMPOSER)).toHaveValue('About the wall.');
      await row(page, 'Ada Vell').click();
      await showsPage(page, 'Ada Vell');
      await expect(page.locator(box)).toHaveValue(typed);
      await expect(there).toBeEnabled();
    });
  });

  test(`a ${kind} that is saved when sent again is no longer said not to be`, async () => {
    await sending('fail late', async ({ app, page, onFile }) => {
      const alert = page.locator(`${ANYWHERE} > .hoard-alert`);
      await answers(app, {});
      await release(app);
      await expect(alert).toContainText(`Your ${kind} was not saved: the disk could not be reached.`);
      await page.locator(box).click();
      await page.keyboard.press(key);
      await expect.poll(onFile).toEqual(once);
      await expect(page.locator(CARDS)).toHaveCount(1);
      await expect(alert).toHaveText('');
    });
  });
}

for (const [how, answer] of Object.entries({ saved: {}, refused: { 'marks.state': 'fail' } })) {
  test(`Resolve pressed with an answer that is slow to be sent is done on its own page, though another shows, and ${how}`, async () => {
    const vault = await launchVault();
    try {
      const { app, page, library } = vault;
      await openNote(page, 'Ada Vell', 'Wiki');
      await unfold(page, 'Lore');
      await SENDS.reply.begin(page);
      await answers(app, { 'marks.reply': 'hold' });
      await page.locator(CARDS).getByRole('button', { name: 'Resolve', exact: true }).click();
      await expect.poll(() => holding(app)).toBe(1);
      await row(page, 'The old wall').click();
      await showsPage(page, 'The old wall');
      await answers(app, answer);
      await release(app);
      await expect.poll(() => marksOf(library, ADA)[0].thread.length).toBe(2);
      const alert = page.locator(`${ANYWHERE} > .hoard-alert`);
      if (how === 'saved') {
        await expect.poll(() => marksOf(library, ADA)[0].state).toBe('resolved');
        await page.waitForTimeout(300);
        await expect(alert).toHaveText('');
      } else {
        await expect(alert).toHaveText('It was not changed on “Ada Vell”: the disk could not be reached. Open that page to try again.');
        expect(marksOf(library, ADA)[0].state).toBe('open');
      }
    } finally {
      await vault.fixture.close();
    }
  });
}

for (const [how, { ask, to }] of Object.entries({
  renamed: { ask: (page) => page.keyboard.press('F2'), to: ['Vale', 'wiki/Vale.html'] },
  moved: {
    ask: async (page) => {
      await row(page, 'Ada Vell').click({ button: 'right' });
      await page.locator('.pop-menu').getByText('Move page…').click();
    },
    to: ['Places', 'wiki/Places/Ada Vell.html'],
  },
})) {
  for (const button of ['Resolve', 'Reply']) {
    test(`${button} pressed with an answer that is slow to be sent goes with its page, ${how} meanwhile`, async () => {
      const vault = await launchVault();
      try {
        const { app, page, library } = vault;
        await openNote(page, 'Ada Vell', 'Wiki');
        await unfold(page, 'Lore');
        await SENDS.reply.begin(page);
        await answers(app, { 'marks.reply': 'made late' });
        await page.locator(CARDS).getByRole('button', { name: button, exact: true }).click();
        await expect.poll(() => holding(app)).toBe(1);
        // shown anew first, as a press on its own row shows it
        await row(page, 'Ada Vell').click();
        await ask(page);
        await expect(page.locator('#notes-list input:focus')).toBeVisible();
        await page.keyboard.press('Control+a');
        await page.keyboard.type(to[0]);
        await page.keyboard.press('Enter');
        await expect.poll(() => existsSync(path.join(library, to[1]))).toBe(true);
        await expect(page.locator(CARDS)).toHaveCount(1);
        await answers(app, {});
        await release(app);
        const now = button === 'Resolve' ? 'resolved' : 'open';
        await expect.poll(() => marksOf(library, to[1])[0].state).toBe(now);
        expect(marksOf(library, to[1])[0].thread.map((e) => e.body)).toEqual(['First.', 'Done at noon.']);
        await expect(page.locator(CARDS).getByRole('button', { name: button === 'Resolve' ? 'Reopen' : 'Resolve', exact: true })).toBeEnabled();
        await expect(page.locator(`${CARDS} textarea.hoard-reply`)).toHaveValue('');
        await expect(page.locator(`${ANYWHERE} > .hoard-alert`)).toHaveText('');
      } finally {
        await vault.fixture.close();
      }
    });
  }
}

test('a comment on another page is sent while one is still being sent, and each is on its own page', async () => {
  const vault = await launchVault();
  try {
    const { app, page, library } = vault;
    await openNote(page, 'Ada Vell', 'Wiki');
    await unfold(page, 'Lore');
    await answers(app, { 'marks.add': 'hold' });
    await commentOn(page, 'On Ada.');
    await page.keyboard.press('Control+Enter');
    await row(page, 'The old wall').click();
    await showsPage(page, 'The old wall');
    await commentOn(page, 'On the wall.');
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => holding(app)).toBe(2);
    await answers(app, {});
    await release(app);
    await expect(page.locator(`${CARDS} .hoard-body`)).toHaveText(['On the wall.']);
    await expect.poll(() => marksOf(library, ADA).map((m) => m.thread[0].body)).toEqual(['On Ada.']);
  } finally {
    await vault.fixture.close();
  }
});

test('undo and redo in the comment box bring back no words written about another page, nor ones sent or cancelled', async () => {
  const vault = await launchVault();
  try {
    const { page } = vault;
    const box = page.locator(COMPOSER);
    const undone = async () => {
      const seen = new Set();
      for (const press of ['z', 'z', 'z', 'z', 'y', 'y', 'y', 'y']) {
        await page.keyboard.press(`Control+${press}`);
        seen.add(await box.inputValue());
      }
      return [...seen];
    };
    await openNote(page, 'Ada Vell', 'Wiki');
    await unfold(page, 'Lore');
    await commentOn(page, 'Alpha');
    await row(page, 'The old wall').click();
    await showsPage(page, 'The old wall');
    await commentOn(page, 'Bee');
    expect(await undone()).toEqual(['', 'Bee']);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await commentOn(page, 'Cee');
    expect(await undone()).toEqual(['', 'Cee']);
    await page.keyboard.press('Control+Enter');
    await expect(page.locator(CARDS)).toHaveCount(1);
    await commentOn(page, 'Dee');
    expect(await undone()).toEqual(['', 'Dee']);
    await row(page, 'Ada Vell').click();
    await showsPage(page, 'Ada Vell');
    await expect(box).toHaveValue('Alpha');
  } finally {
    await vault.fixture.close();
  }
});

import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { seedBook } from '../support/electron-profile.mjs';
import { ADA, EDITOR, PAGE, TIDES, VAULT, answers, editAt, launchVault, openNote, placeButton, row, showing, unfold, vaultOnDisk } from '../support/notes-vault.mjs';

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

import { test, expect } from '@playwright/test';
import { seedBook } from '../support/electron-profile.mjs';
import { pagesTab } from '../support/library-pages.mjs';
import { PAGE, TIDES, VAULT, answers, editAt, launchVault, openNote, placeButton, row, showing, unfold } from '../support/notes-vault.mjs';

// Rule: a call that is slow or fails is said in words, beside a Try again that asks once more, and is
// never drawn as if the answer were nothing: not an empty list, not an empty note, not a note with no
// comments. What was read before stays on screen.

const NONE = /No notes yet|No page|No comments|Choose a note/;
/** The three things the screen reads, how a writer comes to ask for each, and what shows it came. */
const READS = {
  'pages.list': {
    // a window drawn anew, so nothing was read before
    async ask({ page }) {
      await page.reload();
      await expect.poll(() => showing(page)).toBe('notes');
    },
    where: '#notes-list',
    says: { fail: 'Your notes could not be read: the disk could not be reached.', hang: 'The list is taking a while to read.' },
    came: (page) => expect(row(page, 'Lore')).toBeVisible(),
  },
  'pages.read': {
    async ask({ page }) {
      await unfold(page, 'Lore', 'Coast');
      await row(page, 'Tide tables').click();
    },
    where: '#notes-page',
    says: { fail: '“Tide tables” could not be read: the disk could not be reached.', hang: '“Tide tables” is taking a while to open.' },
    came: (page) => expect(page.locator(`${PAGE} .hoard-wiki-page`)).toContainText('floods twice a day'),
  },
  'marks.list': {
    async ask({ page }) { await openNote(page, 'Tide tables', 'Lore', 'Coast'); },
    where: '#notes-page',
    says: { fail: 'comments file could not be read', hang: 'The comments are taking a while to read.' },
    came: (page) => expect(page.locator(PAGE)).toContainText('No comments on this page'),
  },
};

for (const [channel, { ask, where, says, came }] of Object.entries(READS)) {
  for (const [how, words] of Object.entries(says)) {
    test(`${channel} that ${how === 'fail' ? 'fails' : 'does not answer'} says so with Try again, and never shows nothing`, async () => {
      const vault = await launchVault();
      const { app, page } = vault;
      try {
        await expect(row(page, 'Lore')).toBeVisible();
        await answers(app, { [channel]: how });
        await ask(vault);
        const side = page.locator(where);
        const again = side.getByRole('button', { name: 'Try again' });
        await expect(again).toBeVisible();
        await expect(side).toContainText(words);
        await expect(side.getByText(NONE).filter({ visible: true })).toHaveCount(0);
        // asked again while it is still so, it says so again
        await again.click();
        await expect(side).toContainText(words);
        await expect(again).toBeVisible();
        // and once it answers, the words and the button go
        await answers(app, {});
        await again.click();
        await came(page);
        await expect(again).toBeHidden();
        await expect(side).not.toContainText(words);
        // the keyboard is still on this side of the screen
        expect(await page.evaluate((where) => document.querySelector(where).contains(document.activeElement), where)).toBe(true);
      } finally {
        await vault.fixture.close();
      }
    });
  }
}

test('a list read again that fails leaves the list as it was, and the note open', async () => {
  const vault = await launchVault();
  const { app, page } = vault;
  try {
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await answers(app, { 'pages.list': 'fail' });
    await placeButton(page, 'books').click();
    await placeButton(page, 'notes').click();
    await expect(page.locator('#notes-list').getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(row(page, 'Tide tables')).toBeVisible();
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Tide tables');
    expect(VAULT[TIDES]).toContain('floods twice a day');
    await expect(page.locator(`${PAGE} .hoard-wiki-page`)).toContainText('floods twice a day');
  } finally {
    await vault.fixture.close();
  }
});

test('a save that does not answer as the page goes beside a book is said there, and never leaves the column blank', async () => {
  const vault = await launchVault();
  const { app, page } = vault;
  try {
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await editAt(page, 'floods twice a day');
    await answers(app, { 'pages.edit': 'hang' });
    await page.keyboard.type(' Kept.');
    await placeButton(page, 'books').click();
    await seedBook(page, '<p>A line of the book.</p>');
    await pagesTab(page, { read: false });
    const pages = page.locator('#nav-pane .hoard-tree-name');
    const wall = pages.filter({ hasText: 'The old wall' });
    if (!await wall.isVisible()) await pages.filter({ hasText: 'Lore' }).first().click();
    await wall.click();
    const column = page.locator('#split-body .hoard-page-column');
    await expect(column).toContainText('“The old wall” is taking a while to open.');
    await expect(column.locator('.hoard-wiki-status')).toBeVisible();
    await expect(column.getByRole('button', { name: 'Try again' })).toBeVisible();
    // and the other place's note is not shown as if it were this one's
    await expect(column.getByText('floods twice a day').filter({ visible: true })).toHaveCount(0);
  } finally {
    await vault.fixture.close();
  }
});

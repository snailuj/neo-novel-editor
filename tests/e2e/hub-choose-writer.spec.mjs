import { expect, test } from '@playwright/test';
import { CHOOSE, COLUMN, HUB, NOTES, OTHER_HUB, columnTitle, hubMenu, hubRow, launchBook, meta, noteOf, openHub } from '../support/hub-book.mjs';
import { pressAfter } from '../support/hub-status.mjs';
import { rowOf } from '../support/library-pages.mjs';
import { answers, holding, onDisk, release } from '../support/notes-vault.mjs';

// The writer goes on while a hub is on its way (book/choose-hub.ts, book/hub-row.ts), with a real
// pointer and real keys, and with what is asked of the library long in coming. Rules:
// - a hub comes in the place of no words the writer went on in since they asked for it;
// - each sentence is whole where it was typed, on the disk too, and in no other note;
// - the hub chosen is the book's all the same, and is shown to a writer who waits or writes in the book.

const HARBOUR = 'lore/Harbour.html';
const VAULT = { ...NOTES, [HUB]: noteOf('Low Water', [meta('type', 'project'), meta('setting', 'Harbour town')], '<p>The one about the chain across the harbour mouth.</p>') };
const FIRST = 'The rope went slack';
const REST = ' and Ness let it go';
const SENTENCE = FIRST + REST;
const BOOK_LINE = 'Ness reached the harbour wall as the light went.';

const note = (id, line) => ({
  go: (page) => pressAfter(page, `${COLUMN} .hoard-note-editor`, line),
  typed: async ({ library }) => { await expect.poll(() => onDisk(library, id)).toContain(`<p>${line}${SENTENCE}</p>`); },
});
/** Where the writer goes on from the hub shown, which note stands beside the book after it, and where the sentence is to be. */
const PLACES = {
  'the hub still shown': { ...note(HUB, 'The one about the chain across the harbour mouth.'), id: HUB, shows: 'Low Water' },
  'a property box of it': {
    async go(page) {
      await page.getByRole('region', { name: 'Properties' }).getByRole('button', { name: /^Change setting, now /i }).click();
      await page.keyboard.press('Control+a');
    },
    async typed({ page, library }) {
      await expect(page.getByRole('region', { name: 'Properties' }).getByRole('combobox')).toHaveValue(SENTENCE);
      await page.keyboard.press('Enter');
      await expect.poll(() => onDisk(library, HUB)).toContain(meta('setting', SENTENCE));
    },
    id: HUB, shows: 'Low Water',
  },
  'another note': {
    ...note(HARBOUR, 'Two boats share one rope.'), id: HARBOUR, shows: 'Harbour',
    async go(page) {
      const row = rowOf(page.locator('#nav-pane .hoard-tree'));
      if (!await row('Harbour').isVisible()) await row('Lore').click();
      await row('Harbour').click();
      await expect(columnTitle(page)).toHaveText('Harbour');
      await pressAfter(page, `${COLUMN} .hoard-note-editor`, 'Two boats share one rope.');
    },
  },
  'the chapter': {
    go: (page) => pressAfter(page, '#chapters', BOOK_LINE),
    typed: ({ page }) => expect(page.locator('#chapters')).toContainText(BOOK_LINE + SENTENCE),
    id: null, shows: null,
  },
};

/** What is asked for with the note `from` shown: `to` is the hub that comes of it, and `reads` how many times its file is asked for on the way. */
const ASKS = {
  'another hub chosen': {
    from: HUB, to: OTHER_HUB, title: 'Salt road', reads: 2, book: {},
    async ask(page) {
      await hubRow(page).click({ button: 'right' });
      await hubMenu(page).filter({ hasText: 'Choose another hub' }).click();
      await page.locator(`${CHOOSE} .palette-row`, { hasText: 'Salt road' }).click();
    },
  },
  'the hub\'s row pressed': { from: HUB, to: OTHER_HUB, title: 'Salt road', reads: 1, book: { hub: OTHER_HUB }, ask: (page) => hubRow(page).click() },
};

async function beside(use, { from, book }) {
  const vault = await launchBook({ notes: VAULT, book });
  try {
    if (book.hub) {
      await vault.page.evaluate((id) => window.hoard.wiki.pane.open(id), from);
      await expect(columnTitle(vault.page)).toHaveText('Low Water');
    } else await openHub(vault.page);
    await use(vault);
  } finally {
    await vault.fixture.close();
  }
}
/** The one call held is made, and the next is held in its turn where there is one. */
async function next(app, more) {
  if (!more) await answers(app, {});
  await release(app);
  if (more) await expect.poll(() => holding(app)).toBe(1);
}

for (const [what, asked] of Object.entries(ASKS)) {
  const { to, title, reads, ask } = asked;
  for (const [where, { go, typed, id, shows }] of Object.entries(PLACES)) {
    for (let read = 1; read <= reads; read++) {
      test(`${what}, and the writer goes on in ${where} as its file is read${reads > 1 ? `, time ${read} of ${reads}` : ''}: the sentence is whole there and nowhere else`, async () => {
        await beside(async (vault) => {
          const { app, page, library, bookOnDisk } = vault;
          await answers(app, { 'pages.read': 'hold', only: to });
          await ask(page);
          await expect.poll(() => holding(app)).toBe(1);
          for (let n = 1; n < read; n++) await next(app, true);
          await go(page);
          await page.keyboard.type(FIRST);
          if (id === null && read < reads) await next(app, true);
          await next(app, false);
          await page.waitForTimeout(200);
          await page.keyboard.type(REST);
          await typed(vault);
          await expect(columnTitle(page)).toHaveText(shows ?? title);
          await expect.poll(() => bookOnDisk().hub).toBe(to);
          await expect(hubRow(page)).toContainText(title);
          await page.waitForTimeout(1200); // longer than a save waits
          for (const other of Object.keys(VAULT)) if (other !== id) expect(onDisk(library, other), other).toBe(VAULT[other]);
          if (id) await expect(page.locator('#chapters')).not.toContainText('rope went');
          // no stop is left of what was not shown
          if (id === HUB) await expect(page.locator(COLUMN).getByRole('button', { name: 'Back', exact: true })).toBeDisabled();
          // and a press shows it to a writer who waits
          await hubRow(page).click();
          await expect(columnTitle(page)).toHaveText(title);
        }, asked);
      });
    }
  }
}

for (const [what, asked] of Object.entries(ASKS)) {
  test(`${what} by a writer who waits is shown, however long it is in coming, and though the row is pressed twice`, async () => {
    await beside(async ({ app, page, bookOnDisk }) => {
      await answers(app, { 'pages.read': 'hold', only: asked.to });
      await asked.ask(page);
      await expect.poll(() => holding(app)).toBe(1);
      if (asked.reads === 1) await hubRow(page).click();
      await page.waitForTimeout(300);
      await next(app, false);
      await expect(columnTitle(page)).toHaveText(asked.title);
      await expect.poll(() => bookOnDisk().hub).toBe(asked.to);
    }, asked);
  });
}

test('another note opened as the hub chosen is looked for stays, though nothing is typed in it yet', async () => {
  const asked = ASKS['another hub chosen'];
  await beside(async ({ app, page, bookOnDisk }) => {
    await answers(app, { 'pages.read': 'hold', only: asked.to });
    await asked.ask(page);
    await expect.poll(() => holding(app)).toBe(1);
    const row = rowOf(page.locator('#nav-pane .hoard-tree'));
    await row('Lore').click();
    await row('Harbour').click();
    await expect(columnTitle(page)).toHaveText('Harbour');
    await next(app, false);
    await expect.poll(() => bookOnDisk().hub).toBe(asked.to);
    await expect(columnTitle(page)).toHaveText('Harbour');
  }, asked);
});

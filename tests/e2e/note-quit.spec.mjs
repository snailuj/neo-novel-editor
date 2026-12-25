import { test, expect } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProfile } from '../support/electron-profile.mjs';
import { PAGE, caretAt, pageBeside, pageFile } from '../support/pane-page.mjs';

// Rule: what was typed in the pane before NEO closes is in the page's file, or is offered
// when the page is next opened. NEO closes here the ways a writer closes it, by quitting
// and by the window's own button, straight after the last key.

const NOTE = 'lore/Harbour.html';
const HARBOUR = `<!doctype html>
<meta charset="utf-8">
<title>Harbour</title>
<body>
<h1>Harbour</h1>
<p>The wall is old.</p>
<p>The boats are new.</p>
</body>
`;
const EDITOR = '.hoard-note-editor .cm-content';
const VELL_HTML = '<p data-block="b1">A page of NEO\'s own.</p>';
const TYPED = ' It leans.';

const WAYS = {
  'NEO quits': (app) => app.evaluate(({ app }) => { setImmediate(() => app.quit()); }),
  'the window is closed': (app) => app.evaluate(({ app, BrowserWindow }) => {
    // on a Mac NEO stays open with no window; the test ends it either way
    app.once('window-all-closed', () => app.quit());
    setImmediate(() => BrowserWindow.getAllWindows()[0].close());
  }),
};

/** NEO closed one of WAYS, and gone. */
async function leave({ app }, way) {
  const gone = app.waitForEvent('close');
  await WAYS[way](app);
  await gone;
}

const noteState = (page) => page.evaluate(() => window.hoard.paneMarks.state().note);
const openPage = (page, id) => page.evaluate((id) => window.hoard.wiki.pane.open(id), id);

/** `run` with a library whose pane is shown, then NEO started again on what it left. */
async function acrossQuit(first, second, options = {}) {
  const beside = await pageBeside(VELL_HTML, { extra: { [NOTE]: HARBOUR }, ...options });
  let fixture = beside.fixture;
  try {
    await first(beside);
    await beside.fixture.close({ remove: false }).catch(() => {});
    fixture = await launchProfile(beside.profile);
    await fixture.page.waitForFunction(() => !!window.hoard);
    await second({ ...beside, fixture, page: fixture.page });
  } finally {
    await fixture.close().catch(() => {});
    await rm(beside.profile, { recursive: true, force: true });
  }
}

async function typeInNote(page) {
  await openPage(page, NOTE);
  await page.getByRole('button', { name: 'Edit this note' }).click();
  await expect(page.locator(EDITOR)).toBeFocused();
  await page.locator('.hoard-note-editor .cm-line', { hasText: 'The wall is old.' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(TYPED);
  expect(await noteState(page)).toMatchObject({ editing: NOTE, pending: true });
}

for (const way of Object.keys(WAYS)) {
  test(`words typed in a note just before ${way} are in its file, and nothing is left waiting`, async () => {
    await acrossQuit(async ({ fixture, page, library }) => {
      await typeInNote(page);
      expect(pageFile(library, NOTE)).toBe(HARBOUR);
      await leave(fixture, way);
      expect(pageFile(library, NOTE)).toBe(HARBOUR.replace('old.', `old.${TYPED}`));
    }, async ({ page, library }) => {
      // the words are in the file, so a change made to it later is never asked about
      await expect.poll(async () => (await noteState(page)).kept).toEqual([]);
      const later = HARBOUR.replace('new', 'sold');
      await writeFile(path.join(library, ...NOTE.split('/')), later);
      await openPage(page, NOTE);
      expect(await noteState(page)).toMatchObject({ editing: null, kept: [] });
      expect(pageFile(library, NOTE)).toBe(later);
    });
  });

  test(`words typed in one of NEO's own pages just before ${way} are in its file`, async () => {
    await acrossQuit(async ({ fixture, page, library }) => {
      await caretAt(page, 'NEO\'s own.', 'end');
      await page.keyboard.type(TYPED);
      expect(await page.evaluate(() => window.hoard.paneMarks.state().editing.pending)).toBe(true);
      expect(pageFile(library)).toBe(VELL_HTML);
      await leave(fixture, way);
      expect(pageFile(library)).toContain(`own.${TYPED}`);
    }, async ({ page }) => {
      await expect(page.locator(PAGE)).toHaveCount(1);
    });
  });
}

test('words that could not be saved as NEO quit are offered when the note is next opened', async () => {
  const elsewhere = HARBOUR.replace('old.', 'old. It stands.');
  await acrossQuit(async ({ fixture, page, library }) => {
    await typeInNote(page);
    // changed by another program in the same place, so the save is refused
    await writeFile(path.join(library, ...NOTE.split('/')), elsewhere);
    await leave(fixture, 'NEO quits');
    expect(pageFile(library, NOTE)).toBe(elsewhere);
  }, async ({ page, library }) => {
    await openPage(page, NOTE);
    await expect.poll(() => noteState(page)).toMatchObject({ editing: NOTE, conflict: true, kept: [NOTE] });
    await expect(page.locator(EDITOR)).toContainText(`The wall is old.${TYPED}`);
    expect(pageFile(library, NOTE)).toBe(elsewhere);
  });
});

// Without a history nothing else holds NEO open, and a library on a slow disk (a synced
// folder, a network share) answers late.
test('a save on its way as NEO quits is waited for, history or none', async () => {
  await acrossQuit(async ({ fixture, page, library }) => {
    await fixture.app.evaluate(() => {
      const files = process.mainModule.require('node:fs/promises');
      const { readFile } = files;
      files.readFile = async (...args) => {
        await new Promise((resolve) => { setTimeout(resolve, 400); });
        return readFile(...args);
      };
    });
    await caretAt(page, 'NEO\'s own.', 'end');
    await page.keyboard.type(TYPED);
    await leave(fixture, 'NEO quits');
    expect(pageFile(library)).toContain(`own.${TYPED}`);
  }, async ({ page }) => {
    await expect(page.locator(PAGE)).toHaveCount(1);
  }, { tracked: false });
});

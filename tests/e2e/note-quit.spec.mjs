import { test, expect } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProfile } from '../support/electron-profile.mjs';
import { NOTE_LINES, PAGE, caretAt, pageBeside, pageFile, columnSettled } from '../support/pane-page.mjs';
import { pressOnCard } from '../support/save-card.mjs';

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
  await page.locator('.hoard-note-editor .cm-line', { hasText: 'The wall is old.' }).click();
  await expect(page.locator(EDITOR)).toBeFocused();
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
      expect(await noteState(page)).toMatchObject({ editing: NOTE, pending: false, kept: [] });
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
      // the file has them, so they are not offered again
      await openPage(page, 'wiki/Vell.html');
      await expect(page.locator(PAGE)).toContainText(TYPED.trim());
      expect((await noteState(page)).beside).toBeNull();
    });
  });
}

// Rule: a save sent as NEO closed may have landed though its answer never came. Its words are
// never put into the file again, nor written over what came since, without the writer's word.
const SAVED = HARBOUR.replace('old.', `old.${TYPED}`);

/** Each read of a file in NEO's main half takes `ms`, so an answer comes after the window has gone. */
const slowly = ({ app }, ms) => app.evaluate((_electron, ms) => {
  const files = process.mainModule.require('node:fs/promises');
  const { readFile } = files;
  files.readFile = async (...args) => {
    await new Promise((resolve) => { setTimeout(resolve, ms); });
    return readFile(...args);
  };
}, ms);

/** Words typed in the note, NEO quit at once, the note's file then left as `since`, and NEO started and the note opened. */
const sentThenChanged = (since, check) => acrossQuit(async ({ fixture, page, library }) => {
  await typeInNote(page);
  await slowly(fixture, 400);
  await leave(fixture, 'NEO quits');
  expect(pageFile(library, NOTE)).toBe(SAVED);
  await writeFile(path.join(library, ...NOTE.split('/')), since);
}, async (beside) => {
  await beside.page.evaluate(async () => { await openBook((await neo.readLibrary()).shelves[0].bookIds[0]); });
  await openPage(beside.page, NOTE);
  await columnSettled(beside.page);
  await check(beside);
});

const ELSEWHERE = {
  'on another line': SAVED.replace('new.', 'new. They leak.'),
  'on the same line': SAVED.replace('The wall', 'The long wall'),
  'on the same line and another': SAVED.replace('The wall', 'The long wall').replace('new.', 'new. They leak.'),
  'on the lines around': SAVED.replace('<h1>Harbour', '<h1>Old Harbour').replace('new.', 'new. They leak.'),
};
for (const [where, since] of Object.entries(ELSEWHERE)) {
  test(`words saved as NEO quit are not asked about when the note was changed since ${where}`, async () => {
    await sentThenChanged(since, async ({ page, library }) => {
      await expect.poll(() => noteState(page)).toMatchObject({ editing: NOTE, pending: false, conflict: false, kept: [] });
      expect(pageFile(library, NOTE)).toBe(since);
    });
  });
}

const GONE = {
  'taken out since': HARBOUR,
  'taken out since, with a change on another line': HARBOUR.replace('new.', 'new. They leak.'),
  'taken out since, with changes on both sides': HARBOUR.replace('<h1>Harbour', '<h1>Old Harbour').replace('new.', 'new. They leak.'),
};
for (const [how, since] of Object.entries(GONE)) {
  test(`words saved as NEO quit and ${how} are put back only if the writer says so`, async () => {
    await sentThenChanged(since, async ({ page, library }) => {
      await expect.poll(() => noteState(page)).toMatchObject({ editing: NOTE, conflict: true, kept: [NOTE] });
      await expect(page.locator('.hoard-note-card').getByRole('alert')).toContainText('Choose which text to keep.');
      // past the time a save would take
      await page.waitForTimeout(1200);
      expect(pageFile(library, NOTE)).toBe(since);
      await pressOnCard(page.getByRole('button', { name: 'Use the file\'s text' }));
      await expect.poll(() => noteState(page)).toMatchObject({ conflict: false, kept: [] });
      expect(pageFile(library, NOTE)).toBe(since);
    });
  });
}

const BESIDE = '.hoard-note-beside';
const besideTheNote = async ({ page, library }, since) => {
  await expect.poll(() => noteState(page)).toMatchObject({ editing: NOTE, pending: false, conflict: false, kept: [] });
  await expect(page.locator(`${BESIDE}-words`)).toHaveText(`The wall is old.${TYPED}`);
  await expect(page.locator(EDITOR)).toBeVisible();
  expect(pageFile(library, NOTE)).toBe(since);
};
test('words that could not be saved as NEO quit are shown when the note is next opened', async () => {
  const elsewhere = HARBOUR.replace('old.', 'old. It stands.');
  await acrossQuit(async ({ fixture, page, library }) => {
    await typeInNote(page);
    // changed by another program in the same place, so the save is refused; the window has gone by then
    await writeFile(path.join(library, ...NOTE.split('/')), elsewhere);
    await slowly(fixture, 400);
    await leave(fixture, 'NEO quits');
    expect(pageFile(library, NOTE)).toBe(elsewhere);
  }, async (beside) => {
    await beside.page.evaluate(async () => { await openBook((await neo.readLibrary()).shelves[0].bookIds[0]); });
    await openPage(beside.page, NOTE);
    await besideTheNote(beside, elsewhere);
  });
});

const MAYBE = {
  'in a note that has given its name to another': HARBOUR.replace('The wall is old.', 'A different town.'),
  'in part written over': SAVED.replace('leans.', 'stands.').replace('new.', 'new. They leak.'),
};
for (const [how, since] of Object.entries(MAYBE)) {
  test(`words saved as NEO quit and ${how} are shown beside the note, which stays as it is`, async () => {
    await sentThenChanged(since, (beside) => besideTheNote(beside, since));
  });
}

test('words beside a note stay past a move, a restart and more typing, until the writer removes them', async () => {
  const since = MAYBE['in part written over'];
  await sentThenChanged(since, async (beside) => {
    const { page, library } = beside;
    await besideTheNote(beside, since);
    await openPage(page, 'wiki/Vell.html');
    await expect(page.locator(BESIDE)).toBeHidden();
    await page.reload();
    await page.waitForFunction(() => !!window.hoard);
    await page.evaluate(async () => { await openBook((await neo.readLibrary()).shelves[0].bookIds[0]); });
    await openPage(page, NOTE);
    await besideTheNote(beside, since);

    await page.locator('.hoard-note-editor .cm-line', { hasText: 'They leak.' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' All of them.');
    await expect.poll(() => pageFile(library, NOTE)).toBe(since.replace('leak.', 'leak. All of them.'));
    await expect(page.locator(BESIDE)).toBeVisible();

    await page.getByRole('button', { name: 'Remove these words' }).click();
    await expect(page.getByRole('button', { name: 'Leave them here' })).toBeFocused();
    await page.getByRole('button', { name: 'Leave them here' }).click();
    await expect(page.locator(`${BESIDE}-words`)).toBeVisible();
    await page.getByRole('button', { name: 'Remove these words' }).click();
    await page.getByRole('button', { name: 'Remove them for good' }).click();
    await expect(page.locator(BESIDE)).toBeHidden();
    await openPage(page, 'wiki/Vell.html');
    await openPage(page, NOTE);
    expect((await noteState(page)).beside).toBeNull();
    expect(pageFile(library, NOTE)).toBe(since.replace('leak.', 'leak. All of them.'));
  });
});

// Rule: words beside a note, and what can be done with them, are in view when the note is
// opened and at each step after, whatever the size of the window.
for (const [size, { width, height, zoom, lines }] of Object.entries({
  'an ordinary window': { width: 1280, height: 800, zoom: 1, lines: 1 },
  'the smallest window, with many words': { width: 700, height: 600, zoom: 1, lines: 40 },
  'the smallest window, made larger to read': { width: 700, height: 600, zoom: 1.5, lines: 40 },
})) {
  test(`the buttons of words beside a note are in view when it is opened and as they are used: ${size}`, async () => {
    const { fixture, page } = await pageBeside(VELL_HTML, { extra: { [NOTE]: HARBOUR.replace('</body>', `${'<p>More of the note.</p>\n'.repeat(40)}</body>`) } });
    try {
      const words = Array.from({ length: lines }, (_, n) => `The wall is old, ${n}.`).join('\n');
      await page.evaluate(([id, words]) => localStorage.setItem('hoard-note-beside', JSON.stringify({ [id]: words })), [NOTE, words]);
      await page.reload();
      await page.waitForFunction(() => !!window.hoard);
      await fixture.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [width, height]);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      await page.evaluate(async (zoom) => {
        document.documentElement.style.setProperty('--ui-zoom', zoom);
        await openBook((await neo.readLibrary()).shelves[0].bookIds[0]);
      }, zoom);
      await openPage(page, NOTE);
      await expect(page.locator(BESIDE)).toBeVisible();
      const remove = page.getByRole('button', { name: 'Remove these words' });
      const whole = { ratio: 0.99 };
      await expect(remove).toBeInViewport(whole);
      // some of the words as well, not the buttons alone
      await expect(page.locator(`${BESIDE}-words`)).toBeInViewport();
      // a click would scroll to what it is made on
      await remove.evaluate((button) => button.click());
      await expect(page.getByRole('button', { name: 'Leave them here' })).toBeInViewport(whole);
      await expect(page.getByRole('button', { name: 'Remove them for good' })).toBeInViewport(whole);
      await page.getByRole('button', { name: 'Leave them here' }).evaluate((button) => button.click());
      await expect(remove).toBeInViewport(whole);
    } finally {
      await fixture.close();
    }
  });
}

// Rule: that box never takes the pane from where the writer has it: a place the note was
// opened at, or the line being typed in.
const LONG = HARBOUR.replace('</body>', `${Array.from({ length: 60 }, (_, n) => `<p>Line ${n} of the note.</p>\n`).join('')}<p>The {++long ++}end.</p>\n</body>`);
/** A long note, opened by `run`, with `stored` put in this window's store before NEO starts. */
async function longNote(stored, run) {
  const beside = await pageBeside(VELL_HTML, { extra: { [NOTE]: LONG } });
  const { fixture, page } = beside;
  try {
    await page.evaluate(([name, value]) => localStorage.setItem(name, JSON.stringify({ 'lore/Harbour.html': value })), stored);
    await page.reload();
    await page.waitForFunction(() => !!window.hoard);
    await page.evaluate(async () => { await openBook((await neo.readLibrary()).shelves[0].bookIds[0]); });
    await openPage(page, 'wiki/Vell.html');
    await columnSettled(page);
    await run(beside);
  } finally {
    await fixture.close();
  }
}
const OPENED = {
  'at words found in it': { open: (page) => page.evaluate((id) => window.hoard.wiki.pane.open(id, { pIdx: 50, off: 0, len: 7 }), NOTE), sees: 'Line 48 of the note.' },
  'at its first suggestion': { open: (page) => page.evaluate((id) => window.hoard.paneMarks.openSuggestions(id), NOTE), sees: 'end.' },
};
for (const [how, { open, sees }] of Object.entries(OPENED)) {
  test(`a note opened ${how} is shown there, though words are kept beside it`, async () => {
    await longNote(['hoard-note-beside', 'The wall is old. It leans.'], async ({ page }) => {
      await open(page);
      await expect(page.locator(`${BESIDE}-words`)).toHaveText('The wall is old. It leans.');
      await page.waitForTimeout(500);
      await expect(page.locator(NOTE_LINES, { hasText: sees })).toBeInViewport();
    });
  });
}
test('words put beside a note while the writer types in it leave the line typed in where it is', async () => {
  const typed = LONG.replace('old.', `old.${TYPED}`);
  await longNote(['hoard-note-drafts', { base: LONG, sent: typed, typed }], async ({ page, library }) => {
    await openPage(page, NOTE);
    await expect.poll(() => noteState(page)).toMatchObject({ editing: NOTE, conflict: true });
    const line = page.locator('.hoard-note-editor .cm-line', { hasText: 'Line 45 of' });
    await line.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' More');
    await writeFile(path.join(library, ...NOTE.split('/')), LONG.replace('The wall is old.', 'The fence is new. It leant.'));
    await page.evaluate(() => window.hoard.wiki.pane.reload());
    await expect(page.locator(`${BESIDE}-words`)).toContainText('It leans.');
    await page.waitForTimeout(500);
    await expect(line).toBeInViewport();
  });
});

for (const [where, seen] of Object.entries({ 'before the pane has seen it': false, 'and the pane has shown it': true })) {
  test(`words put back never go over a change made to their line while the question is open, ${where}`, async () => {
    await sentThenChanged(HARBOUR, async ({ page, library }) => {
      await expect.poll(() => noteState(page)).toMatchObject({ conflict: true });
      const newer = HARBOUR.replace('old.', 'old. It was moved.');
      await writeFile(path.join(library, ...NOTE.split('/')), newer);
      if (seen) await openPage(page, NOTE);
      else await pressOnCard(page.getByRole('button', { name: 'Keep what I typed' }));
      // with the file's own line, had the writer passed that over before it changed again
      await expect(page.locator(`${BESIDE}-words`)).toHaveText(seen ? `The wall is old.${TYPED}` : `The wall is old.\nThe wall is old.${TYPED}`);
      await expect.poll(() => noteState(page)).toMatchObject({ conflict: false, kept: [], text: newer });
      expect(pageFile(library, NOTE)).toBe(newer);
    });
  });
}

test('words put back by the writer leave what another device wrote on another line', async () => {
  const since = HARBOUR.replace('new.', 'new. They leak.');
  await sentThenChanged(since, async ({ page, library }) => {
    await pressOnCard(page.getByRole('button', { name: 'Keep what I typed' }));
    await expect.poll(() => pageFile(library, NOTE)).toBe(since.replace('old.', `old.${TYPED}`));
    await expect.poll(async () => (await noteState(page)).kept).toEqual([]);
  });
});

test('the question goes when the note is found to have the words, and stays past another close until then', async () => {
  await sentThenChanged(HARBOUR.replace('new.', 'new. They leak.'), async ({ page, library }) => {
    await expect.poll(() => noteState(page)).toMatchObject({ conflict: true });
    await page.reload();
    await page.waitForFunction(() => !!window.hoard);
    await openPage(page, NOTE);
    await expect.poll(() => noteState(page)).toMatchObject({ editing: NOTE, conflict: true, kept: [NOTE] });
    // a slow sync brings the save in, with the other device's change beside it
    const both = SAVED.replace('new.', 'new. They leak.');
    await writeFile(path.join(library, ...NOTE.split('/')), both);
    await openPage(page, NOTE);
    await expect.poll(() => noteState(page)).toMatchObject({ conflict: false, kept: [], text: both });
    expect(pageFile(library, NOTE)).toBe(both);
  });
});

test('words typed while a save was on its way are saved too when NEO quits before its answer', async () => {
  await acrossQuit(async ({ fixture, page }) => {
    await typeInNote(page);
    await slowly(fixture, 1500);
    await expect.poll(async () => (await noteState(page)).pending).toBe(false);
    await page.keyboard.type(' It hums.');
    await leave(fixture, 'NEO quits');
  }, async ({ page, library }) => {
    await openPage(page, NOTE);
    await expect.poll(() => pageFile(library, NOTE)).toBe(SAVED.replace(TYPED, `${TYPED} It hums.`));
    await expect.poll(() => noteState(page)).toMatchObject({ conflict: false, kept: [] });
  });
});

// Without a history nothing else holds NEO open, and a library on a slow disk (a synced
// folder, a network share) answers late.
test('a save on its way as NEO quits is waited for, history or none', async () => {
  await acrossQuit(async ({ fixture, page, library }) => {
    await slowly(fixture, 400);
    await caretAt(page, 'NEO\'s own.', 'end');
    await page.keyboard.type(TYPED);
    await leave(fixture, 'NEO quits');
    expect(pageFile(library)).toContain(`own.${TYPED}`);
  }, async ({ page }) => {
    await expect(page.locator(PAGE)).toHaveCount(1);
  }, { tracked: false });
});

// Rule: a line typed in one of NEO's own pages as NEO quit is offered when the page is next opened if
// that very line is not in it by then, whatever else of its save is.
const OWN = '<p data-block="b1">The wall.</p><p data-block="b2">* * *</p><p data-block="b3">Its keeper rows.</p>';
const OWN_SINCE = {
  'added to': { since: (html) => html.replace('Kelp.', 'Kelp. And ropes.'), kept: 'Its keeper rows. Kelp.' },
  'with a line made then changed, and the other as it was': { since: (html) => html.replace('rows. Kelp.', 'sails at noon.'), kept: 'Its keeper rows. Kelp.' },
  'taken back out': { since: () => OWN, kept: 'Its keeper rows. Kelp. * * *' },
  'left as it was': { since: (html) => html.replace('The wall.', 'The old wall.'), kept: '' },
};
for (const [how, { since, kept }] of Object.entries(OWN_SINCE)) {
  test(`words saved in one of NEO's own pages as NEO quit, their paragraph ${how} since, are ${kept ? 'offered' : 'not offered'}`, async () => {
    const id = 'wiki/Own.html';
    await acrossQuit(async ({ fixture, page, library }) => {
      await openPage(page, id);
      await expect(page.locator(PAGE)).toHaveAttribute('contenteditable', 'true');
      await caretAt(page, 'rows.');
      await page.keyboard.type(' Kelp.');
      await page.keyboard.press('Enter');
      await page.keyboard.type('* * *');
      await slowly(fixture, 400);
      await leave(fixture, 'NEO quits');
      expect(pageFile(library, id)).toContain('rows. Kelp.');
      await writeFile(path.join(library, ...id.split('/')), since(pageFile(library, id)));
    }, async ({ page }) => {
      await page.evaluate(async () => { await openBook((await neo.readLibrary()).shelves[0].bookIds[0]); });
      await openPage(page, id);
      await expect(page.locator(PAGE)).toBeVisible();
      await expect(page.locator(PAGE)).toContainText('wall.');
      if (kept) await expect(page.locator(`${BESIDE}-words`)).toHaveText(kept);
      else await expect(page.locator(BESIDE)).toBeHidden();
    }, { tracked: false, extra: { [id]: OWN } });
  });
}

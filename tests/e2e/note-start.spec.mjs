import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { contrast, small } from '../support/looks.mjs';
import { answers, EDITOR as ON_NOTES, holding, launchVault, note, onDisk, openNote, release, row } from '../support/notes-vault.mjs';
import { pageBeside, pageFile } from '../support/pane-page.mjs';
import { pressOnCard } from '../support/save-card.mjs';

// A note begun from a link that leads nowhere (wiki/note-start.ts, note-edit.ts), with real keys
// and a real pointer. What each state does with each thing that can happen is held by the unit
// tests (tests/unit/note-starting.test.ts). This holds what the app and the disk decide: that the
// letters land in the new note, that its file is on disk as typed, and that none is when nothing
// was typed, beside a book, on the Notes screen and from a table's cell.
// START_SHOTS=<folder> takes the pictures.

const QUAY = 'inbox/Quay.html';
const FERRY = 'inbox/Night Ferry.html';
const NOTES = {
  [QUAY]: note('Quay', '<p>The last boat is the [[Night Ferry]] of the week.</p>\n<table>\n<tr><td>Boat</td><td>[[Night Ferry]]</td></tr>\n</table>'),
  'inbox/Rope.html': note('Rope', '<p>Rope remembers the last knot.</p>'),
};
const COLUMN = '.hoard-page-column';
const EDITOR = `${COLUMN} .hoard-note-editor .cm-content`;
const title = (page) => page.locator(`${COLUMN} .hoard-wiki-title`);
const line = (page) => page.locator('.hoard-note-state');
const alert = (page) => page.locator('.hoard-note-problem');
const offer = (page) => page.locator('.hoard-unmade-note:visible');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const inbox = (library) => readdirSync(path.join(library, 'inbox')).sort();
const made = (words) => new RegExp(`^<!doctype html>\\n<meta charset="utf-8">\\n<title>Night Ferry</title>\\n<meta name="created" content="\\d{4}-\\d\\d-\\d\\d">\\n<body>\\n<h1>Night Ferry</h1>\\n${words}\\n</body>\\n$`);
const EMPTY = 'This note isn\'t made yet. Nothing is saved until you type, and then it goes in inbox.';

const IN_BOTH = {
  'on the Notes screen': async (run) => {
    const vault = await launchVault({ notes: NOTES });
    try {
      await openNote(vault.page, 'Quay', 'Inbox');
      await run(vault);
    } finally {
      await vault.fixture.close();
    }
  },
  'beside a book': async (run) => {
    const beside = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra: NOTES, tracked: false });
    try {
      await beside.page.evaluate((id) => window.hoard.wiki.pane.open(id), QUAY);
      await expect(title(beside.page)).toHaveText('Quay');
      await run(beside);
    } finally {
      await beside.fixture.close();
    }
  },
};
/** The ways to the link: with the pointer in the text, and by keys in a cell of the table. */
const WAYS = {
  'a click in the text': (page) => page.locator(`${EDITOR} .hne-link-missing`).first().click(),
  'Ctrl+Enter in a table\'s cell': async (page) => {
    await page.locator(`${EDITOR} td`, { hasText: 'Boat' }).click();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Control+Enter');
  },
};

// First-Letter-Moves-Nothing: the words stay where they are as the first of them are typed and saved.
for (const [place, open] of Object.entries(IN_BOTH)) {
  test(`the first letter typed moves no text, in a wide window or a narrow one, by a long name or a short one, ${place}`, async () => {
    await open(async ({ page }) => {
      const names = ['Night Ferry', 'Who holds the lamp? Nobody has said since the tide took the old quay and the keeper with it'];
      const top = () => page.evaluate(() => {
        const at = (selector) => document.querySelector(selector).getBoundingClientRect();
        return [at('.hoard-note-editor .cm-line').top, at('.hoard-note-state').height].map(Math.round);
      });
      for (const width of [1280, 1000]) {
        await page.setViewportSize({ width, height: 800 });
        for (const [i, name] of names.entries()) {
          await page.evaluate((name) => window.hoard.wiki.pane.start({ title: name }), `${name} ${width}`);
          await expect(line(page)).toContainText('Nothing is saved until you type');
          const before = await top();
          await page.keyboard.type('F');
          await expect(line(page)).toContainText('Making this note');
          expect(await top(), `${width} ${i} being made`).toEqual(before);
          await expect(line(page)).toContainText('only started: 1 of 40 words.');
          expect(await top(), `${width} ${i} only started`).toEqual(before);
        }
      }
      // the room is that note's own
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), 'inbox/Rope.html');
      await expect(line(page)).toContainText('only started: 5 of 40 words.');
      expect((await top())[1]).toBeLessThan(30);
    });
  });
}

for (const [place, open] of Object.entries(IN_BOTH)) {
  test(`a link with no note opens an empty one to type in, whose file is there once something is, ${place}`, async () => {
    await open(async ({ page, library }) => {
      for (const [way, go] of Object.entries(WAYS)) {
        await go(page);
        await expect(title(page), way).toHaveText('Night Ferry');
        await expect(line(page), way).toHaveText(EMPTY);
        // gone from as it is, by the keys
        await page.waitForTimeout(1200);
        await page.keyboard.press('Alt+ArrowLeft');
        await expect(title(page)).toHaveText('Quay');
        expect(inbox(library), way).toEqual(['Quay.html', 'Rope.html']);
        await expect(button(page, 'Forward')).toBeDisabled();
      }
      await WAYS['a click in the text'](page);
      await expect(line(page)).toHaveText(EMPTY);
      await page.keyboard.type('Fog on the water.');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Nobody rows.');
      await expect(line(page)).toHaveText('In inbox, only started: 6 of 40 words.');
      await expect.poll(() => pageFile(library, FERRY)).toMatch(made('<p>Fog on the water.</p>\n<p>Nobody rows.</p>'));
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(title(page)).toHaveText('Quay');
      // every link to it leads to it now
      await expect(page.locator(`${EDITOR} .hne-link`)).toHaveCount(2);
      await expect(page.locator(`${EDITOR} .hne-link-missing`)).toHaveCount(0);
      await page.locator(`${EDITOR} .hne-link`).first().click();
      await expect(title(page)).toHaveText('Night Ferry');
      await expect(page.locator(EDITOR)).toContainText('Nobody rows.');
      expect(pageFile(library, QUAY)).toBe(NOTES[QUAY]);
      expect(inbox(library)).toEqual(['Night Ferry.html', 'Quay.html', 'Rope.html']);
    });
  });
}

// The writer who presses Save again and goes on in the chapter keeps the keyboard there, whatever comes of it; one who waits has it in the note.
for (const how of ['hold', 'fail late']) {
  test(`Save again on a note whose file was not made, and the writer goes on in the chapter: the sentence is whole there, and the note ${how === 'hold' ? 'is made' : 'is not made'} without it`, async () => {
    await IN_BOTH['beside a book'](async ({ fixture, page, library }) => {
      const chapter = page.locator('#chapters p').first();
      const was = await chapter.innerText();
      await WAYS['a click in the text'](page);
      await expect(line(page)).toHaveText(EMPTY);
      await answers(fixture.app, { 'pages.create': 'fail' });
      await page.keyboard.type('Fog on the water.');
      await expect(button(page, 'Save again')).toBeVisible();
      await answers(fixture.app, { 'pages.create': how });
      await pressOnCard(button(page, 'Save again'));
      await expect.poll(() => holding(fixture.app)).toBeGreaterThan(0);
      await chapter.click();
      await page.keyboard.press('End');
      await page.keyboard.type(' The rope went slack,');
      if (how === 'hold') await answers(fixture.app, {});
      await release(fixture.app);
      if (how === 'hold') await expect.poll(() => existsSync(path.join(library, FERRY))).toBe(true);
      else await expect(alert(page)).toBeVisible();
      await page.waitForTimeout(200);
      await page.keyboard.type(' and Ness let it go.');
      await expect(chapter).toHaveText(`${was} The rope went slack, and Ness let it go.`);
      await expect(page.locator(EDITOR)).not.toContainText('Ness');
      if (how === 'hold') expect(pageFile(library, FERRY)).toMatch(made('<p>Fog on the water.</p>'));
      else expect(inbox(library)).toEqual(['Quay.html', 'Rope.html']);
      expect(pageFile(library, QUAY)).toBe(NOTES[QUAY]);
    });
  });
}

test('Save again pressed twice by a writer who waits leaves the keyboard in the note, where the next words go', async () => {
  await IN_BOTH['beside a book'](async ({ fixture, page, library }) => {
    await WAYS['a click in the text'](page);
    await expect(line(page)).toHaveText(EMPTY);
    await answers(fixture.app, { 'pages.create': 'fail' });
    await page.keyboard.type('Fog on the water.');
    await expect(button(page, 'Save again')).toBeVisible();
    await answers(fixture.app, { 'pages.create': 'hold' });
    await pressOnCard(button(page, 'Save again'), 'dblclick');
    await expect.poll(() => holding(fixture.app)).toBeGreaterThan(0);
    await answers(fixture.app, {});
    await release(fixture.app);
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type(' Nobody rows.');
    await expect.poll(() => pageFile(library, FERRY)).toMatch(made('<p>Fog on the water. Nobody rows.</p>'));
  });
});

test('letters typed and undone before a moment has passed leave no file, and undoing more takes back nothing of the book\'s', async () => {
  await IN_BOTH['beside a book'](async ({ page, library }) => {
    const book = () => page.locator('#chapters').innerText();
    await page.locator('#chapters p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Typed in the book.');
    const was = await book();
    await WAYS['a click in the text'](page);
    await expect(line(page)).toHaveText(EMPTY);
    await page.keyboard.type('Fo');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
    await expect(line(page)).toHaveText(EMPTY);
    await page.waitForTimeout(1200);
    expect([await book(), inbox(library)]).toEqual([was, ['Quay.html', 'Rope.html']]);
  });
});

test('a new note is in the list of the Notes screen, and its row is the one shown', async () => {
  await IN_BOTH['on the Notes screen'](async ({ page, library }) => {
    await WAYS['a click in the text'](page);
    await expect(line(page)).toHaveText(EMPTY);
    await expect(row(page, 'Night Ferry')).toHaveCount(0);
    await page.keyboard.type('Fog');
    await expect(row(page, 'Night Ferry')).toHaveAttribute('aria-current', /.+/);
    expect(onDisk(library, FERRY)).toMatch(made('<p>Fog</p>'));
    await expect(page.locator(ON_NOTES)).toBeFocused();
  });
});

test('words whose note could not be made are there after NEO is closed and opened again, and are made from their offer', async () => {
  const first = await launchVault({ notes: NOTES });
  const { profile } = first;
  try {
    await openNote(first.page, 'Quay', 'Inbox');
    await answers(first.fixture.app, { 'pages.create': 'fail' });
    await WAYS['a click in the text'](first.page);
    await expect(line(first.page)).toHaveText(EMPTY);
    await first.page.keyboard.type('Fog on the water.');
    await expect(alert(first.page)).toHaveText('This note was not made: the disk could not be reached. Your words are kept on this computer.');
  } finally {
    await first.fixture.app.close();
  }
  const { page, library, fixture } = await launchVault({ profile });
  try {
    expect(inbox(library)).toEqual(['Quay.html', 'Rope.html']);
    await expect(offer(page)).toContainText('Night Ferry is not made yet. What you typed is kept.');
    await offer(page).getByRole('button', { name: 'Open it' }).click();
    await expect(title(page)).toHaveText('Night Ferry');
    await expect(line(page)).toHaveText('In inbox, only started: 4 of 40 words.');
    await expect(offer(page)).toHaveCount(0);
    expect(onDisk(library, FERRY)).toMatch(made('<p>Fog on the water.</p>'));
  } finally {
    await fixture.close();
  }
});

// Late-Comes-Quietly: a note asked for and slow to open takes the keyboard only from a writer who has gone on in no other text,
// whichever call is slow: the save of the page left, the list the link is looked up in, or the names read before it.
const TO_FERRY = {
  'its row': { press: (page) => button(page, 'Open it').click(), slow: ['pages.edit'] },
  'a link to it': { press: (page) => page.locator(`${EDITOR} a, ${EDITOR} [class*=hne-link]`, { hasText: 'the ferry' }).first().click(), slow: ['pages.edit'] },
  'a link by its name': { press: (page) => page.locator(`${EDITOR} .hne-link-missing`, { hasText: 'Night Ferry' }).first().click(), slow: ['pages.list', 'pages.names', 'pages.edit'], isNotShown: true },
  'a link to it, its file gone': { press: (page) => page.locator(`${EDITOR} a, ${EDITOR} [class*=hne-link]`, { hasText: 'the ferry' }).first().click(), slow: ['pages.list', 'pages.edit'], isGone: true },
};
for (const [how, { press, slow, isNotShown, isGone }] of Object.entries(TO_FERRY)) {
  const cases = slow.flatMap((channel) => ['goes on in the chapter', 'waits', ...(channel === 'pages.list' ? ['types on in the note left'] : [])].map((writer) => [channel, writer]));
  for (const [channel, writer] of cases) {
    const goesOn = writer === 'goes on in the chapter';
    test(`a note with kept words, opened by ${how} while ${channel} is slow, ${goesOn ? 'leaves the keyboard with' : 'has the keyboard of'} a writer who ${writer}`, async () => {
      await IN_BOTH['beside a book'](async ({ fixture, page, library }) => {
        const open = (id) => page.evaluate((id) => window.hoard.wiki.pane.open(id), id);
        const refused = { 'pages.create': 'fail', ...(isGone && { 'pages.edit': 'fail' }) };
        if (isGone) {
          await writeFile(path.join(library, ...FERRY.split('/')), note('Night Ferry', '<p>Dusk.</p>'));
          await open(FERRY);
          await expect(title(page)).toHaveText('Night Ferry');
          await page.locator(`${EDITOR} .cm-line`, { hasText: 'Dusk.' }).click();
          await page.keyboard.press('End');
        }
        await answers(fixture.app, refused);
        if (!isGone) {
          await WAYS['a click in the text'](page);
          await expect(line(page)).toHaveText(EMPTY);
        }
        await page.keyboard.type('Fog on the water.');
        await expect(button(page, 'Save again')).toBeVisible();
        await writeFile(path.join(library, 'inbox', 'Rope.html'), note('Rope', '<p>Rope remembers the last knot.</p>\n<p>See <a href="Night%20Ferry.html">the ferry</a> or the [[Night Ferry]].</p>'));
        await open('inbox/Rope.html');
        await expect(title(page)).toHaveText('Rope');
        await expect(offer(page)).toContainText('Night Ferry');
        await page.waitForTimeout(1500); // it reads the notes to link to once more
        if (isGone) await rm(path.join(library, ...FERRY.split('/')));
        await page.locator(`${EDITOR} .cm-line`, { hasText: 'last knot' }).click();
        await page.keyboard.press('End');
        await answers(fixture.app, { 'pages.create': 'fail', [channel]: 'hold' });
        await page.keyboard.type(' Twice.');
        await press(page);
        await expect.poll(() => holding(fixture.app)).toBeGreaterThan(0);
        const chapter = page.locator('#chapters p').first();
        const was = await chapter.innerText();
        if (goesOn) {
          await chapter.click();
          await page.keyboard.press('End');
          await page.keyboard.type(' The rope went slack,');
        } else if (writer !== 'waits') {
          await page.locator(`${EDITOR} .cm-line`, { hasText: 'last knot' }).click();
          await page.keyboard.press('End');
          await page.keyboard.type(' Thrice.');
        }
        await expect(title(page)).toHaveText('Rope');
        await answers(fixture.app, { 'pages.create': 'fail' });
        await release(fixture.app);
        if (goesOn && isNotShown) await page.waitForTimeout(500);
        else await expect(title(page)).toHaveText('Night Ferry');
        await page.waitForTimeout(300);
        await page.keyboard.type(' and Ness let it go.');
        await expect(chapter).toHaveText(goesOn ? `${was} The rope went slack, and Ness let it go.` : was);
        if (goesOn) await expect(page.locator(EDITOR)).not.toContainText('Ness');
        else await expect(page.locator(EDITOR)).toContainText('Ness');
        await expect.poll(() => pageFile(library, 'inbox/Rope.html')).toContain('last knot. Twice.');
      });
    });
  }
}

// Kept-Words-Are-Offered-In-Sight: whichever side of the Notes screen's bar is chosen.
for (const side of ['Notes', 'Search', 'Ripple']) {
  test(`a new note whose file could not be made is offered on the Notes screen with ${side} showing, and opened from there`, async () => {
    await IN_BOTH['on the Notes screen'](async ({ page, fixture }) => {
      await answers(fixture.app, { 'pages.create': 'fail' });
      await page.locator('#notes-tabs').getByRole('button', { name: side, exact: true }).click();
      await expect(page.locator(side === 'Notes' ? '#notes-list' : '#notes-section')).toBeVisible();
      await expect(offer(page)).toHaveCount(0);
      await WAYS['a click in the text'](page);
      await expect(line(page)).toHaveText(EMPTY);
      await page.keyboard.type('Fog on the water.');
      await page.evaluate(() => { window.hoard.wiki.pane.open('inbox/Rope.html'); });
      await expect(title(page)).toHaveText('Rope');
      await expect(offer(page)).toHaveText(/Night Ferry.*Open it/);
      await expect(offer(page)).toBeInViewport({ ratio: 1 });
      await button(page, 'Open it').click();
      await expect(title(page)).toHaveText('Night Ferry');
      await expect(page.locator(EDITOR)).toContainText('Fog on the water.');
      await expect(offer(page)).toHaveCount(0);
    });
  });
}

test('an offer leaves the bar at the foot of the Notes screen in reach at twice the size', async () => {
  await IN_BOTH['on the Notes screen'](async ({ page, fixture }) => {
    await fixture.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1000, 800); });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1000);
    await answers(fixture.app, { 'pages.create': 'fail' });
    await WAYS['a click in the text'](page);
    await expect(line(page)).toHaveText(EMPTY);
    await page.keyboard.type('Fog on the water.');
    await page.evaluate(() => { window.hoard.wiki.pane.open('inbox/Rope.html'); });
    await expect(offer(page)).toHaveCount(1);
    await page.evaluate(() => { document.documentElement.style.setProperty('--ui-zoom', 2); });
    const covered = await page.locator('#notes-tabs button').evaluateAll((all) => all.filter((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2) !== el;
    }).map((el) => el.textContent));
    expect(covered).toEqual([]);
  });
});

/** Whether the card lies over any words of the line that the caret is in. */
const coversCaret = () => {
  const [card, spot] = [document.querySelector('.hoard-note-card'), getSelection().focusNode];
  const line = (spot instanceof Element ? spot : spot?.parentElement)?.closest('.hoard-note-editor .cm-line');
  if (!line || !card.checkVisibility()) return false;
  const words = document.createRange();
  words.selectNodeContents(line);
  const [over, under] = [card.getBoundingClientRect(), words.getBoundingClientRect()];
  return over.top < under.bottom - 1 && under.top < over.bottom - 1;
};
for (const [name, ready] of Object.entries({
  dark: () => {},
  light: () => { document.body.classList.replace('night', 'light'); },
  'white paper in the dark': () => { document.body.classList.remove('night'); },
  'twice the size': () => { document.documentElement.style.setProperty('--ui-zoom', 2); },
  'right to left': () => { document.documentElement.dir = 'rtl'; },
})) {
  test(`what each state says can be read and its buttons hit, beside a book and on the Notes screen: ${name}`, async () => {
    const shots = process.env.START_SHOTS;
    if (shots) mkdirSync(shots, { recursive: true });
    for (const [place, open] of Object.entries(IN_BOTH)) {
      await open(async ({ page, library, fixture }) => {
        await page.evaluate(ready);
        if (shots) {
          const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
          await (await page.context().newCDPSession(page)).send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
        }
        const look = async (state, buttons = []) => {
          const what = `${name}, ${place}, ${state}`;
          for (const root of ['.hoard-note-mode', '.hoard-note-card', '.hoard-unmade']) {
            expect((await contrast(page, root)).faint, what).toEqual([]);
            expect(await small(page, root), what).toEqual([]);
          }
          for (const words of buttons) await expect(button(page, words), what).toBeInViewport({ ratio: 1 });
          // where both texts and their buttons fill the window, there is no room beside the line typed in
          if (name !== 'twice the size' || state !== 'made elsewhere') expect(await page.evaluate(coversCaret), what).toBe(false);
          if (shots) await page.screenshot({ path: path.join(shots, `start-${state}-${place}-${name}.png`.replaceAll(' ', '-')) });
        };
        await WAYS['a click in the text'](page);
        await expect(line(page)).toHaveText(EMPTY);
        await look('not started');

        await answers(fixture.app, { 'pages.create': 'fail' });
        await page.keyboard.type('Fog on the water. ');
        await expect(alert(page)).toBeVisible();
        await look('not made', ['Save again']);
        // it stays in sight however far down the note the writer is
        for (let i = 0; i < 30; i++) await page.keyboard.press('Enter');
        await expect(button(page, 'Save again')).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(coversCaret), `${name}, ${place}, far down`).toBe(false);
        for (let i = 0; i < 30; i++) await page.keyboard.press('Backspace');
        await page.evaluate((id) => window.hoard.wiki.pane.open(id), 'inbox/Rope.html');
        await expect(title(page)).toHaveText('Rope');
        await expect(offer(page)).toBeVisible();
        await look('offered', ['Open it']);

        await answers(fixture.app, { 'pages.create': 'hold' });
        await button(page, 'Open it').click();
        await expect(title(page)).toHaveText('Night Ferry');
        await expect.poll(() => holding(fixture.app)).toBe(1);
        const theirs = note('Night Ferry', '<p>The ferry sails at dusk.</p>');
        await writeFile(path.join(library, FERRY), theirs);
        await release(fixture.app);
        await expect(button(page, 'Keep what I typed')).toBeVisible();
        await look('made elsewhere', ['Keep what I typed', 'Use the file\'s text']);
        expect(pageFile(library, FERRY)).toBe(theirs);
        await pressOnCard(button(page, 'Keep what I typed'));
        await expect(line(page)).toHaveText('In inbox, only started: 4 of 40 words.');
        await answers(fixture.app, {});
        await expect.poll(() => pageFile(library, FERRY)).toContain('Fog on the water.');
        await look('only started');

        await rm(path.join(library, FERRY));
        await page.locator(EDITOR).click();
        await page.keyboard.type('More fog.');
        await expect(button(page, 'Save as a new note')).toBeVisible();
        await look('gone', ['Save as a new note']);
        expect(existsSync(path.join(library, FERRY))).toBe(false);
        await pressOnCard(button(page, 'Save as a new note'));
        await expect.poll(() => existsSync(path.join(library, FERRY))).toBe(true);
        expect(pageFile(library, FERRY)).toContain('More fog.');
      });
    }
  });
}

import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LINES, PAGE, TIDES, EDITOR, answers, editAt, launchVault, note, onDisk, openNote, placeButton, showing } from '../support/notes-vault.mjs';

// Rule: NEO closed, or its window loaded again, with a save on its way or failed and more typed since:
// each line as the writer left it is in the file, or is offered until it is there or the writer closes
// that. None is let go for another of its save that is there, and none is offered that the file has.

const ADA = 'wiki/Ada Vell.html';
const TEXT = '<p data-block="b1">The harbour.</p><p data-block="b2">Its keeper rows.</p><p data-block="b3">Night falls.</p>';
const NOTES = { [ADA]: TEXT, [TIDES]: note('Tide tables', '<p>The harbour.</p>\n<p>Its keeper rows.</p>\n<p>Night falls.</p>') };
const BESIDE = `${PAGE} .hoard-note-beside-words`;

/**
 * Where a save is slow: the drive takes its time to give the file, the answer to a save that is made
 * comes late, or the save has not been begun. `made`: the first save is in the file in the end.
 */
const SLOW = {
  'its file slow to read': { made: true, on: (app) => app.evaluate(() => {
    const files = process.mainModule.require('node:fs/promises');
    const { readFile } = files;
    files.readFile = async (...args) => {
      if (/(?:Vell|tables)\.html$/.test(String(args[0]))) await new Promise((resolve) => { setTimeout(resolve, 2500); });
      return readFile(...args);
    };
  }) },
  'written, its answer slow': { made: true, on: (app) => app.evaluate(({ ipcMain }) => {
    const real = ipcMain._invokeHandlers.get('plugin:invoke');
    ipcMain._invokeHandlers.set('plugin:invoke', async (e, id, channel, payload) => {
      const answer = await real(e, id, channel, payload);
      if (/^(?:pages\.edit|marks\.(?:add|reply))$/.test(channel)) await new Promise((resolve) => { setTimeout(resolve, 6000); });
      return answer;
    });
  }) },
  'not begun': { made: false, on: (app) => answers(app, { 'pages.edit': 'hold', 'marks.add': 'hold', 'marks.reply': 'hold' }) },
};

/** The window gone as `end` says, and NEO's Notes screen on the same library after. */
const ENDS = {
  'NEO quits': async (vault) => {
    const gone = vault.app.waitForEvent('close');
    await vault.app.evaluate(({ app }) => { setImmediate(() => app.quit()); });
    await gone;
    return launchVault({ profile: vault.profile });
  },
  'the window loads again': async (vault, there) => {
    await vault.page.reload();
    await expect.poll(there, { timeout: 8000 }).toBe(true);
    await vault.page.reload();
    await vault.page.waitForFunction(() => !!window.hoard && !!library);
    return vault;
  },
};

/** `first` with a save on its way, then what NEO shows of the page after `end`. */
async function across({ slow, end, id = ADA, notes = NOTES, begin, first, second, then }) {
  let vault = await launchVault({ notes });
  try {
    await begin(vault);
    await SLOW[slow].on(vault.app);
    await first(vault);
    await second(vault);
    const before = NOTES[id];
    vault = await ENDS[end](vault, () => !SLOW[slow].made || onDisk(vault.library, id) !== before);
    if (await showing(vault.page) !== 'notes') await placeButton(vault.page, 'notes').click();
    await then(vault);
  } finally {
    await vault.fixture.close().catch(() => {});
    await rm(vault.profile, { recursive: true, force: true });
  }
}

const saveStarts = (page) => page.waitForTimeout(1100);
const keys = async (page, ...pressed) => { for (const key of pressed) await page.keyboard.press(key); };
const countOf = (all, line) => all.filter((one) => one === line).length;

const lineEnd = async (page, n) => {
  await page.locator(LINES).nth(n).click();
  await page.keyboard.press('End');
};
/**
 * What was typed while the first save was on its way. `words`: each line the writer is to have
 * somewhere, and how often.
 */
const SINCE = {
  'a new paragraph': {
    second: async (page) => { await page.keyboard.press('Enter'); await page.keyboard.type('Nobody comes.'); },
    words: { 'The harbour. She waits.': 1, 'Nobody comes.': 1 },
  },
  'a new paragraph that reads like another': {
    second: async (page) => { await page.keyboard.press('Enter'); await page.keyboard.type('Night falls.'); },
    words: { 'The harbour. She waits.': 1, 'Night falls.': 2 },
  },
  'more in the same paragraph': {
    second: (page) => page.keyboard.type(' Alone.'),
    words: { 'The harbour. She waits. Alone.': 1 },
  },
  'another paragraph, and its own save asked for': {
    second: async (page) => { await lineEnd(page, 2); await page.keyboard.type(' Late.'); await saveStarts(page); },
    words: { 'The harbour. She waits.': 1, 'Night falls. Late.': 1 },
  },
  'the first words taken out again': {
    second: async (page) => { for (let i = 0; i < ' She waits.'.length; i++) await page.keyboard.press('Backspace'); },
    words: { 'The harbour.': 1 },
  },
};

const TIMES = Object.keys(SLOW).flatMap((slow) => Object.keys(ENDS).map((end) => [slow, end]));
for (const [slow, end] of TIMES) {
  // the window loading again keeps words the same way, so two of these are enough there
  for (const [what, { second, words }] of Object.entries(SINCE).filter(([what]) => end === 'NEO quits' || /^(?:a new paragraph|the first words taken out again)$/.test(what))) {
    test(`${end} with a save of a page of NEO's own ${slow}, and since then ${what}`, async () => {
      await across({
        slow,
        end,
        begin: async ({ page }) => { await openNote(page, 'Ada Vell', 'Wiki'); await lineEnd(page, 0); },
        first: async ({ page, library }) => {
          await page.keyboard.type(' She waits.');
          await saveStarts(page);
          expect(await page.evaluate(() => window.hoard.paneMarks.state().editing.pending)).toBe(false);
          if (slow !== 'written, its answer slow') expect(onDisk(library, ADA)).toBe(TEXT);
        },
        second: ({ page }) => second(page),
        then: async ({ page, library }) => {
          await openNote(page, 'Ada Vell', 'Wiki');
          await expect(page.locator(LINES).first()).toBeVisible();
          const file = [...onDisk(library, ADA).matchAll(/<p[^>]*>(.*?)<\/p>/g)].map((m) => m[1]);
          expect(file.includes('The harbour.')).toBe(!SLOW[slow].made || what === 'the first words taken out again' && file[0] === 'The harbour.');
          const kept = await page.locator(BESIDE).isVisible() ? (await page.locator(BESIDE).textContent()).split('\n') : [];
          for (const [line, times] of Object.entries(words)) {
            expect([line, countOf([...file, ...kept], line)], JSON.stringify({ file, kept })).toEqual([line, times]);
          }
          // and nothing else: no line of the first save's is offered that has been typed on
          expect(kept.filter((line) => !(line in words))).toEqual([]);
        },
      });
    });
  }

  for (const what of ['typed on', 'the first words taken out again']) {
    test(`${end} with a save of a note ${slow}, and since then ${what}`, async () => {
      const TIDE = NOTES[TIDES];
      const wanted = what === 'typed on' ? TIDE.replace('harbour.', 'harbour. She waits. Alone.').replace('falls.', 'falls. Late.') : TIDE;
      await across({
        slow,
        end,
        id: TIDES,
        begin: async ({ page }) => { await openNote(page, 'Tide tables', 'Lore', 'Coast'); await editAt(page, 'The harbour.'); },
        first: async ({ page }) => { await page.keyboard.type(' She waits.'); await saveStarts(page); },
        second: async ({ page }) => {
          if (what !== 'typed on') { await keys(page, ...Array(' She waits.'.length).fill('Backspace')); return; }
          await page.keyboard.type(' Alone.');
          await editAt(page, 'Night falls.');
          await page.keyboard.type(' Late.');
        },
        then: async ({ page, library }) => {
          await openNote(page, 'Tide tables', 'Lore', 'Coast');
          // held out where a save cannot be made: what the editor has is what counts
          const has = async () => (await page.locator(EDITOR).isVisible() ? page.evaluate(() => window.hoard.paneMarks.state().note.text) : onDisk(library, TIDES));
          await expect.poll(has).toBe(wanted);
          await expect(page.locator(BESIDE)).toBeHidden();
        },
      });
    });
  }
}

// A first save that ended badly before NEO closed, and a second one on its way: `kept` is what is
// offered after, `file` the page's lines on the disk.
const ENDED = {
  'was made, though NEO was told that it was not': {
    fails: (app) => app.evaluate(({ ipcMain }) => {
      const real = ipcMain._invokeHandlers.get('plugin:invoke');
      let first = true;
      ipcMain._invokeHandlers.set('plugin:invoke', async (e, id, channel, payload) => {
        if (channel !== 'pages.edit') return real(e, id, channel, payload);
        if (!first) return new Promise((resolve) => { (globalThis.__hanging ??= []).push(resolve); });
        first = false;
        await real(e, id, channel, payload);
        throw new Error('the connection was lost');
      });
    }),
    file: ['The harbour. She waits.', 'Its keeper rows.', 'Night falls.'],
    kept: ['Night falls. Late.'],
  },
  'was refused, for its paragraph was changed elsewhere, just as NEO closed': {
    fails: async (app, library) => {
      await SLOW['its file slow to read'].on(app);
      await writeFile(path.join(library, ...ADA.split('/')), TEXT.replace('harbour.', 'quay.'));
    },
    file: ['The quay.', 'Its keeper rows.', 'Night falls.'],
    kept: ['Night falls. Late.', 'The harbour. She waits.'],
  },
};
for (const [how, { fails, file, kept }] of Object.entries(ENDED)) {
  test(`NEO quits after more was typed since a save that ${how}`, async () => {
    let vault = await launchVault({ notes: NOTES });
    try {
      const { app, page, library } = vault;
      await openNote(page, 'Ada Vell', 'Wiki');
      await lineEnd(page, 0);
      await fails(app, library);
      await page.keyboard.type(' She waits.');
      await saveStarts(page);
      await lineEnd(page, 2);
      await page.keyboard.type(' Late.');
      vault = await ENDS['NEO quits'](vault);
      expect([...onDisk(library, ADA).matchAll(/<p[^>]*>(.*?)<\/p>/g)].map((m) => m[1])).toEqual(file);
      await placeButton(vault.page, 'notes').click();
      await openNote(vault.page, 'Ada Vell', 'Wiki');
      await expect(vault.page.locator(BESIDE)).toBeVisible();
      expect((await vault.page.locator(BESIDE).textContent()).split('\n').sort()).toEqual(kept);
    } finally {
      await vault.fixture.close().catch(() => {});
      await rm(vault.profile, { recursive: true, force: true });
    }
  });
}

// A save that did not go through, its words then taken out again, and others typed: these are what the
// writer is to have. `hang`: NEO never hears of the save.
const LEAVES = {
  ...ENDS,
  'the writer goes to another page': async (vault) => { await openNote(vault.page, 'The quay', 'Wiki'); return vault; },
};
const TAKEN = {
  'taken out letter by letter': (page) => keys(page, ...Array(' She waits.'.length).fill('Backspace')),
  'undone': async (page) => { await keys(page, 'Control+z'); await expect(page.locator(LINES).first()).toHaveText('The harbour.'); await keys(page, 'End'); },
};
const THEN = {
  'a new paragraph typed': { type: async (page) => { await page.keyboard.press('Enter'); await page.keyboard.type('Nobody comes.'); }, kept: ['Nobody comes.'] },
  'another paragraph typed in': { type: async (page) => { await lineEnd(page, 2); await page.keyboard.type(' Late.'); }, kept: ['Night falls. Late.'] },
  'the same words typed again, with a save between': { type: async (page) => { await saveStarts(page); await page.keyboard.type(' She waits.'); }, kept: ['The harbour. She waits.'] },
};
const FAILED = [
  ...Object.keys(LEAVES).flatMap((end) => Object.keys(THEN).map((then) => ['fail', end, 'taken out letter by letter', then])),
  ['fail', 'NEO quits', 'undone', 'a new paragraph typed'],
  // a page waits for a save that hangs, so there is only the quit
  ...Object.keys(THEN).map((then) => ['hang', 'NEO quits', 'taken out letter by letter', then]),
];
for (const [how, end, taken, then] of FAILED) {
  test(`${end} after a save that ${how}s, its words ${taken}, ${then}`, async () => {
    let vault = await launchVault({ notes: { ...NOTES, 'wiki/The quay.html': '<p>Another.</p>' } });
    try {
      await openNote(vault.page, 'Ada Vell', 'Wiki');
      await lineEnd(vault.page, 0);
      await answers(vault.app, { 'pages.edit': how });
      await vault.page.keyboard.type(' She waits.');
      await saveStarts(vault.page);
      await TAKEN[taken](vault.page);
      await THEN[then].type(vault.page);
      vault = await LEAVES[end](vault, () => true);
      expect(onDisk(vault.library, ADA)).toBe(TEXT);
      if (await showing(vault.page) !== 'notes') await placeButton(vault.page, 'notes').click();
      await openNote(vault.page, 'Ada Vell', 'Wiki');
      await expect(vault.page.locator(BESIDE)).toBeVisible();
      expect((await vault.page.locator(BESIDE).textContent()).split('\n')).toEqual(THEN[then].kept);
    } finally {
      await vault.fixture.close().catch(() => {});
      await rm(vault.profile, { recursive: true, force: true });
    }
  });
}

for (const [when, { pause, end }] of Object.entries({
  'NEO opens again': { end: 'NEO quits' },
  'NEO opens again, a while after': { pause: true, end: 'NEO quits' },
  'the writer comes back to it': { end: 'the writer goes to another page' },
})) {
  test(`words taken out of a note again after their save failed are not in it when ${when}`, async () => {
    let vault = await launchVault({ notes: { ...NOTES, 'wiki/The quay.html': '<p>Another.</p>' } });
    try {
      await openNote(vault.page, 'Tide tables', 'Lore', 'Coast');
      await editAt(vault.page, 'The harbour.');
      await answers(vault.app, { 'pages.edit': 'fail' });
      await vault.page.keyboard.type(' She waits.');
      await expect(vault.page.locator(`${PAGE} .hoard-note-card`).getByRole('alert')).toContainText('was not saved');
      await keys(vault.page, ...Array(' She waits.'.length).fill('Backspace'));
      if (pause) await saveStarts(vault.page);
      vault = await LEAVES[end](vault);
      await answers(vault.app, {});
      if (await showing(vault.page) !== 'notes') await placeButton(vault.page, 'notes').click();
      await openNote(vault.page, 'Tide tables', 'Lore', 'Coast');
      await saveStarts(vault.page);
      expect(onDisk(vault.library, TIDES)).toBe(NOTES[TIDES]);
      await expect(vault.page.locator(EDITOR)).toContainText('The harbour.');
      await expect(vault.page.locator(EDITOR)).not.toContainText('She waits.');
      expect(await vault.page.evaluate(() => window.hoard.paneMarks.state().note)).toMatchObject({ pending: false, conflict: false, beside: null, kept: [] });
    } finally {
      await vault.fixture.close().catch(() => {});
      await rm(vault.profile, { recursive: true, force: true });
    }
  });
}

// ---- comments, suggestions and answers ----------------------------------------------------
const CARDS = `${PAGE} .hoard-pane-marks .hoard-mark`;
const COMPOSER = `${PAGE} .hoard-pane-composer:not([hidden]) textarea`;
const LIBRARIANS = '.neo/pages/wiki/Ada Vell.html.json';
const OWNED = JSON.stringify({ version: 1, source: { path: '/synthetic/ada.md', name: 'Ada Vell', sha256: 'a'.repeat(64) }, frontmatter: { type: 'lore' }, imported: '2026-10-16T09:00:00.000Z' });
const marksOf = (library) => {
  const file = path.join(library, '.neo', 'marks', 'wiki', 'Ada Vell.html.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).marks : [];
};
const pickWord = (page) => page.locator(LINES).first().dblclick({ position: { x: 45, y: 10 } });
const openComment = async (page) => {
  await pickWord(page);
  await page.locator(`${PAGE} .hoard-pane-add`).click();
};
const SENDS = {
  'a comment': {
    write: async (page) => { await openComment(page); await page.keyboard.type('Check the hours.'); },
    key: 'Control+Enter',
    box: COMPOSER,
    stored: (library) => marksOf(library).filter((m) => m.thread[0]?.body === 'Check the hours.').length,
    words: 'Check the hours.',
    left: ' Soon.',
  },
  'an answer': {
    before: async (page) => {
      await openComment(page);
      await page.keyboard.type('First.');
      await page.keyboard.press('Control+Enter');
      await expect(page.locator(CARDS)).toHaveCount(1);
    },
    write: async (page) => { await page.locator(`${CARDS} textarea.hoard-reply`).click(); await page.keyboard.type('Check the hours.'); },
    key: 'Control+Enter',
    box: `${CARDS} textarea.hoard-reply`,
    stored: (library) => marksOf(library)[0].thread.filter((e) => e.body === 'Check the hours.').length,
    words: 'Check the hours.',
    left: ' Soon.',
  },
  'a suggestion': {
    write: async (page) => {
      await expect(page.locator(`${PAGE} .hoard-pane-suggest`)).toBeVisible();
      await pickWord(page);
      await page.locator(`${PAGE} .hoard-pane-suggest`).click();
      await page.keyboard.press('Control+a');
      await page.keyboard.type('[[Harbourmaster]]');
    },
    key: 'Enter',
    box: `${PAGE} #hoard-pane-suggest-text`,
    stored: (library) => marksOf(library).filter((m) => m.proposed === '[[Harbourmaster]]').length,
    words: '[[Harbourmaster]]',
    // a suggestion changed since is another whole one
    left: '[[Harbourmaster]] Soon.',
  },
};
const SENT = ['written, its answer slow', 'not begun'].flatMap((slow) => ['', ' Soon.'].flatMap((more) => [false, true].map((twin) => [slow, more, twin])));
for (const [kind, { before, write, key, box, stored, words, left }] of Object.entries(SENDS)) {
  for (const [slow, more, twin] of SENT) {
    test(`NEO quits with ${kind}${twin ? ' like one already there' : ''} ${slow}${more && ', and more in its box since'}`, async () => {
      await across({
        slow,
        end: 'NEO quits',
        notes: { ...NOTES, ...(kind === 'a suggestion' ? { [LIBRARIANS]: OWNED } : {}) },
        begin: async ({ page, library }) => {
          await openNote(page, 'Ada Vell', 'Wiki');
          await before?.(page);
          if (!twin) return;
          // one that reads the same was saved before
          await write(page);
          await page.keyboard.press(key);
          await expect.poll(() => stored(library)).toBe(1);
          await expect(page.getByRole('button', { name: 'Sending…' })).toHaveCount(0);
        },
        first: async ({ page }) => {
          await write(page);
          await page.keyboard.press(key);
          await expect(page.locator(PAGE).getByRole('button', { name: 'Sending…' })).toHaveCount(1);
        },
        second: async ({ page, library }) => {
          if (more) await page.keyboard.type(more);
          await expect.poll(() => stored(library)).toBe(Number(SLOW[slow].made) + Number(twin));
        },
        then: async ({ page, library }) => {
          expect(stored(library)).toBe(Number(SLOW[slow].made) + Number(twin));
          await openNote(page, 'Ada Vell', 'Wiki');
          const cards = marksOf(library).length;
          await expect(page.locator(CARDS)).toHaveCount(cards);
          const waits = SLOW[slow].made ? more && left : words + more;
          if (waits) await expect(page.locator(box).first()).toHaveValue(waits);
          else if (kind === 'an answer') await expect(page.locator(box)).toHaveValue('');
          else await expect(page.locator(COMPOSER)).toHaveCount(0);
        },
      });
    });
  }
}

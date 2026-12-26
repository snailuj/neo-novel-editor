import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { LINES, PAGE, TIDES, EDITOR, answers, editAt, launchVault, note, onDisk, openNote, placeButton, showing } from '../support/notes-vault.mjs';

// Rule: NEO closed, or its window loaded again, with a save on its way and more typed since keeps
// the two apart. The words of that save are let go once they are seen in the file, and what no save
// had yet stays until it is there itself or has been shown to the writer. None is offered that the
// file has.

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
async function across({ slow, end, id = ADA, begin, first, second, then }) {
  let vault = await launchVault({ notes: NOTES });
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
 * somewhere, and how often; `gone`: a line replaced by one of those. `unmade`: the same where the first save is not made.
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
    // nothing was changed in the end
    unmade: { 'The harbour.': 1 },
  },
};

for (const slow of Object.keys(SLOW)) for (const end of Object.keys(ENDS)) {
  for (const [what, { second, words, unmade = words }] of Object.entries(SINCE)) {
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
          for (const [line, times] of Object.entries(SLOW[slow].made ? words : unmade)) {
            expect([line, countOf([...file, ...kept], line)], JSON.stringify({ file, kept })).toEqual([line, times]);
          }
          // and nothing else: no line of the first save's is offered that has been typed on
          expect(kept.filter((line) => !(line in words))).toEqual([]);
        },
      });
    });
  }

  for (const what of ['typed on']) {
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

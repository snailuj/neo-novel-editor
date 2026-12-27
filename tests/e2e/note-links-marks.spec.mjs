import { test, expect } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProfile } from '../support/electron-profile.mjs';
import { note } from '../support/notes-vault.mjs';
import { clickOn, dragOver, marked, pageBeside, pageFile, readMarks } from '../support/pane-page.mjs';

// A link half typed (note-editor/draft.ts) where a note has a suggestion, a comment, a table or
// a heading that is not shown. Rule: whatever comes next, the file gets the finished link or the
// words as they were, never a sign of a link half typed, and no word is lost. With real keys.

const BY = 'author="Quill" date="2026-11-02T08:15:00Z"';
const LAST = `<p>The last {${BY}--old --}line.</p>`;
/** Each place a link is typed at, marked ^, and the words the caret is put before by a click and arrows. */
const PLACES = {
  'beside a suggestion': { body: `<p>The pier is {${BY}~~oak~>ash~~}^ now here.</p>`, before: ' now here.' },
  'inside a comment\'s words': { body: '<p>The long^ pier stands.</p>', before: ' pier stands.', comment: 'long pier' },
  'in a table\'s cell': { body: '<table>\n<tr><th>Pier</th><th>Built</th></tr>\n<tr><td>long^ stone</td><td>soon</td></tr>\n</table>', before: ' stone' },
  'on the first line under a heading not shown': { body: '<p>^Here it stands.</p>', before: 'Here it stands.' },
};
const LINK = '<a href="Granite.html">blocks</a>';
const EVENTS = ['a suggestion accepted', 'a save', 'a change on the disk', 'another note', 'undo', 'its HTML and back'];
const idOf = (event) => `lore/Pier ${EVENTS.indexOf(event)}.html`;
const noteOf = (event, body) => note(path.basename(idOf(event), '.html'), `${body}\n${LAST}`);
const words = (page) => page.locator('.hne-words-strip');
const openNote = (page, id) => page.evaluate((id) => window.hoard.wiki.pane.open(id), id);

/** The caret at the place, and a link typed there as far as the words it is to show. */
async function halfTyped(page, { before }) {
  await clickOn(page, before);
  await page.keyboard.press('End');
  for (let i = 0; i < before.length; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('[gran|blocks');
  await expect(words(page)).toContainText('Leads to Granite');
}

for (const [where, place] of Object.entries(PLACES)) {
  test(`a link half typed ${where} reaches the file whole, whatever comes next`, async () => {
    const extra = { 'lore/Granite.html': note('Granite', '<p>Grey stone.</p>'), ...Object.fromEntries(EVENTS.map((e) => [idOf(e), noteOf(e, place.body.replace('^', ''))])) };
    const { fixture, page, library } = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra, tracked: false });
    const next = {
      'a suggestion accepted': async (id, linked) => {
        await page.locator('.hoard-typed-card').last().getByRole('button', { name: /^Accept/ }).click();
        await expect.poll(() => pageFile(library, id)).toBe(linked.replace(`{${BY}--old --}`, ''));
      },
      'a save': async (id, linked) => {
        // while it is typed on
        await expect.poll(() => pageFile(library, id)).toBe(linked);
        await expect(words(page)).toBeVisible();
        await page.keyboard.type('!');
        await page.keyboard.press('Enter');
        await expect.poll(() => pageFile(library, id)).toBe(linked.replace('blocks', 'blocks!'));
      },
      'a change on the disk': async (id, linked) => {
        await expect.poll(() => pageFile(library, id)).toBe(linked);
        await writeFile(path.join(library, ...id.split('/')), linked.replace('line.', 'line, he said.'));
        await page.evaluate(() => window.hoard.wiki.pane.reload());
        await expect(page.locator('.hoard-note-editor')).toContainText('line, he said.');
        await expect(words(page)).toBeVisible();
        await page.keyboard.type('!');
        await page.keyboard.press('Enter');
        await expect.poll(() => pageFile(library, id)).toBe(linked.replace('blocks', 'blocks!').replace('line.', 'line, he said.'));
      },
      'another note': async (id, linked) => {
        await openNote(page, 'lore/Granite.html');
        await expect.poll(() => pageFile(library, id)).toBe(linked);
      },
      'its HTML and back': async (id, linked) => {
        const raw = page.locator('.hoard-note-editor .hne-source');
        await page.keyboard.press('Control+Shift+H');
        await expect(raw).toContainText('<a href="Granite.html">blocks</a>');
        await page.keyboard.press('Control+Shift+H');
        await expect(raw).toHaveCount(0);
        await page.keyboard.type('!');
        await expect.poll(() => pageFile(library, id)).toBe(linked.replace(LINK, `${LINK}!`));
      },
      undo: async (id, linked) => {
        await page.keyboard.press('Enter');
        await expect.poll(() => pageFile(library, id)).toBe(linked);
        for (let i = 0; i < 8; i++) await page.keyboard.press('Control+z');
        await expect.poll(() => pageFile(library, id)).toBe(linked.replace(LINK, ''));
      },
    };
    try {
      for (const event of EVENTS) {
        await test.step(event, async () => {
          const id = idOf(event);
          await openNote(page, id);
          await expect(page.locator('.hoard-wiki-title')).toHaveText(path.basename(id, '.html'));
          await expect(page.locator('.hoard-typed-card').last()).toBeVisible();
          if (place.comment) {
            await dragOver(page, place.comment);
            await page.getByRole('button', { name: 'Comment on selection' }).click();
            await page.keyboard.type('Which?');
            await page.keyboard.press('Control+Enter');
            await expect.poll(() => marked(page, 'hoard-pane-comment')).toEqual([place.comment]);
          }
          await halfTyped(page, place);
          await next[event](id, noteOf(event, place.body.replace('^', LINK)));
          expect(pageFile(library, id)).not.toMatch(/\[|gran\|/);
          if (place.comment) expect(readMarks(library, id).map((m) => m.anchor.exact)).toEqual([place.comment]);
        });
      }
    } finally {
      await fixture.close();
    }
  });
}

test('a comment on the words of a link half typed is kept with the words beside them and none of its signs', async () => {
  const id = 'lore/Pier.html';
  const { fixture, page, library } = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra: { 'lore/Granite.html': note('Granite', '<p>Grey stone.</p>'), [id]: note('Pier', '<p>The pier is long.</p>\n<p>It stands.</p>') }, tracked: false });
  try {
    await openNote(page, id);
    await expect(page.locator('.hoard-pane-marks .stickies-empty')).toBeVisible();
    await halfTyped(page, { before: ' long.' });
    // some of its words selected, and asked for with the keyboard still in the text
    await page.keyboard.press('Shift+ArrowLeft');
    await page.evaluate(() => window.hoard.paneMarks.commentOnSelection());
    await expect(words(page)).toHaveCount(0);
    await expect(page.locator('.hoard-pane-marks .hoard-alert')).toHaveText(/^Select some words/);
    await dragOver(page, 'blocks');
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await page.keyboard.type('Which?');
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => readMarks(library, id).length).toBe(1);
    const [{ anchor }] = readMarks(library, id);
    expect([anchor.exact, JSON.stringify(anchor)]).toEqual(['blocks', expect.not.stringMatching(/gran|\[|\|/)]);
    await expect.poll(() => pageFile(library, id)).toContain(`<p>The pier is${LINK} long.</p>`);
  } finally {
    await fixture.close();
  }
});

for (const place of ['beside a suggestion', 'in a table\'s cell']) {
  test(`a link half typed ${place} as NEO quits is whole in the file, and nothing is left waiting`, async () => {
    const id = idOf('a save');
    const beside = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra: { 'lore/Granite.html': note('Granite', '<p>Grey stone.</p>'), [id]: noteOf('a save', PLACES[place].body.replace('^', '')) }, tracked: false });
    let { fixture } = beside;
    try {
      await openNote(beside.page, id);
      await expect(beside.page.locator('.hoard-typed-card').last()).toBeVisible();
      await halfTyped(beside.page, PLACES[place]);
      const gone = fixture.app.waitForEvent('close');
      await fixture.app.evaluate(({ app }) => { setImmediate(() => app.quit()); });
      await gone;
      const linked = noteOf('a save', PLACES[place].body.replace('^', LINK));
      expect(pageFile(beside.library, id)).toBe(linked);
      await fixture.close({ remove: false }).catch(() => {});
      fixture = await launchProfile(beside.profile);
      await fixture.page.waitForFunction(() => !!window.hoard);
      await expect.poll(() => fixture.page.evaluate(() => window.hoard.paneMarks.state().note.kept)).toEqual([]);
      expect(pageFile(beside.library, id)).toBe(linked);
    } finally {
      await fixture.close().catch(() => {});
      await rm(beside.profile, { recursive: true, force: true });
    }
  });
}

// Rule: `[` pressed over chosen words does with them what Ctrl+K does, and no word is dropped.
// Over two paragraphs, which no link can hold, it goes in their place as any letter does.
const SIGNED = `{${BY}++new dock++}`;
const STRUCK = `{${BY}--old bit--}`;
const CHOSEN = {
  'a suggestion with words round it': [`<p>Alpha ${SIGNED} omega tail.</p>`, 0, 20],
  'a suggestion by itself': [`<p>Alpha ${SIGNED} omega tail.</p>`, 6, 8],
  'a suggestion to take words out': [`<p>Alpha ${STRUCK} omega tail.</p>`, 0, 19],
  'part of a suggestion': [`<p>Alpha ${SIGNED} omega tail.</p>`, 0, 9],
  'a suggestion in a cell': [`<table>\n<tr><td>Alpha ${SIGNED} omega tail.</td><td>soon</td></tr>\n</table>`, 0, 20],
};
const ACROSS = {
  'two paragraphs, a whole suggestion in one': [`<p>Alpha ${SIGNED}.</p>\n<p>Omega tail.</p>`, 0, 20],
  'two paragraphs, as far as the middle of a suggestion': [`<p>Alpha tail.</p>\n<p>Omega ${SIGNED}.</p>`, 0, 22],
};
test('a link begun with [ over chosen words that hold a suggestion keeps them all, as one begun with Ctrl+K does', async () => {
  const cases = Object.entries({ ...CHOSEN, ...ACROSS }).flatMap(([what, how], i) => ['[', what in CHOSEN ? 'Control+k' : null].map((key, k) => ({ what, how, key, name: `Dock ${i}${k}` })));
  const extra = { 'lore/Granite.html': note('Granite', '<p>Grey stone.</p>'), ...Object.fromEntries(cases.map(({ how, name }) => [`lore/${name}.html`, note(name, how[0])])) };
  const { fixture, page, library } = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra, tracked: false });
  const made = {};
  try {
    for (const { what, how: [body, from, length], key, name } of cases) {
      await test.step(`${key} over ${what}`, async () => {
        const id = `lore/${name}.html`;
        await openNote(page, id);
        await expect(page.locator('.hoard-wiki-title')).toHaveText(name);
        await expect(page.locator('.hoard-typed-card').last()).toBeVisible();
        await clickOn(page, 'Alpha');
        await page.keyboard.press('Home');
        for (let i = 0; i < from; i++) await page.keyboard.press('ArrowRight');
        for (let i = 0; i < length; i++) await page.keyboard.press('Shift+ArrowRight');
        if (key) await page.keyboard.press(key);
        // before the next letter, which would replace words that [ had left
        if (key && what in ACROSS) await expect(page.locator('.hoard-note-editor .cm-content')).not.toContainText('lpha');
        await page.keyboard.type('gran');
        await page.keyboard.press(what in CHOSEN ? 'Enter' : 'Escape');
        await expect.poll(() => pageFile(library, id)).not.toBe(note(name, body));
        const saved = pageFile(library, id).replaceAll(name, 'Dock');
        // what is typed after a refusal goes into the suggestion, at the caret
        for (const word of what in CHOSEN ? ['Alpha', what.startsWith('part') ? '++new' : what.includes('take') ? STRUCK : SIGNED, 'omega', 'tail.'] : []) expect.soft(saved, `${key} over ${what}`).toContain(word);
        (made[what] ??= []).push(saved.replace('<p>[', '<p>'));
      });
    }
    for (const [what, [bracket, other]] of Object.entries(made)) expect.soft(bracket, what).toBe(other);
  } finally {
    await fixture.close();
  }
});

import { expect, test } from '@playwright/test';
import { COLUMN, HUB, columnTitle, meta, openHub } from '../support/hub-book.mjs';
import { GO, openGo } from '../support/go-to.mjs';
import { act, at, box, offer, onHub, pick, pressAfter, said, status, text } from '../support/hub-status.mjs';
import { RINGS, clean, statusIn } from '../support/hub-tables.mjs';
import { rowOf } from '../support/library-pages.mjs';
import { answers, holding, release } from '../support/notes-vault.mjs';

// The writer goes on while a status is saved from a hub's table (wiki/status-cells.ts), with a real
// pointer and real keys. Rules:
// - nothing that is done later, a status saved, refused, undone, redone or tried again, moves the
//   keyboard or the caret of a writer who has moved either, or typed, since they asked for it;
// - letters open no box of choices and go into no status: only a press, Enter and Space open one.

const RING = 'Twelve iron rings';
const LINE = 'The bells come later.';
const chapterWords = (page) => page.evaluate(() => document.getElementById('chapters').textContent);

const HARBOUR = 'lore/Harbour.html';
const EDITOR = `${COLUMN} .hoard-note-editor`;
const properties = (page) => page.getByRole('region', { name: 'Properties' });
/**
 * Where the writer goes on: the text they are in there, and the words they go to the end of. In a place that is not in
 * sight from the hub: `go`, to the end of all typed there; `done`, once the sentence is; `disk`, where the file has it.
 * A box with no line of its own is empty each time.
 */
const PLACES = {
  'a line of the hub': { root: EDITOR, read: text, line: LINE },
  'the chapter beside it': { root: '#chapters', read: chapterWords, line: 'Ness reached the harbour wall as the light went.' },
  'a property box of the hub': {
    line: '', disk: (typed) => [HUB, meta('setting', typed.trim())],
    go: (page) => properties(page).getByRole('button', { name: /^Change setting, now /i }).click(),
    read: (page) => properties(page).getByRole('combobox').inputValue(),
    async done(page) {
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
    },
  },
  'another note': {
    line: 'Two boats share one rope.', read: text, disk: (typed) => [HARBOUR, `<p>${typed}</p>`],
    async go(page, typed) {
      const row = rowOf(page.locator('#nav-pane .hoard-tree'));
      if (!await row('Harbour').isVisible()) await row('Lore').click();
      await row('Harbour').click();
      await expect(columnTitle(page)).toHaveText('Harbour');
      await pressAfter(page, EDITOR, typed.slice(-20));
    },
    done: (page) => openHub(page),
  },
};
/** The saves held are made, or fail, and all that comes of them is done. */
async function answered({ app, page }) {
  await answers(app, {});
  await release(app);
  await page.waitForTimeout(250);
}
/** A sentence typed as the save is answered, or once it has been: a writer who pauses first is seen to have moved by their press alone. */
async function sentence(vault, n, pauses) {
  const { keyboard } = vault.page;
  const [first, rest] = [` The rope went slack ${n} times,`, ' and Ness let it go.'];
  if (!pauses) await keyboard.type(first);
  await answered(vault);
  await keyboard.type(pauses ? first + rest : rest);
  return first + rest;
}

/** A row and its note brought to a status, whatever they had. */
async function reach(vault, word) {
  if (statusIn(vault.file(RINGS)) !== word) await pick(vault.page, RING, word);
  await at(vault, RING, RINGS, word);
}
const changed = async (vault) => { await reach(vault, 'updraft'); await reach(vault, 'revised'); };
const takenBack = async (vault) => { await changed(vault); await vault.page.keyboard.press('Control+z'); await at(vault, RING, RINGS, 'updraft'); };

/** What the writer asks for, with its save held: what is so before it, and the status the piece has after. */
const ASKS = {
  'a status picked': { ready: (vault) => reach(vault, 'updraft'), ask: (page) => pick(page, RING, 'revised'), to: 'revised' },
  'an Undo pressed': { ready: changed, ask: (page) => act(page, 'Undo').click(), to: 'updraft' },
  'an Undo by keys': {
    ready: changed, to: 'updraft',
    async ask(page) {
      await pressAfter(page, `${COLUMN} .hoard-note-editor`, 'when the tide goes out.');
      await page.keyboard.press('Tab');
      await expect(act(page, 'Undo')).toBeFocused();
      await page.keyboard.press('Enter');
    },
  },
  'Ctrl+Z': { ready: changed, ask: (page) => page.keyboard.press('Control+z'), to: 'updraft' },
  'Ctrl+Y': { ready: takenBack, ask: (page) => page.keyboard.press('Control+y'), to: 'revised' },
  'a status that is refused': { ready: (vault) => reach(vault, 'updraft'), how: 'fail late', ask: (page) => pick(page, RING, 'revised'), to: 'updraft' },
  'an undo that is refused': { ready: changed, how: 'fail late', ask: (page) => page.keyboard.press('Control+z'), to: 'revised' },
  'Try again': {
    async ready(vault) {
      await reach(vault, 'updraft');
      await answers(vault.app, { 'pages.edit': 'fail', only: 'writing/' });
      await pick(vault.page, RING, 'revised');
      await expect(act(vault.page, 'Try again')).toBeVisible();
    },
    ask: (page) => act(page, 'Try again').click(), to: 'revised',
  },
};

for (const [what, { ready, how = 'hold', ask, to }] of Object.entries(ASKS)) {
  test(`${what}, and the writer goes on elsewhere as it is saved: each sentence is whole there, and the piece has only the status chosen`, async () => {
    test.setTimeout(90_000);
    await onHub(async (vault) => {
      const { app, page, file, library, notes } = vault;
      const [typed, n] = [{}, { is: 0 }];
      for (const [where, { root, read, line, go, done, disk }] of Object.entries(PLACES)) {
        typed[where] = line;
        for (const pauses of [true, false]) {
          const told = `${where}, ${pauses ? 'after a pause' : 'at once'}`;
          await ready(vault);
          await answers(app, { 'pages.edit': how, only: 'writing/' });
          await ask(page);
          await expect.poll(() => holding(app)).toBe(1);
          if (!line) typed[where] = '';
          if (go) await go(page, typed[where]);
          else await pressAfter(page, root, typed[where].slice(-20));
          typed[where] += await sentence(vault, ++n.is, pauses);
          expect(await read(page), told).toContain(typed[where]);
          await expect(box(page), told).toHaveCount(0);
          await done?.(page);
          if (disk) await expect.poll(() => file(disk(typed[where])[0]), told).toContain(disk(typed[where])[1]);
          await at(vault, RING, RINGS, to);
        }
      }
      expect(file(RINGS)).not.toContain('Ness');
      await expect.poll(() => file(HUB)).toContain(typed['a line of the hub']);
      clean(library, notes);
    });
  });
}

test('typed after Ctrl+Z and Ctrl+Y with no press between, a sentence is whole in the line the caret was in', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    let [typed, n] = [LINE, 0];
    for (const [ready, key, to] of [[changed, 'Control+z', 'updraft'], [takenBack, 'Control+y', 'revised']]) {
      for (const pauses of [true, false]) {
        await ready(vault);
        await pressAfter(page, `${COLUMN} .hoard-note-editor`, typed.slice(-20));
        await answers(app, { 'pages.edit': 'hold', only: 'writing/' });
        await page.keyboard.press(key);
        await expect.poll(() => holding(app)).toBe(1);
        typed += await sentence(vault, ++n, pauses);
        expect(await text(page), key).toContain(typed);
        await at(vault, RING, RINGS, to);
      }
    }
    await expect.poll(() => file(HUB)).toContain(typed);
    clean(library, notes);
  });
});

test('letters typed with the keyboard on a status, as a pick and Ctrl+Z leave it, open nothing and are in no note', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    await pick(page, RING, 'revised');
    await at(vault, RING, RINGS, 'revised');
    await answers(app, { 'pages.edit': 'hold', only: 'writing/' });
    await page.keyboard.press('Control+z');
    await expect.poll(() => holding(app)).toBe(1);
    await page.keyboard.type('Ness,');
    await answers(app, {});
    await release(app);
    await at(vault, RING, RINGS, 'revising');
    await page.keyboard.type('let-it-go.');
    await expect(box(page)).toHaveCount(0);
    await expect(status(page, RING)).toBeFocused();
    expect(await text(page)).toBe(notes[HUB]);
    expect(file(RINGS)).toBe(notes[RINGS]);
    // Enter and Space open it there, and a letter is then the box's
    for (const key of ['Enter', 'Space']) {
      await page.keyboard.press(key);
      await expect(box(page)).toBeFocused();
      await page.keyboard.type('r');
      await expect(box(page)).toHaveValue('r');
      await page.keyboard.press('Escape');
    }
    clean(library, notes);
  });
});

test('a row pressed while it is saved opens after it for a writer who waits, and not for one who has gone on', async () => {
  await onHub(async (vault) => {
    const { app, page, file } = vault;
    for (const [word, goes] of [['revised', true], ['published', false]]) {
      await answers(app, { 'pages.edit': 'hold', only: 'writing/' });
      await pick(page, RING, word);
      await expect.poll(() => holding(app)).toBe(1);
      await status(page, RING).click();
      if (goes) await page.keyboard.type('Ness');
      await answers(app, {});
      await release(app);
      await expect.poll(() => file(HUB)).toContain(`${RING}</a></td><td>${word}</td>`);
      await expect(box(page)).toHaveCount(goes ? 0 : 1);
    }
    await expect(box(page)).toBeFocused();
    await expect(offer(page, 'published')).toHaveAttribute('aria-selected', 'true');
  });
});

test('Enter held down, or pressed twice, on Undo takes the status back and opens nothing', async () => {
  await onHub(async (vault) => {
    const { page } = vault;
    await pick(page, RING, 'revised');
    await at(vault, RING, RINGS, 'revised');
    await act(page, 'Undo').focus();
    await page.keyboard.down('Enter');
    for (let n = 0; n < 5; n++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.keyboard.press('Enter');
    await at(vault, RING, RINGS, 'revising');
    await expect(status(page, RING)).toBeFocused();
    await page.waitForTimeout(150);
    await expect(box(page)).toHaveCount(0);
  });
});

test('the keyboard on what is said of one row stays there as another is saved', async () => {
  await onHub(async (vault) => {
    const { app, page } = vault;
    await answers(app, { 'pages.edit': 'fail' });
    await pick(page, RING, 'revised');
    await expect(act(page, 'Try again')).toBeVisible();
    await answers(app, { 'pages.edit': 'hold', only: 'writing/' });
    await pick(page, 'The chain goes up', 'submitted');
    await expect.poll(() => holding(app)).toBe(1);
    await act(page, 'Try again').focus();
    await answers(app, {});
    await release(app);
    await expect(said(page)).toContainText('The chain goes up is submitted now.');
    await expect(act(page, 'Try again')).toBeFocused();
  });
});

test('in the raw HTML a sentence typed after Ctrl+Z or Ctrl+Y is whole in its line, and not in the table', async () => {
  await onHub(async (vault) => {
    const { app, page, file, library, notes } = vault;
    const root = `${COLUMN} .hoard-note-editor`;
    const goTo = (words) => pressAfter(page, root, words.slice(-20));
    let [typed, n] = [LINE, 0];
    await reach(vault, 'updraft');
    for (const [presses, pauses] of [[false, true], [true, true], [false, false]]) {
      await reach(vault, 'revised');
      await goTo(typed);
      await page.keyboard.press('Control+Shift+h');
      await expect(page.locator(`${COLUMN} .hne-source`)).toBeVisible();
      for (const [key, word] of [['Control+z', 'updraft'], ['Control+y', 'revised']]) {
        await goTo(typed);
        await answers(app, { 'pages.edit': 'hold', only: 'writing/' });
        await page.keyboard.press(key);
        await expect.poll(() => holding(app), `${key}, ${presses ? 'pressed since' : 'not pressed'}`).toBe(1);
        if (presses) await goTo(typed);
        // a word typed would end what there is to redo
        if (key === 'Control+z') await answered(vault);
        else typed += await sentence(vault, ++n, pauses);
        await expect.poll(() => statusIn(file(RINGS))).toBe(word);
        // the row too, as an undo or redo asked for before that is done does nothing
        await expect.poll(() => text(page)).toContain(`${RING}</a></td><td>${word}</td>`);
      }
      expect(await text(page)).toContain(`<p>${typed}</p>`);
      await expect.poll(() => file(HUB)).toContain(`${RING}</a></td><td>revised</td>`);
      await page.getByRole('button', { name: 'Show live preview' }).click();
      await reach(vault, 'updraft');
    }
    await expect.poll(() => file(HUB)).toContain(`<p>${typed}</p>`);
    clean(library, notes);
  });
});

test('a new note that does not open gives the keyboard back to the row whose box was open', async () => {
  await onHub(async (vault) => {
    const { app, page } = vault;
    await status(page, RING).click();
    await expect(box(page)).toBeFocused();
    await answers(app, { 'pages.read': 'fail' });
    await openGo(page, 'Harbour');
    await expect(page.locator(`${GO} .go-tell p`)).not.toHaveText(/^Reading/);
    await page.keyboard.press('Shift+Enter');
    await expect(page.locator('#hint:not([hidden])')).toContainText('The note did not open');
    await expect(status(page, RING)).toBeFocused();
    await answers(app, {});
    await page.keyboard.press('Space');
    await expect(box(page)).toBeFocused();
  });
});

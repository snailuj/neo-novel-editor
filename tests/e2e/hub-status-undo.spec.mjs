import { expect, test } from '@playwright/test';
import { COLUMN, HUB } from '../support/hub-book.mjs';
import { act, alarm, at, box, offer, onHub, pick, said, status, table, text, typeAfter } from '../support/hub-status.mjs';
import { CHAIN, REGION, RINGS, clean, filledVault, statusIn } from '../support/hub-tables.mjs';
import { answers, holding, release } from '../support/notes-vault.mjs';

// Undo and Try again by a hub's table (wiki/status-cells.ts), with a real pointer and real keys. Rules:
// - each acts on the one status change it was shown for, or is not offered;
// - typed words go by the writer's own Ctrl+Z and by nothing else;
// - what came of a change is said by its table, wherever that has moved to;
// - a row that was behind its note is brought up to it, and the note is left as it is.

const LINE = 'The bells come later.';
const TYPED = ' Much later.';
const RING = 'Twelve iron rings';
const set = (html, from, to) => html.replace(`"draft_status" content="${from}"`, `"draft_status" content="${to}"`);
const typedStands = async (vault) => {
  expect(await text(vault.page)).toContain(LINE + TYPED);
  await expect.poll(() => vault.file(HUB)).toContain(LINE + TYPED);
};

test('a word the note has already makes nothing to undo, so Undo is not offered and the typing before it stands', async () => {
  await onHub(async (vault) => {
    const { page, notes, elsewhere, library } = vault;
    await elsewhere(RINGS, set(notes[RINGS], 'revising', 'revised'));
    await typeAfter(page, LINE, TYPED);
    await pick(page, RING, 'revised');
    await expect(said(page)).toContainText(`${RING} is revised now.`);
    await expect(act(page, 'Undo')).toHaveCount(0);
    await at(vault, RING, RINGS, 'revised');
    await typedStands(vault);
    clean(library, notes);
  });
});

test('a save that landed with its answer lost, tried again, offers no Undo that would take the typing', async () => {
  await onHub(async (vault) => {
    const { app, page, file } = vault;
    await typeAfter(page, LINE, TYPED);
    await expect.poll(() => file(HUB)).toContain(TYPED);
    await answers(app, { 'pages.edit': 'lost' });
    await pick(page, RING, 'revised');
    await expect(said(page)).toContainText('was not changed to revised: the disk could not be reached.');
    expect(statusIn(file(RINGS))).toBe('revised');
    await answers(app, {});
    await act(page, 'Try again').click();
    await at(vault, RING, RINGS, 'revised');
    await expect(act(page, 'Undo')).toHaveCount(0);
    await typedStands(vault);
  });
});

test('an undo asked for while a word the note has already is being looked at takes back nothing', async () => {
  await onHub(async (vault) => {
    const { app, page, notes, elsewhere } = vault;
    await elsewhere(RINGS, set(notes[RINGS], 'revising', 'revised'));
    await typeAfter(page, LINE, TYPED);
    await expect.poll(() => vault.file(HUB)).toContain(TYPED);
    await answers(app, { 'pages.read': 'hold' });
    await pick(page, RING, 'revised');
    await expect.poll(() => holding(app)).toBe(1);
    await page.keyboard.press('Control+z');
    await answers(app, {});
    await release(app);
    await at(vault, RING, RINGS, 'revised');
    await page.waitForTimeout(300); // longer than an undo that waited takes to come
    await typedStands(vault);
  });
});

test('an undo that failed, tried again after more was typed, takes back the status and none of the typing', async () => {
  await onHub(async (vault) => {
    const { app, page, notes, library } = vault;
    await pick(page, RING, 'revised');
    await at(vault, RING, RINGS, 'revised');
    await answers(app, { 'pages.edit': 'fail' });
    await act(page, 'Undo').click();
    await expect(said(page)).toContainText('was not changed to revising: the disk could not be reached.');
    await answers(app, {});
    await typeAfter(page, LINE, TYPED);
    await act(page, 'Try again').click();
    await at(vault, RING, RINGS, 'revising');
    await expect(said(page)).toContainText(`${RING} is revising again.`);
    await typedStands(vault);
    // the writer's own Ctrl+Z is still the typing's
    await page.locator(`${COLUMN} .cm-line`, { hasText: LINE }).click();
    await page.keyboard.press('Control+z');
    await expect.poll(() => text(page)).not.toContain(TYPED);
    await at(vault, RING, RINGS, 'revising');
    clean(library, notes);
  });
});

test('a status put back that failed, tried again after more was typed, is a change of its own with its own Undo', async () => {
  await onHub(async (vault) => {
    const { app, page, notes, library } = vault;
    await pick(page, RING, 'revised');
    await at(vault, RING, RINGS, 'revised');
    await page.keyboard.press('Control+z');
    await at(vault, RING, RINGS, 'revising');
    await answers(app, { 'pages.edit': 'fail' });
    await page.keyboard.press('Control+y');
    await expect(act(page, 'Try again')).toBeVisible();
    await answers(app, {});
    await typeAfter(page, LINE, TYPED);
    await act(page, 'Try again').click();
    await at(vault, RING, RINGS, 'revised');
    await act(page, 'Undo').click();
    await at(vault, RING, RINGS, 'revising');
    await typedStands(vault);
    clean(library, notes);
  });
});

test('Undo pressed while another row is being saved takes back its own status', async () => {
  await onHub(async (vault) => {
    const { app, page, notes, library } = vault;
    await pick(page, RING, 'revised');
    await at(vault, RING, RINGS, 'revised');
    await answers(app, { 'pages.edit': 'hold' });
    await pick(page, 'The chain goes up', 'submitted');
    await expect.poll(() => holding(app)).toBe(1);
    await act(page, 'Undo').click();
    await answers(app, {});
    await release(app);
    await at(vault, RING, RINGS, 'revising');
    await at(vault, 'The chain goes up', CHAIN, 'submitted');
    clean(library, notes);
  });
});

for (const [what, how, words] of [
  ['done', {}, `${RING} is revised now.`],
  ['failed', { 'pages.edit': 'fail' }, 'was not changed to revised: the disk could not be reached.'],
]) {
  test(`what came of a save is said by the table though the table moved down meanwhile: ${what}`, async () => {
    await onHub(async (vault) => {
      const { app, page } = vault;
      await answers(app, { 'pages.edit': what === 'done' ? 'hold' : 'fail late' });
      await pick(page, RING, 'revised');
      await expect.poll(() => holding(app)).toBe(1);
      await typeAfter(page, 'The one about the chain', ' It is a long one.');
      await answers(app, how);
      await release(app);
      await expect(said(page)).toContainText(words);
      if (what === 'done') return;
      await answers(app, {});
      await typeAfter(page, 'The one about the chain', ' Longer still.');
      await act(page, 'Try again').click();
      await at(vault, RING, RINGS, 'revised');
      await expect(said(page)).toContainText(`${RING} is revised now.`);
      expect(await text(page)).toContain(' It is a long one. Longer still.');
    });
  });
}

test('with a piece in two tables, what came of its save is said by the one it was picked in, though both moved down', async () => {
  const notes = filledVault({ body: ['<h2>Pieces</h2>', REGION, '<h2>Again</h2>', REGION] });
  await onHub(async (vault) => {
    const { app, page } = vault;
    const second = page.locator(`${COLUMN} .hne-table`).nth(1);
    await answers(app, { 'pages.edit': 'hold' });
    await second.getByRole('button', { name: `Draft status of ${RING}, revising` }).click();
    await second.getByRole('option', { name: 'revised', exact: true }).click();
    await expect.poll(() => holding(app)).toBe(1);
    await typeAfter(page, 'The one about the chain', ' It is a long one.');
    await answers(app, {});
    await release(app);
    await expect(second.locator('.hoard-status-said')).toContainText(`${RING} is revised now.`);
    await expect(said(page)).toHaveCount(0);
  }, { notes });
});

test('a hub left and come back to while a status is saved says what came of it by its table', async () => {
  await onHub(async (vault) => {
    const { app, page } = vault;
    await answers(app, { 'pages.edit': 'fail late' });
    await pick(page, RING, 'revised');
    await expect.poll(() => holding(app)).toBe(1);
    await table(page).getByText('What the bar keeps').click();
    await expect(page.locator(`${COLUMN} .hoard-wiki-title`)).toHaveText('What the bar keeps');
    await page.getByRole('button', { name: 'Back to Low Water' }).click();
    await expect(page.locator(`${COLUMN} .hoard-wiki-title`)).toHaveText('Low Water');
    await expect(status(page, RING)).toBeVisible();
    await answers(app, {});
    await release(app);
    await expect(said(page)).toContainText('was not changed to revised: the disk could not be reached.');
    await act(page, 'Try again').click();
    await at(vault, RING, RINGS, 'revised');
  });
});

test('a row that was behind its note is brought up to it, the note left as it is, and picking again changes it', async () => {
  await onHub(async (vault) => {
    const { page, notes, file, elsewhere, library } = vault;
    await elsewhere(RINGS, set(notes[RINGS], 'revising', 'published'));
    await pick(page, RING, 'revised');
    await expect(alarm(page)).toHaveText(`The draft status of ${RING} was not changed: it was changed to published somewhere else. The row shows that now, so pick again to change it.`);
    await expect(said(page).getByRole('button')).toHaveCount(0);
    await at(vault, RING, RINGS, 'published');
    expect(file(RINGS)).toBe(set(notes[RINGS], 'revising', 'published'));
    await pick(page, RING, 'revised');
    await at(vault, RING, RINGS, 'revised');
    await expect(alarm(page)).toHaveCount(0);
    clean(library, notes);
  });
});

test('the status written from the hub is not taken for a stranger\'s while the piece itself is typed in', async () => {
  await onHub(async (vault) => {
    const { app, page, file } = vault;
    await answers(app, { 'pages.edit': 'hold' });
    await pick(page, RING, 'revised');
    await expect.poll(() => holding(app)).toBe(1);
    await table(page).getByText(RING).click();
    await expect(page.locator(`${COLUMN} .hoard-wiki-title`)).toHaveText(RING);
    await typeAfter(page, 'Salt on the rope.', ' One');
    await expect.poll(() => holding(app)).toBe(2);
    await page.keyboard.type(' two');
    // the piece's own save answers after the status has: its words are in the file, and not yet known to be
    await answers(app, { 'pages.edit': 'made late' });
    await release(app);
    await page.keyboard.type(' three');
    await answers(app, {});
    await release(app);
    await expect.poll(() => file(RINGS)).toContain('Salt on the rope. One two three');
    expect(statusIn(file(RINGS))).toBe('revised');
    await expect(page.getByRole('button', { name: 'Keep what I typed' })).toBeHidden();
    await expect.poll(() => text(page)).toBe(file(RINGS));
  });
});

test('a note read again after its status was written, with no answer ever, does not hold up what is typed in it', async () => {
  await onHub(async (vault) => {
    const { app, page, file } = vault;
    await answers(app, { 'pages.edit': 'hold' });
    await pick(page, RING, 'revised');
    await expect.poll(() => holding(app)).toBe(1);
    await table(page).getByText(RING).click();
    await expect(page.locator(`${COLUMN} .hoard-wiki-title`)).toHaveText(RING);
    await answers(app, { 'pages.read': 'made late' });
    await release(app);
    await expect.poll(() => statusIn(file(RINGS))).toBe('revised');
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await answers(app, {});
    await typeAfter(page, 'Salt on the rope.', ' And rust.');
    await expect.poll(() => file(RINGS), { timeout: 10_000 }).toContain('Salt on the rope. And rust.');
    expect(statusIn(file(RINGS))).toBe('revised');
    // and its answer, the old text come after all, takes nothing back
    await release(app);
    await page.keyboard.type(' And salt.');
    await expect.poll(() => file(RINGS)).toContain('Salt on the rope. And rust. And salt.');
    expect(await text(page)).toBe(file(RINGS));
    await expect(page.getByRole('button', { name: 'Keep what I typed' })).toBeHidden();
  });
});

const NOON = 'The bells ring at noon.';

// an undo whose words were changed outside is passed over for the next one, and that may be a status
test('an undo that passes over words changed outside takes back the status under them in the piece as in the row, and a redo puts back both', async () => {
  await onHub(async (vault) => {
    const { page, file, elsewhere } = vault;
    await pick(page, RING, 'revised');
    await at(vault, RING, RINGS, 'revised');
    await typeAfter(page, LINE, TYPED);
    await typedStands(vault);
    await elsewhere(HUB, file(HUB).replace(LINE + TYPED, NOON));
    await typeAfter(page, 'when the tide goes out.', ' Long.');
    await expect.poll(() => file(HUB)).toMatch(/goes out\. Long\.[^]*ring at noon/);
    await page.keyboard.press('Control+z');
    await expect.poll(() => text(page)).not.toContain(' Long.');
    await at(vault, RING, RINGS, 'revised');
    await page.keyboard.press('Control+z');
    await at(vault, RING, RINGS, 'revising');
    await expect(said(page)).toContainText(`${RING} is revising again.`);
    expect(await text(page)).toContain(NOON);
    await page.keyboard.press('Control+y');
    await at(vault, RING, RINGS, 'revised');
    expect(await text(page)).toContain(NOON);
  });
});

test('a redo that passes over words changed outside puts back the status after them in the piece as in the row', async () => {
  await onHub(async (vault) => {
    const { page, file, elsewhere } = vault;
    // words taken out: the redo would take out what stands there by then
    await typeAfter(page, LINE, '');
    for (let n = 0; n < 'come later.'.length; n++) await page.keyboard.press('Backspace');
    await expect.poll(() => file(HUB)).toContain('<p>The bells </p>');
    await pick(page, RING, 'revised');
    await at(vault, RING, RINGS, 'revised');
    await page.keyboard.press('Control+z');
    await at(vault, RING, RINGS, 'revising');
    await page.keyboard.press('Control+z');
    await expect.poll(() => file(HUB)).toContain(LINE);
    await elsewhere(HUB, file(HUB).replace(LINE, NOON));
    await page.evaluate(() => window.hoard.wiki.pane.reload());
    await expect.poll(() => text(page)).toContain(NOON);
    await page.keyboard.press('Control+y');
    await at(vault, RING, RINGS, 'revised');
    expect(await text(page)).toContain(NOON);
  });
});

for (const [choice, stands] of [['Keep what I typed', LINE + TYPED], ['Use the file\'s text', NOON]]) {
  test(`"${choice}" pressed by a key: what the writer types while the save is out goes in the text, and after a choice one undo takes back a status in both places`, async () => {
    await onHub(async (vault) => {
      const { app, page, file, elsewhere } = vault;
      await pick(page, RING, 'revised');
      await at(vault, RING, RINGS, 'revised');
      await typeAfter(page, LINE, TYPED.slice(0, 5));
      await elsewhere(HUB, file(HUB).replace(LINE, NOON));
      await page.keyboard.type(TYPED.slice(5));
      const button = page.getByRole('button', { name: choice });
      await expect(button).toBeVisible();
      // the one waits for its save, and the other for the file to be read
      await answers(app, { 'pages.edit': 'made late', 'pages.read': 'made late' });
      await button.focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => holding(app)).toBeGreaterThan(0);
      await answers(app, { 'pages.edit': 'made late' });
      if (choice !== 'Keep what I typed') await release(app);
      await expect(button).toBeHidden();
      await page.keyboard.type(' abc');
      if (choice === 'Keep what I typed') expect(await holding(app)).toBeGreaterThan(0);
      await answers(app, {});
      if (await holding(app)) await release(app);
      await page.waitForTimeout(300);
      await page.keyboard.type(' def');
      await expect.poll(() => file(HUB)).toContain(' abc def');
      expect(file(HUB)).toContain(stands.slice(0, 15));
      expect(await text(page)).toBe(file(HUB));
      for (let n = 0; n < 6 && statusIn(file(RINGS)) === 'revised'; n++) {
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(400);
      }
      await at(vault, RING, RINGS, 'revising');
    });
  });
}

/** Whole numbers from a seed, the same each run. */
const dice = (seed) => (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };

const SEEDS = (process.env.HUB_SEEDS ?? '3,11').split(',').map(Number);
test('statuses picked, taken back, put back, refused and lost in any order never take a typed word: only the writer\'s own Ctrl+Z does, and one typed elsewhere meanwhile is whole there', async () => {
  test.setTimeout(90_000 * SEEDS.length);
  const PIECES = [[RING, RINGS], ['The chain goes up', CHAIN]];
  const WORDS = ['pantsing', 'updraft', 'revising', 'revised', 'published'];
  const SOME = ['type', 'pick', 'press', 'pick', 'fail', 'press', 'type', 'press', 'mend', 'press', 'type', 'undo', 'pick', 'lose', 'undo', 'press', 'undo', 'redo', 'mend', 'press', 'elsewhere', 'pick', 'press', 'go on', 'undo', 'go on', 'press', 'go on', 'pick', 'go on', 'redo', 'go on'];
  for (const seed of SEEDS) {
    const roll = dice(seed);
    const did = { type: 0, press: 0, took: 0, on: 0 };
    await onHub(async (vault) => {
      const { app, page, file } = vault;
      const typed = async () => (await text(page)).match(/ w\d+x/g) ?? [];
      const chapter = page.locator('#chapters').getByText('Ness reached the harbour wall');
      const inChapter = () => page.evaluate(() => document.getElementById('chapters').textContent);
      const note = page.locator(`${COLUMN} .cm-line`, { hasText: 'The bells come' });
      const ways = {
        pick: async () => {
          const [title, word] = [PIECES[roll(2)][0], WORDS[roll(5)]];
          await status(page, title).click();
          // a row still being saved opens once that is done, if the keyboard is still on it
          if (!await box(page).waitFor({ timeout: 1500 }).then(() => true, () => false)) await status(page, title).click();
          await offer(page, word).click();
        },
        type: async () => { await typeAfter(page, 'The bells come', ` w${++did.type}x`); },
        press: async () => {
          const buttons = said(page).getByRole('button');
          const n = await buttons.count();
          // one may go as it is pressed, with a save that comes back
          if (n) await buttons.nth(roll(n)).click({ timeout: 1000 }).then(() => { did.press++; }, () => {});
        },
        // what was asked for last is held as the writer goes to other words, and done before they type
        'go on': async () => {
          await page.waitForTimeout(150);
          await answers(app, { 'pages.edit': 'hold', only: 'writing/' });
          if (roll(2)) await ways.press();
          else { await note.click(); await page.keyboard.press(roll(2) ? 'Control+z' : 'Control+y'); }
          // of the typing it may have taken back
          await page.waitForTimeout(50);
          left = await typed();
          const beside = roll(2);
          if (beside) await chapter.click({ position: await chapter.evaluate((p) => ({ x: p.clientWidth - 4, y: p.clientHeight - 8 })) });
          else await note.click();
          await answers(app, {});
          if (await holding(app)) await release(app);
          await page.waitForTimeout(150);
          const word = ` g${++did.on}x`;
          await page.keyboard.type(word);
          // NEO gives a sentence its capital
          expect((beside ? await inChapter() : await text(page)).toLowerCase(), word).toContain(word);
        },
        undo: async () => { await note.click(); await page.keyboard.press('Control+z'); },
        redo: async () => { await note.click(); await page.keyboard.press('Control+y'); },
        fail: () => answers(app, { 'pages.edit': 'fail' }),
        // a save of the hub that lands unanswered is note-edit.ts's, which asks which text to keep
        lose: () => answers(app, { 'pages.edit': 'lost', only: 'writing/' }),
        mend: () => answers(app, {}),
        elsewhere: async () => { const [, id] = PIECES[roll(2)]; await vault.elsewhere(id, set(file(id), statusIn(file(id)), WORDS[roll(5)])); },
      };
      let there = [];
      let left = null;
      for (let step = 0; step < 60; step++) {
        const way = step < SOME.length ? SOME[step] : SOME[roll(SOME.length)];
        const where = `seed ${seed}, step ${step}, ${way}`;
        // what was still on its way has taken no word either
        expect(await typed(), `before ${where}`).toEqual(there);
        await ways[way]();
        // half the time the next comes while this is on its way
        if (roll(2)) await page.waitForTimeout(150);
        const now = await typed();
        if (way === 'go on') expect(now, where).toEqual(left);
        else if (way === 'undo') {
          expect(there, where).toEqual(expect.arrayContaining(now));
          if (now.length < there.length) did.took++;
        } else if (way === 'redo') expect(now, where).toEqual(expect.arrayContaining(there));
        else expect(now, where).toEqual(way === 'type' ? [...there, ` w${did.type}x`] : there);
        there = now;
      }
      await answers(app, {});
      await page.waitForTimeout(300);
      expect(await typed()).toEqual(there);
      await expect.poll(() => file(HUB)).toBe(await text(page));
      expect(did.press, `seed ${seed}`).toBeGreaterThan(1);
      expect(did.on, `seed ${seed}`).toBeGreaterThan(4);
      expect(did.took, `seed ${seed}`).toBeGreaterThan(0);
      for (const [title, id] of PIECES) expect(WORDS, title).toContain(statusIn(file(id)));
    });
  }
});

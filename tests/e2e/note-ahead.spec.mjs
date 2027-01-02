import { test, expect } from '@playwright/test';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { GO, openGo } from '../support/go-to.mjs';
import { answers, EDITOR, editAt, holding, launchVault, note, onDisk, openNote, PAGE, release, VAULT } from '../support/notes-vault.mjs';
import { openPalette, FIELD } from '../support/palette.mjs';
import { seedBook } from '../support/electron-profile.mjs';

// Rules for what is typed while a new note is on its way (src/hoard/wiki/new-note.ts), with real keys
// at a writer's pace and nothing waited for:
// - Every-Letter-In-The-New-Note: however it is begun, each letter from the press on is in the new
//   note's file, and the text the writer was in is as it was, with words chosen in it too;
// - Slow-Is-Said: a note that has not shown in 3 seconds is said to be on its way;
// - Their-Choice-Wins: a writer who has gone back to another text stays there, and the note does not
//   show; what they had typed for it is in a file of its own, and they are told which.

const WALL = 'lore/The old wall.html';
const HINT = '#hint:not([hidden])';
const NEW_NOTE = 'plugin:hoard.new-note';
const newNote = (page) => page.locator('#notes-list').getByRole('button', { name: 'New note', exact: true });
const inbox = (library) => readdirSync(path.join(library, 'inbox')).sort();
const MANY = { ...VAULT, ...Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`sources/Plans ${i % 30}/Plan ${i}.html`, note(`Plan ${i}`, '<p>A plan.</p>')])) };

/** Every way a new note is begun, each up to the press. */
const WAYS = {
  'the button': (page) => newNote(page).click(),
  'the palette': async (page) => { await openPalette(page); await page.locator(FIELD).fill('New Note'); await page.keyboard.press('Enter'); },
  'its own key': (page) => page.keyboard.press('Control+Alt+n'),
  'Ctrl+O': async (page, name) => { await openGo(page, name); await expect(page.locator(`${GO} .go-tell p`)).not.toHaveText(/^Reading/); await page.keyboard.press('Shift+Enter'); },
};
const giveKey = (page) => page.evaluate((id) => { library.ownKeys = { [id]: 'CmdOrCtrl+Alt+N' }; window.NeoPalette.readKeys(); }, NEW_NOTE);
const typeAt = async (page, text, delay) => {
  for (const [i, line] of text.split('\n').entries()) {
    if (i) await page.keyboard.press('Enter', { delay });
    await page.keyboard.type(line, { delay });
  }
};
const read = (library, id) => { try { return onDisk(library, id); } catch { return ''; } };

for (const [way, begin] of Object.entries(WAYS)) {
  test(`with 3,000 notes, by ${way}: every letter from the press on is in the new note, and none in the old one`, async () => {
    test.setTimeout(110_000);
    const { page, library, fixture } = await launchVault({ notes: MANY });
    try {
      await giveKey(page);
      const was = onDisk(library, WALL);
      let n = 0;
      for (const delay of [40, 70, 110]) {
        for (const chosen of [false, true]) {
          const name = `Qz${++n} rope and tar`;
          await openNote(page, 'The old wall', 'Lore');
          await editAt(page, 'Nobody knows');
          if (chosen) for (let i = 0; i < 9; i++) await page.keyboard.press('Shift+ArrowLeft');
          await begin(page, name);
          await typeAt(page, way === 'Ctrl+O' ? `Body ${n}.\nEnd.` : `${name}\nBody ${n}.\nEnd.`, delay);
          await expect.poll(() => read(library, `inbox/${name}.html`), `${delay} ms, chosen ${chosen}`).toContain(`<h1>${name}</h1>\n<p>Body ${n}.</p>\n<p>End.</p>`);
          expect(onDisk(library, WALL), `${delay} ms, chosen ${chosen}`).toBe(was);
        }
      }
      expect(inbox(library).length).toBe(Object.keys(VAULT).filter((id) => id.startsWith('inbox/')).length + n);
    } finally {
      await fixture.close();
    }
  });
}

/** The list a new note asks for first, kept waiting. */
const slow = async (vault, begin) => {
  await answers(vault.app, { 'pages.list': 'hold' });
  await begin();
  await expect.poll(() => holding(vault.app)).toBeGreaterThan(0);
};
const answer = async (vault) => { await answers(vault.app, {}); await release(vault.app); };
async function onWall(run) {
  const vault = await launchVault();
  try {
    await openNote(vault.page, 'The old wall', 'Lore');
    await editAt(vault.page, 'Nobody knows');
    await vault.page.waitForTimeout(1500); // it reads the notes to link to once more
    await run(vault);
  } finally {
    await vault.fixture.close();
  }
}

test('a list that is slow is said to be, a second press is the same note, and all that was typed is in it', async () => {
  await onWall(async (vault) => {
    const { page, library } = vault;
    const before = inbox(library);
    await slow(vault, () => newNote(page).click());
    await page.keyboard.type('Rope', { delay: 40 });
    await expect(page.locator(HINT)).toHaveText('The note is taking a while to show. What you type goes in it.', { timeout: 4500 });
    await newNote(page).click();
    await page.keyboard.type(' and', { delay: 40 });
    // a press on nothing that is typed in is no going elsewhere
    await page.locator(`${PAGE} .hoard-wiki-title`).click();
    await page.waitForTimeout(40);
    await page.keyboard.type(' tar', { delay: 40 });
    await answer(vault);
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type('.\nTwo');
    await expect.poll(() => inbox(library).filter((name) => !before.includes(name))).toEqual(['Rope and tar.html']);
    expect(onDisk(library, 'inbox/Rope and tar.html')).toContain('<h1>Rope and tar.</h1>\n<p>Two</p>');
  });
});

test('a writer who has gone back to the old note stays there, and what they typed for the new one is in its own file', async () => {
  await onWall(async (vault) => {
    const { page, library } = vault;
    const before = inbox(library);
    await slow(vault, () => newNote(page).click());
    await typeAt(page, 'Rope & tar\nTwo coils.', 40);
    await editAt(page, 'Nobody knows');
    await page.keyboard.type(' Meanwhile I', { delay: 40 });
    await answer(vault);
    await page.keyboard.type(' go on writing.', { delay: 40 });
    await expect(page.locator(HINT)).toHaveText('What you typed is in a new note, “Rope & tar”, in inbox.');
    await expect(page.locator(EDITOR)).toBeFocused();
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The old wall');
    await expect.poll(() => onDisk(library, WALL)).toContain('<p>Nobody knows who built it. Meanwhile I go on writing.</p>');
    expect(inbox(library).filter((name) => !before.includes(name))).toEqual(['Rope & tar.html']);
    expect(onDisk(library, 'inbox/Rope & tar.html')).toContain('<h1>Rope &amp; tar</h1>\n<p>Two coils.</p>');
    // it is one of the notes from then on
    await page.locator('#notes-list').getByRole('button', { name: 'Recently changed', exact: true }).click();
    await expect(page.locator(`${PAGE} .hoard-front-title`, { hasText: 'Rope & tar' })).toBeVisible();
  });
});

test('gone back with nothing typed there is no note; gone to a third note, that one stays', async () => {
  await onWall(async (vault) => {
    const { page, library } = vault;
    const before = inbox(library);
    await slow(vault, () => newNote(page).click());
    await expect(page.locator(HINT)).toContainText('taking a while', { timeout: 4500 });
    await editAt(page, 'Nobody knows');
    await answer(vault);
    await expect(page.locator(HINT)).toHaveText('No new note was started, as you went on in another text.');
    await expect(page.locator(EDITOR)).toBeFocused();
    await slow(vault, () => newNote(page).click());
    await page.keyboard.type('Rope', { delay: 40 });
    await answers(vault.app, {});
    await openNote(page, 'Low Water', 'Projects');
    await release(vault.app);
    await expect.poll(() => inbox(library).filter((name) => !before.includes(name))).toEqual(['Rope.html']);
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Low Water');
  });
});

/** All the room the browser has for words taken, till what is put there is taken out. */
const fill = (page) => page.evaluate(() => {
  for (let size = 2 ** 20; size >= 1; size /= 2) {
    try { for (let n = 0; ; n++) localStorage.setItem(`filler ${size} ${n}`, 'x'.repeat(size)); } catch { /* full for this size */ }
  }
});
const empty = (page) => page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('filler')) localStorage.removeItem(key); });
const drafts = (page) => page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('hoard-note-drafts')).map((key) => localStorage.getItem(key)).join());
const offer = (page) => page.locator('.hoard-unmade-note');

for (const [isFull, where] of [[false, 'What you typed is kept. Choose Open it, beside your notes, to go on with it.'], [true, 'What you typed is only in this window, so keep it open. Choose Open it, beside your notes, to go on with it.']]) {
  test(`where that file cannot be made the words are offered at once, and it is said that they are ${isFull ? 'only in this window while there is no room to keep them' : 'kept, past a restart too'}`, async () => {
    const first = await launchVault();
    const { page, app, profile } = first;
    let last = first;
    try {
      await openNote(page, 'The old wall', 'Lore');
      await editAt(page, 'Nobody knows');
      await page.waitForTimeout(1500);
      if (isFull) await fill(page);
      await slow(first, () => newNote(page).click());
      await typeAt(page, 'Rope\nTwo coils.', 40);
      await editAt(page, 'Nobody knows');
      await answers(app, { 'pages.create': 'fail' });
      await release(app);
      await expect(page.locator(HINT)).toHaveText(`The new note, “Rope”, was not made: the disk could not be reached. ${where}`);
      await expect(offer(page)).toHaveCount(1);
      await expect(offer(page)).toContainText('Rope is not made yet.');
      if (isFull) {
        await expect(offer(page)).toContainText('Your words are only in this window, so keep it open until they are saved.');
        expect(await drafts(page)).not.toContain('Two coils.');
        await empty(page);
      }
      await expect(offer(page)).toContainText('What you typed is kept.');
      expect(await drafts(page)).toContain('Two coils.');
      await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('The old wall');
      if (isFull) await answers(app, {});
      else {
        await first.fixture.close({ remove: false });
        last = await launchVault({ profile });
      }
      await offer(last.page).getByRole('button', { name: 'Open it' }).click();
      await expect(last.page.locator(EDITOR)).toContainText('Two coils.');
      await last.page.keyboard.type('x');
      await expect.poll(() => read(last.library, 'inbox/Rope.html')).toContain('Two coils.x');
      await expect(offer(last.page)).toHaveCount(0);
      expect(await drafts(last.page)).not.toContain('Two coils.');
    } finally {
      await last.fixture.close();
    }
  });
}

test('beside a book: New Note takes no letter from the chapter, and gives the caret to one who goes back to it', async () => {
  const vault = await launchVault();
  const { page, app, library, fixture } = vault;
  try {
    await page.locator('#places').getByRole('button', { name: 'Books' }).click();
    await seedBook(page, '<p>The harbour floods twice a day.</p>');
    await giveKey(page);
    const chapter = page.locator('#chapters .chapter-body p').first();
    await chapter.click();
    await page.keyboard.press('End');
    await slow(vault, () => page.keyboard.press('Control+Alt+n'));
    await page.keyboard.type('Rope', { delay: 40 });
    await answer(vault);
    await expect(page.locator('#split-column .hoard-note-editor .cm-content')).toBeFocused();
    await page.keyboard.type(' and tar\nTwo', { delay: 40 });
    await expect.poll(() => read(library, 'inbox/Rope and tar.html')).toContain('<p>Two</p>');
    await expect(chapter).toHaveText('The harbour floods twice a day.');
    await chapter.click();
    await page.keyboard.press('End');
    await slow(vault, () => page.keyboard.press('Control+Alt+n'));
    await page.keyboard.type('Bell', { delay: 40 });
    await chapter.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' And', { delay: 40 });
    await answers(app, {});
    await release(app);
    await page.keyboard.type(' again.', { delay: 40 });
    await expect.poll(() => read(library, 'inbox/Bell.html')).toContain('<h1>Bell</h1>');
    await expect(chapter).toHaveText('The harbour floods twice a day. And again.');
  } finally {
    await fixture.close();
  }
});

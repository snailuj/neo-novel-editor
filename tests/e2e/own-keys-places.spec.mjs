import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { seedBook } from '../support/electron-profile.mjs';
import { pageBeside, pageFile, paneAlert, selectIn } from '../support/pane-page.mjs';
import { choose, FIELD, launch, openPalette, PALETTE } from '../support/palette.mjs';

// The rule: wherever the caret is, a key of the page's own (src/palette/sources.ts) does as a key of the
// writer's what it does as NEO's, and so does its row in the palette; and one undo takes it back alike.

const KEYS = { bold: 'Control+b', italic: 'Control+i', underline: 'Control+u', strikethrough: 'Control+Shift+s', placeholder: 'Control+Shift+x', darling: 'Control+Shift+d', footnote: 'Control+Shift+n', 'read-aloud': 'Control+Shift+k' };
const TEXT = '#chapters .chapter-body p';
const all = (page, selector) => page.evaluate((selector) => { const el = document.querySelector(selector); el.focus(); getSelection().selectAllChildren(el); }, selector);
const typeIn = async (page, selector) => { await page.locator(selector).first().focus(); await page.keyboard.insertText('plain'); await all(page, selector); };
const outline = (page, view) => page.evaluate(async (view) => { library.features = { ...library.features, cards: true }; library.outlineView = view; await switchTab('outline'); renderOutline(); }, view);

/** Each kind of place: how the caret gets there, the keys that do something there, and whether it is a script's. */
const PLACES = {
  'the text of a chapter': [(page) => choose(page, TEXT, 4, 11), Object.keys(KEYS)],
  'a button, with words of a chapter chosen': [async (page) => { await choose(page, TEXT, 4, 11); await page.evaluate(() => { [...document.querySelectorAll('#editor-view button')].find((el) => el.offsetParent).focus(); }); }, ['placeholder', 'darling', 'footnote', 'read-aloud']],
  'a chapter\'s title': [async (page) => { await page.evaluate(() => { createChapterAt(1); }); await typeIn(page, '.ch-title'); }, ['bold', 'italic', 'underline', 'read-aloud']], // one chapter alone shows none
  'the book\'s title': [(page) => all(page, '#tp-title'), ['read-aloud']],
  'the author\'s name': [(page) => all(page, '#tp-author'), ['bold', 'italic', 'underline', 'read-aloud']],
  'the book\'s notes': [async (page) => { await page.evaluate(() => switchTab('notes')); await typeIn(page, '#aux-editor'); }, ['bold', 'italic', 'underline', 'strikethrough', 'read-aloud']],
  'a line of the Outline': [async (page) => { await outline(page, 'list'); await typeIn(page, '.ol-text'); }, ['bold', 'italic', 'underline', 'read-aloud']],
  'a card of the Outline': [async (page) => { await outline(page, 'cards'); await page.evaluate(() => openCard(document.querySelector('.ob-cell[data-kind="chapter"]'))); await page.keyboard.insertText('plain'); await page.keyboard.press('Control+a'); }, ['bold', 'italic', 'underline', 'read-aloud']],
  'a note in the Chapters pane': [async (page) => { await page.evaluate(() => document.getElementById('nav-pane').classList.add('open')); await typeIn(page, '#nav-list .nav-note'); }, ['bold', 'italic', 'underline', 'read-aloud']],
  'a footnote': [async (page) => { await choose(page, TEXT, 11); await page.keyboard.press('Control+Shift+N'); await expect(page.locator('.fn-text')).toBeFocused(); await page.keyboard.insertText('plain'); await page.keyboard.press('Control+a'); }, ['read-aloud']],
  'the find bar': [async (page) => { await page.evaluate(() => { openSearch(); }); await page.locator('#search-input').fill('ropes'); await page.keyboard.press('Control+a'); }, ['read-aloud']],
  'the title of a script': [(page) => all(page, '#tp-title'), ['bold', 'italic', 'underline', 'read-aloud'], 'script'],
  'a line of a script': [(page) => choose(page, TEXT, 4, 11), ['bold', 'italic', 'underline', 'strikethrough', 'placeholder', 'darling', 'read-aloud'], 'script'],
  // no palette opens over a dialog
  'a page of a book on the shelf': [async (page) => {
    await page.evaluate(async () => {
      await backToShelf();
      document.querySelector('.page-sheet-backdrop')?.remove();
      const meta = await neo.createBook({ title: 'Dedication', author: 'Test author' });
      await neo.writeBookMeta(meta.id, Object.assign(meta, { kind: 'dedication' }));
      await openPageSheet(library.shelves[0], meta, 'Dedication');
    });
    await page.keyboard.insertText('plain');
    await page.keyboard.press('Control+a');
  }, ['bold', 'italic', 'underline'], 'dialog'],
};

/** Every word on the page as it is written, but not the copy of an outline's line that the Chapters pane has once it is saved, and what else a key could have done, once that is done. */
const state = (page) => page.waitForTimeout(80).then(() => page.evaluate(() => ({
  words: [...document.querySelectorAll('[contenteditable="true"], [contenteditable="plaintext-only"]')].filter((el) => !el.closest('[hidden]') && (!el.matches('.nav-note') || el === document.activeElement)).map((el) => el.innerHTML.replace(/ (?:class|style|data-[\w-]+)="[^"]*"/g, '')),
  title: book?.titleStyle ?? null, read: window.read, darlings: document.querySelectorAll('.darling').length, open: document.querySelectorAll('.modal-backdrop:not([hidden])').length,
})));

async function start(page, kind) {
  await page.evaluate(async () => { document.querySelector('.page-sheet-backdrop')?.remove(); await backToShelf(); });
  await expect(page.locator('#editor-view')).toBeHidden();
  await seedBook(page, `<p${kind === 'script' ? ' class="sp-action"' : ''}>The harbour floods twice a day.</p>`, kind === 'script' ? { format: 'screenplay' } : {});
  await page.evaluate(() => {
    window.read = 0;
    delete library.ownKeys;
    window.NeoPalette.readKeys();
    window.toggleReadAloud = () => { window.read += 1; }; // there may be no voice here
    library.features = { ...library.features, readAloud: true, footnotes: true };
  });
}

for (const [place, [go, works, kind]] of Object.entries(PLACES)) {
  test(`${place}: each of the page's keys does the same as NEO's, as the writer's, and from the palette`, async () => {
    test.setTimeout(100_000);
    const { page, fixture } = await launch('book');
    try {
      const did = [];
      const ways = {
        neo: (id) => page.keyboard.press(KEYS[id]),
        own: () => page.keyboard.press('Alt+q'),
        ...(kind !== 'dialog' && { row: async (id) => {
          await openPalette(page);
          await page.locator(`${PALETTE} .palette-row[data-id="key/${id}"]`).click();
          if (await page.locator(FIELD).count()) await page.keyboard.press('Escape'); // it can't run here
        } }),
      };
      for (const id of Object.keys(KEYS)) {
        const became = {};
        for (const [way, act] of Object.entries(ways)) {
          await start(page, kind);
          await go(page);
          await page.evaluate((ownKeys) => { library.ownKeys = ownKeys; window.NeoPalette.readKeys(); }, way === 'own' ? { [`key/${id}`]: 'Alt+Q' } : {});
          const before = await state(page);
          await act(id);
          const after = await state(page);
          if (way === 'neo' && JSON.stringify(after) !== JSON.stringify(before)) did.push(id);
          await page.keyboard.press('Control+z');
          became[way] = { after, undone: await state(page) };
        }
        expect(became.own, `${id} by the writer's key`).toEqual(became.neo);
        if (became.row) expect(became.row, `${id} from the palette`).toEqual(became.neo);
      }
      expect(did).toEqual(works);
    } finally {
      await fixture.close();
    }
  });
}

test('words typed just before a key of the writer\'s own, in the book\'s notes and on a card, are kept with what the key did', async () => {
  const vault = await launch('book');
  const { page, fixture } = vault;
  const onDisk = (words) => readdirSync(vault.library, { recursive: true, withFileTypes: true })
    .some((e) => e.isFile() && /\.(?:json|html)$/.test(e.name) && readFileSync(path.join(e.parentPath, e.name), 'utf8').includes(words));
  try {
    for (const [place, kept] of [['the book\'s notes', '<b>plain'], ['a card of the Outline', 'plain']]) {
      await start(page);
      await page.evaluate(() => { library.ownKeys = { 'key/bold': 'Alt+B' }; window.NeoPalette.readKeys(); });
      await PLACES[place][0](page);
      await page.keyboard.press('Alt+b');
      expect((await state(page)).words.join(), place).toContain('<b>plain</b>');
      await page.keyboard.press('End');
      await page.keyboard.type(' and more');
      await page.evaluate(() => { document.activeElement.blur(); });
      await expect.poll(() => onDisk(kept), { message: place }).toBe(true);
      await expect.poll(() => onDisk('and more'), { message: place }).toBe(true);
      await page.evaluate(async () => { await backToShelf(); });
    }
  } finally {
    await fixture.close();
  }
});

test('a page that refuses NEO\'s Bold, Italic and Underline refuses the writer\'s, and the palette\'s, in the same words', async () => {
  const { fixture, page, library } = await pageBeside('<p data-block="b1">The harbour floods.</p>', { librarian: true });
  const ways = { neo: (id) => page.keyboard.press(KEYS[id]), own: () => page.keyboard.press('Alt+q'), row: async (id) => { await openPalette(page); await page.locator(`${PALETTE} .palette-row[data-id="key/${id}"]`).click(); } };
  const as = pageFile(library);
  try {
    const tried = ['bold', 'italic', 'underline'].flatMap((id) => Object.entries(ways).map(([way, act]) => ({ id, way, act })));
    for (const { id, way, act } of tried) {
      await page.evaluate((ownKeys) => { library.ownKeys = ownKeys; window.NeoPalette.readKeys(); document.querySelector('.hoard-pane-marks .hoard-alert')?.replaceChildren(); }, way === 'own' ? { [`key/${id}`]: 'Alt+Q' } : {});
      await selectIn(page, 'harbour');
      await act(id);
      await expect(page.locator(paneAlert), `${id}, ${way}`).toContainText('choose Edit directly');
      expect(await page.locator('.hoard-wiki-page p').first().innerHTML(), `${id}, ${way}`).toBe('The harbour floods.');
    }
    await page.waitForTimeout(1200); // past a save
    expect(pageFile(library)).toBe(as);
  } finally {
    await fixture.close();
  }
});

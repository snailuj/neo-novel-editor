// Rule: with no book open, every note can be searched and every suggestion of the librarian's
// answered from the Notes screen: the plugin's Search and Ripple stand in the list's place, what is
// chosen there opens beside it with the section as it was left, and Esc leads back to it. With a book
// open the same sections are in the pane beside it. (The phone's page: tests/web/search and ripple.)
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { seedBook } from '../support/electron-profile.mjs';
import { contrast, small } from '../support/looks.mjs';
import { EDITOR, LINES, PAGE, VAULT, answers, editAt, launchVault, note, onDisk, openNote, placeButton, showing } from '../support/notes-vault.mjs';
import { run } from '../support/palette.mjs';

const FERRY = 'lore/Coast/Ferry.html';
const STORM = 'lore/Lamp Harbour.html';
const NOTES = {
  ...VAULT,
  // forty notes with the word, so that the results are longer than their place
  ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`lore/Buoys/Buoy ${i + 1}.html`, note(`Buoy ${i + 1}`, `<p>Buoy ${i + 1} marks the shoal.</p>`)])),
  'writing/Shoals.html': note('Shoals', `${'<p>Sand, then more sand.</p>\n'.repeat(60)}<p>The last shoal is under the chapel.</p>`),
  [STORM]: note('Lamp Harbour', '<p>The harbour wall is made of timber.</p>'),
  [FERRY]: note('Ferry', '<p>The ferry is {author="Crispus" date="2026-12-01"~~red~&gt;blue~~}.</p>\n<p>It is {author="Crispus" date="2026-12-01"++very ++}slow.</p>'),
};

const tab = (page, name) => page.locator('#notes-tabs').getByRole('button', { name, exact: true });
const section = (page) => page.locator('#notes-section');
const field = (page) => page.getByRole('combobox', { name: 'Search the library' });
const hits = (page) => page.locator('.hoard-search-hit');
const title = (page) => page.locator(`${PAGE} .hoard-wiki-title`);
const said = (page) => page.locator('.hoard-ripple .hoard-status').first();
/** The sections in the pane beside a book, in their order there. */
const inPane = (page) => page.locator('#side-pane .plugin-side').evaluateAll((all) => all.map((el) => el.dataset.pane));
const menu = (app, command) => app.evaluate(({ BrowserWindow }, command) => {
  BrowserWindow.getAllWindows()[0].webContents.send('menu', { type: 'plugin-command', plugin: 'hoard', command });
}, command);
/** What the system's own message boxes said since. */
const boxes = (app) => app.evaluate(({ dialog }) => {
  globalThis.__boxes = [];
  dialog.showMessageBox = async (...args) => { globalThis.__boxes.push(args.at(-1).message); return { response: 0 }; };
});
const boxesSaid = (app) => app.evaluate(() => globalThis.__boxes);

/** Once Ripple watches the library: a page comes in, its packet is made, and the judge answers it with one change. */
async function proposal({ page, library }, runRipple) {
  await writeFile(path.join(library, 'wiki', 'Long Storm.html'), '<p data-block="d1">The long storm broke the [[Ada Vell]] lamp. Ada keeps the harbour lamp in brass now.</p>');
  await writeFile(path.join(library, '.neo', 'changes.jsonl'), `${JSON.stringify({ version: 1, at: '2026-12-01T12:00:00.000Z', kind: 'page-imported', page: 'wiki/Long Storm.html', src: '/v/Long Storm.md' })}\n`);
  await tab(page, 'Notes').click();
  await runRipple();
  await expect(section(page).locator('.hoard-ripple-jobs li')).toHaveText(['Long Storm']);
  const ripple = (name) => onDisk(library, `.neo/ripple/${name}`);
  const { id } = ripple('rulings.jsonl').trim().split('\n').map((line) => JSON.parse(line)).findLast((line) => line.type === 'job');
  await writeFile(path.join(library, '.neo', 'ripple', 'inbox', `${id}.jsonl`), [
    { kind: 'preflight', model: 'a-model-1', brief_sha256: createHash('sha256').update(ripple('brief.md')).digest('hex'), echo: 'When you are unsure, say nothing about the page: the writer would rather miss a ripple than undo a wrong one.' },
    { kind: 'claim', target: 'Ada Vell', anchor: 'the harbour lamp', text: 'the harbour lamp in brass', reason: 'The lamp was made again.', quote: 'Ada keeps the harbour lamp in brass now' },
  ].map((line) => JSON.stringify(line)).join('\n'));
  await section(page).getByRole('button', { name: 'Run Ripple' }).click();
  await expect(section(page).locator('.hoard-ripple-card')).toHaveCount(1);
}

async function withVault(run, options = {}) {
  const vault = await launchVault({ notes: NOTES, ...options });
  const errors = [];
  vault.page.on('pageerror', (err) => { errors.push(err.message); });
  try {
    await expect(vault.page.locator('#notes-list .hoard-tree-name').first()).toBeVisible();
    await run(vault);
    expect(errors).toEqual([]);
  } finally {
    await vault.fixture.close();
  }
}

test('a word is found in the notes with no book open, and its note opens at it with the results as they were', async () => {
  await withVault(async ({ page }) => {
    await expect(tab(page, 'Notes')).toHaveAttribute('aria-current', 'page');
    await tab(page, 'Search').click();
    await expect(page.locator('#notes-list')).toBeHidden();
    await expect(field(page)).toBeFocused();
    await page.keyboard.type('shoal');
    await expect(hits(page)).toHaveCount(43);
    const hit = hits(page).filter({ hasText: 'under the chapel' });
    await hit.scrollIntoViewIfNeeded();
    const scrolled = await section(page).evaluate((el) => el.scrollTop);
    expect(scrolled).toBeGreaterThan(200);
    await hit.click();
    await expect(title(page)).toHaveText('Shoals');
    await expect(page.locator(LINES).filter({ hasText: 'under the chapel' })).toBeInViewport();
    await expect(hits(page)).toHaveCount(43);
    expect(await section(page).evaluate((el) => el.scrollTop)).toBe(scrolled);
    await expect(section(page).locator('[aria-current="page"]')).toHaveText(await hit.textContent());

    // Esc in the note leads back to the result, and F6 goes on between the two
    await editAt(page, 'under the chapel');
    await page.keyboard.press('Escape');
    await expect(hit).toBeFocused();
    await page.keyboard.press('F6');
    await expect(page.locator(EDITOR)).toBeFocused();
    // a click in the note, as a writer's: the keyboard's way back is the same
    await title(page).click();
    await page.keyboard.press('Escape');
    await expect(hit).toBeFocused();
    // Esc among the results closes nothing
    await page.keyboard.press('Escape');
    await expect(section(page)).toBeVisible();
    await expect(field(page)).toHaveValue('shoal');
    // the note's own row, once the list is back
    await tab(page, 'Notes').click();
    await expect(section(page)).toBeHidden();
    await title(page).click();
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.querySelector('#notes-list').contains(document.activeElement))).toBe(true);
  });
});

test('words typed in a note are in its file though a search result is clicked straight after, another note\'s or a book\'s', async () => {
  await withVault(async ({ library, page }) => {
    await placeButton(page, 'books').click();
    await seedBook(page, '<p>They came past the shoal at noon.</p>');
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await tab(page, 'Search').click();
    await page.keyboard.type('shoal');
    const [chapel, buoy, book] = ['under the chapel', 'Buoy 7 marks', 'past the shoal'].map((words) => hits(page).filter({ hasText: words }));
    await chapel.click();
    await expect(title(page)).toHaveText('Shoals');

    await editAt(page, 'under the chapel');
    await page.keyboard.type(' Typed before a note.');
    await buoy.click();
    await expect(title(page)).toHaveText('Buoy 7');
    await expect.poll(() => onDisk(library, 'writing/Shoals.html')).toContain('under the chapel. Typed before a note.</p>');

    await editAt(page, 'Buoy 7 marks');
    await page.keyboard.type(' Typed before a book.');
    await book.click();
    await expect.poll(() => showing(page)).toBe('book');
    await expect.poll(() => onDisk(library, 'lore/Buoys/Buoy 7.html')).toContain('marks the shoal. Typed before a book.</p>');
  });
});

test('Search Library… on the Notes screen leads to the field, with the words chosen in the note in it', async () => {
  await withVault(async ({ app, page }) => {
    await openNote(page, 'Shoals', 'Writing');
    await run(page, 'Search Library…');
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue('');
    await expect(tab(page, 'Search')).toHaveAttribute('aria-current', 'page');
    // from the palette and from the menu, and over the words of the search before
    const word = page.locator(`${EDITOR} .cm-line`, { hasText: 'under the chapel' });
    for (const [ask, chosen] of [[() => run(page, 'Search Library…'), 'chapel'], [() => menu(app, 'search-library'), 'shoal']]) {
      await word.scrollIntoViewIfNeeded();
      const at = await word.evaluate((el, chosen) => {
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
        const range = document.createRange();
        range.setStart(text, text.data.indexOf(chosen) + 1);
        range.setEnd(text, text.data.indexOf(chosen) + 2);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }, chosen);
      await page.mouse.dblclick(at.x, at.y);
      await ask();
      await expect(field(page)).toHaveValue(chosen);
      await expect(field(page)).toBeFocused();
      await expect(hits(page).filter({ hasText: 'under the chapel' })).toHaveCount(1);
    }
    // from the list as well, where no words are chosen: those of the last search wait to be typed over
    await tab(page, 'Notes').click();
    await run(page, 'Search Library…');
    await expect(field(page)).toHaveValue('shoal');
    expect(await field(page).evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('shoal');
  });
});

test('Search Library… on the shelf turns to the notes and searches there', async () => {
  await withVault(async ({ app, page }) => {
    await placeButton(page, 'books').click();
    await expect.poll(() => showing(page)).toBe('books');
    await menu(app, 'search-library');
    await expect.poll(() => showing(page)).toBe('notes');
    await expect(field(page)).toBeFocused();
    await page.keyboard.type('chapel');
    await expect(hits(page)).toHaveCount(1);
  });
});

test('a note\'s suggestions are found and answered with no book open, and Esc leads back to its row', async () => {
  await withVault(async ({ library, page }) => {
    await tab(page, 'Ripple').click();
    const row = section(page).getByRole('button', { name: /^Ferry, 2 suggestions/ });
    await row.click();
    await expect(title(page)).toHaveText('Ferry');
    await expect(row).toHaveAttribute('aria-current', 'page');
    await page.locator('.hoard-typed-card').first().getByRole('button', { name: /^Accept/ }).click();
    await expect.poll(() => onDisk(library, FERRY)).toContain('<p>The ferry is blue.</p>');
    const now = section(page).getByRole('button', { name: /^Ferry, 1 suggestion,/ });
    await expect(now).toHaveAttribute('aria-current', 'page');
    await page.locator('.hoard-typed-card').first().getByRole('button', { name: /^Decline/ }).click();
    await expect.poll(() => onDisk(library, FERRY)).toContain('<p>It is slow.</p>');
    await expect(now).toHaveCount(0);
    // its row is gone, and the keyboard still goes back to the section it was in
    await title(page).click();
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.querySelector('#notes-section').contains(document.activeElement))).toBe(true);
  });
});

test('Run Ripple on the Notes screen shows its section and says there what it did, and a proposal is answered there', async () => {
  await withVault(async (vault) => {
    const { app, page, library } = vault;
    await boxes(app);
    await menu(app, 'run-ripple');
    await expect(section(page).locator('.hoard-ripple')).toBeVisible();
    await expect(said(page)).toContainText('watching the library');
    expect(await boxesSaid(app)).toEqual([]);

    await proposal(vault, () => run(page, 'Run Ripple'));
    const card = section(page).locator('.hoard-ripple-card');
    await expect(card).toHaveCount(1);
    await expect(said(page)).toContainText('1 proposal for you to rule on in the Ripple section');
    // what can be done to it shows without the pointer over it
    await page.mouse.move(900, 500);
    await expect(card.locator('.s-actions')).toHaveCSS('opacity', '1');
    await card.getByRole('button', { name: 'Apply' }).click();
    await expect(said(page)).toContainText('waits on Ada Vell as a suggestion');
    await expect(card).toHaveCount(0);
    await tab(page, 'Notes').click();
    await openNote(page, 'Ada Vell', 'Wiki');
    await page.locator(PAGE).getByRole('button', { name: /^Accept/ }).click();
    await expect.poll(() => onDisk(library, 'wiki/Ada Vell.html')).toContain('the harbour lamp in brass');
    expect(await boxesSaid(app)).toEqual([]);

    // on the shelf there is nowhere else to say it
    await placeButton(page, 'books').click();
    await menu(app, 'run-ripple');
    await expect.poll(() => boxesSaid(app)).toEqual(['Nothing new for ripple.']);
    expect(await showing(page)).toBe('books');
  });
});

test('a book open has the sections beside it, where they work as before, and a result in a book opens it', async () => {
  await withVault(async ({ app, page }) => {
    await placeButton(page, 'books').click();
    await seedBook(page, '<p>They came past the shoal at noon.</p>');
    const order = await inPane(page);
    expect(order).toEqual(expect.arrayContaining(['search', 'ripple']));
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await tab(page, 'Search').click();
    expect(await inPane(page)).toEqual(order.filter((id) => id !== 'search'));
    await expect(field(page)).toBeFocused();
    await page.keyboard.type('past the shoal');
    await hits(page).click();
    await expect.poll(() => showing(page)).toBe('book');
    await expect.poll(() => page.evaluate(() => String(getSelection()))).toBe('past the shoal');
    expect(await inPane(page)).toEqual(order);

    // the words chosen in the chapter are searched for in the pane beside it
    await menu(app, 'search-library');
    await expect(page.locator('#side-pane').getByRole('combobox', { name: 'Search the library' })).toBeFocused();
    await expect(field(page)).toHaveValue('past the shoal');
    await field(page).fill('chapel');
    await hits(page).filter({ hasText: 'under the chapel' }).click();
    await expect(page.locator('#split-column .hoard-wiki-title')).toHaveText('Shoals');
    await expect(page.locator('#side-pane .plugin-side [aria-current]')).toHaveCount(0);
    await field(page).fill('');
    await expect(page.locator('.hoard-search .hoard-status')).toContainText('Type words');
    await expect(page.getByRole('combobox', { name: 'Where to search' }).getByRole('option')).toHaveText(['Everything', 'Pages', 'This Book']);
    await menu(app, 'run-ripple');
    await expect(page.locator('#side-pane .hoard-ripple .hoard-status').first()).toContainText('watching the library');

    // and the notes are the list again, with the bar saying so
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await expect(page.locator('#notes-list')).toBeVisible();
    await expect(tab(page, 'Notes')).toHaveAttribute('aria-current', 'page');
    // This Book is no place to search now, words or none
    await run(page, 'Search Library…');
    await expect(page.getByRole('combobox', { name: 'Where to search' }).getByRole('option')).toHaveText(['Everything', 'Pages']);
  });
});

test('Tab goes through the section, the bar and on to the note, and back', async () => {
  await withVault(async ({ page }) => {
    await openNote(page, 'Lamp Harbour', 'Lore');
    await tab(page, 'Search').click();
    await page.keyboard.type('chapel');
    await expect(hits(page)).toHaveCount(1);
    const at = () => page.evaluate(() => {
      const el = document.activeElement;
      return el.closest('#notes-tabs') ? el.textContent : el.closest('#notes-page') ? 'note' : el.id || el.className;
    });
    const stops = [];
    for (let n = 0; n < 12 && stops.at(-1) !== 'note'; n++) { stops.push(await at()); await page.keyboard.press('Tab'); if (await at() === 'note') stops.push('note'); }
    // the sync mark is there when there is something to say of the library's history
    expect(stops.filter((stop) => stop !== 'sync-mark-notes')).toEqual(['hoard-search-field', 'hoard-search-property', 'hoard-search-scope', 'hoard-search-hit', 'Notes', 'Tags', 'Search', 'Ripple', 'notes-edge', 'note']);
    await page.keyboard.press('Shift+Tab');
    expect(await at()).toBe('notes-edge');
  });
});

/** The list's side as drawn: what sticks out of it, what lies over what, and what does not start under NEO's name. */
const shape = (page) => page.evaluate(() => {
  const box = (el) => el.getBoundingClientRect();
  const side = box(document.getElementById('notes-left'));
  const place = document.getElementById('notes-section');
  const rtl = document.documentElement.dir === 'rtl';
  const start = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return rtl ? side.right - range.getBoundingClientRect().right : range.getBoundingClientRect().left - side.left;
  };
  const name = start(document.querySelector('#notes-top h1'));
  const bar = [...document.querySelectorAll('#notes-tabs button')];
  const [foot, tabs] = ['notes-foot', 'notes-tabs'].map((id) => box(document.getElementById(id)));
  return {
    sideways: ['notes-section', 'notes-tabs'].filter((id) => { const el = document.getElementById(id); return el.scrollWidth > el.clientWidth; }),
    out: [...bar, ...place.querySelectorAll('button, input, select')].filter((el) => el.checkVisibility())
      .filter((el) => box(el).left < side.left - 1 || box(el).right > side.right + 1).map((el) => el.textContent || el.id),
    over: [box(place).bottom > foot.top + 1, foot.bottom > tabs.top + 1, tabs.bottom > innerHeight + 1],
    start: [place.querySelector('.plugin-side-title'), ...place.querySelectorAll('h4, .hoard-search-where, .hoard-typed-note-title'), bar[0]].filter((el) => el?.checkVisibility())
      .map((el) => Math.abs(start(el) - name)).filter((off) => off > 2),
  };
});

const LOOKS = {
  night: {},
  'paper, whose panes stay dark': { library: { pageTheme: 'paper' } },
  light: { library: { pageTheme: 'light' } },
  'the narrowest list': { list: 300 },
  'at Interface size 1.5 in a narrow window': { library: { uiZoom: 1.5 }, size: [1000, 800] },
  'twice the size': { library: { uiZoom: 2 }, size: [1000, 800] },
  'right to left': { rtl: true },
};
for (const [name, { library, list, size = [1280, 800], rtl }] of Object.entries(LOOKS)) {
  test(`the bar and both sections can be read and hit, and line up under NEO's name: ${name}`, async () => {
    await withVault(async (vault) => {
      const { app, page } = vault;
      await app.evaluate(({ BrowserWindow }, [w, h]) => { BrowserWindow.getAllWindows()[0].setContentSize(w, h); }, size);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(size[0]);
      if (rtl) await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
      if (list) {
        await page.locator('#notes-edge').focus();
        await page.keyboard.press('Home');
        await expect(page.locator('#notes-edge')).toHaveAttribute('aria-valuenow', String(list));
      }
      const look = async (what, least) => {
        await page.mouse.move(size[0] - 5, 5);
        for (const [root, some] of [['#notes-section', least], ['#notes-tabs', 3]]) {
          const { faint, seen } = await contrast(page, root);
          expect(faint, what).toEqual([]);
          expect(seen, what).toBeGreaterThanOrEqual(some);
          expect(await small(page, root), what).toEqual([]);
        }
        expect(await shape(page), what).toEqual({ sideways: [], out: [], over: [false, false, false], start: [] });
      };
      await tab(page, 'Search').click();
      await page.keyboard.type('chapel');
      await hits(page).click();
      await expect(section(page).locator('[aria-current="page"]')).toHaveCount(1);
      await look('Search', 6);
      await tab(page, 'Ripple').click();
      await section(page).getByRole('button', { name: 'Run Ripple' }).click();
      await expect(said(page)).toContainText('watching the library');
      await proposal(vault, async () => { await tab(page, 'Ripple').click(); await section(page).getByRole('button', { name: 'Run Ripple' }).click(); });
      await section(page).getByRole('button', { name: /^Ferry/ }).click();
      await expect(section(page).locator('[aria-current="page"]')).toHaveCount(1);
      await look('Ripple', 12);
      // why it has nothing to show can be read too
      await answers(app, { 'ripple.overview': 'fail', 'pages.typed': 'fail' });
      await tab(page, 'Ripple').click();
      await expect(section(page).getByRole('alert').first()).toContainText('the disk could not be reached');
      expect((await contrast(page, '#notes-section')).faint, 'not read').toEqual([]);
    }, { library });
  });
}

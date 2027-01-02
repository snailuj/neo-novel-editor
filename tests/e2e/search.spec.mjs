import { test, expect } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launchProfile, seedBook } from '../support/electron-profile.mjs';
import { contrast, small } from '../support/looks.mjs';
import { answers, holding, launchVault, note, PAGE, placeButton, release } from '../support/notes-vault.mjs';

// Rules: Plugins > Search Library… opens a Search section beside the book with the focus
// in its field; a phrase is found in the library's wiki and sources pages, in the open
// book (as it stands on the page) and in other books, in groups, the Wiki pages first
// and then the Sources pages; a page result shows that page in the page column with its
// words marked, the book's caret left where it was; a result in the open book selects its words; one in another book opens
// it at the words; the pages scope keeps a search to the page folders; nothing found says
// where it looked; and a property filter finds a page by its head and leaves the books out,
// while on This Book the same letters are words.
//
// The names and values of properties are offered in the field (search/offers-list.ts). Rules:
// - A-Filter-Needs-No-Name-By-Heart: from letters of a name, or from the By property button, to the
//   notes that hold a value, by keys alone and by the pointer alone; the other words stay;
// - Words-Keep-Their-Keys: words that begin as a name does open no list, and Enter and Down do
//   with them what they do with any;
// - Closing-Comes-First: Esc closes the list and nothing else; what it did before comes next;
// - A-List-Goes-With-The-Keyboard: Tab, a press elsewhere and This Book close it, for good;
// - Search-Needs-No-Lists: lists that come late, fail or never come leave the search as it was;
// - Everything-Offered-Can-Be-Read-And-Hit, in each theme and size, beside a book and over the list.
// SEARCH_SHOTS=<folder> takes the pictures.

async function profileWithPages() {
  const profile = await mkdtemp(path.join(tmpdir(), 'neo-test-'));
  const library = path.join(profile, 'documents', 'NEO Library');
  await mkdir(path.join(library, 'wiki'), { recursive: true });
  await mkdir(path.join(library, 'sources', 'Logs'), { recursive: true });
  await writeFile(path.join(library, 'library.json'), JSON.stringify({
    firstRunDone: true, authorName: 'Test author', penNames: [], pageTheme: 'night', outlineView: 'list',
    hintShown: true, shelves: [{ id: 'shelf-1', name: 'Synthetic shelf', bookIds: [] }],
  }));
  await writeFile(path.join(library, 'wiki', 'Harbour.html'), '<p>The old harbour wall faces east.</p>');
  await writeFile(path.join(library, 'sources', 'Logs', 'Dock.html'), '<p>Nothing.</p><p>A harbour log.</p>');
  return profile;
}

async function menu(app, label) {
  await app.evaluate(({ Menu }, label) => {
    const find = (items) => items.flatMap((item) => [item, ...(item.submenu ? find(item.submenu.items) : [])]);
    const item = find(Menu.getApplicationMenu().items).find((i) => i.label === label);
    if (!item) throw new Error(`no ${label} in the menu`);
    item.click();
  }, label);
}

const groups = (pane) => pane.locator('.hoard-search-book').allTextContents();

test('a phrase is found in the pages, the open book and other books, and each result goes where it says', async () => {
  const profile = await profileWithPages();
  const fixture = await launchProfile(profile);
  try {
    const { app, page } = fixture;
    await page.waitForFunction(() => !!window.hoard);
    const other = await seedBook(page, '<p>A gull on the harbour rail.</p><p>Second line.</p>', { title: 'Other book' });
    // the other book remembers the caret elsewhere, which it goes back to as it opens
    await page.evaluate(async () => {
      const p = document.querySelectorAll('.chapter-body p')[1];
      p.closest('.chapter-body').focus();
      const range = document.createRange();
      range.setStart(p.firstChild, 3);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await backToShelf();
    });
    const novel = await seedBook(page, '<p>Meet me at noon.</p>', { title: 'Novel' });
    // words on the page the file may not hold yet: the open book is searched as it stands
    await page.evaluate(() => {
      const p = document.querySelector('.chapter-body p');
      p.textContent = 'Meet me at the harbour at noon.';
    });

    await menu(app, 'Search Library…');
    const pane = page.locator('.hoard-search');
    await expect(pane).toBeVisible();
    await expect(pane.locator('.hoard-search-field')).toBeFocused();
    await page.keyboard.type('Harbour');
    await expect.poll(() => groups(pane)).toEqual(['Wiki · 2', 'Sources · 1', 'Novel (open) · 1', 'Other book · 1']);
    await expect(pane.locator('.hoard-status')).toHaveText('5 matches in 4 groups.');
    await expect(pane.locator('.hoard-search-hit').first()).toContainText('Harbour (title)');

    // a page result shows that page in the page column with its words marked; the writer stays put
    const caret = await page.evaluate(() => captureCaret());
    await pane.locator('.hoard-search-group').nth(1).locator('.hoard-search-hit').click();
    await expect(page.locator('#split-column .hoard-wiki-title')).toHaveText('Dock');
    expect(await page.evaluate(() => window.hoard.wiki.pane.currentPage())).toBe('sources/Logs/Dock.html');
    await expect.poll(() => page.evaluate(() => [...(CSS.highlights.get('hoard-wiki-found') ?? [])].map((r) => r.toString()))).toEqual(['harbour']);
    expect(await page.evaluate(() => [book.id, captureCaret()])).toEqual([novel, caret]);

    // a result in the open book selects its words
    await pane.locator('.hoard-search-group').nth(2).locator('.hoard-search-hit').click();
    expect(await page.evaluate(() => [book.id, getSelection().toString()])).toEqual([novel, 'harbour']);

    // one in another book opens it at the words
    await pane.locator('.hoard-search-group').nth(3).locator('.hoard-search-hit').click();
    await expect.poll(() => page.evaluate(() => book && book.id)).toBe(other);
    await expect.poll(() => page.evaluate(() => getSelection().toString())).toBe('harbour');

    // the pages scope keeps a search to the two page folders; nothing found says where it looked
    await menu(app, 'Search Library…');
    await pane.locator('.hoard-search-scope').selectOption('pages');
    await expect.poll(() => groups(pane)).toEqual(['Wiki · 2', 'Sources · 1']);
    await pane.locator('.hoard-search-field').fill('kraken');
    await expect(pane.locator('.hoard-status')).toHaveText('Nothing in your pages has “kraken”.');
    await expect(pane.locator('.hoard-search-hit')).toHaveCount(0);

    // Enter goes to the first result
    await pane.locator('.hoard-search-scope').selectOption('book');
    await pane.locator('.hoard-search-field').fill('gull');
    await pane.locator('.hoard-search-field').press('Enter');
    await expect.poll(() => page.evaluate(() => getSelection().toString())).toBe('gull');
  } finally {
    await fixture.close();
  }
});

test('a property filter finds a note beside a book, and leaves the books out, the open one too', async () => {
  const profile = await profileWithPages();
  await writeFile(path.join(profile, 'documents', 'NEO Library', 'wiki', 'Quay.html'),
    '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Quay</title>\n<meta name="draft_status" content="revising">\n</head>\n<body>\n<p>Stone steps.</p>\n</body>\n</html>\n');
  const fixture = await launchProfile(profile);
  try {
    const { app, page } = fixture;
    await page.waitForFunction(() => !!window.hoard);
    // the book holds the filter's own letters, which a filter does not look for
    const novel = await seedBook(page, '<p>Set draft_status:revising on it.</p>', { title: 'Novel' });
    await menu(app, 'Search Library…');
    const pane = page.locator('.hoard-search');
    await expect(pane.locator('.hoard-status')).toHaveText('Type words, or a property such as draft_status:revising.');
    await page.keyboard.type('draft_status:revising');
    await expect.poll(() => groups(pane)).toEqual(['Wiki · 1']);
    await expect(pane.locator('.hoard-status')).toHaveText('1 match in 1 group. Books have no properties, so only notes were searched.');
    await expect(pane.locator('.hoard-search-hit .hoard-search-words')).toHaveText('draft status: revising');
    await pane.locator('.hoard-search-hit').click();
    await expect(page.locator('#split-column .hoard-wiki-title')).toHaveText('Quay');
    expect(await page.evaluate(() => book.id)).toBe(novel);

    // on this book nothing has properties, so what was typed is words, which the book has
    await pane.locator('.hoard-search-scope').selectOption('book');
    await expect.poll(() => groups(pane)).toEqual(['Novel (open) · 1']);
    await pane.locator('.hoard-search-field').fill('draft_status:downdraft');
    await expect(pane.locator('.hoard-status')).toHaveText('Nothing in this book has “draft_status:downdraft”. Only notes have properties. Choose Pages or Everything to search them.');
    await expect(pane.locator('.hoard-search-hit')).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

// ---- the names and values offered ----------------------------------------------------

const headed = (title, body, properties) => note(title, body).replace('<body>',
  `${properties.map(([name, content]) => `<meta name="${name}" content="${content}">`).join('\n')}\n<body>`);
const SHELF = {
  'lore/Ferry.html': headed('Ferry', '<p>The ferry is slow, a rough draft of a boat.</p>', [['type', 'lore'], ['draft_status', 'revising'], ['tags', 'harbour'], ['tags', 'boats']]),
  'lore/Lamp Harbour.html': headed('Lamp Harbour', '<p>A wall made of timber.</p>', [['type', 'lore'], ['draft_status', 'revising'], ['tags', 'harbour']]),
  'writing/Dusk.html': headed('Dusk', '<p>The tide was out.</p>', [['type', 'writing'], ['draft_status', 'published'], ['tags', 'slow tide']]),
  'inbox/Rope.html': note('Rope', '<p>Rope remembers the last knot.</p>'),
};
const searched = (page) => page.getByRole('combobox', { name: 'Search the library' });
const byProperty = (page) => page.getByRole('button', { name: 'By property' });
const hint = (page, name) => page.getByRole('group', { name: 'Search by' }).getByRole('button', { name, exact: true });
const offers = (page) => page.locator('#hoard-search-offers');
const offered = (page) => offers(page).getByRole('option').allInnerTexts().then((all) => all.map((text) => text.replace(/\s+/g, ' ').trim()));
const lit = (page) => page.evaluate(() => {
  const row = document.getElementById(document.activeElement.getAttribute('aria-activedescendant') ?? '');
  return row && row.getAttribute('aria-selected') === 'true' ? row.firstChild.textContent : null;
});
const found = (page) => page.locator('.hoard-search-hit .hoard-search-where').allTextContents();
const status = (page) => page.locator('.hoard-search > .hoard-status');

const axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const axe = async (page) => {
  await page.evaluate(axeSource);
  return page.evaluate(async () => (await window.axe.run({ include: [['.hoard-search-form']] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`));
};
/** The Search section over the list of the Notes screen. */
async function toSearch(page) {
  await placeButton(page, 'notes').click();
  await page.locator('#notes-tabs').getByRole('button', { name: 'Search', exact: true }).click();
  await expect(searched(page)).toBeFocused();
}
/** The Search section beside a book. */
async function besideBook({ app, page }) {
  await seedBook(page, '<p>A draft of the harbour.</p>', { title: 'Novel' });
  await menu(app, 'Search Library…');
  await expect(searched(page)).toBeFocused();
}
async function withShelf(run, options = {}) {
  const vault = await launchVault({ notes: SHELF, ...options });
  const said = [];
  vault.page.on('pageerror', (e) => said.push(String(e)));
  try {
    await run(vault);
    expect(said).toEqual([]);
  } finally {
    await vault.close();
  }
}

test('letters of a name lead by keys alone to its values and to the notes that hold one', async () => {
  await withShelf(async ({ page }) => {
    await toSearch(page);
    await page.keyboard.type('dra');
    await expect(hint(page, 'draft_status:')).toBeVisible();
    await expect(offers(page)).toBeHidden();
    await page.keyboard.press('Tab');
    await expect(hint(page, 'draft_status:')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(searched(page)).toBeFocused();
    await expect(searched(page)).toHaveValue('draft_status:');
    await expect(searched(page)).toHaveAttribute('aria-expanded', 'true');
    expect((await offered(page)).slice(0, 3)).toEqual(['revising 2 notes', 'published 1 note', 'pantsing no notes yet']);
    // nothing is searched for while the value is being chosen, and nothing is lit until an arrow lights it
    await page.waitForTimeout(400);
    await expect(status(page)).not.toContainText('No note matches');
    expect(await lit(page)).toBeNull();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    expect(await lit(page)).toBe('published');
    await page.keyboard.press('ArrowUp');
    expect(await lit(page)).toBe('revising');
    // letters narrow the list, and what is lit stays lit
    await page.keyboard.type('re');
    await expect.poll(() => offered(page)).toEqual(['revising 2 notes', 'revised no notes yet']);
    await expect(offers(page).locator('u')).toHaveText(['re', 're']);
    expect(await lit(page)).toBe('revising');
    await page.keyboard.press('Enter');
    await expect(searched(page)).toHaveValue('draft_status:revising');
    await expect(offers(page)).toBeHidden();
    await expect.poll(() => found(page)).toEqual(['Ferry', 'Lamp Harbour']);
    // what was put in comes out again as typing does
    await page.keyboard.press('ControlOrMeta+z');
    await expect(searched(page)).toHaveValue('draft_status:re');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(searched(page)).toHaveValue('draft_status:revising');
    await expect.poll(() => found(page)).toEqual(['Ferry', 'Lamp Harbour']);
    await page.keyboard.press('Enter');
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Ferry');
  });
});

test('By property leads by the pointer alone to a value, and leaves the words beside it as they were', async () => {
  await withShelf(async ({ page }) => {
    await toSearch(page);
    await page.keyboard.type('the');
    await byProperty(page).click();
    await expect(searched(page)).toBeFocused();
    await expect(byProperty(page)).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(async () => (await offers(page).getByRole('option').locator('span').allTextContents())).toEqual([
      'aliases', 'created', 'draft_status', 'format', 'modified', 'pipeline.date', 'pipeline.state', 'pipeline.venue', 'project',
      'provenance.author', 'provenance.published', 'provenance.url', 'role', 'setting', 'stage', 'tags', 'topics', 'type', 'wg-daily-word-goal', 'wg-word-goal',
    ]);
    await offers(page).getByRole('option', { name: 'tags' }).click();
    await expect(searched(page)).toHaveValue('the tags:');
    await expect.poll(() => offered(page)).toEqual(['harbour 2 notes', 'boats 1 note', 'slow tide 1 note']);
    // the second click of a double one is no press on what has come under the pointer
    await offers(page).getByRole('option', { name: 'slow tide' }).dblclick();
    await expect(searched(page)).toHaveValue('the tags:"slow tide"');
    await expect(searched(page)).toBeFocused();
    await expect(offers(page)).toBeHidden();
    await expect.poll(() => found(page)).toEqual(['Dusk']);

    // the button closes what it opened, and a filter in the middle is changed where it stands
    await byProperty(page).click();
    await expect(offers(page)).toBeVisible();
    await byProperty(page).click();
    await expect(offers(page)).toBeHidden();
    await searched(page).fill('-tags:har ferry');
    await searched(page).evaluate((el) => { el.setSelectionRange(9, 9); });
    await page.keyboard.type('b');
    await expect.poll(() => offered(page)).toEqual(['harbour 2 notes']);
    await offers(page).getByRole('option').click();
    await expect(searched(page)).toHaveValue('-tags:harbour ferry');
  });
});

test('By property lists every name, more than a list of values shows, and an arrow goes to the last of them', async () => {
  const marks = Array.from({ length: 60 }, (_, i) => [`mark_${String(i).padStart(2, '0')}`, 'x']);
  const notes = {
    'lore/Buoy.html': headed('Buoy', '<p>Red.</p>', marks),
    'lore/Beacon.html': headed('Beacon', '<p>Green.</p>', [['zebra', 'x']]),
    'lore/Bollard.html': headed('Bollard', '<p>Iron.</p>', [['zebra', 'x']]),
  };
  await withShelf(async ({ page }) => {
    await toSearch(page);
    await byProperty(page).click();
    await expect(offers(page).getByRole('option', { name: 'zebra', exact: true })).toBeAttached();
    expect(await offers(page).getByRole('option').count()).toBeGreaterThan(61);
    await expect(page.locator('.hoard-search-note')).toHaveText('');
    await page.keyboard.press('ArrowUp');
    expect(await lit(page)).toBe('zebra');
  }, { notes });
});

test('words that begin as a name does open no list, and Down and Enter do what they do with any', async () => {
  await withShelf(async ({ page }) => {
    await toSearch(page);
    await page.evaluate(() => {
      globalThis.__lists = 0;
      const tray = document.querySelector('.hoard-search-tray');
      new MutationObserver(() => { if (!tray.hidden) globalThis.__lists += 1; }).observe(tray, { attributes: true });
    });
    for (const last of ['ArrowDown', 'Enter']) {
      await searched(page).fill('');
      await page.keyboard.type('rough draft', { delay: 40 });
      await expect(hint(page, 'draft_status:')).toBeVisible();
      await expect.poll(() => found(page)).toEqual(['Ferry']);
      expect(await searched(page).getAttribute('aria-activedescendant')).toBeNull();
      await page.keyboard.press(last);
      if (last === 'ArrowDown') await expect(page.locator('.hoard-search-hit')).toBeFocused();
    }
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Ferry');
    // a word with no name in it has no hint
    await searched(page).fill('timber');
    await expect.poll(() => found(page)).toEqual(['Lamp Harbour']);
    await expect(page.locator('.hoard-search-hint')).toHaveCount(0);
    expect(await page.evaluate(() => globalThis.__lists)).toBe(0);
    // nor does a list that is open take Enter while none of its rows is lit
    await searched(page).fill('');
    await page.keyboard.type('tags:slow');
    await expect.poll(() => offered(page)).toEqual(['slow tide 1 note']);
    await page.keyboard.press('Enter');
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Dusk');
    await expect(offers(page)).toBeHidden();
  });
});

test('Esc closes the list and leaves the words, and only then goes where it went', async () => {
  await withShelf(async ({ app, page }) => {
    await toSearch(page);
    await page.keyboard.type('tags:');
    await expect(offers(page)).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(offers(page)).toBeHidden();
    await expect(searched(page)).toBeFocused();
    await expect(searched(page)).toHaveValue('tags:');
    expect(await searched(page).getAttribute('aria-activedescendant')).toBeNull();
    // no value is being chosen any more, so what is typed is searched for as it stands
    await expect(status(page)).toContainText('“tags:”');
    // more letters ask again
    await page.keyboard.type('sl');
    await expect.poll(() => offered(page)).toEqual(['slow tide 1 note']);

    await besideBook({ app, page });
    await searched(page).fill('');
    await page.keyboard.type('tags:');
    await expect(offers(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(offers(page)).toBeHidden();
    await expect(searched(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => !!document.activeElement.closest('.chapter-body'))).toBe(true);
  });
});

test('Tab takes a row that is lit and else moves on, and the list goes with the keyboard and with This Book', async () => {
  await withShelf(async (vault) => {
    const { page } = vault;
    await besideBook(vault);
    await page.keyboard.type('tags:');
    await expect(offers(page)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(byProperty(page)).toBeFocused();
    await expect(offers(page)).toBeHidden();
    await expect(searched(page)).toHaveValue('tags:');
    await page.keyboard.press('Shift+Tab');
    await expect(searched(page)).toBeFocused();
    await searched(page).fill('');
    await page.keyboard.type('tags:');
    await expect(offers(page)).toBeVisible();
    await page.keyboard.press('ArrowUp');
    expect(await lit(page)).toBe('slow tide');
    await page.keyboard.press('Tab');
    await expect(searched(page)).toHaveValue('tags:"slow tide"');
    await expect(searched(page)).toBeFocused();

    // a press on something else
    await searched(page).fill('tags:');
    await expect(offers(page)).toBeVisible();
    await page.locator('.hoard-search-scope').focus();
    await expect(offers(page)).toBeHidden();
    // on This Book the same letters are words, so neither the button nor a list is there
    await page.locator('.hoard-search-scope').selectOption('book');
    await expect(byProperty(page)).toBeHidden();
    await searched(page).fill('');
    await page.keyboard.type('draft_status:re');
    await expect(status(page)).toContainText('Only notes have properties');
    await expect(offers(page)).toBeHidden();
    await page.locator('.hoard-search-scope').selectOption('all');
    await expect(byProperty(page)).toBeVisible();
  });
});

test('lists that come late open nothing that was left, and a list that fails leaves the search as it was', async () => {
  await withShelf(async ({ app, page }) => {
    await toSearch(page);
    await answers(app, { 'pages.properties': 'hold' });
    await page.keyboard.type('tags:');
    await page.locator('.hoard-search-scope').focus();
    await release(app);
    await page.waitForTimeout(200);
    await expect(offers(page)).toBeHidden();
    await expect(page.locator('.hoard-search-tray')).toBeHidden();

    // what was read then is offered at once, and what is read now when it comes
    await searched(page).fill('');
    await page.keyboard.type('tags:');
    await expect(offers(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await release(app);
    await page.waitForTimeout(200);
    await expect(offers(page)).toBeHidden();
    await expect(searched(page)).toBeFocused();
    await page.locator('.hoard-search-scope').focus();

    await answers(app, { 'pages.properties': 'fail' });
    const logged = [];
    page.on('console', (m) => { if (m.type() === 'warning') logged.push(m.text()); });
    await searched(page).fill('');
    await page.keyboard.type('timber');
    await expect.poll(() => found(page)).toEqual(['Lamp Harbour']);
    await expect.poll(() => logged.filter((text) => text.includes('were not read')).length).toBe(1);
    await expect(page.getByRole('alert').filter({ visible: true })).toHaveCount(0);
    await searched(page).fill('draft_status:published');
    await expect.poll(() => found(page)).toEqual(['Dusk']);
  });
});

test('what is found stays by what is typed: nothing old shows while a value is chosen, and once that is over it is searched for', async () => {
  await withShelf(async ({ app, page, library }) => {
    await toSearch(page);
    const afresh = async (typed) => {
      await searched(page).fill('timber');
      await expect.poll(() => found(page)).toEqual(['Lamp Harbour']);
      await searched(page).selectText();
      await page.keyboard.type(typed);
      await expect(page.locator('.hoard-search-tray')).toBeVisible();
      await expect.poll(() => found(page)).toEqual([]);
    };
    // a name whose values are not listed: Down has no old result to go to
    await afresh('created:');
    await expect(page.locator('.hoard-search-note')).toHaveText('Type a value for created.');
    await page.keyboard.press('ArrowDown');
    await expect(searched(page)).toBeFocused();
    // where the same text has been searched for, its results stay, and so does the keyboard on one
    await writeFile(path.join(library, 'inbox', 'Log.html'), note('Log', '<p>Each page says created: and a day.</p>'));
    await page.keyboard.press('Escape');
    await expect.poll(async () => { await searched(page).press('Enter'); return found(page); }).toEqual(['Log']);
    await byProperty(page).click();
    await expect(page.locator('.hoard-search-note')).toHaveText('Type a value for created.');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.hoard-search-tray')).toBeHidden();
    await page.waitForTimeout(600);
    await expect(page.locator('.hoard-search-hit')).toBeFocused();
    // the list goes with no letter typed: by the caret, a selection, a key, and an answer without the name
    for (const leave of ['Home', 'Shift+ArrowLeft', 'ControlOrMeta+a', 'Escape']) {
      await afresh('ferry tags:');
      await page.keyboard.press(leave);
      await expect(page.locator('.hoard-search-tray'), leave).toBeHidden();
      await expect(status(page), leave).toHaveText('Nothing in the library has “ferry tags:”.');
    }
    await app.evaluate(({ ipcMain }) => {
      const real = ipcMain._invokeHandlers.get('plugin:invoke');
      ipcMain._invokeHandlers.set('plugin:invoke', async (e, id, channel, payload) => {
        if (channel !== 'pages.properties') return real(e, id, channel, payload);
        await new Promise((resolve) => { globalThis.__answer = resolve; });
        return { result: { keys: ['stage'], fixed: {}, used: {} } };
      });
    });
    await page.locator('.hoard-search-scope').focus();
    await searched(page).focus();
    await afresh('ferry tags:');
    await app.evaluate(() => { globalThis.__answer(); });
    await expect(page.locator('.hoard-search-tray')).toBeHidden();
    await expect(status(page)).toHaveText('Nothing in the library has “ferry tags:”.');
  });
});

test('a writer who asks for the properties is told what became of them, and can ask again', async () => {
  await withShelf(async ({ app, page }) => {
    await toSearch(page);
    await answers(app, { 'pages.properties': 'hold' });
    await byProperty(page).click();
    const said = page.locator('.hoard-search-note');
    await expect(said).toHaveText('Looking up the properties of your notes…');
    // pressed again it closes, and a third time it waits for the same answer
    await byProperty(page).click();
    await expect(said).toBeHidden();
    await byProperty(page).click();
    await expect(said).toHaveText('Looking up the properties of your notes…');
    expect(await holding(app)).toBe(1);
    await expect(said).toHaveAttribute('role', 'alert', { timeout: 8000 });
    await expect(said).toContainText('Press By property to try again');
    expect(await axe(page)).toEqual([]);
    expect((await contrast(page, '.hoard-search-form')).faint).toEqual([]);
    await expect.poll(() => cut(page)).toEqual({ ...WHOLE, covered: null });
    // whoever types on is not kept from what the words find
    await answers(app, { 'pages.properties': 'fail' });
    await page.keyboard.type('timber');
    await expect.poll(() => found(page)).toEqual(['Lamp Harbour']);
    await expect(page.locator('.hoard-search-tray')).toBeHidden();
    await searched(page).fill('');
    await byProperty(page).click();
    await expect(said).toHaveAttribute('role', 'alert');
    await byProperty(page).click();
    await expect(page.locator('.hoard-search-tray')).toBeHidden();
    await answers(app, {});
    await byProperty(page).click();
    await expect.poll(async () => (await offered(page)).slice(0, 2)).toEqual(['aliases', 'created']);
    // a name with no values listed says what is to be typed
    await offers(page).getByRole('option', { name: 'created' }).click();
    await expect(said).toHaveText('Type a value for created.');

    await app.evaluate(({ ipcMain }) => {
      const real = globalThis.__real;
      ipcMain._invokeHandlers.set('plugin:invoke', (e, id, channel, payload) => (channel === 'pages.properties' ? { result: { keys: [], fixed: {}, used: {} } } : real(e, id, channel, payload)));
    });
    await page.locator('.hoard-search-scope').focus();
    await searched(page).fill('');
    await byProperty(page).click();
    await expect(said).toHaveText('Your notes have no properties yet. Add one to a note, and you can search by it.');
  });
});

test('a value given to a note since is offered the next time the field is used', async () => {
  await withShelf(async ({ page, library }) => {
    await toSearch(page);
    await page.keyboard.type('tags:');
    await expect.poll(() => offered(page)).toEqual(['harbour 2 notes', 'boats 1 note', 'slow tide 1 note']);
    await writeFile(path.join(library, 'inbox', 'Rope.html'), headed('Rope', '<p>Rope.</p>', [['tags', 'knots']]));
    await expect.poll(async () => {
      await page.locator('.hoard-search-scope').focus();
      await searched(page).fill('');
      await page.keyboard.type('tags:kn');
      await page.waitForTimeout(300);
      return offered(page);
    }).toEqual(['knots 1 note']);
  });
});

test('a value composed letter by letter is left alone until it is done', async () => {
  await withShelf(async ({ page }) => {
    await toSearch(page);
    await page.keyboard.type('tags:');
    await expect.poll(() => offered(page)).toHaveLength(3);
    const cdp = await page.context().newCDPSession(page);
    for (const text of ['s', 'sl']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    // longer than typing has to rest for a search
    await page.waitForTimeout(500);
    expect(await offered(page)).toHaveLength(3);
    // the input method's own Down and Enter choose among its words
    for (const key of ['ArrowDown', 'Enter']) await searched(page).evaluate((el, key) => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true })); }, key);
    expect(await lit(page)).toBeNull();
    await cdp.send('Input.insertText', { text: 'sl' });
    await expect.poll(() => offered(page)).toEqual(['slow tide 1 note']);
    await expect(searched(page)).toHaveValue('tags:sl');
    // nor does the search that letters before it began close the list
    await cdp.send('Input.imeSetComposition', { text: 'o', selectionStart: 1, selectionEnd: 1 });
    await page.waitForTimeout(500);
    expect(await offered(page)).toEqual(['slow tide 1 note']);
    await cdp.send('Input.insertText', { text: 'o' });
    await expect(searched(page)).toHaveValue('tags:slo');
  });
});

// ---- as drawn -------------------------------------------------------------------------

/** What of the list is off the window or the pane it is in, and whether something lies over its lit row, if one is lit. The list is fitted a moment after it opens, so ask until it is. */
const cut = (page) => page.evaluate(() => {
  const box = (el) => el.getBoundingClientRect();
  const tray = box(document.querySelector('.hoard-search-tray'));
  const pane = box(document.querySelector('.hoard-search').closest('#side-pane, #notes-section'));
  const row = document.querySelector('.hoard-search-offer[aria-selected=true]');
  const at = row && box(row);
  const field = box(document.querySelector('.hoard-search-field'));
  return {
    sides: tray.left < pane.left - 1 || tray.right > pane.right + 1, foot: tray.bottom > Math.min(innerHeight, pane.bottom) + 1,
    covered: row && !row.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)),
    field: field.top < pane.top - 1 || field.bottom > tray.top,
  };
});
const WHOLE = { sides: false, foot: false, covered: false, field: false };

const LOOKS = {
  night: {},
  'paper, whose panes stay dark': { library: { pageTheme: 'paper' } },
  light: { library: { pageTheme: 'light' } },
  'twice the size in a small window': { library: { uiZoom: 2 }, size: [1000, 800] },
  'right to left': { rtl: true },
};
const shots = process.env.SEARCH_SHOTS;
for (const [name, { library, size = [1280, 800], rtl }] of Object.entries(LOOKS)) {
  test(`what is offered can be read and hit, and is all there: ${name}`, async () => {
    await withShelf(async (vault) => {
      const { app, page } = vault;
      await app.evaluate(({ BrowserWindow }, [w, h]) => { BrowserWindow.getAllWindows()[0].setContentSize(w, h); }, size);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(size[0]);
      if (rtl) await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
      const cdp = shots && await page.context().newCDPSession(page);
      if (shots) {
        await mkdir(shots, { recursive: true });
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 2, mobile: false });
      }
      let taken = 0;
      const shot = async () => {
        if (!shots) return;
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path.join(shots, `${name}-${taken += 1}.png`.replaceAll(/[ ,]+/g, '-')), Buffer.from(data, 'base64'));
      };
      const look = async (rows) => {
        await shot();
        const { faint, seen } = await contrast(page, '.hoard-search-form');
        expect(faint).toEqual([]);
        expect(seen).toBeGreaterThanOrEqual(rows);
        await expect.poll(() => cut(page)).toEqual(WHOLE);
        expect(await axe(page)).toEqual([]);
      };
      const open = async () => {
        await page.keyboard.type('dra');
        await expect(hint(page, 'draft_status:')).toBeVisible();
        await shot();
        expect((await contrast(page, '.hoard-search-form')).faint).toEqual([]);
        expect(await axe(page)).toEqual([]);
        await page.keyboard.type('ft_status:');
        await expect(offers(page)).toBeVisible();
        await page.keyboard.press('ArrowUp');
        await look(8);
      };
      await toSearch(page);
      await open();
      expect(await small(page, '.hoard-search-form')).toEqual([]);
      await besideBook(vault);
      await searched(page).fill('');
      await open();
      // beside a book rows are a mouse's, and no two of them are nearer than 24 pixels
      expect(await offers(page).getByRole('option').evaluateAll((all) => all.filter((el) => el.offsetHeight < 32).length)).toBe(0);
    }, { library });
  });
}

// Rule: every tag the notes have is in the Tags section of the Notes screen with its number of notes,
// and a press of one, there or in a note's properties, shows exactly those notes in Search. Coming
// back finds the list as it was left, and nothing that happens under it moves what the writer is at.
// (The phone's page: tests/web/tags. The rows and the states one by one: tests/unit/tags*.test.ts.)
import { expect, test } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { seedBook } from '../support/electron-profile.mjs';
import { contrast, small } from '../support/looks.mjs';
import { PAGE, answers, holding, interfaceSize, launchVault, onDisk, openNote, placeButton, release } from '../support/notes-vault.mjs';

const attr = (text) => text.replaceAll('"', '&quot;');
const tagged = (title, tags, body = '<p>Low water at noon.</p>') => `<!doctype html>\n<meta charset="utf-8">\n<title>${title}</title>\n${tags.map((tag) => `<meta name="tags" content="${attr(tag)}">\n`).join('')}<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;
const TIDES = 'lore/Coast/Tide tables.html';
/** Sixty tags of one note each, some of more, and those that are hard to look for. */
const NOTES = {
  [TIDES]: tagged('Tide tables', ['tide', 'sea-glass']).replace('<body>', '<link rel="topic" href="Ferry.html">\n<body>'),
  'lore/Coast/Ferry.html': tagged('Ferry', ['Sea Glass', 'sea_glass', 'the "Tide" review']),
  'wiki/Quay.html': tagged('Quay', ['sea-glass', 'café', 'The “tide” Review 2']),
  'inbox/A thought about ropes.html': tagged('A thought about ropes', ['cafe', 'the “Tide” Review'], '<p>#rope is no tag here.</p>'),
  'templates/Person.html': tagged('Person', ['character', 'tide']),
  ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`lore/Buoys/Buoy ${i + 1}.html`, tagged(`Buoy ${i + 1}`, [`buoy ${i + 1}`, ...(i % 6 ? [] : ['shoal'])])])),
};

const tab = (page, name) => page.locator('#notes-tabs').getByRole('button', { name, exact: true });
const place = (page) => page.locator('#notes-section');
const filter = (page) => page.getByRole('searchbox', { name: 'Filter' }).and(place(page).locator('input'));
const rows = (page) => place(page).getByRole('list', { name: 'Tags' }).getByRole('button');
const tag = (page, name) => rows(page).and(page.getByRole('button', { name, exact: true }));
const search = (page) => page.getByRole('combobox', { name: 'Search the library' });
const hits = (page) => page.locator('.hoard-search-hit');
const found = (page) => page.locator('.hoard-search .hoard-status');
const scrolled = (page) => place(page).evaluate((el) => el.scrollTop);
const top = (row) => row.evaluate((el) => Math.round(el.getBoundingClientRect().top));
const write = ({ library }, id, html) => writeFile(path.join(library, ...id.split('/')), html);
/** NEO's window come back to, as after a change made in another program. */
const comeBack = (page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')); });

/** Whether the row that has the keyboard has its top behind the filter and what is said under it. */
const covered = (page) => page.evaluate(() => document.activeElement.getBoundingClientRect().top < document.querySelector('.hoard-tags-top').getBoundingClientRect().bottom - 1);
/** The rows that `steps` presses of Up come to, those that are so. */
async function behind(page, steps) {
  const all = [];
  for (let n = 0; n < steps; n++) {
    await page.keyboard.press('ArrowUp');
    if (await covered(page)) all.push(await page.evaluate(() => document.activeElement.getAttribute('aria-label')));
  }
  return all;
}

async function withTags(run, options = {}, list = true) {
  const vault = await launchVault({ notes: NOTES, ...options });
  const errors = [];
  vault.page.on('pageerror', (err) => { errors.push(err.message); });
  try {
    await expect(vault.page.locator('#notes-list .hoard-tree-name').first()).toBeVisible();
    if (list) {
      await tab(vault.page, 'Tags').click();
      await expect(rows(vault.page).first()).toBeVisible();
    }
    await run(vault);
    expect(errors).toEqual([]);
  } finally {
    await vault.app.close().catch(() => {});
    await rm(vault.profile, { recursive: true, force: true });
  }
}

test('each tag has its number of notes, and a press shows that many in Search, however the tag is spelt', async () => {
  await withTags(async ({ page }) => {
    await expect(rows(page)).toHaveCount(66);
    const pressed = { 'sea-glass, 3 notes': ['Ferry', 'Quay', 'Tide tables'], 'cafe, 2 notes': ['A thought about ropes', 'Quay'], 'the "Tide" review, 2 notes': ['A thought about ropes', 'Ferry'], 'The “tide” Review 2, 1 note': ['Quay'], 'tide, 1 note': ['Tide tables'] };
    for (const [name, notes] of Object.entries(pressed)) {
      await tag(page, name).click();
      await expect(tab(page, 'Search')).toHaveAttribute('aria-current', 'page');
      await expect(search(page)).toBeFocused();
      await expect(page.getByRole('combobox', { name: 'Where to search' })).toHaveValue('pages');
      await expect(found(page)).toHaveText(new RegExp(`^${notes.length} match`));
      expect((await hits(page).locator('.hoard-search-where').allTextContents()).sort()).toEqual(notes);
      await expect(page.locator('.hoard-search-tray')).toBeHidden();
      await tab(page, 'Tags').click();
      await expect(tag(page, name)).toBeVisible();
    }
    // a word of the text and a template's tag are none
    await filter(page).fill('rope');
    await expect(rows(page)).toHaveCount(0);
    await expect(place(page).getByRole('status')).toHaveText('No tag holds “rope”. Clear the filter to see every tag.');
    await filter(page).fill('character');
    await expect(rows(page)).toHaveCount(0);
  });
});

test('Tags is come back to as it was left: what is typed, the order and the scroll; and the order over a restart', async () => {
  await withTags(async ({ app, page, profile }) => {
    await place(page).getByRole('combobox', { name: 'Sort' }).selectOption('By number of notes');
    expect((await rows(page).evaluateAll((all) => all.slice(0, 4).map((b) => b.getAttribute('aria-label'))))).toEqual(['shoal, 10 notes', 'sea-glass, 3 notes', 'cafe, 2 notes', 'the "Tide" review, 2 notes']);
    await filter(page).fill('BUOY-');
    await expect(rows(page)).toHaveCount(60);
    const row = tag(page, 'buoy 41, 1 note');
    await row.scrollIntoViewIfNeeded();
    const [at, was] = [await scrolled(page), await top(row)];
    expect(at).toBeGreaterThan(300);
    await row.click();
    await expect(hits(page)).toHaveCount(1);
    await hits(page).click();
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Buoy 41');
    for (const way of ['Tags', 'Ripple', 'Tags', 'Notes', 'Tags']) await tab(page, way).click();
    await expect(filter(page)).toHaveValue('BUOY-');
    await expect(rows(page)).toHaveCount(60);
    expect([await scrolled(page), await top(row)]).toEqual([at, was]);
    // and from a book
    await placeButton(page, 'books').click();
    await placeButton(page, 'notes').click();
    await tab(page, 'Tags').click();
    expect([await scrolled(page), await top(row)]).toEqual([at, was]);

    await app.close().catch(() => {});
    const next = await launchVault({ profile });
    try {
      await tab(next.page, 'Tags').click();
      await expect(rows(next.page).first()).toHaveAccessibleName('shoal, 10 notes');
    } finally {
      await next.app.close().catch(() => {});
    }
  });
});

test('with keys alone: to the list, down it, a tag, and back to where the list was', async () => {
  await withTags(async ({ page }) => {
    /** Shift+Tab from the bar until the keyboard is there. */
    const backTo = async (at) => {
      for (let n = 0; n < 6 && !(await at.evaluate((el) => el === document.activeElement)); n++) await page.keyboard.press('Shift+Tab');
      await expect(at).toBeFocused();
    };
    await tab(page, 'Tags').focus();
    await backTo(filter(page));
    await page.keyboard.type('glass');
    await expect(rows(page)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(rows(page)).toHaveCount(66);
    await page.keyboard.press('ArrowDown');
    await expect(rows(page).first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(rows(page).last()).toBeFocused();
    await expect(rows(page).last()).toBeInViewport({ ratio: 1 });
    // a row the arrows come to is never behind the filter, at any step: some come to rest in the middle of the list
    expect(await behind(page, 30)).toEqual([]);
    const name = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
    await page.keyboard.press('Enter');
    await expect(search(page)).toBeFocused();
    await expect(search(page)).toHaveValue(`tags:"${name.replace(/, 1 note$/, '')}"`);
    await expect(hits(page)).toHaveCount(1);
    await tab(page, 'Tags').focus();
    await page.keyboard.press('Enter');
    await backTo(tag(page, name)); // not the first row, though none of them is a stop but this
    await page.keyboard.press('Space');
    await expect(search(page)).toBeFocused();
  });
});

test('the list says that it reads, that it is slow, that it did not and that there is nothing, and leads out of each', async () => {
  await withTags(async ({ app, page }) => {
    const [status, alert, again] = [place(page).getByRole('status'), place(page).getByRole('alert'), place(page).getByRole('button', { name: 'Try again' })];
    await answers(app, { 'pages.tags': 'hold' });
    await tab(page, 'Tags').click();
    await expect(status).toHaveText('Reading your tags…');
    await expect(again).toBeHidden();
    await expect(status).toHaveText('This is taking a while.', { timeout: 6_000 });
    await expect(again).toBeVisible();
    await answers(app, { 'pages.tags': 'fail' });
    await again.click();
    await expect(alert).toHaveText('Your tags could not be read: the disk could not be reached.');
    await expect(place(page).locator('[role=status]')).toBeEmpty();
    expect((await contrast(page, '#notes-section')).faint).toEqual([]);
    // pressed twice before it answers it reads once
    await answers(app, { 'pages.tags': 'hold' });
    const before = await holding(app);
    await again.dblclick();
    await expect(status).toHaveText('Reading your tags…');
    expect(await holding(app)).toBe(before + 1);
    await release(app);
    await expect(rows(page)).toHaveCount(66);
    await expect(again).toBeHidden();
    expect(await rows(page).evaluateAll((all) => all.includes(document.activeElement))).toBe(true);
    // rows it had stay when it can't be read
    await answers(app, { 'pages.tags': 'fail' });
    await comeBack(page);
    await expect(alert).toBeVisible();
    await expect(rows(page)).toHaveCount(66);
  }, {}, false);
});

for (const size of [1, 2]) {
  test(`a row the keyboard comes to, or has, is in full sight whatever is said over the rows, at Interface size ${size}`, async () => {
    await withTags(async ({ app, page }) => {
      const [status, alert, again] = [place(page).getByRole('status'), place(page).getByRole('alert'), place(page).getByRole('button', { name: 'Try again' })];
      await interfaceSize(page, size);
      await rows(page).last().focus();
      expect(await behind(page, 30)).toEqual([]);
      // it is the first one under the filter now, where the words come
      await answers(app, { 'pages.tags': 'fail' });
      await comeBack(page);
      await expect(alert).toBeVisible();
      await expect.poll(() => covered(page)).toBe(false);
      expect(await behind(page, 20)).toEqual([]);
      await answers(app, { 'pages.tags': 'hang' });
      await again.click();
      await expect(status).toHaveText('This is taking a while.', { timeout: 6_000 });
      await rows(page).last().focus();
      expect(await behind(page, 30)).toEqual([]);
    });
  });
}

test('a read that never answers is told of, though the rows are there, and the list looked at again reads anew', async () => {
  await withTags(async (vault) => {
    const { app, page } = vault;
    const [status, again] = [place(page).getByRole('status'), place(page).getByRole('button', { name: 'Try again' })];
    await answers(app, { 'pages.tags': 'hang' });
    await comeBack(page);
    await expect(status).toHaveText('This is taking a while.', { timeout: 15_000 });
    await expect(rows(page)).toHaveCount(66);
    await expect(again).toBeVisible();
    await answers(app, {});
    await write(vault, 'lore/New.html', tagged('New', ['algae']));
    await comeBack(page);
    await expect(rows(page).first()).toHaveAccessibleName('algae, 1 note');
    await expect(again).toBeHidden();
    await expect(place(page).locator('[role=status]')).toBeEmpty();
  });
});

test('a library with no tags says how to add one, and the one added shows', async () => {
  await withTags(async ({ page, library }) => {
    await tab(page, 'Tags').click();
    await expect(place(page).getByRole('status')).toHaveText('No tags yet. Add a tag in a note\'s properties, and it shows here.');
    await tab(page, 'Notes').click();
    await openNote(page, 'Ferry', 'Lore');
    await tab(page, 'Tags').click();
    await page.getByRole('region', { name: 'Properties' }).getByRole('button', { name: '+ Add property' }).click();
    await page.keyboard.type('tags');
    await page.keyboard.press('Enter');
    await page.keyboard.type('rope');
    await page.keyboard.press('Enter');
    await expect(tag(page, 'rope, 1 note')).toBeVisible();
    expect(onDisk(library, 'lore/Ferry.html')).toContain('<meta name="tags" content="rope">');
  }, { notes: { 'lore/Ferry.html': tagged('Ferry', []), 'templates/Person.html': tagged('Person', ['character']) } }, false);
});

for (const size of [1, 1.1, 1.5, 2]) {
  test(`drawn again, nothing moves: not the rows in sight, not the keyboard, not the row under a pressed pointer, at Interface size ${size}`, async () => {
    await withTags(async (vault) => {
      const { page } = vault;
      await interfaceSize(page, size);
      const row = tag(page, 'buoy 33, 1 note');
      await row.focus();
      await row.scrollIntoViewIfNeeded();
      const was = await top(row);
      expect(await scrolled(page)).toBeGreaterThan(300);
      // rows come over it, made by another program
      await write(vault, 'lore/New.html', tagged('New', ['algae', 'anchor', 'bilge']));
      await comeBack(page);
      await expect(rows(page)).toHaveCount(69);
      await expect(row).toBeFocused();
      // a row can be a fraction of a pixel tall here, and a list is scrolled by whole ones
      expect(Math.abs(await top(row) - was)).toBeLessThanOrEqual(size === 1 ? 0 : 1);
      const now = await top(row);
      // and go again while the pointer is down on it
      await row.hover();
      await page.mouse.down();
      await write(vault, 'lore/New.html', tagged('New', []));
      await comeBack(page);
      await page.waitForTimeout(600);
      expect([await rows(page).count(), await top(row)]).toEqual([69, now]);
      await page.mouse.up();
      await expect(search(page)).toHaveValue('tags:"buoy 33"');
      await tab(page, 'Tags').click();
      await expect(rows(page)).toHaveCount(66);
      // at the top of the list a new tag comes into sight, and the list stays at its top
      await place(page).evaluate((el) => { el.scrollTop = 0; });
      await write(vault, 'lore/New.html', tagged('New', ['algae']));
      await comeBack(page);
      await expect(rows(page).first()).toHaveAccessibleName('algae, 1 note');
      await expect(rows(page).first()).toBeInViewport();
      expect(await scrolled(page)).toBe(0);
    });
  });
}

const block = (page) => page.getByRole('region', { name: 'Properties' });

test('a tag pressed in a note shows its notes beside it, and what was half typed there is in the note', async () => {
  await withTags(async ({ page, library }) => {
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    // a tag reads as something that leads on, as a topic's link does, and not as the text of a field to change
    const colour = (at) => at.evaluate((el) => getComputedStyle(el).color);
    expect(await colour(block(page).getByRole('button', { name: 'tide', exact: true }))).toBe(await colour(block(page).getByRole('link', { name: 'Ferry' })));
    expect((await contrast(page, '.hoard-props')).faint).toEqual([]);
    await block(page).getByRole('button', { name: /^Change tags/i }).click();
    await page.keyboard.type('half ty');
    // the tags field is open, so the tag pressed is another way to it: the row's once the field is left
    await page.locator(`${PAGE} .hoard-wiki-title`).click();
    await expect.poll(() => onDisk(library, TIDES)).toContain('<meta name="tags" content="half ty">');
    await block(page).getByRole('button', { name: '+ Add property' }).click();
    await page.keyboard.type('venue');
    await page.keyboard.press('Enter');
    await page.keyboard.type('The Reef');
    await block(page).getByRole('button', { name: 'sea-glass', exact: true }).click();
    await expect(search(page)).toHaveValue('tags:"sea-glass"');
    await expect(search(page)).toBeFocused();
    await expect(hits(page)).toHaveCount(3);
    await expect.poll(() => onDisk(library, TIDES)).toContain('<meta name="venue" content="The Reef">');
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Tide tables');
    await expect(block(page)).toContainText('The Reef');
    await expect(search(page)).toBeFocused();
    // the same again runs the same search
    await block(page).getByRole('button', { name: 'sea-glass', exact: true }).click();
    await expect(hits(page)).toHaveCount(3);
    await tab(page, 'Tags').click();
    await expect(tag(page, 'half ty, 1 note')).toBeVisible();
  }, {}, false);
});

test('Try again pressed on and on, by a key held or a double click, reads the tags again and opens none of them', async () => {
  await withTags(async ({ app, page }) => {
    const again = place(page).getByRole('button', { name: 'Try again' });
    for (const press of [
      () => again.click({ clickCount: 1, delay: 20 }).then(() => page.mouse.down({ clickCount: 2 })).then(() => page.mouse.up({ clickCount: 2 })),
      async () => {
        await again.focus();
        for (let n = 0; n < 6; n++) {
          await page.keyboard.down('Enter'); // again without being let go of, it is a repeat
          await page.waitForTimeout(150);
        }
        await page.keyboard.up('Enter');
      },
    ]) {
      await answers(app, { 'pages.tags': 'fail' });
      await comeBack(page);
      await expect(again).toBeVisible();
      await answers(app, {}); // it answers at once, and the rows come up where the button was
      await press();
      await page.waitForTimeout(600);
      await expect(again).toBeHidden();
      await expect(rows(page)).toHaveCount(66);
      await expect(search(page)).toBeHidden();
      expect(await rows(page).evaluateAll((all) => all.includes(document.activeElement))).toBe(true);
    }
    // the next press is one of its own
    await page.keyboard.press('Enter');
    await expect(search(page)).toBeVisible();
  });
});

test('a press that goes on, a key held or a double click, is one press: it opens no note, and the keyboard is in Search', async () => {
  await withTags(async ({ page }) => {
    const held = async (at) => {
      await at.focus();
      for (let n = 0; n < 6; n++) {
        await page.keyboard.down('Enter'); // again without being let go of, it is a repeat
        await page.waitForTimeout(150);
      }
      await page.keyboard.up('Enter');
    };
    const still = async (words, title) => {
      await page.waitForTimeout(600); // what a repeat would have searched for and opened is there
      await expect(search(page)).toHaveValue(`tags:"${words}"`);
      await expect(search(page)).toBeFocused();
      await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText(title);
    };
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await tab(page, 'Tags').click();
    await held(tag(page, 'buoy 7, 1 note'));
    await still('buoy 7', 'Tide tables');
    await tab(page, 'Tags').click();
    await tag(page, 'buoy 8, 1 note').dblclick();
    await still('buoy 8', 'Tide tables');
    await tab(page, 'Tags').click();
    await held(block(page).getByRole('button', { name: 'sea-glass', exact: true }));
    await still('sea-glass', 'Tide tables');
    await tab(page, 'Tags').click();
    await block(page).getByRole('button', { name: 'tide', exact: true }).dblclick();
    await still('tide', 'Tide tables');
    // the next press is one of its own: Enter in the field opens the first note found
    await page.keyboard.press('Enter');
    await search(page).fill('tags:"buoy 9"');
    await expect(hits(page)).toHaveCount(1);
    await expect(hits(page)).toContainText('Buoy 9');
    await search(page).press('Enter');
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Buoy 9');
  }, {}, false);
});

test('beside a book there is no list of tags, and a tag pressed in a note there is searched for beside the book', async () => {
  await withTags(async ({ page }) => {
    await placeButton(page, 'books').click();
    await seedBook(page, '<p>They came past the shoal at noon.</p>');
    await page.evaluate(() => { pinPane('side', true); });
    await expect(page.locator('#side-pane').getByRole('heading', { name: 'Search' })).toBeVisible();
    await expect(page.locator('#side-pane').getByRole('heading', { name: 'Tags' })).toBeHidden();
    await page.evaluate(() => window.hoard.wiki.pane.open('lore/Coast/Tide tables.html'));
    await page.getByRole('region', { name: 'Properties' }).getByRole('button', { name: 'sea-glass', exact: true }).click();
    await expect(page.locator('#side-pane').getByRole('combobox', { name: 'Search the library' })).toHaveValue('tags:"sea-glass"');
    await expect(page.locator('#side-pane .hoard-search-hit')).toHaveCount(3);
  }, {}, false);
});

const LONG = { ...NOTES, 'lore/Long.html': tagged('Long', ['a tag that somebody once wrote as if it were the whole of a sentence, and then went on with for a while longer', 'x'.repeat(80)]) };
for (const [name, { library, list, size }] of Object.entries({
  night: {}, light: { library: { pageTheme: 'light' } }, 'the narrowest list': { list: 300 },
  'at Interface size 2': { library: { uiZoom: 2 }, size: [1280, 900] },
  'at Interface size 2 in a small window': { library: { uiZoom: 2 }, size: [1000, 800] },
})) {
  test(`the list can be read and pressed, and nothing sticks out: ${name}`, async () => {
    await withTags(async ({ app, page }) => {
      if (size) await app.evaluate(({ BrowserWindow }, size) => { BrowserWindow.getAllWindows()[0].setContentSize(...size); }, size);
      if (list) {
        await page.evaluate((width) => { localStorage.setItem('neo.notesWidth', String(width)); }, list);
        await page.reload();
        await page.waitForFunction(() => !!window.hoard);
        await tab(page, 'Tags').click();
      }
      await expect(rows(page)).toHaveCount(68);
      const looks = await contrast(page, '#notes-section');
      expect([looks.faint, looks.seen > 100]).toEqual([[], true]);
      expect(await small(page, '#notes-section, #notes-tabs')).toEqual([]);
      expect(await page.evaluate(() => ['notes-section', 'notes-tabs'].filter((id) => { const el = document.getElementById(id); return el.scrollWidth > el.clientWidth; }))).toEqual([]);
      // a second row would take the height of a row of tags, and in the smallest list there are few
      expect(await page.locator('#notes-tabs button').evaluateAll((all) => new Set(all.map((b) => b.offsetTop)).size), 'the bar is one row').toBe(1);
      // a name of several lines is cut at two, and is whole where the keyboard is
      const long = rows(page).filter({ hasText: 'the whole of a sentence' });
      const height = () => long.evaluate((el) => el.offsetHeight);
      const cut = await height();
      await filter(page).fill('sentence');
      await page.keyboard.press('ArrowDown');
      expect(await height()).toBeGreaterThan(cut);
      await expect(long).toHaveCSS('outline-style', 'solid');
    }, { notes: LONG, ...(library && { library }) });
  });
}

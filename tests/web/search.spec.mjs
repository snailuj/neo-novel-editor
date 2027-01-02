// Rule: on a phone, words are found in every note and every book from the Notes screen, with or
// without a book open; a result opens at its words, the way back leads to the results as they were
// left, and a search the server did not answer says so and can be made again. A note is also found
// by a property of its head, and opens from the top.
// The names and values of properties are offered to a thumb: from By property to the notes by presses
// alone, with nothing on the screen but what is wanted, in rows a thumb can hit, and, where the
// phone's keyboard lies over the page, above it with the field in sight.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { note, vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `search-${name}.png`) }); };

const FERRY = 'lore/Ferry.html';
const drafted = (html, status) => html.replace('</head>', `<meta name="draft_status" content="${status}">\n</head>`);
let v;
test.beforeEach(async () => {
  v = await vault({
    'lore/Lamp Harbour.html': note('Lamp Harbour', '<p>The harbour wall is made of timber.</p>'),
    [FERRY]: drafted(note('Ferry', `${'<p>The ferry is slow.</p>\n'.repeat(40)}<p>It leaves the harbour at dusk.</p>`), 'revising'),
    'projects/Coast.html': drafted(note('Coast', '<p>A story of two lamps.</p>', 'project'), 'published'),
    'wiki/Kept Back.html': note('Kept Back', '<p>A harbour nobody is told of.</p>'),
    'library.json': JSON.stringify({ firstRunDone: true, authorName: 'Wren Ashby', penNames: [], pageTheme: 'night', outlineView: 'list', hintShown: true, shelves: [{ id: 'shelf-1', name: 'Shelf', bookIds: ['book-tide-1'] }] }),
    'book-tide-1/book.json': JSON.stringify({ id: 'book-tide-1', title: 'The Tide', chapterOrder: ['c1'], chapterTitles: { c1: 'Landing' }, wordCount: 5, created: 1, modified: 1 }),
    'book-tide-1/chapters/c1.html': '<p>They came into the harbour.</p>',
  });
});
test.afterEach(async () => { await v?.close(); });

const tab = (page, name) => page.locator('#notes-tabs').getByRole('button', { name, exact: true });
const section = (page) => page.locator('#notes-section');
const field = (page) => section(page).getByRole('combobox', { name: 'Search the library' });
const said = (page) => section(page).getByRole('status');
const hits = (page) => section(page).locator('.hoard-search-hit');
const groups = (page) => section(page).locator('.hoard-search-book');
const body = (page) => page.locator('#notes-page .hoard-col-inner');

async function toSearch(page) {
  await page.locator('#places [data-place=notes]').tap();
  await expect(page.locator('#notes-list .hoard-tree-name').first()).toBeVisible();
  await tab(page, 'Search').tap();
  await expect(section(page)).toBeVisible();
}

test('words are found in the notes and books that are served, and a result opens at them and leads back', async () => {
  const { page, errors } = await v.phone();
  await toSearch(page);
  await expect(field(page)).toBeFocused();
  await page.keyboard.type('harbour');
  await expect(groups(page)).toHaveText(['Lore · 4', 'The Tide · 1']);
  await expect(said(page)).toHaveText('5 matches in 2 groups.');
  await shot(page, 'results');
  const result = hits(page).filter({ hasText: 'at dusk' });
  await result.tap();
  await expect(body(page)).toContainText('It leaves the harbour at dusk.');
  await expect(body(page).getByText('It leaves the harbour at dusk.')).toBeInViewport();
  await page.goBack();
  await expect(groups(page)).toHaveText(['Lore · 4', 'The Tide · 1']);
  await expect(field(page)).toHaveValue('harbour');
  await expect(result).toBeFocused();
  await tab(page, 'Notes').tap();
  await expect(page.locator('#notes-list')).toBeVisible();
  await tab(page, 'Search').tap();
  await expect(groups(page)).toHaveText(['Lore · 4', 'The Tide · 1']);
  expect(errors).toEqual([]);
});

test('a note is found by draft_status:revising and opened', async () => {
  const { page, errors } = await v.phone();
  await toSearch(page);
  await field(page).fill('draft_status:revising');
  await expect(hits(page)).toHaveCount(1);
  await expect(hits(page).locator('.hoard-search-where')).toHaveText('Ferry');
  await expect(hits(page).locator('.hoard-search-words')).toHaveText('draft status: revising');
  await expect(hits(page).locator('mark')).toHaveText('revising');
  await expect(said(page)).toHaveText('1 match in 1 group. Books have no properties, so only notes were searched.');
  await shot(page, 'property');
  await hits(page).tap();
  await expect(body(page).getByText('The ferry is slow.').first()).toBeInViewport();
  await page.goBack();
  await field(page).fill('draft_status:downdraft');
  await expect(said(page)).toHaveText('No note matches draft_status:downdraft. Books have no properties, so only notes were searched.');
  await expect(hits(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a result in a book opens the book at its words', async () => {
  const { page, errors } = await v.phone();
  await toSearch(page);
  await field(page).fill('came into');
  await hits(page).tap();
  await expect(page.locator('.chapter-body').getByText('They came into the harbour.')).toBeVisible();
  await expect.poll(() => page.evaluate(() => String(getSelection()))).toBe('came into');
  expect(errors).toEqual([]);
});

test('with no book open, only what can be searched is offered', async () => {
  const { page } = await v.phone();
  await toSearch(page);
  const where = section(page).getByRole('combobox', { name: 'Where to search' });
  await expect(where.getByRole('option')).toHaveText(['Everything', 'Pages']);
  await where.selectOption('Pages');
  await field(page).fill('harbour');
  await expect(groups(page)).toHaveText(['Lore · 4']);
});

test('a search with no answer says so, and made again it finds the words', async () => {
  const { page, context } = await v.phone();
  await toSearch(page);
  await context.setOffline(true);
  await field(page).fill('dusk');
  await expect(said(page)).toContainText('were not searched: the server does not answer', { timeout: 15_000 });
  await shot(page, 'offline');
  await context.setOffline(false);
  await field(page).press('Enter');
  await expect(body(page)).toContainText('at dusk');
});

for (const device of ['Pixel 7', 'iPhone SE']) {
  test(`every control is big enough to press and nothing reaches past the sides on a ${device}`, async () => {
    const { page } = await v.phone({ device });
    await toSearch(page);
    await field(page).fill('harbour');
    await expect(hits(page)).toHaveCount(5);
    const small = await section(page).locator('button, input, select').evaluateAll((all) => all.filter((el) => el.offsetHeight < 44).map((el) => el.outerHTML));
    expect(small).toEqual([]);
    expect(await section(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await page.locator('#notes-tabs').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    // Safari zooms the page in on a field with smaller letters
    for (const control of [field(page), section(page).getByRole('combobox', { name: 'Where to search' })]) expect(await control.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  });
}

const rows = (page) => section(page).locator('#hoard-search-offers').getByRole('option');
const byProperty = (page) => section(page).getByRole('button', { name: 'By property' });
/** The list, its rows and the field as they lie on the screen over a keyboard of this height. */
const laid = (page, keyboard = 0) => page.evaluate((keyboard) => {
  const box = (el) => el.getBoundingClientRect();
  const place = document.getElementById('notes-section');
  const [tray, field] = ['.hoard-search-tray', '.hoard-search-field'].map((of) => box(place.querySelector(of)));
  return {
    small: [...place.querySelectorAll('[role=option], button')].filter((el) => el.checkVisibility() && (el.offsetHeight < 44 || el.offsetWidth < 44)).map((el) => el.textContent),
    sideways: place.scrollWidth - place.clientWidth, sides: tray.left < 0 || tray.right > innerWidth,
    foot: tray.bottom > Math.min(box(place).bottom, innerHeight - keyboard) + 1, field: field.top < box(place).top - 1 || field.bottom > tray.top,
  };
}, keyboard);
const WHOLE = { small: [], sideways: 0, sides: false, foot: false, field: false };

for (const device of ['Pixel 7', 'iPhone SE']) {
  test(`By property leads by presses to the notes with a value, over the keyboard once there is one, on a ${device}`, async () => {
    const { page, context, errors } = await v.phone({ device });
    await context.addInitScript(() => {
      const view = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1 });
      Object.defineProperty(window, 'visualViewport', { value: view });
    });
    await page.reload();
    await toSearch(page);
    await byProperty(page).tap();
    await expect(rows(page).first()).toHaveText('aliases');
    // the names are what is wanted, so the phone's keyboard is not asked for until the field is pressed
    expect(await field(page).evaluate((el) => el.inputMode)).toBe('none');
    expect(await laid(page)).toEqual(WHOLE);
    await shot(page, 'offers-names');
    await rows(page).filter({ hasText: /^draft_status$/ }).tap();
    await expect(field(page)).toHaveValue('draft_status:');
    await expect(rows(page).first()).toHaveText(/^published\s*1 note$/);

    await field(page).tap();
    expect(await field(page).evaluate((el) => el.inputMode)).toBe('');
    await page.evaluate(() => { visualViewport.height = innerHeight - 260; visualViewport.dispatchEvent(new Event('resize')); });
    await expect.poll(() => laid(page, 260)).toEqual(WHOLE);
    expect(await rows(page).evaluateAll((all) => all.filter((el) => el.getBoundingClientRect().bottom < innerHeight - 260).length)).toBeGreaterThan(1);
    await shot(page, 'offers-values');
    await rows(page).filter({ hasText: 'revising' }).tap();
    await expect(field(page)).toHaveValue('draft_status:revising');
    await expect(rows(page)).toHaveCount(0);
    await expect(hits(page).locator('.hoard-search-where')).toHaveText('Ferry');
    expect(errors).toEqual([]);
  });
}

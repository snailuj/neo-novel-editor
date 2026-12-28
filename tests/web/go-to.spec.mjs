import { test, expect } from '@playwright/test';
import { note, vault } from './support.mjs';

// Rules for "Go to a note or book" (src/palette/go-to.ts) in the phone's page:
// - the button at the foot of the Notes list brings it up, and a tap on a row goes there;
// - it stands in one column over the whole screen, above the keyboard, with nothing under 44 px, and
//   tells of no keys, as on any touch screen;
// - the phone's Back closes it, and nothing else;
// - with a keyboard, Ctrl+O brings it up from the shelf and from a book, and the browser never opens a
//   file for it.

const LONG = 'The lighthouse keeper’s almanac of unusual weather and other signs';
const FILES = {
  'lore/Coast/Tide tables.html': note('Tide tables', '<p>The harbour floods twice a day.</p>').replace('</title>', '</title>\n<meta name="aliases" content="Low water times">'),
  'lore/Coast/Lamp keepers.html': note('Lamp keepers', '<p>Two keepers share one lamp.</p>'),
  [`writing/${LONG}.html`]: note(LONG, '<p>Fog first.</p>', 'writing'),
  'projects/Low Water.html': note('Low Water', '<p>A book about the harbour.</p>', 'project'),
};
let v;
test.beforeEach(async () => { v = await vault(FILES); });
test.afterEach(async () => { await v.close(); });

const dialog = (page) => page.getByRole('dialog', { name: 'Go to a note or book' });
const rows = (page) => dialog(page).getByRole('option');
const places = (page) => page.locator('#places');
const shot = async (page, name) => { if (process.env.GO_SHOTS) await page.screenshot({ path: `${process.env.GO_SHOTS}/${name}.png` }); };
async function notes(page) {
  await expect(places(page)).toBeVisible();
  const button = places(page).getByRole('button', { name: 'Notes' });
  if (await button.getAttribute('aria-current') === null) await button.tap();
  await expect(page.locator('#notes-tabs')).toBeVisible();
}

for (const device of ['Pixel 7', 'iPhone SE']) {
  test(`"Go to" at the foot of the list brings it up, in one column over the whole screen, and a tap goes to the note, on a ${device}`, async () => {
    const { page, errors } = await v.phone({ device });
    await notes(page);
    const button = page.locator('#notes-tabs').getByRole('button', { name: 'Go to' });
    expect(await button.evaluate((el) => el.offsetHeight)).toBeGreaterThanOrEqual(44);
    expect(await page.locator('#notes-tabs').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await button.tap();
    await expect(dialog(page).getByRole('combobox')).toBeFocused(); // which brings the keyboard up
    await expect(rows(page).first()).toBeVisible();
    await shot(page, `phone-recent-${device === 'Pixel 7' ? 'wide' : 'small'}`);
    await page.keyboard.type('low wat');
    await expect(rows(page)).toHaveText(['Low Water Projects', 'Low water times Old name, in Tide tables Lore / Coast', 'Make a new note called “low wat” In Inbox']);
    await shot(page, `phone-typed-${device === 'Pixel 7' ? 'wide' : 'small'}`);
    const seen = await dialog(page).evaluate((el) => {
      const box = (at) => at.getBoundingClientRect();
      const all = (selector) => [...el.querySelectorAll(selector)].filter((at) => at.checkVisibility());
      return {
        fills: [box(el).left, box(el).top, Math.round(box(el).right - innerWidth), Math.round(box(el).bottom - innerHeight)],
        low: all('button, input, [role=option]').filter((at) => box(at).height < 44 || box(at).width < 44).map((at) => at.outerHTML),
        keys: all('kbd').length, wide: all('.palette-row, .palette-list').filter((at) => at.scrollWidth > at.clientWidth).length,
        column: all('.go-row').every((at) => box(at.querySelector('.palette-place')).top >= box(at.querySelector('.palette-words')).bottom - 1),
        letters: parseFloat(getComputedStyle(el.querySelector('input')).fontSize),
      };
    });
    expect(seen).toEqual({ fills: [0, 0, 0, 0], low: [], keys: 0, wide: 0, column: true, letters: 16 });
    // the on-screen keyboard takes the foot of the screen, and the dialog ends above it
    await page.evaluate(() => document.documentElement.style.setProperty('--kb', '300px'));
    expect(await dialog(page).evaluate((el) => Math.round(innerHeight - el.getBoundingClientRect().bottom))).toBe(300);
    await page.evaluate(() => document.documentElement.style.setProperty('--kb', '0px'));
    // a wider touch screen has no keys to tell of either
    const small = page.viewportSize();
    await page.setViewportSize({ width: 900, height: 1100 });
    await expect(dialog(page).getByRole('button', { name: 'Close' })).toBeVisible();
    expect(await dialog(page).evaluate((el) => [innerWidth, ...[...el.querySelectorAll('kbd')].filter((at) => at.checkVisibility()).map((at) => at.textContent)])).toEqual([900]);
    await page.setViewportSize(small);
    await rows(page).nth(1).tap();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('#notes-page')).toContainText('The harbour floods twice a day.');
    // and a name of its own makes the note, ready to type in
    await page.locator('#notes-all').tap();
    await button.tap();
    await page.keyboard.type('Ebb');
    await dialog(page).getByRole('option', { name: 'Make a new note called “Ebb”' }).tap();
    await expect(page.locator('#notes-page .cm-content')).toBeFocused();
    await page.keyboard.type('It runs out.');
    await expect.poll(() => { try { return v.read('inbox/Ebb.html'); } catch { return ''; } }).toContain('It runs out.');
    await page.locator('#notes-all').tap();
    await button.tap();
    await dialog(page).getByRole('button', { name: 'Close' }).tap();
    await expect(dialog(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('Back closes it, and the page is the writer\'s again', async () => {
  const { page, errors } = await v.phone();
  await notes(page);
  const button = page.locator('#notes-tabs').getByRole('button', { name: 'Go to' });
  for (let i = 0; i < 2; i++) {
    await button.tap();
    await expect(rows(page).first()).toBeVisible();
    await page.keyboard.type('tide');
    await page.goBack();
    await expect(page.locator('#go-to')).toHaveCount(0);
    expect(await page.evaluate(() => Object.hasOwn(document, 'activeElement')), 'nothing of it is left').toBe(false);
  }
  await page.locator('#notes-list').getByLabel('Filter').tap();
  await page.keyboard.type('lamp');
  await expect(page.locator('#notes-list').getByLabel('Filter')).toHaveValue('lamp');
  expect(errors).toEqual([]);
});

test('with a keyboard, Ctrl+O brings it up from the shelf and from a book, and the browser hears nothing of it, over a dialog too', async () => {
  const { page, errors } = await v.phone();
  const books = places(page).getByRole('button', { name: 'Books' });
  await expect(books).toBeVisible();
  if (await books.getAttribute('aria-current') === null) await books.tap();
  await page.evaluate(() => {
    window.kept = [];
    const real = Event.prototype.preventDefault;
    Event.prototype.preventDefault = function () { if (this.type === 'keydown') window.kept.push(this.key); real.call(this); };
  });
  const kept = () => page.evaluate(() => window.kept.splice(0).filter((key) => key === 'o'));
  // the first run's questions wait for an answer
  await expect(page.locator('#firstrun')).toBeVisible();
  await page.keyboard.press('Control+o');
  await expect(dialog(page)).toHaveCount(0);
  expect(await kept()).toEqual(['o']);
  await page.locator('#fr-name').fill('Wren Ashby');
  await page.locator('.fr-choice[data-style=pantser]').tap();
  await page.locator('#fr-done').tap();
  await expect(page.locator('#firstrun')).toBeHidden();
  await page.keyboard.press('Control+o');
  await expect(rows(page).first()).toBeVisible();
  expect(await kept()).toEqual(['o']);
  await page.keyboard.type('lamp');
  await page.keyboard.press('Enter');
  await expect(page.locator('#notes-page')).toContainText('Two keepers share one lamp.');
  await expect(page.locator('#notes-page .hoard-wiki-title')).toBeFocused();
  // in a book the writer is where they were, and the book is there by name from the notes
  await page.evaluate(async () => { const { id } = await neo.createBook({ title: 'Crossing', author: 'Wren Ashby' }); library.shelves[0].bookIds.push(id); await writeLibrary(); });
  await page.keyboard.press('Control+o');
  await expect(rows(page).filter({ hasText: 'Crossing' })).toHaveCount(1);
  await page.keyboard.type('crossing');
  await page.keyboard.press('Enter');
  await expect(page.locator('#editor-view')).toBeVisible();
  expect(await page.evaluate(() => book.title)).toBe('Crossing');
  await page.locator('#tp-title').tap();
  await page.keyboard.press('Control+o');
  await expect(rows(page).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#tp-title')).toBeFocused();
  expect(await kept()).toEqual(['o', 'o']);
  expect(errors).toEqual([]);
});

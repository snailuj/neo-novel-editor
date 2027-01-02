// Rule: the Tags section works on a phone by a finger alone: each tag with its number of notes, a press
// of one shows them, from the list or from a note open to read, with no keyboard over them; and the
// bar at the foot holds its five buttons on the narrowest screen, in every language.
import { expect, test } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { contrast, small } from '../support/looks.mjs';
import { finger, vault } from './support.mjs';

const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

const tagged = (title, tags) => `<!doctype html>\n<title>${title}</title>\n<meta name="type" content="lore">\n${tags.map((tag) => `<meta name="tags" content="${tag}">\n`).join('')}<body>\n<h1>${title}</h1>\n<p>Low water at noon.</p>\n</body>\n`;
const TIDES = 'lore/Tide tables.html';
const FILES = {
  [TIDES]: tagged('Tide tables', ['tide', 'sea-glass']),
  'lore/Ferry.html': tagged('Ferry', ['Sea Glass', 'the “Tide” Review']),
  'projects/Low Water.html': tagged('Low Water', ['sea_glass']),
  'templates/Person.html': tagged('Person', ['character', 'tide']),
  ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`sources/Buoy ${i + 1}.html`, tagged(`Buoy ${i + 1}`, [`buoy ${i + 1}`])])),
};

let v;
test.beforeEach(async () => { v = await vault(FILES, 'inbox,lore,projects,sources,writing,templates'); });
test.afterEach(async () => { await v?.close(); });

const bar = (page) => page.locator('#notes-tabs');
const tab = (page, name) => bar(page).getByRole('button', { name, exact: true });
const place = (page) => page.locator('#notes-section');
const rows = (page) => place(page).getByRole('list', { name: 'Tags' }).getByRole('button');
const tag = (page, name) => place(page).getByRole('button', { name, exact: true });
const search = (page) => place(page).getByRole('combobox', { name: 'Search the library' });
const hits = (page) => page.locator('.hoard-search-hit');
const scrolled = (page) => place(page).evaluate((el) => el.scrollTop);
/** Whether the keyboard rests on what the section says: with it on the page, a screen reader starts again at the top. */
const atSection = (page) => place(page).evaluate((el) => el.contains(document.activeElement));
/** Whether a field has the caret, which brings a phone's keyboard up. */
const typing = (page) => page.evaluate(() => document.activeElement.matches('input, textarea, [contenteditable=true]'));

async function toTags(page) {
  await expect(page.locator('#notes-list .hoard-tree-name').first()).toBeVisible();
  await tab(page, 'Tags').tap();
  await expect(rows(page)).toHaveCount(33);
}

test('a tag pressed in the list shows its notes with no keyboard over them, and Tags is come back to where it was', async () => {
  const { page, errors } = await v.phone();
  await toTags(page);
  await shot(page, 'tags');
  await expect(rows(page).first()).toHaveAccessibleName('buoy 1, 1 note');
  await place(page).getByRole('combobox', { name: 'Sort' }).selectOption('By number of notes');
  await expect(rows(page).first()).toHaveAccessibleName('Sea Glass, 3 notes');
  await tag(page, 'buoy 27, 1 note').scrollIntoViewIfNeeded();
  const at = await scrolled(page);
  expect(at).toBeGreaterThan(200);
  await tag(page, 'buoy 27, 1 note').tap();
  await expect(search(page)).toHaveValue('tags:"buoy 27"');
  await expect(hits(page)).toHaveCount(1);
  expect([await typing(page), await atSection(page)]).toEqual([false, true]);
  await hits(page).tap();
  await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText('Buoy 27');
  await page.locator('#notes-all').tap();
  await tab(page, 'Tags').tap();
  expect(await scrolled(page)).toBe(at);
  await tag(page, 'the “Tide” Review, 1 note').tap();
  await expect(hits(page)).toHaveCount(1);
  await expect(hits(page)).toContainText('Ferry');
  // the phone's Back leads to the notes, as from any section
  await page.goBack();
  await expect(page.locator('#notes-list')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a tag pressed in a note open to read shows its notes, what was half typed there is in the note, and a tag added shows as the list is come back to', async () => {
  const { page, errors } = await v.phone();
  await toTags(page);
  await tag(page, 'Sea Glass, 3 notes').tap();
  await hits(page).filter({ hasText: 'Tide tables' }).tap();
  const block = page.getByRole('region', { name: 'Properties' });
  await block.getByRole('button', { name: /^Properties/ }).tap();
  await expect(page.locator('#notes-page').getByRole('button', { name: 'Edit', exact: true })).toBeVisible(); // it is open to read
  expect(await small(page, '.hoard-props')).toEqual([]);
  await shot(page, 'tags-in-note');
  await block.getByRole('button', { name: '+ Add property' }).tap();
  await page.keyboard.type('venue');
  await page.keyboard.press('Enter');
  await page.keyboard.type('The Reef');
  const answered = page.waitForResponse('**/v1/ops/search.query');
  await block.getByRole('button', { name: 'sea-glass', exact: true }).tap();
  await expect(place(page)).toBeVisible();
  await expect(search(page)).toHaveValue('tags:"sea-glass"');
  await (await answered).finished();
  await page.waitForTimeout(200); // the results are drawn again, the one that led to the note among them
  await expect(hits(page)).toHaveCount(3);
  expect([await typing(page), await atSection(page)]).toEqual([false, true]);
  await expect.poll(() => v.read(TIDES)).toContain('<meta name="venue" content="The Reef">');
  // changed by another program, it shows as the list is looked at next
  v.write('lore/New.html', tagged('New', ['algae']));
  await tab(page, 'Tags').tap();
  await expect(rows(page).first()).toHaveAccessibleName('algae, 1 note');
  await expect(tag(page, 'tide, 1 note')).toBeVisible();
  expect(errors).toEqual([]);
});

test('the tag a finger lifts from is the one it came down on, though tags came over it meanwhile', async () => {
  const { page, errors } = await v.phone();
  await toTags(page);
  const hand = await finger(page);
  /** A note with a tag over all the others, and the list looked at again. */
  const comes = async (name) => {
    v.write(`lore/${name}.html`, tagged(name, [name]));
    const read = page.waitForResponse('**/v1/ops/pages.tags');
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
    await (await read).finished();
    await page.waitForTimeout(200);
  };
  for (const [name, count] of [['aa 3', 33], ['aa 2', 34], ['aa 1', 35]]) {
    await hand.down(tag(page, 'buoy 2, 1 note'));
    await comes(name);
    await expect(rows(page)).toHaveCount(count);
    await hand.up();
    await expect(search(page)).toHaveValue('tags:"buoy 2"');
    await tab(page, 'Tags').tap();
    await expect(rows(page).first()).toHaveAccessibleName(`${name}, 1 note`);
  }
  // a finger that goes on to scroll presses nothing, and the new tag comes
  await hand.down(tag(page, 'buoy 2, 1 note'));
  await comes('aa 0');
  await expect(rows(page)).toHaveCount(36);
  await hand.away();
  await expect(rows(page).first()).toHaveAccessibleName('aa 0, 1 note');
  await expect(tab(page, 'Tags')).toHaveAttribute('aria-current', 'page');
  expect(errors).toEqual([]);
});

test('with the server away the list keeps its rows and says why, and Try again reads it', async () => {
  const { page, context } = await v.phone();
  await toTags(page);
  await context.setOffline(true);
  await tab(page, 'Tags').tap();
  await expect(place(page).getByRole('alert')).toContainText('Your tags could not be read: the server does not answer', { timeout: 15_000 });
  await expect(rows(page)).toHaveCount(33);
  await context.setOffline(false);
  // tapped twice, it opens no tag of those that come up where it was
  const again = place(page).getByRole('button', { name: 'Try again' });
  const { x, y, width, height } = await again.boundingBox();
  for (let n = 0; n < 2; n++) {
    await page.touchscreen.tap(x + width / 2, y + height / 2);
    await page.waitForTimeout(150);
  }
  await expect(again).toBeHidden();
  await page.waitForTimeout(600);
  await expect(rows(page)).toHaveCount(33);
  await expect(tab(page, 'Tags')).toHaveAttribute('aria-current', 'page');
});

for (const device of ['Pixel 7', 'iPhone SE']) {
  test(`the list and the bar's five buttons are big enough to press, can be read, and stay inside a ${device}`, async () => {
    const { page } = await v.phone({ device });
    await toTags(page);
    await shot(page, `tags-${device === 'Pixel 7' ? 'wide' : 'small'}`);
    if (device === 'iPhone SE') expect(await page.evaluate(() => innerWidth)).toBe(320);
    expect(await small(page, '#notes-section, #notes-tabs')).toEqual([]);
    expect((await contrast(page, '#notes-left')).faint).toEqual([]);
    expect(await place(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    // Safari zooms the page in on a field with smaller letters
    expect(await place(page).locator('input, select').evaluateAll((all) => all.map((el) => parseFloat(getComputedStyle(el).fontSize)).filter((size) => size < 16))).toEqual([]);

    // the bar, in the words of each language there is
    await expect(bar(page).getByRole('button')).toHaveText(['Notes', 'Tags', 'Search', 'Ripple', 'Go to']);
    const wrapped = [];
    const locales = path.resolve(import.meta.dirname, '../../locales');
    for (const file of readdirSync(locales).filter((name) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(name))) {
      const words = JSON.parse(readFileSync(path.join(locales, file), 'utf8'));
      const laid = await bar(page).evaluate((el, words) => {
        const all = [...el.querySelectorAll('button')];
        for (const b of all) b.textContent = words[(b.dataset.word ??= b.textContent)] || b.dataset.word;
        const box = el.getBoundingClientRect();
        return {
          rows: new Set(all.map((b) => b.offsetTop)).size,
          bad: all.filter((b) => {
            const range = document.createRange();
            range.selectNodeContents(b);
            const [text, own] = [range.getBoundingClientRect(), b.getBoundingClientRect()];
            return own.left < box.left - 1 || own.right > box.right + 1 || own.width < 44 || own.height < 44 || text.left < own.left || text.right > own.right;
          }).map((b) => b.textContent),
        };
      }, words);
      expect(laid.bad, file).toEqual([]);
      if (laid.rows > 1) wrapped.push(file);
    }
    // English is one row, and so is each language but those with the longest words, which take two on the narrowest screen
    expect(wrapped).not.toContain('en.json');
    expect(wrapped.length).toBeLessThanOrEqual(device === 'iPhone SE' ? 3 : 0);
  });
}

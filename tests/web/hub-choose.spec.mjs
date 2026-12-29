// Rule: on a phone a book's hub is chosen, or begun, by a finger from the same list as "Go to a note or
// book": over the whole screen, with nothing under 44 px and no keys told of. Back and Close put the
// writer back at the row they pressed, with nothing chosen.
import { expect, test } from '@playwright/test';
import { note, vault } from './support.mjs';

/** Set to a folder to keep a picture of the list. */
const SHOTS = process.env.PHONE_SHOTS;

let v;
test.beforeEach(async () => {
  v = await vault({
    'projects/Salt road.html': note('Salt road', '<p>The one about the carts.</p>', 'project'),
    'projects/Crossing.html': note('Crossing', '<p>The one about the ferry.</p>', 'project'),
    'lore/Harbour.html': note('Harbour', '<p>The harbour keeps nine lamps.</p>'),
  });
});
test.afterEach(async () => { await v?.close(); });

const dialog = (page) => page.getByRole('dialog', { name: 'Choose this book’s hub' });
const rows = (page) => dialog(page).getByRole('option');
const hub = (page) => page.locator('#nav-pane .hoard-hub-name');
const pages = async (page) => {
  await page.locator('#pocket-chapters').tap();
  await page.getByRole('tab', { name: 'Pages' }).tap();
};

test('the hub is chosen by a finger, Back leaves it as it was, and a new one is ready to type in', async () => {
  const { page, errors } = await v.phone();
  await page.locator('#places [data-place=books]').tap();
  await page.locator('#fr-name').fill('Wren Ashby');
  await page.locator('.fr-choice[data-style=pantser]').tap();
  await page.locator('#fr-done').tap();
  await page.locator('.new-book').first().tap();
  await expect(page.locator('#tp-title')).toBeFocused();
  await page.keyboard.type('Crossing');
  await page.keyboard.press('Enter');
  await pages(page);

  await hub(page).tap();
  await expect(rows(page)).toHaveText(['Crossing Has this book’s name, in Projects', 'Salt road Projects', 'Make a new hub named “Crossing-(project)” In Projects']);
  const seen = await dialog(page).evaluate((el) => {
    const box = (at) => at.getBoundingClientRect();
    const shown = (selector) => [...el.querySelectorAll(selector)].filter((at) => at.checkVisibility());
    return {
      fills: [box(el).left, box(el).top, Math.round(box(el).right - innerWidth), Math.round(box(el).bottom - innerHeight)],
      low: shown('button, input, [role=option]').filter((at) => box(at).height < 44 || box(at).width < 44).length,
      keys: shown('kbd').length, wide: shown('.palette-row, .palette-list').filter((at) => at.scrollWidth > at.clientWidth).length,
    };
  });
  expect(seen).toEqual({ fills: [0, 0, 0, 0], low: 0, keys: 0, wide: 0 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/hub-choose-phone.png` });
  for (const leave of [() => page.goBack(), () => dialog(page).getByRole('button', { name: 'Close' }).tap()]) {
    await leave();
    await expect(dialog(page)).toHaveCount(0);
    await expect(hub(page)).toBeInViewport({ ratio: 1 });
    await expect(hub(page)).toBeFocused();
    await expect(hub(page)).toHaveText('Choose this book’s hub');
    await hub(page).tap();
    await expect(rows(page)).toHaveCount(3);
  }
  await rows(page).filter({ hasText: 'Salt road' }).tap();
  await expect(page.locator('#split-body')).toContainText('The one about the carts.');
  await expect.poll(() => page.evaluate(() => book.hub)).toBe('projects/Salt road.html');

  await page.goBack();
  await expect(page.locator('#split-body')).toBeHidden();
  await pages(page);
  await page.locator('#nav-pane .hoard-hub-more').tap();
  await page.getByRole('menuitem', { name: 'Choose another hub…' }).tap();
  await expect(rows(page).nth(1)).toHaveText('Salt road The book’s hub, in Projects');
  await rows(page).last().tap();
  await expect(page.locator('#split-body .cm-content')).toBeFocused();
  await page.keyboard.type('Two boats, one rope.');
  await expect.poll(() => { try { return v.read('projects/Crossing-(project).html'); } catch { return ''; } }).toContain('Two boats, one rope.');
  await expect.poll(() => page.evaluate(() => book.hub)).toBe('projects/Crossing-(project).html');
  expect(errors).toEqual([]);
});

// Rule: on a phone the names with no note are a list of the Notes section, reached by its row and
// left by Back; a note is started and a slip pointed from it on the server, with a thumb and with
// nothing cut off, and with no connection it says that it could not be read and never that there are none.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { small } from '../support/looks.mjs';
import { ACT, entries, ENTRIES, entry, LINKED, LIST, TITLE, way, WINTER } from '../support/unwritten.mjs';
import { vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `list-${name}-phone.png`) }); };

let v;
test.beforeEach(async () => { v = await vault(LINKED); });
test.afterEach(async () => { await v?.close(); });

const title = (page) => page.locator(TITLE);
const button = (page, name) => page.getByRole('button', { name, exact: true });
const read = (id) => { try { return v.read(id); } catch { return ''; } };
async function openList(page) {
  await expect(way(page)).toHaveAccessibleName('Not written yet, 5 names');
  await way(page).tap();
  await expect(title(page)).toHaveText('Not written yet (5)');
}

for (const width of [412, 320]) {
  test(`the list is read, a note started from it and a slip pointed, at ${width} pixels`, async () => {
    const { page, errors } = await v.phone();
    await page.setViewportSize({ width, height: 800 });
    expect((await way(page).boundingBox()).height).toBeGreaterThanOrEqual(44);
    await shot(page, `row ${width}`);
    await openList(page);
    expect(await entries(page)).toEqual(ENTRIES);
    expect(await small(page, LIST)).toEqual([]);
    const cutOff = () => page.evaluate((list) => [document.documentElement, ...document.querySelectorAll(`.hoard-col-scroll, ${list} :not(.hoard-note-said)`)]
      .filter((el) => el.scrollWidth - el.clientWidth > 1).map((el) => el.className), LIST);
    expect(await cutOff()).toEqual([]);
    await shot(page, `names ${width}`);

    await button(page, 'Start this note Kelp Treaty').tap();
    await expect(title(page)).toHaveText('Kelp Treaty');
    await page.keyboard.type('Signed twice.');
    await expect.poll(() => read('lore/Kelp Treaty.html')).toContain('Signed twice.');
    await page.goBack();
    await expect(way(page)).toHaveAccessibleName('Not written yet, 4 names');
    await way(page).tap();
    await expect(title(page)).toHaveText('Not written yet (4)');

    const was = [ACT, WINTER].map(read);
    await button(page, 'Point to Ferry Tolls in 2 notes Ferry Toll').tap();
    await expect(entry(page, 'Ferry Toll')).toContainText('Ferry Toll now points to Ferry Tolls in 2 notes.');
    expect([ACT, WINTER].map(read)).toEqual(was.map((html) => html.replace('[[Ferry Toll]]', '[[Ferry Tolls|Ferry Toll]]')));
    expect(await cutOff()).toEqual([]);
    await shot(page, `pointed ${width}`);
    await button(page, 'Undo Ferry Toll').tap();
    await expect(button(page, 'Point to Ferry Tolls in 2 notes Ferry Toll')).toBeVisible();
    expect([ACT, WINTER].map(read)).toEqual(was);
    expect(v.git('log', '--format=%an %s', '-2').trim().split('\n')).toEqual(Array(2).fill('Writer Links changed to lead to another page'));
    expect(errors).toEqual([]);
  });
}

test('with no connection it says that it could not be read, over the names it had, and changes nothing', async () => {
  const { context, page } = await v.phone();
  await openList(page);
  await context.setOffline(true);
  await page.goBack();
  await way(page).tap();
  await expect(page.locator(`${LIST} .hoard-status`)).toHaveText(/^This (list could not be read|is taking a while)/, { timeout: 15_000 });
  expect(await entries(page)).toEqual(ENTRIES);
  await button(page, 'Point to Harbour Master Harbor Master').tap();
  await expect(entry(page, 'Harbor Master')).toContainText('Some links may have been changed, or none', { timeout: 30_000 });
  await shot(page, 'offline');
  await context.setOffline(false);
  await button(page, 'Try again').tap();
  await expect(page.locator(`${LIST} .hoard-status`)).toBeHidden({ timeout: 15_000 });
  await expect(title(page)).toHaveText('Not written yet (5)');
  expect(read(ACT)).toBe(LINKED[ACT]);
});

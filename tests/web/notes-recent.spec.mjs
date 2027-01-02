// Rule: on a phone the notes changed lately stand over the folders, four of them until all are asked
// for, with New note at the foot by the thumb; one opened from there is come back to there.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { commitNote, titleOf } from '../support/dated-vault.mjs';
import { contrast, small } from '../support/looks.mjs';
import { finger, note, vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `recent-${name}-phone.png`) }); };

const SHELF = 'shelf@example.invalid';
const DAY = 86_400_000;
const LATELY = [
  ['inbox/Low tide, Thursday.html', 0], ['writing/Low Water/The chain goes up.html', 1], ['lore/Coast/Tide tables.html', 3, SHELF],
  ['lore/Coast/Harbour.html', 4], ['lore/Kraken bones.html', 5, SHELF], ['projects/Ferry timetable.html', 6], ['sources/How tide clocks work.html', 7],
  ['lore/Town/Chandlers’ Row.html', 8], ['lore/Coast/Bell signals.html', 9, SHELF], ['lore/Coast/Gull Rock.html', 10], ['writing/Fog on the slipway.html', 11],
];
const TEN = LATELY.slice(0, 10).map(([id]) => titleOf(id));
const plans = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`projects/Plans/Plan ${i}.html`, note(`Plan ${i}`, '<p>A plan.</p>', 'project')]));
const LATELY_OP = '**/v1/ops/pages.lately';
const lost = (route) => route.abort('internetdisconnected');
let v;
/** The vault with `LATELY` in its history, and `more` notes committed long ago. */
async function dated(more = {}) {
  v = await vault({ 'library.txt': 'x' });
  for (const [id, text] of Object.entries(more)) await commitNote(v.repo, id, Date.now() - 400 * DAY, 'writer', text);
  for (const [id, days, email] of LATELY.toReversed()) await commitNote(v.repo, id, Date.now() - days * DAY - 60_000, 'writer', '<p>The harbour at noon.</p>', email);
  return v.phone();
}
test.afterEach(async () => { await v?.close(); });

const front = (page) => page.locator('#notes-list .hoard-front');
const rows = (page) => front(page).locator('.hoard-front-row');
const titles = (page) => rows(page).locator('.hoard-front-title').allTextContents();
const button = (page, name) => page.getByRole('button', { name, exact: true });
const list = (page) => page.locator('#notes-left');
const folder = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
const inbox = () => v.git('status', '--porcelain', '-uall', '-z') + v.git('log', '--name-only', '--format=', '-z');

test('four notes changed lately are over the folders, all ten when asked for, each a thumb high', async () => {
  const { page, errors } = await dated();
  await expect.poll(() => titles(page)).toEqual(TEN.slice(0, 4));
  await expect(rows(page).nth(0)).toHaveAccessibleName(/^Low tide, Thursday Inbox, today \d/);
  await expect(rows(page).nth(1)).toHaveAccessibleName('The chain goes up Writing / Low Water, yesterday');
  await expect(rows(page).nth(2)).toHaveAccessibleName(/^Tide tables Lore \/ Coast, by the librarian, \w/);
  const [last, heading, first] = [await rows(page).nth(3).boundingBox(), await front(page).getByRole('heading', { name: 'Folders' }).boundingBox(), await folder(page, 'lore').boundingBox()];
  expect(last.y + last.height).toBeLessThanOrEqual(heading.y);
  expect(heading.y + heading.height).toBeLessThanOrEqual(first.y + 1);
  // the names with no note have their row between the two
  const names = await page.locator('#notes-list').getByRole('button', { name: /^Not written yet/ }).boundingBox();
  expect(last.y + last.height).toBeLessThanOrEqual(names.y);
  expect(names.y + names.height).toBeLessThanOrEqual(heading.y);
  await shot(page, 'four');
  await button(page, 'Show all ten').tap();
  await expect.poll(() => titles(page)).toEqual(TEN);
  for (const row of await rows(page).all()) expect((await row.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await shot(page, 'ten');
  await button(page, 'Show four').tap();
  await expect(rows(page)).toHaveCount(4);
  // a filter is about every note, so what is over it goes
  await page.locator('#notes-list .hoard-tree-filter-input').fill('gull');
  await expect(front(page)).toBeHidden();
  await page.locator('#notes-list .hoard-tree-filter-input').fill('');
  await expect(rows(page)).toHaveCount(4);
  expect(errors).toEqual([]);
});

test('the note a finger lifts from is the one it came down on, though one changed since came over it', async () => {
  const { page, errors } = await dated();
  await expect.poll(() => titles(page)).toEqual(TEN.slice(0, 4));
  const hand = await finger(page);
  // the answer that has the new note waits until the finger is down, however long the read took: a finger
  // held for that read would become a long press, which opens nothing
  let held;
  await page.route(LATELY_OP, async (route) => {
    const { name, read, down } = held;
    const response = await route.fetch();
    if ((await response.text()).includes(name)) {
      read.resolve();
      await down.promise;
    }
    await route.fulfill({ response });
  });
  for (const [n, name] of ['One', 'Two', 'Three'].entries()) {
    const pressed = (await titles(page))[0];
    held = { name, read: Promise.withResolvers(), down: Promise.withResolvers() };
    await commitNote(v.repo, `inbox/${name}.html`, Date.now() - (3 - n) * 1_000, 'writer', '<p>New.</p>');
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
    await held.read.promise;
    expect((await titles(page))[0]).toBe(pressed);
    await hand.down(rows(page).nth(0));
    const told = page.waitForResponse(LATELY_OP);
    held.down.resolve();
    await (await told).finished();
    await page.waitForTimeout(100);
    expect((await titles(page))[0]).toBe(pressed);
    await hand.up();
    await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText(pressed);
    await button(page, 'All notes').tap();
    await expect.poll(async () => (await titles(page))[0]).toBe(name);
  }
  await page.unrouteAll({ behavior: 'wait' });
  expect(errors).toEqual([]);
});

test('one opened from there is come back to there, by All notes and by the phone\'s own Back, the list as it was left', async () => {
  const { page, errors } = await dated(plans(30));
  await button(page, 'Show all ten').tap();
  await rows(page).nth(9).scrollIntoViewIfNeeded();
  const at = () => rows(page).nth(9).evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const was = await at();
  for (const back of [() => button(page, 'All notes').tap(), () => page.goBack()]) {
    await rows(page).nth(9).tap();
    await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText('Gull Rock');
    await expect(list(page)).toBeHidden();
    await back();
    await expect(list(page)).toBeVisible();
    await expect(rows(page).nth(9)).toHaveAttribute('aria-current', 'page');
    await expect(rows(page)).toHaveCount(10);
    expect(Math.abs(await at() - was)).toBeLessThanOrEqual(1);
  }
  // opened from its folder it is shown there, as before
  await folder(page, 'inbox').tap();
  await folder(page, 'inbox/Low tide, Thursday.html').tap();
  await button(page, 'All notes').tap();
  await expect(folder(page, 'inbox/Low tide, Thursday.html')).toBeInViewport();
  await expect(front(page).locator('[aria-current]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('New note at the foot starts one in the inbox, and what is typed is at the head of the list', async () => {
  const { page, errors } = await dated(plans(30));
  const start = button(page, 'New note');
  const box = await start.boundingBox();
  const { height } = page.viewportSize();
  expect(box.height).toBeGreaterThanOrEqual(48);
  expect(height - box.y - box.height, 'by the thumb').toBeLessThan(140);
  // it stays there as the list is scrolled
  await folder(page, 'projects').tap();
  await folder(page, 'projects').scrollIntoViewIfNeeded();
  expect(Math.round((await start.boundingBox()).y)).toBe(Math.round(box.y));
  await start.tap();
  await expect(list(page)).toBeHidden();
  await page.locator('.hoard-note-editor .cm-content').tap();
  await page.keyboard.type('Rope and tar');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Two coils.');
  await expect.poll(inbox).toContain('inbox/Rope and tar.html');
  await button(page, 'All notes').tap();
  await expect.poll(() => titles(page)).toEqual(['Rope and tar', ...TEN.slice(0, 3)]);
  expect(errors).toEqual([]);
});

test('typed from the tap on, every letter is in the new note though the list is slow, which is said; and one who goes on elsewhere stays there', async () => {
  const { page, errors } = await dated(plans(30));
  await expect(rows(page)).toHaveCount(4);
  let answer = () => {};
  const slow = async () => {
    const waits = new Promise((resolve) => { answer = resolve; });
    await page.route('**/v1/ops/pages.list', async (route) => { await waits; await route.continue(); });
  };
  const hint = page.locator('#hint:not([hidden])');
  await slow();
  await button(page, 'New note').tap();
  await page.keyboard.type('Rope', { delay: 40 });
  await expect(hint).toHaveText('The note is taking a while to show. What you type goes in it.', { timeout: 4500 });
  await page.keyboard.type(' and tar', { delay: 40 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('Two', { delay: 40 });
  answer();
  await expect(page.locator('#notes-page .cm-content')).toBeFocused();
  await page.keyboard.type(' coils.', { delay: 40 });
  await expect.poll(() => { try { return v.read('inbox/Rope and tar.html'); } catch { return ''; } }).toContain('<h1>Rope and tar</h1>\n<p>Two coils.</p>');
  await button(page, 'All notes').tap();
  await page.unrouteAll({ behavior: 'wait' });
  await page.waitForTimeout(1500);
  await slow();
  await button(page, 'New note').tap();
  await page.keyboard.type('Bell', { delay: 40 });
  const filter = page.locator('#notes-list').getByLabel('Filter');
  await filter.tap();
  await page.keyboard.type('har', { delay: 40 });
  answer();
  await page.keyboard.type('bour', { delay: 40 });
  await expect(hint).toHaveText('What you typed is in a new note, “Bell”, in inbox.');
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue('harbour');
  expect(v.read('inbox/Bell.html')).toContain('<h1>Bell</h1>');
  expect(errors).toEqual([]);
});

test('what the server cannot answer is told there with Try again, and the rows it had stay', async () => {
  const { page } = await dated();
  await expect(rows(page)).toHaveCount(4);
  await page.route(LATELY_OP, lost);
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await expect(front(page).locator('[role=alert]')).toHaveText('The notes changed lately could not be read: the server does not answer.', { timeout: 15_000 });
  await expect(rows(page)).toHaveCount(4);
  expect((await contrast(page, '#notes-list .hoard-front')).faint).toEqual([]);
  await shot(page, 'failed');
  await page.unroute(LATELY_OP);
  await front(page).getByRole('button', { name: 'Try again' }).tap();
  await expect(front(page).locator('[role=alert]')).toBeHidden();
  await expect(rows(page)).toHaveCount(4);
  await expect(front(page).getByRole('button', { name: 'Try again' })).toBeHidden();
});

test('its words can be read and its rows and buttons hit, in the dark and in the light', async () => {
  const { page } = await dated();
  await expect(rows(page)).toHaveCount(4);
  for (const look of ['night', 'light']) {
    await page.evaluate((to) => { document.body.classList.remove('night', 'light'); document.body.classList.add(to); }, look);
    const { faint, seen } = await contrast(page, '#notes-list :is(.hoard-front, .hoard-tree-head)');
    expect(faint, look).toEqual([]);
    expect(seen, look).toBeGreaterThan(10);
    expect(await small(page, '#notes-list :is(.hoard-front, .hoard-tree-head)'), look).toEqual([]);
    expect(await page.evaluate(() => { const el = document.querySelector('#notes-list .hoard-tree-body'); return el.scrollWidth - el.clientWidth; })).toBe(0);
    await shot(page, look);
  }
});

test('where the list does not read either it is said once, and one Try again reads both', async () => {
  const { page } = await dated();
  await expect(rows(page)).toHaveCount(4);
  const said = page.locator('#notes-list [role=alert]:visible');
  const again = page.locator('#notes-list .hoard-again:visible');
  const both = '**/v1/ops/pages.l*'; // pages.list and pages.lately
  const onlyTheList = async () => {
    await expect(front(page).locator('[role=alert]')).toHaveText(/could not be read/, { timeout: 20_000 });
    await expect(said).toHaveText('Your notes could not be read: the server does not answer.', { timeout: 20_000 });
    await expect(again).toHaveCount(1);
  };
  const oneTryAgain = async () => {
    // the look that follows each read a second later is over, so that only Try again reads them
    await page.waitForTimeout(2500);
    await page.unroute(both);
    await again.tap();
    await expect(said).toHaveCount(0);
    await expect(front(page).locator('[role=alert]')).toHaveText('');
    await expect(rows(page)).toHaveCount(4);
  };
  await page.route(both, lost);
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await onlyTheList();
  await expect(rows(page)).toHaveCount(4);
  await oneTryAgain();
  await page.route(both, lost);
  await page.reload();
  await onlyTheList();
  await expect(page.locator('#notes-list').getByRole('heading', { name: 'Recently changed' })).toBeHidden();
  await shot(page, 'failed-first');
  await oneTryAgain();
});

test('a vault with no notes says so once, in the list, with New note under it', async () => {
  v = await vault({ 'library.txt': 'x' });
  const { page } = await v.phone();
  await expect(page.locator('#notes-list')).toContainText('No notes yet.');
  await expect(front(page)).toBeHidden();
  await expect(button(page, 'New note')).toBeInViewport();
  await shot(page, 'empty');
});

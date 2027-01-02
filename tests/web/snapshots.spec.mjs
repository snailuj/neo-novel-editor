// Rules: in a browser on a wide screen the Darlings tab lists a book's older versions, and a narrow
// one has no list. Restoring gives back exactly the earlier words and undo gives the later ones back;
// a save refused on the way loses neither. What was taken is there after a reload and in any other
// browser, and is committed with the rest of the writer's words.
//   npm run test:web -- --trace off snapshots.spec
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.SNAPSHOT_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `snapshots-${name}.png`) }); };

const BOOK = 'book-tide-1';
const FIRST = '<p>They came into the harbour at first light.</p><p>Nobody was waiting on the quay.</p>';
const SECOND = '<p>The <em>second</em> chapter, left alone.</p>';
const chapter = (id) => `${BOOK}/chapters/${id}.html`;

// two old versions: the start of a day, which NEO drops after 30 days, and one the writer took
// later, which holds only the chapter that had changed by then
const OLD_DAY = `${BOOK}/snapshots/20200301T080000Z-d-2-20-aaaa`;
const OLD_KEPT = `${BOOK}/snapshots/20200302T080000Z-k-1-9-bbbb`;
const meta = (at, kind) => JSON.stringify({ v: 1, at, kind, chapterOrder: ['c1', 'c2'], chapterTitles: { c1: 'Landing', c2: 'Ashore' } });
const OLD = {
  [`${OLD_DAY}/c1.html`]: '<p>The first draft of the landing.</p>',
  [`${OLD_DAY}/c2.html`]: SECOND,
  [`${OLD_DAY}/snapshot.json`]: meta('2020-03-01T08:00:00.000Z', 'd'),
  [`${OLD_KEPT}/c1.html`]: FIRST,
  [`${OLD_KEPT}/snapshot.json`]: meta('2020-03-02T08:00:00.000Z', 'k'),
};

let v;
// the server commits after a pause in the writing; here a short one
const idle = process.env.NEO_SERVER_IDLE_SECONDS;
test.beforeAll(() => { process.env.NEO_SERVER_IDLE_SECONDS = '2'; });
test.afterAll(() => {
  if (idle === undefined) delete process.env.NEO_SERVER_IDLE_SECONDS;
  else process.env.NEO_SERVER_IDLE_SECONDS = idle;
});
const start = async (more = {}) => {
  v = await vault({
    'library.json': JSON.stringify({ firstRunDone: true, authorName: 'Wren Ashby', penNames: [], pageTheme: 'night', outlineView: 'list', hintShown: true, shelves: [{ id: 'shelf-1', name: 'Shelf', bookIds: [BOOK] }] }),
    [`${BOOK}/book.json`]: JSON.stringify({ id: BOOK, title: 'The Tide', chapterOrder: ['c1', 'c2'], chapterTitles: { c1: 'Landing', c2: 'Ashore' }, wordCount: 20, created: 1, modified: 1 }),
    [chapter('c1')]: FIRST,
    [chapter('c2')]: SECOND,
    ...more,
  });
};
test.beforeEach(({}, info) => start(info.title.startsWith('a version past its 30 days') ? OLD : {}));
test.afterEach(async () => { await v?.close(); });

const computer = (options = {}) => v.phone({ device: 'Desktop Chrome', ...options });
const body = (page, id = 'c1') => page.locator(`.chapter[data-id="${id}"] .chapter-body`);
const darlings = (page) => page.locator('#tabs .tab[data-tab=darlings]');
const list = (page) => page.locator('#snap-list');
const versions = (page) => list(page).locator('.snap-item:not(.snap-darlings)');
const view = (page) => page.locator('#snap-view');

async function open(page) {
  await page.locator(`.book[data-book-id="${BOOK}"]`).click();
  await expect(body(page)).toBeVisible();
}

/** The snapshot folders the server holds, oldest first. */
const folders = () => {
  const dir = path.join(v.repo, BOOK, 'snapshots');
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};
const kinds = () => folders().map((name) => name.split('-')[1]);

/** ⌘S, and the wait until the server holds the whole of the new one (an old one may go meanwhile). */
async function take(page) {
  const had = new Set(folders());
  await page.keyboard.press('Control+s');
  await expect.poll(() => folders().filter((name) => !had.has(name) && fs.existsSync(path.join(v.repo, BOOK, 'snapshots', name, 'snapshot.json'))).length).toBe(1);
}

/** Puts other words in place of the first chapter's, and waits until the server has them. */
async function rewrite(page, words) {
  await body(page).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type(words);
  await expect.poll(() => v.read(chapter('c1'))).toContain(words);
}

/** The oldest version the list holds, on the page. */
async function showOldest(page) {
  await darlings(page).click();
  await versions(page).last().click();
  await expect(view(page)).toBeVisible();
}

const onPage = (page, id = 'c1') => page.evaluate((chId) => chapterHTML[chId], id);

for (const [how, restore] of [
  ['one chapter', (page) => view(page).locator('.snap-chapter[data-id=c1]').getByRole('button', { name: 'Restore This Chapter' }).click()],
  ['the whole book', (page) => view(page).getByRole('button', { name: 'Restore Whole Book' }).click()],
]) {
  test(`restoring ${how} gives back exactly the earlier words, and undo gives the later ones back`, async () => {
    const { page, errors } = await computer();
    await open(page);
    await take(page);
    await rewrite(page, 'A different morning altogether.');
    const later = v.read(chapter('c1'));
    await showOldest(page);
    await expect(view(page).locator('.snap-chapter[data-id=c1] .snap-body')).toContainText('Nobody was waiting on the quay.');
    await shot(page, 'page-view');
    await restore(page);
    await expect(body(page)).toContainText('Nobody was waiting on the quay.');
    await expect.poll(() => v.read(chapter('c1'))).toBe(FIRST);
    expect(await onPage(page)).toBe(FIRST);
    expect(v.read(chapter('c2'))).toBe(SECOND);
    expect(kinds()).toContain('r');
    await page.keyboard.press('Control+z');
    await expect(body(page)).toHaveText('A different morning altogether.');
    await expect.poll(() => v.read(chapter('c1'))).toBe(later);
    expect(errors).toEqual([]);
  });
}

test('a passage of an older version is set aside as a darling from the right-click menu', async () => {
  const { page, errors } = await computer();
  await open(page);
  await take(page);
  await rewrite(page, 'A different morning altogether.');
  await showOldest(page);
  const passage = view(page).locator('.snap-chapter[data-id=c1] .snap-body p').last();
  await passage.selectText();
  await passage.click({ button: 'right' });
  await page.locator('.pop-menu').getByText('Set Aside as a Darling').click();
  await expect.poll(() => (fs.existsSync(path.join(v.repo, BOOK, 'darlings.json')) ? v.read(`${BOOK}/darlings.json`) : '')).toContain('Nobody was waiting on the quay.');
  await expect(list(page).locator('.snap-darlings')).toContainText('1 darling');
  expect(errors).toEqual([]);
});

/** Makes the server refuse every save of the files `names` matches; returns how many it refused, and a way to stop. */
async function refusing(context, names) {
  const pattern = (url) => names.test(decodeURIComponent(url.pathname));
  let count = 0;
  const handler = (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    count += 1;
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"code":"refused"}' });
  };
  await context.route(pattern, handler);
  return { count: () => count, stop: () => context.unroute(pattern, handler) };
}

test('a restore whose save of the chapter is refused loses neither version', async () => {
  const { context, page } = await computer();
  await open(page);
  await take(page);
  await rewrite(page, 'A different morning altogether.');
  const later = v.read(chapter('c1'));
  await showOldest(page);
  const refused = await refusing(context, /chapters\/c1\.html$/);
  await view(page).locator('.snap-chapter[data-id=c1]').getByRole('button', { name: 'Restore This Chapter' }).click();
  await expect.poll(refused.count).toBeGreaterThan(0);
  // the server still has the later words, and the version taken before the restore has them too
  expect(v.read(chapter('c1'))).toBe(later);
  const before = folders().find((name) => name.split('-')[1] === 'r');
  expect(before, 'a version is taken before the restore').toBeTruthy();
  const held = folders().filter((name) => fs.existsSync(path.join(v.repo, BOOK, 'snapshots', name, 'c1.html')))
    .map((name) => v.read(`${BOOK}/snapshots/${name}/c1.html`));
  expect(held).toContain(later);
  expect(held).toContain(FIRST);
  await expect(body(page)).toContainText('Nobody was waiting on the quay.');
  await refused.stop();
  await page.reload();
  // the words the server would not take were kept in this browser, and go up now
  await expect.poll(() => v.read(chapter('c1')), { timeout: 20_000 }).toBe(FIRST);
});

test('a restore whose version of the book as it stands is refused changes nothing', async () => {
  const { context, page } = await computer();
  await open(page);
  await take(page);
  await rewrite(page, 'A different morning altogether.');
  const later = v.read(chapter('c1'));
  await showOldest(page);
  const refused = await refusing(context, /\/snapshots\//);
  await view(page).locator('.snap-chapter[data-id=c1]').getByRole('button', { name: 'Restore This Chapter' }).click();
  await expect(page.locator('#hint')).toContainText('nothing was changed');
  expect(refused.count()).toBeGreaterThan(0);
  expect(v.read(chapter('c1'))).toBe(later);
  expect(await onPage(page)).toBe(later);
});

test('the list is there after a reload and in a second browser, and the versions are committed', async () => {
  const first = await computer();
  await open(first.page);
  await take(first.page);
  await rewrite(first.page, 'A different morning altogether.');
  await take(first.page);
  await first.page.reload();
  await open(first.page);
  await darlings(first.page).click();
  await expect(versions(first.page)).toHaveCount(2);
  await shot(first.page, 'list');
  const second = await computer();
  await open(second.page);
  await darlings(second.page).click();
  await expect(versions(second.page)).toHaveCount(2);
  await versions(second.page).last().click();
  await expect(view(second.page).locator('.snap-chapter[data-id=c1] .snap-body p')).toHaveText(['They came into the harbour at first light.', 'Nobody was waiting on the quay.']);
  const names = folders().flatMap((name) => fs.readdirSync(path.join(v.repo, BOOK, 'snapshots', name)).map((file) => `${BOOK}/snapshots/${name}/${file}`)).sort();
  await expect.poll(() => v.git('ls-files', `${BOOK}/snapshots`).split('\n').filter(Boolean).sort(), { timeout: 30_000 }).toEqual(names);
  expect([...first.errors, ...second.errors]).toEqual([]);
});

test('a version past its 30 days goes, its chapter handed on first, and git holds both', async () => {
  const { page, errors } = await computer();
  await open(page);
  await take(page);
  await expect.poll(() => v.git('ls-files', OLD_DAY)).toBe('');
  const held = (dir) => v.git('ls-files', dir).split('\n').filter(Boolean).map((name) => path.basename(name)).sort();
  await expect.poll(() => held(OLD_KEPT), { timeout: 30_000 }).toEqual(['c1.html', 'c2.html', 'snapshot.json']);
  expect(v.git('show', `HEAD:${OLD_KEPT}/c2.html`)).toBe(SECOND);
  expect(v.git('status', '--porcelain', '--', `${BOOK}/snapshots`)).toBe('');
  await darlings(page).click();
  await expect(versions(page)).toHaveCount(2);
  expect(errors).toEqual([]);
});

/** One browser that has had the list open, and then another that rewrites the first chapter and takes a version. */
async function twoDesks() {
  const first = await computer();
  await open(first.page);
  await take(first.page);
  await darlings(first.page).click();
  await expect(versions(first.page)).toHaveCount(1);
  await first.page.locator('#tabs .tab[data-tab=manuscript]').click();
  const second = await computer();
  await open(second.page);
  await rewrite(second.page, 'Words from the other desk.');
  await take(second.page);
  return { first, second };
}

test('a browser left open lists what another took, the next time its list is opened', async () => {
  const { first, second } = await twoDesks();
  await darlings(first.page).click();
  await expect(versions(first.page)).toHaveCount(2);
  expect([...first.errors, ...second.errors]).toEqual([]);
});

test('a version taken in a browser left open holds its own words, whatever another took since', async () => {
  const { first, second } = await twoDesks();
  // this one still has the earlier words on its page
  await take(first.page);
  await darlings(first.page).click();
  await versions(first.page).first().click();
  await expect(view(first.page).locator('.snap-chapter[data-id=c1] .snap-body p')).toHaveText(['They came into the harbour at first light.', 'Nobody was waiting on the quay.']);
  expect([...first.errors, ...second.errors]).toEqual([]);
});

/** Once the list has slid in, the page lies wholly beside it: on the screen, and none of it under the list. */
async function expectBeside(page) {
  await expect(page.locator('#side-pane')).toBeInViewport({ ratio: 1 });
  const paper = await page.locator('#aux-paper').boundingBox();
  const pane = await page.locator('#side-pane').boundingBox();
  expect(paper.x).toBeGreaterThanOrEqual(0);
  expect(paper.x + paper.width).toBeLessThanOrEqual(pane.x + 1);
}

for (const [screen, options, listed] of [
  ['a computer', {}, true],
  ['a window 700 px wide', { viewport: { width: 700, height: 800 } }, true],
  ['a window 699 px wide', { viewport: { width: 699, height: 800 } }, false],
  ['a phone', { device: 'Pixel 7' }, false],
]) {
  test(`on ${screen} the Darlings tab ${listed ? 'lists the older versions' : 'has no list of older versions'}`, async () => {
    const { page, errors } = await computer(options);
    await open(page);
    await darlings(page).click();
    await expect(page.locator('#darlings-list')).toBeVisible();
    await expect(list(page)).toBeVisible({ visible: listed });
    if (listed) await expectBeside(page);
    await shot(page, `darlings-${screen.replaceAll(' ', '-')}`);
    expect(errors).toEqual([]);
  });
}

test('a window narrowed past 700 px on Darlings drops the list, and widened shows it again', async () => {
  const { page, errors } = await computer();
  await open(page);
  await darlings(page).click();
  await expect(list(page)).toBeVisible();
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(list(page)).toBeHidden();
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(list(page)).toBeVisible();
  expect(errors).toEqual([]);
});

// Rule: a picture a writer gives a book in the browser is kept with the book, byte for byte, and shows
// wherever the book does; one that cannot be kept leaves the cover as it was and says so.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { vault } from './support.mjs';

// two small pictures, red and blue
const RED = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAGCAIAAABrW6giAAAAEElEQVR4nGM4oaEBRwyUcgAPShpBXFm0rAAAAABJRU5ErkJggg==';
const BLUE = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAGCAIAAABrW6giAAAAEElEQVR4nGPQiDoBRwyUcgCoGh7xxGB2dQAAAABJRU5ErkJggg==';

const book = (id, title, more = {}) => JSON.stringify({ id, title, author: 'Wren Ashby', chapterOrder: ['ch-one'], chapterTitles: {}, wordCount: 5, created: 1, modified: 1, ...more });
const VAULT = {
  'library.json': JSON.stringify({
    firstRunDone: true, authorName: 'Wren Ashby', penNames: [], hintShown: true, features: { penNames: true },
    shelves: [
      { id: 'shelf-1', name: 'Shelf', bookIds: ['book-tide-1'] },
      { id: 'shelf-2', name: 'Bound', bookIds: ['book-front-1', 'book-ebb-1'], binding: { bound: true, numbering: 'through', parked: [] } },
    ],
  }),
  'book-tide-1/book.json': book('book-tide-1', 'The Tide'),
  'book-tide-1/chapters/ch-one.html': '<p>They came into the harbour.</p>',
  'book-front-1/book.json': book('book-front-1', 'Bound', { kind: 'cover' }),
  'book-front-1/chapters/ch-one.html': '<p><br></p>',
  'book-ebb-1/book.json': book('book-ebb-1', 'The Ebb'),
  'book-ebb-1/chapters/ch-one.html': '<p>They went out again.</p>',
};

let v;
let files;
test.beforeEach(async () => {
  v = await vault(VAULT);
  files = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-pictures-'));
});
test.afterEach(async () => {
  await v.close();
  fs.rmSync(files, { recursive: true, force: true });
});

const made = (name, data) => {
  const file = path.join(files, name);
  fs.writeFileSync(file, data);
  return file;
};
const red = () => made('red.png', Buffer.from(RED, 'base64'));
const blue = () => made('blue.PNG', Buffer.from(BLUE, 'base64'));

const TILE = '.book[data-book-id="book-tide-1"]';
async function computer() {
  const opened = await v.phone({ device: 'Desktop Chrome' });
  await expect(opened.page.locator(TILE)).toBeVisible();
  return opened;
}

const meta = (id = 'book-tide-1') => JSON.parse(v.read(`${id}/book.json`));
const pictures = (id = 'book-tide-1') => fs.readdirSync(path.join(v.repo, id)).filter((f) => /^cover-/.test(f));
const kept = (id = 'book-tide-1') => fs.readFileSync(path.join(v.repo, id, meta(id).coverImage)).toString('base64');
const wears = (page, base64, tile = TILE) => expect.poll(() => page.locator(tile).evaluate((el) => el.style.background)).toContain(base64);

/** The book's menu, then "Set cover art…" or "Replace cover art…", then the picker. */
async function pick(page, file, tile = TILE, label = /^(Set|Replace) cover art…/) {
  await page.locator(tile).click({ button: 'right' });
  const asked = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: label }).click();
  await (await asked).setFiles(file);
}

async function drop(page, target, paths) {
  const cdp = await page.context().newCDPSession(page);
  const box = await page.locator(target).boundingBox();
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files: paths, dragOperationsMask: 1 } };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, ...at });
}

test('a picture chosen for a cover is kept with the book and shows in another browser', async () => {
  const { page, errors } = await computer();
  await pick(page, red());
  await expect.poll(() => meta().coverImage ?? '').toMatch(/^cover-\d+\.png$/);
  expect(kept()).toBe(RED);
  await wears(page, RED);
  await wears((await computer()).page, RED);
  expect(errors).toEqual([]);
});

test('a picture dropped on a book is its cover, and a later one takes its place', async () => {
  const { page } = await computer();
  await drop(page, TILE, [red()]);
  await wears(page, RED);
  const first = meta().coverImage;
  await drop(page, TILE, [blue()]);
  await wears(page, BLUE);
  expect(kept()).toBe(BLUE);
  await pick(page, red());
  await wears(page, RED);
  // the one shown until now is kept until the next, and no older one
  expect(pictures().length).toBe(2);
  expect(pictures()).not.toContain(first);
});

test('a bound shelf\'s cover takes a picture from its own menu', async () => {
  const { page } = await computer();
  await pick(page, red(), '.book[data-book-id="book-front-1"]');
  await wears(page, RED, '.book[data-book-id="book-front-1"]');
  expect(kept('book-front-1')).toBe(RED);
});

test('a picture over what the server takes is refused, and the cover stays', async () => {
  const { page } = await computer();
  await drop(page, TILE, [red()]);
  await wears(page, RED);
  const before = meta().coverImage;
  const huge = made('huge.png', Buffer.concat([Buffer.from(RED, 'base64'), Buffer.alloc(50 * 1024 * 1024)]));
  await drop(page, TILE, [huge]);
  await expect(page.locator('#hint')).toHaveText('That picture is over 50 MB. A smaller copy of it will work.');
  expect(meta().coverImage).toBe(before);
  expect(pictures()).toEqual([before]);
});

test('a picture the server does not get leaves the cover as it was, and says so', async () => {
  const { page } = await computer();
  await drop(page, TILE, [red()]);
  await wears(page, RED);
  const before = meta().coverImage;
  await page.route(/\/v1\/files\/book-tide-1\/cover-/, (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
  await drop(page, TILE, [blue()]);
  await expect(page.locator('#hint')).toHaveText('The picture could not be saved. The cover is as it was.');
  expect(meta().coverImage).toBe(before);
  await wears(page, RED);
});

test('Remove cover art takes the picture out of the book', async () => {
  const { page } = await computer();
  await pick(page, red());
  await wears(page, RED);
  await page.locator(TILE).click({ button: 'right' });
  await page.getByRole('button', { name: /^Remove cover art/ }).click();
  await expect.poll(() => meta().coverImage).toBeNull();
  await expect.poll(() => pictures()).toEqual([]);
});

test('a phone offers no picture, and neither offers a painted cover', async () => {
  const { page } = await computer();
  await page.locator(TILE).click({ button: 'right' });
  await expect(page.getByRole('button', { name: /^Set cover art…/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /paint|^Cover\b/i })).toHaveCount(0);
  const phone = await v.phone();
  await phone.page.locator(TILE).dispatchEvent('contextmenu');
  await expect(phone.page.getByRole('button', { name: /^New cover/ })).toBeVisible();
  await expect(phone.page.getByRole('button', { name: /cover art…/ })).toHaveCount(0);
});

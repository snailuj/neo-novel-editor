// The writing page in Chromium as a phone has it: Pixel 7, the real server, and an address that
// is not localhost, so the page is not a secure context.
import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, devices } from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;

let temp; let browser; let server; let url;

function startServer() {
  const host = Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address;
  if (!host) throw new Error('this machine has no address but localhost, where the page would be a secure context');
  const child = spawn(process.execPath, [path.join(root, 'server/main.ts'), '--repo', path.join(temp, 'repo'), '--state', path.join(temp, 'state'), '--host', host, '--port', '0', '--web', path.join(temp, 'www')], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let said = '';
    const read = (chunk) => {
      said += chunk;
      const line = said.split('\n').find((l) => l.includes('"listening"'));
      if (line) resolve({ child, port: JSON.parse(line).address.port, host });
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', (code) => reject(new Error(`the server stopped (${code}): ${said}`)));
  });
}

test.beforeAll(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-phone-'));
  execFileSync('git', ['init', '-q', path.join(temp, 'repo')]);
  execFileSync(process.execPath, [path.join(root, 'tools/web-www.mjs'), '--out', path.join(temp, 'www')], { stdio: 'pipe' });
  server = await startServer();
  url = `http://${server.host}:${server.port}/`;
  browser = await chromium.launch();
});

test.afterAll(async () => {
  await browser?.close();
  server?.child.kill('SIGKILL');
  if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
});

/** Every file the server holds under the library, as { 'a/b.html': text }. */
function library() {
  const base = path.join(temp, 'repo', 'library');
  if (!fs.existsSync(base)) return {};
  return Object.fromEntries(fs.readdirSync(base, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('.neo-tmp-')) // the server's half-written files
    .map((e) => path.join(e.parentPath, e.name))
    .map((full) => [path.relative(base, full), fs.readFileSync(full, 'utf8')]));
}
/** The server's chapter files that hold these words. */
const chaptersWith = (words) => Object.entries(library()).filter(([name, text]) => /(^|\/)ch[^/]*\.html$/.test(name) && text.includes(words)).map(([name]) => name);

/** A phone with its own storage. Anything that throws, or that the page's policy blocks, fails the test. */
async function phone({ context, blocked } = {}) {
  const own = context ?? await browser.newContext({ ...devices['Pixel 7'] });
  if (blocked) await own.route('**/v1/**', (route) => route.abort('connectionrefused'));
  const page = await own.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  // the app's own line for leaving a book before the server has answered a save
  const expected = /Failed to load resource|^save: kept the unconfirmed words of \S+ in this browser$/;
  page.on('console', (m) => { if (m.type() === 'error' && !expected.test(m.text())) errors.push(m.text()); });
  await page.goto(url);
  return { context: own, page, errors };
}

const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `phone-${name}.png`) }); };
const body = (page) => page.locator('.chapter-body').first();

/** Onto the shelf, going through first run when this is a library's first opening. */
async function shelf(page) {
  await expect(page.locator('.new-book, #fr-name').first()).toBeVisible();
  if (await page.locator('#firstrun').isVisible()) {
    await page.locator('#fr-name').fill('Wren Ashby');
    await page.locator('.fr-choice[data-style=pantser]').tap();
    await page.locator('#fr-done').tap();
  }
  await expect(page.locator('#bookshelf-view')).toBeVisible();
}

/** A new book, open, its first chapter ready to type in. */
async function newBook(page) {
  await shelf(page);
  await page.locator('.new-book').first().tap();
  // a new book opens on its title page, and Enter there starts the first chapter
  await expect(page.locator('#tp-title')).toBeFocused();
  await page.keyboard.type('Crossing');
  await page.keyboard.press('Enter');
  await expect(body(page)).toBeVisible();
  return page.evaluate('book.id');
}

async function openBook(page, id) {
  await shelf(page);
  await page.locator(`.book[data-book-id="${id}"]`).tap();
  await expect(body(page)).toBeVisible();
}

/** Types a new paragraph at the end of the first chapter. */
async function type(page, words) {
  await body(page).locator('p').last().tap();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type(words);
}

test('first run leads to a new book, and what is typed there is on the server and still there after a reload', async () => {
  const { page, errors } = await phone();
  expect(await page.evaluate(() => isSecureContext)).toBe(false);
  await newBook(page);
  await body(page).tap();
  await page.keyboard.type('The ferry left at dawn without the two of them.');
  await shot(page, 'typing');
  // reloaded at once, before the page's own save has had its turn
  await page.reload();
  await expect.poll(() => chaptersWith('without the two of them').length).toBe(1);
  await shelf(page);
  await page.locator('.book').first().tap();
  await expect(body(page)).toContainText('The ferry left at dawn without the two of them.');
  expect(errors).toEqual([]);
});

test('a second page editing the same chapter keeps both pages\' words', async () => {
  const first = await phone();
  const id = await newBook(first.page);
  await body(first.page).tap();
  await first.page.keyboard.type('Shared opening line.');
  await expect.poll(() => chaptersWith('Shared opening line.').length).toBe(1);

  const second = await phone();
  await openBook(second.page, id);
  await expect(body(second.page)).toContainText('Shared opening line.');

  await type(first.page, 'Added by the first phone.');
  await expect.poll(() => chaptersWith('Added by the first phone.').length).toBe(1);
  await type(second.page, 'Added by the second phone.');
  await expect.poll(() => chaptersWith('Added by the second phone.').length).toBe(1);
  expect(chaptersWith('Added by the first phone.').length).toBe(1);
  await expect(second.page.locator('.chapter-body').filter({ hasText: 'Added by the first phone.' })).toHaveCount(1);
  await expect(second.page.locator('.chapter-body').filter({ hasText: 'Added by the second phone.' })).toHaveCount(1);
  await shot(second.page, 'conflict');
  expect([...first.errors, ...second.errors]).toEqual([]);
});

test('words typed with the connection down are said to be waiting, and reach the server once it is back', async () => {
  const { context, page, errors } = await phone();
  const id = await newBook(page);
  await body(page).tap();
  await page.keyboard.type('Before the tunnel.');
  await expect.poll(() => chaptersWith('Before the tunnel.').length).toBe(1);
  await context.setOffline(true);
  await type(page, 'Typed inside the tunnel.');
  const line = page.locator('#web-net');
  await expect(line).toContainText('Not connected. Your words are kept in this browser and sent when the server answers.');
  await shot(page, 'offline');
  // the line takes room of its own: the writing starts below it
  const room = await page.evaluate(() => ({
    line: document.querySelector('#web-net').getBoundingClientRect().bottom,
    paper: document.querySelector('#paper-scroll').getBoundingClientRect().top,
  }));
  expect(room.paper).toBeGreaterThanOrEqual(room.line);
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('neo-unsent:')).map((k) => localStorage.getItem(k)).join(''))).toContain('Typed inside the tunnel.');
  expect(chaptersWith('Typed inside the tunnel.')).toEqual([]);
  // the tab is thrown away while still offline, and the page is opened again after reconnecting
  await page.close();
  await context.setOffline(false);
  const again = await phone({ context });
  await expect.poll(() => chaptersWith('Typed inside the tunnel.').length).toBe(1);
  await openBook(again.page, id);
  await expect(body(again.page)).toContainText('Typed inside the tunnel.');
  await expect(again.page.locator('#web-net')).toBeHidden();
  expect(await again.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('neo-unsent:')))).toEqual([]);
  // the app's own report of a save the dead connection refused is the one thing it may log
  expect([...errors, ...again.errors].filter((e) => !/^save:? refused/.test(e))).toEqual([]);
});

test('with the server unreachable at load the page says so, and Try again brings up the library', async () => {
  const before = await phone();
  const id = await newBook(before.page);
  await expect.poll(() => library()['library.json'] ?? '').toContain(id);
  await before.context.close();

  const { context, page } = await phone({ blocked: true });
  const down = page.locator('#web-down');
  await expect(down).toHaveAttribute('role', 'alert');
  await expect(down).toBeVisible();
  await shot(page, 'down');
  const again = down.getByRole('button', { name: 'Try again' });
  await again.tap();
  await expect(down).toBeVisible();
  await expect(again).toBeEnabled();
  await context.unroute('**/v1/**');
  await again.tap();
  await expect(down).toHaveCount(0);
  await shelf(page);
  await expect(page.locator(`.book[data-book-id="${id}"]`)).toBeVisible();
});

test('the Back button goes from the book to the shelf without leaving the page', async () => {
  const { page, errors } = await phone();
  await newBook(page);
  await body(page).tap();
  await page.keyboard.type('Back from here.');
  await page.evaluate(() => { window.stillHere = true; });
  await page.goBack();
  await expect(page.locator('#bookshelf-view')).toBeVisible();
  await expect(page.locator('#editor-view')).toBeHidden();
  expect(await page.evaluate(() => window.stillHere)).toBe(true);
  await expect.poll(() => chaptersWith('Back from here.').length).toBe(1);
  expect(errors).toEqual([]);
});

/** What the app has told the writer in its passing notices, from now on. */
const toasts = (page) => page.evaluate(() => {
  window.told = [];
  const hint = document.getElementById('hint');
  new MutationObserver(() => { if (!hint.hidden) window.told.push(hint.textContent); }).observe(hint, { childList: true, subtree: true, attributes: true });
});
const told = (page) => page.evaluate(() => window.told.filter((words) => /not saved|not be saved/.test(words)));

test('going back to the shelf while a save is slow says nothing, soon after typing or a second after', async () => {
  const { context, page, errors } = await phone();
  const id = await newBook(page);
  await body(page).tap();
  await page.keyboard.type('Across the sound.');
  await expect.poll(() => chaptersWith('Across the sound.').length).toBe(1);
  await context.route('**/v1/files/**', async (route) => {
    if (route.request().method() === 'PUT') await new Promise((resolve) => { setTimeout(resolve, 1500); });
    await route.continue();
  });
  await toasts(page);
  for (const [words, wait] of [['Typed and left at once.', 0], ['Typed and left a second on.', 1100]]) {
    await type(page, words);
    await page.waitForTimeout(wait);
    await page.locator('#back-to-shelf').tap();
    await expect(page.locator('#bookshelf-view')).toBeVisible();
    expect(chaptersWith(words), 'the save had not landed when the book was left').toEqual([]);
    expect(await told(page), words).toEqual([]);
    await expect.poll(() => chaptersWith(words).length).toBe(1);
    await openBook(page, id);
  }
  expect(errors).toEqual([]);
});

test('with the server gone a refused save raises no notice over the line, and leaving the book says where the words are', async () => {
  const { context, page } = await phone();
  await newBook(page);
  await body(page).tap();
  await page.keyboard.type('Ashore.');
  await expect.poll(() => chaptersWith('Ashore.').length).toBe(1);
  await context.route('**/v1/**', (route) => route.abort('connectionrefused'));
  await toasts(page);
  const refused = page.waitForEvent('console', (m) => m.text().startsWith('save: refused'));
  await type(page, 'Nobody to hear this yet.');
  await refused;
  await expect(page.locator('#web-net')).toContainText('Not connected.');
  expect(await told(page)).toEqual([]);
  await page.locator('#back-to-shelf').tap();
  await expect(page.locator('#bookshelf-view')).toBeVisible();
  await expect.poll(() => told(page)).toHaveLength(1);
  expect((await told(page))[0]).toContain('this browser');
});

test('the bar the phone draws round the page takes the colour of the page theme chosen in the app', async () => {
  const { page, errors } = await phone();
  await newBook(page);
  const bar = page.locator('meta[name="theme-color"]');
  for (const [theme, colour] of [['Light', 'rgb(239, 237, 232)'], ['Night', 'rgb(25, 25, 25)']]) {
    await page.locator('#pocket-more').tap();
    await page.locator('#pocket-menu-sheet').getByRole('button', { name: theme, exact: true }).tap();
    await expect(bar).toHaveAttribute('content', colour);
    await page.locator('#pocket-menu-sheet').getByRole('button', { name: 'Done' }).tap();
  }
  expect(errors).toEqual([]);
});

test('Chromium reads each page\'s manifest without complaint, under the page\'s own policy', async () => {
  const { context, page, errors } = await phone();
  const cdp = await context.newCDPSession(page);
  for (const [at, name] of [['', 'Neohoard'], ['capture', 'Quick note']]) {
    await page.goto(url + at);
    const got = await cdp.send('Page.getAppManifest');
    expect([got.errors, got.data && JSON.parse(got.data).name], name).toEqual([[], name]);
  }
  expect(errors).toEqual([]);
});

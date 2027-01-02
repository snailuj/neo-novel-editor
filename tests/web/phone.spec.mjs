// The writing page in Chromium as a phone has it: Pixel 7, the real server, and an address that
// is not localhost, so the page is not a secure context.
import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, devices } from 'playwright';
import { appDevice } from '../support/sign-in.ts';

const root = path.resolve(import.meta.dirname, '../..');
/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;

let temp; let browser; let server; let url;
/** What this file's phones and its own requests sign in as. */
let app;

function startServer() {
  const host = Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address;
  if (!host) throw new Error('this machine has no address but localhost, where the page would be a secure context');
  const child = spawn(process.execPath, [path.join(root, 'server/main.ts'), '--repo', path.join(temp, 'repo'), '--state', path.join(temp, 'state'), '--author', 'Writer <writer@example.invalid>', '--librarian', 'Shelf Hand <shelf@example.invalid>', '--host', host, '--port', '0', '--web', path.join(temp, 'www')], { stdio: ['ignore', 'pipe', 'pipe'] });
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
  app = await appDevice(path.join(temp, 'state'));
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
  const own = context ?? await browser.newContext({ ...devices['Pixel 7'], extraHTTPHeaders: app.headers });
  if (blocked) await own.route(blocked, (route) => route.abort('connectionrefused'));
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

/** Onto the shelf, going through first run when this is a library's first opening. With no books yet the page opens at the notes. */
async function shelf(page) {
  await expect(page.locator('.new-book').first()).toBeAttached();
  const books = page.locator('#places button[data-place="books"]');
  await expect(books).toBeVisible();
  if (!await books.getAttribute('aria-current')) await books.tap();
  await expect(page.locator('.new-book, #fr-name').first()).toBeVisible();
  if (await page.locator('#firstrun').isVisible()) {
    await page.locator('#fr-name').fill('Wren Ashby');
    await page.locator('.fr-choice[data-style=pantser]').tap();
    await page.locator('#fr-done').tap();
    // it goes once what was answered is saved; until then it is a dialog in the way
    await expect(page.locator('#firstrun')).toBeHidden();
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

test('with a keyboard, Ctrl+P lists what the page can do with no menu, runs it where the caret was, and says why the rest can\'t', async () => {
  const { page, errors } = await phone();
  await shelf(page);
  const palette = page.getByRole('dialog', { name: 'Run a command' });
  const row = (words) => palette.getByRole('row', { name: words });
  await page.keyboard.press('Control+p');
  await expect(row(/^Bold In a book/).getByRole('gridcell', { name: 'Bold', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.type('bold');
  await expect(palette.getByText('Open a book first.')).toBeVisible();
  await shot(page, 'palette');
  await palette.getByRole('button', { name: 'Close' }).tap();
  await expect(palette).toHaveCount(0);
  await newBook(page);
  await body(page).tap();
  await page.keyboard.type('The gulls came back');
  await page.keyboard.press('Control+Shift+ArrowLeft');
  await page.keyboard.press('Control+p');
  await page.keyboard.type('bold');
  await row('Bold').tap();
  await expect(body(page).locator('b, strong')).toHaveText('back');
  // a key of the writer's own is set, works, and is in the library on the server
  await page.keyboard.press('Control+p');
  await palette.getByRole('button', { name: 'Change the key of Underline, now Ctrl+U' }).tap();
  await shot(page, 'palette-key');
  await page.keyboard.press('Alt+u');
  await expect(palette.locator('.palette-told')).toContainText('It runs with Alt+U now.');
  await palette.getByRole('button', { name: 'Close' }).tap();
  await page.keyboard.press('Control+u');
  await expect(body(page).locator('u')).toHaveCount(0);
  await page.keyboard.press('Alt+u');
  await expect(body(page).locator('u')).toHaveText('back');
  await expect.poll(() => JSON.parse(library()['library.json'] ?? '{}').ownKeys).toEqual({ 'key/underline': 'Alt+U' });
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

test('with the server unreachable at load the page says so, and its button brings up the library', async () => {
  const before = await phone();
  const id = await newBook(before.page);
  await expect.poll(() => library()['library.json'] ?? '').toContain(id);
  await before.context.close();

  const everything = '**/v1/**';
  const { context, page } = await phone({ blocked: everything });
  const cover = page.locator('#sign-in');
  const unreached = cover.getByRole('alert').filter({ hasText: 'Neohoard cannot reach your server.' });
  await expect(unreached).toBeVisible();
  await shot(page, 'unreached');
  const again = cover.getByRole('button', { name: 'Unlock' });
  await again.tap();
  await expect(unreached).toBeVisible();
  await context.unroute(everything);
  await again.tap();
  await expect(cover).toHaveCount(0);
  await shelf(page);
  await expect(page.locator(`.book[data-book-id="${id}"]`)).toBeVisible();
});

test('with the library unreadable at load the page says so, and Try again brings it up', async () => {
  const before = await phone();
  const id = await newBook(before.page);
  await expect.poll(() => library()['library.json'] ?? '').toContain(id);
  await before.context.close();

  const allButSignIn = (at) => at.pathname.startsWith('/v1/') && !at.pathname.startsWith('/v1/sign-in');
  const { context, page } = await phone({ blocked: allButSignIn });
  const down = page.locator('#web-down');
  await expect(down).toHaveAttribute('role', 'alert');
  await expect(down).toBeVisible();
  await shot(page, 'down');
  const again = down.getByRole('button', { name: 'Try again' });
  await again.tap();
  await expect(down).toBeVisible();
  await expect(again).toBeEnabled();
  await context.unroute(allButSignIn);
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

/** Another device's own calls on the server. */
const api = {
  file: (name) => `${url}v1/files/${name.split('/').map(encodeURIComponent).join('/')}`,
  async etag(name) { return (await app.fetch(this.file(name))).headers.get('etag'); },
  async put(name, text) {
    const res = await app.fetch(this.file(name), { method: 'PUT', body: text, headers: { 'If-Match': await this.etag(name) } });
    expect(res.status).toBe(200);
  },
  async remove(name) { expect((await app.fetch(this.file(name), { method: 'DELETE', headers: { 'If-Match': await this.etag(name) } })).status).toBe(200); },
  async move(from, to) {
    const res = await app.fetch(`${url}v1/moves`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to, ifMatch: (await this.etag(from)).replaceAll('"', '') }) });
    expect(res.status).toBe(200);
  },
};
const holding = (words) => Object.entries(library()).filter(([, text]) => text.includes(words)).map(([name]) => name);

for (const what of ['chapter', 'book']) {
  test(`words typed on in a ${what} another device has deleted are kept in Unsaved, and the page says so`, async () => {
    const { page } = await phone();
    const id = await newBook(page);
    await body(page).tap();
    await page.keyboard.type(`Before the ${what} went.`);
    await expect.poll(() => chaptersWith(`Before the ${what} went.`).length).toBe(1);
    const [chapter] = chaptersWith(`Before the ${what} went.`);
    // the list is saved after the chapter it names
    await expect.poll(() => library()[`${id}/book.json`]).toContain(path.basename(chapter, '.html'));
    if (what === 'chapter') {
      const list = JSON.parse(library()[`${id}/book.json`]);
      await api.put(`${id}/book.json`, JSON.stringify({ ...list, chapterOrder: [], removedChapters: list.chapterOrder }));
      await api.remove(chapter);
    } else {
      const names = Object.keys(library()).filter((name) => name.startsWith(`${id}/`)).sort((a) => (a.endsWith('/book.json') ? 1 : -1));
      for (const name of names) await api.move(name, `Deleted Books/${name}`);
    }
    await type(page, `After the ${what} went.`);
    await expect(page.locator('#web-net')).toContainText('was deleted on another device or in another tab.');
    await expect(page.locator('#web-net')).toContainText(`“Crossing”`);
    await expect(page.locator('#web-net')).toContainText(`Unsaved/${id}-`);
    const kept = holding(`After the ${what} went.`);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/^Unsaved\//);
    expect(Object.keys(library()).filter((name) => name.startsWith(`${id}/`) && (what === 'book' || name === chapter))).toEqual([]);
    await shot(page, `${what}-gone`);
  });
}

for (const where of ['here, before a reload', 'on another device while the book is open here']) {
  test(`a chapter deleted ${where} is back in its file when it is restored from a snapshot`, async () => {
    const { page, errors } = await phone();
    const id = await newBook(page);
    await body(page).tap();
    await page.keyboard.type(`Deleted ${where}.`);
    await expect.poll(() => chaptersWith(`Deleted ${where}.`).length).toBe(1);
    const [chapter] = chaptersWith(`Deleted ${where}.`);
    const chId = path.basename(chapter, '.html');
    const list = () => JSON.parse(library()[`${id}/book.json`]);
    await expect.poll(() => list().chapterOrder).toContain(chId);
    // a second chapter, so there is a book left
    const res = await app.fetch(api.file(`${id}/chapters/ch-stays.html`), { method: 'PUT', body: '<p>This one stays.</p>', headers: { 'If-None-Match': '*' } });
    expect(res.ok).toBe(true);
    await api.put(`${id}/book.json`, JSON.stringify({ ...list(), chapterOrder: [chId, 'ch-stays'] }));
    await page.reload();
    await openBook(page, id);
    await page.evaluate('snapshotStructure("delete")');
    const snapshots = () => Object.keys(library()).filter((name) => name.startsWith(`${id}/`) && name.endsWith('/snapshot.json'));
    await expect.poll(() => snapshots().length).toBeGreaterThan(0);

    if (where.startsWith('here')) {
      await page.evaluate(`(async () => { book.chapterOrder = ['ch-stays']; await saveMeta(); await deleteChapterFile(book.id, '${chId}'); renderChapters(); })()`);
      await expect.poll(() => chapter in library()).toBe(false);
      await page.reload();
      await openBook(page, id);
    } else {
      await api.put(`${id}/book.json`, JSON.stringify({ ...list(), chapterOrder: ['ch-stays'], removedChapters: [chId] }));
      await api.remove(chapter);
      await page.evaluate('refreshFromDisk()'); // as it does by itself every half minute
    }
    await expect.poll(() => page.evaluate('book.chapterOrder')).toEqual(['ch-stays']);

    await page.evaluate(`switchTab('darlings'); showSnapshot(${JSON.stringify(snapshots().at(-1).split('/').at(-2))})`);
    await page.locator(`.snap-chapter[data-id="${chId}"] .snap-one`).first().click();
    await expect.poll(() => list().chapterOrder).toContain(chId);
    await expect.poll(() => library()[chapter] ?? 'no file').toContain(`Deleted ${where}.`);
    await page.waitForTimeout(1500); // a notice would have come by now
    expect(library()[chapter]).toContain(`Deleted ${where}.`);
    expect(holding(`Deleted ${where}.`).filter((name) => name.startsWith('Unsaved/'))).toEqual([]);
    expect(await page.locator('#web-net').textContent()).not.toContain('Unsaved/');
    expect(errors).toEqual([]);
  });
}

test('a page that dies while its writer types without a pause has lost no more than the last two seconds', async () => {
  const { context, page } = await phone();
  await newBook(page);
  await body(page).tap();
  await page.evaluate(() => { document.execCommand('insertText', false, 'The tide turned over the flats again. '.repeat(2800)); });
  await expect.poll(() => chaptersWith('over the flats').length, { timeout: 15_000 }).toBe(1);
  // The app also saves every 20 seconds, pause or no pause. Held off here, so what survives is what the browser kept.
  await page.evaluate(`{ const flush = flushAllSaves; flushAllSaves = (why) => (why === 'tick' ? undefined : flush(why)); }`);
  await page.waitForTimeout(1000);
  const words = Array.from({ length: 40 }, (_, i) => `gull${i},`);
  const times = [];
  for (const word of words) {
    await page.keyboard.type(`${word} `, { delay: 30 });
    times.push(Date.now());
  }
  const died = Date.now();
  expect(chaptersWith('gull20,'), 'the app itself had no pause to save in').toEqual([]);
  const cdp = await context.newCDPSession(page);
  cdp.send('Page.crash').catch(() => {}); // it never answers
  await page.waitForEvent('crash');
  await phone({ context });
  const safe = words.filter((_, i) => died - times[i] > 2500);
  expect(safe.length).toBeGreaterThan(5);
  await expect.poll(() => chaptersWith(safe.at(-1)).length).toBe(1);
  const text = library()[chaptersWith(safe.at(-1))[0]].toLowerCase(); // the first opens a sentence
  expect(safe.filter((word) => !text.includes(word))).toEqual([]);
});

test('what two tabs were told is all there on the next load, until it is dismissed', async () => {
  const one = await phone();
  const id = await newBook(one.page);
  await expect.poll(() => library()[`${id}/book.json`]).toBeTruthy();
  const two = await phone({ context: one.context });
  await shelf(two.page);
  const line = (page) => page.locator('#web-net');
  for (const [{ page }, name] of [[one, 'x1'], [two, 'x2']]) {
    await page.evaluate(([book, ch]) => {
      const entry = { v: 1, kind: 'chapter', path: `${book}/chapters/${ch}.html`, words: `<p>${ch}</p>`, base: null, at: Date.now(), by: 'gone', n: 1, sent: [] };
      localStorage.setItem(`neo-unsent:${entry.path}#gone.1`, JSON.stringify(entry));
      window.dispatchEvent(new Event('online'));
    }, [id, name]);
    await expect(line(page)).toContainText(`${id}-${name}-`);
  }
  await one.page.close();
  await two.page.close();
  const next = await phone({ context: one.context });
  await expect(line(next.page).getByRole('button', { name: 'Dismiss' })).toHaveCount(2);
  for (const left of [1, 0]) {
    await line(next.page).getByRole('button', { name: 'Dismiss' }).first().tap();
    await expect(line(next.page).getByRole('button', { name: 'Dismiss' })).toHaveCount(left);
  }
  await next.page.reload();
  await shelf(next.page);
  await expect(line(next.page)).toBeHidden();
});

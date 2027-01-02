// Rules: over https or localhost the quick capture page, once loaded, opens with no server, and
// what is saved then arrives once; one load is all of one build, and a new build replaces the old.
// Localhost stands in for https here: both are secure contexts, which a service worker needs.
//   npx playwright test -c tests/web/playwright.config.mjs --trace off offline.spec
import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, devices } from 'playwright';
import { appDevice } from '../support/sign-in.ts';

const root = path.resolve(import.meta.dirname, '../..');
/** All the page needs, and no more. */
const HELD = [
  '/capture', '/capture.css', '/capture.js', '/capture.webmanifest', '/fonts/gelasio-latin-400-normal.ttf',
  '/icons/capture-180.png', '/icons/capture-192.png', '/icons/capture-512.png', '/sign-in.css',
];

let temp; let browser; let server; let url; let port = 0;
/** What this file's phones sign in as; the server reads it anew after each restart. */
let app;
const built = (file) => path.join(temp, 'www', file);
const inbox = () => path.join(temp, 'repo', 'library', 'inbox');
const files = () => (fs.existsSync(inbox()) ? fs.readdirSync(inbox()).sort() : []);

function start() {
  const child = spawn(process.execPath, [path.join(root, 'server/main.ts'), '--repo', path.join(temp, 'repo'), '--state', path.join(temp, 'state'), '--author', 'Writer <writer@example.invalid>', '--librarian', 'Shelf Hand <shelf@example.invalid>', '--port', String(port), '--web', path.join(temp, 'www')], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let said = '';
    const read = (chunk) => {
      said += chunk;
      const line = said.split('\n').find((l) => l.includes('"listening"'));
      if (line) { port = JSON.parse(line).address.port; resolve(child); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('exit', (code) => reject(new Error(`the server stopped (${code}): ${said}`)));
  });
}
async function stop() {
  const gone = new Promise((resolve) => { server.once('exit', resolve); });
  server.kill('SIGKILL');
  await gone;
}

const rebuildWorker = () => execFileSync(process.execPath, [path.join(root, 'tools/web-capture-sw.mjs'), path.join(temp, 'www')], { stdio: 'pipe' });
const change = (file, from, to) => {
  const text = fs.readFileSync(built(file), 'utf8');
  if (!text.includes(from)) throw new Error(`${file} has no ${from}`);
  fs.writeFileSync(built(file), text.replace(from, () => to));
};
/** A new build of the page: its heading and its script both say the number. */
function release(n) {
  change('capture.html', /<h1 id="name">[^<]*<\/h1>/.exec(fs.readFileSync(built('capture.html'), 'utf8'))[0], `<h1 id="name">Quick note ${n}</h1>`);
  fs.appendFileSync(built('capture.js'), `\ndocument.documentElement.dataset.build = "${n}";\n`);
}

test.beforeAll(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-offline-'));
  execFileSync('git', ['init', '-q', path.join(temp, 'repo')]);
  execFileSync(process.execPath, [path.join(root, 'tools/web-www.mjs'), '--out', path.join(temp, 'www')], { stdio: 'pipe' });
  server = await start();
  app = await appDevice(path.join(temp, 'state'));
  url = `http://localhost:${port}/capture`;
  browser = await chromium.launch();
});

test.afterAll(async () => {
  await browser?.close();
  server?.kill('SIGKILL');
  if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
});

async function phone() {
  const context = await browser.newContext({ ...devices['Pixel 7'], extraHTTPHeaders: app.headers });
  const errors = [];
  const open = async (at = url) => {
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.goto(at);
    return page;
  };
  return { context, errors, open };
}

const ready = (page) => page.evaluate(async () => { await navigator.serviceWorker.ready; });
const stored = (page) => page.evaluate(async () => Promise.all((await caches.keys()).map(async (name) => (
  [name, (await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname).sort()]
))));
/** The number the heading says and the number the script left: one build when they agree. */
const build = (page) => page.evaluate(() => [document.getElementById('name').textContent, document.documentElement.dataset.build ?? '']);
/** The browser looks for a new worker as a page opens; this waits for what it found to settle. */
const lookedForNew = (page) => page.evaluate(async () => {
  const registration = await navigator.serviceWorker.getRegistration();
  await registration.update().catch(() => {});
  const found = registration.installing;
  if (found) await new Promise((resolve) => { found.addEventListener('statechange', () => { if (found.state !== 'installing') resolve(); }); });
  return registration.waiting !== null;
});

test('loaded once, the quick note opens with no server, and what is saved then arrives once', async () => {
  const { context, errors, open } = await phone();
  const first = await open();
  await ready(first);
  const [[name, held], ...more] = await stored(first);
  expect(name).toMatch(/^capture-[0-9a-f]{16}$/);
  expect([held, more]).toEqual([HELD, []]);
  await first.close();
  await stop();

  const page = await open();
  const box = page.getByRole('textbox', { name: /what's on/i });
  await expect(box).toBeVisible();
  expect(await page.evaluate(async () => (await document.fonts.load('1rem "Neohoard Words"')).map((f) => f.status))).toEqual(['loaded']);
  expect(await page.evaluate(() => getComputedStyle(document.body).display)).toBe('grid'); // the style sheet came too
  await page.getByRole('switch', { name: 'Tick list' }).tap();
  await box.fill('Shopping:\nmilk\nbread');
  await page.getByRole('button', { name: 'Save list' }).tap();
  await expect(page.getByRole('status')).toContainText('Kept on this phone.');
  expect(files()).toEqual([]);
  // the API and the writing page are never answered from the phone
  expect(await page.evaluate(() => fetch('/v1/state').then((r) => r.status, () => 'no answer'))).toBe('no answer');
  const writing = await context.newPage();
  await expect(writing.goto(`http://localhost:${port}/`)).rejects.toThrow(/ERR_CONNECTION_REFUSED/);
  await writing.close();

  server = await start();
  await page.reload();
  await expect.poll(files).toEqual(['Shopping.html']);
  await expect(page.getByRole('status')).not.toContainText('Kept on this phone.');
  await page.reload();
  await expect(page.getByRole('region', { name: 'Recent' }).getByRole('link')).toHaveCount(1);
  expect(files()).toEqual(['Shopping.html']);
  // online, the writing page is still the server's, under no worker
  const shelf = await open(`http://localhost:${port}/`);
  expect(await shelf.evaluate(() => navigator.serviceWorker.controller)).toBe(null);
  expect(errors).toEqual([]);
  await context.close();
});

test('a new build takes over once the page is closed, never mixed with the old, and the old cache goes', async () => {
  const { context, errors, open } = await phone();
  let page = await open();
  await ready(page);
  const [[before]] = await stored(page);
  await page.close();

  release(2);
  rebuildWorker();
  await stop();
  server = await start();
  page = await open();
  expect(await build(page)).toEqual(['Quick note', '']);
  expect(await lookedForNew(page)).toBe(true);
  // for as long as the old page is open, the new worker waits and the old cache stays
  await page.waitForTimeout(1000); // time enough for a worker that did not wait to take over
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).waiting?.state)).toBe('installed');
  expect((await stored(page)).map(([name]) => name)).toContain(before);
  expect((await stored(page)).length).toBe(2);
  await page.close();

  page = await open();
  await expect.poll(() => build(page)).toEqual(['Quick note 2', '2']);
  await expect.poll(async () => (await stored(page)).length).toBe(1);
  const [[after, held]] = await stored(page);
  expect([after === before, held]).toEqual([false, HELD]);
  expect(errors).toEqual([]);
  await context.close();
});

test('a build whose files do not all match it is not taken up, and the page stays as it was', async () => {
  const { context, errors, open } = await phone();
  let page = await open();
  await ready(page);
  const was = await build(page);
  await page.close();

  release(3);
  rebuildWorker();
  release(4); // the script and the heading move on again, the worker does not: a build half made
  await stop();
  server = await start();
  page = await open();
  expect(await lookedForNew(page)).toBe(false);
  await page.close();
  page = await open();
  expect(await build(page)).toEqual(was);
  expect(errors).toEqual([]);
  await context.close();
});

test('a worker that cannot be registered is reported and changes nothing', async () => {
  fs.rmSync(built('capture-sw.js'));
  await stop();
  server = await start();
  const { context } = await phone();
  const watched = await context.newPage();
  const thrown = [];
  watched.on('pageerror', (e) => thrown.push(String(e)));
  const sent = watched.waitForRequest((r) => r.url().endsWith('/v1/log') && /will not open offline/.test(r.postData() ?? ''));
  await watched.goto(url);
  await sent;
  await watched.getByRole('textbox', { name: /what's on/i }).fill('Still here');
  await watched.getByRole('button', { name: 'Save note' }).tap();
  await expect(watched.getByRole('status')).toHaveText('Saved "Still here".');
  expect(files()).toContain('Still here.html');
  expect(thrown).toEqual([]);
  await context.close();
});

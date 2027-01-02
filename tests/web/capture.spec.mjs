// The quick capture page in Chromium as a phone has it: Pixel 7, the real server, and an address
// that is not localhost, so the page is not a secure context.
import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, devices } from 'playwright';
import { appDevice } from '../support/sign-in.ts';

const root = path.resolve(import.meta.dirname, '../..');
/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.CAPTURE_SHOTS;

let temp; let browser; let server; let url;
/** What this file's phones and its own requests sign in as. */
let app;
const inbox = () => path.join(temp, 'repo', 'library', 'inbox');
const files = () => (fs.existsSync(inbox()) ? fs.readdirSync(inbox()).sort() : []);
const file = (name) => fs.readFileSync(path.join(inbox(), name), 'utf8');
const lines = (name) => file(name).split('\n').filter((l) => /^<(li|p)/.test(l));

function startServer(port = 0) {
  const host = Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address;
  if (!host) throw new Error('this machine has no address but localhost, where the page would be a secure context');
  const child = spawn(process.execPath, [path.join(root, 'server/main.ts'), '--repo', path.join(temp, 'repo'), '--state', path.join(temp, 'state'), '--author', 'Writer <writer@example.invalid>', '--librarian', 'Shelf Hand <shelf@example.invalid>', '--host', host, '--port', String(port), '--web', path.join(temp, 'www')], { stdio: ['ignore', 'pipe', 'pipe'] });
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
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-capture-'));
  execFileSync('git', ['init', '-q', path.join(temp, 'repo')]);
  execFileSync(process.execPath, [path.join(root, 'tools/web-www.mjs'), '--out', path.join(temp, 'www')], { stdio: 'pipe' });
  server = await startServer();
  app = await appDevice(path.join(temp, 'state'));
  url = `http://${server.host}:${server.port}/capture`;
  browser = await chromium.launch();
});

test.afterAll(async () => {
  await browser?.close();
  server?.child.kill('SIGKILL');
  if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
});

/** Through the server, which would go on listing a file taken off the disk behind its back. */
test.beforeEach(async () => {
  for (const name of files()) {
    const at = `http://${server.host}:${server.port}/v1/files/inbox/${encodeURIComponent(name)}`;
    const { headers } = await app.fetch(at);
    expect((await app.fetch(at, { method: 'DELETE', headers: { 'If-Match': headers.get('etag') } })).status).toBe(200);
  }
});

/** A phone with its own storage. Anything the page's policy blocks, or that throws, fails the test. */
async function phone(options = {}) {
  const context = await browser.newContext({ ...devices['Pixel 7'], extraHTTPHeaders: app.headers, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(url);
  return { context, page, errors, ...parts(page) };
}

/** The view that is not showing holds words too, so only what can be seen counts. */
const seen = (page, text) => page.getByText(text).filter({ visible: true });

const parts = (page) => ({
  box: page.getByRole('textbox', { name: /what's on/i }),
  asList: page.getByRole('switch', { name: 'Tick list' }),
  save: page.getByRole('button', { name: /^(Save (note|list)|Saving)/ }),
  status: page.getByRole('status'),
  alert: page.getByRole('alert'),
  recent: page.getByRole('region', { name: 'Recent' }).getByRole('link'),
  add: page.getByRole('textbox', { name: 'Add an item' }),
  back: page.getByRole('button', { name: 'Back' }),
});

const KEPT = 'Kept on this phone. It will be sent when the server answers. 1 waiting.';

/** What a slip in the code leaves in the words, seen or not, and in names only a screen reader reads. */
const junk = (page) => page.evaluate(() => {
  const named = [...document.querySelectorAll('*')].flatMap((el) => ['aria-label', 'title', 'alt', 'placeholder', 'value'].map((name) => el.getAttribute(name) ?? ''));
  return [document.title, document.body.textContent, ...named].join('\n').match(/\[object \w+\]|\bundefined\b|\bnull\b|\bNaN\b|Invalid Date|\$\{|\{\{/g) ?? [];
});

/** What must hold in every state: no junk text, nothing too small to tap, nothing off to the side. */
async function floor(page, name) {
  expect(await junk(page), name).toEqual([]);
  // not innerWidth: a phone's browser widens that to fit whatever sticks out
  const { small, unnamed, wide } = await page.evaluate((width) => {
    const shown = [...document.querySelectorAll('a, button, input, textarea')].filter((el) => el.checkVisibility());
    const box = (el) => (el.closest('label') ?? el).getBoundingClientRect();
    return {
      small: shown.filter((el) => box(el).height < 44 || box(el).width < 44).map((el) => el.outerHTML.slice(0, 120)),
      unnamed: shown.filter((el) => !(el.labels?.length || el.textContent.trim() || el.getAttribute('aria-label'))).map((el) => el.outerHTML.slice(0, 120)),
      wide: [...document.querySelectorAll('body *')].filter((el) => el.checkVisibility() && (el.getBoundingClientRect().right > width + 1 || el.getBoundingClientRect().left < -1)).map((el) => el.outerHTML.slice(0, 80)),
    };
  }, page.viewportSize().width);
  expect({ small, unnamed, wide }, name).toEqual({ small: [], unnamed: [], wide: [] });
  const [status, alert] = [await page.getByRole('status').textContent(), await page.getByRole('alert').textContent()];
  expect(/^Saved/.test(status) && /not saved|nothing was ticked|will not/i.test(alert), `${name}: "${status}" beside "${alert}"`).toBe(false);
  expect(await page.locator('body').innerText(), name).not.toMatch(/\.\./);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `capture-${name}.png`), animations: 'disabled' });
}

test('the page is ready to type in, and a saved note is a page in the inbox', async () => {
  const { page, box, save, status, recent, errors } = await phone();
  expect(await page.evaluate(() => isSecureContext)).toBe(false);
  await expect(box).toBeFocused();
  await expect(seen(page, 'Nothing here yet.')).toBeVisible();
  await floor(page, 'empty');
  await page.keyboard.type('Call the vet\nabout Rosie & the <bill>');
  await expect(seen(page, 'Title: Call the vet')).toBeVisible();
  await floor(page, 'note');
  await save.tap();
  await expect(status).toHaveText('Saved "Call the vet".');
  await expect(box).toHaveValue('');
  expect(files()).toEqual(['Call the vet.html']);
  expect(lines('Call the vet.html')).toEqual(['<p>Call the vet</p>', '<p>about Rosie &amp; the &lt;bill&gt;</p>']);
  await expect(recent).toHaveCount(1);
  await recent.first().tap();
  await expect(page.getByRole('heading', { name: 'Call the vet' })).toBeFocused();
  await expect(seen(page, 'about Rosie & the <bill>')).toBeVisible();
  await floor(page, 'note-open');
  await page.goBack();
  await expect(recent.first()).toBeFocused();
  expect(errors).toEqual([]);
});

test('a list says what it will be called, drops the markers, and is ticked and added to in place', async () => {
  const { page, box, asList, save, status, recent, add, back, errors } = await phone();
  await asList.tap();
  await box.fill('- Milk\n[ ] Bread\n[x] Tea');
  await expect(seen(page, /^Title: List [A-Z][a-z]+day \d+ [A-Z][a-z]+/)).toBeVisible();
  await box.fill('Shopping:\n- Milk\n[ ] Bread\n[x] Tea');
  await expect(seen(page, 'Title: Shopping')).toBeVisible();
  await expect(save).toHaveText('Save list');
  await floor(page, 'list');
  await save.tap();
  await expect(status).toHaveText('Saved "Shopping".');
  expect(lines('Shopping.html')).toEqual(['<li><input type="checkbox"> Milk</li>', '<li><input type="checkbox"> Bread</li>', '<li><input type="checkbox" checked> Tea</li>']);
  await expect(recent.first()).toContainText('1 of 3 ticked');
  await recent.first().tap();
  await page.locator('#lines').getByText('Bread').tap(); // the words, not the box: the whole row is the target
  await expect(page.getByRole('checkbox', { name: 'Bread' })).toBeChecked();
  await expect(seen(page, '2 of 3 ticked')).toBeVisible();
  await expect.poll(() => lines('Shopping.html')[1]).toBe('<li><input type="checkbox" checked> Bread</li>');
  await add.fill('Jam & butter');
  await page.getByRole('button', { name: 'Add item' }).tap();
  await expect(add).toHaveValue('');
  await expect(status).toHaveText('Saved "Jam & butter".');
  await expect.poll(() => lines('Shopping.html').at(-1)).toBe('<li><input type="checkbox"> Jam &amp; butter</li>');
  await floor(page, 'list-open');
  await page.reload();
  await expect(page.getByRole('checkbox')).toHaveCount(4);
  await back.tap();
  await expect(recent.first()).toContainText('2 of 4 ticked');
  expect(errors).toEqual([]);
});

test('what was typed is there after a reload, with the switch where it was', async () => {
  const { page, box, asList } = await phone();
  await box.fill('Shopping:\nMilk');
  await asList.tap();
  await page.reload();
  await expect(box).toHaveValue('Shopping:\nMilk');
  await expect(asList).toBeChecked();
  await expect(seen(page, 'Title: Shopping')).toBeVisible();
});

test('two tabs keep their words apart, and what a closed tab left is taken up or offered', async () => {
  const { context, page: one, box, errors } = await phone();
  const tab = async () => { const page = await context.newPage(); await page.goto(url); return { page, ...parts(page), more: page.locator('#more') }; };
  let two = await tab();
  await box.fill('A long thought typed in the first tab');
  await two.box.fill('milk');
  await one.reload();
  await expect(box).toHaveValue('A long thought typed in the first tab');
  await one.waitForTimeout(500); // past the time it takes to find out who else is open
  await one.reload();
  await expect(box).toHaveValue('A long thought typed in the first tab');
  await two.page.reload();
  await expect(two.box).toHaveValue('milk');
  await expect(two.more).toBeHidden();
  await one.waitForTimeout(500);

  await one.close();
  const third = await tab();
  await third.box.fill('eggs');
  await two.page.close();
  await third.page.close();
  two = await tab();
  await expect(two.box).toHaveValue('eggs');
  await expect(two.more).toContainText('2 more unsaved notes');
  await floor(two.page, 'left-over');
  await two.more.getByRole('button').tap();
  await expect(two.box).toHaveValue('milk');
  await expect(two.box).toBeFocused();
  await expect(two.more).toContainText('2 more unsaved notes');
  await two.save.tap();
  await expect(two.status).toHaveText('Saved "milk".');
  await two.more.getByRole('button').tap();
  await expect(two.box).toHaveValue('A long thought typed in the first tab');
  await expect(two.more).toContainText('1 more unsaved note');
  await two.save.tap();
  await expect(two.status).toHaveText('Saved "A long thought typed in the first tab".');
  await two.more.getByRole('button', { name: 'Open it' }).tap();
  await expect(two.box).toHaveValue('eggs');
  await expect(two.more).toBeHidden();
  expect(errors).toEqual([]);
});

test('half an item is kept for its own list, through another list, a reload and a list that is gone', async () => {
  const { page, box, asList, save, recent, add, back, status, alert, errors } = await phone();
  await asList.tap();
  for (const name of ['Jobs', 'Shopping']) {
    await box.fill(`${name}:\none`);
    await save.tap();
    await expect(status).toHaveText(`Saved "${name}".`);
  }
  const open = (name) => recent.filter({ hasText: name }).tap();
  await open('Shopping');
  await add.fill('half an item');
  await page.reload();
  await expect(add).toHaveValue('half an item');
  await page.goto(url);
  await open('Jobs');
  await expect(add).toHaveValue('');
  await add.fill('a job');
  await back.tap();
  await open('Shopping');
  await expect(add).toHaveValue('half an item');
  await add.press('Enter');
  await expect(status).toHaveText('Saved "half an item".');
  await back.tap();
  await open('Shopping');
  await expect(add).toHaveValue('');
  // the list goes while the words are still in the box
  const at = '/v1/files/inbox/Jobs.html';
  await page.evaluate(async (path) => { const { headers } = await fetch(path); await fetch(path, { method: 'DELETE', headers: { 'If-Match': headers.get('etag') } }); }, at);
  await page.goto(`${url}#${encodeURIComponent('inbox/Jobs.html')}`);
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(add).toHaveValue('a job');
  await expect(add).toBeVisible();
  await add.press('Enter');
  await expect(alert).toHaveText('"Jobs" is no longer a list in the inbox. What you added is now in a new list with the same name: "a job".');
  await expect.poll(() => files()).toEqual(['Jobs.html', 'Shopping.html']);
  expect(lines('Jobs.html')).toEqual(['<li><input type="checkbox"> a job</li>']);
  expect(errors).toEqual([]);
});

test('a page the server cannot give says so, and does not say that it is opening; one changed by hand is then shown as it is, read-only', async () => {
  const { context, box, save, status } = await phone();
  await box.fill('Torn');
  await save.tap();
  await expect(status).toHaveText('Saved "Torn".');
  const before = file('Torn.html');
  const git = (args, input) => execFileSync('git', ['-C', path.join(temp, 'repo'), ...args], { input }).toString();
  const own = git(['hash-object', '--no-filters', '--stdin'], before).trim();
  fs.writeFileSync(path.join(inbox(), 'Torn.html'), 'changed behind the back of the server');
  const other = await browser.newContext({ ...devices['Pixel 7'], extraHTTPHeaders: app.headers });
  const fresh = await other.newPage();
  const address = '**/v1/files/inbox/Torn.html';
  await fresh.route(address, (route) => route.fulfill({ status: 500, body: '{}' }));
  await fresh.goto(url);
  const link = fresh.getByRole('region', { name: 'Recent' }).getByRole('link', { name: 'Torn' });
  await link.tap();
  await expect(seen(fresh, 'The server did not give this page.')).toBeVisible();
  await expect(seen(fresh, 'The server did not answer')).toHaveCount(0);
  await floor(fresh, 'not-given');
  // the server gives it on the next go: the words made by hand, to read and not to change
  await fresh.unroute(address);
  await parts(fresh).back.tap();
  await link.tap();
  await expect(seen(fresh, 'changed behind the back of the server')).toBeVisible();
  await expect(seen(fresh, 'You can only read this page here. Change it in Neohoard on your computer.')).toBeVisible();
  await expect(seen(fresh, 'The server did not give this page.')).toHaveCount(0);
  await expect(fresh.getByRole('checkbox')).toHaveCount(0);
  await expect(parts(fresh).add).toBeHidden();
  await floor(fresh, 'changed-by-hand');
  expect(file('Torn.html')).toBe('changed behind the back of the server');
  // the note's own words are still held by git, under the version the phone saved
  expect(git(['cat-file', 'blob', own])).toBe(before);
  fs.writeFileSync(path.join(inbox(), 'Torn.html'), before);
  await other.close();
  await context.close();
});

test('a double tap on Save makes one note', async () => {
  const { page, box, save, status } = await phone();
  await box.fill('Once');
  await save.evaluate((b) => { b.click(); b.click(); });
  await expect(status).toHaveText('Saved "Once".');
  await box.fill('Twice');
  await save.dblclick();
  await expect(status).toHaveText('Saved "Twice".');
  await save.tap(); // a finger that bounced, after a server that answered at once
  await expect(box).not.toHaveAttribute('aria-invalid', 'true');
  await page.waitForTimeout(500);
  await expect(status).toHaveText('Saved "Twice".');
  expect(files()).toEqual(['Once.html', 'Twice.html']);
});

test('with no reception the page never says Saved, and everything arrives once it is back', async () => {
  const { context, page, box, asList, save, status, recent, add, back, errors } = await phone();
  await box.fill('Shopping:\nMilk\nBread');
  await asList.tap();
  await save.tap();
  await expect(status).toHaveText('Saved "Shopping".');
  await context.setOffline(true);
  await box.fill('Hardware:\nrope');
  await save.tap();
  await expect(status).toHaveText(KEPT);
  await expect(box).toHaveValue('');
  await expect(recent.first()).toContainText('Not sent yet');
  await floor(page, 'offline');
  await recent.first().tap();
  await page.getByRole('checkbox', { name: 'rope' }).tap();
  await add.fill('nails');
  await add.press('Enter');
  await expect(page.getByRole('checkbox', { name: 'nails' })).toBeVisible();
  await expect(status).toHaveText('Kept on this phone. They will be sent when the server answers. 3 waiting.');
  await back.tap();
  await recent.nth(1).tap();
  await page.getByRole('checkbox', { name: 'Milk' }).tap();
  await expect(seen(page, '1 of 2 ticked')).toBeVisible();
  await expect(status).toHaveText(/4 waiting/);
  await floor(page, 'offline-list');
  expect(files()).toEqual(['Shopping.html']);
  await context.setOffline(false);
  await expect(status).toHaveText('Saved. Nothing is waiting.');
  expect(files()).toEqual(['Hardware.html', 'Shopping.html']);
  expect(lines('Hardware.html')).toEqual(['<li><input type="checkbox" checked> rope</li>', '<li><input type="checkbox"> nails</li>']);
  expect(lines('Shopping.html')).toEqual(['<li><input type="checkbox" checked> Milk</li>', '<li><input type="checkbox"> Bread</li>']);
  expect(errors).toEqual([]);
});

test('a server that is slow to answer is not called Saved, and the box is free meanwhile', async () => {
  const { page, box, save, status } = await phone();
  let release;
  await page.route('**/v1/files/**', async (route) => { await new Promise((resolve) => { release = resolve; }); await route.continue(); });
  await box.fill('Slow');
  await save.tap();
  await expect(save).toBeDisabled();
  await expect(save).toHaveText('Saving\u2026');
  await expect(box).toHaveValue('');
  await expect(status).toHaveText(KEPT);
  await expect(save).toBeEnabled();
  await box.fill('Next thought');
  release();
  await expect(status).toHaveText('Saved. Nothing is waiting.');
  await expect(box).toHaveValue('Next thought');
  expect(files()).toEqual(['Slow.html']);
});

test('a phone that will not store anything keeps the words in the box until the server has them', async () => {
  const { context, page, box, save, status, alert } = await phone();
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
  await page.reload();
  await box.fill('Precious');
  await expect(alert).toHaveText(/This phone will not keep a draft/);
  await context.setOffline(true);
  await save.tap();
  await expect(alert).toHaveText(/Your words are still in the box/);
  await expect(box).toHaveValue('Precious');
  await expect(status).not.toHaveText(/Kept|Saved/);
  await floor(page, 'storage-full');
  await context.setOffline(false);
  await save.tap();
  await expect(status).toHaveText('Saved "Precious".');
  await expect(box).toHaveValue('');
  await expect(alert).toHaveText('');
  expect(files()).toEqual(['Precious.html']);
});

test('saving an empty box asks for words and saves nothing', async () => {
  const { page, box, asList, save } = await phone();
  await save.tap();
  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await expect(box).toHaveAccessibleDescription('Write something first.');
  await asList.tap();
  await box.fill('- ');
  await expect(box).not.toHaveAttribute('aria-invalid', 'true');
  await save.tap();
  await expect(box).toHaveAccessibleDescription('Write something first.');
  await page.waitForTimeout(300);
  expect(files()).toEqual([]);
});

test('everything can be done from a keyboard', async () => {
  const { page, box, asList, save, status, recent, add, back } = await phone();
  const { keyboard } = page;
  await keyboard.type('Jobs:\nroof\ngutter');
  await keyboard.press('Tab');
  while (!(await asList.evaluate((el) => el === document.activeElement))) await keyboard.press('Tab');
  await keyboard.press('Space');
  await expect(asList).toBeChecked();
  await keyboard.press('Tab');
  await expect(save).toBeFocused();
  await keyboard.press('Enter');
  await expect(status).toHaveText('Saved "Jobs".');
  await box.focus();
  await keyboard.press('Tab');
  await expect(recent.first()).toBeFocused();
  await keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Jobs' })).toBeFocused();
  await keyboard.press('Tab');
  await expect(page.getByRole('checkbox', { name: 'roof' })).toBeFocused();
  await keyboard.press('Space');
  await expect(seen(page, '1 of 2 ticked')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'roof' })).toBeFocused();
  await keyboard.press('Tab');
  await keyboard.press('Tab');
  await expect(add).toBeFocused();
  await keyboard.type('paint');
  await keyboard.press('Enter');
  await expect(add).toBeFocused();
  await expect(page.getByRole('checkbox')).toHaveCount(3);
  await expect.poll(() => lines('Jobs.html').length).toBe(3);
  await back.focus();
  await keyboard.press('Enter');
  await expect(recent.first()).toBeFocused();
  await box.focus();
  await keyboard.type('By keys');
  await asList.press('Space');
  await box.press('Control+Enter');
  await expect(status).toHaveText('Saved "By keys".');
});

test('a list changed on another device shows the change, and one it cannot change is read-only', async () => {
  const { page, box, asList, save, recent, add, status, alert } = await phone();
  await asList.tap();
  await box.fill('Shopping:\nMilk\nBread');
  await save.tap();
  await expect(status).toHaveText('Saved "Shopping".');
  const put = async (change) => page.evaluate(async (html) => {
    const at = '/v1/files/inbox/Shopping.html';
    const old = await fetch(at);
    return (await fetch(at, { method: 'PUT', body: html, headers: { 'If-Match': old.headers.get('etag') } })).status;
  }, change);
  await recent.first().tap();
  expect(await put(file('Shopping.html').replace('<ul>', '<p>For Sunday.</p>\n<ul>').replace('Milk', 'Oat milk'))).toBe(200);
  await page.getByRole('checkbox', { name: 'Bread' }).tap();
  await expect(seen(page, 'For Sunday.')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Oat milk' })).toBeVisible();
  await expect.poll(() => lines('Shopping.html').at(-1)).toBe('<li><input type="checkbox" checked> Bread</li>');
  expect(await put('<title>Shopping</title><table><tr><td>Oat milk</td></tr></table>')).toBe(200);
  await page.getByRole('checkbox', { name: 'Oat milk' }).tap();
  await expect(alert).toHaveText(/"Shopping" is no longer a list/);
  await expect(seen(page, 'You can only read this page here')).toBeVisible();
  await expect(seen(page, 'Oat milk')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(add).toBeHidden();
  await floor(page, 'read-only');
  expect(file('Shopping.html')).toContain('<table>');
});

test('no row moves under a finger that is down, and the tap lands on the words it was on', async () => {
  const { context, page, box, asList, save, recent, status, back, errors } = await phone();
  await asList.tap();
  await box.fill('Shopping:\nMilk\nBread\nJam');
  await save.tap();
  await expect(status).toHaveText('Saved "Shopping".');
  const elsewhere = async (name, change) => {
    const at = `http://${server.host}:${server.port}/v1/files/inbox/${encodeURIComponent(name)}`;
    const old = await app.fetch(at);
    const headers = old.ok ? { 'If-Match': old.headers.get('etag') } : { 'If-None-Match': '*' };
    expect((await app.fetch(at, { method: 'PUT', body: change(await old.text()), headers })).status).toBe(200);
  };
  const cdp = await context.newCDPSession(page);
  const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const middle = async (row) => { const { x, y, width, height } = await row.boundingBox(); return { x: x + width / 2, y: y + height / 2 }; };
  /** A page the phone asks for, and has had time to draw. */
  const arrives = async (name) => {
    const read = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(encodeURIComponent(name)));
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await (await read).finished();
    await page.waitForTimeout(150);
  };

  await recent.first().tap();
  const bread = page.locator('#lines li', { hasText: 'Bread' });
  const at = await middle(bread);
  await touch('touchStart', [at]);
  await elsewhere('Shopping.html', (html) => html.replace('<ul>\n', '<ul>\n<li><input type="checkbox"> Eggs</li>\n'));
  await arrives('Shopping.html');
  expect(await middle(bread)).toEqual(at);
  await touch('touchEnd', []);
  await expect(page.getByRole('checkbox', { name: 'Eggs' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Bread' })).toBeChecked();
  await expect.poll(() => lines('Shopping.html').map((l) => /checked/.test(l))).toEqual([false, false, true, false]);

  // the twin: a finger that lifts without a tap, here a scroll, lets the new page in
  await touch('touchStart', [await middle(bread)]);
  await elsewhere('Shopping.html', (html) => html.replace('Milk', 'Oat milk'));
  await arrives('Shopping.html');
  await expect(page.getByRole('checkbox', { name: 'Oat milk' })).toHaveCount(0);
  await touch('touchCancel', []);
  await expect(page.getByRole('checkbox', { name: 'Oat milk' })).toBeVisible();

  // the list of captures is held in the same way
  await back.tap();
  const row = recent.filter({ hasText: 'Shopping' });
  await touch('touchStart', [await middle(row)]);
  await elsewhere('Newer.html', () => '<title>Newer</title><p>Newer</p>');
  await arrives('Newer.html');
  await expect(recent).toHaveCount(1);
  await touch('touchEnd', []);
  await expect(page.getByRole('heading', { name: 'Shopping' })).toBeVisible();
  await back.tap();
  await expect(recent).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('the server away from the start: the page still takes a note, and says why no other is shown', async () => {
  const { page, box, save, status } = await phone();
  await page.route('**/v1/**', (route) => route.abort());
  const unsent = page.getByRole('region', { name: 'Not sent yet' }).getByRole('link');
  await page.reload();
  await expect(seen(page, /Neohoard cannot reach your server/)).toBeVisible();
  await box.fill('Later');
  await save.tap();
  await expect(status).toHaveText(KEPT);
  await expect(unsent).toHaveCount(1);
  await page.reload();
  await expect(unsent).toHaveCount(1);
  await expect(status).toHaveText(KEPT);
  await page.unroute('**/v1/**');
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(status).toHaveText('Saved. Nothing is waiting.');
  expect(files()).toEqual(['Later.html']);
});

test('at twice the size, sideways, wide, right to left, in the dark and in high contrast, nothing is lost and Save stays in reach', async () => {
  const text = 'Shopping for the whole of the long weekend:\nMilk\nBread from the shop on the corner\n[x] Tea';
  for (const [name, options] of Object.entries({
    zoom: { viewport: { width: 206, height: 420 }, deviceScaleFactor: 5.25 },
    dark: { colorScheme: 'dark' },
    sideways: { viewport: { width: 839, height: 412 } },
    keyboard: { viewport: { width: 412, height: 420 } },
    'high-contrast': { forcedColors: 'active' },
    wide: { viewport: { width: 1200, height: 800 } },
    rtl: {},
  })) {
    const { context, page, box, asList, save, recent, status, add } = await phone(options);
    if (name === 'rtl') await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
    if (!(await asList.isChecked())) await asList.tap();
    await box.fill(text);
    await expect(save).toBeInViewport({ ratio: 1 });
    await floor(page, `${name}-typing`);
    const drawn = () => page.evaluate(() => {
      const sheet = document.getElementById('sheet').getBoundingClientRect();
      return [...document.querySelectorAll('#margin .boxed')].map((line) => {
        const { left, right } = line.getBoundingClientRect();
        const gap = Math.abs(parseFloat(getComputedStyle(line, '::before').insetInlineStart));
        const at = getComputedStyle(line).direction === 'rtl' ? right + gap : left - gap;
        return at > sheet.left && at < sheet.right && getComputedStyle(line).direction === getComputedStyle(document.getElementById('text')).direction;
      });
    });
    // polled, because the words move aside for the boxes
    await expect.poll(drawn, `${name}: each item has its box inside the sheet, on the side its words start`).toEqual([true, true, true]);
    await save.tap();
    await expect(status).toHaveText(/^Saved "/);
    await recent.first().tap();
    await expect(add).toBeInViewport({ ratio: 1 });
    await floor(page, `${name}-list-open`);
    await context.close();
  }
});

test('typing goes on where it can be seen, and only the line typed on is drawn again', async () => {
  const { page, box, asList } = await phone({ viewport: { width: 412, height: 420 } });
  await asList.tap();
  await box.focus();
  await page.keyboard.type('Shopping:\nMilk\nBread');
  await page.evaluate(() => { for (const line of document.querySelectorAll('#margin div')) line.kept = true; });
  await page.keyboard.type('rolls\nTea');
  expect(await page.evaluate(() => [...document.querySelectorAll('#margin div')].map((line) => Boolean(line.kept)))).toEqual([true, true, true, false]);
  for (let i = 0; i < 14; i++) {
    await page.keyboard.type(`\nitem ${i}`);
    // the last line of the box is where the caret is
    const { line, dock } = await page.evaluate(() => ({ line: document.querySelector('#margin div:last-child').getBoundingClientRect().bottom, dock: document.getElementById('dock').getBoundingClientRect().top }));
    expect(line, `line ${i}`).toBeLessThanOrEqual(dock);
  }
});

test('the dock lines up with the words above it', async () => {
  for (const viewport of [{ width: 412, height: 839 }, { width: 1200, height: 800 }]) {
    const { context, page, save } = await phone({ viewport });
    const edge = async (part) => { const { x, width } = await part.boundingBox(); return [x, x + width].map(Math.round); };
    const [sheet, dock] = [await edge(page.locator('#sheet')), await edge(page.locator('#dock-writing'))];
    expect(dock).toEqual(sheet);
    expect((await edge(save))[1]).toBe(sheet[1]);
    await context.close();
  }
});

test('where the keyboard covers the page instead of shrinking it, Save rises above it', async () => {
  const { page, box, save } = await phone();
  await page.addInitScript(() => {
    const view = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { value: view });
  });
  await page.reload();
  await box.fill('Milk');
  const bottom = async () => { const { y, height } = await save.boundingBox(); return y + height; };
  const { height } = page.viewportSize();
  expect(await bottom()).toBeGreaterThan(height - 80);
  await page.evaluate(() => { visualViewport.height = innerHeight - 300; visualViewport.dispatchEvent(new Event('resize')); });
  expect(await bottom()).toBeLessThanOrEqual(height - 300);
  await page.evaluate(() => { visualViewport.height = innerHeight; visualViewport.dispatchEvent(new Event('resize')); });
  expect(await bottom()).toBeGreaterThan(height - 80);
});

// The waiting tray in Chromium, on a phone and on a PC: the real server over a scribe store filled
// by scribe's own writer, at an address that is not localhost. Every name and word here is made up.
import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, devices } from 'playwright';
import { appDevice } from '../support/sign-in.ts';
import { compose, composePhoto } from '../../src/scribe/result.ts';
import { openStore } from '../../src/scribe/store.ts';

const root = path.resolve(import.meta.dirname, '../..');
/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.TRAY_SHOTS;

const PHONE = { ...devices['Pixel 7'], deviceScaleFactor: 2 };
const PC = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 };
const WHERE = { locale: 'en-GB', timezoneId: 'Pacific/Auckland' };

let temp; let browser; let built; let memo; let handwriting;
let run; // the server and folders of the test in hand

/** A quiet tone as a WAV, made here because the machines that check a pull request have no ffmpeg. */
function tone(seconds, rate = 8000) {
  const samples = Buffer.alloc(seconds * rate * 2);
  for (let i = 0; i < seconds * rate; i += 1) samples.writeInt16LE(Math.round(6000 * Math.sin((2 * Math.PI * 220 * i) / rate)), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + samples.length, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(samples.length, 40);
  return Buffer.concat([head, samples]);
}

/** As whisper gives it: a stretch of sound and its words; the long wait before the fourth makes a paragraph. */
const said = (words) => words.split('|').map((text, i) => { const from = i * 7500 + (i < 3 ? 0 : 4000); return { from, to: from + 3500 + 3000 * (i < 3), text }; });
const HEARD = said('Idea for the harbour story.|Morwenna finds the ledger in the boathouse, not the attic.|It is wrapped in her father\u2019s oilskin.|Ask Perran what a mooring cost back then.');
const SHED = ['Thursday, on the slipway.', '', 'The tide came in faster than the chart said it would. Jago had the dinghy out of the shed [?] before I had my boots on.', '', 'Write the scene where he will not say who paid for the new [illegible] and she lets it go. Ask Perran [?] about the lamps.'].join('\n');

const at = (day, hour, minute) => Date.UTC(2026, 11, day, hour, minute);

/** What has been dropped, newest first. */
function dropped() {
  return [
    { name: 'Voice 2026-12-24 22.07.wav', bytes: memo, modified: at(24, 9, 7), work: { duration: 31_000 }, heard: HEARD },
    { name: 'IMG_4471.jpg', bytes: handwriting, modified: at(23, 4, 30), read: [SHED] },
    { name: 'walk-home.m4a', bytes: Buffer.from('still being heard'), modified: at(22, 6, 15) },
    { name: 'scan of the programme.heic', bytes: Buffer.from('not a picture'), modified: at(21, 1, 0), work: { state: 'failed', reason: 'This photo could not be opened.' } },
    { name: 'old dictaphone.amr', bytes: Buffer.from('#!AMR\nnot sound'), modified: at(20, 20, 45), work: { duration: 9_000 }, heard: said('Ring the chandler about the blue rope.') },
  ];
}

async function seed(dir, items) {
  const store = await openStore(dir, () => {}, () => 0);
  for (const { name, bytes, modified, work = {}, heard, read } of items) {
    const source = path.join(temp, 'drop', name);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, bytes);
    const sha = createHash('sha256').update(bytes).digest('hex');
    const item = await store.keep(source, sha, { name, size: bytes.length, modified });
    await store.save(Object.assign(item, work));
    if (heard) await store.saveText(sha, compose({ name, length: work.duration, modified, segments: heard }));
    if (read) await store.saveText(sha, composePhoto({ name, modified, pages: read }));
  }
}

const host = Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address;

function startServer(dir, scribe) {
  if (!host) throw new Error('this machine has no address but localhost, where the page would be a secure context');
  const args = ['--repo', path.join(dir, 'repo'), '--state', path.join(dir, 'state'), '--author', 'Writer <writer@example.invalid>', '--librarian', 'Shelf Hand <shelf@example.invalid>', '--host', host, '--port', '0', '--web', built, ...(scribe ? ['--scribe-store', scribe] : [])];
  const child = spawn(process.execPath, [path.join(root, 'server/main.ts'), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let heard = '';
    const listen = (chunk) => {
      heard += chunk;
      const line = heard.split('\n').find((l) => l.includes('"listening"'));
      if (line) resolve({ child, url: `http://${host}:${JSON.parse(line).address.port}/waiting` });
    };
    child.stdout.on('data', listen);
    child.stderr.on('data', listen);
    child.on('exit', (code) => reject(new Error(`the server stopped (${code}): ${heard}`)));
  });
}

/** A server of this test's own. `items` null: the tray is not turned on. */
async function tray(items = dropped()) {
  const dir = fs.mkdtempSync(path.join(temp, 'run-'));
  execFileSync('git', ['init', '-q', path.join(dir, 'repo')]);
  const scribe = items ? path.join(dir, 'scribe') : null;
  if (items) await seed(scribe, items);
  const server = await startServer(dir, scribe);
  // its devices sign in as an app does
  run = { dir, scribe, app: await appDevice(path.join(dir, 'state')), ...server };
  const inbox = path.join(dir, 'repo', 'library', 'inbox');
  return {
    ...run,
    notes: () => (fs.existsSync(inbox) ? fs.readdirSync(inbox).sort() : []),
    note: (name) => fs.readFileSync(path.join(inbox, name), 'utf8'),
  };
}

/** A handwritten page, drawn: lined paper and a chancery hand. */
async function drawPage() {
  const font = fs.readFileSync(path.join(root, 'fonts', 'texgyrechorus-latin-400-normal.otf')).toString('base64');
  const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  const lines = ['Thursday, on the slipway.', '', 'The tide came in faster than the', 'chart said it would. Jago had the', 'dinghy out of the shed before I', 'had my boots on.', '', 'Write the scene where he will not', 'say who paid for the new sail and', 'she lets it go. Ask Perran about', 'the lamps.'];
  await page.setContent(`<style>@font-face{font-family:hand;src:url(data:font/otf;base64,${font})} body{margin:0;width:900px;height:1200px;background:#e9e2d0 repeating-linear-gradient(transparent 0 71px,#9fb3c8 71px 73px);font:46px/73px hand;color:#1d2a52} div{padding:73px 0 0 70px;transform:rotate(-0.8deg)} p{margin:0;height:73px;white-space:nowrap}</style><div>${lines.map((l) => `<p>${l}</p>`).join('')}</div>`);
  await page.evaluate(() => document.fonts.ready);
  const picture = await page.screenshot({ type: 'jpeg', quality: 88 });
  await page.close();
  return picture;
}

test.beforeAll(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-tray-'));
  built = path.join(temp, 'www');
  execFileSync(process.execPath, [path.join(root, 'tools/web-www.mjs'), '--out', built], { stdio: 'pipe' });
  memo = tone(31);
  browser = await chromium.launch();
  handwriting = await drawPage();
});

test.afterEach(() => { run?.child.kill('SIGKILL'); });

test.afterAll(async () => {
  await browser?.close();
  if (temp) fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
});

/** A device with its own storage. Anything the page's policy blocks, or that throws, fails the test. */
async function device(url, options = PHONE) {
  const context = await browser.newContext({ extraHTTPHeaders: run.app.headers, ...options, ...WHERE });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(url);
  return { context, page, errors, ...parts(page) };
}

const parts = (page) => ({
  rows: page.locator('#tray a'),
  row: (words) => page.locator('#tray a').filter({ hasText: words }),
  title: page.getByRole('textbox', { name: 'Title' }),
  text: page.getByRole('textbox', { name: 'Text' }),
  keep: page.getByRole('button', { name: /^Keep|^Keeping/ }),
  aside: page.getByRole('button', { name: /^(Set aside|Put back|Setting aside|Putting back)/ }),
  next: page.getByRole('button', { name: 'Next word to check' }),
  back: page.getByRole('button', { name: 'Back', exact: true }),
  heading: page.locator('#heading'),
  note: page.locator('#note'),
  said: page.locator('#said'),
  wrong: page.locator('#wrong'),
  about: page.locator('#tray-about'),
  /** Why there is no new list: an alert, so that a screen reader is told. */
  trouble: page.locator('#tray').getByRole('alert'),
});

/** What a slip in the code leaves in the words, seen or not, and in names only a screen reader reads. */
const junk = (page) => page.evaluate(() => {
  const named = [...document.querySelectorAll('*')].flatMap((el) => ['aria-label', 'title', 'alt', 'placeholder', 'value'].map((name) => el.getAttribute(name) ?? ''));
  return [document.title, document.body.textContent, ...named].join('\n').match(/\[object \w+\]|\bundefined\b|\bnull\b|\bNaN\b|Invalid Date|\$\{|\{\{/g) ?? [];
});

/** What must hold in every state: no junk text, nothing too small to tap, nothing off to the side. */
async function floor(page, name, shot) {
  expect(await junk(page), name).toEqual([]);
  const { small, unnamed, wide } = await page.evaluate((width) => {
    const shown = [...document.querySelectorAll('a, button, input, textarea, audio')].filter((el) => el.checkVisibility());
    const box = (el) => el.getBoundingClientRect();
    // a zoomed photo is wider than its frame on purpose, and the frame scrolls
    const framed = (el) => el.parentElement.closest('#pane') !== null;
    return {
      small: shown.filter((el) => box(el).height < 44 || box(el).width < 44).map((el) => el.outerHTML.slice(0, 120)),
      unnamed: shown.filter((el) => !(el.labels?.length || el.textContent.trim() || el.getAttribute('aria-label'))).map((el) => el.outerHTML.slice(0, 120)),
      wide: [...document.querySelectorAll('body *')].filter((el) => el.checkVisibility() && !framed(el) && (box(el).right > width + 1 || box(el).left < -1)).map((el) => el.outerHTML.slice(0, 80)),
    };
  }, page.viewportSize().width);
  expect({ small, unnamed, wide }, name).toEqual({ small: [], unnamed: [], wide: [] });
  expect(await page.locator('body').innerText(), name).not.toMatch(/\.\.(?!\.)|\u2014/);
  if (SHOTS && shot) await page.screenshot({ path: path.join(SHOTS, `tray-${shot}.png`), animations: 'disabled' });
}

const selected = (field) => field.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
const boxOf = (page, selector) => page.locator(selector).boundingBox();

for (const [name, options] of [['phone', PHONE], ['pc', PC]]) {
  test(`${name}: the list, a recording played and kept, and a photo read beside its words`, async () => {
    const server = await tray();
    const { page, rows, row, title, text, keep, next, back, heading, note, said, errors } = await device(server.url, options);
    expect(await page.evaluate(() => isSecureContext)).toBe(false);

    await expect(rows).toHaveCount(5);
    await expect(rows.locator('.row-title')).toHaveText(['Idea for the harbour story', 'Thursday, on the slipway', 'Ring the chandler about the blue', 'walk-home.m4a', 'scan of the programme.heic']);
    await expect(page.getByRole('region', { name: 'Being worked on' }).locator('a')).toContainText('walk-home.m4a');
    await expect(page.getByRole('region', { name: 'No text could be made' }).locator('a')).toContainText('This photo could not be opened.');
    await expect(rows.first().locator('.row-facts')).toHaveText(/^Recording, 31 sec \u00b7 24 December( 2026)?, 22:07$/);
    await floor(page, 'list', `${name}-list`);

    // the recording
    await row('Idea for the harbour story').click();
    await expect(heading).toBeFocused();
    await expect(heading).toHaveText(/^Recording, 24 December( 2026)?, 22:07$/);
    const audio = page.locator('audio');
    await expect(audio).toBeVisible();
    // its transcript is the box of words
    await expect(audio).toHaveAttribute('aria-details', 'text');
    await expect.poll(() => audio.evaluate((a) => Math.round(a.duration))).toBe(31);
    await audio.evaluate((a) => a.play());
    await expect.poll(() => audio.evaluate((a) => a.currentTime)).toBeGreaterThan(0);
    await audio.evaluate((a) => { a.pause(); a.currentTime = 20; });
    await expect.poll(() => audio.evaluate((a) => a.currentTime)).toBe(20);
    await expect(title).toHaveValue('Idea for the harbour story');
    await expect(page.locator('#title-about')).toHaveText('Suggested from the first words. Change it if you like.');
    await expect(page.locator('#check')).toBeHidden();
    await expect(page.locator('#remarks')).toContainText('Whisper wrote this; nobody has checked it.');
    await floor(page, 'recording', `${name}-recording`);
    await title.fill('The boathouse ledger');
    await text.fill((await text.inputValue()).replace('oilskin', 'oilskin coat'));
    await expect(page.locator('#text-about')).toHaveText('Your changes stay on this device until you press Keep.');
    await keep.click();
    await expect(said).toHaveText('Kept in your inbox as "The boathouse ledger".');
    await expect(note).toHaveText('This one is a note now, in your inbox: "The boathouse ledger".');
    const link = page.getByRole('link', { name: 'Open the note' });
    await expect(link).toBeFocused();
    await expect(keep).toBeHidden();
    await expect(text).toBeHidden();
    expect(server.notes()).toEqual(['The boathouse ledger.html']);
    expect(server.note('The boathouse ledger.html')).toContain('oilskin coat');
    await floor(page, 'kept', `${name}-kept`);
    await link.click();
    await expect(page.getByRole('heading', { name: 'The boathouse ledger' })).toBeVisible();
    await page.goBack();
    await back.click();
    await expect(page.getByRole('region', { name: 'Kept in the last 30 days' }).locator('a')).toContainText('The boathouse ledger');

    // the photo
    await row('Thursday, on the slipway').click();
    const image = page.getByRole('img', { name: 'Photo of handwriting, IMG_4471.jpg' });
    await expect.poll(() => image.evaluate((i) => i.naturalWidth)).toBe(900);
    const marked = page.locator('#marked');
    await expect(marked).toHaveText('3 words to check');
    await expect(page.locator('#margin mark')).toHaveText(['shed [?]', '[illegible]', 'Perran [?]']);
    for (const word of ['shed [?]', '[illegible]', 'Perran [?]', 'shed [?]']) {
      await next.click();
      await expect(text).toBeFocused();
      expect(await selected(text)).toBe(word);
      // lit, in sight: below the photo where that is above the words
      const lit = await page.locator('#margin mark', { hasText: word }).boundingBox();
      const over = name === 'phone' ? (await boxOf(page, '#media')).y + (await boxOf(page, '#media')).height : 0;
      expect(lit.y).toBeGreaterThanOrEqual(over - 1);
      expect(lit.y + lit.height).toBeLessThanOrEqual((await boxOf(page, '#scroll')).height + 1);
    }
    await page.keyboard.type('shed');
    await expect(marked).toHaveText('2 words to check');
    await page.locator('#scroll').evaluate((el) => { el.scrollTop = 0; });
    const [photo, words] = [await boxOf(page, '#media'), await boxOf(page, '#side')];
    if (name === 'phone') expect(photo.y + photo.height).toBeLessThanOrEqual(words.y + 1);
    else expect(photo.x + photo.width).toBeLessThanOrEqual(words.x + 1);
    const width = async () => (await boxOf(page, '#image')).width;
    const fitted = await width();
    const smaller = page.getByRole('button', { name: 'Zoom out' });
    await expect(smaller).toBeDisabled();
    const bigger = page.getByRole('button', { name: 'Zoom in' });
    await bigger.click();
    await bigger.click();
    expect(await width()).toBeCloseTo(fitted * 2, 0);
    for (let i = 0; i < 4; i += 1) await bigger.click();
    await expect(bigger).toBeDisabled();
    expect(await width()).toBeCloseTo(fitted * 8, 0);
    expect(await page.locator('#pane').evaluate((p) => { p.scrollTo(400, 300); return [p.scrollLeft, p.scrollTop]; })).toEqual([400, 300]);
    await page.getByRole('button', { name: 'Fit' }).click();
    expect(await width()).toBeCloseTo(fitted, 0);
    await floor(page, 'photo', `${name}-photo`);
    // handwriting read close up, with the word in question lit beside it
    await bigger.click();
    await bigger.click();
    await next.click();
    await floor(page, 'photo-close', `${name}-photo-close`);
    expect(errors).toEqual([]);
  });
}

test('words survive a reload and a lost connection, and a Keep that did not go through keeps them', async () => {
  const server = await tray();
  const { context, page, row, title, text, keep, said, wrong, errors } = await device(server.url);
  await row('Idea for the harbour story').tap();
  await text.fill('The ledger is under the slipway.');
  await title.fill('Slipway');
  await page.reload();
  await expect(title).toHaveValue('Slipway');
  await expect(text).toHaveValue('The ledger is under the slipway.');

  await context.setOffline(true);
  await keep.tap();
  await expect(wrong).toHaveText('No answer from the server, so it may not be kept yet. Your words are safe on this device. Press Keep again: it will not make a second note.');
  await expect(text).toHaveValue('The ledger is under the slipway.');
  await expect(keep).toBeEnabled();
  await floor(page, 'offline-keep', 'phone-refused');
  expect(server.notes()).toEqual([]);
  await context.setOffline(false);
  await keep.tap();
  await expect(said).toHaveText('Kept in your inbox as "Slipway".');
  await expect(wrong).toHaveText('');
  expect(server.notes()).toEqual(['Slipway.html']);
  expect(errors).toEqual([]);
});

test('words mended on one device while another kept the item are held, shown and said not to be in the note', async () => {
  const server = await tray();
  const phone = await device(server.url);
  const pc = await device(server.url, PC);
  await pc.row('Idea for the harbour story').click();
  await pc.title.fill('The ledger, mended');
  await pc.text.fill('An hour of mending.');
  await phone.row('Idea for the harbour story').tap();
  await phone.keep.tap();
  await expect(phone.said).toHaveText('Kept in your inbox as "Idea for the harbour story".');
  await expect(phone.page.locator('#left')).toBeHidden();
  await pc.keep.click();
  await expect(pc.wrong).toHaveText('This was already kept as "Idea for the harbour story", made from another version. Your words here are not in that note. They are safe on this device, so copy anything you need.');
  const left = pc.page.getByRole('region', { name: 'Your words on this device' });
  await expect(left).toContainText('The ledger, mended');
  await expect(left).toContainText('An hour of mending.');
  await expect(pc.page.getByRole('link', { name: 'Open the note' })).toBeFocused();
  await floor(pc.page, 'another version', 'pc-another-version');
  await pc.page.reload();
  await expect(left).toContainText('An hour of mending.');
  expect(server.notes()).toEqual(['Idea for the harbour story.html']);
  expect([...phone.errors, ...pc.errors]).toEqual([]);
});

test('nothing to keep is asked for and not sent, and a double tap on Keep makes one note', async () => {
  const server = await tray();
  const { page, row, title, text, keep, back, said, wrong, errors } = await device(server.url);
  await row('Idea for the harbour story').tap();
  await title.fill('');
  await text.fill('');
  await keep.tap();
  await expect(wrong).toHaveText('Write a title or some words first.');
  await expect(text).toBeFocused();
  await expect(text).toHaveAttribute('aria-invalid', 'true');
  await expect(text).toHaveAccessibleDescription(/Write a title or some words first\./);
  await floor(page, 'blank', 'phone-blank');
  expect(server.notes()).toEqual([]);
  await text.fill('Once only.');
  await expect(text).not.toHaveAttribute('aria-invalid', 'true');
  // a title taken out stays out, and the page says what the note will be called instead
  await expect(page.locator('#title-about')).toHaveText('With no title, the note is named by its date.');
  await keep.evaluate((b) => { b.click(); b.click(); });
  await expect(said).toHaveText('Kept in your inbox as "Note 2026-12-24 22.07".');
  expect(server.notes()).toHaveLength(1);
  // the evening of the 20th where the server's clock is, and the next morning here
  await back.tap();
  await row('Ring the chandler').tap();
  await title.fill('');
  await keep.tap();
  await expect(said).toHaveText('Kept in your inbox as "Note 2026-12-21 09.45".');
  expect(server.note('Note 2026-12-21 09.45.html')).toContain('<meta name="created" content="2026-12-21">');
  expect(errors).toEqual([]);
});

test('set aside and put back, and what has no text yet says so', async () => {
  const server = await tray();
  const { page, row, aside, keep, back, note, said, text, errors } = await device(server.url);
  await row('Ring the chandler').tap();
  await aside.tap();
  await expect(said).toHaveText('Set aside.');
  await expect(aside).toHaveText('Put back');
  await expect(note).toHaveText('Set aside. Put it back to have it wait with the others.');
  await back.tap();
  const resting = page.getByRole('region', { name: 'Set aside' });
  await expect(resting.locator('a')).toContainText('Ring the chandler');
  await floor(page, 'set-aside', 'phone-set-aside');
  await resting.locator('a').tap();
  await aside.tap();
  await expect(said).toHaveText('Put back.');
  await expect(aside).toHaveText('Set aside');
  await back.tap();
  await expect(resting).toBeHidden();

  await row('walk-home.m4a').tap();
  await expect(note).toHaveText('Still being worked on. Its text shows here when it is ready.');
  await expect(text).toBeHidden();
  await expect(keep).toBeHidden();
  await floor(page, 'working', 'phone-working');
  await back.tap();
  await row('scan of the programme.heic').tap();
  await expect(note).toHaveText('No text could be made from this one. This photo could not be opened. To try again, delete the .failed.txt note beside the file in your folder.');
  await expect(text).toBeHidden();
  await floor(page, 'failed', 'phone-failed');
  expect(errors).toEqual([]);
});

test('a file this browser cannot play or show has a link to open it', async () => {
  const server = await tray();
  const { page, row, back, text } = await device(server.url);
  for (const [words, why, link] of [['Ring the chandler', 'This browser cannot play this recording.', 'Open the recording file'], ['scan of the programme.heic', 'This browser cannot show this photo.', 'Open the photo file']]) {
    await row(words).tap();
    await expect(page.locator('#one').getByRole('alert')).toContainText(why);
    await expect(page.locator('audio')).toBeHidden();
    await expect(page.locator('#photo')).toBeHidden();
    const open = page.getByRole('link', { name: link });
    await expect(open).toBeVisible();
    const href = await open.getAttribute('href');
    expect((await page.request.get(new URL(href, server.url).href)).status()).toBe(200);
    await floor(page, why, `phone-cannot-${link.split(' ')[2]}`);
    await back.tap();
  }
  await row('Idea for the harbour story').tap();
  await expect(page.locator('#cannot')).toBeHidden();
  await expect(page.locator('audio')).toBeVisible();
  await expect(text).toBeVisible();
});

test('not set up, empty, not reached and unreadable are each said in plain words', async () => {
  const off = await tray(null);
  const one = await device(off.url);
  await expect(one.trouble).toHaveText('This page is not turned on yet. To turn it on, start the Neohoard server with --scribe-store and the folder scribe works in. The phone guide says how.');
  await expect(one.page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await floor(one.page, 'off', 'phone-off');
  off.child.kill('SIGKILL');

  const server = await tray([]);
  const two = await device(server.url);
  await expect(two.about).toHaveText('Nothing here yet. Drop a recording or a photo into your folder and its text shows up here.');
  await floor(two.page, 'empty', 'phone-empty');
  await expect(two.trouble).toHaveText('');
  const three = await browser.newContext({ extraHTTPHeaders: run.app.headers, ...PHONE, ...WHERE });
  const page = await three.newPage();
  await page.route('**/v1/waiting', (route) => route.abort());
  await page.goto(server.url);
  await expect(parts(page).trouble).toHaveText('The server did not answer, so nothing can be shown yet. This page keeps trying.');
  await expect(parts(page).about).toHaveText('');
  await floor(page, 'not-reached', 'phone-not-reached');
  await page.unroute('**/v1/waiting');
  // held, so that the button is seen while it is asking: a second press must do nothing
  let release;
  await page.route('**/v1/waiting', async (route) => { await new Promise((resolve) => { release = resolve; }); await route.continue(); });
  const again = page.locator('#again');
  await again.tap();
  await expect(again).toBeDisabled();
  await expect(again).toHaveText('Trying\u2026');
  await expect.poll(() => typeof release).toBe('function');
  release();
  await expect(parts(page).about).toHaveText(/^Nothing here yet\./);
  await expect(parts(page).trouble).toHaveText('');
  await expect(again).toBeHidden();
  await expect(again).toBeEnabled();
  await page.unroute('**/v1/waiting');
  fs.rmSync(server.scribe, { recursive: true });
  await page.reload();
  await expect(parts(page).trouble).toHaveText('The server cannot get at the folder with your texts just now. Check that its computer is awake and the folder is connected. This page keeps trying.');
  await floor(page, 'store-gone', 'phone-store-gone');
});

test('everything can be done from a keyboard', async () => {
  const server = await tray();
  const { page, rows, title, text, aside, keep, back, heading, said, next } = await device(server.url, PC);
  const { keyboard } = page;
  await expect(rows).toHaveCount(5);
  const tabTo = async (target) => {
    for (let i = 0; i < 20; i += 1) {
      if (await target.evaluate((el) => el === document.activeElement)) return;
      await keyboard.press('Tab');
    }
    await expect(target).toBeFocused();
  };
  await tabTo(rows.nth(1));
  await keyboard.press('Enter');
  await expect(heading).toBeFocused();
  await tabTo(page.getByRole('region', { name: 'The photo. Scroll to move round it.' }));
  await tabTo(page.getByRole('button', { name: 'Zoom in' }));
  await keyboard.press('Enter');
  await tabTo(title);
  await keyboard.press('Tab');
  await expect(next).toBeFocused();
  await keyboard.press('Enter');
  await expect(text).toBeFocused();
  expect(await selected(text)).toBe('shed [?]');
  await keyboard.press('Tab');
  await expect(aside).toBeFocused();
  await keyboard.press('Tab');
  await expect(keep).toBeFocused();
  await back.focus();
  await keyboard.press('Enter');
  await expect(rows.nth(1)).toBeFocused();
  await keyboard.press('Enter');
  await text.focus();
  await keyboard.press('Control+Enter');
  await expect(said).toHaveText('Kept in your inbox as "Thursday, on the slipway".');
  expect(server.notes()).toEqual(['Thursday, on the slipway.html']);
});

test('at twice the size, at night and right to left, nothing falls off the side and a word to check can be seen', async () => {
  const server = await tray();
  // half a phone's width is what the same phone has at 200% zoom
  const { page, row, back, text, next } = await device(server.url, { ...PHONE, viewport: { width: 206, height: 420 }, colorScheme: 'dark' });
  await expect(page.locator('#tray a')).toHaveCount(5);
  await floor(page, 'narrow-list', 'narrow-list');
  await row('Thursday, on the slipway').tap();
  await expect(page.locator('#marked')).toHaveText('3 words to check');
  await floor(page, 'narrow-photo', 'narrow-photo');
  // neither the photo nor the buttons at the foot may lie over the word being checked
  await next.click();
  await expect(text).toBeFocused();
  const lit = await page.locator('#margin mark').first().boundingBox();
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [lit.x + lit.width / 2, lit.y + lit.height / 2])).toBe('text');
  // and the photo leaves the words at least half of the room
  const [media, room] = [await boxOf(page, '#media'), await boxOf(page, '#scroll')];
  expect(Math.max(0, Math.min(media.y + media.height, room.height) - Math.max(media.y, 0))).toBeLessThanOrEqual(room.height / 2);
  await floor(page, 'narrow-word', 'narrow-word');
  await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
  await floor(page, 'rtl-photo', 'rtl-photo');
  await back.tap();
  await floor(page, 'rtl-list');
});

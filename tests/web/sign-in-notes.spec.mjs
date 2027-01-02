// The sign-in of Quick note and of the waiting tray, against the real server. Rules:
// - a new thought can be written down and saved whatever the sign-in says, and is in the inbox once;
// - of the notes the phone keeps, nothing is shown until the phone's owner has unlocked it, with a connection or without;
// - what was half typed in a list, or changed as the check fell due, is as it was after it, and saved once.
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { devices } from 'playwright';
import { compose } from '../../src/scribe/result.ts';
import { openStore } from '../../src/scribe/store.ts';
import { small } from '../support/looks.mjs';
import { codeFor } from '../support/sign-in-browser.ts';
import { fingerprints, note, vault } from './support.mjs';

const SHOPPING = 'inbox/Shopping.html';
const LIST = note('Shopping', '<ul>\n<li><input type="checkbox"> Rope</li>\n<li><input type="checkbox"> Lamp oil</li>\n</ul>');
/** Of the library, and on no locked page. */
const KEPT = /shopping|rope|lamp|lighthouse|keeper/i;

/** One recording, heard and waiting. */
async function seed(dir) {
  const store = await openStore(dir, () => {}, () => 0);
  const bytes = Buffer.from('a short recording');
  const source = path.join(dir, '..', 'Voice 1.wav');
  fs.writeFileSync(source, bytes);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const modified = Date.UTC(2026, 11, 24, 9, 7);
  await store.save(Object.assign(await store.keep(source, sha, { name: 'Voice 1.wav', size: bytes.length, modified }), { duration: 9000 }));
  await store.saveText(sha, compose({ name: 'Voice 1.wav', length: 9000, modified, segments: [{ from: 0, to: 4000, text: 'The keeper leaves the lamp lit.' }] }));
}

let v;
test.beforeEach(async () => {
  v = await vault({ [SHOPPING]: LIST, 'inbox/Lighthouse.html': note('Lighthouse', '<p>The keeper counts the ships.</p>') }, undefined, { seed });
});
test.afterEach(async () => { await v?.close(); });

const card = (page) => page.locator('#sign-in');
const unlockButton = (page) => card(page).getByRole('button', { name: 'Unlock' });
const box = (page) => page.getByRole('textbox', { name: /what's on/i });
const save = (page) => page.getByRole('button', { name: /^(Save (note|list)|Saving)/ });
const said = (page) => page.locator('#said');
const item = (page) => page.getByLabel('Add an item');
const recent = (page) => page.locator('#recent a');
const notes = () => fs.readdirSync(path.join(v.repo, 'inbox')).filter((name) => name.endsWith('.html')).sort();
const withWords = (words) => notes().filter((name) => v.read(`inbox/${name}`).includes(words));

async function unlock(page) {
  await unlockButton(page).tap();
  await expect(card(page)).toHaveCount(0);
}
async function runOut(page) {
  expect(await page.evaluate(() => fetch('/v1/sign-in/out', { method: 'POST' }).then((res) => res.status))).toBe(204);
}
/** The page comes back to the front, and asks. */
const lookedAt = (page) => page.evaluate(() => { window.dispatchEvent(new Event('online')); });
const readable = async (page) => [await page.title(), await page.locator('body').ariaSnapshot(), await page.evaluate(() => document.body.innerText)].join('\n');

test('on a phone not added yet a thought is kept, and goes once it is added, with what was being typed still there', async () => {
  const context = await v.browser.newContext({ ...devices['Pixel 7'] });
  const page = await context.newPage();
  await fingerprints(page);
  await page.goto(`${v.url}capture`);
  await expect(card(page).getByRole('heading')).toHaveText('Add this device');
  await box(page).fill('The gulls know the way');
  await save(page).tap();
  await expect(box(page)).toHaveValue('');
  await expect(recent(page)).toHaveCount(1);
  await box(page).fill('And another th');
  expect(withWords('gulls')).toEqual([]);
  await page.getByLabel('Code').fill(await codeFor(v.state));
  await card(page).getByRole('button', { name: 'Add this device' }).tap();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(() => withWords('gulls').length).toBe(1);
  await expect(page.getByText('Shopping')).toBeVisible();
  await expect(box(page)).toHaveValue('And another th');
});

test('with a check due a new note is saved at once and once, and nothing of the others is shown until it is passed', async () => {
  const { page, finger, errors } = await v.added({ at: 'capture' });
  await expect(card(page).getByRole('heading')).toHaveText('Your notes are locked');
  await expect(box(page)).toBeVisible();
  await box(page).fill('The ferry is late again');
  await save(page).dblclick();
  await expect(said(page)).toHaveText(/^Saved/);
  await expect.poll(() => withWords('ferry')).toHaveLength(1);
  expect(await readable(page)).not.toMatch(KEPT);
  expect(await small(page, '#sign-in')).toEqual([]);
  await finger.set(false);
  await unlockButton(page).tap();
  await expect(card(page).getByRole('alert')).toHaveText('Still locked. Press Unlock to try again.');
  expect(await readable(page)).not.toMatch(KEPT);
  await finger.set(true);
  await unlock(page);
  await expect(recent(page)).toHaveCount(3);
  await expect(page.getByText('Shopping')).toBeVisible();
  await page.waitForTimeout(1000);
  expect(withWords('ferry')).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('a note the server takes only after the check is said to wait for the check', async () => {
  const { page } = await v.added({ at: 'capture' });
  for (const [status, code] of [[413, 'too_large'], [429, 'too_many']]) {
    await expect(unlockButton(page)).toBeVisible();
    const files = '**/v1/files/inbox/**';
    await page.route(files, (route) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ code, message: 'sign in first' }) }));
    await box(page).fill(`The fog came in, ${code}`);
    await save(page).tap();
    await expect(said(page)).toHaveText('Kept on this phone. It will be sent once you unlock your notes. 1 waiting.');
    await expect(page.locator('#wrong')).toHaveText('');
    await page.unroute(files);
    await unlock(page);
    await expect.poll(() => withWords(code)).toHaveLength(1);
    await expect(said(page)).toHaveText('Saved. Nothing is waiting.');
    await runOut(page);
    await lookedAt(page);
  }
});

// Whole-Button: with unsent notes over it, the panel's button is wholly in the view however far the page is scrolled, and hides nothing used.
for (const [name, { text = 1, ...options }] of Object.entries({
  'on a phone': {},
  'in text twice as large': { text: 2 },
  'at twice the size': { viewport: { width: 206, height: 420 }, deviceScaleFactor: 5.25 },
  'sideways': { viewport: { width: 839, height: 412 } },
  'over the keyboard': { viewport: { width: 412, height: 420 } },
})) {
  test(`the button that unlocks is wholly there under two unsent notes, ${name}`, async () => {
    const { page, finger, errors } = await v.added({ at: 'capture', ...options });
    await page.addStyleTag({ content: `html { font-size: ${text * 100}%; }` });
    await page.route('**/v1/files/inbox/**', (route) => route.fulfill({ status: 429, contentType: 'application/json', body: '{"code":"too_many","message":"sign in"}' }));
    for (const [i, words] of ['The ferry is late again\nAsk when the next one goes', 'The gulls know the way\nFollow them home'].entries()) {
      await box(page).fill(words);
      await save(page).tap();
      await expect(recent(page)).toHaveCount(i + 1);
    }
    await expect(said(page)).toHaveText(/2 waiting\.$/);

    /** Each step of the way down: what of the button is cut off, or is under something else. */
    const cut = () => page.evaluate(() => {
      const scroll = document.getElementById('scroll');
      const button = document.querySelector('#sign-in button');
      const bad = [];
      let steps = 0;
      for (let top = 0; top <= scroll.scrollHeight - scroll.clientHeight; top += 12, steps += 1) {
        scroll.scrollTop = top;
        const [view, at] = [scroll.getBoundingClientRect(), button.getBoundingClientRect()];
        const seen = [[at.left + 9, at.top + 2], [at.right - 9, at.bottom - 2]].every(([x, y]) => document.elementFromPoint(x, y) === button);
        if (at.top < view.top || at.bottom > view.bottom || !seen) bad.push(`${top}: ${Math.round(at.top)}-${Math.round(at.bottom)} of ${Math.round(view.top)}-${Math.round(view.bottom)}`);
      }
      scroll.scrollTop = 0;
      return { bad, scrolled: steps > 1 };
    });
    expect(await cut()).toEqual({ bad: [], scrolled: true });
    await page.screenshot({ path: test.info().outputPath('locked.png') });

    // at the end of the page all its words are clear of it
    const clear = (part) => part.evaluate((el) => {
      const button = document.querySelector('#sign-in button').getBoundingClientRect();
      const at = el.getBoundingClientRect();
      return at.bottom <= button.top || at.top >= button.bottom;
    });
    await page.evaluate(() => { const scroll = document.getElementById('scroll'); scroll.scrollTop = scroll.scrollHeight; });
    for (const words of [card(page).getByRole('heading'), page.locator('#sign-in-about')]) expect(await clear(words)).toBe(true);

    // what has the keyboard is never behind it: a row, and the line being typed
    await recent(page).last().focus();
    await expect(recent(page).last()).toBeInViewport();
    expect(await clear(recent(page).last())).toBe(true);
    await box(page).focus();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.type(`${i ? '\n' : ''}line ${i}`);
      const line = page.locator('#margin div:last-child');
      await expect(line).toBeInViewport({ ratio: 1 });
      expect(await clear(line), `line ${i}`).toBe(true);
    }
    expect((await cut()).bad).toEqual([]);

    // a check that fails says so where it can be read
    await finger.set(false);
    await unlockButton(page).tap();
    await expect(card(page).getByRole('alert')).toHaveText('Still locked. Press Unlock to try again.');
    await expect(card(page).getByRole('alert')).toBeInViewport({ ratio: 1 });
    expect(await clear(card(page).getByRole('alert'))).toBe(true);
    expect(errors).toEqual([]);
  });
}

test('a note whose answer was lost with a check due is in the inbox once', async () => {
  const { page } = await v.added({ at: 'capture' });
  await page.route('**/v1/files/inbox/**', async (route) => { await route.fetch(); await route.abort('connectionreset'); }, { times: 1 });
  await box(page).fill('Ask about the lantern glass');
  await save(page).tap();
  await expect.poll(() => withWords('lantern glass')).toHaveLength(1);
  await expect(said(page)).toContainText('Kept on this phone.');
  await lookedAt(page);
  await expect(said(page)).toHaveText(/^Saved/, { timeout: 20_000 });
  expect(withWords('lantern glass')).toHaveLength(1);
  await unlock(page);
  await expect(recent(page)).toHaveCount(3);
  expect(withWords('lantern glass')).toHaveLength(1);
});

test('a check that falls due in an open list hides it, and after it the half typed item, the caret and the ticks are there', async () => {
  const { page, errors } = await v.added({ at: 'capture' });
  await unlock(page);
  await recent(page).filter({ hasText: 'Shopping' }).tap();
  await expect(page.locator('#title')).toHaveText('Shopping');
  await item(page).tap();
  await page.keyboard.type('Wi', { delay: 20 });
  await runOut(page);
  await lookedAt(page);
  await page.keyboard.type('cks', { delay: 60 });
  await expect(item(page)).toHaveValue('Wicks');
  await expect(card(page)).toBeVisible();
  expect(await readable(page)).not.toMatch(KEPT);
  expect(await page.title()).not.toMatch(KEPT);
  await unlock(page);
  await expect(page.locator('#title')).toHaveText('Shopping');
  await expect(item(page)).toHaveValue('Wicks');
  await expect(item(page)).toBeFocused();
  await page.keyboard.type(' x2', { delay: 20 });
  await page.keyboard.press('Enter');
  await expect.poll(() => v.read(SHOPPING)).toContain('Wicks x2');

  // ticked as the session ends: turned away, and made once after the check
  await runOut(page);
  await page.getByRole('checkbox', { name: 'Lamp oil' }).tap();
  await expect(card(page)).toBeVisible({ timeout: 20_000 });
  expect(v.read(SHOPPING)).not.toContain('checked');
  await unlock(page);
  await expect(page.getByRole('checkbox', { name: 'Lamp oil' })).toBeChecked();
  await expect.poll(() => v.read(SHOPPING)).toContain('<input type="checkbox" checked> Lamp oil');
  expect(v.read(SHOPPING).split('Wicks x2')).toHaveLength(2);
  expect(errors).toEqual([]);
});

test('while it is locked the address names no note, and after the check it names the one that was open', async () => {
  const address = '/capture#inbox%2FShopping.html';
  const { page, errors } = await v.added({ at: 'capture' });
  const at = () => page.evaluate(() => location.href.slice(location.origin.length));
  const title = page.locator('#title');
  await unlock(page);
  await recent(page).filter({ hasText: 'Shopping' }).tap();
  await expect(title).toHaveText('Shopping');
  expect(await at()).toBe(address);
  const steps = await page.evaluate(() => history.length);

  await runOut(page);
  await lookedAt(page);
  await expect(card(page)).toBeVisible();
  expect(await at()).not.toMatch(KEPT);
  await page.reload();
  await expect(unlockButton(page)).toBeVisible();
  expect(await at()).not.toMatch(KEPT);
  await unlock(page);
  await expect(title).toHaveText('Shopping');
  expect([await at(), await page.evaluate(() => history.length)]).toEqual([address, steps]);

  // Back goes to the list from under the lock, and Forward to the note once it is open
  await runOut(page);
  await lookedAt(page);
  await expect(card(page)).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).tap();
  await expect(box(page)).toBeVisible();
  expect(await at()).toBe('/capture');
  await page.goForward();
  await expect(card(page).getByRole('heading')).toBeFocused(); // read out where the note would have been
  await page.goBack();
  await expect(box(page)).toBeVisible();
  await unlock(page);
  await expect(recent(page).filter({ hasText: 'Shopping' })).toBeVisible();
  await page.goForward();
  await expect(title).toHaveText('Shopping');
  expect(await at()).toBe(address);
  await page.close();

  // come to by its address, on a phone that is locked
  const other = await v.added({ at: address.slice(1) });
  await expect(unlockButton(other.page)).toBeVisible();
  expect(await other.page.evaluate(() => location.href)).not.toMatch(KEPT);
  await unlock(other.page);
  await expect(other.page.locator('#title')).toHaveText('Shopping');
  await other.page.getByRole('button', { name: 'Back' }).tap();
  await expect(box(other.page)).toBeVisible();
  await expect(other.page.locator('#reading')).toBeHidden();
  expect([...errors, ...other.errors]).toEqual([]);
});

test('with no connection the phone\'s own lock shows what it keeps, and the server asks for its own check once it is back', async () => {
  const { page, context, finger } = await v.added({ at: 'capture' });
  await unlock(page);
  await expect(recent(page)).toHaveCount(2);
  await recent(page).filter({ hasText: 'Shopping' }).tap(); // so the phone has it
  await expect(page.getByRole('checkbox', { name: 'Rope' })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).tap();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await runOut(page);
  await context.setOffline(true);
  await page.reload();
  await expect(card(page)).toContainText('You are offline');
  expect(await readable(page)).not.toMatch(KEPT);
  await finger.set(false);
  await unlockButton(page).tap();
  await expect(card(page).getByRole('alert')).toHaveText('Still locked. Press Unlock to try again.');
  expect(await readable(page)).not.toMatch(KEPT);
  await finger.set(true);
  await unlock(page);
  await recent(page).filter({ hasText: 'Shopping' }).tap();
  await page.getByRole('checkbox', { name: 'Rope' }).tap();
  await expect(said(page)).toContainText('Kept on this phone.');
  await context.setOffline(false);
  await expect(card(page).getByRole('alert')).toContainText('You are connected again.', { timeout: 20_000 });
  expect(await readable(page)).not.toMatch(/shopping|rope|lamp/i);
  expect(v.read(SHOPPING)).toBe(LIST);
  await unlock(page);
  await expect.poll(() => v.read(SHOPPING), { timeout: 20_000 }).toBe(LIST.replace('<input type="checkbox"> Rope', '<input type="checkbox" checked> Rope'));
});

test('the waiting tray is covered, and a text being mended there is as it was after the check and after a reload', async () => {
  const { page, errors } = await v.added({ at: 'waiting' });
  await expect(card(page).getByRole('heading')).toHaveText('Neohoard is locked');
  expect(await readable(page)).not.toMatch(KEPT);
  await unlock(page);
  await page.locator('#tray a').filter({ hasText: 'The keeper leaves' }).tap();
  const text = page.getByRole('textbox', { name: 'Text' });
  await expect(text).toHaveValue(/keeper leaves the lamp lit/);
  await text.tap();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' All ni', { delay: 20 });
  await runOut(page);
  await page.keyboard.type('ght.', { delay: 50 });
  // nothing is asked of the server here until Keep, which the check then stands before
  await page.getByRole('button', { name: /^Keep/ }).tap();
  await expect(card(page)).toBeVisible();
  expect(await readable(page)).not.toMatch(KEPT);
  await page.reload();
  await expect(card(page)).toBeVisible();
  expect(await readable(page)).not.toMatch(KEPT);
  await unlock(page);
  await expect(text).toHaveValue(/keeper leaves the lamp lit\. All night\.$/);
  if (withWords('All night.').length === 0) await page.getByRole('button', { name: /^Keep/ }).tap();
  await expect(said(page)).toHaveText(/^Kept in your inbox/);
  expect(withWords('All night.')).toHaveLength(1);
  expect(errors).toEqual([]);
});

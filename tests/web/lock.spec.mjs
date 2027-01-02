// Lock by hand, on the real server with Chromium's own fingerprint reader. Rules:
// - Lock-Holds-Until-A-Check: after a press of Lock nothing but a passed check opens any page of this browser: not a reload, another
//   tab, a server that still has the session, or a connection that comes back;
// - every letter typed up to the press is there once after the check, and so are the caret and the scroll;
// - the words that wait reach the library under the lock, and then the server's session is over.
import { expect, test } from '@playwright/test';
import { vault } from './support.mjs';
import { chapter, chaptersOf, cover, edit, editor, FILES, HARBOUR, newChapter, openNote, others, row, standing, times, unlock, unlockButton } from './writing.mjs';

let v;
test.beforeEach(async () => { v = await vault(FILES); });
test.afterEach(async () => { await v?.close(); });

const lockButton = (page) => page.locator('.web-device-button:visible', { hasText: 'Lock' });
const hasSession = (page) => page.evaluate(async () => (await (await fetch('/v1/sign-in')).json()).signedIn);
const wake = (page) => page.evaluate(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
async function lock(page) {
  await lockButton(page).click();
  await expect(cover(page).getByRole('heading')).toHaveText('Neohoard is locked');
}
/** By the list of commands, which is where a page with no Lock in sight has it. */
async function lockByCommand(page) {
  await page.keyboard.press('Control+p');
  await page.keyboard.type('lock neo');
  await expect(page.getByRole('dialog', { name: 'Run a command' }).getByRole('row', { name: 'Lock Neohoard' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(cover(page)).toBeVisible();
}

const PLACES = {
  'a chapter': { start: newChapter, held: (page) => chapter(page).innerText(), saved: () => chaptersOf(v) },
  'a note': { start: (page) => edit(page, 'Line 20 about the shingle.'), held: (page) => editor(page).innerText(), saved: () => v.read(HARBOUR) },
};
for (const [what, { start, held, saved }] of Object.entries(PLACES)) {
  test(`locked in the middle of a word in ${what}, the word is at the library once, and the writer goes on in it after the check`, async () => {
    const { page, errors } = await v.added();
    await unlock(page);
    await start(page);
    await page.keyboard.type('The tide tur', { delay: 20 });
    const before = await standing(page);
    await lockByCommand(page);
    await expect(unlockButton(page)).toBeFocused();
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('tide');
    await expect.poll(() => times(saved(), 'The tide tur')).toBe(1); // under the lock
    await expect.poll(() => hasSession(page)).toBe(false);
    await page.waitForTimeout(700); // the first moments' keys are the writer's, and press nothing

    await unlock(page);
    expect(await standing(page)).toEqual(before);
    await page.keyboard.type('ned at four', { delay: 20 });
    expect(times(await held(page), 'The tide turned at four')).toBe(1);
    await expect.poll(() => times(saved(), 'The tide turned at four')).toBe(1);
    expect(times(saved(), 'The tide')).toBe(1);
    expect(others(errors)).toEqual([]);
  });
}

test('words that waited before the lock reach the library under it', async () => {
  const { page, context } = await v.added();
  await unlock(page);
  await newChapter(page);
  await expect.poll(() => chaptersOf(v)).not.toBe('');
  const saves = (url) => url.pathname.startsWith('/v1/files');
  const refuse = (route) => (route.request().method() === 'GET' ? route.continue() : route.abort('connectionrefused'));
  await context.route(saves, refuse);
  await page.keyboard.type('The ferry left.', { delay: 10 });
  await expect(page.locator('#web-net .web-line')).toBeVisible(); // it has told that they wait
  await context.unroute(saves, refuse);
  expect(chaptersOf(v)).not.toContain('The ferry left.');
  await lockByCommand(page);
  await expect.poll(() => times(chaptersOf(v), 'The ferry left.'), { timeout: 5_000 }).toBe(1);
  await expect(unlockButton(page)).toBeVisible();
  await expect.poll(() => hasSession(page)).toBe(false);
});

test('a page that was locked opens by a check alone: not by a reload, another tab, or a server that still has the session', async () => {
  const one = await v.added();
  await unlock(one.page);
  await one.page.reload();
  await expect(row(one.page, 'lore')).toBeVisible(); // with no lock a reload asks for nothing
  await expect(cover(one.page)).toHaveCount(0);

  await one.context.route('**/v1/sign-in/out', (route) => route.abort('connectionrefused'));
  await lock(one.page);
  expect(await hasSession(one.page)).toBe(true); // else it shows nothing that it stays locked
  const stays = async (page) => {
    await page.waitForTimeout(700);
    await wake(page);
    await page.evaluate(() => window.neoSignIn.look());
    await page.waitForTimeout(500);
    expect(await hasSession(page)).toBe(true);
    await expect(unlockButton(page)).toBeVisible();
    await expect(page.locator('#notes-list')).toBeHidden();
  };
  await stays(one.page);
  await one.page.reload();
  await expect(unlockButton(one.page)).toBeVisible();
  await stays(one.page);
  const two = await v.added({ of: one });
  await expect(unlockButton(two.page)).toBeVisible();
  await stays(two.page);

  // a check that is not passed opens nothing either
  await two.finger.set(false);
  await unlockButton(two.page).tap();
  await expect(cover(two.page).getByRole('alert')).toHaveText('Still locked. Press Unlock to try again.');
  await stays(two.page);

  // the page that next reaches the server ends the session
  await one.context.unroute('**/v1/sign-in/out');
  await two.page.reload();
  await expect.poll(() => hasSession(two.page)).toBe(false);
  await expect(unlockButton(two.page)).toBeVisible();

  await two.finger.set(true);
  await two.page.bringToFront();
  await unlock(two.page);
  await expect(row(two.page, 'lore')).toBeVisible();
  await expect(cover(one.page)).toHaveCount(0); // one check is for the browser, as ever
  await one.page.reload();
  await expect(row(one.page, 'lore')).toBeVisible();
  await expect(cover(one.page)).toHaveCount(0);
  expect(others(one.errors)).toEqual([]);
});

test('the other pages of the browser are locked with it, and Quick note still takes a new note', async () => {
  const one = await v.added();
  await unlock(one.page);
  const quick = await v.added({ of: one, at: 'capture' });
  const box = quick.page.getByRole('textbox', { name: /what's on/i });
  await expect(box).toBeVisible();
  await expect(cover(quick.page)).toHaveCount(0);
  const notes = await v.added({ of: one });
  await openNote(notes.page);
  await one.page.bringToFront();
  await lock(one.page);
  for (const { page } of [quick, notes]) await expect(cover(page)).toBeVisible();
  await expect(editor(notes.page)).toBeHidden();

  await quick.page.bringToFront();
  await box.fill('The gulls know the way');
  await quick.page.getByRole('button', { name: /^Save note/ }).tap();
  await expect(box).toHaveValue('');
  await expect.poll(() => v.git('ls-files', '--others', '--cached', 'inbox')).not.toBe('');
  await expect(cover(quick.page)).toBeVisible();
  for (const page of [quick.page, one.page]) await expect(page.locator('#sign-in')).toBeVisible();
});

test('locked with no connection it stays locked as the connection comes back, ends the session then, and has what was typed', async () => {
  const { page, context, errors } = await v.added();
  await unlock(page);
  await edit(page, 'The last line.');
  await context.setOffline(true);
  await page.keyboard.type(' And a tenth lamp.', { delay: 10 });
  await lockByCommand(page);
  await page.waitForTimeout(500);
  expect(v.read(HARBOUR)).not.toContain('tenth lamp');
  await context.setOffline(false);
  await wake(page);
  await expect.poll(() => hasSession(page), { timeout: 15_000 }).toBe(false);
  await expect(unlockButton(page)).toBeVisible();
  await unlock(page);
  await expect(editor(page)).toContainText('The last line. And a tenth lamp.');
  await expect.poll(() => times(v.read(HARBOUR), 'The last line. And a tenth lamp.'), { timeout: 15_000 }).toBe(1);
  expect(others(errors)).toEqual([]);
});

test('on a computer Lock is a press beside the note, or a key of the writer\'s own, and leaves the caret in the note', async () => {
  const { page } = await v.added({ viewport: { width: 1280, height: 800 } });
  await unlock(page);
  await openNote(page);
  await editor(page).getByText('Line 3 about the shingle.', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Lit.', { delay: 10 });
  const before = await standing(page);
  await lock(page);
  await page.waitForTimeout(700);
  await unlock(page);
  expect(await standing(page)).toEqual(before);
  await page.keyboard.type(' Still.', { delay: 10 });
  await expect.poll(() => times(v.read(HARBOUR), 'Line 3 about the shingle. Lit. Still.')).toBe(1);

  await page.keyboard.press('Control+Alt+l');
  await expect(cover(page)).toHaveCount(0); // not a key of Lock's till it is given one
  await page.evaluate(() => { library.ownKeys = { 'web/lock': 'CmdOrCtrl+Alt+L' }; window.NeoPalette.readKeys(); });
  await page.keyboard.press('Control+Alt+l');
  await expect(cover(page)).toBeVisible();
});

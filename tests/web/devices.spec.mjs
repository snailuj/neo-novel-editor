// The Devices screen of the app's page, on the real server with Chromium's own fingerprint reader. Rules:
// - a browser with a passkey adds and removes devices after a check; an app's browser is shown none of it;
// - what goes wrong leaves the devices as they were, and the same button;
// - No-Words-Lost: this device is not removed while words written in this browser are not at the library, and once it is, the
//   browser keeps nothing of the library;
// - a device that was added elsewhere is told of once, until it is dealt with;
// - a code is never seen from under the cover.
import { expect, test } from '@playwright/test';
import { devices } from 'playwright';
import { contrast, small } from '../support/looks.mjs';
import { passkeyDevice } from '../support/sign-in.ts';
import { fingerprints, vault } from './support.mjs';
import { chapter, chaptersOf, cover, edit, editor, FILES, HARBOUR, hears, newChapter, others, row, runOut, times, unlock, unlockButton } from './writing.mjs';

let v;
test.beforeEach(async () => { v = await vault(FILES); });
test.afterEach(async () => { await v?.close(); });

const dialog = (page) => page.locator('#devices');
const name = (page) => dialog(page).getByRole('heading');
const press = (page, words) => dialog(page).getByRole('button', { name: words, exact: true });
const wrong = (page) => dialog(page).getByRole('alert');
const done = (page) => dialog(page).getByRole('status');
const listed = (page) => dialog(page).locator('.devices-list .devices-device');
const notice = (page) => page.locator('#web-net li', { hasText: 'A device was added' });
const entry = (page, words) => page.locator('.web-device-button:visible', { hasText: words });
/** The devices the server has, by name. */
const atServer = (page) => page.evaluate(async () => (await (await fetch('/v1/sign-in/devices')).json()).devices.map((device) => device.name).sort());
/** What the browser keeps, by name, of any page's: a tab says under a name of its own that it is there. */
const kept = (page) => page.evaluate(() => Object.entries(localStorage).map(([key, value]) => (/^neo-alive:/.test(key) ? 'neo-alive' : key === 'neo-sign-in-key' ? `${key} ${value}` : key)).sort());
const askedFor = (page) => cover(page).getByRole('heading', { name: 'Add this device' });

/** Past the check, and at the notes, where a library with no book opens. */
async function start(page) {
  await unlock(page);
  await expect(row(page, 'lore')).toBeVisible();
}
async function open(page) {
  await entry(page, 'Devices').tap();
  await expect(listed(page).first()).toBeVisible();
}
/** To the question about this device. */
async function askThis(page) {
  await open(page);
  await press(page, 'Remove Test phone').tap();
  await expect(name(page)).toHaveText('Remove this device?');
}

test('Devices and Lock are there for a browser with a passkey, by the books, the notes and the commands, and for no app', async () => {
  const { page, errors } = await v.added();
  await start(page);
  await expect(entry(page, 'Devices')).toBeVisible();
  await expect(entry(page, 'Lock')).toBeVisible();
  expect(await small(page, '.web-device-row')).toEqual([]);
  await page.keyboard.press('Control+p');
  const commands = page.getByRole('dialog', { name: 'Run a command' });
  await page.keyboard.type('devices');
  await expect(commands.getByRole('row', { name: 'Devices' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(listed(page)).toHaveText(['Test app', 'Test phone']);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await newChapter(page);
  await page.locator('#back-to-shelf').tap();
  await expect(page.locator('.shelf-header-right .web-device-button')).toHaveText(['Devices', 'Lock']);
  expect(await small(page, '.shelf-header-right')).toEqual([]);

  const app = await v.phone();
  await expect(app.page.locator('#add-shelf-btn')).toBeVisible();
  await app.page.locator('#places button[data-place="notes"]').tap();
  await expect(row(app.page, 'lore')).toBeVisible();
  await app.page.keyboard.press('Control+p');
  await app.page.keyboard.type('devices');
  await expect(app.page.getByRole('dialog', { name: 'Run a command' }).getByRole('row', { name: 'Devices' })).toHaveCount(0);
  await expect(app.page.locator('.web-device-button')).toHaveCount(0);
  expect(others(errors)).toEqual([]);
});

test('a phone is added with the code another browser shows, which says so by itself and has one code for one phone', async () => {
  const { page, errors } = await v.added();
  await start(page);
  await open(page);
  await press(page, 'Add a device').tap();
  await expect(name(page)).toHaveText('Add a device');
  const code = await dialog(page).locator('.devices-code').innerText();
  await expect(dialog(page)).toContainText('It adds one device and works for 10 minutes.');

  const other = await (await v.browser.newContext({ ...devices['Pixel 7'] })).newPage();
  await fingerprints(other);
  await other.goto(v.url);
  await other.getByLabel('Code').fill(code);
  await other.getByLabel('Name for this device').fill('Kitchen tablet');
  await cover(other).getByRole('button', { name: 'Add this device' }).tap();
  await expect(cover(other)).toHaveCount(0);
  await expect(row(other, 'lore')).toBeVisible();

  await expect(done(page)).toHaveText('Kitchen tablet was added.');
  await expect(listed(page)).toHaveText(['Test app', 'Test phone', 'Kitchen tablet']);
  await expect(dialog(page).locator('.devices-list li').last()).toContainText('from Test phone');
  await press(page, 'Close').tap();
  await expect(notice(page)).toHaveCount(0); // it was watched
  await page.reload();
  await expect(row(page, 'lore')).toBeVisible();
  await expect(notice(page)).toHaveCount(0);

  // and removed again: what it has open is over at its next word with the server
  await open(page);
  await press(page, 'Remove Kitchen tablet').tap();
  await expect(name(page)).toHaveText('Remove Kitchen tablet?');
  await expect(press(page, 'Keep it')).toBeFocused();
  await press(page, 'Remove Kitchen tablet').tap();
  await expect(done(page)).toHaveText('Kitchen tablet is removed and signed out.');
  await expect(listed(page)).toHaveText(['Test app', 'Test phone']);
  await other.reload();
  await expect(askedFor(other)).toBeVisible();
  expect(others(errors)).toEqual([]);
});

test('a check that is not passed adds and removes nothing, says so, and has the same button', async () => {
  const { page, finger, errors } = await v.added();
  await passkeyDevice(v.state, { name: 'Old laptop' });
  await start(page);
  await open(page);
  await finger.set(false);
  await press(page, 'Add a device').tap();
  await expect(wrong(page)).toHaveText('No code was made. Press the button to try again.');
  await expect(press(page, 'Add a device')).toBeFocused();
  await press(page, 'Remove Old laptop').tap();
  await expect(wrong(page)).toBeHidden(); // it was of the last press
  for (let n = 0; n < 2; n++) {
    await press(page, 'Remove Old laptop').tap();
    await expect(wrong(page)).toHaveText('Nothing was removed. Press the button to try again.');
  }
  expect(await atServer(page)).toEqual(['Old laptop', 'Test app', 'Test phone']);
  await press(page, 'Keep it').tap();
  await expect(press(page, 'Remove Old laptop')).toBeFocused();
  await press(page, 'Remove Test phone').tap();
  await press(page, 'Remove this device').tap();
  await expect(wrong(page)).toHaveText('Nothing was removed. Press the button to try again.');
  await expect(cover(page)).toHaveCount(0);
  expect(await atServer(page)).toEqual(['Old laptop', 'Test app', 'Test phone']);
  await finger.set(true);
  await press(page, 'Keep it').tap();
  await press(page, 'Remove Old laptop').tap();
  await press(page, 'Remove Old laptop').tap();
  await expect(done(page)).toHaveText('Old laptop is removed and signed out.');
  expect(others(errors)).toEqual([]);
});

const PLACES = {
  'a chapter': { begin: newChapter, saved: () => chaptersOf(v), waits: 'Words in your books.', back: (page) => page.locator('#back-to-shelf').tap() },
  'a note': { begin: (page) => edit(page, 'The last line.'), saved: () => v.read(HARBOUR), waits: 'Words in your notes.', back: (page) => page.goBack() },
};
for (const [what, { begin, saved, waits, back }] of Object.entries(PLACES)) {
  test(`this device goes with what was just typed in ${what} at the library, and nothing of the library stays in the browser`, async () => {
    const { page, context, errors } = await v.added();
    await start(page);
    await begin(page);
    await page.keyboard.type(' The ferry left.', { delay: 10 });
    await page.keyboard.press('Control+p');
    await page.keyboard.type('devices');
    await page.keyboard.press('Enter');
    await expect(listed(page).first()).toBeVisible();
    await press(page, 'Remove Test phone').tap();
    await expect(dialog(page)).toContainText('Neohoard will lock here at once. To open it here again, you will need a new code.');
    await expect(dialog(page)).toContainText('This is your last device with a passkey.');
    await expect(press(page, 'Keep it')).toBeFocused();
    expect((await kept(page)).length).toBeGreaterThan(0); // else an empty browser shows nothing
    await press(page, 'Remove this device').tap();
    await expect(askedFor(page)).toBeVisible();
    expect(times(saved(), 'The ferry left.')).toBe(1);
    await page.waitForTimeout(1000); // whatever a page that goes away would still put back
    const never = await (await v.browser.newContext({ ...devices['Pixel 7'] })).newPage();
    await never.goto(v.url);
    await expect(askedFor(never)).toBeVisible();
    expect(await kept(page)).toEqual(await kept(never));
    expect(await page.evaluate(() => document.body.innerText)).not.toMatch(/ferry|shingle|lore/i);
    await page.reload();
    await expect(askedFor(page)).toBeVisible();
    expect(await page.evaluate(async () => (await (await fetch('/v1/sign-in')).json()).added)).toBe(false);
    expect((await context.cookies()).filter(({ name: cookie, value }) => /session/.test(cookie) && value)).toEqual([]);
    expect(others(errors)).toEqual([]);
  });

  test(`this device stays while words in ${what} cannot reach the library, which are named and kept, and goes once they are there`, async () => {
    const { page, context } = await v.added();
    await start(page);
    await begin(page);
    await context.route((url) => /^\/v1\/(files|ops)/.test(url.pathname), (route) => (route.request().method() === 'GET' ? route.continue() : route.abort('connectionrefused')));
    await page.keyboard.type(' The ferry left.', { delay: 10 });
    await back(page);
    await askThis(page);
    await press(page, 'Remove this device').tap();
    await expect(press(page, 'Sending what you wrote…')).toBeVisible();
    await expect(name(page)).toHaveText('This device was not removed', { timeout: 15_000 });
    await expect(dialog(page).locator('.devices-waits li')).toHaveText([new RegExp(`^${waits}`)]);
    expect(await small(page, '#devices')).toEqual([]);
    expect(await atServer(page)).toEqual(['Test app', 'Test phone']);
    expect(saved()).not.toContain('The ferry left.');

    await context.unrouteAll();
    await press(page, 'Try again').tap();
    await expect(askedFor(page)).toBeVisible({ timeout: 15_000 });
    expect(times(saved(), 'The ferry left.')).toBe(1);
  });
}

test('words of Quick note and of Waiting texts, and words that cannot be read, keep this device too, each with where to go', async () => {
  const one = await v.added();
  await start(one.page);
  const quick = await v.added({ of: one, at: 'capture' });
  await quick.page.getByRole('textbox', { name: /what's on/i }).fill('The gulls know');
  await expect.poll(async () => (await kept(quick.page)).some((key) => key.startsWith('neo.capture.draft'))).toBe(true);
  // as the waiting tray, and a build to come, would keep them
  await one.page.evaluate(() => { localStorage.setItem('neo.capture.tray.1', JSON.stringify({ text: 'mended' })); localStorage.setItem('neo-unsent:?', 'from another build'); });
  await one.page.bringToFront();
  await askThis(one.page);
  await press(one.page, 'Remove this device').tap();
  await expect(name(one.page)).toHaveText('This device was not removed', { timeout: 15_000 });
  await expect(dialog(one.page).locator('.devices-waits li')).toHaveText([/^Words in Quick note\./, /^Texts you changed in Waiting texts\./, /^Words from another version of Neohoard/]);
  await expect(dialog(one.page).getByRole('link')).toHaveText(['Open Quick note', 'Open Waiting texts']);
  expect(await atServer(one.page)).toEqual(['Test app', 'Test phone']);
  await expect(quick.page.getByRole('textbox', { name: /what's on/i })).toHaveValue('The gulls know');

  await one.page.evaluate(() => { localStorage.removeItem('neo.capture.tray.1'); localStorage.removeItem('neo-unsent:?'); });
  await quick.page.getByRole('textbox', { name: /what's on/i }).fill('');
  await press(one.page, 'Try again').tap();
  await expect(askedFor(one.page)).toBeVisible({ timeout: 15_000 });
  await quick.page.bringToFront();
  await expect(cover(quick.page)).toBeVisible(); // the browser is locked, not this page alone
});

test('a device added elsewhere is told of once: till it is dismissed, or the devices are looked at', async () => {
  const { page } = await v.added();
  await start(page);
  await expect.poll(() => kept(page)).toContain('neo-devices-seen');
  await expect(notice(page)).toHaveCount(0); // those of the first time are not news
  const again = async () => {
    await page.reload();
    await expect(row(page, 'lore')).toBeVisible();
  };
  await passkeyDevice(v.state, { name: 'Old laptop' });
  await again();
  await expect(notice(page).locator('span')).toHaveText('A device was added: Old laptop.');
  expect(await page.evaluate(() => [document.activeElement.closest('#web-net'), document.querySelector('#web-net li').closest('[role]')?.getAttribute('role')])).toEqual([null, 'status']);
  expect(await small(page, '#web-net')).toEqual([]);
  await again();
  await expect(notice(page)).toHaveCount(1); // not dealt with yet
  await notice(page).getByRole('button', { name: 'Dismiss' }).tap();
  await expect(notice(page)).toHaveCount(0);
  await again();
  await page.waitForTimeout(500);
  await expect(notice(page)).toHaveCount(0);

  await passkeyDevice(v.state, { name: 'Kitchen tablet' });
  await again();
  await notice(page).getByRole('button', { name: 'See devices' }).tap();
  await expect(listed(page)).toHaveText(['Test app', 'Test phone', 'Old laptop', 'Kitchen tablet']);
  await expect(notice(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await again();
  await page.waitForTimeout(500);
  await expect(notice(page)).toHaveCount(0);
});

test('a code is put away as the page is covered, and a question is there again after the check', async () => {
  const { page, errors } = await v.added();
  await passkeyDevice(v.state, { name: 'Old laptop' });
  await start(page);
  await open(page);
  await press(page, 'Add a device').tap();
  const code = await dialog(page).locator('.devices-code').innerText();
  expect(code).toMatch(/\w{4,}/);
  await runOut(page);
  await hears(page);
  await expect(cover(page)).toBeVisible();
  expect(await page.content()).not.toContain(code);
  await unlock(page);
  await expect(wrong(page)).toHaveText('Neohoard locked, so the code was put away. Add a device again for a new one.');
  expect(await page.content()).not.toContain(code);
  expect(await page.evaluate(() => document.activeElement.closest('#devices') !== null)).toBe(true);

  await press(page, 'Remove Old laptop').tap();
  await runOut(page);
  await hears(page);
  await expect(cover(page)).toBeVisible();
  await unlock(page);
  await expect(name(page)).toHaveText('Remove Old laptop?');
  await expect(press(page, 'Keep it')).toBeFocused();
  await press(page, 'Remove Old laptop').tap();
  await expect(done(page)).toHaveText('Old laptop is removed and signed out.');
  expect(others(errors)).toEqual([]);
});

test('the keyboard stays in the dialog, Escape and Back close it, and the writer is where they were', async () => {
  const { page } = await v.added();
  await start(page);
  await entry(page, 'Devices').focus();
  await page.keyboard.press('Enter');
  await expect(listed(page).first()).toBeVisible();
  const seen = new Set();
  for (let n = 0; n < 8; n++) {
    await page.keyboard.press(n < 5 ? 'Tab' : 'Shift+Tab');
    seen.add(await page.evaluate(() => (document.activeElement.closest('#devices') ? document.activeElement.textContent : 'out of it')));
  }
  expect([...seen].sort()).toEqual(['Add a device', 'Close', 'Remove']);
  expect(await dialog(page).ariaSnapshot()).toMatch(/dialog "Devices"[\s\S]*button "Remove Test phone"/);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(entry(page, 'Devices')).toBeFocused();

  await edit(page, 'The last line.');
  await page.keyboard.type(' On', { delay: 10 });
  await page.keyboard.press('Control+p');
  await page.keyboard.type('devices');
  await page.keyboard.press('Enter');
  await expect(listed(page).first()).toBeVisible();
  await page.goBack();
  await expect(dialog(page)).toBeHidden();
  await expect(editor(page)).toBeVisible();
  await page.keyboard.type('ward.', { delay: 10 });
  await expect.poll(() => v.read(HARBOUR)).toContain('The last line. Onward.');
});

/** Each view, from the one before it. */
const VIEWS = [
  ['the list', (page) => open(page)],
  ['a question', (page) => press(page, 'Remove Test phone').tap()],
  ['what went wrong', async (page, finger) => { await finger.set(false); await press(page, 'Remove this device').tap(); await expect(wrong(page)).toBeVisible(); await finger.set(true); await press(page, 'Keep it').tap(); }],
  ['a code', async (page) => { await press(page, 'Add a device').tap(); await expect(dialog(page).locator('.devices-code')).toBeVisible(); }],
];
// 320 px is the narrowest phone, and the last is a Pixel 7 with its text twice as large
for (const [width, height] of [[412, 839], [320, 568], [206, 420]]) {
  test(`at ${width} px every view can be read and pressed in both themes, and nothing is wider than the screen`, async () => {
    const { page, finger } = await v.added({ viewport: { width, height } });
    await passkeyDevice(v.state, { name: 'An old laptop with a name that goes on for a while' });
    await start(page);
    for (const [view, go] of VIEWS) {
      await go(page, finger);
      for (const light of [false, true]) {
        await page.evaluate((isLight) => document.body.classList.toggle('light', isLight), light);
        await page.waitForTimeout(250);
        const { faint, seen } = await contrast(page, '#devices');
        expect(faint, `${view}, ${light ? 'light' : 'dark'}`).toEqual([]);
        expect(seen).toBeGreaterThan(3);
      }
      expect(await small(page, '#devices'), view).toEqual([]);
      const wide = await page.evaluate(() => [document.documentElement, document.querySelector('.devices'), ...document.querySelectorAll('.devices *')].filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth).map((el) => `${el.tagName}.${el.className}`));
      expect(wide, view).toEqual([]);
      // the last button can be reached
      await dialog(page).locator('.devices-leave').scrollIntoViewIfNeeded();
      const box = await dialog(page).locator('.devices-leave').boundingBox();
      expect(box.y + box.height, view).toBeLessThanOrEqual(height);
    }
  });
}

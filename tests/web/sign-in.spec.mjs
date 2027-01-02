// The sign-in of the app's page, against the real server, with Chromium's own fingerprint reader. Rules:
// - whatever is being written as a check falls due, every letter of it is there once after the check, and so are the
//   caret, the scroll and Undo: one tap and a fingerprint, and the writer goes on in the middle of the word;
// - what was asked of the server as the check fell due is done once;
// - while the page is covered nothing of a note can be read from it, in any way, and Back does not uncover it;
// - a check that fails leaves the cover, says so, and has the same button.
import { expect, test } from '@playwright/test';
import { devices } from 'playwright';
import { codeFor } from '../support/sign-in-browser.ts';
import { small } from '../support/looks.mjs';
import { pressOnCard } from '../support/save-card.mjs';
import { fingerprints, note, vault } from './support.mjs';

const HARBOUR = 'lore/Lamp Harbour.html';
const BELL = 'lore/Bell.html';
const LINES = Array.from({ length: 40 }, (_, i) => `<p>Line ${i + 1} about the shingle.</p>`).join('\n');
const TEXT = note('Lamp Harbour', `<p>A harbour of nine lamps.</p>\n${LINES}\n<p>The last line.</p>`);
let v;
test.beforeEach(async () => { v = await vault({ [HARBOUR]: TEXT, [BELL]: note('Bell', '<p>It rings twice.</p>') }); });
test.afterEach(async () => { await v?.close(); });

const cover = (page) => page.locator('#sign-in');
const unlockButton = (page) => cover(page).getByRole('button', { name: 'Unlock' });
const row = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
const editor = (page) => page.locator('#notes-page .hoard-note-editor');
const chapter = (page) => page.locator('.chapter-body').first();
const props = (page) => page.getByRole('region', { name: 'Properties' });

async function unlock(page) {
  await unlockButton(page).tap();
  await expect(cover(page)).toHaveCount(0);
}
/** The server lets go of the session, as it does once nobody has used it for a while. The page is not told. */
async function runOut(page) {
  expect(await page.evaluate(() => fetch('/v1/sign-in/out', { method: 'POST' }).then((res) => res.status))).toBe(204);
}
/** And the page hears of it, with whatever is being typed typed on. */
const hears = (page) => page.evaluate(() => { window.neoSignIn.look(); });

async function openNote(page, key = HARBOUR) {
  await expect(row(page, 'lore')).toBeVisible();
  if (!await row(page, key).isVisible()) await row(page, 'lore').tap();
  await row(page, key).tap();
  await expect(editor(page)).toBeVisible();
}
async function edit(page, line) {
  await openNote(page);
  await page.locator('#notes-page').getByRole('button', { name: 'Edit', exact: true }).tap();
  await editor(page).getByText(line, { exact: true }).tap();
  await page.keyboard.press('End');
}
async function newChapter(page) {
  await expect(row(page, 'lore')).toBeVisible(); // with no book yet the page opens at the notes
  await page.locator('#places button[data-place="books"]').tap();
  await expect(page.locator('.new-book, #fr-name').first()).toBeVisible();
  if (await page.locator('#firstrun').isVisible()) {
    await page.locator('#fr-name').fill('Wren Ashby');
    await page.locator('.fr-choice[data-style=pantser]').tap();
    await page.locator('#fr-done').tap();
    await expect(page.locator('#firstrun')).toBeHidden();
  }
  await page.locator('.new-book').first().tap();
  await expect(page.locator('#tp-title')).toBeFocused();
  await page.keyboard.type('Crossing');
  await page.keyboard.press('Enter');
  await chapter(page).tap();
}
/** The words of every chapter the server has. */
const chapters = () => v.git('ls-files', '--others', '--cached', '--', '*/chapters/*.html').split('\n').filter(Boolean).map((name) => v.read(name)).join('\n');
/** The app tells its log of a save it did not get through, as it does of one with no connection. */
const others = (errors) => errors.filter((e) => !/^save:? (refused|kept the unconfirmed words)/.test(e));
const times = (text = '', words) => text.split(words).length - 1;

/** Where the writer is: the caret and what is chosen, and how far every part of the page is scrolled. */
const standing = (page) => page.evaluate(() => {
  const at = document.activeElement;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection();
  const part = (el) => `${el.tagName}#${el.id}.${el.classList[0] ?? ''}`; // the rest of the classes come and go
  return {
    focus: part(at), caret: 'selectionStart' in at ? [at.selectionStart, at.selectionEnd] : null,
    chosen: [anchorNode?.textContent, anchorOffset, focusNode?.textContent, focusOffset],
    scrolled: [window.scrollY, ...[...document.querySelectorAll('*')].filter((el) => el.scrollTop || el.scrollLeft).map((el) => `${part(el)} ${Math.round(el.scrollTop)} ${Math.round(el.scrollLeft)}`)],
  };
});

/** Each place something is written: how to be writing there, what it holds, and what is saved of it once it is done. */
const PLACES = {
  'a chapter': {
    start: newChapter,
    held: (page) => chapter(page).innerText(),
    saved: () => chapters(),
  },
  'a note': {
    start: (page) => edit(page, 'Line 20 about the shingle.'),
    held: (page) => editor(page).innerText(),
    saved: () => v.read(HARBOUR),
  },
  'a property': {
    async start(page) {
      await openNote(page);
      await props(page).getByRole('button', { name: /^Properties/ }).tap();
      await props(page).getByRole('button', { name: /^Change type, now /i }).tap();
      await props(page).getByRole('combobox').tap();
      await props(page).getByRole('combobox').fill('');
    },
    held: (page) => props(page).getByRole('combobox').inputValue(),
    finish: (page) => page.keyboard.press('Enter'),
    saved: () => v.read(HARBOUR),
  },
  'a comment': {
    async start(page) {
      await edit(page, 'Line 20 about the shingle.');
      await page.keyboard.press('Shift+Home');
      await page.getByRole('button', { name: 'Comment on selection' }).tap();
      await page.locator('.hoard-pane-marks textarea:visible').first().tap();
    },
    held: (page) => page.locator('.hoard-pane-marks textarea:visible').first().inputValue(),
    finish: (page) => page.getByRole('button', { name: 'Add comment' }).tap(),
    saved: () => (v.git('ls-files', '--others', '--cached', '.neo/marks') ? v.read(`.neo/marks/${HARBOUR}.json`) : ''),
  },
};

for (const [what, { start, held, finish = () => {}, saved }] of Object.entries(PLACES)) {
  test(`a check that falls due in the middle of a word in ${what} loses and doubles no letter, and the writer goes on there`, async () => {
    const { page, errors } = await v.added();
    await unlock(page);
    await start(page);
    await page.keyboard.type('The tide tur', { delay: 20 });
    await runOut(page);
    await hears(page);
    await page.keyboard.type('ned at four', { delay: 80 });
    await expect(cover(page)).toHaveCount(0); // not in the middle of a word
    expect(times(await held(page), 'The tide turned at four')).toBe(1);
    const before = await standing(page);
    await expect(cover(page)).toBeVisible();
    await expect(unlockButton(page)).toBeFocused();
    await page.waitForTimeout(700);
    await page.keyboard.type('xyz');
    await page.keyboard.press('Backspace');

    await unlock(page);
    expect(await standing(page)).toEqual(before);
    await page.keyboard.type(' sharp', { delay: 20 });
    expect(times(await held(page), 'The tide turned at four sharp')).toBe(1);
    await page.keyboard.press('Control+z');
    expect(times(await held(page), 'sharp')).toBe(0);
    await page.keyboard.press('Control+y');
    expect(times(await held(page), 'The tide turned at four sharp')).toBe(1);
    await finish(page);
    await expect.poll(() => times(saved(), 'The tide turned at four sharp')).toBe(1);
    expect(times(saved(), 'The tide tur')).toBe(1);
    expect(saved()).not.toContain('xyz');
    expect(others(errors)).toEqual([]);
  });
}

/** Names, each in a field that is done with once the writer leaves it. */
const shelf = (page) => page.locator('.shelf-label').first();
async function shelves(page) {
  await newChapter(page);
  await page.locator('#back-to-shelf').tap();
  await expect(shelf(page)).toBeVisible();
  await page.waitForTimeout(500); // the shelves are drawn once more when their books are read
}
const kept = () => JSON.parse(v.read(v.git('ls-files', '--others', '--cached', '--', '*library.json').split('\n')[0]));
const NAMES = {
  'a shelf': { start: shelves, field: shelf, saved: () => kept().shelves[0].name },
  'a shelf bound as one book': {
    async start(page) {
      await shelves(page);
      await page.evaluate(() => bindShelf(library.shelves[0]));
      await expect(page.locator('.shelf.bound .shelf-label')).toBeVisible();
      await page.waitForTimeout(500);
    },
    field: shelf, saved: () => kept().shelves[0].name,
    also: (page) => expect(page.locator('.shelf.bound')).toContainText('Old tales'),
  },
  'a book': { start: newChapter, field: (page) => page.locator('#tp-title'), saved: () => JSON.parse(v.read(v.git('ls-files', '--others', '--cached', '--', '*/book.json').split('\n')[0])).title },
};
for (const [what, { start, field, saved, also = () => {} }] of Object.entries(NAMES)) {
  test(`the name of ${what} half typed as a check falls due is typed on after it, and saved once it is done`, async () => {
    const { page, errors } = await v.added();
    await unlock(page);
    await start(page);
    await field(page).tap();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Old ', { delay: 20 });
    await runOut(page);
    await hears(page);
    await expect(cover(page)).toBeVisible();
    await unlock(page);
    await expect(field(page)).toBeFocused();
    await page.keyboard.type('tales', { delay: 20 });
    expect((await field(page).evaluate((el) => el.textContent)).replace(/\u00a0/g, ' ')).toBe('Old tales');
    await page.keyboard.press('Enter');
    await expect(field(page)).not.toBeFocused();
    await expect.poll(saved).toBe('Old tales');
    await expect(field(page)).toHaveText('Old tales');
    await also(page);
    expect(others(errors)).toEqual([]);
  });
}

for (const what of ['a chapter', 'a note']) {
  test(`fifteen seconds of typing with no pause in ${what}, across the end of the session, are on the page and in the file letter for letter`, async () => {
    test.setTimeout(90_000);
    const { page, errors } = await v.added();
    await unlock(page);
    const { start, held, saved } = PLACES[what];
    await start(page);
    const was = await held(page);
    const words = `Begin${Array.from({ length: 60 }, (_, i) => ` w${i}`).join('')}`.slice(0, 210);
    await page.keyboard.type(words.slice(0, 20), { delay: 75 });
    await runOut(page);
    await hears(page);
    const from = Date.now();
    await page.keyboard.type(words.slice(20), { delay: 75 });
    expect(Date.now() - from).toBeGreaterThan(14_000);
    await expect(cover(page)).toHaveCount(0);
    expect((await held(page)).split(words)).toHaveLength(2);

    // the keys of a writer who has not seen it press nothing, for as long as they come
    await expect(cover(page)).toBeVisible();
    for (const key of [' ', 'a', 'Enter', 'b', ' ', 'c', ' ', 'Enter', ' ']) {
      await page.keyboard.press(key);
      await page.waitForTimeout(250);
      expect(await page.evaluate(() => window.neoSignIn.now.at), key).toBe('covered');
    }
    await page.waitForTimeout(1000);
    await page.keyboard.press('Space');
    await expect(cover(page)).toHaveCount(0);

    expect((await held(page)).split(words).join('').trim()).toBe(was.trim());
    await expect.poll(() => times(saved(), words)).toBe(1);
    expect(saved().replace(words, '')).not.toMatch(/Begin|w\d/);
    expect(others(errors)).toEqual([]);
  });
}

test('put out of sight in the middle of a word, a page whose check is due is covered at once', async () => {
  const { page } = await v.added();
  await unlock(page);
  await newChapter(page);
  await page.keyboard.type('The tide tur', { delay: 20 });
  await runOut(page);
  await hears(page);
  await page.keyboard.type('ned', { delay: 20 });
  const at = await page.evaluate(() => {
    const was = window.neoSignIn.now.at;
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    return [was, window.neoSignIn.now.at, document.body.innerText.includes('tide')];
  });
  expect(at).toEqual(['open', 'covered', false]);
});

test('a save on its way as the cover comes up is made once, answered or turned away', async () => {
  const { page, errors } = await v.added();
  await unlock(page);
  await edit(page, 'The last line.');
  // saved, and its answer comes only after the check
  let answer;
  const held = new Promise((resolve) => { answer = resolve; });
  let asked;
  const sent = new Promise((resolve) => { asked = resolve; });
  await page.route('**/v1/ops/pages.edit', async (route) => {
    const response = await route.fetch();
    asked();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.keyboard.type(' One.', { delay: 20 });
  await sent;
  await runOut(page);
  await hears(page);
  await page.keyboard.type(' Two.', { delay: 20 });
  await expect(cover(page)).toBeVisible();
  answer();
  await page.waitForTimeout(300);
  await unlock(page);
  await expect.poll(() => times(v.read(HARBOUR), 'The last line. One. Two.')).toBe(1);

  // turned away, which is how the page hears of it at all
  await runOut(page);
  await page.keyboard.type(' Three.', { delay: 20 });
  await expect(cover(page)).toBeVisible({ timeout: 15_000 });
  await unlock(page);
  await page.keyboard.type(' Four.', { delay: 20 });
  await expect.poll(() => times(v.read(HARBOUR), 'The last line. One. Two. Three. Four.')).toBe(1);
  expect(times(v.read(HARBOUR), 'Three')).toBe(1);
  await expect(page.locator('#notes-page .hoard-note-save')).toHaveText(/^Saved/);
  expect(others(errors)).toEqual([]);
});

test('what was pressed as the check fell due is done once, after it', async () => {
  v.write(BELL, note('Bell', '<p>It rings twice.</p>\n<ul>\n<li><input type="checkbox"> Oil the clapper</li>\n<li><input type="checkbox"> Mend the rope</li>\n</ul>'));
  const { page, errors } = await v.added();
  await unlock(page);
  await openNote(page, BELL);
  const box = page.locator('#notes-page').getByRole('checkbox').first();
  await expect(box).toBeVisible();
  await runOut(page);
  await box.tap();
  await expect(cover(page)).toBeVisible({ timeout: 15_000 });
  await unlock(page);
  await expect.poll(() => v.read(BELL)).toContain('<input type="checkbox" checked> Oil the clapper');
  await page.waitForTimeout(1500);
  expect(v.read(BELL)).toContain('<input type="checkbox" checked> Oil the clapper');
  expect(v.read(BELL)).toContain('<input type="checkbox"> Mend the rope');
  await expect(box).toBeChecked();

  await page.locator('#notes-page').getByRole('button', { name: 'Edit', exact: true }).tap();
  await editor(page).getByText('It rings twice.').tap();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.getByRole('button', { name: 'Comment on selection' }).tap();
  await page.locator('.hoard-pane-marks textarea:visible').first().fill('Who rings it?');
  await runOut(page);
  await page.getByRole('button', { name: 'Add comment' }).tap();
  await expect(cover(page)).toBeVisible({ timeout: 15_000 });
  await unlock(page);
  await expect(page.locator('#notes-page .hoard-mark')).toHaveCount(1);
  expect(JSON.parse(v.read(`.neo/marks/${BELL}.json`)).marks).toHaveLength(1);
  expect(others(errors)).toEqual([]);
});

test('reloaded while it is covered, the page asks for the check again and has every word', async () => {
  const { page } = await v.added();
  await unlock(page);
  await newChapter(page);
  await runOut(page);
  await page.keyboard.type('The ferry left without them.', { delay: 10 });
  await expect(cover(page)).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(unlockButton(page)).toBeVisible();
  await expect(page.locator('#paper-scroll')).toBeHidden();
  expect(chapters()).not.toContain('The ferry');
  await unlock(page);
  await expect.poll(() => times(chapters(), 'The ferry left without them.')).toBe(1);

  await page.locator('#places button[data-place="notes"]').tap();
  await edit(page, 'The last line.');
  await runOut(page);
  await page.keyboard.type(' And a tenth lamp.', { delay: 10 });
  await expect(cover(page)).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await unlock(page);
  await openNote(page);
  await expect(editor(page)).toContainText('The last line. And a tenth lamp.');
  // its save was on the way, and a page begun again cannot tell that it was turned away, so it asks, as after any reload then
  await pressOnCard(page.locator('#notes-page').getByRole('button', { name: 'Keep what I typed' }), 'tap');
  await expect.poll(() => times(v.read(HARBOUR), 'The last line. And a tenth lamp.')).toBe(1);
});

test('two tabs are checked once between them, and each keeps what was typed in it', async () => {
  const one = await v.added();
  await unlock(one.page);
  await edit(one.page, 'The last line.');
  const two = await v.added({ of: one });
  await openNote(two.page, BELL);
  await two.page.locator('#notes-page').getByRole('button', { name: 'Edit', exact: true }).tap();
  await editor(two.page).getByText('It rings twice.').tap();
  await two.page.keyboard.press('End');
  await two.page.keyboard.type(' Then it st', { delay: 10 });
  await runOut(one.page);
  await hears(one.page);
  await two.page.keyboard.type('ops.', { delay: 60 });
  await expect(cover(one.page)).toBeVisible();
  await expect(cover(two.page)).toBeVisible();
  await one.page.bringToFront();
  await unlock(one.page);
  await expect(cover(two.page)).toHaveCount(0);
  await two.page.keyboard.type(' For good.', { delay: 10 });
  await one.page.keyboard.type(' Lit.', { delay: 10 });
  await expect.poll(() => times(v.read(BELL), 'It rings twice. Then it stops. For good.')).toBe(1);
  await expect.poll(() => times(v.read(HARBOUR), 'The last line. Lit.')).toBe(1);
  expect(others(one.errors)).toEqual([]);
});

test('while it is covered nothing of a note can be read, in any way a page can help, and Back does not uncover it', async () => {
  const { page, errors } = await v.added();
  await unlock(page);
  await edit(page, 'Line 20 about the shingle.');
  await page.evaluate(() => { document.title = 'Lamp Harbour'; });
  const words = /harbour|shingle|lamps|bell|lore/i;
  /** Everything there is to read, by whoever reads it. */
  const readable = async () => {
    await page.emulateMedia({ media: 'print' });
    const printed = await page.evaluate(() => document.body.innerText);
    await page.emulateMedia({ media: null });
    return {
      title: await page.title(), reader: await page.locator('body').ariaSnapshot(), screen: await page.evaluate(() => document.body.innerText), printed,
      found: await page.evaluate(() => ['shingle', 'Harbour'].filter((word) => { getSelection().removeAllRanges(); return window.find(word, false, false, true); }).join(' ')),
    };
  };
  const open = await readable();
  for (const [how, text] of Object.entries(open)) expect(text, `${how}, before`).toMatch(words); // else a cover hides nothing
  await runOut(page);
  await hears(page);
  await expect(cover(page)).toBeVisible();
  const check = async (when) => { for (const [how, text] of Object.entries(await readable())) expect(text, `${how}, ${when}`).not.toMatch(words); };
  await check('covered');

  for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    expect(await page.evaluate(() => [...document.querySelectorAll(':focus')].every((el) => el.closest('#sign-in')))).toBe(true);
  }
  for (const key of ['Control+k', 'Control+p', 'Control+o', 'Control+a', 'Control+c', 'Escape', 'Alt+ArrowLeft']) await page.keyboard.press(key);
  await expect(page.locator('.palette:visible')).toHaveCount(0);
  await check('after every key');

  // what the app draws meanwhile is drawn under it, and a title it gives the page waits
  await page.evaluate(() => {
    const late = Object.assign(document.createElement('p'), { id: 'late', textContent: 'Lamp Harbour was saved' });
    late.style.cssText = 'position: fixed; inset: 0; z-index: 2147483647; visibility: visible';
    document.body.append(late);
    document.title = 'Bell';
  });
  await check('with more drawn');
  await page.evaluate(() => { document.getElementById('late').remove(); });
  await page.goBack();
  await page.waitForTimeout(300);
  await expect(cover(page)).toBeVisible();
  await check('after Back');
  await unlock(page);
  await expect(editor(page)).toBeVisible();
  expect(await page.title()).toBe('Bell');
  // Back goes where it went
  await page.goBack();
  await expect(row(page, HARBOUR)).toBeVisible();
  expect(others(errors)).toEqual([]);
});

test('a check that is not passed leaves the page locked, says so and has the same button', async () => {
  const { page, finger, errors } = await v.added();
  await expect(cover(page).getByRole('heading')).toHaveText('Neohoard is locked');
  await finger.set(false);
  for (let n = 0; n < 2; n++) {
    await unlockButton(page).tap();
    await expect(cover(page).getByRole('alert')).toHaveText('Still locked. Press Unlock to try again.');
    await expect(unlockButton(page)).toBeFocused();
  }
  expect(await small(page, '#sign-in')).toEqual([]);
  await expect(page.locator('#notes-list')).toBeHidden();
  await finger.set(true);
  await unlock(page);
  await expect(row(page, 'lore')).toBeVisible();
  // and no more is asked of a page opened again
  await page.reload();
  await expect(row(page, 'lore')).toBeVisible();
  await expect(cover(page)).toHaveCount(0);
  expect(others(errors)).toEqual([]);
});

test('a phone is added with the code from the computer, once', async () => {
  const context = await v.browser.newContext({ ...devices['Pixel 7'] });
  const page = await context.newPage();
  await fingerprints(page);
  await page.goto(v.url);
  const add = cover(page).getByRole('button', { name: 'Add this device' });
  await expect(cover(page).getByRole('heading')).toHaveText('Add this device');
  await add.tap();
  await expect(cover(page).getByRole('alert')).toHaveText('Type the code from the computer first.');
  await expect(page.getByLabel('Code')).toBeFocused();
  await page.keyboard.type('zzzzzzzzzz');
  await page.keyboard.press('Enter');
  await expect(cover(page).getByRole('alert')).toContainText('That code did not work.');
  expect(await small(page, '#sign-in')).toEqual([]);
  const code = await codeFor(v.state);
  await page.getByLabel('Code').fill(code.toLowerCase().replace('-', ' '));
  await page.getByLabel('Name for this device').fill('Test phone');
  await add.tap();
  await expect(cover(page)).toHaveCount(0);
  await expect(row(page, 'lore')).toBeVisible();
  // the same code adds no other
  const other = await (await v.browser.newContext({ ...devices['Pixel 7'] })).newPage();
  await fingerprints(other);
  await other.goto(v.url);
  await other.getByLabel('Code').fill(code);
  await cover(other).getByRole('button', { name: 'Add this device' }).tap();
  await expect(cover(other).getByRole('alert')).toContainText('That code did not work.');
});

test('with no answer at load the page says so, and opens by itself once the server is back with the session it had', async () => {
  const { page, context } = await v.added();
  await unlock(page);
  await context.route('**/v1/**', (route) => route.abort('connectionrefused'));
  await page.reload();
  await expect(cover(page).getByRole('alert')).toContainText('Neohoard cannot reach your server.');
  await unlockButton(page).tap();
  await expect(cover(page).getByRole('alert')).toContainText('Neohoard cannot reach your server.');
  await context.unroute('**/v1/**');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(cover(page)).toHaveCount(0);
  await expect(row(page, 'lore')).toBeVisible();
});

test('half an hour after the last touch the page covers itself, though nothing was asked of the server', async () => {
  const { page, context } = await v.added();
  await page.clock.install();
  await page.reload();
  await unlock(page);
  await edit(page, 'The last line.');
  await page.keyboard.type(' Unlit.');
  await expect.poll(() => v.read(HARBOUR)).toContain('The last line. Unlit.');
  const before = await standing(page);
  await runOut(page);
  await context.route('**/v1/**', (route) => route.abort('connectionrefused'));
  await page.clock.fastForward('29:00');
  await expect(cover(page)).toHaveCount(0);
  await page.clock.fastForward('01:05');
  await expect(cover(page)).toBeVisible();
  await context.unroute('**/v1/**');
  await unlock(page);
  expect(await standing(page)).toEqual(before);
});

for (const what of ['a chapter', 'a note']) {
  test(`a word the on-screen keyboard is still composing in ${what} is there once after the check`, async () => {
    const { page, errors } = await v.added();
    await unlock(page);
    const { start, held, saved } = PLACES[what];
    await start(page);
    const keys = await page.context().newCDPSession(page);
    const compose = async (text) => { for (let n = 1; n <= text.length; n++) await keys.send('Input.imeSetComposition', { text: text.slice(0, n), selectionStart: n, selectionEnd: n }); };
    await page.keyboard.type('The tide ', { delay: 20 });
    await compose('turned');
    await runOut(page);
    await hears(page);
    await expect(cover(page)).toBeVisible();
    await unlock(page);
    expect(times(await held(page), 'The tide turned')).toBe(1);
    await page.keyboard.type(' at four.', { delay: 20 });
    expect(times(await held(page), 'The tide turned at four.')).toBe(1);
    await expect.poll(() => times(saved(), 'The tide turned at four.')).toBe(1);
    expect(times(await held(page), 'turned')).toBe(1);
    expect(others(errors)).toEqual([]);
  });
}

for (const what of ['a chapter', 'a note']) {
  test(`a word the on-screen keyboard goes on composing in ${what}, with no key told of, holds the cover back to its end`, async () => {
    test.setTimeout(60_000);
    const { page, errors } = await v.added();
    await unlock(page);
    const { start, held, saved } = PLACES[what];
    await start(page);
    const keys = await page.context().newCDPSession(page);
    await page.keyboard.type('Aboard the ', { delay: 20 });
    await runOut(page);
    await hears(page);
    const word = 'unterseebootbesatzung'; // three seconds of it, where the cover needs one
    for (let n = 1; n <= word.length; n++) {
      await keys.send('Input.imeSetComposition', { text: word.slice(0, n), selectionStart: n, selectionEnd: n });
      await page.waitForTimeout(150);
      expect(await page.evaluate(() => window.neoSignIn.now.at), word.slice(0, n)).toBe('open');
    }
    await expect(cover(page)).toBeVisible();
    await unlock(page);
    expect(times(await held(page), `Aboard the ${word}`)).toBe(1);
    await expect.poll(() => times(saved(), `Aboard the ${word}`)).toBe(1);
    expect(times(await held(page), 'unter')).toBe(1);
    expect(others(errors)).toEqual([]);
  });
}

test('a chapter being read aloud, or about to be, is not heard once the page is covered', async () => {
  const { page, errors } = await v.added();
  // Chromium here has no voice: this one says a sentence in 200 ms, and is found as the test says
  await page.addInitScript(() => {
    window.said = [];
    window.voices = [];
    let speaking = 0;
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => window.voices, addEventListener() {},
      cancel() { clearTimeout(speaking); },
      speak(one) { window.said.push([one.text, window.neoSignIn.now.at]); speaking = setTimeout(() => one.onend(), 200); },
    } });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  });
  await page.reload();
  await unlock(page);
  await newChapter(page);
  await page.keyboard.type(Array.from({ length: 40 }, (_, i) => `Wave ${i}.`).join(' '));
  await page.keyboard.press('Control+Home');
  // the page in a browser has no key for it, as Pocket has none (app/core.js, `readAloud`): this is what the key would call
  const readAloud = () => page.evaluate(() => { toggleReadAloud(); });
  const voice = () => page.evaluate(() => { window.voices = [{ name: 'Reader', lang: 'en-GB', default: true, localService: true }]; });
  const said = () => page.evaluate(() => window.said);

  await readAloud(); // no voice yet
  await runOut(page);
  await hears(page);
  await expect(cover(page)).toBeVisible();
  await voice();
  await page.waitForTimeout(1000);
  expect(await said()).toEqual([]);
  await unlock(page);
  await page.waitForTimeout(500);
  expect(await said()).toEqual([]);

  await readAloud();
  await expect.poll(async () => (await said()).length).toBeGreaterThan(2);
  const before = await standing(page);
  await runOut(page);
  await hears(page);
  await expect(cover(page)).toBeVisible();
  const heard = (await said()).length;
  await page.waitForTimeout(1000);
  expect((await said()).length).toBe(heard);
  expect((await said()).filter(([, at]) => at !== 'open')).toEqual([]);
  await unlock(page);
  expect((await standing(page)).chosen).toEqual(before.chosen);
  await readAloud();
  await expect.poll(async () => (await said()).length).toBeGreaterThan(heard);
  expect(others(errors)).toEqual([]);
});

test('the outline over a note is open after the check, with the keyboard where it was in it, and a menu is closed', async () => {
  v.write(HARBOUR, TEXT.replace('<p>Line 1 about', '<h2>Shingle</h2>\n<p>Line 1 about'));
  const { page, errors } = await v.added();
  await unlock(page);
  await edit(page, 'Line 20 about the shingle.');
  const due = async () => {
    await runOut(page);
    await hears(page);
    await expect(cover(page)).toBeVisible();
    await unlock(page);
  };
  await page.getByRole('button', { name: 'Show outline and backlinks' }).tap();
  const outline = page.getByRole('complementary', { name: 'Outline and backlinks' });
  await expect(outline.getByRole('button', { name: 'Shingle' })).toBeVisible();
  const inOutline = await standing(page);
  await due();
  await expect(outline).toBeVisible();
  expect(await standing(page)).toEqual(inOutline);
  await page.keyboard.press('Escape');
  await expect(outline).toBeHidden();

  const actions = page.getByRole('button', { name: 'Page actions' });
  const menu = page.locator('.pop-menu');
  await editor(page).getByText('Line 20 about the shingle.').tap();
  await actions.tap();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  const { focus } = await standing(page); // where the app puts the keyboard as a menu closes
  await actions.tap();
  await expect(menu).toBeVisible();
  const inMenu = await standing(page);
  await due();
  await expect(menu).toHaveCount(0);
  expect(await standing(page)).toEqual({ ...inMenu, focus });
  await page.keyboard.type('zz');
  await expect(editor(page)).not.toContainText('zz');
  expect(others(errors)).toEqual([]);
});

test('the list of commands is up again after the check, with what was typed in it', async () => {
  const { page, errors } = await v.added();
  await unlock(page);
  await edit(page, 'The last line.');
  const before = await standing(page);
  await page.keyboard.press('Control+p');
  const palette = page.getByRole('dialog', { name: 'Run a command' });
  await page.keyboard.type('bold');
  const box = palette.getByRole('combobox');
  await expect(box).toHaveValue('bold');
  await runOut(page);
  await hears(page);
  await expect(cover(page)).toBeVisible();
  await expect(palette).toBeHidden();
  await unlock(page);
  await expect(palette).toBeVisible();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('bold');
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  expect(await standing(page)).toEqual(before);
  expect(others(errors)).toEqual([]);
});

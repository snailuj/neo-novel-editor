// Rule: on a phone a link that leads to no note opens an empty one, whose file the server has once
// something is typed; what the server cannot take is kept in the browser, said and offered on the
// list, and is in the file once when it can.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { note, vault } from './support.mjs';
import { pressOnCard } from '../support/save-card.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `start-${name}-phone.png`) }); };

const QUAY = 'lore/Quay.html';
const FERRY = 'inbox/Night Ferry.html';
const NOTES = { [QUAY]: note('Quay', '<p>The last boat is the [[Night Ferry]] of the week.</p>'), 'inbox/Rope.html': note('Rope', '<p>Rope.</p>', 'inbox') };
let v;
const served = async (folders) => { v = await vault(NOTES, folders); return v.phone(); };
test.afterEach(async () => { await v?.close(); });

const row = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
const line = (page) => page.locator('.hoard-note-state');
const alert = (page) => page.locator('.hoard-note-problem');
const offer = (page) => page.locator('.hoard-unmade-note:visible');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const read = (id) => { try { return v.read(id); } catch { return ''; } };
const wordsOf = (html) => [...html.matchAll(/<p>(.*?)<\/p>/g)].map(([, words]) => words);

async function begin(page) {
  if (!await row(page, QUAY).isVisible()) await row(page, 'lore').tap();
  await row(page, QUAY).tap();
  await page.locator('.hoard-note-editor .hne-link-missing', { hasText: 'Night Ferry' }).tap();
  await expect(line(page)).toHaveText('This note isn\'t made yet. Nothing is saved until you type, and then it goes in inbox.');
}
/** In sight above the text, and tall enough for a thumb. */
async function inReach(page, ...names) {
  for (const name of names) {
    await expect(button(page, name)).toBeInViewport({ ratio: 1 });
    expect((await button(page, name).boundingBox()).height).toBeGreaterThanOrEqual(44);
  }
}

test('a tap on it opens the note, what is typed is in its file, and Back is the list with the note in it', async () => {
  const { page, errors } = await served();
  await begin(page);
  await shot(page, 'not started');
  await page.goBack();
  await expect(page.locator('#notes-left')).toBeVisible();
  expect(read(FERRY)).toBe('');
  await expect(offer(page)).toHaveCount(0);
  await begin(page);
  await page.keyboard.type('Fog on the water.');
  await expect(line(page)).toHaveText('In inbox, only started: 4 of 40 words.');
  expect(wordsOf(read(FERRY))).toEqual(['Fog on the water.']);
  await shot(page, 'only started');
  await page.goBack();
  await expect(row(page, FERRY)).toBeVisible();
  expect(errors).toEqual([]);
});

test('the first letter typed moves no text', async () => {
  const { context, page } = await served();
  await begin(page);
  const top = () => page.evaluate(() => Math.round(document.querySelector('.hoard-note-editor .cm-line').getBoundingClientRect().top));
  const before = await top();
  await page.keyboard.type('F');
  await expect(line(page)).toHaveText('Making this note in inbox…');
  expect(await top()).toBe(before);
  await expect(line(page)).toHaveText('In inbox, only started: 1 of 40 words.');
  expect(await top()).toBe(before);
  // with no connection too, once the page has said that there is none
  await page.goBack();
  v.remove(FERRY);
  await page.reload();
  await begin(page);
  await context.setOffline(true);
  await expect(page.locator('#web-net.on')).toBeVisible({ timeout: 15_000 });
  const offline = await top();
  await page.keyboard.type('F');
  await expect(line(page)).toHaveText('Making this note in inbox…');
  expect(await top()).toBe(offline);
});

test('with no connection it opens as well, and its words are kept, offered on the list, and made when there is one', async () => {
  const { context, page } = await served();
  await row(page, 'lore').tap();
  await row(page, QUAY).tap();
  await expect(page.locator('.hoard-note-editor .hne-link-missing')).toBeVisible();
  await context.setOffline(true);
  await page.locator('.hoard-note-editor .hne-link-missing').tap();
  await expect(line(page)).toContainText('Nothing is saved until you type', { timeout: 15_000 });
  await page.keyboard.type('Fog on the water.');
  await expect(line(page)).toHaveText('This note isn\'t made yet. What you typed is kept.', { timeout: 15_000 });
  await expect(page.locator('#notes-page .hoard-note-save')).toHaveText('Offline');
  await expect(page.locator('#web-net')).toHaveText('Offline. Your words are kept on this phone and saved when it is back online with the note open.');
  await shot(page, 'not made');
  await page.goBack();
  await expect(offer(page)).toContainText('Night Ferry is not made yet. What you typed is kept.');
  await inReach(page, 'Open it');
  await shot(page, 'offered');
  await context.setOffline(false);
  await page.reload();
  await expect(offer(page)).toContainText('Night Ferry is not made yet. What you typed is kept.');
  await button(page, 'Open it').tap();
  await expect(line(page)).toHaveText('In inbox, only started: 4 of 40 words.', { timeout: 15_000 });
  expect(wordsOf(read(FERRY))).toEqual(['Fog on the water.']);
  await page.goBack();
  await expect(offer(page)).toHaveCount(0);
});

test('one whose answer is lost is made once, with what was typed since', async () => {
  const { page } = await served();
  await begin(page);
  let left = 3;
  await page.route('**/v1/ops/pages.create', async (route) => {
    if (left-- <= 0) return route.continue();
    await route.fetch();
    return route.abort('connectionreset');
  });
  await page.keyboard.type('Fog');
  await expect.poll(() => wordsOf(read(FERRY)), { timeout: 15_000 }).toEqual(['Fog']);
  await page.keyboard.type(' on the water.');
  await expect.poll(() => wordsOf(read(FERRY)), { timeout: 30_000 }).toEqual(['Fog on the water.']);
  await expect(alert(page)).toBeHidden();
  await expect(page.locator('.hoard-note-editor .cm-content')).toContainText('Fog on the water.');
});

test('a folder the server does not share is why it is not made', async () => {
  const { page } = await served('lore,projects');
  await begin(page);
  await page.keyboard.type('Fog');
  await expect(alert(page)).toHaveText('This note was not made: the server does not share the inbox folder. Your words are kept on this phone.', { timeout: 15_000 });
  expect(read(FERRY)).toBe('');
});

test('one made somewhere else as the writer types stands beside its file until one of two buttons in reach is pressed', async () => {
  const { page } = await served();
  await begin(page);
  let go;
  const held = new Promise((resolve) => { go = resolve; });
  await page.route('**/v1/ops/pages.create', async (route) => { await held; await route.continue(); }, { times: 1 });
  await page.keyboard.type('Fog on the water.');
  const theirs = note('Night Ferry', '<p>The ferry sails at dusk.</p>', 'inbox');
  await page.waitForTimeout(1000);
  v.write(FERRY, theirs);
  go();
  await expect(line(page)).toHaveText('This note was made somewhere else while you were typing. Nothing has been written over. Choose which text to keep.', { timeout: 15_000 });
  await inReach(page, 'Keep what I typed', 'Use the file\'s text');
  await shot(page, 'made elsewhere');
  expect(read(FERRY)).toBe(theirs);
  await pressOnCard(button(page, 'Keep what I typed'), 'tap');
  await expect.poll(() => wordsOf(read(FERRY)), { timeout: 15_000 }).toEqual(['Fog on the water.']);
});

// Reading first on a phone, and a note with no file: there is nothing to read in one, so it is typed in.
const content = (page) => page.locator('.hoard-note-editor .cm-content').first();
const inText = (page) => page.evaluate(() => !!document.activeElement?.closest('.hoard-note-editor .cm-content'));
async function typedIn(page, what) {
  await expect(content(page), what).toHaveAttribute('contenteditable', 'true');
  await expect(button(page, 'Done'), what).toBeVisible();
  await expect(button(page, 'Edit'), what).toHaveCount(0);
  expect(await inText(page), `${what}: the keyboard is in the text`).toBe(true);
}
async function reads(page, what) {
  await expect(content(page), what).toHaveAttribute('contenteditable', 'false');
  await expect(button(page, 'Edit'), what).toBeVisible();
  expect(await inText(page), what).toBe(false);
}

for (const [how, body] of [
  ['a name typed in brackets', '<p>The last boat is the [[Night Ferry]] of the week.</p>'],
  ['an address', '<p>The last boat is the <a href="../inbox/Night%20Ferry.html">Night Ferry</a> of the week.</p>'],
]) {
  test(`one begun by a tap on ${how}, in a note that is read, is typed in from the start and stays so once its file is made`, async () => {
    const { page, errors } = await served();
    v.write(QUAY, note('Quay', body));
    await row(page, 'lore').tap();
    await row(page, QUAY).tap();
    await reads(page, 'the note the link is in');
    await page.locator('.hoard-note-editor .hne-link-missing', { hasText: 'Night Ferry' }).tap();
    await expect(line(page)).toContainText('Nothing is saved until you type');
    await typedIn(page, 'not made yet');
    await page.keyboard.type('Fog on the water.');
    await expect(line(page)).toHaveText('In inbox, only started: 4 of 40 words.');
    // past the second read of the notes, which the new file sets off
    await page.waitForTimeout(1500);
    await typedIn(page, 'once its file is made');
    // with nothing tapped since, so the caret is where the typing left it
    await page.keyboard.type(' Still typing.');
    await expect.poll(() => wordsOf(read(FERRY))).toEqual(['Fog on the water. Still typing.']);
    // like any note from then on: opened again after another, it is read
    await page.goBack();
    await row(page, QUAY).tap();
    await reads(page, 'another note after it');
    await page.goBack();
    await row(page, FERRY).tap();
    await expect(content(page)).toContainText('Still typing.');
    await reads(page, 'opened again');
    expect(errors).toEqual([]);
  });
}

test('in a note that is read, a tap on the last word of a link to a web page, which the arrow follows, opens it', async () => {
  const { page, errors } = await served();
  v.write(QUAY, note('Quay', '<p>The boats keep <a href="https://example.com/tides">the tide tables</a> by heart.</p>'));
  // the page opens an empty tab and sends it on, so the address is where the tab is sent
  await page.evaluate(() => { window.opened = []; window.open = () => { const tab = { location: {} }; window.opened.push(tab); return tab; }; });
  await row(page, 'lore').tap();
  await row(page, QUAY).tap();
  await reads(page, 'the note');
  await page.locator('.hoard-note-editor .hne-link-web .hne-link-arrow', { hasText: 'tables' }).tap();
  await expect.poll(() => page.evaluate(() => window.opened.map((tab) => tab.location.href))).toEqual(['https://example.com/tides']);
  await reads(page, 'the link opened');
  expect(errors).toEqual([]);
});

// Whose a note is stands above its text, so a slow answer about it may hold the note back, and never moves it once it is read.
for (const [whose, folder, says] of [['the librarian\'s', 'lore', true], ['the writer\'s', 'inbox', false]]) {
  test(`a note of ${whose}, whose owner is slow to answer, stays where it is first drawn`, async () => {
    const { page, errors } = await served();
    let asked = 0;
    await page.route('**/v1/ops/review.owners', async (route) => {
      asked++;
      await new Promise((resolve) => { setTimeout(resolve, 1000); });
      await route.continue();
    });
    await page.evaluate(() => {
      window.tops = [];
      const look = () => {
        const text = document.querySelector('#notes-page .hoard-note-editor .cm-line');
        if (text?.checkVisibility()) window.tops.push(text.getBoundingClientRect().top);
        requestAnimationFrame(look);
      };
      look();
    });
    await row(page, folder).tap();
    await row(page, folder === 'lore' ? QUAY : 'inbox/Rope.html').tap();
    await expect(content(page)).toBeVisible();
    // past the owner's answer, had the note been drawn without it
    await page.waitForTimeout(2000);
    const tops = await page.evaluate(() => window.tops);
    expect(asked).toBe(1);
    expect(tops.length).toBeGreaterThan(10);
    expect([...new Set(tops)]).toHaveLength(1);
    await expect(page.locator('.hoard-note-mode').getByText('The librarian\'s note.')).toHaveCount(says ? 1 : 0);
    expect(errors).toEqual([]);
  });
}

// Rule: whose a note is never holds the note back, nor what is typed in it, and moves nothing when it is known.
for (const [whose, folder, id, comes] of [['the librarian\'s', 'lore', QUAY, true], ['the writer\'s', 'inbox', 'inbox/Rope.html', true], ['a note', 'lore', QUAY, false]]) {
  test(`a note opens and is typed in though whose it is ${comes ? `(${whose}) is known only after` : 'is never known'}`, async () => {
    const { page, errors } = await served();
    let answer;
    const answered = new Promise((resolve) => { answer = resolve; });
    await page.route('**/v1/ops/review.owners', async (route) => { await answered; await route.continue(); });
    await row(page, folder).tap();
    await row(page, id).tap();
    await expect(content(page)).toBeVisible({ timeout: 1500 });
    await button(page, 'Edit').tap();
    // at its start: a link is in the middle of the line, and a tap there opens it
    await content(page).locator('.cm-line').last().tap({ position: { x: 4, y: 8 } });
    await page.keyboard.press('End');
    await page.keyboard.type(' Still typing');
    await expect.poll(() => read(id)).toContain('Still typing');
    // the line that says how far a note has come may change with the first words, so it is measured after
    const top = () => page.evaluate(() => document.querySelector('#notes-page .hoard-note-editor .cm-line').getBoundingClientRect().top);
    const says = page.locator('.hoard-note-mode').getByText('The librarian\'s note.');
    await expect(says).toHaveCount(0);
    const before = await top();
    if (comes) {
      const heard = page.waitForResponse('**/v1/ops/review.owners');
      answer();
      await heard;
    }
    await expect(says).toHaveCount(comes && folder === 'lore' ? 1 : 0);
    await page.waitForTimeout(200);
    expect(await top()).toBe(before);
    await page.keyboard.type(' on');
    await expect.poll(() => read(id)).toContain('Still typing on');
    expect(errors).toEqual([]);
    answer();
  });
}

test('a note whose owner does not read opens as the writer\'s, and says so', async () => {
  const { page } = await served();
  await page.route('**/v1/ops/review.owners', (route) => route.fulfill({ status: 500, body: '{}' }));
  await row(page, 'lore').tap();
  await row(page, QUAY).tap();
  await reads(page, 'the note');
  await expect(page.locator('#notes-page').getByText('Whose page this is could not be read')).toBeVisible();
  await expect(page.locator('.hoard-note-mode').getByText('The librarian\'s note.')).toHaveCount(0);
});

// The Edit and Done button shares the toolbar with the way back, and under the toolbar come the title, the state line and the text.
for (const width of [412, 320]) {
  test(`at ${width} pixels, Edit and Done cover no other control nor the title under them, and move no text`, async () => {
    const { page, errors } = await served();
    await page.setViewportSize({ width, height: 800 });
    await row(page, 'lore').tap();
    await row(page, QUAY).tap();
    await expect(line(page)).toHaveText('In lore, only started: 10 of 40 words.');
    // whose note it is comes a moment after the note, on a line above that one
    await expect(page.locator('.hoard-note-mode')).toContainText('The librarian\'s note.');
    const layout = () => page.evaluate(() => {
      const box = (el) => { const { left, top, right, bottom } = el.getBoundingClientRect(); return { left, top, right, bottom }; };
      const controls = [...document.querySelectorAll('#notes-all, #notes-page .hoard-col-bar button, #notes-page .hoard-crumbs')]
        .filter((el) => el.checkVisibility({ visibilityProperty: true }));
      const covered = [];
      for (const [i, a] of controls.entries()) {
        for (const b of controls.slice(i + 1).filter((other) => !a.contains(other) && !other.contains(a))) {
          const [p, q] = [box(a), box(b)];
          if (p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5) covered.push(`${a.className || a.id} over ${b.className || b.id}`);
        }
      }
      return {
        covered,
        toggle: box(document.querySelector('#notes-page .hoard-note-toggle')),
        title: box(document.querySelector('#notes-page .hoard-wiki-title')),
        state: box(document.querySelector('#notes-page .hoard-note-state')),
        text: box(document.querySelector('#notes-page .hoard-note-editor .cm-line')),
      };
    });
    const read = await layout();
    for (const [press, what] of [['Edit', 'typed in'], ['Done', 'read again']]) {
      // a second press soon after the first is taken for one double press
      await page.waitForTimeout(700);
      await button(page, press).tap();
      await expect(content(page), what).toHaveAttribute('contenteditable', press === 'Edit' ? 'true' : 'false');
      const now = await layout();
      expect(now.covered, what).toEqual([]);
      expect(now.toggle.right, what).toBeLessThanOrEqual(width);
      expect(now.toggle.bottom, what).toBeLessThanOrEqual(now.title.top);
      expect(now.title, what).toEqual(read.title);
      expect(now.state, what).toEqual(read.state);
      expect(now.text, what).toEqual(read.text);
    }
    expect(read.covered).toEqual([]);
    expect(read.toggle.bottom).toBeLessThanOrEqual(read.title.top);
    expect(read.title.bottom).toBeLessThanOrEqual(read.state.top);
    expect(errors).toEqual([]);
  });
}

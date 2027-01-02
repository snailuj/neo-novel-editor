// Rule: on a phone a task box ticks in a note that is read, and the file has it, once for each tap; the
// note stays read, with no keyboard, no caret and nothing moved. A note that may not change has dead boxes.
import { expect, test } from '@playwright/test';
import * as esbuild from 'esbuild';
import path from 'node:path';
import { note, vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

const JOBS = 'projects/Lamp jobs.html';
const filler = (words, n) => Array.from({ length: n }, (_, i) => `<p>${words} ${i + 1}.</p>`).join('\n');
const LIST = `${filler('Log of the lamps, day', 30)}
<h2>Jobs</h2>
<p>Done before the ferry.</p>
<ul>
<li><input type="checkbox"> Trim the wicks <code>keeper due:2026-08-07 4kgk8</code></li>
<li><input type="checkbox" checked> Sweep the stair</li>
<li><input type="checkbox"> Order whale oil</li>
</ul>
<p>Then the bell.</p>
<ul>
<li><input type="checkbox"> Polish the lens</li>
</ul>
<p>The last line.</p>
${filler('Older entry', 30)}`;

let v;
test.beforeEach(async () => { v = await vault({ [JOBS]: note('Lamp jobs', LIST, 'project') }); });
test.afterEach(async () => { await v?.close(); });

const row = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
const text = (page) => page.locator('.hoard-note-editor .cm-content').first();
const edit = (page) => page.locator('#notes-page').getByRole('button', { name: 'Edit', exact: true });
const done = (page) => page.locator('#notes-page').getByRole('button', { name: 'Done', exact: true });
const box = (page, name) => page.locator('.hoard-note-editor').getByRole('checkbox', { name, exact: true });
/** The file with these tasks' ticks turned over, and nothing else of it changed. */
const turned = (before, ...words) => before.split('\n').map((line) => (words.some((w) => line.includes(w))
  ? (line.includes(' checked>') ? line.replace(' checked>', '>') : line.replace('"checkbox">', '"checkbox" checked>')) : line)).join('\n');

async function opened({ device } = {}) {
  const phone = await v.phone({ device });
  const { page } = phone;
  await expect(row(page, 'projects')).toBeVisible();
  if (!await row(page, JOBS).isVisible()) await row(page, 'projects').tap();
  await row(page, JOBS).tap();
  await expect(text(page)).toContainText('Log of the lamps');
  // the jobs in the middle of the screen, part way down a long note
  await page.getByText('Then the bell.').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(box(page, 'Order whale oil')).toBeVisible();
  // as on a phone whose browser does not keep the reader's place by itself
  await page.addStyleTag({ content: '* { overflow-anchor: none !important; }' });
  return phone;
}

/** Read, with nothing to type in or with, and the text where it was. */
async function stillRead(page, top, what) {
  await expect(text(page), what).toHaveAttribute('contenteditable', 'false');
  await expect(edit(page), what).toBeVisible();
  await expect(done(page), what).toHaveCount(0);
  await expect(page.locator('.hoard-note-editor .cm-cursor:visible'), what).toHaveCount(0);
  expect(await page.evaluate(() => !!document.activeElement?.closest('.cm-content')), what).toBe(false);
  expect(Math.abs(await where(page) - top), what).toBeLessThan(1);
}
/** The same with the keyboard on a box, which leaves the place of the text to the browser. */
async function stillReadByKey(page) {
  await expect(text(page)).toHaveAttribute('contenteditable', 'false');
  await expect(edit(page)).toBeVisible();
  await expect(page.locator('.hoard-note-editor .cm-cursor:visible')).toHaveCount(0);
}
/** How far down the screen a line of the note is. */
const where = (page) => page.getByText('Then the bell.').evaluate((el) => el.getBoundingClientRect().top);

test('a tap ticks and unticks a box of a note that is read, the file has it, and nothing else changes', async () => {
  const { page, errors } = await opened();
  const before = v.read(JOBS);
  const top = await where(page);
  await shot(page, 'tick-before');
  await box(page, 'Order whale oil').tap();
  await expect(box(page, 'Order whale oil')).toBeChecked();
  await expect.poll(() => v.read(JOBS)).toBe(turned(before, 'Order whale oil'));
  await stillRead(page, top, 'ticked and saved');
  await box(page, 'Trim the wicks').tap();
  await box(page, 'Sweep the stair').tap();
  await expect.poll(() => v.read(JOBS)).toBe(turned(before, 'Order whale oil', 'Trim the wicks', 'Sweep the stair'));
  await stillRead(page, top, 'three ticks');
  await expect(box(page, 'Sweep the stair')).not.toBeChecked();
  await shot(page, 'tick-after');
  await box(page, 'Order whale oil').tap();
  await expect.poll(() => v.read(JOBS)).toBe(turned(before, 'Trim the wicks', 'Sweep the stair'));
  await stillRead(page, top, 'unticked');
  expect(errors).toEqual([]);
});

// Rule: every tap counts once, however long the save of the one before it takes.
for (const slow of [50, 200, 1000]) {
  test(`taps while a save takes ${slow} ms are neither lost nor doubled`, async () => {
    const { page, errors } = await opened();
    const before = v.read(JOBS);
    const top = await where(page);
    let writes = 0;
    await page.route('**/v1/ops/pages.edit', async (r) => {
        writes++;
      await new Promise((resolve) => { setTimeout(resolve, slow); });
      return r.continue();
    });
    // two quick taps leave it as it was
    await box(page, 'Order whale oil').tap();
    await box(page, 'Order whale oil').tap();
    await box(page, 'Polish the lens').tap();
    await expect.poll(() => v.read(JOBS)).toBe(turned(before, 'Polish the lens'));
    // one tap, and two more of the same box and another while its save is out
    const out = writes;
    await box(page, 'Order whale oil').tap();
    await expect.poll(() => writes, { intervals: [10] }).toBeGreaterThan(out);
    await box(page, 'Order whale oil').tap();
    await box(page, 'Order whale oil').tap();
    await box(page, 'Trim the wicks').tap();
    await expect.poll(() => v.read(JOBS), { timeout: 20_000 }).toBe(turned(before, 'Polish the lens', 'Order whale oil', 'Trim the wicks'));
    await page.waitForTimeout(slow + 1200);
    expect(v.read(JOBS)).toBe(turned(before, 'Polish the lens', 'Order whale oil', 'Trim the wicks'));
    await expect(box(page, 'Order whale oil')).toBeChecked();
    await stillRead(page, top, 'after slow saves');
    expect(errors).toEqual([]);
  });
}

test('a tick just as Edit or Done is pressed is kept once, and what is typed with it', async () => {
  const { page, errors } = await opened();
  const before = v.read(JOBS);
  await box(page, 'Order whale oil').tap();
  await edit(page).tap();
  await expect(text(page)).toHaveAttribute('contenteditable', 'true');
  await box(page, 'Polish the lens').tap();
  await done(page).tap();
  await expect(text(page)).toHaveAttribute('contenteditable', 'false');
  await box(page, 'Sweep the stair').tap();
  await expect.poll(() => v.read(JOBS)).toBe(turned(before, 'Order whale oil', 'Polish the lens', 'Sweep the stair'));
  await page.waitForTimeout(1500);
  expect(v.read(JOBS)).toBe(turned(before, 'Order whale oil', 'Polish the lens', 'Sweep the stair'));
  expect(errors).toEqual([]);
});

test('a tick made as the file is changed elsewhere is kept with that change, and the note stays read and where it was', async () => {
  const { page, errors } = await opened();
  const before = v.read(JOBS);
  const top = await where(page);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let isOut = false;
  await page.route('**/v1/ops/pages.edit', async (r) => {
    isOut = true;
    await held;
    return r.continue();
  });
  await box(page, 'Order whale oil').tap();
  await expect.poll(() => isOut).toBe(true);
  v.write(JOBS, before.replace('Older entry 7.', 'Older entry 7, from the desk.'));
  release();
  const both = turned(before, 'Order whale oil').replace('Older entry 7.', 'Older entry 7, from the desk.');
  await expect.poll(() => v.read(JOBS), { timeout: 20_000 }).toBe(both);
  await expect(text(page)).toContainText('from the desk.');
  await expect(box(page, 'Order whale oil')).toBeChecked();
  await stillRead(page, top, 'merged');
  expect(errors).toEqual([]);
});

test('a tick of a task taken out elsewhere writes over nothing, asks which to keep, and moves nothing', async () => {
  const { page } = await opened();
  const before = v.read(JOBS);
  const top = await where(page);
  const theirs = before.split('\n').filter((line) => !line.includes('Order whale oil')).join('\n');
  await page.route('**/v1/ops/pages.edit', async (r) => {
    v.write(JOBS, theirs);
    return r.continue();
  }, { times: 1 });
  await box(page, 'Order whale oil').tap();
  await expect(page.locator('#notes-page').getByRole('button', { name: 'Keep what I typed' })).toBeAttached();
  await page.waitForTimeout(700);
  expect(v.read(JOBS)).toBe(theirs);
  await stillRead(page, top, 'asked to choose');
  await expect(box(page, 'Order whale oil')).toBeChecked();
  await shot(page, 'tick-choose');
  // the card is there to be answered where the reader is, and the answer moves nothing either
  const keep = page.locator('#notes-page').getByRole('button', { name: 'Keep what I typed' });
  await expect(keep).toBeInViewport();
  await page.waitForTimeout(700);
  await keep.tap();
  await expect.poll(() => v.read(JOBS)).toBe(turned(before, 'Order whale oil'));
  await expect(page.locator('#notes-page .hoard-note-card')).toBeHidden();
});

test('a tick with no connection is kept, and saved once the phone is back, as typed words are', async () => {
  const { context, page, errors } = await opened();
  const before = v.read(JOBS);
  const online = await where(page);
  await context.setOffline(true);
  // the phone says it is offline in a line over the page, tick or no tick
  await expect(page.locator('#web-net')).toBeVisible();
  const top = await where(page);
  await box(page, 'Order whale oil').tap();
  await expect(page.locator('#notes-page .hoard-note-save')).toHaveText('Offline');
  await stillRead(page, top, 'offline');
  expect(v.read(JOBS)).toBe(before);
  await context.setOffline(false);
  await expect.poll(() => v.read(JOBS), { timeout: 20_000 }).toBe(turned(before, 'Order whale oil'));
  await expect(page.locator('#notes-page .hoard-note-save')).toHaveText(/^Saved/);
  await stillRead(page, online, 'back online');
  expect(errors).toEqual([]);
});

// Rule: a finger has 44 pixels to each box where no other task is that near, and on its own line it
// ticks its own task; the words stand where they stood without that room.
test('a box takes a finger\'s tap in 44 pixels, its neighbour\'s line stays its neighbour\'s, and no word moves', async () => {
  const { page } = await opened();
  /** The names of the boxes that a press at these places from a box's middle would hit. */
  const hits = (name, offsets) => box(page, name).evaluate((el, at) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return at.map(([x, y]) => document.elementFromPoint((left + right) / 2 + x, (top + bottom) / 2 + y)?.getAttribute('aria-label') ?? null);
  }, offsets);
  // the area ends where the words begin, so it lies to their side of the box
  const reach = await box(page, 'Polish the lens').evaluate((el) => {
    const own = el.getBoundingClientRect();
    const middle = (own.top + own.bottom) / 2;
    const hit = (x, y) => document.elementFromPoint(x, y) === el;
    const along = [...Array(161).keys()].map((i) => own.left - 80 + i);
    const down = [...Array(161).keys()].map((i) => middle - 80 + i);
    // where the first of the task's words begins
    const words = document.createTreeWalker(el.closest('.cm-line'), NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? 1 : 3) }).nextNode();
    const range = document.createRange();
    range.setStart(words, words.textContent.length - words.textContent.trimStart().length);
    range.setEnd(words, words.textContent.length);
    return { wide: along.filter((x) => hit(x, middle)).length, tall: down.filter((y) => hit(own.left, y)).length, overWords: along.filter((x) => x > range.getBoundingClientRect().left + 1 && hit(x, middle)).length };
  });
  expect(reach.wide).toBeGreaterThanOrEqual(44);
  expect(reach.tall).toBeGreaterThanOrEqual(44);
  expect(reach.overWords).toBe(0);
  // a line is under 25 pixels, and its box has all of it
  expect(await hits('Sweep the stair', [[0, -11], [0, 0], [0, 11]])).toEqual(['Sweep the stair', 'Sweep the stair', 'Sweep the stair']);
  expect(await hits('Trim the wicks', [[0, 11]])).toEqual(['Trim the wicks']);
  expect(await hits('Order whale oil', [[0, -11]])).toEqual(['Order whale oil']);
  const places = () => page.locator('.hoard-note-editor .cm-line').evaluateAll((lines) => lines.map((l) => {
    const range = document.createRange();
    range.selectNodeContents(l);
    const { left, top, width, height } = range.getBoundingClientRect();
    return [left, top, width, height].map(Math.round);
  }));
  const withRoom = await places();
  await page.addStyleTag({ content: '.hne-task::before, .hne-task::after { content: none !important; }' });
  expect(await places()).toEqual(withRoom);
});

test('by keyboard Space ticks the box it is on and stays on it, and the note stays read', async () => {
  const { page, errors } = await opened();
  const before = v.read(JOBS);
  await box(page, 'Trim the wicks').focus();
  await page.keyboard.press('Space');
  await expect(box(page, 'Trim the wicks')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(box(page, 'Sweep the stair')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(box(page, 'Sweep the stair')).toBeFocused();
  await expect.poll(() => v.read(JOBS)).toBe(turned(before, 'Trim the wicks', 'Sweep the stair'));
  await stillReadByKey(page);
  expect(errors).toEqual([]);
});

// No part of the app locks a note yet, so the editor is put on the phone's page by itself.
test('a box of a note that may not change stays as it is under a finger, and says it is off', async () => {
  const built = await esbuild.build({ entryPoints: [path.resolve(import.meta.dirname, '../../src/note-editor/index.ts')], bundle: true, write: false, format: 'iife', globalName: 'NoteEditor', logLevel: 'silent' });
  const { context } = await v.phone();
  // a page of its own: the app's takes no script but its own
  const page = await context.newPage();
  await page.setContent('<!DOCTYPE html><meta name="viewport" content="width=device-width"><body><div id="alone"></div>');
  await page.addScriptTag({ content: built.outputFiles[0].text });
  await page.evaluate(() => {
    const at = document.getElementById('alone');
    const host = { resourceUrl: () => null, linkExists: () => true, openLink() {}, noteNamed: () => null, noteAt: () => null, openName() {}, suggestNotes: () => [] };
    window.alone = window.NoteEditor.createHtmlEditor(at, { host, readOnly: true, reading: true, doc: '<ul>\n<li><input type="checkbox"> Locked lamp</li>\n</ul>' });
  });
  const locked = page.locator('#alone').getByRole('checkbox', { name: 'Locked lamp' });
  await expect(locked).toBeDisabled();
  await locked.tap({ force: true });
  await expect(locked).not.toBeChecked();
  expect(await page.evaluate(() => window.alone.getDoc())).not.toContain('checked');
});

// Rule: a tap whose point lies on words or a link never ticks the box of another line, nor a box that
// words stand before, and a tap on a link opens it; whatever the browser moved the tap to.
const NEST = `${filler('Log of the lamps, day', 12)}
<p><a href="Other.html">Kelp</a> stands right above the list.</p>
<ul>
<li><a href="Other.html">Linked</a> plain bullet
<ul>
<li><input type="checkbox"> Child B</li>
</ul></li>
<li><input type="checkbox"> <a href="Other.html">Other</a> <code>v5k7q</code>
<ul>
<li><input type="checkbox"> Child</li>
</ul></li>
<li><a href="Other.html">After</a> plain bullet after nested</li>
<li>Strategy
<ul>
<li><input type="checkbox"> Third</li>
</ul></li>
</ul>
<p>Inline yes <input type="checkbox"> here.</p>
${filler('Older entry', 20)}`;
const LINKS = ['Kelp', 'Linked', 'Other', 'After'];

/** Where the letters of some words of the note are on the screen. */
const letters = (page, words) => page.locator('.hoard-note-editor .cm-content').first().evaluate((content, wanted) => {
  const walk = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  let node = walk.nextNode();
  while (!node.textContent.includes(wanted)) node = walk.nextNode();
  const range = document.createRange();
  range.setStart(node, node.textContent.indexOf(wanted));
  range.setEnd(node, node.textContent.indexOf(wanted) + wanted.length);
  const { left, top, width, height } = range.getBoundingClientRect();
  return { left, top, width, height };
}, words);
const ticked = () => v.read(JOBS).split('\n').filter((line) => line.includes('checkbox')).map((line) => (line.includes(' checked') ? 'x' : '-')).join('');

for (const view of ['reading', 'editing']) {
  test(`in ${view} view a finger on a link or on words of a nested list ticks no other box`, async () => {
    test.setTimeout(120000);
    v.write(JOBS, note('Lamp jobs', NEST, 'project'));
    v.write('projects/Other.html', note('Other', '<p>Other here.</p>', 'project'));
    const { page, errors } = await v.phone();
    await expect(row(page, 'projects')).toBeVisible();
    if (!await row(page, JOBS).isVisible()) await row(page, 'projects').tap();
    await row(page, JOBS).tap();
    await expect(text(page)).toContainText('Log of the lamps');
    if (view === 'editing') await edit(page).tap();
    await page.getByText('plain bullet after nested').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    // the link is noted and not followed, so that every tap is on the same page
    await page.locator('.hoard-note-editor .cm-content').first().evaluate((content) => {
      window.followed = [];
      content.addEventListener('click', (e) => {
        const link = e.target.closest?.('[data-href], [data-name]');
        if (!link) return;
        window.followed.push(link.textContent);
        e.preventDefault();
        e.stopPropagation();
      }, true);
    });
    const tap = async (x, y) => {
      await page.evaluate(() => { window.followed = []; });
      await page.touchscreen.tap(x, y);
      await page.waitForTimeout(80);
      return page.evaluate(() => window.followed);
    };
    const wrong = [];
    for (const name of [...LINKS, 'plain bullet after', 'Strategy', 'Inline yes']) {
      for (const along of [0.15, 0.5]) {
        for (const down of [0.15, 0.5, 0.85]) {
          const at = await letters(page, name);
          const followed = await tap(at.left + at.width * along, at.top + at.height * down);
          if (LINKS.includes(name) && followed.join() !== name) wrong.push(`${name} ${along},${down}: followed [${followed}]`);
        }
      }
    }
    expect(wrong).toEqual([]);
    // long enough for a tick to have been saved
    await page.waitForTimeout(1500);
    expect(ticked()).toBe('-----');
    // each box still answers a finger on it, and in the empty room before it
    const boxes = page.locator('.hoard-note-editor input.hne-task');
    const middle = (n) => boxes.nth(n).evaluate((el) => { const { left, top, width, height } = el.getBoundingClientRect(); return [left + width / 2, top + height / 2]; });
    await page.touchscreen.tap(...await middle(0));
    await expect.poll(ticked).toBe('x----');
    const [x, y] = await middle(2);
    await page.touchscreen.tap(x - 14, y);
    await expect.poll(ticked).toBe('x-x--');
    await page.touchscreen.tap(...await middle(4));
    await expect.poll(ticked).toBe('x-x-x');
    // a key's tick is for the box it is on, wherever a finger last came down on it. Where the note is typed in,
    // the keyboard can go back to the text at a save, and a space would be typed there
    if (view === 'reading') {
      const word = await letters(page, 'Strategy');
      await boxes.nth(3).dispatchEvent('pointerdown', { clientX: word.left + 5, clientY: word.top + word.height / 2 });
      await boxes.nth(3).focus();
      await page.keyboard.press('Space');
      await expect.poll(ticked).toBe('x-xxx');
    }
    expect(errors).toEqual([]);
  });
}

test('a finger on a link that the browser hands to a box opens the link', async () => {
  v.write(JOBS, note('Lamp jobs', NEST, 'project'));
  v.write('projects/Other.html', note('Other', '<p>Other here.</p>', 'project'));
  const { page, errors } = await v.phone();
  await expect(row(page, 'projects')).toBeVisible();
  if (!await row(page, JOBS).isVisible()) await row(page, 'projects').tap();
  await row(page, JOBS).tap();
  await expect(text(page)).toContainText('Log of the lamps');
  await page.getByText('plain bullet after nested').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.evaluate(() => { window.hitBox = false; window.addEventListener('click', (e) => { if (e.isTrusted && e.target.matches('input.hne-task')) window.hitBox = true; }, true); });
  const at = await letters(page, 'Linked');
  // low on the link, just above the box of the line below
  await page.touchscreen.tap(at.left + 12, at.top + at.height - 1);
  await expect(text(page)).toContainText('Other here.');
  expect(await page.evaluate(() => window.hitBox)).toBe(true);
  expect(ticked()).toBe('-----');
  expect(errors).toEqual([]);
});

// Rule: a change from elsewhere that a save merges in, above the line last tapped, leaves that line where
// it is, so the next tap of a run lands on the task it was aimed at.
const CHANGES = {
  'far above, out of sight': (html) => html.replace('<p>Log of the lamps, day 2.</p>\n<p>Log of the lamps, day 3.</p>\n<p>Log of the lamps, day 4.</p>\n', ''),
  'in sight, above the tasks': (html) => html.replace('<p>Done before the ferry.</p>', '<p>Done before the ferry.</p>\n<p>Check the weather.</p>\n<p>Wind the clock.</p>'),
};
for (const [where_, change] of Object.entries(CHANGES)) {
  test(`a change merged in ${where_} moves no task under the finger`, async () => {
    const { page, errors } = await opened();
    const at = (name) => box(page, name).evaluate((el) => { const { left, top, width, height } = el.getBoundingClientRect(); return [left + width / 2, top + height / 2]; });
    const [sweep, order] = [await at('Sweep the stair'), await at('Order whale oil')];
    const elsewhere = change(v.read(JOBS));
    expect(elsewhere).not.toBe(v.read(JOBS));
    v.write(JOBS, elsewhere);
    await page.touchscreen.tap(...sweep);
    await expect.poll(() => v.read(JOBS)).toBe(turned(elsewhere, 'Sweep the stair'));
    // the merged text is in the note
    const merged = where_.startsWith('far') ? text(page).getByText('Log of the lamps, day 3.', { exact: true }) : text(page).getByText('Wind the clock.');
    await expect(merged).toHaveCount(where_.startsWith('far') ? 0 : 1);
    await expect.poll(async () => Math.abs((await at('Order whale oil'))[1] - order[1])).toBeLessThan(1);
    await page.touchscreen.tap(...order);
    await expect.poll(() => v.read(JOBS)).toBe(turned(elsewhere, 'Sweep the stair', 'Order whale oil'));
    expect(errors).toEqual([]);
  });
}

test('a change merged in at the top of a short note moves no task under the finger', async () => {
  const short = '<p>Jobs today.</p>\n<ul>\n<li><input type="checkbox"> Sweep the stair</li>\n<li><input type="checkbox"> Order whale oil</li>\n</ul>';
  v.write(JOBS, note('Lamp jobs', short, 'project'));
  const { page, errors } = await v.phone();
  await expect(row(page, 'projects')).toBeVisible();
  if (!await row(page, JOBS).isVisible()) await row(page, 'projects').tap();
  await row(page, JOBS).tap();
  const at = (name) => box(page, name).evaluate((el) => { const { left, top, width, height } = el.getBoundingClientRect(); return [left + width / 2, top + height / 2]; });
  const [sweep, order] = [await at('Sweep the stair'), await at('Order whale oil')];
  const elsewhere = v.read(JOBS).replace('<p>Jobs today.</p>', '<p>Jobs today.</p>\n<p>Wind the clock.</p>\n<p>Check the weather.</p>');
  v.write(JOBS, elsewhere);
  await page.touchscreen.tap(...sweep);
  await expect(text(page).getByText('Wind the clock.')).toHaveCount(1);
  await expect.poll(async () => Math.abs((await at('Order whale oil'))[1] - order[1])).toBeLessThan(1);
  await page.touchscreen.tap(...order);
  await expect.poll(() => v.read(JOBS)).toBe(turned(elsewhere, 'Sweep the stair', 'Order whale oil'));
  expect(errors).toEqual([]);
});

test('a change merged into a note read part way down, with nothing pressed, moves no line in sight', async () => {
  const { page, errors } = await opened();
  const top = await where(page);
  const elsewhere = v.read(JOBS).replace('<p>Log of the lamps, day 2.</p>\n<p>Log of the lamps, day 3.</p>\n', '');
  v.write(JOBS, elsewhere);
  await box(page, 'Order whale oil').focus();
  await page.keyboard.press('Space');
  await expect(text(page).getByText('Log of the lamps, day 3.', { exact: true })).toHaveCount(0);
  await expect.poll(async () => Math.abs(await where(page) - top)).toBeLessThan(1);
  expect(errors).toEqual([]);
});

test('the room round a box lies over no words of a nested list', async () => {
  v.write(JOBS, note('Lamp jobs', NEST, 'project'));
  const { page } = await v.phone();
  await expect(row(page, 'projects')).toBeVisible();
  if (!await row(page, JOBS).isVisible()) await row(page, 'projects').tap();
  await row(page, JOBS).tap();
  await expect(text(page)).toContainText('Log of the lamps');
  await page.getByText('plain bullet after nested').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const covered = await page.locator('.hoard-note-editor .cm-content').first().evaluate((content) => {
    const walk = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    const over = new Set();
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const range = document.createRange();
      range.setStart(node, node.textContent.length - node.textContent.trimStart().length);
      range.setEnd(node, node.textContent.trimEnd().length);
      for (const { left, right, top, height } of range.getClientRects()) {
        for (let x = left + 1; x < right; x += 3) {
          for (const down of [0.1, 0.5, 0.9]) {
            const y = top + height * down;
            const hit = document.elementFromPoint(x, y);
            const own = hit?.matches('input.hne-task') && hit.getBoundingClientRect();
            if (own && !(x >= own.left - 1 && x <= own.right + 1 && y >= own.top - 1 && y <= own.bottom + 1)) over.add(node.textContent.trim());
          }
        }
      }
    }
    return [...over];
  });
  expect(covered).toEqual([]);
});

// Rule: where a note is typed in, the keyboard stays on the box it was taken to, through a save and a
// change merged in, so that Space ticks the box and types over no words that are selected.
test('the keyboard stays on a box of a note that is typed in, and Space types over nothing', async () => {
  const { page, errors } = await opened();
  await edit(page).tap();
  const words = page.getByText('Done before the ferry.');
  await words.evaluate((el) => {
    el.closest('.cm-content').focus();
    const range = document.createRange();
    range.setStart(el.firstChild, 0);
    range.setEnd(el.firstChild, 11);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  const own = box(page, 'Order whale oil');
  await own.focus();
  await expect(own).toBeFocused();
  const elsewhere = v.read(JOBS).replace('<p>Then the bell.</p>', '<p>Then the bell.</p>\n<p>Wind the clock.</p>');
  v.write(JOBS, elsewhere);
  await page.keyboard.press('Space');
  await expect.poll(() => v.read(JOBS)).toBe(turned(elsewhere, 'Order whale oil'));
  await expect(page.getByText('Wind the clock.')).toBeVisible();
  await expect(own).toBeFocused();
  await page.keyboard.press('Space');
  await expect.poll(() => v.read(JOBS)).toBe(elsewhere);
  await expect(own).toBeFocused();
  expect(errors).toEqual([]);
});

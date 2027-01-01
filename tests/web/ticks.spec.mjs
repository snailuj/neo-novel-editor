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
  expect(await hits('Sweep the stair', [[0, -12], [0, 0], [0, 12]])).toEqual(['Sweep the stair', 'Sweep the stair', 'Sweep the stair']);
  expect(await hits('Trim the wicks', [[0, 12]])).toEqual(['Trim the wicks']);
  expect(await hits('Order whale oil', [[0, -12]])).toEqual(['Order whale oil']);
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

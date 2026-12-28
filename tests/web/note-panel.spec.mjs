// The panel beside a note (src/hoard/wiki/note-panel.ts) on a phone. Rule: it is asked for, fills
// the screen, and is gone once something in it is picked; a heading picked in a note being read
// scrolls to it and does nothing else, so that no keyboard comes up over the words.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { note, vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `phone-${name}.png`) }); };

const lines = (about) => Array.from({ length: 20 }, (_, i) => `<p>${about}, line ${i + 1}. The keeper writes the hour in the book.</p>`).join('\n');
const HARBOUR = 'lore/Lamp Harbour.html';
const VAULT = {
  [HARBOUR]: note('Lamp Harbour', `${lines('Opening')}\n<h2>Lamps</h2>\n${lines('Lamps')}\n<h3>Their oil</h3>\n${lines('Oil')}\n<h2>The ferry</h2>\n${lines('Ferry')}`),
  'lore/Wren.html': note('Wren', '<p>Wren keeps the ferry book for the <a href="Lamp%20Harbour.html">harbour of lamps</a>.</p>'),
};
let v;
test.beforeEach(async () => { v = await vault(VAULT); });
test.afterEach(async () => { await v?.close(); });

const row = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
const panel = (page) => page.locator('.hoard-note-panel');
const title = (page) => page.locator('#notes-page .hoard-wiki-title');
const heading = (page, words) => panel(page).locator('.hoard-outline-row', { hasText: words });
async function open(page, id) {
  await expect(row(page, 'lore')).toBeVisible();
  if (!await row(page, id).isVisible()) await row(page, 'lore').tap();
  await row(page, id).tap();
  await expect(title(page)).toHaveText(path.basename(id, '.html'));
}
/** A finger's tap where a button of the stuck toolbar is: the driver's own scrolls to where the toolbar began. */
async function tapStuck(page, selector) {
  const { x, y, width, height } = await page.locator(selector).boundingBox();
  await page.touchscreen.tap(x + width / 2, y + height / 2);
}
const show = async (page) => {
  await tapStuck(page, '.hoard-panel-toggle');
  await expect(panel(page)).toBeVisible();
};
/** Whether the keyboard is, or was since this was first asked, in something it types in. */
const typing = (page) => page.evaluate(() => {
  if (!globalThis.__typed) {
    globalThis.__typed = [];
    document.addEventListener('focusin', (e) => { if (e.target.isContentEditable || e.target.matches('input, textarea')) globalThis.__typed.push(e.target.className); });
  }
  return [...globalThis.__typed, ...(document.activeElement?.isContentEditable ? ['now'] : [])];
});
const under = (page, words) => page.locator('.cm-line', { hasText: new RegExp(`^${words}$`) }).evaluate((line) => {
  const range = document.createRange();
  range.selectNodeContents(line);
  return Math.round(range.getBoundingClientRect().top - document.querySelector('#notes-page .hoard-col-bar').getBoundingClientRect().bottom);
});

test('the panel fills a phone, goes to a heading by scrolling alone, and opens a note', async () => {
  const { page, errors } = await v.phone();
  await open(page, HARBOUR);
  await expect(page.locator('.hoard-note-count')).toHaveText('1 backlink');
  await expect(panel(page), 'it never opens by itself').toBeHidden();
  expect(await typing(page)).toEqual([]);
  await shot(page, 'note');

  await show(page);
  const { width, height } = page.viewportSize();
  const box = await panel(page).boundingBox();
  expect([box.x, box.y, box.width, Math.round(box.y + box.height)]).toEqual([0, 0, width, height]);
  await shot(page, 'panel');
  for (const words of ['Their oil', 'Lamps', 'The ferry']) {
    if (!await panel(page).isVisible()) await show(page);
    await heading(page, words).tap();
    await expect(panel(page)).toBeHidden();
    await expect.poll(async () => { const at = await under(page, words); return at >= 0 && at <= 40 ? 'under the toolbar' : at; }).toBe('under the toolbar');
  }
  await shot(page, 'gone-to');
  await expect(page.locator('.hoard-note-editor .cm-content')).toHaveAttribute('contenteditable', 'false');

  // its own button leaves the page where it was
  const top = await page.locator('#notes-page .hoard-col-scroll').evaluate((el) => el.scrollTop);
  await show(page);
  await panel(page).getByRole('button', { name: 'Close outline and backlinks' }).tap();
  await expect(panel(page)).toBeHidden();
  expect(await page.locator('#notes-page .hoard-col-scroll').evaluate((el) => el.scrollTop)).toBe(top);

  await show(page);
  await panel(page).locator('.hoard-backlink', { hasText: 'Wren' }).tap();
  await expect(title(page)).toHaveText('Wren');
  await expect(panel(page)).toBeHidden();
  await show(page);
  await expect(panel(page)).toContainText('No headings yet.');
  await expect(panel(page), 'a phone has no such key').not.toContainText('Ctrl');
  await shot(page, 'empty');
  expect(await typing(page), 'nothing was given the keyboard').toEqual([]);
  expect(errors).toEqual([]);
});

test('a heading picked while a note is typed in on a phone brings no keyboard back up', async () => {
  const { page } = await v.phone();
  await open(page, HARBOUR);
  await tapStuck(page, '#notes-page .hoard-note-toggle');
  await expect(page.locator('.hoard-note-editor .cm-content')).toBeFocused();
  await show(page);
  await expect(page.locator('.hoard-note-editor .cm-content')).not.toBeFocused();
  expect(await typing(page)).toEqual([]);
  await heading(page, 'Their oil').tap();
  await expect.poll(async () => { const at = await under(page, 'Their oil'); return at >= 0 && at <= 40 ? 'under the toolbar' : at; }).toBe('under the toolbar');
  await expect(panel(page)).toBeHidden();
  expect(await typing(page), 'the page alone moved').toEqual([]);
  // a tap in the words is what brings it up
  await page.locator('.cm-line', { hasText: 'Oil, line 2.' }).tap();
  expect(await typing(page)).not.toEqual([]);
});

test('what is at the foot of a long panel is reached with its Close still in sight, and the list of notes leaves it closed', async () => {
  const { page } = await v.phone({ device: 'iPhone SE' });
  await open(page, HARBOUR);
  await page.locator('.hoard-note-count').tap();
  await expect(panel(page).getByRole('heading', { name: 'Backlinks 1' })).toBeFocused();
  await expect(panel(page).locator('.hoard-backlink', { hasText: 'Wren' })).toBeInViewport();
  const close = panel(page).getByRole('button', { name: 'Close outline and backlinks' });
  await expect(close).toBeInViewport();
  await close.tap();
  await page.getByRole('button', { name: 'All notes' }).tap();
  await row(page, HARBOUR).tap();
  await expect(title(page)).toBeVisible();
  await expect(panel(page)).toBeHidden();
});

// Rule: on every phone each control of the note's top line is a full 44px target that lies on the
// screen and under no other.
test('All notes and the buttons beside it share the narrowest screens without covering each other', async () => {
  const { page } = await v.phone({ device: 'iPhone SE' });
  await open(page, HARBOUR);
  for (const width of [320, 343, 344, 360, 390, 412]) {
    await page.setViewportSize({ width, height: 640 });
    const boxes = await page.evaluate(() => [...document.querySelectorAll('#notes-all, #notes-page .hoard-col-bar button:not(.hoard-crumb)')]
      .filter((el) => el.checkVisibility()).map((el) => el.getBoundingClientRect()).map(({ left, right, width, height }) => ({ left, right, width, height })));
    expect(boxes, `${width}px`).toHaveLength(6);
    expect(boxes.filter((b) => b.width < 44 || b.height < 44), `${width}px: too small`).toEqual([]);
    expect(boxes.filter((b, i) => b.right > (boxes[i + 1]?.left ?? width)), `${width}px: covered, or off the screen`).toEqual([]);
  }
});

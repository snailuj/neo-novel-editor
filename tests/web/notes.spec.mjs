// Rule: on a phone the vault's notes can be listed, read and written in, one side of the Notes
// screen at a time; what is typed reaches the file, and what cannot be sent is kept and said.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { note, vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `notes-${name}.png`) }); };

const HARBOUR = 'lore/Lamp Harbour.html';
const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`projects/Plan ${String(i).padStart(2, '0')}.html`, note(`Plan ${i}`, '<p>A plan.</p>', 'project')]));
let v;
test.beforeEach(async () => {
  v = await vault({
    [HARBOUR]: note('Lamp Harbour', '<p>A harbour of nine lamps, seen from <a href="Wren.html">the ferry</a>.</p>\n<p>The last line.</p>'),
    'lore/Wren.html': note('Wren', '<p>Wren keeps the ferry book.</p>'),
    'inbox/Buy string.html': note('Buy string', '<p>Blue.</p>', 'inbox'),
    ...many,
  });
});
test.afterEach(async () => { await v?.close(); });

const row = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
const list = (page) => page.locator('#notes-left');
const body = (page) => page.locator('#notes-page .hoard-col-inner');
const all = (page) => page.getByRole('button', { name: 'All notes' });

/** The note opened from the list, by its row. */
async function open(page, id) {
  const folder = id.split('/')[0];
  await expect(row(page, folder)).toBeVisible();
  if (!await row(page, id).isVisible()) await row(page, folder).tap();
  await row(page, id).tap();
  await expect(body(page)).toBeVisible();
}
async function typeIn(page, words) {
  await page.getByRole('button', { name: 'Edit this note' }).tap();
  await page.locator('.hoard-note-editor').getByText('The last line.').tap();
  await page.keyboard.press('End');
  await page.keyboard.type(words);
}

test('the list and the note take the screen in turn, and Back and All notes return to the row left', async () => {
  const { page, errors } = await v.phone();
  await expect(list(page)).toBeVisible();
  await expect(body(page)).toBeHidden();
  await shot(page, 'list');
  await open(page, HARBOUR);
  await expect(body(page)).toContainText('A harbour of nine lamps');
  await expect(list(page)).toBeHidden();
  await shot(page, 'note');
  // a link goes on to its note, and stays on that side
  await page.getByRole('button', { name: 'the ferry' }).tap();
  await expect(body(page)).toContainText('Wren keeps the ferry book.');
  await all(page).tap();
  await expect(list(page)).toBeVisible();
  await expect(body(page)).toBeHidden();
  await expect(row(page, 'lore/Wren.html')).toBeFocused();

  // a list scrolled down is found where it was left
  await open(page, 'projects/Plan 35.html');
  await page.goBack();
  await expect(row(page, 'projects/Plan 35.html')).toBeInViewport();
  await expect(body(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test('nothing reaches past the sides of a small screen, and every control is big enough to press', async () => {
  const { page } = await v.phone({ device: 'iPhone SE' });
  const wrong = () => page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('#notes-view :is(button, input, a, h1, h2, p)')) {
      const box = el.getBoundingClientRect();
      if (!box.width || !el.checkVisibility({ visibilityProperty: true })) continue;
      const name = `${el.className || el.id}: ${el.textContent.trim().slice(0, 30)}`;
      if (box.left < -0.5 || box.right > innerWidth + 0.5) out.push(`${name} is ${Math.round(box.left)} to ${Math.round(box.right)} of ${innerWidth}`);
      if (el.matches('input') && parseFloat(getComputedStyle(el).fontSize) < 16) out.push(`${name} makes Safari zoom in`);
    }
    return out;
  });
  await expect(row(page, 'lore')).toBeVisible();
  expect(await wrong()).toEqual([]);
  await open(page, HARBOUR);
  await expect(body(page)).toContainText('nine lamps');
  expect(await wrong()).toEqual([]);
  // the toolbar's buttons: 44px, and none over another
  const boxes = await page.evaluate(() => [...document.querySelectorAll('#notes-all, #notes-page .hoard-col-bar button')].filter((b) => b.checkVisibility()).map((b) => { const { left, right, height } = b.getBoundingClientRect(); return { name: b.getAttribute('aria-label') || b.textContent, left, right, height }; }).sort((a, b) => a.left - b.left));
  expect(boxes.length).toBeGreaterThan(3);
  for (const [i, box] of boxes.entries()) {
    expect(box.height, box.name).toBeGreaterThanOrEqual(44);
    if (i) expect(box.left, `${box.name} beside ${boxes[i - 1].name}`).toBeGreaterThanOrEqual(boxes[i - 1].right - 0.5);
  }
});

test('words typed in a note are in its file, as the writer\'s, and only those', async () => {
  const { page, errors } = await v.phone();
  const before = v.read(HARBOUR);
  await open(page, HARBOUR);
  await typeIn(page, ' And a tenth.');
  await shot(page, 'typing');
  await expect.poll(() => v.read(HARBOUR)).toBe(before.replace('The last line.', 'The last line. And a tenth.'));
  await page.goBack();
  await open(page, HARBOUR);
  await expect(body(page)).toContainText('The last line. And a tenth.');
  expect(errors).toEqual([]);
});

test('words typed with no connection are said to be unsaved, go when the connection returns, and outlast a reload', async () => {
  const { context, page } = await v.phone();
  await open(page, HARBOUR);
  await typeIn(page, ' Typed');
  await expect.poll(() => v.read(HARBOUR)).toContain('line. Typed');
  await context.setOffline(true);
  await page.keyboard.type(' in the tunnel.');
  await expect(body(page)).toContainText('Your change was not saved: the server does not answer.', { timeout: 15_000 });
  await shot(page, 'offline');
  expect(v.read(HARBOUR)).not.toContain('tunnel');
  // still in front of the writer when the connection returns: nothing more to do
  await context.setOffline(false);
  await expect.poll(() => v.read(HARBOUR), { timeout: 20_000 }).toContain('line. Typed in the tunnel.');
  await context.setOffline(true);
  await page.keyboard.type(' And out.');
  await expect(body(page)).toContainText('Your change was not saved', { timeout: 15_000 });
  await context.setOffline(false);
  await page.reload();
  await open(page, HARBOUR);
  await expect.poll(() => v.read(HARBOUR)).toContain('The last line. Typed in the tunnel. And out.');
});

test('a new note is made in the folder chosen and opens to be written in', async () => {
  const { page, errors } = await v.phone();
  await row(page, 'lore').tap();
  await page.getByRole('button', { name: 'New page' }).tap();
  await page.locator('.hoard-tree-input').fill('Tide Bell');
  await shot(page, 'new');
  await page.keyboard.press('Enter');
  await expect(body(page)).toContainText('Tide Bell');
  await expect(list(page)).toBeHidden();
  expect(v.git('status', '--porcelain') + v.git('log', '--name-only', '--format=')).toContain('Tide Bell');
  expect(errors).toEqual([]);
});

test('in a book, a page picked under Pages stands over the writing and Back closes it before the book', async () => {
  const { page, errors } = await v.phone();
  await page.locator('#places [data-place=books]').tap();
  await page.locator('#fr-name').fill('Wren Ashby');
  await page.locator('.fr-choice[data-style=pantser]').tap();
  await page.locator('#fr-done').tap();
  await page.locator('.new-book').first().tap();
  await expect(page.locator('#tp-title')).toBeFocused();
  await page.keyboard.type('Crossing');
  await page.keyboard.press('Enter');
  await page.locator('#pocket-chapters').tap();
  await page.getByRole('tab', { name: 'Pages' }).tap();
  const pane = page.locator('#nav-pane');
  await pane.locator('.hoard-tree-name[data-key=lore]').tap();
  await expect(pane).toHaveClass(/open/);
  await pane.locator(`.hoard-tree-name[data-key="${HARBOUR}"]`).tap();
  await expect(page.locator('#split-body')).toContainText('nine lamps');
  await expect(pane).not.toHaveClass(/open/);
  await page.goBack();
  await expect(page.locator('#split-body')).toBeHidden();
  await expect(page.locator('#editor-view')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#bookshelf-view')).toBeVisible();
  expect(errors).toEqual([]);
});

// Rule: on a phone a note's properties are one line until they are pressed, and are changed by a
// finger alone, without the note itself opening for typing.
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { small } from '../support/looks.mjs';
import { vault } from './support.mjs';

/** Set to a folder to keep a picture of each state. */
const SHOTS = process.env.PHONE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

const TIDES = 'lore/Tide tables.html';
const meta = (name, content) => `<meta name="${name}" content="${content}">`;
const HEAD = [meta('type', 'lore'), meta('setting', 'Salt road'), meta('project', 'Low Water'), meta('draft_status', 'updraft'), meta('tags', 'tide'), meta('tags', 'harbour'), '<link rel="topic" href="Harbour.html">', meta('topics', '[[Bell signals]]'), meta('modified', '2026-11-14')];
const noteWith = (title, head, body) => `<!doctype html>\n<title>${title}</title>\n${head.map((tag) => `${tag}\n`).join('')}<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;
const VAULT = {
  [TIDES]: noteWith('Tide tables', HEAD, `<p>The harbour floods twice a day.</p>\n${Array.from({ length: 30 }, (_, i) => `<p>Line ${i + 1} about the shingle.</p>`).join('\n')}`),
  'lore/Harbour.html': noteWith('Harbour', [meta('type', 'lore')], '<p>Two boats share one rope.</p>'),
  'projects/Low Water.html': noteWith('Low Water', [meta('type', 'project')], '<p>A book about the harbour.</p>'),
};
const now = new Date();
const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
const day = (html) => html.replace(meta('modified', '2026-11-14'), meta('modified', today));

let v;
test.beforeEach(async () => { v = await vault(VAULT); });
test.afterEach(async () => { await v?.close(); });

const block = (page) => page.getByRole('region', { name: 'Properties' });
const fold = (page) => block(page).getByRole('button', { name: /^Properties/ });
const field = (page, name) => block(page).getByRole('button', { name: new RegExp(`^Change ${name}, now `, 'i') });
const box = (page) => block(page).getByRole('combobox');
const text = (page) => page.locator('.hoard-note-editor .cm-content').first();
/** Shown whole on the screen, below the note's toolbar. */
const inSight = (at) => at.evaluate((el) => {
  const { top, bottom, left, right } = el.getBoundingClientRect();
  return top >= 52 && bottom <= innerHeight && left >= 0 && right <= innerWidth;
});

async function open(page) {
  const row = (key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
  await expect(row('lore')).toBeVisible();
  await row('lore').tap();
  await row(TIDES).tap();
  await expect(text(page)).toBeVisible();
  await expect(fold(page)).toBeVisible();
}

test('properties are one line that says what matters, and unfold and change by a finger while the note stays one to read', async () => {
  const { page, errors } = await v.phone();
  await open(page);
  await expect(fold(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(fold(page)).toContainText('lore, Low Water, updraft');
  await expect(field(page, 'type')).toHaveCount(0);
  await shot(page, 'properties-phone');
  await fold(page).tap();
  await shot(page, 'properties-phone-unfolded');
  expect(await small(page, '.hoard-props')).toEqual([]);

  // the list comes first, and the keys on the screen, which would cover it, at a press on the box
  await field(page, 'draft status').tap();
  await expect(box(page)).toHaveJSProperty('inputMode', 'none');
  await expect(block(page).getByRole('option')).toHaveCount(8);
  await shot(page, 'properties-phone-open');
  expect(await small(page, '.hoard-props')).toEqual([]);
  await block(page).getByRole('option', { name: 'revising' }).tap();
  await expect(field(page, 'draft status')).toHaveAttribute('aria-label', /now revising$/);
  await expect.poll(() => v.read(TIDES)).toBe(day(VAULT[TIDES]).replace('updraft', 'revising'));
  await expect(text(page)).toHaveAttribute('contenteditable', 'false');
  await expect(page.locator('#notes-page').getByRole('button', { name: 'Edit', exact: true })).toBeVisible();

  await field(page, 'draft status').tap();
  await box(page).tap();
  await expect(box(page)).toHaveJSProperty('inputMode', '');
  await expect(box(page)).toBeFocused();
  expect(errors).toEqual([]);
});

test('what is typed goes in as another field is pressed, in one press, and what was taken off comes back by one', async () => {
  const { page, errors } = await v.phone();
  await open(page);
  await fold(page).tap();
  await field(page, 'draft status').tap();
  await box(page).tap();
  await box(page).fill('third pass');
  // beside its links, a field keeps a place to press
  const topics = await field(page, 'topics').boundingBox();
  await page.touchscreen.tap(topics.x + topics.width - 20, topics.y + topics.height / 2);
  await expect(block(page).getByRole('combobox', { name: 'Topics' })).toBeFocused();
  const typed = day(VAULT[TIDES]).replace('updraft', 'third pass');
  await expect.poll(() => v.read(TIDES)).toBe(typed);

  await block(page).getByRole('button', { name: 'Take Bell signals off' }).tap();
  await expect.poll(() => v.read(TIDES)).toBe(typed.replace(`${meta('topics', '[[Bell signals]]')}\n`, ''));
  const undo = block(page).getByRole('button', { name: 'Undo' });
  expect(await inSight(undo)).toBe(true);
  await undo.tap();
  await expect.poll(() => v.read(TIDES)).toBe(typed);
  await expect(text(page)).toHaveAttribute('contenteditable', 'false');
  // a link in a field at rest is one to follow; folding the block closes the field
  await fold(page).tap();
  await fold(page).tap();
  await block(page).getByRole('link', { name: 'Harbour' }).tap();
  await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText('Harbour');
  expect(errors).toEqual([]);
});

for (const [what, swaps, tags] of [
  ['another property and the words changed', [['content="updraft"', 'content="revised"'], ['Line 2 about', 'Line 2, about']], 'tide, harbour'],
  ['the same property changed', [[meta('tags', 'harbour'), meta('tags', 'rope')]], 'rope'],
]) {
  test(`with ${what} elsewhere, the Undo of what was taken off is still there while the note is only read, and loses none of that`, async () => {
    const { page, errors } = await v.phone();
    await open(page);
    await fold(page).tap();
    await field(page, 'tags').tap();
    await block(page).getByRole('button', { name: 'Take tide off' }).tap();
    // before the save of it, whose answer brings this in
    const off = day(VAULT[TIDES]).replace(`${meta('tags', 'tide')}\n`, '');
    v.write(TIDES, swaps.reduce((out, [from, to]) => { expect(out).toContain(from); return out.replace(from, to); }, VAULT[TIDES]));
    const theirs = swaps.reduce((out, [from, to]) => out.replace(from, to), off);
    await expect.poll(() => v.read(TIDES)).toBe(theirs);
    await page.keyboard.press('Escape');
    await expect(field(page, 'tags')).toHaveAttribute('aria-label', new RegExp(`now ${tags.split(', ').at(-1)}$`));
    await block(page).getByRole('button', { name: 'Undo' }).tap();
    await expect(field(page, 'tags')).toHaveAttribute('aria-label', new RegExp(`now ${tags}$`));
    const kept = tags === 'rope';
    if (kept) await expect(page.locator('#notes-page')).toContainText('Tags was changed somewhere else since');
    await expect.poll(() => v.read(TIDES)).toBe(kept ? theirs : swaps.reduce((out, [from, to]) => out.replace(from, to), VAULT[TIDES]));
    await expect(text(page)).toHaveAttribute('contenteditable', 'false');
    expect(errors).toEqual([]);
  });
}

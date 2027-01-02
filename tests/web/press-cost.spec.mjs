// What a press costs. Rule: moving the focus restyles what the focus is shown on, never the whole page,
// whatever note is open. Chromium restyles all of it where any rule pairs :focus with a selection's
// colours, as CodeMirror's own do (src/note-editor/selection.ts); in a full vault that was 0.2 s a press.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import { note, vault } from './support.mjs';

const HARBOUR = 'lore/Lamp Harbour.html';
const WORDS = Array.from({ length: 150 }, (_, i) => `<p>Line ${i + 1}. The <a href="Wren.html">keeper</a> writes the <em>hour</em> in the <strong>book</strong>.</p>`).join('\n');
const TABLE = '<table>\n<thead><tr><th>Lamp</th><th>Keeper</th></tr></thead>\n<tbody><tr><td>Quay lamp</td><td>Wren</td></tr></tbody>\n</table>';
const VAULT = { [HARBOUR]: note('Lamp Harbour', `<p>First <em>words</em>.</p>\n${TABLE}\n${WORDS}`), 'lore/Wren.html': note('Wren', '<p>Keeps the book.</p>') };
for (let i = 0; i < 150; i++) VAULT[`lore/Islander ${i}.html`] = note(`Islander ${i}`, '<p>Of <a href="Lamp%20Harbour.html">the harbour</a>.</p>');

let v;
test.beforeEach(async () => { v = await vault(VAULT); });
test.afterEach(async () => { await v?.close(); });

async function opened() {
  const { page } = await v.phone({ device: 'Desktop Chrome' });
  await page.setViewportSize({ width: 1600, height: 950 });
  const row = (key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
  await row('lore').click();
  await row(HARBOUR).click();
  await expect(page.locator('.hoard-note-count')).toHaveText('150 backlinks');
  await expect(page.locator('.hoard-note-panel')).toBeVisible();
  await expect(page.locator('.hne-table')).toBeVisible();
  return page;
}
/** How many elements Chromium worked out the looks of while `act` ran. */
async function restyled(page, file, act) {
  const settled = () => page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50))); }));
  await settled();
  await v.browser.startTracing(page, { path: file, categories: ['devtools.timeline'] });
  await act();
  await settled();
  await v.browser.stopTracing();
  return JSON.parse(fs.readFileSync(file, 'utf8')).traceEvents.filter((e) => e.name === 'UpdateLayoutTree').reduce((sum, e) => sum + (e.args.elementCount ?? 0), 0);
}

// eslint-disable-next-line no-empty-pattern -- Playwright reads the pattern
test('a press on a button restyles the button, not the page', async ({}, info) => {
  const page = await opened();
  const all = await page.evaluate(() => document.querySelectorAll('*').length);
  expect(all, 'a page with something to restyle').toBeGreaterThan(1500);
  const file = info.outputPath('press.json');
  const toggle = page.locator('.hoard-panel-toggle');
  const aim = async () => {
    const { x, y, width, height } = await toggle.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
  };
  // (letting go hides the panel or shows it, and a few passes over the page are its own)
  // from the title, and from the text, whose own looks change as the keyboard leaves it
  for (const [from, most] of [['.hoard-wiki-title', all / 10], ['.cm-content', all]]) {
    await page.locator(from).first().focus();
    await aim();
    expect(await restyled(page, file, () => page.mouse.down()), `pressed, from ${from}`).toBeLessThan(most);
    await expect(toggle).toBeFocused();
    expect(await restyled(page, file, () => page.mouse.up()), `let go, from ${from}`).toBeLessThan(4 * all);
    await expect(toggle).not.toBeFocused();
  }
  await expect(page.locator('.hoard-note-panel'), 'hidden, then shown').toBeVisible();
  // the count does see a page that is restyled whole
  expect(await restyled(page, file, () => page.evaluate(() => { document.body.style.letterSpacing = '1px'; })), 'the whole page').toBeGreaterThan(all / 2);
});

/** Whether a rule hides the browser's own marking of chosen words: with none, its colour reads the same as with a clear one. */
const hides = (page, selector) => page.evaluate((s) => {
  const at = document.querySelector(s);
  return [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).some((rule) => rule.style?.backgroundColor === 'transparent' && rule.selectorText
    .split(', ').some((one) => one.endsWith('::selection') && at.matches(one.slice(0, -'::selection'.length).replace(/\s$/, ' *'))));
}, selector);

test('chosen words are marked once: by the editor in its text and cells, by the browser in a field and outside', async () => {
  const page = await opened();
  await page.locator('.cm-line', { hasText: 'First words' }).click();
  expect(await hides(page, '.cm-line'), 'a line').toBe(true);
  expect(await hides(page, '.cm-line .hne-link'), 'words within it').toBe(true);
  expect(await hides(page, '.hoard-wiki-title'), 'outside the editor').toBe(false);
  await page.locator('.hne-table td', { hasText: 'Quay lamp' }).click();
  await expect(page.locator('.hne-cell .cm-content')).toBeFocused();
  expect(await hides(page, '.hne-cell .cm-content .cm-line'), 'a cell being typed in').toBe(true);
  // the editor takes a stranger out of its text again, so it is asked at once
  const field = await page.evaluate(() => {
    const input = document.createElement('input');
    document.querySelector('.hne-table td').append(input);
    return getComputedStyle(input, '::selection').backgroundColor;
  });
  expect(field, 'a field in the note has a colour of its own').not.toBe('rgba(0, 0, 0, 0)');
});

test('on an iPhone the browser marks chosen words, as the editor leaves them to it', async () => {
  const { page } = await v.phone({ device: 'iPhone 15' });
  // CodeMirror goes by this as well as by the name the browser gives itself
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'vendor', { get: () => 'Apple Computer, Inc.' }); });
  await page.reload();
  for (const key of ['lore', HARBOUR]) await page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`).tap();
  await expect(page.locator('.hne-table')).toBeVisible();
  expect(await hides(page, '.cm-line')).toBe(false);
  await page.locator('.hoard-note-toggle').tap();
  await page.locator('.hne-table td', { hasText: 'Quay lamp' }).tap();
  await expect(page.locator('.hne-cell .cm-content')).toBeVisible();
  expect(await hides(page, '.hne-cell .cm-content .cm-line'), 'a cell').toBe(false);
});

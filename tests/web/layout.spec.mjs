// How the Notes screen is laid out, in a desktop's browser and on a phone. Rules, each for
// whatever is on the screen: space comes from one short set of sizes, text from one set of line
// heights, a row is as tall as what presses it needs, and what reads as a line or an edge is one.
import { expect, test } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { endFaults, everyEnd, ringFaults, searchFor } from '../support/panel-ends.mjs';
import { note, vault } from './support.mjs';

/** A press held for longer than anything that waits for it to end. */
const HELD = 1_000;
const SPACES = [4, 8, 12, 16, 24, 32];
const para = (n) => `<p>The keeper of the lamps writes the hour in the book, and the ferry waits for the bell. Nobody on the quay will say which of the two came first, so entry ${n} gives both of them in the same hand.</p>`;
const meta = (html, all) => html.replace('</head>', `${all.map(([n, c]) => `<meta name="${n}" content="${c}">`).join('\n')}\n</head>`);
const HARBOUR = 'lore/Lamp Harbour.html';
const VAULT = {
  // no shelf yet, and its first questions answered, so that nothing lies over the switch
  'library.json': JSON.stringify({ firstRunDone: true, authorName: 'Wren Ashby', penNames: [], pageTheme: 'night', hintShown: true, shelves: [] }),
  [HARBOUR]: meta(note('Lamp Harbour', `${para(1)}
<h2>Lamps</h2>
<ol>
<li>Trim the wick</li>
<li>Fill the well</li>
</ol>
<blockquote><p>A lamp is a promise made to somebody you cannot see.</p></blockquote>
<h2>Duty</h2>
<table>
<thead><tr><th>Lamp</th><th>Keeper</th></tr></thead>
<tbody>
<tr><td>Quay</td><td>Wren</td></tr>
<tr><td>Breakwater</td><td>Nobody</td></tr>
</tbody>
</table>
<p>Under the table stands one more line.</p>
<ul>
<li><input type="checkbox"> Order more oil</li>
<li><input type="checkbox" checked> Mend the ninth lamp</li>
</ul>
<table>
<tr><td>Ferry</td><td>Dawn</td></tr>
</table>
${[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(para).join('\n')}`), [['setting', 'harbour'], ['tags', 'lamps'], ['tags', 'night-watch'], ['aliases', 'The Harbour'], ['draft_status', 'revising']]),
};
for (let i = 1; i <= 30; i++) VAULT[`lore/Islander ${String(i).padStart(2, '0')}.html`] = meta(note(`Islander ${i}`, `<p>Lights a lamp at <a href="Lamp%20Harbour.html">Lamp Harbour</a>.</p>`), [['tags', 'islanders']]);

// with a change typed in each, for Ripple's list of them
for (const name of ['Ferry', 'Gale', 'Tern']) VAULT[`projects/${name}.html`] = note(name, `<p>The ${name.toLowerCase()} is {author="Crispus" date="2026-12-01"++very ++}slow.</p>`);

let v;
// with the scrollbars that a headless browser hides unless it is told not to: they take room
test.beforeAll(async () => { v = await vault(VAULT, undefined, { launch: { ignoreDefaultArgs: ['--hide-scrollbars'] } }); });
test.afterAll(async () => { await v?.close(); });

const row = (page, key) => page.locator(`#notes-list .hoard-tree-name[data-key="${key}"]`);
const scroller = (page) => page.locator('#notes-page .hoard-col-scroll');
const words = (page, text) => page.locator('.hoard-note-editor .cm-line', { hasText: text });
/** Opens the note, folders and properties showing, on a desktop (a mouse) or a phone (a finger). */
async function open(device, options) {
  const phone = device !== 'Desktop Chrome';
  const { page, context } = await v.phone({ device, ...options });
  const press = (at) => (phone ? at.tap() : at.click());
  await expect(row(page, 'lore')).toBeVisible();
  await press(row(page, 'lore'));
  await press(row(page, HARBOUR));
  await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText('Lamp Harbour');
  await expect(words(page, 'Order more oil')).toHaveCount(1);
  const fold = page.locator('.hoard-props-fold');
  if (await fold.getAttribute('aria-expanded') === 'false') await press(fold);
  await expect(page.locator('.hoard-prop-tag')).toHaveCount(2);
  return { page, press, close: () => context.close() };
}
const search = (page, part) => page.locator(`#notes-section .hoard-search-${part}`);
/** From the note to what the bar at the foot puts over the list, past the button to the list where the note hides it. */
async function toSection(page, press, name) {
  const all = page.locator('#notes-all');
  if (await all.isVisible()) await press(all);
  await press(page.locator(`#notes-tabs [data-section="${name}"]`));
}
/** The first letters of a property's name, which Search offers to finish. */
async function beginName(page) {
  await search(page, 'field').fill('sett');
  await expect(search(page, 'hint')).toHaveText('setting:');
}
/** How many elements each screen has to look at at the least, so that no check passes on an empty one. A phone shows a section alone, and Search with nothing asked has 20 there. */
const LEAST = { note: 25, tags: 25, search: 15, 'search, names offered': 50, 'search, a name begun': 20, 'search, results': 200 };
/** The note, then what the left panel can show in the list's place, each told once it is there. */
async function* screens(page, press) {
  yield 'note';
  await toSection(page, press, 'tags');
  await expect(page.locator('.hoard-tags-row').first()).toBeVisible();
  yield 'tags';
  await toSection(page, press, 'search');
  await expect(search(page, 'field')).toBeVisible();
  yield 'search';
  await press(search(page, 'property'));
  await expect(search(page, 'offer').first()).toBeVisible();
  yield 'search, names offered';
  await page.keyboard.press('Escape');
  await beginName(page);
  yield 'search, a name begun';
  await searchFor(page, 'lamp');
  yield 'search, results';
}
/** Where the words in an element stand. */
const inked = (at) => at.evaluate((el) => {
  // the words themselves: a range round an element inside gives that element's box
  const range = document.createRange();
  range.selectNodeContents(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode());
  const { left, right, top, bottom } = range.getClientRects()[0];
  return { left, right, top, bottom, middle: (top + bottom) / 2 };
});

/** Every space the styles ask for on the screen that is not one of `allowed`, a hair's (2px and under) aside. */
const oddSpaces = (page, allowed) => page.evaluate((sizes) => {
  // the widths worked out from a scroll bar's 11px, the text's own indents, which go by its letters, and NEO's switch and name
  const WORKED_OUT = '#places, #places *, #notes-edge, #notes-edge *, #notes-tabs, #notes-tabs *, .cm-content, .cm-content *, svg, svg *';
  const ends = { '.hoard-col-scroll': ['paddingRight'], '.hoard-tree-name, .hoard-tree-unwritten, .hoard-tree-status': ['paddingRight', 'paddingLeft'], '.plugin-side': ['paddingRight'], '.hoard-outline-row': ['paddingLeft'], '.hoard-prop-value': ['paddingRight'],
      // room for a button that lies over it
      '.hoard-col-bar': ['paddingLeft'], '.hoard-panel-name, .hoard-prop': ['paddingRight'],
      // a finger's room round a tag, which takes none in its line
      '.hoard-prop-tag': ['marginTop', 'marginBottom'] };
  const all = [...document.querySelectorAll('#notes-view *')].filter((el) => el.checkVisibility() && el.getBoundingClientRect().width > 1 && !el.matches(WORKED_OUT));
  const odd = new Set();
  for (const el of all) {
    const style = getComputedStyle(el);
    for (const key of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginBottom', 'rowGap', 'columnGap']) {
      const px = Math.abs(parseFloat(style[key]));
      if (!px || px <= 2 || sizes.includes(px) || Object.entries(ends).some(([at, keys]) => el.matches(at) && keys.includes(key))) continue;
      odd.add(`${el.id || el.className || el.tagName} ${key} ${px}`);
    }
  }
  return { odd: [...odd], looked: all.length };
}, allowed);

for (const device of ['Desktop Chrome', 'Pixel 7']) {
  test(`${device}: space on the screen comes from the set, and text from its line heights`, async () => {
    const { page, press, close } = await open(device);
    for await (const screen of screens(page, press)) {
      const { odd, looked } = await oddSpaces(page, SPACES);
      expect(looked, screen).toBeGreaterThan(LEAST[screen]);
      expect.soft(odd, screen).toEqual([]);
    }
    const heights = await page.evaluate(() => ['.hoard-note-editor .cm-line.hne-p', '.hoard-note-editor .hne-h2', '.hoard-outline-row', '.hoard-backlink', '.hoard-search-label', '.hoard-search-hit', '.hoard-search .hoard-status'].map((at) => {
      const el = document.querySelector(at);
      if (!el) return [at, null];
      const { lineHeight, fontSize } = getComputedStyle(el);
      return [at, Math.round(parseFloat(lineHeight) / parseFloat(fontSize) * 100) / 100];
    }));
    const wanted = { '.hoard-note-editor .cm-line.hne-p': 1.45, '.hoard-note-editor .hne-h2': 1.3, '.hoard-outline-row': 1.3, '.hoard-backlink': 1.4, '.hoard-search-label': 1.3, '.hoard-search-hit': 1.4, '.hoard-search .hoard-status': 1.4 };
    for (const [at, height] of heights) {
      // a phone's outline is made as it is asked for
      if (height !== null || device === 'Desktop Chrome') expect(height, at).toBe(wanted[at]);
    }
    await close();
  });
}

test('a row, a field and a button are 32px tall for a mouse, and 44px for a finger', async () => {
  const least = {};
  for (const device of ['Desktop Chrome', 'Pixel 7']) {
    const { page, press, close } = await open(device);
    const tall = (at) => at.evaluateAll((all) => [...new Set(all.filter((el) => el.checkVisibility()).map((el) => Math.round(el.getBoundingClientRect().height)))]);
    const got = { add: await tall(page.locator('.hoard-props-add')), comment: await tall(page.locator('.hoard-pane-add')) };
    if (device === 'Desktop Chrome') got.outline = await tall(page.locator('.hoard-outline-row'));
    else await press(page.locator('#notes-all'));
    got.names = await tall(page.locator('.hoard-tree-sub .hoard-tree-name'));
    got.folders = await tall(page.locator('.hoard-tree-root > .hoard-tree-name'));
    got.filter = await tall(page.locator('.hoard-tree-filter-input'));
    await press(page.locator('#notes-tabs [data-section=tags]'));
    await expect(page.locator('.hoard-tags-row')).toHaveCount(3);
    got.tags = await tall(page.locator('.hoard-tags-row'));
    await toSection(page, press, 'search');
    got.search = await tall(page.locator('#notes-section :is(.hoard-search-field, .hoard-search-scope, .hoard-search-property)'));
    await press(search(page, 'property'));
    await expect(search(page, 'offer').first()).toBeVisible();
    got.offers = await tall(search(page, 'offer'));
    await page.keyboard.press('Escape');
    await beginName(page);
    got.hint = await tall(search(page, 'hint'));
    // one found by its title has a line alone
    await searchFor(page, 'islander');
    got.results = await tall(search(page, 'hit').filter({ hasText: '(title)' }));
    least[device] = got;
    await close();
  }
  expect(least['Desktop Chrome']).toEqual({ add: [32], comment: [32], outline: [32], names: [32], folders: [32], filter: [32], tags: [32], search: [32], offers: [32], hint: [32], results: [32] });
  for (const [what, sizes] of Object.entries(least['Pixel 7'])) expect(Math.min(...sizes), what).toBeGreaterThanOrEqual(44);
});

/** In Search, wherever it stands: the space under each line of it, where the lines' words start, and how near anything comes to the ring round what has the focus. */
async function searchLines(page, pane) {
  const form = page.locator(`${pane} .hoard-search`);
  const lines = await form.evaluate((root) => {
    const side = root.closest('.plugin-side');
    const rows = ['.plugin-side-title', '.hoard-search-label', '.hoard-search-field', '.hoard-search-hints', '.hoard-search-property', '.hoard-status']
      .map((at) => [at, side.querySelector(at)]).filter(([, el]) => el.checkVisibility()).map(([at, el]) => [at, el.getBoundingClientRect()]);
    return rows.slice(1).map(([at, { top }], i) => [at, Math.round((top - rows[i][1].bottom) * 10) / 10]);
  });
  const starts = {};
  for (const at of ['.hoard-search-label', '.hoard-search-property', '.hoard-status']) starts[at] = Math.round((await inked(form.locator(at))).left * 2) / 2;
  const rings = {};
  await form.locator('.hoard-search-field').focus();
  for (let more = true; more; await page.keyboard.press('Tab')) {
    const ring = await form.evaluate(async (root) => {
      for (let frames = 0; frames < 2; frames++) await new Promise(requestAnimationFrame); // it is drawn whole by then
      const at = document.activeElement;
      if (!root.querySelector('.hoard-search-form').contains(at)) return null;
      const style = getComputedStyle(at);
      const reach = style.outlineStyle === 'none' ? 0 : parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      const own = at.getBoundingClientRect();
      const others = [...root.closest('.plugin-side').querySelectorAll('.plugin-side-title, .hoard-search-form :is(label, input, button, select), .hoard-status')].filter((el) => el !== at && el.checkVisibility());
      const gaps = others.map((el) => { const r = el.getBoundingClientRect(); return Math.max(r.left - own.right, own.left - r.right, r.top - own.bottom, own.top - r.bottom); });
      return { name: at.className, reach, clear: Math.min(...gaps) - reach };
    });
    more = !!ring;
    if (ring) rings[ring.name] = { reach: ring.reach, clear: ring.clear };
  }
  return { lines, starts, rings };
}
/** What searchLines is to find: under the heading 12px, or beside a book the 8 of every heading there, 8 under each line, one start, and 4px clear round a ring of 4. */
function expectEven({ lines, starts, rings }, { hints = false, heading = 12, where }) {
  const under = [['.hoard-search-label', heading], ['.hoard-search-field', 8], ...(hints ? [['.hoard-search-hints', 8]] : []), ['.hoard-search-property', 8], ['.hoard-status', 8]];
  expect.soft(lines, where).toEqual(under);
  expect.soft(new Set(Object.values(starts)).size, `${where}: ${JSON.stringify(starts)}`).toBe(1);
  expect(Object.keys(rings), where).toEqual(['hoard-search-field', ...(hints ? ['hoard-search-hint'] : []), 'hoard-search-property', 'hoard-search-scope']);
  for (const [name, { reach, clear }] of Object.entries(rings)) {
    expect(reach, `${where}: ${name} has a ring`).toBe(4);
    expect.soft(clear, `${where}: round ${name}`).toBeGreaterThanOrEqual(4);
  }
}

test('in Search one space parts each line from the next, its words start level, and a ring round one thing is whole and keeps clear of the others', async () => {
  for (const device of ['Desktop Chrome', 'Pixel 7']) {
    const { page, press, close } = await open(device);
    await toSection(page, press, 'search');
    expectEven(await searchLines(page, '#notes-section'), { where: device });
    await beginName(page);
    expectEven(await searchLines(page, '#notes-section'), { hints: true, where: `${device}, a name begun` });
    await searchFor(page, 'lamp');
    expect(await ringFaults(page, '#notes-section'), device).toEqual([]);
    await close();
  }
});

test('a ring is whole round each note in Ripple\'s list of those with suggestions, and round the button over them', async () => {
  const { page, press, close } = await open('Desktop Chrome');
  await toSection(page, press, 'ripple');
  await expect(page.locator('#notes-section .hoard-typed-note')).toHaveCount(3);
  expect(await ringFaults(page, '#notes-section', { from: 'hoard-typed-refresh', row: 'hoard-typed-note' })).toEqual([]);
  await close();
});

test('Search beside a book is as even, in the narrower pane there', async () => {
  const withBook = await vault({
    [HARBOUR]: VAULT[HARBOUR],
    'library.json': JSON.stringify({ ...JSON.parse(VAULT['library.json']), shelves: [{ id: 'shelf-1', name: 'Shelf', bookIds: ['book-tide-1'] }] }),
    'book-tide-1/book.json': JSON.stringify({ id: 'book-tide-1', title: 'The Tide', chapterOrder: ['c1'], chapterTitles: { c1: 'Landing' }, wordCount: 5, created: 1, modified: 1 }),
    'book-tide-1/chapters/c1.html': '<p>They came into the harbour.</p>',
  });
  try {
    const { page } = await withBook.phone({ device: 'Desktop Chrome' });
    await page.emulateMedia({ reducedMotion: 'reduce' }); // the pane would be measured as it slides in
    await page.locator('#places [data-place=books]').click();
    await page.locator('.book').click();
    await expect(page.locator('#chapters .chapter-body p').first()).toContainText('harbour');
    await page.evaluate(() => NeoPlugins.runCommand('hoard', 'search-library'));
    const field = page.locator('#side-pane .hoard-search-field');
    await expect(field).toBeFocused();
    await expect(field).toBeInViewport({ ratio: 1 });
    expectEven(await searchLines(page, '#side-pane'), { heading: 8, where: 'beside a book' });
    await field.fill('sett');
    await expect(page.locator('#side-pane .hoard-search-hint')).toBeVisible();
    expectEven(await searchLines(page, '#side-pane'), { heading: 8, hints: true, where: 'beside a book, a name begun' });
    await field.fill('harbour');
    await expect(page.locator('#side-pane .hoard-search-hit').nth(3)).toBeVisible();
    expect(await ringFaults(page, '#side-pane')).toEqual([]);
  } finally {
    await withBook.close();
  }
});

test('a field has the letters of the words beside it for a mouse, and for a finger the 16px that keep Safari from zooming in on it', async () => {
  for (const [device, width] of [['Desktop Chrome', 1280], ['Desktop Chrome', 600], ['iPad Pro 11 landscape'], ['Pixel 7']]) {
    const { page, press, close } = await open(device);
    if (width) await page.setViewportSize({ width, height: 800 });
    const finger = device !== 'Desktop Chrome';
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(finger);
    const letters = (selector) => page.locator(`#notes-left ${selector}`).evaluate((el) => (el.checkVisibility() ? parseFloat(getComputedStyle(el).fontSize) : null));
    for (const [name, pairs] of [
      ['', [['.hoard-tree-filter-input', '.hoard-tree-filter']]],
      ['tags', [['.hoard-tags-field', '.hoard-tags-filter > span'], ['.hoard-tags-sort', '.hoard-tags-order > span']]],
      ['search', [['.hoard-search-field', '.hoard-search-property'], ['.hoard-search-scope', '.hoard-search-property'], ['.hoard-search-field', '.hoard-search .hoard-status']]],
    ]) {
      await toSection(page, press, name);
      for (const [field, words] of pairs) {
        const [own, beside] = [await letters(field), await letters(words)];
        expect(beside, `${device}: ${words}`).toBeGreaterThanOrEqual(12);
        if (finger) expect.soft(own, `${device}: ${field}`).toBeGreaterThanOrEqual(16);
        else expect.soft(own, `${device}, ${width} wide: ${field}`).toBe(beside);
      }
    }
    await close();
  }
});

// a tablet whose system has scrollbars that take room, where a phone's lie over the page
const TABLET = 'Desktop Chrome, touched';
for (const [name, dir, size] of [['Desktop Chrome', 'ltr', 1], ['Desktop Chrome', 'rtl', 1], ['Desktop Chrome', 'ltr', 1.5], [TABLET, 'ltr', 1], [TABLET, 'rtl', 1], [TABLET, 'ltr', 1.5], ['iPad Pro 11 landscape', 'ltr', 1], ['Pixel 7', 'ltr', 1], ['iPhone SE', 'ltr', 1]]) {
  test(`${name}, ${dir}, Interface size ${size}: the switch ends where the fields under it do at every width of the panel, and results change the width of none`, async () => {
    const wide = name === 'Desktop Chrome' || name === TABLET;
    const { page, press, close } = await open(wide ? 'Desktop Chrome' : name, { hasTouch: name !== 'Desktop Chrome' });
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(name !== 'Desktop Chrome');
    await page.evaluate(([dir, size]) => { document.documentElement.dir = dir; document.documentElement.style.setProperty('--ui-zoom', size); }, [dir, size]);
    if (wide) await page.setViewportSize({ width: 1440, height: 900 });
    if (await page.locator('#notes-all').isVisible()) await press(page.locator('#notes-all'));
    const got = await everyEnd(page, press);
    expect(endFaults(got)).toEqual([]);
    if (await page.locator('#notes-edge').isVisible()) expect(got.results.map((at) => at.width)).toEqual(expect.arrayContaining([300, 316, 380, 444, 480]));
    // the system's is not as large at a larger Interface size, as NEO's is
    if (wide) expect(got.results[0].bar, 'a scrollbar that takes room').toBeGreaterThanOrEqual(name === TABLET ? 6 : 10);
    await close();
  });
}

test('the switch keeps clear of NEO\'s name with the longest words that any language has for it', async () => {
  const folder = new URL('../../locales/', import.meta.url);
  const words = readdirSync(folder).map((file) => JSON.parse(readFileSync(new URL(file, folder), 'utf8'))).flatMap((all) => [all.Books, all.Notes]).filter(Boolean);
  const [longest] = words.toSorted((a, b) => b.length - a.length);
  expect(longest.length).toBeGreaterThan('Books'.length);
  const { page, press, close } = await open('Desktop Chrome');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#places button').evaluateAll((all, longest) => { for (const button of all) button.textContent = longest; }, longest);
  const got = await everyEnd(page, press);
  expect(endFaults(got)).toEqual([]);
  // some widths have a line for both, and some do not
  expect(new Set(got.list.map((at) => at.lines))).toEqual(new Set([1, 2]));
  await close();
});

test('a double press on the switch goes where its first press does, and the rest of it nowhere, though the switch moves', async () => {
  const { page, close } = await open('Desktop Chrome');
  const button = (place) => page.locator(`#places [data-place=${place}]`);
  await page.evaluate(() => { globalThis.second = 0; document.addEventListener('click', (e) => { if (e.detail > 1) globalThis.second++; }, true); });
  const second = () => page.evaluate(() => globalThis.second);
  const focused = () => page.evaluate(() => document.activeElement.closest('#places button')?.dataset.place ?? null);
  let crossed = 0;
  // as wide as a desktop's window, and as a phone's, where the shelf's own buttons come near
  for (const width of [1280, 412]) {
    await page.setViewportSize({ width, height: 800 });
    if (await page.locator('#notes-all').isVisible()) await page.locator('#notes-all').click();
    for (const along of [0.1, 0.5, 0.9]) {
      for (const place of ['books', 'notes']) {
        const at = `${place}, ${along} along it, ${width} wide`;
        const { x, y, width: wide, height } = await button(place).boundingBox();
        const spot = [x + wide * along, y + height / 2];
        await page.mouse.dblclick(...spot);
        expect(await button(place).getAttribute('aria-current'), at).toBe('page');
        // the shelf's header hands the keyboard to nothing after a press of the pointer (app/startup.js)
        expect(await focused(), at).toBe(place === 'notes' ? 'notes' : null);
        crossed += await page.evaluate(([[x, y], place]) => { const now = document.elementFromPoint(x, y).closest('button'); return Number(!!now && now.dataset.place !== place); }, [spot, place]);
        // the next press is one of its own
        await page.mouse.move(5, 400);
      }
    }
  }
  expect(crossed, 'times that another button came under the pointer').toBeGreaterThan(3);
  expect(await second()).toBe(0);
  // the keyboard is on the place shown, so Enter stays there
  await page.keyboard.press('Enter');
  expect(await button('notes').getAttribute('aria-current')).toBe('page');
  // and a double press elsewhere is left whole
  await page.locator('#notes-list .hoard-tree-filter-input').dblclick();
  expect(await second()).toBe(1);
  await close();
});

test('two presses on one spot that are not a double one both count, though another button is under the second', async () => {
  const { page, close } = await open('Desktop Chrome');
  const button = (place) => page.locator(`#places [data-place=${place}]`);
  await button('books').click();
  const { x, y, width, height } = await button('notes').boundingBox();
  const spot = [x + width * 0.1, y + height / 2];
  const under = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y).closest('#places button')?.dataset.place, spot);
  expect(await under()).toBe('notes');
  await page.mouse.click(...spot);
  expect(await button('notes').getAttribute('aria-current')).toBe('page');
  expect(await under()).toBe('books');
  await page.mouse.click(...spot);
  expect(await button('books').getAttribute('aria-current')).toBe('page');
  await close();
});

test('however far the list is scrolled, no name shows over the heading of its folder', async () => {
  const { page, close } = await open('Desktop Chrome');
  const over = await page.evaluate(async () => {
    const body = document.querySelector('#notes-list .hoard-tree-body');
    const heading = document.querySelector('#notes-list .hoard-tree-name[data-key=lore]');
    const faults = [];
    let stuck = 0;
    for (let top = 0; top < 400; top += 7) {
      body.scrollTop = top;
      await new Promise(requestAnimationFrame);
      const { top: from } = body.getBoundingClientRect();
      const head = heading.getBoundingClientRect();
      if (head.top > from + 40) continue;
      stuck++;
      // what is drawn between the list's top edge and its heading
      for (let y = from + 0.5; y < head.top; y++) {
        const at = document.elementFromPoint(head.left + 90, y);
        if (at?.closest('.hoard-tree-sub')) faults.push(`${at.textContent} at ${Math.round(y - from)}px, scrolled ${top}`);
      }
    }
    return { faults, stuck };
  });
  expect(over.stuck).toBeGreaterThan(5);
  expect(over.faults).toEqual([]);
  await close();
});

test('what stands in a row stands level: NEO\'s name and its switch, and the properties\' words', async () => {
  for (const device of ['Desktop Chrome', 'Pixel 7']) {
    const { page, press, close } = await open(device);
    const tags = await inked(page.locator('.hoard-prop[data-key=tags] .hoard-prop-tag').first());
    const tagsName = await inked(page.locator('.hoard-prop[data-key=tags] .hoard-prop-name'));
    const names = await inked(page.locator('.hoard-prop[data-key=aliases] .hoard-prop-value'));
    const namesName = await inked(page.locator('.hoard-prop[data-key=aliases] .hoard-prop-name'));
    expect(Math.abs((tags.top - tagsName.top) - (names.top - namesName.top)), `${device}: tags`).toBeLessThanOrEqual(1);
    if (device !== 'Desktop Chrome') await press(page.locator('#notes-all'));
    const neo = await inked(page.locator('#notes-top h1'));
    const at = await page.locator('#notes-top #places').boundingBox();
    expect(Math.abs(neo.middle - (at.y + at.height / 2)), `${device}: NEO's name`).toBeLessThanOrEqual(1);
    await close();
  }
});

test('"Properties" stays where it is as they fold and unfold', async () => {
  for (const device of ['Desktop Chrome', 'Pixel 7']) {
    const { page, press, close } = await open(device);
    const fold = page.locator('.hoard-props-fold');
    const left = () => fold.evaluate((el) => {
      const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) if (texts.currentNode.data.includes('Properties')) { const range = document.createRange(); range.selectNode(texts.currentNode); return Math.round(range.getBoundingClientRect().left); }
      return null;
    });
    const unfolded = await left();
    const text = await inked(words(page, 'The keeper').first());
    expect(unfolded, device).toBe(Math.round(text.left));
    // the second press of a double one is dropped
    await page.waitForTimeout(600);
    await press(fold);
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(await left(), device).toBe(unfolded);
    await close();
  }
});

test('the gaps between paragraphs and round headings keep their proportion to the text, whatever its size', async () => {
  const { page, close } = await open('Desktop Chrome');
  const gaps = (px) => page.locator('.hoard-note-editor').evaluate((editor, size) => {
    editor.style.fontSize = `${size}px`;
    return ['.hne-p', '.hne-h2'].map((at) => {
      const { fontSize, paddingTop, paddingBottom } = getComputedStyle(editor.querySelector(`.cm-line${at}`));
      return [fontSize, paddingTop, paddingBottom].map(parseFloat);
    });
  }, px);
  for (const px of [15, 17, 30]) expect(await gaps(px), `${px}px`).toEqual([[px, 0, px / 2], [px, px, px / 2]]);
  await close();
});

test('in a note, a quote stands clear of a list, and tables and tick boxes start where the text does', async () => {
  for (const device of ['Desktop Chrome', 'Pixel 7']) {
    const { page, close } = await open(device);
    const left = (await inked(words(page, 'Under the table'))).left;
    const quote = await words(page, 'A lamp is a promise').boundingBox();
    const item = await inked(words(page, 'Fill the well'));
    expect(quote.y - item.bottom, `${device}: over the quote`).toBeGreaterThanOrEqual(12);
    for (const at of ['th', 'tbody tr:first-child td']) expect(Math.abs((await inked(page.locator(`.hne-table ${at}`).first())).left - left), `${device}: ${at}`).toBeLessThanOrEqual(1);
    const box = await page.locator('.hne-task').first().boundingBox();
    expect(Math.abs(box.x - left), `${device}: tick box`).toBeLessThanOrEqual(1);
    await close();
  }
});

test('the room under a table is 16px until the table is typed in, and opening or closing it moves nothing under a press', async () => {
  const { page, close } = await open('Desktop Chrome');
  const table = page.locator('.hne-table').first();
  const under = words(page, 'Under the table');
  await words(page, 'Mend the ninth').scrollIntoViewIfNeeded();
  const room = async () => Math.round((await under.boundingBox()).y - await table.locator('table').evaluate((el) => el.getBoundingClientRect().bottom));
  expect(await room()).toBe(16);
  const cell = table.locator('tbody td').first();
  await cell.click();
  const add = table.locator('.hne-table-act').first();
  await expect(add).toBeVisible();
  // its buttons have room of their own, and lie over no words
  await expect.poll(async () => { const b = await add.boundingBox(); return b.y + b.height / 2 < (await under.boundingBox()).y; }).toBe(true);
  // a press on the text below, held: the text stays under the pointer until it is let go
  const at = await under.boundingBox();
  await page.mouse.move(at.x + 60, at.y + at.height / 2);
  await page.mouse.down();
  // longer than the room waits once a press is over (table-room.ts)
  await page.waitForTimeout(HELD);
  expect((await under.boundingBox()).y).toBe(at.y);
  await page.mouse.move(at.x + 120, at.y + at.height / 2, { steps: 4 });
  const chosen = await page.evaluate(() => getSelection().toString());
  expect(chosen.length).toBeGreaterThan(3);
  expect('Under the table stands one more line.').toContain(chosen);
  await page.mouse.up();
  await expect.poll(room).toBe(16);
  await page.keyboard.press('Home');
  await page.keyboard.type('Here. ');
  await expect(under).toHaveText('Here. Under the table stands one more line.');
  // nor does a cell of the next table, pressed and held
  await cell.click();
  await expect.poll(room).toBeGreaterThan(16);
  const next = page.locator('.hne-table').nth(1).locator('tbody td').first();
  const there = await next.boundingBox();
  await page.mouse.move(there.x + 10, there.y + there.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(HELD);
  expect((await next.boundingBox()).y).toBe(there.y);
  await page.mouse.up();
  await expect.poll(room).toBe(16);
  await close();
});

test('the room under a table that is out of sight above shuts with no move of what is read', async () => {
  const { page, close } = await open('Desktop Chrome');
  const table = page.locator('.hne-table').first();
  await table.locator('tbody td').first().click();
  await expect(table).toHaveClass(/hne-table-open/);
  const line = words(page, 'so entry 7');
  await scroller(page).evaluate((el) => { el.scrollTop += 800; });
  expect((await table.boundingBox()).y + (await table.boundingBox()).height).toBeLessThan(0);
  await line.click();
  const { y } = await line.boundingBox();
  await expect(table).not.toHaveClass(/hne-table-open/);
  expect(Math.abs((await line.boundingBox()).y - y)).toBeLessThanOrEqual(1);
  await close();
});

test('on a phone the two comment buttons share a row under their heading, and the note\'s small buttons fill a fingertip', async () => {
  const { page, press, close } = await open('Pixel 7');
  const size = async (at) => { const { width, height } = await at.boundingBox(); return [width, height].map((n) => Math.round(n)); };
  for (const n of await size(page.locator('.hoard-crumb').first())) expect(n, 'folder').toBeGreaterThanOrEqual(44);
  await scroller(page).evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const title = await inked(page.locator('.hoard-pane-marks-head .hoard-pane-marks-title'));
  const comment = await inked(page.locator('.hoard-pane-add'));
  const suggest = await inked(page.locator('.hoard-pane-suggest'));
  expect(Math.round(suggest.top)).toBe(Math.round(comment.top));
  expect(comment.top).toBeGreaterThan(title.bottom);
  expect(Math.abs(comment.left - title.left)).toBeLessThanOrEqual(1);
  await press(page.locator('#notes-page .hoard-col-actions'));
  const items = page.locator('.pop-menu button');
  expect(await items.count()).toBeGreaterThan(2);
  for (const item of await items.all()) expect((await size(item))[1], 'menu').toBeGreaterThanOrEqual(44);
  await close();
});

test('a tag can be hit within 24px by a mouse, and has no press of the field it is in', async () => {
  const { page, close } = await open('Desktop Chrome');
  const tags = page.locator('.hoard-prop-tag');
  for (const tag of await tags.all()) {
    const hit = await tag.evaluate((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      const [x, y] = [(left + right) / 2, (top + bottom) / 2];
      return [-11.5, 0, 11.5].map((by) => el.contains(document.elementFromPoint(x, y + by)));
    });
    expect(hit).toEqual([true, true, true]);
  }
  await close();
});

test('a tick box can be hit within 24px by a mouse', async () => {
  const { page, close } = await open('Desktop Chrome');
  const box = page.locator('.hne-task').first();
  await box.scrollIntoViewIfNeeded();
  const reach = await box.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    const [x, y] = [left + width / 2, top + height / 2];
    const hits = (dx, dy) => document.elementFromPoint(x + dx, y + dy) === el;
    let [w, h] = [0, 0];
    for (let d = 0; hits(d, 0); d++) w++;
    for (let d = 1; hits(-d, 0); d++) w++;
    for (let d = 0; hits(0, d); d++) h++;
    for (let d = 1; hits(0, -d); d++) h++;
    return { w, h, width };
  });
  expect(reach.width).toBeGreaterThanOrEqual(16);
  expect(reach.w).toBeGreaterThanOrEqual(24);
  expect(reach.h).toBeGreaterThanOrEqual(24);
  await close();
});
